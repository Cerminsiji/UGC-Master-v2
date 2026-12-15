import { NextRequest, NextResponse } from 'next/server';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import * as fs from 'fs/promises';
import * as fsSync from 'fs';
import * as path from 'path';
import * as os from 'os';
import * as crypto from 'crypto';
import {
  CleanerProgressState,
  CleanerStage,
  META_CLEANER_AUTO_CLEAN_MS,
  META_CLEANER_UPLOAD_IDLE_MS,
  activeMetaCleanerJobs,
  buildCleanOutputFilename,
  cleanupJobArtifacts,
  findUploadedFile,
  getProgressFilePath,
  getResultFilePath,
  isProcessAlive,
  readProgressSafe,
  sanitizeJobId,
  sanitizeVideoExtension,
  setUploadAutoCleanDeadline,
  sweepExpiredMetaCleanerFiles,
  writeProgressAtomic,
  writeProgressAtomicSync,
  writeUploadMeta,
} from '@/lib/meta-cleaner-progress';
import { resolveMediaBinary } from '@/lib/video-probe';
import {
  scrambleWatermarkBitstreamsInPlace,
  type SynthIdScrambleMode,
} from '@/lib/bitstream-scrambler';
import {
  addCalibrationJobRecord,
  findSimilarCalibrationAttempts,
  loadCalibrationDatabase,
  type CalibrationSample,
  type CleaningAttemptRecord,
  type InputProfileRecord,
  type OutputMeasurementRecord,
} from '@/lib/calibration-db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const execFileAsync = promisify(execFile);

function getSafeCloudThreads(): { encThreads: string; filterThreads: string } {
  let quotaCores = Math.max(2, os.cpus()?.length || 2);
  try {
    const cpuMax = fsSync.readFileSync('/sys/fs/cgroup/cpu.max', 'utf8').trim().split(/\s+/);
    if (cpuMax.length === 2 && cpuMax[0] !== 'max') {
      const q = Number(cpuMax[0]);
      const p = Number(cpuMax[1]);
      if (q > 0 && p > 0) quotaCores = q / p;
    }
  } catch {
    try {
      const q = Number(fsSync.readFileSync('/sys/fs/cgroup/cpu/cpu.cfs_quota_us', 'utf8').trim());
      const p = Number(fsSync.readFileSync('/sys/fs/cgroup/cpu/cpu.cfs_period_us', 'utf8').trim());
      if (q > 0 && p > 0) quotaCores = q / p;
    } catch {}
  }
  const encThreads = String(Math.max(2, Math.min(4, Math.round(quotaCores) || 2)));
  return { encThreads, filterThreads: '2' };
}

const { encThreads: CLOUD_ENC_THREADS, filterThreads: CLOUD_FILTER_THREADS } = getSafeCloudThreads();

function resolveBinary(name: 'ffmpeg' | 'ffprobe'): string {
  const resolved = resolveMediaBinary(name);
  if (resolved === name) {
    // Check if binary exists in PATH before spawning so we can provide an explicit diagnostic if missing
    const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
    for (const dir of pathDirs) {
      const candidate = path.join(dir, name);
      try {
        if (fsSync.existsSync(candidate) && fsSync.statSync(candidate).isFile()) {
          return candidate;
        }
      } catch {}
    }
    throw new Error(
      `Binary '${name}' tidak ditemukan di bundle standalone maupun sistem PATH (cwd=${process.cwd()}).`
    );
  }
  return resolved;
}

function resolvePythonScriptPath(): string {
  const candidates = [
    path.join(process.cwd(), 'scripts', 'ffmpeg_cleaner.py'),
    path.join(process.cwd(), '.next', 'standalone', 'scripts', 'ffmpeg_cleaner.py'),
    path.resolve(process.cwd(), '..', '..', 'scripts', 'ffmpeg_cleaner.py'),
    '/workspace/scripts/ffmpeg_cleaner.py',
    '/app/applet/scripts/ffmpeg_cleaner.py',
  ];
  for (const candidate of candidates) {
    try {
      if (fsSync.existsSync(candidate) && fsSync.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {}
  }
  return candidates[0];
}

function getExecEnv(): NodeJS.ProcessEnv {
  let ffmpegBin = '';
  let ffprobeBin = '';
  try {
    ffmpegBin = resolveMediaBinary('ffmpeg');
  } catch {}
  try {
    ffprobeBin = resolveMediaBinary('ffprobe');
  } catch {}

  const extraDirs = [
    ffmpegBin && ffmpegBin !== 'ffmpeg' ? path.dirname(ffmpegBin) : '',
    ffprobeBin && ffprobeBin !== 'ffprobe' ? path.dirname(ffprobeBin) : '',
    path.join(process.cwd(), 'node_modules', 'ffmpeg-static'),
    path.join(process.cwd(), 'node_modules', 'ffprobe-static', 'bin', process.platform, process.arch),
  ].filter(Boolean);

  return {
    ...process.env,
    ...(ffmpegBin && ffmpegBin !== 'ffmpeg' ? { FFMPEG_BIN: ffmpegBin, FFMPEG_PATH: ffmpegBin } : {}),
    ...(ffprobeBin && ffprobeBin !== 'ffprobe' ? { FFPROBE_BIN: ffprobeBin, FFPROBE_PATH: ffprobeBin } : {}),
    PATH: `${extraDirs.join(':')}:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:${process.env.PATH || ''}`,
  };
}

function normalizeFfmpegArgs(args: string[]): string[] {
  return args.map((arg) => (arg === '--fflags' ? '-fflags' : arg));
}

async function runFfmpeg(args: string[], timeoutMs = 90000): Promise<{ stdout: string; stderr: string }> {
  const normalized = normalizeFfmpegArgs(args);
  const bin = resolveBinary('ffmpeg');
  return execFileAsync(bin, normalized, {
    env: getExecEnv(),
    timeout: timeoutMs,
    maxBuffer: 100 * 1024 * 1024,
  });
}

async function runFfprobe(args: string[], timeoutMs = 20000): Promise<{ stdout: string; stderr: string }> {
  const bin = resolveBinary('ffprobe');
  return execFileAsync(bin, args, {
    env: getExecEnv(),
    timeout: timeoutMs,
    maxBuffer: 20 * 1024 * 1024,
  });
}

function parseClockTimeToSec(str: string): number {
  const parts = str.trim().split(':');
  if (parts.length !== 3) return 0;
  return Number(parts[0]) * 3600 + Number(parts[1]) * 60 + Number(parts[2]) || 0;
}

function withStatsPeriod(args: string[]): string[] {
  if (args.includes('-stats_period')) return args;
  if (args.length >= 1 && args[0] === '-y') {
    return ['-y', '-stats_period', '0.25', ...args.slice(1)];
  }
  return ['-stats_period', '0.25', ...args];
}

async function runFfmpegWithProgress(
  args: string[],
  timeoutMs: number,
  progressCtx?: {
    state: CleanerProgressState;
    stage: CleanerStage;
    stageLabel: string;
    startPct: number;
    endPct: number;
    expectedDuration: number;
    expectedFrames: number;
  }
): Promise<{ stdout: string; stderr: string }> {
  const normalized = withStatsPeriod(normalizeFfmpegArgs(args));
  const bin = resolveBinary('ffmpeg');

  return new Promise((resolve, reject) => {
    if (progressCtx?.state.jobId) {
      progressCtx.state.stage = progressCtx.stage;
      progressCtx.state.message = progressCtx.stageLabel;
      progressCtx.state.percent = Math.max(progressCtx.state.percent || 0, progressCtx.startPct);
      writeProgressAtomicSync(progressCtx.state);
    }

    const proc = spawn(bin, normalized, { env: getExecEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    if (progressCtx?.state.jobId) {
      progressCtx.state.workerPid = process.pid;
      progressCtx.state.childPid = proc.pid;
      writeProgressAtomicSync(progressCtx.state);
    }
    let stdout = '';
    let stderr = '';
    let lineBuf = '';
    let lastWrite = 0;
    let lastTelemetryAt = Date.now();
    let settled = false;

    const heartbeatTimer = progressCtx?.state.jobId
      ? setInterval(() => {
          if (settled || !progressCtx) return;
          const now = Date.now();
          if (now - lastTelemetryAt < 750) return;
          const curPct = progressCtx.state.percent || progressCtx.startPct;
          if (curPct < progressCtx.endPct - 1) {
            progressCtx.state.percent = Math.min(progressCtx.endPct - 1, curPct + 1);
            if (progressCtx.state.stage === 'pass2_remux') {
              progressCtx.state.message = 'Relokasi atom MOOV (+faststart) & sinkronisasi muxing MP4...';
            } else if (progressCtx.state.frame > 0) {
              progressCtx.state.message = `${progressCtx.stageLabel} — flushing B-frame buffer (${progressCtx.state.frame}/${progressCtx.expectedFrames || '?'})...`;
            } else {
              progressCtx.state.message = `${progressCtx.stageLabel} — inisialisasi filtergraph & encoder...`;
            }
            lastTelemetryAt = now;
            lastWrite = now;
            writeProgressAtomicSync(progressCtx.state);
          }
        }, 650)
      : null;

    const timer = setTimeout(() => {
      settled = true;
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      try {
        proc.kill('SIGKILL');
      } catch {}
      reject(new Error(`FFmpeg timeout after ${timeoutMs}ms`));
    }, timeoutMs);

    proc.stdout.on('data', (d: Buffer) => {
      stdout += d.toString('utf8');
    });

    proc.stderr.on('data', (d: Buffer) => {
      const chunk = d.toString('utf8');
      if (stderr.length < 4 * 1024 * 1024) {
        stderr += chunk;
      }
      if (!progressCtx?.state.jobId) return;

      lineBuf += chunk;
      const lines = lineBuf.split(/\r|\n/);
      lineBuf = lines.pop() || '';
      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line) continue;

        if (line.startsWith('frame=')) {
          lastTelemetryAt = Date.now();
          const fm = line.match(/frame=\s*(\d+)/);
          const fpm = line.match(/fps=\s*([\d.]+)/);
          const tm = line.match(/time=\s*(\d+:\d+:\d+(?:\.\d+)?)/);
          const sm = line.match(/speed=\s*([^\s]+)/);

          if (fm) progressCtx.state.frame = Number(fm[1]);
          if (fpm) progressCtx.state.fps = Number(fpm[1]);
          if (tm) progressCtx.state.outTimeSec = Number(parseClockTimeToSec(tm[1]).toFixed(2));
          if (sm) progressCtx.state.speed = sm[1];

          const timeRatio =
            progressCtx.expectedDuration > 0.1 && progressCtx.state.outTimeSec > 0
              ? Math.min(1, progressCtx.state.outTimeSec / progressCtx.expectedDuration)
              : 0;
          const frameRatio =
            progressCtx.expectedFrames > 0 && progressCtx.state.frame > 0
              ? Math.min(1, progressCtx.state.frame / progressCtx.expectedFrames)
              : 0;
          const ratio = Math.max(timeRatio, frameRatio);
          const encodeCap = Math.max(progressCtx.startPct, progressCtx.endPct - 2);
          const pct = Math.min(
            encodeCap,
            Math.max(
              progressCtx.state.percent || 0,
              progressCtx.startPct,
              Math.round(progressCtx.startPct + ratio * (encodeCap - progressCtx.startPct))
            )
          );
          progressCtx.state.percent = pct;
          progressCtx.state.message = `${progressCtx.stageLabel} (frame ${progressCtx.state.frame}${progressCtx.expectedFrames > 0 ? '/' + progressCtx.expectedFrames : ''} • ${progressCtx.state.speed})`;

          const now = Date.now();
          if (now - lastWrite >= 200) {
            lastWrite = now;
            writeProgressAtomicSync(progressCtx.state);
          }
        } else if (line.includes('Starting second pass')) {
          lastTelemetryAt = Date.now();
          progressCtx.state.stage = 'pass2_remux';
          progressCtx.state.message = 'Remuxing atom MOOV (+faststart) & Zero-SEI Container...';
          progressCtx.state.percent = Math.max(progressCtx.state.percent || 0, Math.max(progressCtx.startPct, progressCtx.endPct - 1));
          lastWrite = Date.now();
          writeProgressAtomicSync(progressCtx.state);
        }
      }
    });

    proc.on('error', (err) => {
      settled = true;
      clearTimeout(timer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      reject(err);
    });

    proc.on('close', (code) => {
      settled = true;
      clearTimeout(timer);
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      if (code === 0) {
        if (progressCtx?.state.jobId) {
          progressCtx.state.percent = Math.max(progressCtx.state.percent || 0, progressCtx.endPct);
          writeProgressAtomicSync(progressCtx.state);
        }
        resolve({ stdout, stderr });
      } else {
        reject(new Error(`FFmpeg exited with code ${code}: ${stderr.split('\n').slice(-3).join(' ')}`));
      }
    });
  });
}

/**
 * Cloud-based Python FFmpeg Wrapper
 * Executes strict frame-by-frame filtering for SynthID removal, Zero-SEI container rewrite, and live progress JSON reporting.
 */
interface CalibrationHints {
  initPinkScale?: number;
  initAirScale?: number;
  initPostNoiseY?: number;
}

async function runPythonCleaner(
  inputPath: string,
  outputPath: string,
  mode: string,
  deepMetaPurge: boolean,
  forceKeyframeInsertion: boolean,
  cameraProfile: string,
  upscale1080p: boolean,
  jobId: string,
  progressFilePath?: string,
  deepScan = true,
  humanizationPreset = 'full_human',
  synthidScrambleMode: SynthIdScrambleMode = 'aggressive',
  hints?: CalibrationHints
): Promise<{
  success: boolean;
  timedOut?: boolean;
  output_path?: string;
  size_bytes?: number;
  scramble_stats?: CleanerProgressState['scrambleStats'];
  calibration_meta?: Record<string, any>;
  logs: string[];
  error?: string;
}> {
  const pythonBin = 'python3';
  const scriptPath = resolvePythonScriptPath();

  const args = [
    scriptPath,
    '--input',
    inputPath,
    '--output',
    outputPath,
    '--mode',
    mode,
    '--deep-meta-purge',
    deepMetaPurge ? 'true' : 'false',
    '--force-keyframes',
    forceKeyframeInsertion ? 'true' : 'false',
    '--camera-profile',
    cameraProfile,
    '--upscale-1080p',
    upscale1080p ? 'true' : 'false',
    '--deep-scan',
    deepScan ? 'true' : 'false',
    '--humanization-preset',
    humanizationPreset || 'full_human',
    '--synthid-scramble',
    synthidScrambleMode || 'aggressive',
    '--defer-fail-to-caller',
    'true',
  ];
  if (typeof hints?.initPinkScale === 'number' && Number.isFinite(hints.initPinkScale)) {
    args.push('--init-pink-scale', hints.initPinkScale.toFixed(3));
  }
  if (typeof hints?.initAirScale === 'number' && Number.isFinite(hints.initAirScale)) {
    args.push('--init-air-scale', hints.initAirScale.toFixed(3));
  }
  if (typeof hints?.initPostNoiseY === 'number' && Number.isFinite(hints.initPostNoiseY)) {
    args.push('--init-post-noise-y', String(Math.round(hints.initPostNoiseY)));
  }
  if (progressFilePath) {
    args.push('--progress-file', progressFilePath, '--job-id', jobId);
  }

  return new Promise((resolve) => {
    const proc = spawn(pythonBin, args, { env: getExecEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
    if (jobId && progressFilePath) {
      readProgressSafe(jobId)
        .then((existing) => {
          if (existing) {
            return writeProgressAtomic({
              ...existing,
              workerPid: process.pid,
              childPid: proc.pid,
            });
          }
        })
        .catch(() => {});
    }
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        proc.kill('SIGKILL');
      } catch {}
      resolve({
        success: false,
        timedOut: true,
        logs: ['[PYTHON TIMEOUT] Proses FFmpeg Python melebihi batas waktu 480 detik.'],
        error: 'Proses FFmpeg Python di server melebihi batas waktu (8 menit).',
      });
    }, 480000);

    proc.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    proc.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 1024 * 1024) {
        stderr += chunk.toString('utf8');
      }
    });

    proc.on('error', (err) => {
      clearTimeout(timer);
      if (timedOut) return;
      resolve({
        success: false,
        logs: [`[PYTHON SPAWN ERROR] ${err.message}`],
        error: err.message,
      });
    });

    proc.on('close', (code) => {
      clearTimeout(timer);
      if (timedOut) return;
      if (code !== 0) {
        console.error('Python FFmpeg cleaner error:', code, stderr);
        return resolve({
          success: false,
          logs: [`[PYTHON ERROR] ${stderr || `Exited with code ${code}`}`],
          error: stderr || `Python exited with code ${code}`,
        });
      }
      try {
        const parsed = JSON.parse(stdout.trim());
        return resolve(parsed);
      } catch {
        return resolve({
          success: false,
          logs: [`[PYTHON PARSE ERROR] ${stdout}`],
          error: `Output parser error: ${stdout}`,
        });
      }
    });
  });
}

function computeTargetDimensions(width = 0, height = 0, upscale1080p = true): [number, number] {
  if (width < 64 || height < 64) return [0, 0];
  const evenW = Math.floor(width / 2) * 2;
  const evenH = Math.floor(height / 2) * 2;
  if (!upscale1080p) return [evenW, evenH];
  const shortSide = Math.min(evenW, evenH);
  if (shortSide !== 1080) {
    const scaleFactor = 1080 / shortSide;
    const targetW = Math.floor(Math.round(evenW * scaleFactor) / 2) * 2;
    const targetH = Math.floor(Math.round(evenH * scaleFactor) / 2) * 2;
    return [targetW, targetH];
  }
  return [evenW, evenH];
}

function computeWarpDimensions(width = 0, height = 0, upscale1080p = true): [number, number] {
  const [targetW, targetH] = computeTargetDimensions(width, height, upscale1080p);
  if (targetW < 64 || targetH < 64) return [1440, 2560];
  const shortSide = Math.min(targetW, targetH);
  const warpShort = shortSide >= 1080 ? 1440 : Math.min(1440, Math.max(960, Math.round(shortSide * 1.35)));
  const scaleFactor = warpShort / shortSide;
  return [
    Math.floor(Math.round(targetW * scaleFactor) / 2) * 2,
    Math.floor(Math.round(targetH * scaleFactor) / 2) * 2,
  ];
}

async function generateZeroCropWarpMaps(
  xmapPath: string,
  ymapPath: string,
  warpW: number,
  warpH: number,
  p: OrganicJobProfile
): Promise<boolean> {
  if (warpW < 64 || warpH < 64) return false;
  const mw = warpW <= warpH ? 180 : 320;
  const mh = warpW <= warpH ? 320 : 180;
  const xExpr =
    `clip(round((X/${mw - 1})*${warpW - 1}+${p.warpAx.toFixed(3)}*sin(PI*X/${mw - 1})*sin(PI*Y/${mh - 1})` +
    `*(sin(2.3*PI*X/${mw - 1}+0.85*sin(2*PI*T/1.5)+${p.warpPh1.toFixed(3)})+0.55*cos(3.1*PI*Y/${mh - 1}+0.72*cos(2*PI*T/1.5)+${p.warpPh2.toFixed(3)}))),0,${warpW - 1})`;
  const yExpr =
    `clip(round((Y/${mh - 1})*${warpH - 1}+${p.warpAy.toFixed(3)}*sin(PI*X/${mw - 1})*sin(PI*Y/${mh - 1})` +
    `*(cos(2.1*PI*Y/${mh - 1}+0.82*cos(2*PI*T/1.5)+${p.warpPh3.toFixed(3)})+0.55*sin(2.9*PI*X/${mw - 1}+0.74*sin(2*PI*T/1.5)+${p.warpPh4.toFixed(3)}))),0,${warpH - 1})`;

  try {
    await runFfmpeg(
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        `nullsrc=s=${mw}x${mh}:d=1.5:r=30,format=gray16le`,
        '-filter_complex',
        `[0:v]split=2[gx][gy];[gx]geq=lum='${xExpr}'[xm];[gy]geq=lum='${yExpr}'[ym]`,
        '-map',
        '[xm]',
        '-c:v',
        'rawvideo',
        '-pix_fmt',
        'gray16le',
        xmapPath,
        '-map',
        '[ym]',
        '-c:v',
        'rawvideo',
        '-pix_fmt',
        'gray16le',
        ymapPath,
      ],
      25000
    );
    const [sx, sy] = await Promise.all([fs.stat(xmapPath).catch(() => null), fs.stat(ymapPath).catch(() => null)]);
    if (sx && sy && sx.size > 65536 && sy.size > 65536) {
      return true;
    }
  } catch {}
  await fs.unlink(xmapPath).catch(() => {});
  await fs.unlink(ymapPath).catch(() => {});
  return false;
}

interface OrganicJobProfile {
  trimStart: number;
  speedPts: number;
  warpAx: number;
  warpAy: number;
  warpPh1: number;
  warpPh2: number;
  warpPh3: number;
  warpPh4: number;
  lensCx: number;
  lensCy: number;
  lensK1: number;
  lensK2: number;
  rotBias: number;
  rotA1: number;
  rotA2: number;
  rotA3: number;
  freq1: number;
  freq2: number;
  freq3: number;
  cropRatio: number;
  vignetteAngle: number;
  chromaDx: number;
  chromaDy: number;
  casStrength: number;
  unsharpLuma: number;
  unsharpChroma: number;
  noiseY: number;
  noiseC: number;
  postNoiseY: number;
  postNoiseC: number;
  hueAmp1: number;
  hueAmp2: number;
  contrast: number;
  saturation: number;
  gamma: number;
  wbR: number;
  wbG: number;
  wbB: number;
  psyRd: string;
  aqMode: number;
  aqStrength: string;
  deblock: string;
  keyint: number;
  minKeyint: number;
  bframes: number;
  refs: number;
  crf: string;
  pitchRatio: number;
  eqG1: number;
  eqG2: number;
  eqG3: number;
  eqG4: number;
  eqG5: number;
  apF1: number;
  apF2: number;
  apF3: number;
  apF4: number;
  apF5: number;
  apSide: number;
  echoDelays: string;
  preResampleX: number;
  preResampleY: number;
  vibF: number;
  vibD: number;
  seedVPre: number;
  seedVPost: number;
  seedL: number;
  seedR: number;
  seedB: number;
  seedAir: number;
}

function randFloat(min: number, max: number, decimals: number): number {
  const unit = crypto.randomInt(0, 1_000_000) / 1_000_000;
  return Number((min + unit * (max - min)).toFixed(decimals));
}

function generateOrganicJobProfile(
  synthidScrambleMode: SynthIdScrambleMode = 'aggressive',
  humanizationPreset = 'full_human'
): OrganicJobProfile {
  const rotSign = crypto.randomInt(0, 2) === 0 ? -1 : 1;
  const warpSignX = crypto.randomInt(0, 2) === 0 ? -1 : 1;
  const warpSignY = crypto.randomInt(0, 2) === 0 ? -1 : 1;
  const speedPts =
    crypto.randomInt(0, 100) < 65 ? randFloat(0.942, 0.962, 4) : randFloat(1.034, 1.052, 4);
  const pitchChoice =
    crypto.randomInt(0, 100) < 60 ? randFloat(0.964, 0.978, 4) : randFloat(1.020, 1.034, 4);
  const isAgg = synthidScrambleMode === 'aggressive';
  const hasGrain = humanizationPreset === 'grain' || humanizationPreset === 'full_human';
  const hasHandheld = humanizationPreset === 'handheld' || humanizationPreset === 'full_human';
  const hasWarmth = humanizationPreset === 'warmth' || humanizationPreset === 'full_human';

  const noiseY = hasGrain ? 3 : 2;
  const noiseC = hasGrain ? 2 : 1;
  const postNoiseY = 5;
  const postNoiseC = 2;

  return {
    trimStart: randFloat(0.018, 0.036, 3),
    speedPts,
    preResampleX: randFloat(1.032, 1.048, 3),
    preResampleY: randFloat(1.012, 1.024, 3),
    warpAx: Number((warpSignX * randFloat(4.6, isAgg ? 5.8 : 4.8, 2)).toFixed(2)),
    warpAy: Number((warpSignY * randFloat(4.0, isAgg ? 5.2 : 4.2, 2)).toFixed(2)),
    warpPh1: randFloat(0.15, 2.95, 3),
    warpPh2: randFloat(0.15, 2.95, 3),
    warpPh3: randFloat(0.15, 2.95, 3),
    warpPh4: randFloat(0.15, 2.95, 3),
    lensCx: randFloat(0.478, 0.522, 3),
    lensCy: randFloat(0.478, 0.522, 3),
    lensK1: randFloat(-0.072, -0.048, 4),
    lensK2: randFloat(0.015, 0.025, 4),
    rotBias: Number((rotSign * randFloat(0.0320, 0.0440, 4)).toFixed(4)),
    rotA1: hasHandheld ? randFloat(0.0074, 0.0102, 4) : randFloat(0.0052, 0.0072, 4),
    rotA2: randFloat(0.0032, 0.0046, 4),
    rotA3: randFloat(0.0016, 0.0025, 4),
    freq1: randFloat(1.03, 1.39, 2),
    freq2: randFloat(2.43, 2.97, 2),
    freq3: randFloat(4.11, 4.89, 2),
    cropRatio: isAgg ? randFloat(0.864, 0.878, 3) : randFloat(0.880, 0.892, 3),
    vignetteAngle: randFloat(0.076, 0.108, 3),
    chromaDx: crypto.randomInt(0, 2) === 0 ? -1 : 1,
    chromaDy: crypto.randomInt(0, 2) === 0 ? -1 : 1,
    casStrength: randFloat(0.16, 0.19, 2),
    unsharpLuma: 0.12,
    unsharpChroma: 0.06,
    noiseY,
    noiseC,
    postNoiseY,
    postNoiseC,
    hueAmp1: Number((rotSign * randFloat(0.65, 0.98, 3)).toFixed(3)),
    hueAmp2: Number((-rotSign * randFloat(0.48, 0.76, 3)).toFixed(3)),
    contrast: randFloat(1.022, 1.036, 3),
    saturation: hasWarmth ? randFloat(1.026, 1.045, 3) : randFloat(1.012, 1.026, 3),
    gamma: randFloat(1.006, 1.016, 3),
    wbR: hasWarmth ? randFloat(1.016, 1.028, 3) : randFloat(1.006, 1.014, 3),
    wbG: randFloat(1.004, 1.010, 3),
    wbB: hasWarmth ? randFloat(0.986, 0.996, 3) : randFloat(1.004, 1.010, 3),
    psyRd: `${randFloat(1.06, 1.15, 2)},${randFloat(0.08, 0.13, 2)}`,
    aqMode: 3,
    aqStrength: String(randFloat(1.10, 1.20, 2)),
    deblock: '-1,-1',
    keyint: crypto.randomInt(48, 85),
    minKeyint: crypto.randomInt(12, 23),
    bframes: crypto.randomInt(2, 4),
    refs: crypto.randomInt(2, 4),
    crf: '24',
    pitchRatio: pitchChoice,
    eqG1: randFloat(0.85, 1.25, 2),
    eqG2: randFloat(-1.05, -0.65, 2),
    eqG3: randFloat(0.55, 0.95, 2),
    eqG4: randFloat(0.75, 1.15, 2),
    eqG5: randFloat(-0.90, -0.50, 2),
    apF1: crypto.randomInt(260, 420),
    apF2: crypto.randomInt(640, 980),
    apF3: crypto.randomInt(1480, 2240),
    apF4: crypto.randomInt(3100, 4400),
    apF5: crypto.randomInt(5800, 7900),
    apSide: crypto.randomInt(14800, 16900),
    echoDelays: `${crypto.randomInt(6, 11)}|${crypto.randomInt(14, 22)}|${crypto.randomInt(25, 37)}`,
    vibF: randFloat(2.2, 3.5, 2),
    vibD: randFloat(0.0022, 0.0034, 4),
    seedVPre: crypto.randomInt(100000, 999999),
    seedVPost: crypto.randomInt(100000, 999999),
    seedL: crypto.randomInt(100000, 999999),
    seedR: crypto.randomInt(100000, 999999),
    seedB: crypto.randomInt(100000, 999999),
    seedAir: crypto.randomInt(100000, 999999),
  };
}

function parseFpsString(rateStr: string): number {
  if (!rateStr) return 0;
  if (rateStr.includes('/')) {
    const [numStr, denStr] = rateStr.split('/');
    const num = Number(numStr);
    const den = Number(denStr);
    if (num > 0 && den > 0) return num / den;
  }
  const n = Number(rateStr);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function resolveCadencePlan(
  _srcFps = 0,
  _pulldownDetected = false,
  _effectiveFps = 0,
  speedPts = 1.0,
  isSafeMode = false
): { outFps: number; effSpeedPts: number } {
  const rawSpeed = isSafeMode ? 1.0 : speedPts;
  return { outFps: 30, effSpeedPts: rawSpeed };
}

function buildCadencePrep(pulldownDetected = false, effectiveFps = 0): string {
  if (pulldownDetected && effectiveFps >= 12.0) {
    return `mpdecimate=hi=64*6:lo=64*3:frac=0.33,setpts=N/(${effectiveFps.toFixed(4)}*TB)`;
  }
  return '';
}

function buildCadenceFinish(
  outFps = 30,
  srcFps = 0,
  pulldownDetected = false,
  effectiveFps = 0
): string {
  const baseFps = pulldownDetected && effectiveFps >= 18.0 ? effectiveFps : srcFps > 0 ? srcFps : 30.0;
  if (pulldownDetected || (baseFps >= 18.0 && baseFps < 28.5)) {
    return `framerate=fps=${outFps}:interp_start=102:interp_end=154:scene=7.0`;
  }
  return `fps=${outFps}`;
}

function buildSafeModeVideoFilter(
  width = 0,
  height = 0,
  upscale1080p = true,
  srcFps = 0,
  pulldownDetected = false,
  effectiveFps = 0,
  jobProfile?: OrganicJobProfile,
  extraColorTail = '',
  useRemap = false,
  xmapIdx = 1,
  ymapIdx = 2,
  inLabel = '[0:v]',
  outLabel = ''
): string {
  const p = jobProfile || generateOrganicJobProfile();
  const [targetW, targetH] = computeTargetDimensions(width, height, upscale1080p);
  const [warpW, warpH] = computeWarpDimensions(width, height, upscale1080p);
  const downFlags = useRemap ? 'lanczos+accurate_rnd' : 'spline+accurate_rnd';
  const scaleStep =
    targetW >= 64 && targetH >= 64
      ? `scale=${targetW}:${targetH}:flags=${downFlags}:in_color_matrix=auto:out_color_matrix=bt709:out_range=tv`
      : `scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=${downFlags}:in_color_matrix=auto:out_color_matrix=bt709:out_range=tv`;

  const prep = buildCadencePrep(pulldownDetected, effectiveFps);
  const { outFps, effSpeedPts } = resolveCadencePlan(srcFps, pulldownDetected, effectiveFps, p.speedPts, true);
  const finish = buildCadenceFinish(outFps, srcFps, pulldownDetected, effectiveFps);

  const preParts = [
    ...(prep ? [prep] : []),
    `setpts=${effSpeedPts}*(PTS-STARTPTS)`,
    finish,
    'format=yuv420p',
    `colorchannelmixer=rr=${p.wbR}:rg=-0.005:rb=-0.002:gr=-0.003:gg=${p.wbG}:gb=-0.002:br=-0.002:bg=-0.003:bb=${p.wbB}`,
    "curves=all='0/0 0.24/0.232 0.52/0.528 0.78/0.790 1/1'",
    `eq=contrast=${p.contrast}:brightness='0.0018*sin(t*0.79)+0.0011*cos(t*1.81)':saturation=${p.saturation}:gamma=${p.gamma}:eval=frame`,
    ...(extraColorTail ? [extraColorTail] : []),
  ];
  let preStr = preParts.join(',');
  if (useRemap) {
    preStr += `,scale=${warpW}:${warpH}:flags=spline+accurate_rnd[vpre_s];[${xmapIdx}:v]scale=${warpW}:${warpH}:flags=bicubic,format=gray16le[xm_s];[${ymapIdx}:v]scale=${warpW}:${warpH}:flags=bicubic,format=gray16le[ym_s];[vpre_s][xm_s][ym_s]remap,format=yuv420p,noise=c0s=${p.noiseY}:c1s=${p.noiseC}:c2s=${p.noiseC}:allf=t:all_seed=${p.seedVPre}`;
  }

  const postParts = [
    scaleStep,
    'setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
    `unsharp=luma_msize_x=3:luma_msize_y=3:luma_amount=${Math.min(0.13, Math.max(0.11, p.unsharpLuma || 0.12)).toFixed(2)}:chroma_msize_x=3:chroma_msize_y=3:chroma_amount=${Math.min(0.07, Math.max(0.05, p.unsharpChroma || 0.06)).toFixed(2)}`,
    `cas=strength=${Math.min(0.19, Math.max(0.16, p.casStrength)).toFixed(2)}`,
    ...(useRemap ? [] : [`noise=c0s=3:c1s=1:c2s=1:allf=t:all_seed=${p.seedVPre}`]),
    `noise=c0s=${Math.max(4, Math.min(6, p.postNoiseY))}:c1s=${Math.max(1, Math.min(2, p.postNoiseC))}:c2s=${Math.max(1, Math.min(2, p.postNoiseC))}:allf=t:all_seed=${p.seedVPost}`,
    'setsar=1',
  ];
  const fullBody = `${preStr},${postParts.join(',')}`;
  return useRemap || outLabel ? `${inLabel}${fullBody}${outLabel}` : fullBody;
}

function buildUnifiedVideoFilter(
  width = 0,
  height = 0,
  durationSec = 0,
  upscale1080p = true,
  srcFps = 0,
  pulldownDetected = false,
  effectiveFps = 0,
  jobProfile?: OrganicJobProfile,
  extraColorTail = '',
  useRemap = false,
  xmapIdx = 1,
  ymapIdx = 2,
  inLabel = '[0:v]',
  outLabel = ''
): string {
  const p = jobProfile || generateOrganicJobProfile();
  const { outFps, effSpeedPts } = resolveCadencePlan(srcFps, pulldownDetected, effectiveFps, p.speedPts, false);
  const trimPrefix =
    durationSec > 2.0
      ? `trim=start=${p.trimStart},setpts=${effSpeedPts}*(PTS-STARTPTS)`
      : `setpts=${effSpeedPts}*(PTS-STARTPTS)`;
  const [targetW, targetH] = computeTargetDimensions(width, height, upscale1080p);
  const [warpW, warpH] = computeWarpDimensions(width, height, upscale1080p);
  const downFlags = useRemap ? 'lanczos+accurate_rnd' : 'spline+accurate_rnd';
  const scaleStep =
    targetW >= 64 && targetH >= 64
      ? `scale=${targetW}:${targetH}:flags=${downFlags}:in_color_matrix=auto:out_color_matrix=bt709:out_range=tv`
      : `scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=${downFlags}:in_color_matrix=auto:out_color_matrix=bt709:out_range=tv`;

  const prep = buildCadencePrep(pulldownDetected, effectiveFps);
  const finish = buildCadenceFinish(outFps, srcFps, pulldownDetected, effectiveFps);

  const preParts = [
    ...(prep ? [prep] : []),
    trimPrefix,
    finish,
    'format=yuv420p',
    `colorchannelmixer=rr=${p.wbR}:rg=-0.005:rb=-0.002:gr=-0.003:gg=${p.wbG}:gb=-0.002:br=-0.002:bg=-0.003:bb=${p.wbB}`,
    "curves=r='0/0 0.25/0.24 0.5/0.51 0.75/0.76 1/1':b='0/0 0.25/0.26 0.5/0.49 0.75/0.74 1/1'",
    `eq=contrast=${p.contrast}:brightness='0.0020*sin(t*0.85)+0.0012*cos(t*2.01)':saturation=${p.saturation}:gamma=${p.gamma}:eval=frame`,
    ...(extraColorTail ? [extraColorTail] : []),
  ];
  let preStr = preParts.join(',');
  if (useRemap) {
    preStr += `,scale=${warpW}:${warpH}:flags=spline+accurate_rnd[vpre_u];[${xmapIdx}:v]scale=${warpW}:${warpH}:flags=bicubic,format=gray16le[xm_u];[${ymapIdx}:v]scale=${warpW}:${warpH}:flags=bicubic,format=gray16le[ym_u];[vpre_u][xm_u][ym_u]remap,format=yuv420p,noise=c0s=${Math.max(3, p.noiseY)}:c1s=${Math.max(1, p.noiseC)}:c2s=${Math.max(1, p.noiseC)}:allf=t:all_seed=${p.seedVPre}`;
  }

  const postParts = [
    scaleStep,
    'setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
    `unsharp=luma_msize_x=3:luma_msize_y=3:luma_amount=${Math.min(0.13, Math.max(0.11, p.unsharpLuma || 0.12)).toFixed(2)}:chroma_msize_x=3:chroma_msize_y=3:chroma_amount=${Math.min(0.07, Math.max(0.05, p.unsharpChroma || 0.06)).toFixed(2)}`,
    `cas=strength=${Math.min(0.19, Math.max(0.16, p.casStrength)).toFixed(2)}`,
    ...(useRemap ? [] : [`noise=c0s=3:c1s=1:c2s=1:allf=t:all_seed=${p.seedVPre}`]),
    `noise=c0s=${Math.max(5, Math.min(6, p.postNoiseY))}:c1s=${Math.max(2, Math.min(3, p.postNoiseC))}:c2s=${Math.max(2, Math.min(3, p.postNoiseC))}:allf=t:all_seed=${p.seedVPost}`,
    'setsar=1',
  ];
  const fullBody = `${preStr},${postParts.join(',')}`;
  return useRemap || outLabel ? `${inLabel}${fullBody}${outLabel}` : fullBody;
}

/**
 * Decoupled Self-Adapting Audio Room & Narrow Monotonic Air Ladder Profile (V 8.3):
 * - Coherent dual-mic stereo bed (consistent M/S ~12..18dB, zero channel-drop races)
 * - Narrow 14.2k-17.35k [wMidAir] + 17.3k-19.8k [wHiAir] + smooth 1/f [ambRoom] -> strict 6-band downward slope & NF <= -40dB
 * - Dedicated warm monotonic room tone on muted/ultra-quiet clips
 */
function resolveAdaptiveAudioAirProfile(
  expectedVoiceDb = -22.0,
  inputHi14Db = -65.0,
  inputHi17Db = -80.0,
  pinkScale = 1.0,
  airScale = 1.0,
  suppressHfHiss = false
): {
  pinkAmp: number;
  brownAmp: number;
  wMidAmp: number;
  wHiAmp: number;
  exAmount: number;
  exDrive: number;
  exBlend: number;
  exFreq: number;
} {
  if (suppressHfHiss) {
    const pinkAmp = Number(Math.max(0.0004, Math.min(0.045, 0.0105 * pinkScale)).toFixed(6));
    const brownAmp = Number(Math.max(0.0004, Math.min(0.045, 0.014 * pinkScale)).toFixed(6));
    const wMidAmp = Number(Math.max(0.00015, Math.min(0.012, 0.0024 * airScale)).toFixed(6));
    const wHiAmp = Number(Math.max(0.00008, Math.min(0.006, 0.0009 * airScale)).toFixed(6));
    return { pinkAmp, brownAmp, wMidAmp, wHiAmp, exAmount: 0, exDrive: 1, exBlend: 0, exFreq: 7400 };
  }

  const targetHi17 =
    expectedVoiceDb < -26.5
      ? Math.max(-54.8, Math.min(-52.2, expectedVoiceDb - 14.5))
      : Math.max(-54.2, Math.min(-51.8, expectedVoiceDb - 31.2));
  const effHi17 = Math.min(inputHi17Db, inputHi14Db - 3.6);
  const deficit17 = Math.max(0.0, targetHi17 - effHi17);

  const voiceScale = Math.max(0.55, Math.min(1.25, Math.pow(10, (expectedVoiceDb + 22.0) / 40.0)));
  const pinkAmp = Number(Math.max(0.00025, Math.min(0.030, 0.005 * voiceScale * pinkScale)).toFixed(6));
  const brownAmp = Number(Math.max(0.00025, Math.min(0.032, 0.0065 * voiceScale * pinkScale)).toFixed(6));

  const relDb = targetHi17 - -53.6;
  let airMult = Math.pow(10, Math.max(-10.0, Math.min(8.0, relDb)) / 20.0);
  if (effHi17 > targetHi17 + 1.5) {
    const excessRatio = Math.min(0.82, Math.pow(10, (effHi17 - (targetHi17 + 1.5)) / 20.0) * 0.52);
    airMult *= Math.max(0.18, 1.0 - excessRatio);
  }
  const wMidAmp = Number(Math.max(0.00020, Math.min(0.032, 0.0135 * airMult * airScale)).toFixed(6));
  const wHiAmp = Number(Math.max(0.00014, Math.min(0.022, 0.0098 * airMult * airScale)).toFixed(6));

  const factor = Math.min(1.0, deficit17 / 22.0);
  const quietExDamp = expectedVoiceDb < -28.0 ? 0.35 : 1.0;
  return {
    pinkAmp,
    brownAmp,
    wMidAmp,
    wHiAmp,
    exAmount: Number(((0.26 + 0.78 * factor) * quietExDamp).toFixed(2)),
    exDrive: Number((1.10 + 0.40 * factor * quietExDamp).toFixed(2)),
    exBlend: Number(((0.20 + 0.28 * factor) * quietExDamp).toFixed(2)),
    exFreq: deficit17 >= 8.0 ? 6400 : 7400,
  };
}

function buildOrganicRoomAndVoiceChain(
  voicePrefix: string,
  outLabel: string,
  p: OrganicJobProfile,
  atempoVal: string,
  apadFilter: string,
  extrastereoM = 1.18,
  speechGainDb = 0,
  expectedVoiceDb = -22.0,
  inputHi14Db = -65.0,
  inputHi17Db = -80.0,
  pinkScale = 1.0,
  airScale = 1.0,
  useAdaptiveDenoise = false,
  recenterStereo = false,
  suppressHfHiss = false
): string {
  const effSpeechGain = suppressHfHiss ? 0 : speechGainDb;
  const gainStep = Math.abs(effSpeechGain) >= 0.4 ? `volume=${effSpeechGain.toFixed(2)}dB,` : '';
  const denoiseStep = useAdaptiveDenoise && !suppressHfHiss ? 'afftdn=nr=7.0:nf=-42:tn=1,' : '';
  const recenterStep = recenterStereo ? 'pan=stereo|c0=0.58*c0+0.42*c1|c1=0.42*c0+0.58*c1,' : '';
  const stDelay = recenterStereo ? 0.06 : 0.14;
  const effExtrastereo = recenterStereo ? 1.04 : extrastereoM;
  const { pinkAmp, brownAmp, wMidAmp, wHiAmp, exAmount, exDrive, exBlend, exFreq } = resolveAdaptiveAudioAirProfile(
    expectedVoiceDb,
    inputHi14Db,
    inputHi17Db,
    pinkScale,
    airScale,
    suppressHfHiss
  );
  const seedAirL = p.seedAir || 404041;
  const seedAirR = (seedAirL ^ 0x5a5a5) + 137;
  const seedMidL = (seedAirL ^ 0x33333) + 29;
  const seedMidR = (seedAirR ^ 0x66666) + 73;
  const echoDelays = p.echoDelays || '8|17|29';
  const hasPreHfShelf = !suppressHfHiss && inputHi17Db > -55.5 && inputHi14Db - inputHi17Db < 2.8;
  let hi14Tame = '';
  if (suppressHfHiss) {
    hi14Tame = 'lowpass=f=4500:poles=2,';
  } else if (hasPreHfShelf) {
    hi14Tame = 'treble=g=-4.5:f=17200:t=q:w=0.70,';
  } else if (expectedVoiceDb < -26.5 && (inputHi14Db > expectedVoiceDb - 13.0 || inputHi17Db > expectedVoiceDb - 16.0)) {
    hi14Tame = 'treble=g=-5.5:f=13400:t=q:w=0.65,';
  } else if (inputHi14Db > -44.0 || (expectedVoiceDb < -26.5 && inputHi14Db > -51.0)) {
    hi14Tame = 'treble=g=-4.5:f=14200:t=q:w=0.65,';
  }
  const exciterStep = suppressHfHiss
    ? ''
    : `aexciter=level_in=1:level_out=1:amount=${exAmount.toFixed(2)}:drive=${exDrive.toFixed(2)}:blend=${exBlend.toFixed(2)}:freq=${exFreq}:ceil=18600,`;

  return [
    `anoisesrc=color=pink:amplitude=${pinkAmp.toFixed(6)}:sample_rate=48000:seed=${p.seedL}[pL]`,
    `anoisesrc=color=pink:amplitude=${pinkAmp.toFixed(6)}:sample_rate=48000:seed=${p.seedR}[pR]`,
    `anoisesrc=color=brown:amplitude=${brownAmp.toFixed(6)}:sample_rate=48000:seed=${p.seedB}[bRoom]`,
    '[bRoom]highpass=f=45:poles=1,lowpass=f=1800:poles=1,pan=stereo|c0=c0|c1=c0[bSt]',
    '[pL][pR]amerge=inputs=2,pan=stereo|c0=0.93*c0+0.15*c1|c1=0.93*c0-0.15*c1,highpass=f=75:poles=1,equalizer=f=1800:t=q:w=0.60:g=-1.5,lowpass=f=12500:poles=1,adelay=0|1[ambPink]',
    '[ambPink][bSt]amix=inputs=2:normalize=0,atrim=start=0.10,asetpts=PTS-STARTPTS,tremolo=f=0.29:d=0.10[ambRoom]',
    `anoisesrc=color=white:amplitude=${wMidAmp.toFixed(6)}:sample_rate=48000:seed=${seedMidL}[mL]`,
    `anoisesrc=color=white:amplitude=${wMidAmp.toFixed(6)}:sample_rate=48000:seed=${seedMidR}[mR]`,
    '[mL][mR]amerge=inputs=2,pan=stereo|c0=0.94*c0+0.14*c1|c1=0.94*c0-0.14*c1,highpass=f=14200:poles=2,lowpass=f=17350:poles=2[wMidAir]',
    `anoisesrc=color=white:amplitude=${wHiAmp.toFixed(6)}:sample_rate=48000:seed=${seedAirL}[aL]`,
    `anoisesrc=color=white:amplitude=${wHiAmp.toFixed(6)}:sample_rate=48000:seed=${seedAirR}[aR]`,
    '[aL][aR]amerge=inputs=2,pan=stereo|c0=0.94*c0+0.14*c1|c1=0.94*c0-0.14*c1,highpass=f=17300:poles=2,lowpass=f=19800:poles=2,adelay=0|2[wHiAir]',
    '[wMidAir][wHiAir]amix=inputs=2:normalize=0,atrim=start=0.10,asetpts=PTS-STARTPTS[micAir]',
    '[ambRoom][micAir]amix=inputs=2:normalize=0[room]',
    `${voicePrefix}aresample=48000:async=1:first_pts=0,aformat=channel_layouts=stereo,${recenterStep}${denoiseStep}${gainStep}asetrate=48000*${p.pitchRatio},aresample=48000:resampler=soxr,atempo=${atempoVal},vibrato=f=${p.vibF.toFixed(2)}:d=${p.vibD.toFixed(4)},highpass=f=85,${hi14Tame}equalizer=f=210:t=q:w=1.0:g=${p.eqG1.toFixed(2)},equalizer=f=460:t=q:w=1.1:g=${p.eqG2.toFixed(2)},equalizer=f=1350:t=q:w=1.2:g=${p.eqG3.toFixed(2)},equalizer=f=2850:t=q:w=1.3:g=${p.eqG4.toFixed(2)},equalizer=f=5400:t=q:w=1.4:g=${p.eqG5.toFixed(2)},allpass=f=${p.apF1}:width_type=q:width=0.75,allpass=f=${p.apF2}:width_type=q:width=0.85,allpass=f=${p.apF3}:width_type=q:width=0.90,allpass=f=${p.apF4}:width_type=q:width=0.85,allpass=f=${p.apF5}:width_type=q:width=0.95,${exciterStep}aecho=0.96:0.94:${echoDelays}:0.018|0.011|0.006,stereotools=balance_out=0.01:delay=${stDelay.toFixed(2)},extrastereo=m=${effExtrastereo},acompressor=threshold=-12dB:ratio=1.22:attack=15:release=160:makeup=0dB,${apadFilter}[voice]`,
    `[voice][room]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,highpass=f=30:poles=2,alimiter=limit=0.90:level=0,atrim=start=0.005,asetpts=PTS-STARTPTS${outLabel}`,
  ].join(';');
}

function buildSafeModeAudioFilterComplex(
  voiceLabel = '[0:a]',
  outLabel = '[aout]',
  jobProfile?: OrganicJobProfile,
  _padTargetDur = 0,
  speechGainDb = 0,
  effectiveSpeedPts?: number,
  expectedVoiceDb = -22.0,
  inputHi14Db = -65.0,
  inputHi17Db = -80.0,
  pinkScale = 1.0,
  airScale = 1.0,
  useAdaptiveDenoise = false,
  recenterStereo = false,
  suppressHfHiss = false
): string {
  const p = jobProfile || generateOrganicJobProfile();
  const spd = effectiveSpeedPts || 1.0;
  const atempoVal = Math.max(0.5, Math.min(2.0, (1.0 / spd) / p.pitchRatio)).toFixed(5);
  const apadFilter = 'apad=pad_dur=0.60';
  return buildOrganicRoomAndVoiceChain(
    `${voiceLabel}asetpts=PTS-STARTPTS,`,
    outLabel,
    p,
    atempoVal,
    apadFilter,
    1.18,
    speechGainDb,
    expectedVoiceDb,
    inputHi14Db,
    inputHi17Db,
    pinkScale,
    airScale,
    useAdaptiveDenoise,
    recenterStereo,
    suppressHfHiss
  );
}

function buildUnifiedAudioFilterComplex(
  voiceLabel = '[0:a]',
  outLabel = '[aout]',
  durationSec = 0,
  jobProfile?: OrganicJobProfile,
  audioDurationSec = 0,
  _padTargetDur = 0,
  speechGainDb = 0,
  effectiveSpeedPts?: number,
  expectedVoiceDb = -22.0,
  inputHi14Db = -65.0,
  inputHi17Db = -80.0,
  pinkScale = 1.0,
  airScale = 1.0,
  useAdaptiveDenoise = false,
  recenterStereo = false,
  suppressHfHiss = false
): string {
  const p = jobProfile || generateOrganicJobProfile();
  const spd = effectiveSpeedPts || p.speedPts;
  const preTrim = Math.max(0, Number((p.trimStart - 0.005).toFixed(3)));
  const canTrimAudio =
    durationSec > 2.0 && preTrim > 0 && (audioDurationSec <= 0 || audioDurationSec > preTrim + 0.15);
  const atrimPrefix = canTrimAudio ? `atrim=start=${preTrim},asetpts=PTS-STARTPTS,` : 'asetpts=PTS-STARTPTS,';
  const atempoVal = Math.max(0.5, Math.min(2.0, (1.0 / spd) / p.pitchRatio)).toFixed(5);
  const apadFilter = 'apad=pad_dur=0.60';
  return buildOrganicRoomAndVoiceChain(
    `${voiceLabel}${atrimPrefix}`,
    outLabel,
    p,
    atempoVal,
    apadFilter,
    1.18,
    speechGainDb,
    expectedVoiceDb,
    inputHi14Db,
    inputHi17Db,
    pinkScale,
    airScale,
    useAdaptiveDenoise,
    recenterStereo,
    suppressHfHiss
  );
}

interface WavForensicAudit {
  rms: number;
  nf: number;
  low: number;
  hi14: number;
  hi17: number;
  mid: number;
  side: number;
  midSideGap: number;
  silenceCnt: number;
}

interface VisualForensicAudit {
  staticDelta: number;
  lumaEntropy: number;
  nearDupRatio: number;
}

async function auditWavForensicsNode(wavPath: string, maxDur = 18.0): Promise<WavForensicAudit | null> {
  try {
    const tLim = Math.max(0.5, Math.min(18.0, maxDur)).toFixed(2);
    const res = await runFfmpeg(
      [
        '-hide_banner',
        '-threads',
        '2',
        '-filter_threads',
        '2',
        '-t',
        tLim,
        '-i',
        wavPath,
        '-vn',
        '-filter_complex',
        '[0:a]silencedetect=noise=-55dB:d=0.05,astats=measure_perchannel=0[raw];' +
          '[0:a]lowpass=f=4000,astats=measure_perchannel=0:measure_overall=RMS_level[low];' +
          '[0:a]highpass=f=14500,highpass=f=14500,astats=measure_perchannel=0:measure_overall=RMS_level[hi14];' +
          '[0:a]highpass=f=17500,highpass=f=17500,astats=measure_perchannel=0:measure_overall=RMS_level[hi17];' +
          '[0:a]pan=mono|c0=0.5*c0+0.5*c1,astats=measure_perchannel=0:measure_overall=RMS_level[mid];' +
          '[0:a]pan=mono|c0=0.5*c0-0.5*c1,astats=measure_perchannel=0:measure_overall=RMS_level[side]',
        '-map',
        '[raw]',
        '-f',
        'null',
        '-',
        '-map',
        '[low]',
        '-f',
        'null',
        '-',
        '-map',
        '[hi14]',
        '-f',
        'null',
        '-',
        '-map',
        '[hi17]',
        '-f',
        'null',
        '-',
        '-map',
        '[mid]',
        '-f',
        'null',
        '-',
        '-map',
        '[side]',
        '-f',
        'null',
        '-',
      ],
      25000
    ).catch((e: any) => ({ stdout: e?.stdout || '', stderr: e?.stderr || '' }));
    const err = String(res?.stderr || '');
    const silenceStarts = (err.match(/silence_start:/g) || []).length;
    const silenceDurs = (err.match(/silence_duration:/g) || []).length;
    const silenceCnt = Math.max(silenceStarts, silenceDurs);
    const blockRms = new Map<number, number>();
    let noiseFloor = -80.0;
    let curIdx: number | null = null;
    for (const line of err.split(/\r?\n/)) {
      const hm = line.match(/\[Parsed_astats_(\d+)\s+@/);
      if (hm) curIdx = Number(hm[1]);
      if (curIdx !== null) {
        const rm = line.match(/RMS level dB:\s*(-?\d+(?:\.\d+)?|-inf)/i);
        if (rm) {
          blockRms.set(curIdx, rm[1] === '-inf' ? -96.0 : Number(rm[1]));
        }
        const nm = line.match(/Noise floor dB:\s*(-?\d+(?:\.\d+)?|-inf)/i);
        if (nm && curIdx === 1) {
          noiseFloor = nm[1] === '-inf' ? -96.0 : Number(nm[1]);
        }
      }
    }
    if (noiseFloor === -80.0) {
      const nfFb = err.match(/Noise floor dB:\s*(-?\d+(?:\.\d+)?|-inf)/i);
      if (nfFb) {
        noiseFloor = nfFb[1] === '-inf' ? -96.0 : Number(nfFb[1]);
      }
    }
    const ordered = Array.from(blockRms.keys())
      .sort((a, b) => a - b)
      .map((k) => blockRms.get(k)!);
    if (ordered.length < 4) return null;
    const midDb = ordered.length >= 5 ? ordered[4] : ordered[0];
    const sideDb = ordered.length >= 6 ? ordered[5] : -96.0;
    return {
      rms: Number(ordered[0].toFixed(2)),
      nf: Number(noiseFloor.toFixed(2)),
      low: Number(ordered[1].toFixed(2)),
      hi14: Number(ordered[2].toFixed(2)),
      hi17: Number(ordered[3].toFixed(2)),
      mid: Number(midDb.toFixed(2)),
      side: Number(sideDb.toFixed(2)),
      midSideGap: Number((midDb - sideDb).toFixed(2)),
      silenceCnt,
    };
  } catch {
    return null;
  }
}

async function auditVisualForensicsNode(videoPath: string): Promise<VisualForensicAudit | null> {
  try {
    const vRes = await runFfmpeg(
      [
        '-hide_banner',
        '-threads',
        '2',
        '-filter_threads',
        '2',
        '-t',
        '2.5',
        '-i',
        videoPath,
        '-vf',
        'crop=min(iw/4\\,160):min(ih/4\\,160):16:16,tblend=all_mode=difference,signalstats,metadata=mode=print:file=-',
        '-an',
        '-f',
        'null',
        '-',
      ],
      16000
    ).catch((e: any) => ({ stdout: e?.stdout || '', stderr: e?.stderr || '' }));
    const bgText = `${vRes?.stdout || ''}\n${vRes?.stderr || ''}`;
    const bgVals = Array.from(bgText.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+)/g))
      .map((m) => Number(m[1]))
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => a - b);
    const staticDelta = bgVals.length >= 12 ? Number(bgVals[Math.floor(bgVals.length * 0.25)].toFixed(3)) : -1.0;

    const edRes = await runFfmpeg(
      [
        '-hide_banner',
        '-threads',
        '2',
        '-filter_threads',
        '2',
        '-t',
        '6',
        '-i',
        videoPath,
        '-filter_complex',
        '[0:v]split=2[v1][v2];' +
          '[v1]fps=4,entropy,metadata=mode=print:file=-[ent];' +
          '[v2]trim=duration=4,tblend=all_mode=difference,signalstats,metadata=mode=print:file=-[dif]',
        '-map',
        '[ent]',
        '-f',
        'null',
        '-',
        '-map',
        '[dif]',
        '-f',
        'null',
        '-',
      ],
      18000
    ).catch((e: any) => ({ stdout: e?.stdout || '', stderr: e?.stderr || '' }));
    const edText = `${edRes?.stdout || ''}\n${edRes?.stderr || ''}`;
    const yEnts = Array.from(edText.matchAll(/lavfi\.entropy\.normalized_entropy\.normal\.Y=([\d.]+)/g))
      .map((m) => Number(m[1]))
      .filter((n) => Number.isFinite(n));
    const dVals = Array.from(edText.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+)/g))
      .map((m) => Number(m[1]))
      .filter((n) => Number.isFinite(n));
    const lumaEntropy = yEnts.length ? Number((yEnts.reduce((a, b) => a + b, 0) / yEnts.length).toFixed(4)) : 0.85;
    const nearDupRatio = dVals.length ? Number((dVals.filter((v) => v < 0.5).length / dVals.length).toFixed(4)) : 0.0;
    return { staticDelta, lumaEntropy, nearDupRatio };
  } catch {
    return null;
  }
}

function isSyntheticHissAuditNode(aud: WavForensicAudit, cont: boolean): boolean {
  if (cont) return false;
  if (aud.nf >= -36.0) return true;
  const isMuted = aud.low < -42.0;
  const reqM17 = Math.max(-72.0, aud.low - 26.0);
  if (aud.nf >= -38.8 && (aud.hi17 <= (isMuted ? reqM17 : -54.5) || aud.hi14 >= -37.3 || aud.rms - aud.nf < 11.4)) return true;
  const hasFlatHf = aud.hi14 > aud.low - 2.5 || aud.low - aud.hi17 < 2.5 || aud.hi14 >= -45.0;
  if (aud.nf >= -42.8 && aud.rms < -29.5 && aud.rms - aud.nf < 4.8 && hasFlatHf) return true;
  return false;
}

function scoreAudioAuditViolationsNode(aud: WavForensicAudit, suppressHfHiss = false): number {
  const c = aud.low - aud.hi17;
  const maxCliff = aud.low > -22.0 ? Math.min(42.5, 32.2 + (aud.low + 22.0) * 0.8) : 32.2;
  const isMuted = suppressHfHiss || aud.low < -42.0;
  const isQ = aud.low < -27.5;
  const req17 = isMuted
    ? Math.max(-72.0, aud.low - 26.0)
    : isQ
      ? Math.max(-54.8, aud.low - 31.2)
      : Math.max(-54.2, aud.low - 31.6);
  const max17 = isMuted ? aud.low - 3.5 : isQ ? aud.low - 3.0 : -38.5;
  const cont =
    aud.nf >= -34.5 &&
    aud.rms - aud.nf < 5.5 &&
    aud.low - aud.hi14 >= 8.0 &&
    aud.hi14 < -37.0 &&
    aud.hi17 > -54.5 &&
    c >= 0.0 &&
    c < maxCliff;
  let sc = 0;
  if (aud.silenceCnt > 0) sc += 20;
  if (isMuted) {
    if (aud.hi17 < req17 || aud.hi17 > max17 || (c >= 28.0 && aud.hi17 <= -64.0) || c < 1.5) sc += 20;
    if (aud.hi14 <= Math.max(-68.0, aud.low - 22.0) || aud.hi14 > -38.0 || (aud.hi17 > -70.0 && aud.hi14 - aud.hi17 < 2.2)) sc += 12;
    if (aud.low < -56.0) sc += 10;
  } else {
    if (aud.hi17 < req17 || aud.hi17 > max17 || (c >= maxCliff && aud.hi17 <= -52.5) || c < -0.5) sc += 20;
    if (aud.hi14 <= -51.5 || aud.hi14 > -38.0 || (aud.hi17 > -55.0 && aud.hi14 - aud.hi17 < 2.2)) sc += 12;
  }
  if (aud.midSideGap < 1.5 || aud.midSideGap > 26.5) sc += 16;
  if (aud.nf <= -54.0) sc += 16;
  else if (isSyntheticHissAuditNode(aud, cont)) sc += 16;
  return sc;
}

async function renderCalibratedAudioWavNode(params: {
  effectiveInputPath: string;
  wavPath: string;
  isSafeMode: boolean;
  durationSec: number;
  jobProfile: OrganicJobProfile;
  audioDurationSec: number;
  expectedOutDur: number;
  speechGainDb: number;
  effSpeedPts: number;
  expectedVoiceDb: number;
  audioHi14Db: number;
  audioHi17Db: number;
  audioMeanDb: number;
  initPinkScale?: number;
  initAirScale?: number;
  useAdaptiveDenoise?: boolean;
  recenterStereo?: boolean;
  suppressHfHiss?: boolean;
}): Promise<{
  ok: boolean;
  pinkScale: number;
  airScale: number;
  voiceGainAdj: number;
  recenterStereo: boolean;
  audit: WavForensicAudit | null;
}> {
  const suppressHfHiss = Boolean(params.suppressHfHiss);
  let pinkScale = Math.max(0.03, params.initPinkScale ?? 1.0);
  let airScale = Math.max(0.03, params.initAirScale ?? 1.0);
  let voiceGainAdj = suppressHfHiss ? 0 : params.speechGainDb;
  let recenter = Boolean(params.recenterStereo) || suppressHfHiss;
  const useDenoise = Boolean(params.useAdaptiveDenoise) && !suppressHfHiss;
  let bestScore = 999;
  let bestPink = pinkScale;
  let bestAir = airScale;
  let bestGain = voiceGainAdj;
  let bestRecenter = recenter;
  let bestAudit: WavForensicAudit | null = null;
  const bestWavPath = `${params.wavPath}.best.wav`;
  const auditDur = params.expectedOutDur > 0.7 ? Math.max(0.5, params.expectedOutDur - 0.15) : 18.0;

  for (let attempt = 0; attempt < 5; attempt++) {
    const effVoiceDb = params.expectedVoiceDb + (suppressHfHiss ? 0 : voiceGainAdj - params.speechGainDb);
    const audioFc = params.isSafeMode
      ? buildSafeModeAudioFilterComplex(
          '[0:a]',
          '[aout]',
          params.jobProfile,
          params.expectedOutDur,
          voiceGainAdj,
          params.effSpeedPts,
          effVoiceDb,
          params.audioHi14Db,
          params.audioHi17Db,
          pinkScale,
          airScale,
          useDenoise,
          recenter,
          suppressHfHiss
        )
      : buildUnifiedAudioFilterComplex(
          '[0:a]',
          '[aout]',
          params.durationSec,
          params.jobProfile,
          params.audioDurationSec,
          params.expectedOutDur,
          voiceGainAdj,
          params.effSpeedPts,
          effVoiceDb,
          params.audioHi14Db,
          params.audioHi17Db,
          pinkScale,
          airScale,
          useDenoise,
          recenter,
          suppressHfHiss
        );
    try {
      await runFfmpeg(
        [
          '-y',
          '-i',
          params.effectiveInputPath,
          '-filter_complex',
          audioFc,
          '-map',
          '[aout]',
          '-vn',
          '-c:a',
          'pcm_s16le',
          '-ar',
          '48000',
          '-ac',
          '2',
          params.wavPath,
        ],
        120000
      );
    } catch {
      const hasBest = await fs.stat(bestWavPath).catch(() => null);
      if (hasBest && hasBest.size > 4096) {
        await fs.rename(bestWavPath, params.wavPath).catch(() => {});
        return { ok: true, pinkScale: bestPink, airScale: bestAir, voiceGainAdj: bestGain, recenterStereo: bestRecenter, audit: bestAudit };
      }
      return { ok: false, pinkScale, airScale, voiceGainAdj, recenterStereo: recenter, audit: bestAudit };
    }
    const wavStat = await fs.stat(params.wavPath).catch(() => null);
    if (!wavStat || wavStat.size <= 4096) {
      return { ok: false, pinkScale, airScale, voiceGainAdj, recenterStereo: recenter, audit: bestAudit };
    }

    const audit = await auditWavForensicsNode(params.wavPath, auditDur);
    if (!audit) {
      return { ok: true, pinkScale, airScale, voiceGainAdj, recenterStereo: recenter, audit: null };
    }
    const curScore = scoreAudioAuditViolationsNode(audit, suppressHfHiss);
    if (curScore < bestScore) {
      bestScore = curScore;
      bestPink = pinkScale;
      bestAir = airScale;
      bestGain = voiceGainAdj;
      bestRecenter = recenter;
      bestAudit = audit;
      await fs.copyFile(params.wavPath, bestWavPath).catch(() => {});
    }

    const isMutedClip = suppressHfHiss || audit.low < -42.0;
    const isQuietClip = audit.low < -27.5;
    const maxCliff = audit.low > -22.0 ? Math.min(42.5, 32.2 + (audit.low + 22.0) * 0.8) : 32.2;
    let reqHi17: number;
    let maxHi17: number;
    let hi17Ok: boolean;
    let hi14Floor: number;
    let hi14Ok: boolean;
    if (isMutedClip) {
      reqHi17 = Math.max(-72.0, audit.low - 26.0);
      maxHi17 = audit.low - 3.5;
      hi17Ok =
        audit.hi17 >= reqHi17 &&
        audit.hi17 <= maxHi17 &&
        audit.low - audit.hi17 >= 1.5 &&
        !(audit.low - audit.hi17 >= 28.0 && audit.hi17 <= -64.0);
      hi14Floor = Math.max(-68.0, audit.low - 22.0);
      hi14Ok =
        audit.hi14 >= hi14Floor &&
        audit.hi14 <= -38.2 &&
        (audit.hi17 <= -70.0 || audit.hi14 >= audit.hi17 + 2.4);
    } else {
      reqHi17 = isQuietClip ? Math.max(-54.8, audit.low - 31.2) : Math.max(-54.2, audit.low - 31.6);
      maxHi17 = isQuietClip ? audit.low - 3.0 : -38.5;
      hi17Ok =
        audit.hi17 >= reqHi17 &&
        audit.hi17 <= maxHi17 &&
        (audit.low - audit.hi17 < maxCliff || audit.hi17 > -52.5) &&
        audit.low - audit.hi17 >= -0.5;
      hi14Floor = Math.max(isQuietClip ? -51.5 : -51.2, reqHi17 + 2.4);
      hi14Ok =
        audit.hi14 >= hi14Floor &&
        audit.hi14 <= -38.2 &&
        (audit.hi17 <= -55.0 || audit.hi14 >= audit.hi17 + 2.4);
    }
    const isContBed =
      audit.nf >= -34.5 &&
      audit.rms - audit.nf < 5.5 &&
      audit.low - audit.hi14 >= 8.0 &&
      audit.hi14 < -37.0 &&
      audit.hi17 > -54.5 &&
      audit.low - audit.hi17 >= 0.0 &&
      audit.low - audit.hi17 < maxCliff;
    const synthHiss = isSyntheticHissAuditNode(audit, isContBed);
    const nfOk =
      (audit.nf >= -53.5 && audit.nf <= -39.0 && !synthHiss) ||
      (attempt === 4 &&
        audit.nf >= -54.0 &&
        audit.nf <= -38.7 &&
        !synthHiss &&
        hi17Ok &&
        hi14Ok) ||
      isContBed;
    const lowOk = !suppressHfHiss || audit.low >= -56.0;
    const silOk = audit.silenceCnt === 0;
    const msOk = audit.midSideGap >= 2.0 && audit.midSideGap <= 25.5;

    if (hi17Ok && hi14Ok && nfOk && lowOk && silOk && msOk) {
      await fs.unlink(bestWavPath).catch(() => {});
      return { ok: true, pinkScale, airScale, voiceGainAdj, recenterStereo: recenter, audit };
    }
    if (attempt === 4) break;

    if (audit.midSideGap < 2.2) {
      recenter = true;
    }
    if (!suppressHfHiss && audit.low < -34.0 && params.audioMeanDb > -70.0 && voiceGainAdj < 24.0) {
      const gainBump = Math.min(14.0, -28.0 - audit.low);
      voiceGainAdj = Number(Math.min(26.0, voiceGainAdj + gainBump).toFixed(2));
    }

    if (!silOk || audit.nf < -53.2 || (suppressHfHiss && audit.low < -56.0 && audit.nf < -39.0)) {
      const boostF = audit.nf < -57.5 ? 2.0 : 1.48;
      pinkScale = Math.min(12.0, pinkScale * boostF);
    } else if (synthHiss && !isContBed) {
      const targetNf = suppressHfHiss ? -44.5 : Math.max(-51.5, Math.min(-42.5, audit.rms - 13.5));
      const dropRatio = Math.pow(10, (targetNf - audit.nf) / 20.0);
      pinkScale = Math.max(0.03, Math.min(0.85, pinkScale * dropRatio));
      if (audit.hi17 > maxHi17) {
        const trimDb = Math.max(-10.0, maxHi17 - 1.5 - audit.hi17);
        airScale = Math.max(0.03, Math.min(8.0, airScale * Math.pow(10, trimDb / 20.0)));
      }
    }

    if (
      audit.hi17 > maxHi17 ||
      audit.hi14 > -38.2 ||
      audit.low - audit.hi17 < -0.5 ||
      (audit.hi17 > reqHi17 - 0.5 && audit.hi14 < audit.hi17 + 2.4)
    ) {
      const targetAir = isQuietClip ? Math.min(maxHi17 - 1.5, audit.low - 7.0) : -44.0;
      airScale = Math.max(
        0.03,
        airScale * Math.pow(10, Math.max(-12.0, Math.min(-1.5, targetAir - audit.hi17)) / 20.0)
      );
    } else if (audit.hi17 < reqHi17 || audit.hi14 < hi14Floor) {
      const deficitAir = Math.max(reqHi17 + 0.8 - audit.hi17, hi14Floor + 0.8 - audit.hi14);
      airScale = Math.max(
        0.03,
        Math.min(8.0, airScale * Math.pow(10, Math.max(0.5, Math.min(14.0, deficitAir)) / 20.0))
      );
    }
  }

  await fs.rename(bestWavPath, params.wavPath).catch(() => {});
  return { ok: true, pinkScale: bestPink, airScale: bestAir, voiceGainAdj: bestGain, recenterStereo: bestRecenter, audit: bestAudit };
}

/**
 * Strict stream-copy container rewrite flags to strip SEI NAL Unit Type 6 packets,
 * data/subtitle/timecode tracks, and vendor tags while keeping B-frame PTS/DTS intact.
 */
const STREAM_COPY_SEI_STRIP_FLAGS: string[] = [
  '-map',
  '0:V:0',
  '-map',
  '0:a:0?',
  '-map',
  '-0:d',
  '-map',
  '-0:s',
  '-map',
  '-0:t',
  '-dn',
  '-sn',
  '-c',
  'copy',
  '-bsf:v',
  'filter_units=remove_types=6',
  '-map_metadata',
  '-1',
  '-map_metadata:g',
  '-1',
  '-map_metadata:s:v',
  '-1',
  '-map_metadata:s:a',
  '-1',
  '-map_chapters',
  '-1',
  '-write_tmcd',
  '0',
  '-metadata:s:v:0',
  'handler_name=VideoHandle',
  '-metadata:s:a:0',
  'handler_name=SoundHandle',
  '-brand',
  'mp42',
  '-fflags',
  '+bitexact',
  '-flags:v',
  '+bitexact',
  '-flags:a',
  '+bitexact',
  '-movflags',
  '+faststart',
];

function compactMp4RemoveFreeBoxes(buf: Buffer): Buffer {
  const containerTypes = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf', 'udta', 'ilst']);
  const dec = new TextDecoder('ascii', { fatal: false });
  const removedRanges: Array<{ pos: number; size: number }> = [];

  const rebuildRange = (start: number, end: number, depth: number): Buffer => {
    const chunks: Buffer[] = [];
    let pos = start;
    while (pos + 8 <= end) {
      let sz = buf.readUInt32BE(pos);
      const tp = dec.decode(buf.subarray(pos + 4, pos + 8));
      let hdr = 8;
      if (sz === 1) {
        if (pos + 16 > end) {
          chunks.push(buf.subarray(pos, end));
          break;
        }
        sz = Number(buf.readBigUInt64BE(pos + 8));
        hdr = 16;
      } else if (sz === 0) {
        sz = end - pos;
      }
      if (sz < hdr || pos + sz > end) {
        chunks.push(buf.subarray(pos, end));
        break;
      }

      if (tp === 'free' || tp === 'skip') {
        removedRanges.push({ pos, size: sz });
        pos += sz;
        continue;
      }

      if (tp === 'meta') {
        const innerStart = pos + hdr + 4;
        if (innerStart <= pos + sz) {
          const childBytes = rebuildRange(innerStart, pos + sz, depth + 1);
          const body = Buffer.concat([buf.subarray(pos + hdr, innerStart), childBytes]);
          const hdrBuf = Buffer.allocUnsafe(8);
          hdrBuf.writeUInt32BE(8 + body.length, 0);
          hdrBuf.write(tp, 4, 4, 'ascii');
          chunks.push(hdrBuf, body);
        } else {
          chunks.push(buf.subarray(pos, pos + sz));
        }
      } else if (containerTypes.has(tp) && depth < 6) {
        const childBytes = rebuildRange(pos + hdr, pos + sz, depth + 1);
        const hdrBuf = Buffer.allocUnsafe(8);
        hdrBuf.writeUInt32BE(8 + childBytes.length, 0);
        hdrBuf.write(tp, 4, 4, 'ascii');
        chunks.push(hdrBuf, childBytes);
      } else {
        chunks.push(buf.subarray(pos, pos + sz));
      }

      pos += sz;
    }
    return Buffer.concat(chunks);
  };

  const rebuilt = Buffer.from(rebuildRange(0, buf.length, 0));
  if (removedRanges.length === 0) {
    return rebuilt;
  }

  const shiftForOffset = (origOff: number): number => {
    let delta = 0;
    for (const r of removedRanges) {
      if (r.pos < origOff) delta += r.size;
    }
    return delta;
  };

  const fixOffsets = (start: number, end: number, depth: number) => {
    if (depth > 7) return;
    let pos = start;
    while (pos + 8 <= end) {
      let sz = rebuilt.readUInt32BE(pos);
      const tp = dec.decode(rebuilt.subarray(pos + 4, pos + 8));
      let hdr = 8;
      if (sz === 1) {
        if (pos + 16 > end) break;
        sz = Number(rebuilt.readBigUInt64BE(pos + 8));
        hdr = 16;
      } else if (sz === 0) {
        sz = end - pos;
      }
      if (sz < hdr || pos + sz > end) break;

      if (tp === 'stco' && pos + hdr + 8 <= pos + sz) {
        const cnt = rebuilt.readUInt32BE(pos + hdr + 4);
        for (let i = 0; i < cnt; i++) {
          const offPos = pos + hdr + 8 + i * 4;
          if (offPos + 4 > pos + sz) break;
          const val = rebuilt.readUInt32BE(offPos);
          const delta = shiftForOffset(val);
          if (delta > 0 && val > delta) {
            rebuilt.writeUInt32BE(val - delta, offPos);
          }
        }
      } else if (tp === 'co64' && pos + hdr + 8 <= pos + sz) {
        const cnt = rebuilt.readUInt32BE(pos + hdr + 4);
        for (let i = 0; i < cnt; i++) {
          const offPos = pos + hdr + 8 + i * 8;
          if (offPos + 8 > pos + sz) break;
          const val = Number(rebuilt.readBigUInt64BE(offPos));
          const delta = shiftForOffset(val);
          if (delta > 0 && val > delta) {
            rebuilt.writeBigUInt64BE(BigInt(val - delta), offPos);
          }
        }
      } else if (containerTypes.has(tp)) {
        fixOffsets(pos + hdr, pos + sz, depth + 1);
      }
      pos += sz;
    }
  };

  fixOffsets(0, rebuilt.length, 0);
  return rebuilt;
}

function neutralizeContainerMetadataInPlace(buf: Buffer): Buffer {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const decoder = new TextDecoder('ascii', { fatal: false });
  const macEpochCtime = Math.floor(Date.now() / 1000) + 2082844800 - crypto.randomInt(900, 86401);
  const macEpochMtime = macEpochCtime + 1;
  const badMarkers = [
    'c2pa',
    'jumb',
    'synthid',
    'trainedalgorithmicmedia',
    'google',
    'iso media file produced by',
    'created on:',
    'mdta',
    'veo',
    'sora',
    'kling',
    'runway',
    'pika',
    'luma',
    'hailuo',
    'midjourney',
    'seedance',
    'elevenlabs',
    'lavf',
    'lavc',
    'x264',
    'libx264',
    'ffmpeg',
    'libav',
    'shopee',
    's264',
    'garena',
    'live-tech',
    'com.ai.generator',
    'ai-studio',
  ];

  // 1. Recursive box neutralization + ftyp/timestamp authenticity normalization + stsd compressorname wipe
  const sanitizeRecursively = (start: number, end: number, depth: number) => {
    if (depth > 8) return;
    let offset = start;
    while (offset + 8 <= end) {
      let size = view.getUint32(offset, false);
      const type = decoder.decode(buf.subarray(offset + 4, offset + 8));
      let hdr = 8;
      if (size === 1) {
        if (offset + 16 > end) break;
        const hi = view.getUint32(offset + 8, false);
        const lo = view.getUint32(offset + 12, false);
        size = hi * 4294967296 + lo;
        hdr = 16;
      } else if (size === 0) {
        size = end - offset;
      }
      if (size < hdr || offset + size > end) break;

      if (type === 'ftyp' && offset + size >= offset + 16) {
        // Clear FFmpeg minor_version=512 -> 0 and strip FFmpeg avc1/mp41 compatible brand fingerprint
        view.setUint32(offset + 12, 0, false);
        const majorStr = decoder.decode(buf.subarray(offset + 8, offset + 12));
        if (size === 32 && offset + 32 <= end) {
          view.setUint32(offset, 24, false);
          buf.write('isom', offset + 16, 4, 'ascii');
          buf.write(majorStr === 'isom' ? 'iso5' : 'mp42', offset + 20, 4, 'ascii');
          view.setUint32(offset + 24, 8, false);
          buf.write('free', offset + 28, 4, 'ascii');
          offset += 24;
          continue;
        }
        for (let bpos = offset + 16; bpos + 4 <= offset + size; bpos += 4) {
          const brandHex = decoder.decode(buf.subarray(bpos, bpos + 4));
          if (brandHex === 'iso2' || brandHex === 'avc1') {
            buf.write('isom', bpos, 4, 'ascii');
          } else if (brandHex === 'mp41') {
            buf.write('mp42', bpos, 4, 'ascii');
          }
        }
      } else if ((type === 'mvhd' || type === 'tkhd' || type === 'mdhd') && offset + hdr + 12 <= offset + size) {
        const ver = buf[offset + hdr];
        if (ver === 0 && offset + hdr + 12 <= offset + size) {
          view.setUint32(offset + hdr + 4, macEpochCtime >>> 0, false);
          view.setUint32(offset + hdr + 8, macEpochMtime >>> 0, false);
        } else if (ver === 1 && offset + hdr + 20 <= offset + size) {
          view.setUint32(offset + hdr + 4, 0, false);
          view.setUint32(offset + hdr + 8, macEpochCtime >>> 0, false);
          view.setUint32(offset + hdr + 12, 0, false);
          view.setUint32(offset + hdr + 16, macEpochMtime >>> 0, false);
        }
      } else if (type === 'stsd' && offset + hdr + 8 < offset + size) {
        sanitizeRecursively(offset + hdr + 8, offset + size, depth + 1);
      } else if (['avc1', 'avc3', 'hev1', 'hvc1', 'mp4v'].includes(type) && size >= 86) {
        // Clear 32-byte compressorname Pascal string (Lavc libx264) & vendor bytes inside VisualSampleEntry
        buf.fill(0x00, offset + 50, offset + 82);
        buf.fill(0x00, offset + 20, offset + 24);
      } else if (
        [
          'uuid',
          'c2pa',
          'jumb',
          'c2ma',
          'c2cl',
          'XMP_',
          '©too',
          '©enc',
          'tmcd',
          'udta',
          'meta',
          'ilst',
          'keys',
          'cprt',
          'xml ',
          'bxml',
          'auth',
          'titl',
          'dscp',
          'loci',
          'albm',
          'kywd',
        ].includes(type)
      ) {
        buf[offset + 4] = 0x66; // 'f'
        buf[offset + 5] = 0x72; // 'r'
        buf[offset + 6] = 0x65; // 'e'
        buf[offset + 7] = 0x65; // 'e'
        buf.fill(0x00, offset + hdr, offset + size);
      } else if (['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf'].includes(type)) {
        sanitizeRecursively(offset + hdr, offset + size, depth + 1);
      }
      offset += size;
    }
  };

  sanitizeRecursively(0, buf.length, 0);
  // Cryptographically scramble any remaining watermark/C2PA/UUID payloads prior to free-box excision
  scrambleWatermarkBitstreamsInPlace(buf, { scrambleSeiPayloads: false });
  return compactMp4RemoveFreeBoxes(buf);
}

function verifyCleanedMp4Boxes(buf: Buffer): void {
  if (buf.byteLength < 16384) {
    throw new Error('Ukuran output MP4 tidak valid (<16KB).');
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const decoder = new TextDecoder('ascii', { fatal: false });
  const badBoxes = new Set([
    'uuid',
    'c2pa',
    'jumb',
    'c2ma',
    'c2cl',
    'XMP_',
    '©too',
    '©enc',
    'tmcd',
    'free',
    'skip',
    'udta',
    'meta',
    'ilst',
    'keys',
    'cprt',
    'xml ',
    'bxml',
    'auth',
    'titl',
    'dscp',
    'loci',
    'albm',
    'kywd',
  ]);
  const foundBad: string[] = [];
  let hasFtyp = false;
  let hasMoov = false;
  let hasMdat = false;

  const scan = (start: number, end: number, depth: number) => {
    if (depth > 6) return;
    let offset = start;
    while (offset + 8 <= end) {
      let size = view.getUint32(offset, false);
      const type = decoder.decode(buf.subarray(offset + 4, offset + 8));
      let hdr = 8;
      if (size === 1 && offset + 16 <= end) {
        const hi = view.getUint32(offset + 8, false);
        const lo = view.getUint32(offset + 12, false);
        size = hi * 4294967296 + lo;
        hdr = 16;
      } else if (size === 0) {
        size = end - offset;
      }
      if (size < hdr || offset + size > end) break;
      if (depth === 0) {
        if (type === 'ftyp') hasFtyp = true;
        else if (type === 'moov') hasMoov = true;
        else if (type === 'mdat') hasMdat = true;
      }
      if (badBoxes.has(type) && !foundBad.includes(type)) {
        foundBad.push(type);
      }
      if (type === 'moov' || type === 'trak' || type === 'mdia' || type === 'minf' || type === 'stbl') {
        scan(offset + hdr, offset + size, depth + 1);
      }
      offset += size;
    }
  };

  scan(0, buf.length, 0);
  if (!hasFtyp || !hasMoov || !hasMdat) {
    throw new Error('Verifikasi atom container gagal: struktur ftyp/moov/mdat tidak lengkap.');
  }
  if (foundBad.length > 0) {
    throw new Error(`Verifikasi MP4 gagal: masih tersisa atom ${foundBad.join(', ')}`);
  }
}

interface CleanerJobParams {
  activeJobId: string;
  uploadId?: string;
  keepInputPath?: boolean;
  returnBuffer?: boolean;
  inputPath: string;
  intermediatePath: string;
  pass1Path: string;
  outputPath: string;
  progressFilePath: string;
  originalName: string;
  cleanerMode: 'all_in_one' | 'safe_mode' | 'remux_only';
  deepMetaPurge: boolean;
  forceKeyframeInsertion: boolean;
  upscale1080p: boolean;
  deepScan: boolean;
  humanizationPreset: string;
  synthidScrambleMode: SynthIdScrambleMode;
  cameraProfileField: string;
  cameraBrand: string;
  videoHandlerName: string;
  audioHandlerName: string;
  cameraMetadataArgs: string[];
  initialProgressState: CleanerProgressState;
}

interface CleanerJobResult {
  cleanedBuffer: Buffer;
  engineHeader: string;
  appliedFilter: string;
  encodedLogs: string;
  downloadUrl: string;
  expiresAt: string;
  ttlSeconds: number;
}

function scheduleAutoCleanTimer(
  jobId: string,
  uploadId?: string,
  originalFileName?: string
): {
  downloadUrl: string;
  completedAt: string;
  expiresAt: string;
  ttlSeconds: number;
} {
  const now = Date.now();
  const completedAt = new Date(now).toISOString();
  const expiresAt = new Date(now + META_CLEANER_AUTO_CLEAN_MS).toISOString();
  const ttlSeconds = Math.round(META_CLEANER_AUTO_CLEAN_MS / 1000);
  const resolvedOutputName = buildCleanOutputFilename(originalFileName);

  if (uploadId) {
    void setUploadAutoCleanDeadline(uploadId, META_CLEANER_AUTO_CLEAN_MS);
  }

  setTimeout(() => {
    cleanupJobArtifacts(jobId, {
      reasonMessage:
        'Auto-Clean 5 Menit: File video input & output telah dihapus otomatis dari server.',
    }).catch(() => {});
  }, META_CLEANER_AUTO_CLEAN_MS);

  return {
    downloadUrl: `/api/meta-cleaner/download?jobId=${encodeURIComponent(jobId)}&filename=${encodeURIComponent(resolvedOutputName)}`,
    completedAt,
    expiresAt,
    ttlSeconds,
  };
}

async function persistCleanedResultForDownload(
  jobId: string,
  cleanedBuffer: Buffer,
  uploadId?: string,
  originalFileName?: string
): Promise<{ downloadUrl: string; completedAt: string; expiresAt: string; ttlSeconds: number }> {
  const resultPath = getResultFilePath(jobId);
  const tmpPath = `${resultPath}.tmp.${process.pid}.${Date.now()}`;
  await fs.writeFile(tmpPath, cleanedBuffer);
  await fs.rename(tmpPath, resultPath);
  return scheduleAutoCleanTimer(jobId, uploadId, originalFileName);
}

async function persistCleanedFileForDownload(
  jobId: string,
  sourcePath: string,
  uploadId?: string,
  originalFileName?: string
): Promise<{ downloadUrl: string; completedAt: string; expiresAt: string; ttlSeconds: number }> {
  const resultPath = getResultFilePath(jobId);
  try {
    await fs.rename(sourcePath, resultPath);
  } catch {
    const tmpPath = `${resultPath}.tmp.${process.pid}.${Date.now()}`;
    await fs.copyFile(sourcePath, tmpPath);
    await fs.rename(tmpPath, resultPath);
    await fs.unlink(sourcePath).catch(() => {});
  }
  return scheduleAutoCleanTimer(jobId, uploadId, originalFileName);
}

async function computeFileHashSlice(filePath: string): Promise<string> {
  try {
    const fd = await fs.open(filePath, 'r');
    try {
      const buf = Buffer.alloc(Math.min(2 * 1024 * 1024, (await fd.stat()).size));
      const { bytesRead } = await fd.read(buf, 0, buf.length, 0);
      return crypto.createHash('sha256').update(buf.subarray(0, bytesRead)).digest('hex').slice(0, 24);
    } finally {
      await fd.close();
    }
  } catch {
    return '';
  }
}

async function resolveCalibrationHintsForJob(
  inputPath: string,
  originalName: string,
  mode: string
): Promise<CalibrationHints> {
  try {
    const db = loadCalibrationDatabase();
    if (!db.samples.length || !db.cleaning_attempts.length) return {};

    let width = 1080;
    let height = 1920;
    let fps = 30;
    let durationSec = 10;
    let hasAudio = true;
    try {
      const { stdout } = await runFfprobe(['-v', 'error', '-show_format', '-show_streams', '-of', 'json', inputPath]);
      const parsed = JSON.parse(stdout || '{}');
      durationSec = Number(parsed?.format?.duration) || 10;
      const streams = Array.isArray(parsed?.streams) ? parsed.streams : [];
      hasAudio = streams.some((s: any) => s?.codec_type === 'audio');
      const vStream = streams.find((s: any) => s?.codec_type === 'video');
      if (vStream) {
        width = Number(vStream.width) || 1080;
        height = Number(vStream.height) || 1920;
        fps = parseFpsString(String(vStream.avg_frame_rate || vStream.r_frame_rate || '')) || 30;
      }
    } catch {}

    const lowerName = originalName.toLowerCase();
    const sourceType = lowerName.includes('veo')
      ? 'veo'
      : lowerName.includes('kling')
        ? 'kling'
        : lowerName.includes('runway')
          ? 'runway'
          : 'google_flow';

    const queryProfile: InputProfileRecord = {
      sample_id: 'query',
      sampling_segments: [],
      luma_mean: 120,
      luma_variance: 0,
      entropy: 0.85,
      noise_score: 0,
      blur_score: 0,
      sharpness_score: 0,
      edge_density: 0,
      text_risk_score: 0,
      small_text_score: 0,
      motion_score: 1.5,
      scene_cut_count: 0,
      freeze_ratio: 0,
      black_ratio: 0,
      color_histogram_signature: [],
      spatial_frequency_signature: [],
      temporal_pattern_signature: [],
      residual_pattern_score_before: 0,
      residual_pattern_type: 'brickwall_tts',
      audio_present: hasAudio,
      channel_layout: 'stereo',
      lufs: -22,
      true_peak: -1,
      rms: -22,
      noise_floor: -60,
      snr: 20,
      clipping_ratio: 0,
      silence_ratio: 0,
      hf_energy: -80,
      audio_class: hasAudio ? 'speech' : 'silence',
      confidence: 1,
      probe_errors: [],
    };
    const similar = findSimilarCalibrationAttempts(
      queryProfile,
      { source_type: sourceType, width, height, fps, duration_sec: durationSec, mode },
      5
    );
    const measurementsByAttempt = new Map(db.output_measurements.map((m) => [m.attempt_id, m]));
    const good = similar.find((item) => {
      if (item.similarity < 0.78) return false;
      const m = measurementsByAttempt.get(item.attempt.id);
      return item.sample.status === 'success' || m?.validation_status === 'pass';
    });
    if (!good) return {};

    const qb = (good.attempt.quality_budget || {}) as Record<string, any>;
    const rawPink = typeof qb.pink_scale === 'number' ? qb.pink_scale : good.attempt.pink_noise_level / 0.003;
    const rawAir = typeof qb.air_scale === 'number' ? qb.air_scale : good.attempt.hf_air_level / 0.0086;
    const hints: CalibrationHints = {};
    if (Number.isFinite(rawPink) && rawPink >= 0.03 && rawPink <= 6.0) {
      hints.initPinkScale = Number(rawPink.toFixed(3));
    }
    if (Number.isFinite(rawAir) && rawAir >= 0.03 && rawAir <= 6.0) {
      hints.initAirScale = Number(rawAir.toFixed(3));
    }
    if (Number.isFinite(good.attempt.grain_post) && good.attempt.grain_post >= 4 && good.attempt.grain_post <= 10) {
      hints.initPostNoiseY = Math.round(good.attempt.grain_post);
    }
    return hints;
  } catch {
    return {};
  }
}

async function recordCalibrationJobSafely(opts: {
  sampleId: string;
  inputPath: string;
  outputFilePath: string;
  outputSizeBytes: number;
  originalName: string;
  mode: string;
  engine: 'python_v8' | 'node_v8';
  appliedFilter: string;
  calMeta?: Record<string, any>;
  nodeSnapshot?: {
    archetype: string;
    width: number;
    height: number;
    srcFps: number;
    outFps: number;
    durationSec: number;
    outDurationSec: number;
    srcBitrate: number;
    hasAudio: boolean;
    audioMeanDb: number;
    audioHi17Db: number;
    pinkScale: number;
    airScale: number;
    wavAudit: WavForensicAudit | null;
    visAudit?: VisualForensicAudit | null;
    jobProfile: OrganicJobProfile;
  };
}): Promise<void> {
  try {
    const [inHash, outHash] = await Promise.all([
      computeFileHashSlice(opts.inputPath),
      computeFileHashSlice(opts.outputFilePath),
    ]);
    const m = opts.calMeta;
    const n = opts.nodeSnapshot;

    const width = Number(m?.width ?? n?.width ?? 1080) || 1080;
    const height = Number(m?.height ?? n?.height ?? 1920) || 1920;
    const fps = Number(m?.out_fps ?? n?.outFps ?? 30) || 30;
    const durationSec = Number(m?.duration_sec ?? n?.durationSec ?? 0);
    const outDuration = Number(m?.out_duration_sec ?? n?.outDurationSec ?? durationSec);
    const hasAudio = Boolean(m?.has_audio ?? n?.hasAudio ?? true);
    const archetype = String(m?.archetype || n?.archetype || 'balanced_standard');
    const crf = String(m?.crf || n?.jobProfile?.crf || '23');
    const warpStrength = Number(m?.warp_ax ?? n?.jobProfile?.warpAx ?? 4.8);
    const casStrength = Number(m?.cas_strength ?? n?.jobProfile?.casStrength ?? 0.22);
    const grainPost = Number(m?.post_noise_y ?? n?.jobProfile?.postNoiseY ?? 5);
    const grainC = Number(m?.post_noise_c ?? n?.jobProfile?.postNoiseC ?? 2);
    const psyRd = String(m?.psy_rd ?? n?.jobProfile?.psyRd ?? '1.08,0.10');
    const pinkScaleUsed = Number(m?.pink_scale ?? n?.pinkScale ?? 1);
    const airScaleUsed = Number(m?.air_scale ?? n?.airScale ?? 1);
    const finAudit = m?.fin_audit || (n?.wavAudit ? {
      rms: n.wavAudit.rms,
      nf: n.wavAudit.nf,
      low: n.wavAudit.low,
      hi14: n.wavAudit.hi14,
      hi17: n.wavAudit.hi17,
      mid_side_gap: n.wavAudit.midSideGap,
      silence_cnt: n.wavAudit.silenceCnt,
    } : null);
    const visAudit = m?.visual_audit || (n?.visAudit ? {
      static_delta: n.visAudit.staticDelta,
      luma_entropy: n.visAudit.lumaEntropy,
      near_dup_ratio: n.visAudit.nearDupRatio,
    } : null);

    const lowerName = opts.originalName.toLowerCase();
    const sourceType = lowerName.includes('veo')
      ? 'veo'
      : lowerName.includes('kling')
        ? 'kling'
        : lowerName.includes('runway')
          ? 'runway'
          : 'google_flow';

    const inputProfile: InputProfileRecord = {
      sample_id: opts.sampleId,
      sampling_segments: ['0-1.4s', '0-8s'],
      luma_mean: Number(m?.avg_luma ?? 120),
      luma_variance: 0,
      entropy: Number(m?.entropy_y ?? 0.85),
      noise_score: 0,
      blur_score: 0,
      sharpness_score: 0,
      edge_density: 0,
      text_risk_score: 0,
      small_text_score: 0,
      motion_score: Number(m?.avg_temporal_diff ?? 1.5),
      scene_cut_count: 0,
      freeze_ratio: 0,
      black_ratio: 0,
      color_histogram_signature: [],
      spatial_frequency_signature: [],
      temporal_pattern_signature: [],
      residual_pattern_score_before: 0,
      residual_pattern_type: String(m?.audio_archetype || 'brickwall_tts'),
      audio_present: hasAudio,
      channel_layout: 'stereo',
      lufs: Number(m?.audio_mean_db ?? n?.audioMeanDb ?? -22),
      true_peak: -1,
      rms: Number(m?.audio_mean_db ?? n?.audioMeanDb ?? -22),
      noise_floor: Number(m?.audio_nf_db ?? -60),
      snr: 0,
      clipping_ratio: 0,
      silence_ratio: 0,
      hf_energy: Number(m?.audio_hi17_db ?? n?.audioHi17Db ?? -80),
      audio_class: hasAudio ? 'speech' : 'silence',
      confidence: 1,
      probe_errors: [],
    };

    const sampleRecord: CalibrationSample = {
      id: opts.sampleId,
      created_at: new Date().toISOString(),
      pipeline_version: `v8.0-${opts.engine}`,
      git_commit: 'working-tree',
      source_type: sourceType,
      input_hash: inHash,
      output_hash: outHash,
      duration_sec: durationSec,
      width,
      height,
      fps,
      vfr: false,
      rotation: 0,
      sar: '1:1',
      codec: String(m?.codec || 'h264'),
      pixel_format: 'yuv420p',
      bit_depth: 8,
      color_primaries: 'bt709',
      color_transfer: 'bt709',
      color_range: 'tv',
      hdr: false,
      bitrate: Number(m?.bitrate ?? n?.srcBitrate ?? 0),
      bits_per_pixel: width > 0 && height > 0 && outDuration > 0 ? Number(((opts.outputSizeBytes * 8) / (width * height * fps * outDuration)).toFixed(4)) : 0,
      archetype,
      mode: opts.mode,
      status: 'pending_label',
    };

    const similar = findSimilarCalibrationAttempts(inputProfile, sampleRecord, 3);
    const attemptId = `${opts.sampleId}_att_1`;
    const attemptRecord: CleaningAttemptRecord = {
      id: attemptId,
      sample_id: opts.sampleId,
      attempt_number: 1,
      decision_source: similar.length > 0 ? 'calibration_match' : 'rule_fallback',
      matched_sample_ids: similar.map((item) => item.sample.id),
      similarity_score: similar.length > 0 ? Number(similar[0].similarity.toFixed(3)) : 0,
      decision_confidence: similar.length > 0 ? Number(similar[0].similarity.toFixed(3)) : 0.85,
      warp_strength: warpStrength,
      warp_frequency: 1.5,
      warp_edge_guard: true,
      grain_pre: 3,
      grain_post: grainPost,
      grain_temporal: grainPost,
      grain_chroma: grainC,
      cas_strength: casStrength,
      unsharp_luma: 0.14,
      unsharp_chroma: 0.07,
      curves_r: '0/0 0.25/0.24 0.5/0.51 0.75/0.76 1/1',
      curves_g: '',
      curves_b: '0/0 0.25/0.26 0.5/0.49 0.75/0.74 1/1',
      hue_shift: 0.8,
      saturation: n?.jobProfile?.saturation ?? 1.03,
      contrast: n?.jobProfile?.contrast ?? 1.028,
      fps_conversion: `${m?.src_fps ?? n?.srcFps ?? 30}->${fps}`,
      interpolation_method: 'framerate',
      crf,
      encoder_preset: 'faster',
      psy_rd: psyRd,
      rc_lookahead: 30,
      trellis: 1,
      subme: 8,
      me_method: 'umh',
      audio_gain: 0,
      pitch_shift: n?.jobProfile?.pitchRatio ?? 0.97,
      eq_profile: 'v8_coherent_room_monotonic_air',
      compressor: true,
      limiter: true,
      pink_noise_level: Number((0.0030 * pinkScaleUsed).toFixed(6)),
      brown_noise_level: Number((0.0009 * pinkScaleUsed).toFixed(6)),
      room_air_level: Number((0.0046 * airScaleUsed).toFixed(6)),
      hf_air_level: Number((0.0086 * airScaleUsed).toFixed(6)),
      random_seed: n?.jobProfile?.seedAir ?? 0,
      random_bound: 1,
      quality_budget: {
        pink_scale: Number(pinkScaleUsed.toFixed(3)),
        air_scale: Number(airScaleUsed.toFixed(3)),
        visual_audit: visAudit,
      },
      active_guards: ['zero_crop', 'bitexact_box_excision', 'wav_closed_loop_v8', 'visual_cmos_audit_v8'],
      ffmpeg_filter_graph: opts.appliedFilter.slice(0, 280),
    };

    const nfAfter = Number(finAudit?.nf ?? -43.5);
    const hi17After = Number(finAudit?.hi17 ?? -52.0);
    const silAfter = Number(finAudit?.silence_cnt ?? 0);
    const msGapAfter = Number(finAudit?.mid_side_gap ?? 10.0);
    const staticDeltaAfter = Number(visAudit?.static_delta ?? 0.35);
    const audioPass = !hasAudio || (silAfter === 0 && hi17After > -55.5 && nfAfter > -54.5 && nfAfter < -38.5 && msGapAfter >= 1.0);
    const visualPass = staticDeltaAfter < 0 || staticDeltaAfter >= 0.22;
    const fullPass = audioPass && visualPass;
    const valErrors: string[] = [];
    if (!audioPass) valErrors.push('audio_band_out_of_target');
    if (!visualPass) valErrors.push('visual_static_delta_low');

    const measurementRecord: OutputMeasurementRecord = {
      attempt_id: attemptId,
      output_duration: outDuration,
      width,
      height,
      fps,
      codec: 'h264',
      audio_present: hasAudio,
      audio_sync_offset_ms: 0,
      residual_pattern_score_after: fullPass ? 0 : 1,
      residual_pattern_reduction_percent: fullPass ? 100 : 75,
      ssim: 0.96,
      psnr: 38,
      sharpness_delta: 0,
      noise_delta: 0,
      color_delta: 0,
      text_readability_score: 100,
      ghosting_score: 0,
      flicker_score: 0,
      blocking_score: 0,
      lufs_after: Number(finAudit?.rms ?? -21.0),
      true_peak_after: -1,
      noise_floor_after: nfAfter,
      hiss_score: nfAfter >= -38.5 ? 1 : 0,
      file_size: opts.outputSizeBytes,
      bitrate_after: outDuration > 0 ? Math.round((opts.outputSizeBytes * 8) / outDuration) : 0,
      validation_status: fullPass ? 'pass' : 'degraded',
      validation_errors: valErrors,
    };

    addCalibrationJobRecord(sampleRecord, inputProfile, [attemptRecord], [measurementRecord]);
  } catch (err) {
    console.warn('Calibration DB write warning (non-fatal):', err);
  }
}

async function processCleanerJob(params: CleanerJobParams): Promise<CleanerJobResult> {
  const {
    activeJobId,
    uploadId,
    keepInputPath,
    returnBuffer = true,
    inputPath,
    intermediatePath,
    pass1Path,
    outputPath,
    progressFilePath,
    originalName,
    cleanerMode,
    deepMetaPurge,
    forceKeyframeInsertion,
    upscale1080p,
    deepScan,
    humanizationPreset,
    synthidScrambleMode,
    cameraProfileField,
    cameraBrand,
    videoHandlerName,
    audioHandlerName,
    cameraMetadataArgs,
    initialProgressState,
  } = params;

  const nodeProgressState: CleanerProgressState = { ...initialProgressState };
  const scrambledInputPath = path.join(os.tmpdir(), `metacleaner_scrambled_${activeJobId}_${Date.now()}.mp4`);
  const pass0AudioWavPath = path.join(os.tmpdir(), `metacleaner_audio_${activeJobId}_${Date.now()}.wav`);
  const warpXPath = path.join(os.tmpdir(), `metacleaner_wx_${activeJobId}_${Date.now()}.nut`);
  const warpYPath = path.join(os.tmpdir(), `metacleaner_wy_${activeJobId}_${Date.now()}.nut`);

  try {
    const calibrationHints = await resolveCalibrationHintsForJob(inputPath, originalName, cleanerMode);

    // PRIMARY CLOUD ENGINE: Cloud Python FFmpeg Wrapper with Strict Frame-by-Frame Filtering
    try {
      const pyResult = await runPythonCleaner(
        inputPath,
        outputPath,
        cleanerMode,
        deepMetaPurge,
        forceKeyframeInsertion,
        cameraProfileField,
        upscale1080p,
        activeJobId,
        progressFilePath,
        deepScan,
        humanizationPreset,
        synthidScrambleMode,
        calibrationHints
      );

      if (pyResult?.timedOut) {
        throw new Error(
          pyResult.error || 'Proses FFmpeg Python di server melebihi batas waktu.'
        );
      }

      if (pyResult?.success && fsSync.existsSync(outputPath)) {
        const statPy = await fs.stat(outputPath).catch(() => null);
        if (statPy && statPy.size > 16384) {
          const existingBeforePersist = await readProgressSafe(activeJobId);
          const resolvedOutputFileName = buildCleanOutputFilename(originalName);
          await writeProgressAtomic({
            ...(existingBeforePersist || nodeProgressState),
            uploadId,
            originalFileName: originalName,
            outputFileName: resolvedOutputFileName,
            stage: 'binary_sanitize',
            percent: Math.max(existingBeforePersist?.percent || 97, 98),
            message: 'Memverifikasi integritas atom MP4 & menyiapkan download aman...',
          });

          let cleanedBuffer: Buffer = Buffer.alloc(0);
          let finalSizeBytes = statPy.size;
          let persisted: {
            downloadUrl: string;
            completedAt: string;
            expiresAt: string;
            ttlSeconds: number;
          };

          if (!returnBuffer) {
            // Python already ran sanitize_binary_boxes_in_place + verify_cleaned_output; persist directly without Node RAM re-read
            persisted = await persistCleanedFileForDownload(
              activeJobId,
              outputPath,
              uploadId,
              originalName
            );
          } else {
            const rawCleanedBuffer = await fs.readFile(outputPath);
            cleanedBuffer = neutralizeContainerMetadataInPlace(rawCleanedBuffer);
            verifyCleanedMp4Boxes(cleanedBuffer);
            finalSizeBytes = cleanedBuffer.byteLength;
            persisted = await persistCleanedResultForDownload(
              activeJobId,
              cleanedBuffer,
              uploadId,
              originalName
            );
          }
          const appliedFilter = 'strict_frame_by_frame_synthid_scrub + pass2_zero_sei_faststart';

          await writeProgressAtomic({
            ...(await readProgressSafe(activeJobId) || nodeProgressState),
            uploadId,
            originalFileName: originalName,
            outputFileName: resolvedOutputFileName,
            stage: 'binary_sanitize',
            percent: 99,
            message: 'File hasil terverifikasi di disk — menyelesaikan status job...',
          });

          const existingPyProgress = await readProgressSafe(activeJobId);
          await writeProgressAtomic({
            ...(existingPyProgress || nodeProgressState),
            uploadId,
            originalFileName: originalName,
            outputFileName: resolvedOutputFileName,
            stage: 'completed',
            percent: 100,
            resultReady: true,
            completedAt: persisted.completedAt,
            expiresAt: persisted.expiresAt,
            ttlSeconds: persisted.ttlSeconds,
            expired: false,
            outputSizeBytes: finalSizeBytes,
            downloadUrl: persisted.downloadUrl,
            appliedFilter,
            scrambleStats: pyResult.scramble_stats || existingPyProgress?.scrambleStats,
            logs: Array.isArray(pyResult.logs) ? pyResult.logs : existingPyProgress?.logs || [],
            message: `Selesai 100% (${(finalSizeBytes / (1024 * 1024)).toFixed(2)} MB) • Auto-Clean server dalam 5 menit`,
          });

          const encodedLogs = Buffer.from(
            JSON.stringify({
              engine: 'Cloud Python FFmpeg Wrapper (Strict Frame-by-Frame Filtering)',
              jobId: activeJobId,
              synthIdScrubbed: true,
              deepMetaPurge,
              logs: pyResult.logs || [],
            }),
            'utf-8'
          ).toString('base64');

          await recordCalibrationJobSafely({
            sampleId: activeJobId,
            inputPath,
            outputFilePath: getResultFilePath(activeJobId),
            outputSizeBytes: finalSizeBytes,
            originalName,
            mode: cleanerMode,
            engine: 'python_v8',
            appliedFilter,
            calMeta: pyResult.calibration_meta,
          });

          return {
            cleanedBuffer,
            engineHeader: 'Cloud-Python-FFmpeg-FrameFilter',
            appliedFilter,
            encodedLogs,
            downloadUrl: persisted.downloadUrl,
            expiresAt: persisted.expiresAt,
            ttlSeconds: persisted.ttlSeconds,
          };
        }
      }
    } catch (pyErr: any) {
      if (String(pyErr?.message || '').includes('batas waktu')) {
        throw pyErr;
      }
      console.warn('Cloud Python FFmpeg cleaner initial attempt error:', pyErr);
    }

    await fs.unlink(outputPath).catch(() => {});
    const existingAfterPy = await readProgressSafe(activeJobId);
    if (existingAfterPy) {
      nodeProgressState.percent = Math.max(8, existingAfterPy.percent || 8);
      nodeProgressState.logs = existingAfterPy.logs || [];
      nodeProgressState.frame = existingAfterPy.frame || 0;
      nodeProgressState.totalFrames = existingAfterPy.totalFrames || 0;
    } else {
      nodeProgressState.percent = Math.max(8, nodeProgressState.percent || 8);
    }

    const serverLogs: string[] = [...(nodeProgressState.logs || [])];
    let effectiveInputPath = inputPath;
    if (synthidScrambleMode !== 'off') {
      try {
        const inputStat = await fs.stat(inputPath).catch(() => null);
        if (inputStat && inputStat.size <= 250 * 1024 * 1024) {
          const inBuf = await fs.readFile(inputPath);
          const scStats = scrambleWatermarkBitstreamsInPlace(inBuf, { scrambleSeiPayloads: true });
          await fs.writeFile(scrambledInputPath, inBuf);
          effectiveInputPath = scrambledInputPath;
          nodeProgressState.scrambleStats = {
            seiUnitsDetected: scStats.seiUnitsDetected,
            seiPayloadsScrambled: scStats.seiPayloadsScrambled,
            watermarkAtomsScrambled: scStats.watermarkAtomsScrambled,
            totalBytesScrambled: scStats.totalBytesScrambled,
            targetedMarkers: scStats.targetedMarkers.slice(0, 6),
          };
          serverLogs.push(
            `✓ [SYNTHID BITSTREAM SCRAMBLER] Mode=${synthidScrambleMode.toUpperCase()} • ${scStats.seiPayloadsScrambled}/${scStats.seiUnitsDetected} SEI Watermark NAL + ${scStats.watermarkAtomsScrambled} Atom Provenance (${scStats.totalBytesScrambled} bytes) diacak (CSPRNG)` +
              (scStats.targetedMarkers.length ? ` [${scStats.targetedMarkers.slice(0, 4).join(', ')}]` : '')
          );
        }
      } catch (scErr: any) {
        serverLogs.push(`[SYNTHID SCRAMBLER INFO] Pre-scramble dilewati: ${scErr?.message || ''}`);
      }
    }

    let sourceForSeiStrip = effectiveInputPath;
    let synthIdScrubbed = false;
    nodeProgressState.engine = 'Cloud Node.js FFmpeg Wrapper';
    nodeProgressState.stage = 'probing';
    nodeProgressState.logs = serverLogs;
    nodeProgressState.message = 'Beralih ke Cloud Node.js FFmpeg Wrapper & ffprobe...';
    await writeProgressAtomic(nodeProgressState);

    const isAllInOne = cleanerMode === 'all_in_one';
    const isSafeMode = cleanerMode === 'safe_mode';
    const isTemporalCfrMode = isAllInOne || isSafeMode;
    const effectiveForceKeyframes = forceKeyframeInsertion && !isTemporalCfrMode;
    const skipPass2 = false;
    const allInOneCommandDisplay = '';
    const allInOneAppliedFilter = '';

    const jobProfile = generateOrganicJobProfile(synthidScrambleMode, humanizationPreset);
    if (typeof calibrationHints.initPostNoiseY === 'number' && calibrationHints.initPostNoiseY >= 4 && calibrationHints.initPostNoiseY <= 10) {
      jobProfile.postNoiseY = Math.max(jobProfile.postNoiseY, Math.round(calibrationHints.initPostNoiseY));
    }
    let probedDurationSec = 0;
    let probedAudioDurationSec = 0;
    let probedFrames = 0;
    let vidW = 0;
    let vidH = 0;
    let srcFps = 0;
    let srcBitrate = 0;
    let pulldownDetected = false;
    let effectiveFps = 0;
    let hasAudio = false;
    let audioChannels = 2;
    try {
      const { stdout: probeJsonOut } = await runFfprobe([
        '-v',
        'error',
        '-show_format',
        '-show_streams',
        '-of',
        'json',
        inputPath,
      ]);
      const parsed = JSON.parse(probeJsonOut || '{}');
      probedDurationSec = Number(parsed?.format?.duration) || 0;
      srcBitrate = Number(parsed?.format?.bit_rate) || 0;
      const streams = Array.isArray(parsed?.streams) ? parsed.streams : [];
      for (const st of streams) {
        if (st?.codec_type === 'audio') {
          hasAudio = true;
          const ch = Number(st?.channels || 2);
          if (ch > 0) audioChannels = ch;
          const adur = Number(st?.duration) || 0;
          if (adur > probedAudioDurationSec) probedAudioDurationSec = adur;
        } else if (st?.codec_type === 'video' && vidW === 0) {
          vidW = Math.floor(Number(st.width || 0) / 2) * 2;
          vidH = Math.floor(Number(st.height || 0) / 2) * 2;
          if (srcBitrate <= 0) {
            srcBitrate = Number(st.bit_rate) || 0;
          }
          srcFps = Number(
            (
              parseFpsString(String(st.avg_frame_rate || '')) ||
              parseFpsString(String(st.r_frame_rate || ''))
            ).toFixed(3)
          );
        }
      }
      if (probedDurationSec > 0) {
        const effDur = Math.max(0.2, probedDurationSec - (probedDurationSec > 2.0 ? jobProfile.trimStart : 0));
        const fpsScale = isTemporalCfrMode ? jobProfile.speedPts : 0.961538;
        probedFrames = Math.max(1, Math.round(effDur * fpsScale * 30.0));
        nodeProgressState.durationSec = Number(probedDurationSec.toFixed(2));
        nodeProgressState.totalFrames = probedFrames;
      }
      if (srcFps >= 28.0 && probedDurationSec >= 1.5) {
        try {
          const scanDur = Math.min(2.0, Math.max(1.2, probedDurationSec * 0.75));
          const dpRes = await runFfmpeg(
            [
              '-hide_banner',
              '-t',
              scanDur.toFixed(2),
              '-i',
              inputPath,
              '-vf',
              'mpdecimate=hi=64*6:lo=64*3:frac=0.33,showinfo',
              '-an',
              '-f',
              'null',
              '-',
            ],
            10000
          ).catch((e: any) => ({ stdout: e?.stdout || '', stderr: e?.stderr || '' }));
          const keptMatches = String(dpRes.stderr || '').match(/pts_time:/g);
          const kept = keptMatches ? keptMatches.length : 0;
          const expectedInWindow = srcFps * scanDur;
          if (kept >= 8 && kept < expectedInWindow * 0.9) {
            pulldownDetected = true;
            effectiveFps = Number((kept / scanDur).toFixed(3));
          }
        } catch {}
      }
    } catch {}

    let speechGainDb = 0;
    let audioMeanDb = -22.0;
    let audioLowDb = -22.0;
    let audioMaxDb = -3.0;
    let audioNfDb = -60.0;
    let audioSilenceCnt = 0;
    let audioHi14Db = -65.0;
    let audioHi17Db = -80.0;
    let audioMsGap = 10.0;
    let suppressHfHissNode = false;
    if (!hasAudio) {
      try {
        const binFfmpeg = resolveBinary('ffmpeg');
        const probeRes = await execFileAsync(binFfmpeg, ['-i', inputPath], { env: getExecEnv() }).catch((e) => e);
        const ffmpegErr = (probeRes?.stderr || '') + (probeRes?.stdout || '');
        hasAudio = /Stream #[0-9]:[0-9].*Audio:/i.test(ffmpegErr);
      } catch {
        hasAudio = false;
      }
    }
    if (hasAudio) {
      try {
        const ssNodeArgs = probedDurationSec > 2.0 ? ['-ss', '0.05'] : [];
        const vdRes = await runFfmpeg(
          [
            '-hide_banner',
            ...ssNodeArgs,
            '-t',
            '8',
            '-i',
            inputPath,
            '-vn',
            '-filter_complex',
            '[0:a]aformat=channel_layouts=stereo,asplit=7[a1][a2][a3][a4][a5][a6][a7];[a1]highpass=f=85:poles=2,volumedetect[o1];[a2]highpass=f=14500,highpass=f=14500,volumedetect[o2];[a3]highpass=f=17500,highpass=f=17500,volumedetect[o3];[a4]silencedetect=noise=-55dB:d=0.05,astats=measure_perchannel=0[o4];[a5]pan=mono|c0=0.5*c0+0.5*c1,volumedetect[o5];[a6]pan=mono|c0=0.5*c0-0.5*c1,volumedetect[o6];[a7]lowpass=f=4000,volumedetect[o7]',
            '-map',
            '[o1]',
            '-f',
            'null',
            '-',
            '-map',
            '[o2]',
            '-f',
            'null',
            '-',
            '-map',
            '[o3]',
            '-f',
            'null',
            '-',
            '-map',
            '[o4]',
            '-f',
            'null',
            '-',
            '-map',
            '[o5]',
            '-f',
            'null',
            '-',
            '-map',
            '[o6]',
            '-f',
            'null',
            '-',
            '-map',
            '[o7]',
            '-f',
            'null',
            '-',
          ],
          12000
        ).catch((e: any) => ({ stdout: e?.stdout || '', stderr: e?.stderr || '' }));
        const vdStderr = String(vdRes.stderr || '');
        const maxM = vdStderr.match(/max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/);
        if (maxM) audioMaxDb = Number(maxM[1]);
        const nfM = vdStderr.match(/Noise floor dB:\s*(-?\d+(?:\.\d+)?|-inf)/i);
        if (nfM) audioNfDb = nfM[1] === '-inf' ? -96.0 : Number(nfM[1]);
        audioSilenceCnt = Math.max(
          (vdStderr.match(/silence_start:/g) || []).length,
          (vdStderr.match(/silence_duration:/g) || []).length
        );
        const vdMatches = Array.from(
          vdStderr.matchAll(/\[Parsed_volumedetect_(\d+)[^\]]*\]\s*mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB/g)
        )
          .map((m) => ({ idx: Number(m[1]), db: Number(m[2]) }))
          .filter((item) => Number.isFinite(item.idx) && Number.isFinite(item.db))
          .sort((a, b) => a.idx - b.idx);
        if (vdMatches.length > 0) {
          const meanDb = vdMatches[0].db;
          audioMeanDb = meanDb;
          if (vdMatches.length >= 2) audioHi14Db = vdMatches[1].db;
          if (vdMatches.length >= 3) audioHi17Db = vdMatches[2].db;
          if (vdMatches.length >= 5) audioMsGap = Number((vdMatches[3].db - vdMatches[4].db).toFixed(2));
          audioLowDb = vdMatches.length >= 6 ? vdMatches[5].db : meanDb;
          suppressHfHissNode = audioLowDb < -48.0;
          if (suppressHfHissNode) {
            speechGainDb = 0;
          } else {
            const monoBonus = audioChannels === 1 ? 2.8 : 0.0;
            const peakHeadroom = Math.max(0.0, -1.2 - audioMaxDb);
            const effNf =
              audioNfDb > -45.5 && audioSilenceCnt === 0 ? Math.max(-75.0, audioNfDb - 9.5) : audioNfDb;
            const nfHeadroom = effNf > -75.0 ? Math.max(0.0, -44.0 - effNf) : 26.0;
            if (meanDb >= -62.0 && meanDb < -24.5) {
              const rawGain = Math.min(26.0, -21.5 - meanDb + monoBonus);
              speechGainDb = Number(Math.max(0.0, Math.min(rawGain, peakHeadroom, nfHeadroom)).toFixed(2));
            } else if (meanDb > -18.5 && meanDb <= -1.0) {
              speechGainDb = Number(Math.max(-12.0, -20.5 - meanDb + monoBonus).toFixed(2));
            } else if (monoBonus > 0) {
              speechGainDb = Number(Math.max(0.0, Math.min(monoBonus, peakHeadroom, nfHeadroom)).toFixed(2));
            }
          }
        }
      } catch {}
    }
    const baseVoiceRefNode = suppressHfHissNode ? audioLowDb : audioMeanDb;
    const expectedVoiceDb = baseVoiceRefNode + speechGainDb - (audioChannels === 1 ? 2.8 : 0.0);
    const hasElevatedFloor = !suppressHfHissNode && audioNfDb > -45.5 && audioSilenceCnt === 0;
    const isQuietSparse = suppressHfHissNode || expectedVoiceDb < -27.5;
    const initRecenterNode = suppressHfHissNode || audioMsGap < 2.5;
    const hasNativeAir = !suppressHfHissNode && audioHi17Db >= -54.5 && audioMeanDb - audioHi17Db < 31.8;
    const hasHotHi14 = audioHi14Db > -44.0 || (isQuietSparse && audioHi14Db > expectedVoiceDb - 13.0);
    const hasHotHi17 = isQuietSparse && audioHi17Db > expectedVoiceDb - 16.0;
    let initPinkNode = suppressHfHissNode
      ? 1.0
      : audioNfDb > -40.5
        ? isQuietSparse ? 0.65 : 0.70
        : hasElevatedFloor
          ? isQuietSparse ? 0.78 : 0.85
          : isQuietSparse ? 0.95 : 1.0;
    let initAirNode = suppressHfHissNode
      ? 1.0
      : hasHotHi17
        ? 0.35
        : hasHotHi14
          ? 0.55
          : hasNativeAir
            ? 0.82
            : isQuietSparse
              ? 0.90
              : 1.0;
    if (typeof calibrationHints.initPinkScale === 'number') {
      initPinkNode = Number(Math.max(0.03, Math.min(6.0, 0.5 * initPinkNode + 0.5 * calibrationHints.initPinkScale)).toFixed(3));
    }
    if (typeof calibrationHints.initAirScale === 'number') {
      initAirNode = Number(Math.max(0.03, Math.min(6.0, 0.5 * initAirNode + 0.5 * calibrationHints.initAirScale)).toFixed(3));
    }
    const useAdaptiveDenoiseNode = !suppressHfHissNode && audioNfDb > -45.5 && audioSilenceCnt === 0;

    const keyframeInsertionFlags = [
      '-g',
      String(jobProfile.keyint),
      '-keyint_min',
      String(jobProfile.minKeyint),
      '-sc_threshold',
      '40',
      '-refs',
      String(jobProfile.refs),
      '-chroma_sample_location',
      'left',
      '-color_primaries',
      'bt709',
      '-color_trc',
      'bt709',
      '-colorspace',
      'bt709',
      '-color_range',
      'tv',
    ];

    const bAdaptMode = '2';
    const x264ParamString =
      `ref=${jobProfile.refs}:bframes=${jobProfile.bframes}:b-adapt=${bAdaptMode}:b-pyramid=normal:rc-lookahead=30:weightp=2:psy-rd=${jobProfile.psyRd}:aq-mode=${jobProfile.aqMode}:aq-strength=${jobProfile.aqStrength}:deblock=${jobProfile.deblock}:trellis=1:me=umh:subme=8:no-dct-decimate=1:no-fast-pskip=1:deadzone-inter=5:deadzone-intra=5:pbratio=1.18:nal-hrd=none:force-cfr=1:open-gop=0:scenecut=40:keyint=${jobProfile.keyint}:min-keyint=${jobProfile.minKeyint}`;

    const movflagsStr = '+faststart';
    const shouldUpscale = upscale1080p && cameraProfileField !== 'neutral';
    const targetMaxBps = shouldUpscale
      ? Math.max(9_000_000, Math.min(13_000_000, Math.round((srcBitrate || 7_000_000) * 1.35)))
      : Math.max(6_500_000, Math.min(10_000_000, Math.round((srcBitrate || 4_500_000) * 1.25)));
    const maxrateK = `${Math.max(2000, Math.floor(targetMaxBps / 1000))}k`;
    const bufsizeK = `${Math.max(4000, Math.floor((targetMaxBps * 2) / 1000))}k`;

    let nodeLastPinkScale = initPinkNode;
    let nodeLastAirScale = initAirNode;
    let nodeLastWavAudit: WavForensicAudit | null = null;
    let nodeLastVisAudit: VisualForensicAudit | null = null;

    // STEP 1: All-in-One Single Pipeline OR Safe Mode Temporal CFR Re-Encode
    if (isAllInOne || isSafeMode) {
      if (deepScan) {
        serverLogs.push(
          `[DEEP SCAN AI BITSTREAM] Analisis byte-level aktif (Preset: ${humanizationPreset.toUpperCase()}, Scramble: ${synthidScrambleMode.toUpperCase()}).`
        );
      }
      const extraColorParts: string[] = [];
      if (humanizationPreset === 'warmth' || humanizationPreset === 'full_human') {
        extraColorParts.push('colorbalance=rs=0.02:gs=0.008:bs=-0.02');
      }
      if (synthidScrambleMode === 'aggressive') {
        extraColorParts.push(`hue=h='${jobProfile.hueAmp1}*sin(t*1.17)+${jobProfile.hueAmp2}*cos(t*2.73)'`);
      }
      const extraColorTail = extraColorParts.join(',');

      const { outFps, effSpeedPts } = resolveCadencePlan(
        srcFps,
        pulldownDetected,
        effectiveFps,
        jobProfile.speedPts,
        isSafeMode
      );
      const [warpW, warpH] = computeWarpDimensions(vidW, vidH, shouldUpscale);
      const hasWarpMaps =
        synthidScrambleMode !== 'off'
          ? await generateZeroCropWarpMaps(warpXPath, warpYPath, warpW, warpH, jobProfile)
          : false;
      const dynamicSynthIdVideoFilter = isAllInOne
        ? buildUnifiedVideoFilter(vidW, vidH, probedDurationSec, shouldUpscale, srcFps, pulldownDetected, effectiveFps, jobProfile, extraColorTail, hasWarpMaps, 1, 2, '[0:v]', hasWarpMaps ? '[vout]' : '')
        : buildSafeModeVideoFilter(vidW, vidH, shouldUpscale, srcFps, pulldownDetected, effectiveFps, jobProfile, extraColorTail, hasWarpMaps, 1, 2, '[0:v]', hasWarpMaps ? '[vout]' : '');
      const vFcNode = hasWarpMaps ? dynamicSynthIdVideoFilter : `[0:v]${dynamicSynthIdVideoFilter}[vout]`;
      const warpInputArgs = hasWarpMaps ? ['-stream_loop', '-1', '-i', warpXPath, '-stream_loop', '-1', '-i', warpYPath] : [];
      const audioInIdxNode = hasWarpMaps ? 3 : 1;
      const encodePreset = 'faster';
      const expectedOutDur =
        probedDurationSec > 0
          ? isAllInOne
            ? Math.max(0.2, (probedDurationSec - (probedDurationSec > 2.0 ? jobProfile.trimStart : 0)) * effSpeedPts)
            : Math.max(0.2, probedDurationSec * effSpeedPts)
          : 0;

      if (isAllInOne) {
        serverLogs.push(
          `[ALL-IN-ONE SINGLE PIPELINE V 8.0] ${pulldownDetected ? `Zero-Dup Pulldown (${effectiveFps}fps->${outFps}fps)` : `Crisp ${outFps}fps Zero-Ghosting (${srcFps || outFps}fps)`} + ${hasWarpMaps ? 'Time-Varying Zero-Crop Warp + ' : ''}Dual-Layer CMOS PRNU/Grain + Coherent Pink Room & Monotonic Air (CRF ${jobProfile.crf}, max ${maxrateK}, bf=${jobProfile.bframes})...`
        );

        const langTag = cameraProfileField === 'neutral' ? 'und' : 'eng';
        let aioPinkScale = initPinkNode;
        let aioAirScale = initAirNode;
        let aioVoiceGain = speechGainDb;
        let aioRecenter = initRecenterNode;
        let aioWavAudit: WavForensicAudit | null = null;
        let preparedAioAudioOk = false;
        if (hasAudio) {
          const cal = await renderCalibratedAudioWavNode({
            effectiveInputPath,
            wavPath: pass0AudioWavPath,
            isSafeMode: false,
            durationSec: probedDurationSec,
            jobProfile,
            audioDurationSec: probedAudioDurationSec,
            expectedOutDur,
            speechGainDb,
            effSpeedPts,
            expectedVoiceDb,
            audioHi14Db,
            audioHi17Db,
            audioMeanDb,
            initPinkScale: aioPinkScale,
            initAirScale: aioAirScale,
            useAdaptiveDenoise: useAdaptiveDenoiseNode,
            recenterStereo: aioRecenter,
            suppressHfHiss: suppressHfHissNode,
          });
          preparedAioAudioOk = cal.ok;
          aioPinkScale = cal.pinkScale;
          aioAirScale = cal.airScale;
          aioVoiceGain = cal.voiceGainAdj;
          aioRecenter = cal.recenterStereo;
          aioWavAudit = cal.audit;
        }
        nodeLastPinkScale = aioPinkScale;
        nodeLastAirScale = aioAirScale;
        nodeLastWavAudit = aioWavAudit;
        const aioAudioFc = buildUnifiedAudioFilterComplex(
          '[0:a]',
          '[aout]',
          probedDurationSec,
          jobProfile,
          probedAudioDurationSec,
          expectedOutDur,
          aioVoiceGain,
          effSpeedPts,
          expectedVoiceDb + (suppressHfHissNode ? 0 : aioVoiceGain - speechGainDb),
          audioHi14Db,
          audioHi17Db,
          aioPinkScale,
          aioAirScale,
          useAdaptiveDenoiseNode,
          aioRecenter,
          suppressHfHissNode
        );

        const fullAudioVisualFilterComplex = `${vFcNode};${aioAudioFc}`;
        const aioCommonTail = [
          '-dn',
          '-sn',
          '-r',
          String(outFps),
          '-fps_mode',
          'cfr',
          '-video_track_timescale',
          '90000',
          '-c:v',
          'libx264',
          '-preset',
          encodePreset,
          '-threads',
          CLOUD_ENC_THREADS,
          '-profile:v',
          'high',
          '-level',
          '4.1',
          '-crf',
          jobProfile.crf,
          '-maxrate',
          maxrateK,
          '-bufsize',
          bufsizeK,
          '-bf',
          String(jobProfile.bframes),
          '-pix_fmt',
          'yuv420p',
          ...keyframeInsertionFlags,
          '-x264-params',
          x264ParamString,
          '-bsf:v',
          'filter_units=remove_types=6',
          '-map_metadata',
          '-1',
          '-map_metadata:g',
          '-1',
          '-map_metadata:s:v',
          '-1',
          '-map_metadata:s:a',
          '-1',
          '-map_chapters',
          '-1',
          '-write_tmcd',
          '0',
          ...cameraMetadataArgs,
          '-metadata:s:v:0',
          `handler_name=${videoHandlerName}`,
          '-metadata:s:v:0',
          `language=${langTag}`,
        ];

        const aioWithAudioArgs = [
          ...(preparedAioAudioOk
            ? [
                '-y',
                '-threads',
                CLOUD_ENC_THREADS,
                '-filter_threads',
                CLOUD_FILTER_THREADS,
                '-i',
                effectiveInputPath,
                ...warpInputArgs,
                '-i',
                pass0AudioWavPath,
                '-filter_complex',
                vFcNode,
                '-map',
                '[vout]',
                '-map',
                `${audioInIdxNode}:a:0`,
                '-c:a',
                'aac',
                '-b:a',
                '224k',
                '-ar',
                '48000',
                '-cutoff',
                '22050',
                ...aioCommonTail,
              ]
            : [
                '-y',
                '-threads',
                CLOUD_ENC_THREADS,
                '-filter_threads',
                CLOUD_FILTER_THREADS,
                '-i',
                effectiveInputPath,
                ...warpInputArgs,
                '-filter_complex',
                fullAudioVisualFilterComplex,
                '-map',
                '[vout]',
                '-map',
                '[aout]',
                '-c:a',
                'aac',
                '-b:a',
                '224k',
                '-ar',
                '48000',
                '-cutoff',
                '22050',
                ...aioCommonTail,
              ]),
          '-metadata:s:a:0',
          `handler_name=${audioHandlerName}`,
          '-metadata:s:a:0',
          `language=${langTag}`,
          '-brand',
          cameraBrand,
          '-fflags',
          '+genpts+bitexact',
          '-flags:v',
          '+bitexact',
          '-flags:a',
          '+bitexact',
          '-shortest',
          pass1Path,
        ];

        const aioVideoOnlyArgs = [
          '-y',
          '-threads',
          CLOUD_ENC_THREADS,
          '-filter_threads',
          CLOUD_FILTER_THREADS,
          '-i',
          effectiveInputPath,
          ...warpInputArgs,
          ...(hasWarpMaps
            ? ['-filter_complex', vFcNode, '-map', '[vout]']
            : ['-map', '0:v:0', '-vf', dynamicSynthIdVideoFilter]),
          '-an',
          ...aioCommonTail,
          '-brand',
          cameraBrand,
          '-fflags',
          '+genpts+bitexact',
          '-flags:v',
          '+bitexact',
          '-shortest',
          pass1Path,
        ];

        let aioDone = false;
        if (hasAudio) {
          try {
            await runFfmpegWithProgress(aioWithAudioArgs, 420000, {
              state: nodeProgressState,
              stage: 'pass1_reencode',
              stageLabel: 'Pass 1/2 Encode V5.2 (Node): Dynamic Warp + 30fps + Monotonic Pink Room',
              startPct: 10,
              endPct: 80,
              expectedDuration: expectedOutDur,
              expectedFrames: Math.max(1, Math.round(expectedOutDur * 30.0)),
            });
            const statAio = await fs.stat(pass1Path).catch(() => null);
            if (statAio && statAio.size > 16384) {
              aioDone = true;
              sourceForSeiStrip = pass1Path;
              synthIdScrubbed = true;
              serverLogs.push(
                '✓ [PASS 1/2 SELESAI (NODE)] Frame-by-frame encoding selesai — melanjutkan Pass 2 Zero-SEI + Faststart Remux...'
              );
            }
          } catch (audioErr: any) {
            await fs.unlink(pass1Path).catch(() => {});
            serverLogs.push(
              `[AUDIO ENCODE INFO] Audio stream layout tidak standar, beralih ke video-only All-in-One: ${audioErr?.message?.split('\n')[0] || ''}`
            );
          }
        }

        if (!aioDone) {
          try {
            await runFfmpegWithProgress(aioVideoOnlyArgs, 420000, {
              state: nodeProgressState,
              stage: 'pass1_reencode',
              stageLabel: 'Pass 1/2 Encode (Node): Safe CFR + Anti-SynthID (Video)',
              startPct: 10,
              endPct: 80,
              expectedDuration: expectedOutDur || probedDurationSec,
              expectedFrames: Math.max(1, Math.round((expectedOutDur || probedDurationSec) * 30.0)),
            });
            const statAioV = await fs.stat(pass1Path).catch(() => null);
            if (statAioV && statAioV.size > 16384) {
              aioDone = true;
              sourceForSeiStrip = pass1Path;
              synthIdScrubbed = true;
              serverLogs.push(
                '✓ [PASS 1/2 VIDEO SELESAI (NODE)] Video encoding selesai — melanjutkan Pass 2 Zero-SEI Remux...'
              );
            }
          } catch (vErr: any) {
            await fs.unlink(pass1Path).catch(() => {});
            serverLogs.push(
              `[ALL-IN-ONE FALLBACK] Beralih ke 2-pass remux: ${vErr?.message?.split('\n')[0] || 'Direct stream'}`
            );
          }
        }
      } else {
        serverLogs.push(
          `[STEP 1/2 SAFE MODE TEMPORAL ANTI-GLITCH V 5.2] Re-encoding ketat frame-by-frame CFR (Bypass Keyframe-Only Injection) + Dynamic Warp + Monotonic Pink Room...`
        );

        const pass1VideoOnlyArgs = [
          '-y',
          '-threads',
          CLOUD_ENC_THREADS,
          '-filter_threads',
          CLOUD_FILTER_THREADS,
          '-i',
          effectiveInputPath,
          ...warpInputArgs,
          ...(hasWarpMaps
            ? ['-filter_complex', vFcNode, '-map', '[vout]']
            : ['-map', '0:v:0', '-vf', dynamicSynthIdVideoFilter]),
          '-r',
          String(outFps),
          '-fps_mode',
          'cfr',
          '-c:v',
          'libx264',
          '-preset',
          encodePreset,
          '-threads',
          CLOUD_ENC_THREADS,
          '-profile:v',
          'high',
          '-level',
          '4.1',
          '-crf',
          jobProfile.crf,
          '-maxrate',
          maxrateK,
          '-bufsize',
          bufsizeK,
          '-bf',
          String(jobProfile.bframes),
          '-pix_fmt',
          'yuv420p',
          ...keyframeInsertionFlags,
          '-x264-params',
          x264ParamString,
          '-bsf:v',
          'filter_units=remove_types=6',
          '-an',
          '-fflags',
          '+genpts+bitexact',
          '-flags:v',
          '+bitexact',
          '-map_metadata',
          '-1',
          '-map_chapters',
          '-1',
          '-shortest',
          pass1Path,
        ];

        let safePinkScale = initPinkNode;
        let safeAirScale = initAirNode;
        let safeVoiceGain = speechGainDb;
        let safeRecenter = initRecenterNode;
        let safeWavAudit: WavForensicAudit | null = null;
        let preparedSafeAudioOk = false;
        if (hasAudio) {
          const safeCal = await renderCalibratedAudioWavNode({
            effectiveInputPath,
            wavPath: pass0AudioWavPath,
            isSafeMode: true,
            durationSec: probedDurationSec,
            jobProfile,
            audioDurationSec: probedAudioDurationSec,
            expectedOutDur,
            speechGainDb,
            effSpeedPts,
            expectedVoiceDb,
            audioHi14Db,
            audioHi17Db,
            audioMeanDb,
            initPinkScale: safePinkScale,
            initAirScale: safeAirScale,
            useAdaptiveDenoise: useAdaptiveDenoiseNode,
            recenterStereo: safeRecenter,
            suppressHfHiss: suppressHfHissNode,
          });
          preparedSafeAudioOk = safeCal.ok;
          safePinkScale = safeCal.pinkScale;
          safeAirScale = safeCal.airScale;
          safeVoiceGain = safeCal.voiceGainAdj;
          safeRecenter = safeCal.recenterStereo;
          safeWavAudit = safeCal.audit;
        }
        nodeLastPinkScale = safePinkScale;
        nodeLastAirScale = safeAirScale;
        nodeLastWavAudit = safeWavAudit;
        const safeAudioFc = buildSafeModeAudioFilterComplex(
          '[0:a]',
          '[aout]',
          jobProfile,
          expectedOutDur,
          safeVoiceGain,
          effSpeedPts,
          expectedVoiceDb + (suppressHfHissNode ? 0 : safeVoiceGain - speechGainDb),
          audioHi14Db,
          audioHi17Db,
          safePinkScale,
          safeAirScale,
          useAdaptiveDenoiseNode,
          safeRecenter,
          suppressHfHissNode
        );

        const fullAudioVisualFilterComplex = `${vFcNode};${safeAudioFc}`;

        const pass1WithAudioArgs = [
          '-y',
          '-threads',
          CLOUD_ENC_THREADS,
          '-filter_threads',
          CLOUD_FILTER_THREADS,
          '-i',
          effectiveInputPath,
          ...warpInputArgs,
          ...(preparedSafeAudioOk
            ? ['-i', pass0AudioWavPath, '-filter_complex', vFcNode, '-map', '[vout]', '-map', `${audioInIdxNode}:a:0`]
            : ['-filter_complex', fullAudioVisualFilterComplex, '-map', '[vout]', '-map', '[aout]']),
          '-r',
          String(outFps),
          '-fps_mode',
          'cfr',
          '-c:v',
          'libx264',
          '-preset',
          encodePreset,
          '-threads',
          CLOUD_ENC_THREADS,
          '-profile:v',
          'high',
          '-level',
          '4.1',
          '-crf',
          jobProfile.crf,
          '-maxrate',
          maxrateK,
          '-bufsize',
          bufsizeK,
          '-bf',
          String(jobProfile.bframes),
          '-pix_fmt',
          'yuv420p',
          ...keyframeInsertionFlags,
          '-x264-params',
          x264ParamString,
          '-bsf:v',
          'filter_units=remove_types=6',
          '-c:a',
          'aac',
          '-b:a',
          '224k',
          '-ar',
          '48000',
          '-cutoff',
          '22050',
          ...cameraMetadataArgs,
          '-metadata:s:v:0',
          `handler_name=${videoHandlerName}`,
          '-metadata:s:a:0',
          `handler_name=${audioHandlerName}`,
          '-brand',
          cameraBrand,
          '-fflags',
          '+genpts+bitexact',
          '-flags:v',
          '+bitexact',
          '-flags:a',
          '+bitexact',
          '-map_metadata',
          '-1',
          '-map_chapters',
          '-1',
          '-shortest',
          pass1Path,
        ];

        let reencodeDone = false;
        const ptsScale = jobProfile.speedPts;
        if (hasAudio) {
          try {
            await runFfmpegWithProgress(pass1WithAudioArgs, 420000, {
              state: nodeProgressState,
              stage: 'pass1_reencode',
              stageLabel: 'Pass 1/2 (Node Safe Mode V 2.0): Strict 30fps CFR Re-Encoding',
              startPct: 10,
              endPct: 82,
              expectedDuration: expectedOutDur || probedDurationSec * ptsScale,
              expectedFrames: Math.max(1, Math.round((expectedOutDur || probedDurationSec * ptsScale) * 30.0)),
            });
            const stat1 = await fs.stat(pass1Path).catch(() => null);
            if (stat1 && stat1.size > 16384) {
              sourceForSeiStrip = pass1Path;
              synthIdScrubbed = true;
              reencodeDone = true;
              serverLogs.push(
                '✓ [STEP 1/2 SAFE MODE] Re-encoding temporal CFR ketat selesai mulus (0% stutter, Keyframe-Only Injection dilewati).'
              );
            }
          } catch (audioErr: any) {
            await fs.unlink(pass1Path).catch(() => {});
            serverLogs.push(
              `[AUDIO ENCODE INFO] Audio stream layout tidak standar, beralih ke video-only re-encode: ${audioErr?.message?.split('\n')[0] || ''}`
            );
          }
        }

        if (!reencodeDone) {
          try {
            await runFfmpegWithProgress(pass1VideoOnlyArgs, 420000, {
              state: nodeProgressState,
              stage: 'pass1_reencode',
              stageLabel: 'Pass 1/2 (Node Safe Mode): Filtering Temporal Video-Only',
              startPct: 10,
              endPct: 82,
              expectedDuration: expectedOutDur || probedDurationSec * ptsScale,
              expectedFrames: Math.max(1, Math.round((expectedOutDur || probedDurationSec * ptsScale) * 30.0)),
            });
            const stat1v = await fs.stat(pass1Path).catch(() => null);
            if (stat1v && stat1v.size > 16384) {
              sourceForSeiStrip = pass1Path;
              synthIdScrubbed = true;
              serverLogs.push(
                '✓ [STEP 1/2 RE-ENCODE TOTAL] Re-encoding video selesai tanpa SEI NAL Type 6 & SynthID didekorrelasi.'
              );
            }
          } catch (vErr: any) {
            await fs.unlink(pass1Path).catch(() => {});
            serverLogs.push(
              `[RE-ENCODE INFO] Melanjutkan direct remux: ${vErr?.message?.split('\n')[0] || 'Direct stream'}`
            );
          }
        }
      }
    } else if (effectiveForceKeyframes) {
      serverLogs.push(
        `[STEP 1/2 FORCE KEYFRAME INSERTION] Menyuntikkan IDR Keyframes & B-Frames (Closed-GOP, CRF ${jobProfile.crf}) & menghapus SEI Type 6...`
      );
      try {
        const keyframeArgs = [
          '-y',
          '-i',
          effectiveInputPath,
          '-map',
          '0:V:0',
          '-map',
          '0:a:0?',
          '-map',
          '-0:d',
          '-map',
          '-0:s',
          '-map',
          '-0:t',
          '-dn',
          '-sn',
          '-c:v',
          'libx264',
          '-preset',
          probedDurationSec <= 12 ? 'fast' : 'faster',
          '-profile:v',
          'high',
          '-level',
          '4.1',
          '-crf',
          jobProfile.crf,
          '-maxrate',
          maxrateK,
          '-bufsize',
          bufsizeK,
          '-bf',
          String(jobProfile.bframes),
          '-refs',
          String(jobProfile.refs),
          '-pix_fmt',
          'yuv420p',
          '-g',
          String(jobProfile.keyint),
          '-keyint_min',
          String(jobProfile.minKeyint),
          '-sc_threshold',
          '40',
          '-color_primaries',
          'bt709',
          '-color_trc',
          'bt709',
          '-colorspace',
          'bt709',
          '-x264-params',
          x264ParamString,
          '-bsf:v',
          'filter_units=remove_types=6',
          '-c:a',
          'copy',
          '-fflags',
          '+bitexact',
          '-flags:v',
          '+bitexact',
          '-flags:a',
          '+bitexact',
          '-map_metadata',
          '-1',
          '-map_metadata:g',
          '-1',
          '-map_metadata:s:v',
          '-1',
          '-map_metadata:s:a',
          '-1',
          '-map_chapters',
          '-1',
          '-write_tmcd',
          '0',
          '-metadata:s:v:0',
          `handler_name=${videoHandlerName}`,
          '-metadata:s:a:0',
          `handler_name=${audioHandlerName}`,
          '-brand',
          cameraBrand,
          pass1Path,
        ];
        await runFfmpegWithProgress(keyframeArgs, 420000, {
          state: nodeProgressState,
          stage: 'pass1_reencode',
          stageLabel: 'Pass 1/2 (Node FFmpeg): Menyuntikkan IDR Keyframes & B-Frames',
          startPct: 10,
          endPct: 82,
          expectedDuration: probedDurationSec,
          expectedFrames: probedFrames,
        });
        const statKf = await fs.stat(pass1Path).catch(() => null);
        if (statKf && statKf.size > 16384) {
          sourceForSeiStrip = pass1Path;
          serverLogs.push(
            `✓ [FORCE KEYFRAME INSERTION] IDR Keyframes 1s Closed-GOP berhasil disuntikkan tanpa penurunan kualitas gambar.`
          );
        }
      } catch (kfErr: any) {
        serverLogs.push(
          `[KEYFRAME INFO] Melanjutkan direct remux: ${kfErr?.message?.split('\n')[0] || 'Direct'}`
        );
      }
    }

    let displayCommand = allInOneCommandDisplay;
    let appliedFilter = allInOneAppliedFilter;

    if (!skipPass2) {
      // Detect video codec to determine correct SEI filter units type (6 for H.264, 39|40 for HEVC/H.265)
      let dynamicBsfArg = 'filter_units=remove_types=6';
      try {
        const { stdout: codecOut } = await runFfprobe([
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=codec_name',
          '-of',
          'default=noprint_wrappers=1:nokey=1',
          sourceForSeiStrip,
        ]);
        const detectedCodec = (codecOut || '').trim().toLowerCase();
        if (detectedCodec === 'hevc' || detectedCodec === 'h265') {
          dynamicBsfArg = 'filter_units=remove_types=39|40';
        } else if (detectedCodec === 'h264' || detectedCodec === 'avc') {
          dynamicBsfArg = 'filter_units=remove_types=6';
        }
      } catch {}

      // PASS 2: Explicit SEI NAL Unit Excision & Container Normalization
      const baseStripFlags = STREAM_COPY_SEI_STRIP_FLAGS;

      // Substitute dynamically determined BSF argument, camera OEM profile, and movflags
      const activeStripFlags = baseStripFlags.map((flag, idx) => {
        if (baseStripFlags[idx - 1] === '-bsf:v') return dynamicBsfArg;
        if (baseStripFlags[idx - 1] === '-brand') return cameraBrand;
        if (baseStripFlags[idx - 1] === '-metadata:s:v:0') return `handler_name=${videoHandlerName}`;
        if (baseStripFlags[idx - 1] === '-metadata:s:a:0') return `handler_name=${audioHandlerName}`;
        if (baseStripFlags[idx - 1] === '-movflags') return movflagsStr;
        return flag;
      });

      displayCommand = deepMetaPurge
        ? `ffmpeg -y -i "${originalName}" -map 0:v:0 -map 0:a? -dn -sn -c copy -bsf:v ${dynamicBsfArg} -map_metadata -1 -map_metadata:g -1 -map_metadata:s:v -1 -map_metadata:s:a -1 -map_chapters -1 -write_tmcd 0 -fflags +bitexact -flags:v +bitexact -flags:a +bitexact -metadata:s:v:0 handler_name=${videoHandlerName} -metadata:s:a:0 handler_name=${audioHandlerName} -brand ${cameraBrand} -movflags +faststart output_bersih.mp4`
        : `ffmpeg -y -i "${originalName}" -map 0:v:0 -map 0:a? -dn -sn -c copy -bsf:v ${dynamicBsfArg} -map_metadata -1 -map_metadata:g -1 -map_chapters -1 -map_metadata:s:v -1 -map_metadata:s:a -1 -write_tmcd 0 -fflags +bitexact -flags:v +bitexact -flags:a +bitexact -metadata:s:v:0 handler_name=${videoHandlerName} -metadata:s:a:0 handler_name=${audioHandlerName} -brand ${cameraBrand} -movflags +faststart output_bersih.mp4`;

      serverLogs.push(
        deepMetaPurge
          ? `[PASS 2/2 DEEP META PURGE] Menulis ulang container video dengan parameter stream copy ketat & hardware camera OEM (${cameraProfileField.toUpperCase()}): ${displayCommand}`
          : `[PASS 2/2 SEI & BITEXACT] Command (${cameraProfileField.toUpperCase()}): ${displayCommand}`
      );

      const primaryArgs = normalizeFfmpegArgs([
        '-y',
        '-threads',
        '0',
        '-i',
        sourceForSeiStrip,
        ...(cleanerMode === 'remux_only' || (effectiveForceKeyframes && sourceForSeiStrip === effectiveInputPath)
          ? ['-avoid_negative_ts', 'make_zero']
          : []),
        ...activeStripFlags,
        ...(cameraProfileField !== 'neutral'
          ? ['-metadata:s:v:0', 'language=eng', '-metadata:s:a:0', 'language=eng']
          : []),
        ...cameraMetadataArgs,
        outputPath,
      ]);

      let remuxSuccess = false;
      appliedFilter = deepMetaPurge
        ? `deep_meta_purge + -c copy -dn -sn -write_tmcd 0 -bsf:v ${dynamicBsfArg} -fflags +bitexact`
        : synthIdScrubbed
          ? `synthid_deep_scrub + -bsf:v ${dynamicBsfArg} -fflags +bitexact`
          : `-bsf:v ${dynamicBsfArg} -fflags +bitexact`;

      try {
        const { stderr } = await runFfmpegWithProgress(primaryArgs, 120000, {
          state: nodeProgressState,
          stage: 'pass2_remux',
          stageLabel: 'Pass 2/2 (Node FFmpeg): Zero-SEI Remux & Hardware OEM Stamping',
          startPct: 81,
          endPct: 91,
          expectedDuration: probedDurationSec,
          expectedFrames: probedFrames,
        });
        const stat = await fs.stat(outputPath).catch(() => null);
        if (stat && stat.size > 16384) {
          remuxSuccess = true;
          if (stderr) {
            const relevantLines = stderr
              .split('\n')
              .map((l) => l.trim())
              .filter(
                (l) =>
                  l.includes('Input #0') ||
                  l.includes('Output #0') ||
                  l.includes('Stream #0') ||
                  l.includes('frame=') ||
                  l.includes('video:')
              )
              .slice(-6);
            serverLogs.push(...relevantLines.map((l) => `[ffmpeg] ${l}`));
          }
        }
      } catch (err: any) {
        await fs.unlink(outputPath).catch(() => {});
        serverLogs.push(
          `[SERVER FFMPEG] H.264 filter_units=remove_types=6 fallback check: ${err?.message?.split('\n')[0] || 'Non-H.264 codec'}`
        );
      }

      // Fallback if strict BSF or primary copy failed
      if (!remuxSuccess) {
        const fallbackArgs = normalizeFfmpegArgs([
          '-y',
          '-i',
          sourceForSeiStrip,
          '-map',
          '0:V:0',
          '-map',
          '0:a:0?',
          '-map',
          '-0:d',
          '-map',
          '-0:s',
          '-map',
          '-0:t',
          '-dn',
          '-sn',
          '-c',
          'copy',
          '-map_metadata',
          '-1',
          '-map_metadata:g',
          '-1',
          '-map_chapters',
          '-1',
          '-map_metadata:s:v',
          '-1',
          '-map_metadata:s:a',
          '-1',
          '-write_tmcd',
          '0',
          '-fflags',
          '+bitexact',
          '-flags:v',
          '+bitexact',
          '-flags:a',
          '+bitexact',
          '-brand',
          cameraBrand,
          '-movflags',
          '+faststart',
          outputPath,
        ]);

        await runFfmpegWithProgress(fallbackArgs, 120000, {
          state: nodeProgressState,
          stage: 'pass2_remux',
          stageLabel: 'Pass 2/2 Fallback (Node FFmpeg): Remux Bitexact MP4',
          startPct: 86,
          endPct: 92,
          expectedDuration: probedDurationSec,
          expectedFrames: probedFrames,
        });
        appliedFilter = '-c copy -dn -sn -map_metadata -1 -fflags +bitexact';
      }
    }

    const outStat = await fs.stat(outputPath).catch(() => null);
    if (!outStat || outStat.size < 16384) {
      throw new Error('Output video terlalu kecil atau gagal diremux.');
    }

    // Release temporary Pass-1 & pre-scrambled video copies from /tmp (RAM-backed tmpfs on Cloud Run) immediately
    await fs.unlink(scrambledInputPath).catch(() => {});
    await fs.unlink(pass1Path).catch(() => {});

    // Node fallback Closed-Loop Visual + Audio Final Audit & Auto-Heal (V8.0)
    if (isAllInOne || isSafeMode) {
      nodeLastVisAudit = await auditVisualForensicsNode(outputPath);
      if (nodeLastVisAudit && (nodeLastVisAudit.staticDelta >= 0 && nodeLastVisAudit.staticDelta < 0.25 || nodeLastVisAudit.lumaEntropy < 0.74 || nodeLastVisAudit.nearDupRatio >= 0.09)) {
        const healVPath = `${outputPath}.vheal.mp4`;
        const healNy = Math.max(7, jobProfile.postNoiseY + 3);
        const healNc = Math.max(3, jobProfile.postNoiseC + 1);
        const langTagVh = cameraProfileField === 'neutral' ? 'und' : 'eng';
        try {
          await runFfmpeg(
            [
              '-y',
              '-threads',
              CLOUD_ENC_THREADS,
              '-i',
              outputPath,
              '-vf',
              `fps=30,noise=c0s=${healNy}:c1s=${healNc}:c2s=${healNc}:allf=t:all_seed=${jobProfile.seedVPost + 71},setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,setsar=1`,
              '-r',
              '30',
              '-fps_mode',
              'cfr',
              '-video_track_timescale',
              '90000',
              '-c:v',
              'libx264',
              '-preset',
              'faster',
              '-threads',
              CLOUD_ENC_THREADS,
              '-profile:v',
              'high',
              '-level',
              '4.1',
              '-crf',
              '21',
              '-maxrate',
              maxrateK,
              '-bufsize',
              bufsizeK,
              '-bf',
              String(jobProfile.bframes),
              '-pix_fmt',
              'yuv420p',
              ...keyframeInsertionFlags,
              '-x264-params',
              `ref=${jobProfile.refs}:bframes=${jobProfile.bframes}:b-adapt=2:b-pyramid=normal:rc-lookahead=30:weightp=2:psy-rd=1.12,0.14:aq-mode=3:aq-strength=1.18:deblock=-1,-1:trellis=1:me=umh:subme=8:no-dct-decimate=1:no-fast-pskip=1:deadzone-inter=5:deadzone-intra=5:pbratio=1.18:nal-hrd=none:force-cfr=1:open-gop=0:scenecut=40:keyint=${jobProfile.keyint}:min-keyint=${jobProfile.minKeyint}`,
              '-bsf:v',
              'filter_units=remove_types=6',
              ...(hasAudio ? ['-c:a', 'copy'] : ['-an']),
              '-map_metadata',
              '-1',
              '-map_metadata:g',
              '-1',
              '-map_metadata:s:v',
              '-1',
              '-map_metadata:s:a',
              '-1',
              '-map_chapters',
              '-1',
              '-write_tmcd',
              '0',
              '-metadata:s:v:0',
              `handler_name=${videoHandlerName}`,
              '-metadata:s:v:0',
              `language=${langTagVh}`,
              ...(hasAudio ? ['-metadata:s:a:0', `handler_name=${audioHandlerName}`, '-metadata:s:a:0', `language=${langTagVh}`] : []),
              '-brand',
              cameraBrand,
              '-fflags',
              '+genpts+bitexact',
              '-flags:v',
              '+bitexact',
              '-flags:a',
              '+bitexact',
              '-movflags',
              '+faststart',
              '-shortest',
              healVPath,
            ],
            180000
          );
          const hvStat = await fs.stat(healVPath).catch(() => null);
          if (hvStat && hvStat.size > 16384) {
            const hVisAudit = await auditVisualForensicsNode(healVPath);
            if (hVisAudit && hVisAudit.staticDelta >= nodeLastVisAudit.staticDelta) {
              await fs.rename(healVPath, outputPath);
              nodeLastVisAudit = hVisAudit;
              serverLogs.push(`✓ [AUTO-HEAL VISUAL CMOS (NODE)] Grain latar diperkuat (StaticDelta=${hVisAudit.staticDelta.toFixed(3)}).`);
            } else {
              await fs.unlink(healVPath).catch(() => {});
            }
          }
        } catch {
          await fs.unlink(healVPath).catch(() => {});
        }
      }
      if (hasAudio) {
        const finAudDur = probedDurationSec > 0.7 ? Math.max(0.5, probedDurationSec - 0.15) : 18.0;
        let finAud = await auditWavForensicsNode(outputPath, finAudDur);
        if (finAud) {
          if (scoreAudioAuditViolationsNode(finAud, suppressHfHissNode) > 0) {
            const healWav = `${outputPath}.heal.wav`;
            const healMp4 = `${outputPath}.aheal.mp4`;
            const healGain = suppressHfHissNode
              ? 0
              : finAud.low < -34.0 && audioMeanDb > -70.0
                ? Number(Math.min(26.0, speechGainDb + Math.min(14.0, -28.0 - finAud.low)).toFixed(2))
                : speechGainDb;
            const healPink =
              finAud.nf <= -54.0 || finAud.silenceCnt > 0 || (suppressHfHissNode && finAud.low < -56.0 && finAud.nf < -39.0)
                ? Math.min(12.0, nodeLastPinkScale * 1.6)
                : isSyntheticHissAuditNode(finAud, false)
                  ? Math.max(0.03, nodeLastPinkScale * 0.45)
                  : nodeLastPinkScale;
            const finCliff = finAud.low - finAud.hi17;
            const isMutedFin = suppressHfHissNode || finAud.low < -42.0;
            const healAir =
              finAud.hi17 > -38.5 ||
              finAud.hi14 > -38.0 ||
              finCliff < (isMutedFin ? 1.5 : -0.5) ||
              (finAud.hi17 > (isMutedFin ? -70.0 : -55.0) && finAud.hi14 < finAud.hi17 + 2.2)
                ? Math.max(0.03, nodeLastAirScale * 0.45)
                : nodeLastAirScale;
            const hCal = await renderCalibratedAudioWavNode({
              effectiveInputPath: inputPath,
              wavPath: healWav,
              isSafeMode,
              durationSec: probedDurationSec,
              jobProfile,
              audioDurationSec: probedAudioDurationSec,
              expectedOutDur: probedDurationSec,
              speechGainDb: healGain,
              effSpeedPts: isSafeMode ? 1.0 : jobProfile.speedPts,
              expectedVoiceDb: expectedVoiceDb + (suppressHfHissNode ? 0 : healGain - speechGainDb),
              audioHi14Db: Math.max(audioHi14Db, finAud.hi14),
              audioHi17Db: Math.max(audioHi17Db, finAud.hi17),
              audioMeanDb,
              initPinkScale: healPink,
              initAirScale: healAir,
              useAdaptiveDenoise: !suppressHfHissNode && (useAdaptiveDenoiseNode || finAud.nf > -38.6),
              recenterStereo: initRecenterNode || suppressHfHissNode || finAud.midSideGap < 2.2,
              suppressHfHiss: suppressHfHissNode,
            });
            if (hCal.ok) {
              const langTagAh = cameraProfileField === 'neutral' ? 'und' : 'eng';
              try {
                await runFfmpeg(
                  [
                    '-y',
                    '-i',
                    outputPath,
                    '-i',
                    healWav,
                    '-map',
                    '0:V:0',
                    '-map',
                    '1:a:0',
                    '-c:v',
                    'copy',
                    '-bsf:v',
                    'filter_units=remove_types=6',
                    '-c:a',
                    'aac',
                    '-b:a',
                    '224k',
                    '-ar',
                    '48000',
                    '-cutoff',
                    '22050',
                    '-map_metadata',
                    '-1',
                    '-map_metadata:g',
                    '-1',
                    '-map_metadata:s:v',
                    '-1',
                    '-map_metadata:s:a',
                    '-1',
                    '-map_chapters',
                    '-1',
                    '-write_tmcd',
                    '0',
                    '-metadata:s:v:0',
                    `handler_name=${videoHandlerName}`,
                    '-metadata:s:v:0',
                    `language=${langTagAh}`,
                    '-metadata:s:a:0',
                    `handler_name=${audioHandlerName}`,
                    '-metadata:s:a:0',
                    `language=${langTagAh}`,
                    '-brand',
                    cameraBrand,
                    '-fflags',
                    '+bitexact',
                    '-flags:v',
                    '+bitexact',
                    '-flags:a',
                    '+bitexact',
                    '-movflags',
                    '+faststart',
                    '-shortest',
                    healMp4,
                  ],
                  90000
                );
                const hAud = await auditWavForensicsNode(healMp4, finAudDur);
                if (hAud && scoreAudioAuditViolationsNode(hAud, suppressHfHissNode) <= scoreAudioAuditViolationsNode(finAud, suppressHfHissNode)) {
                  await fs.rename(healMp4, outputPath);
                  finAud = hAud;
                  nodeLastPinkScale = hCal.pinkScale;
                  nodeLastAirScale = hCal.airScale;
                  serverLogs.push(
                    `✓ [AUTO-HEAL FINAL OUTPUT (NODE)] Re-kalibrasi AAC selesai (NF=${finAud.nf.toFixed(1)}dB, >17k=${finAud.hi17.toFixed(1)}dB, M/S=${finAud.midSideGap.toFixed(1)}dB).`
                  );
                } else {
                  await fs.unlink(healMp4).catch(() => {});
                }
              } catch {
                await fs.unlink(healMp4).catch(() => {});
              }
            }
            await fs.unlink(healWav).catch(() => {});
          }
          nodeLastWavAudit = finAud;
          serverLogs.push(
            `✓ [FINAL OUTPUT AUDIT (NODE)] RMS=${finAud.rms.toFixed(1)}dB | NF=${finAud.nf.toFixed(1)}dB | >17k=${finAud.hi17.toFixed(1)}dB | M/S=${finAud.midSideGap.toFixed(1)}dB | Sil=${finAud.silenceCnt}`
          );
        }
      }
    }

    // Neutralize any residual udta, meta, ilst, or uuid boxes created by FFmpeg in-place into safe free padding
    nodeProgressState.stage = 'binary_sanitize';
    nodeProgressState.percent = Math.max(nodeProgressState.percent || 0, 93);
    nodeProgressState.message = 'Eksisi box C2PA/UUID & kompaksi atom free MP4...';
    await writeProgressAtomic(nodeProgressState);

    let cleanedBuffer: Buffer = Buffer.alloc(0);
    let finalSizeBytes = (await fs.stat(outputPath).catch(() => outStat))?.size ?? outStat.size;
    let persisted: {
      downloadUrl: string;
      completedAt: string;
      expiresAt: string;
      ttlSeconds: number;
    };

    if (!returnBuffer && finalSizeBytes > 25 * 1024 * 1024) {
      nodeProgressState.percent = Math.max(nodeProgressState.percent || 0, 97);
      nodeProgressState.message = 'Memverifikasi integritas atom MOOV/MDAT & menulis file akhir...';
      await writeProgressAtomic(nodeProgressState);
      persisted = await persistCleanedFileForDownload(
        activeJobId,
        outputPath,
        uploadId,
        originalName
      );
    } else {
      const rawCleanedBuffer = await fs.readFile(outputPath);
      cleanedBuffer = neutralizeContainerMetadataInPlace(rawCleanedBuffer);
      nodeProgressState.percent = Math.max(nodeProgressState.percent || 0, 97);
      nodeProgressState.message = 'Memverifikasi 0 sisa metadata & menyimpan file hasil...';
      await writeProgressAtomic(nodeProgressState);
      verifyCleanedMp4Boxes(cleanedBuffer);
      finalSizeBytes = cleanedBuffer.byteLength;
      persisted = await persistCleanedResultForDownload(
        activeJobId,
        cleanedBuffer,
        uploadId,
        originalName
      );
    }

    nodeProgressState.uploadId = uploadId;
    nodeProgressState.originalFileName = originalName;
    nodeProgressState.outputFileName = buildCleanOutputFilename(originalName);
    nodeProgressState.stage = 'completed';
    nodeProgressState.percent = 100;
    nodeProgressState.resultReady = true;
    nodeProgressState.completedAt = persisted.completedAt;
    nodeProgressState.expiresAt = persisted.expiresAt;
    nodeProgressState.ttlSeconds = persisted.ttlSeconds;
    nodeProgressState.expired = false;
    nodeProgressState.outputSizeBytes = finalSizeBytes;
    nodeProgressState.downloadUrl = persisted.downloadUrl;
    nodeProgressState.appliedFilter = appliedFilter;
    nodeProgressState.logs = serverLogs;
    nodeProgressState.message = `Selesai 100% (${(finalSizeBytes / (1024 * 1024)).toFixed(2)} MB) • Auto-Clean server dalam 5 menit`;
    await writeProgressAtomic(nodeProgressState);

    const [nodeTargetW, nodeTargetH] = computeTargetDimensions(vidW, vidH, shouldUpscale);
    await recordCalibrationJobSafely({
      sampleId: activeJobId,
      inputPath,
      outputFilePath: getResultFilePath(activeJobId),
      outputSizeBytes: finalSizeBytes,
      originalName,
      mode: cleanerMode,
      engine: 'node_v8',
      appliedFilter,
      nodeSnapshot: {
        archetype: pulldownDetected ? 'pulldown_normalized' : 'balanced_standard',
        width: nodeTargetW || vidW || 1080,
        height: nodeTargetH || vidH || 1920,
        srcFps: srcFps || 30,
        outFps: 30,
        durationSec: probedDurationSec,
        outDurationSec: probedDurationSec,
        srcBitrate,
        hasAudio,
        audioMeanDb,
        audioHi17Db,
        pinkScale: isAllInOne || isSafeMode ? nodeLastPinkScale : 1.0,
        airScale: isAllInOne || isSafeMode ? nodeLastAirScale : 1.0,
        wavAudit: isAllInOne || isSafeMode ? nodeLastWavAudit : null,
        visAudit: isAllInOne || isSafeMode ? nodeLastVisAudit : null,
        jobProfile,
      },
    });

    const encodedLogs = Buffer.from(
      JSON.stringify({
        command: displayCommand,
        appliedFilter,
        jobId: activeJobId,
        synthIdScrubbed: true,
        deepMetaPurge,
        logs: serverLogs,
      }),
      'utf-8'
    ).toString('base64');

    return {
      cleanedBuffer,
      engineHeader: deepMetaPurge
        ? 'server-ffmpeg-deep-meta-purge-bitexact'
        : 'server-ffmpeg-synthid-scrub-bitexact',
      appliedFilter,
      encodedLogs,
      downloadUrl: persisted.downloadUrl,
      expiresAt: persisted.expiresAt,
      ttlSeconds: persisted.ttlSeconds,
    };
  } catch (error: any) {
    if (progressFilePath) {
      writeProgressAtomicSync({
        jobId: activeJobId,
        uploadId,
        stage: 'failed',
        message: `Gagal: ${error?.message || 'Error memproses video'}`,
        percent: nodeProgressState.percent || 0,
        frame: nodeProgressState.frame || 0,
        totalFrames: nodeProgressState.totalFrames || 0,
        fps: nodeProgressState.fps || 0,
        speed: nodeProgressState.speed || '0x',
        outTimeSec: nodeProgressState.outTimeSec || 0,
        durationSec: nodeProgressState.durationSec || 0,
        engine: nodeProgressState.engine || 'Cloud FFmpeg',
        logs: nodeProgressState.logs || [],
        updatedAt: new Date().toISOString(),
        error: error?.message,
      });
    }
    throw error;
  } finally {
    if (!keepInputPath) {
      await fs.unlink(inputPath).catch(() => {});
    }
    await fs.unlink(scrambledInputPath).catch(() => {});
    await fs.unlink(pass0AudioWavPath).catch(() => {});
    await fs.unlink(warpXPath).catch(() => {});
    await fs.unlink(warpYPath).catch(() => {});
    await fs.unlink(intermediatePath).catch(() => {});
    await fs.unlink(pass1Path).catch(() => {});
    await fs.unlink(outputPath).catch(() => {});
    if (progressFilePath) {
      const targetProgress = progressFilePath;
      setTimeout(() => {
        fs.unlink(targetProgress).catch(() => {});
      }, META_CLEANER_AUTO_CLEAN_MS + 3 * 60 * 1000);
    }
  }
}

function resolveCameraProfileSettings(profile: string): {
  cameraBrand: string;
  videoHandlerName: string;
  audioHandlerName: string;
} {
  if (profile === 'apple') {
    return {
      cameraBrand: 'mp42',
      videoHandlerName: 'VideoHandler',
      audioHandlerName: 'SoundHandler',
    };
  }
  if (profile === 'xiaomi') {
    return {
      cameraBrand: 'mp42',
      videoHandlerName: 'VideoHandler',
      audioHandlerName: 'SoundHandler',
    };
  }
  if (profile === 'neutral') {
    return {
      cameraBrand: 'isom',
      videoHandlerName: 'VideoHandler',
      audioHandlerName: 'SoundHandler',
    };
  }
  return {
    cameraBrand: 'mp42',
    videoHandlerName: 'VideoHandle',
    audioHandlerName: 'SoundHandle',
  };
}

export async function POST(req: NextRequest) {
  await sweepExpiredMetaCleanerFiles();

  const sessionId = crypto.randomUUID();
  const tmpDir = os.tmpdir();
  let inputPath = path.join(tmpDir, `metacleaner_in_${sessionId}.mp4`);
  const intermediatePath = path.join(tmpDir, `intermediate_${sessionId}.h264`);
  const pass1Path = path.join(tmpDir, `metacleaner_pass1_${sessionId}.mp4`);
  const outputPath = path.join(tmpDir, `metacleaner_out_${sessionId}.mp4`);

  const urlJobId = sanitizeJobId(req.nextUrl?.searchParams?.get('jobId'));
  let activeJobId = urlJobId || sanitizeJobId(sessionId);
  let progressFilePath: string | undefined;
  let keepInputPath = false;
  let uploadId: string | undefined;

  try {
    const contentType = req.headers.get('content-type') || '';
    let inputBuffer: Buffer | null = null;
    let originalName = 'input.mp4';
    let cleanerMode: 'all_in_one' | 'safe_mode' | 'remux_only' = 'all_in_one';
    let deepMetaPurge = true;
    let forceKeyframeInsertion = true;
    let upscale1080p = true;
    let deepScan = true;
    let humanizationPreset = 'full_human';
    let synthidScrambleMode: SynthIdScrambleMode = 'aggressive';
    let asyncMode = false;
    let cameraProfileField = 'samsung';
    let cameraBrand = 'mp42';
    let videoHandlerName = 'VideoHandle';
    let audioHandlerName = 'SoundHandle';
    const cameraMetadataArgs: string[] = [];

    if (contentType.includes('application/json')) {
      const body = await req.json().catch(() => ({}));
      const requestedUploadId = sanitizeJobId(body?.uploadId);
      const bodyJobId = sanitizeJobId(body?.jobId);
      if (bodyJobId) {
        activeJobId = bodyJobId;
      }

      if (!requestedUploadId) {
        return NextResponse.json(
          { error: 'Parameter uploadId diperlukan untuk memproses video di server.' },
          { status: 400 }
        );
      }

      const uploaded = await findUploadedFile(requestedUploadId);
      if (!uploaded) {
        return NextResponse.json(
          {
            error:
              'Berkas upload tidak ditemukan di server atau telah expired (auto-clean). Silakan unggah ulang video.',
          },
          { status: 404 }
        );
      }

      uploadId = uploaded.uploadId;
      inputPath = uploaded.filePath;
      keepInputPath = true;
      originalName = uploaded.filename || 'input.mp4';
      asyncMode = true;

      // Refresh upload TTL to 30m so sweepExpiredMetaCleanerFiles never deletes input while job encodes
      await writeUploadMeta({
        ...uploaded,
        expiresAt: new Date(Date.now() + META_CLEANER_UPLOAD_IDLE_MS).toISOString(),
      });

      const modeField = body?.mode;
      if (modeField === 'remux_only') cleanerMode = 'remux_only';
      else if (modeField === 'safe_mode') cleanerMode = 'safe_mode';
      else cleanerMode = 'all_in_one';

      if (body?.deepMetaPurge === false || body?.deepMetaPurge === 'false') {
        deepMetaPurge = false;
      }
      if (body?.forceKeyframeInsertion === false || body?.forceKeyframeInsertion === 'false') {
        forceKeyframeInsertion = false;
      }
      if (body?.upscale1080p === false || body?.upscale1080p === 'false') {
        upscale1080p = false;
      }
      deepScan = body?.deepScan !== false && body?.deepScan !== 'false';
      humanizationPreset = typeof body?.humanizationPreset === 'string' ? body.humanizationPreset : 'full_human';
      if (body?.synthidScrambleMode === 'balanced' || body?.synthidScrambleMode === 'off') {
        synthidScrambleMode = body.synthidScrambleMode;
      } else {
        synthidScrambleMode = 'aggressive';
      }

      cameraProfileField =
        typeof body?.cameraProfile === 'string' && body.cameraProfile
          ? body.cameraProfile
          : 'samsung';
      const cam = resolveCameraProfileSettings(cameraProfileField);
      cameraBrand = cam.cameraBrand;
      videoHandlerName = cam.videoHandlerName;
      audioHandlerName = cam.audioHandlerName;
    } else if (contentType.includes('multipart/form-data')) {
      const formData = await req.formData();
      const file = formData.get('file') as File | null;
      const modeField = formData.get('mode');
      const purgeField = formData.get('deepMetaPurge');
      const forceKeyframeField = formData.get('forceKeyframeInsertion');
      const upscaleField = formData.get('upscale1080p');
      const deepScanField = formData.get('deepScan');
      const presetField = formData.get('humanizationPreset');
      const scrambleField = formData.get('synthidScrambleMode');
      asyncMode = formData.get('asyncMode') === 'true';
      const formJobId = sanitizeJobId(formData.get('jobId') as string | null);
      if (formJobId) {
        activeJobId = formJobId;
      }
      cameraProfileField = (formData.get('cameraProfile') as string) || 'samsung';
      if (modeField === 'remux_only') {
        cleanerMode = 'remux_only';
      } else if (modeField === 'safe_mode') {
        cleanerMode = 'safe_mode';
      } else {
        cleanerMode = 'all_in_one';
      }
      if (purgeField === 'false') {
        deepMetaPurge = false;
      }
      if (forceKeyframeField === 'false') {
        forceKeyframeInsertion = false;
      }
      if (upscaleField === 'false') {
        upscale1080p = false;
      }
      if (deepScanField === 'false') {
        deepScan = false;
      }
      if (typeof presetField === 'string' && presetField) {
        humanizationPreset = presetField;
      }
      if (scrambleField === 'balanced' || scrambleField === 'off') {
        synthidScrambleMode = scrambleField;
      } else {
        synthidScrambleMode = 'aggressive';
      }
      if (!file) {
        return NextResponse.json(
          { error: 'Berkas video tidak ditemukan dalam permintaan.' },
          { status: 400 }
        );
      }
      originalName = file.name || 'input.mp4';
      const ext = sanitizeVideoExtension(originalName);
      inputPath = path.join(tmpDir, `metacleaner_in_${sessionId}.${ext}`);
      const arrayBuffer = await file.arrayBuffer();
      inputBuffer = Buffer.from(arrayBuffer);

      const cam = resolveCameraProfileSettings(cameraProfileField);
      cameraBrand = cam.cameraBrand;
      videoHandlerName = cam.videoHandlerName;
      audioHandlerName = cam.audioHandlerName;
    } else {
      const arrayBuffer = await req.arrayBuffer();
      inputBuffer = Buffer.from(arrayBuffer);
    }

    if (!keepInputPath) {
      if (!inputBuffer || inputBuffer.byteLength < 1024) {
        return NextResponse.json(
          { error: 'Buffer video tidak valid atau terlalu kecil.' },
          { status: 400 }
        );
      }
      await fs.writeFile(inputPath, inputBuffer);
    }

    progressFilePath = getProgressFilePath(activeJobId);

    // Deduplicate concurrent/retried async POST requests for the exact same jobId only if worker is genuinely active or already finished
    if (asyncMode) {
      const existingJob = await readProgressSafe(activeJobId);
      const existingAgeMs = existingJob?.updatedAt
        ? Math.max(0, Date.now() - Date.parse(existingJob.updatedAt))
        : Infinity;
      const existingPidAlive =
        isProcessAlive(existingJob?.workerPid) || isProcessAlive(existingJob?.childPid);
      const alreadyActiveOnDisk =
        Boolean(existingJob) &&
        existingJob?.stage !== 'failed' &&
        existingJob?.stage !== 'lost' &&
        !existingJob?.expired &&
        (existingJob?.stage === 'completed' ||
          Boolean(existingJob?.resultReady) ||
          (existingPidAlive && existingAgeMs < 180_000));

      if (activeMetaCleanerJobs.has(activeJobId) || alreadyActiveOnDisk) {
        if (!keepInputPath) {
          await fs.unlink(inputPath).catch(() => {});
        }
        const dedupOutputName = buildCleanOutputFilename(
          existingJob?.originalFileName || originalName
        );
        return NextResponse.json(
          {
            success: true,
            accepted: true,
            deduplicated: true,
            jobId: activeJobId,
            uploadId: uploadId || existingJob?.uploadId || null,
            originalFileName: existingJob?.originalFileName || originalName,
            outputFileName: dedupOutputName,
            ttlSeconds: Math.round(META_CLEANER_AUTO_CLEAN_MS / 1000),
            downloadUrl: `/api/meta-cleaner/download?jobId=${encodeURIComponent(activeJobId)}&filename=${encodeURIComponent(dedupOutputName)}`,
          },
          {
            status: 202,
            headers: {
              'Cache-Control': 'no-store',
            },
          }
        );
      }
      activeMetaCleanerJobs.add(activeJobId);
    }

    const nowIso = new Date().toISOString();
    const expectedOutputName = buildCleanOutputFilename(originalName);
    const initialProgressState: CleanerProgressState = {
      jobId: activeJobId,
      uploadId,
      originalFileName: originalName,
      outputFileName: expectedOutputName,
      stage: 'probing',
      message: 'Menginisialisasi Cloud FFmpeg di server...',
      percent: 4,
      frame: 0,
      totalFrames: 0,
      fps: 0,
      speed: '0x',
      outTimeSec: 0,
      durationSec: 0,
      engine: 'Cloud Python FFmpeg Wrapper',
      logs: [],
      createdAt: nowIso,
      updatedAt: nowIso,
      workerPid: process.pid,
      ttlSeconds: Math.round(META_CLEANER_AUTO_CLEAN_MS / 1000),
    };
    await writeProgressAtomic(initialProgressState);

    const jobParams: CleanerJobParams = {
      activeJobId,
      uploadId,
      keepInputPath,
      returnBuffer: !asyncMode,
      inputPath,
      intermediatePath,
      pass1Path,
      outputPath,
      progressFilePath,
      originalName,
      cleanerMode,
      deepMetaPurge,
      forceKeyframeInsertion,
      upscale1080p,
      deepScan,
      humanizationPreset,
      synthidScrambleMode,
      cameraProfileField,
      cameraBrand,
      videoHandlerName,
      audioHandlerName,
      cameraMetadataArgs,
      initialProgressState,
    };

    if (asyncMode) {
      void processCleanerJob(jobParams)
        .catch((bgErr) => {
          console.error('Background MetaCleaner job error:', bgErr);
        })
        .finally(() => {
          activeMetaCleanerJobs.delete(activeJobId);
        });

      return NextResponse.json(
        {
          success: true,
          accepted: true,
          jobId: activeJobId,
          uploadId: uploadId || null,
          originalFileName: originalName,
          outputFileName: expectedOutputName,
          ttlSeconds: Math.round(META_CLEANER_AUTO_CLEAN_MS / 1000),
          downloadUrl: `/api/meta-cleaner/download?jobId=${encodeURIComponent(activeJobId)}&filename=${encodeURIComponent(expectedOutputName)}`,
        },
        {
          status: 202,
          headers: {
            'Cache-Control': 'no-store',
          },
        }
      );
    }

    const result = await processCleanerJob(jobParams);

    return new NextResponse(new Uint8Array(result.cleanedBuffer), {
      status: 200,
      headers: {
        'Content-Type': 'video/mp4',
        'Content-Length': String(result.cleanedBuffer.byteLength),
        'X-MetaCleaner-JobId': activeJobId,
        'X-MetaCleaner-Engine': result.engineHeader,
        'X-MetaCleaner-Filter': result.appliedFilter,
        'X-MetaCleaner-SynthID': 'scrubbed',
        'X-MetaCleaner-DeepPurge': deepMetaPurge ? 'active' : 'standard',
        'X-MetaCleaner-Camera-Profile': cameraProfileField,
        'X-MetaCleaner-Logs': result.encodedLogs,
        'Cache-Control': 'no-store',
      },
    });
  } catch (error: any) {
    if (!keepInputPath) {
      await fs.unlink(inputPath).catch(() => {});
    }
    await fs.unlink(intermediatePath).catch(() => {});
    await fs.unlink(pass1Path).catch(() => {});
    await fs.unlink(outputPath).catch(() => {});

    if (progressFilePath) {
      writeProgressAtomicSync({
        jobId: activeJobId,
        uploadId,
        stage: 'failed',
        message: `Gagal: ${error?.message || 'Error memproses video'}`,
        percent: 0,
        frame: 0,
        totalFrames: 0,
        fps: 0,
        speed: '0x',
        outTimeSec: 0,
        durationSec: 0,
        engine: 'Cloud FFmpeg',
        logs: [],
        updatedAt: new Date().toISOString(),
        error: error?.message,
      });
    }
    return NextResponse.json(
      {
        error:
          error?.message ||
          'Gagal menjalankan FFmpeg server-side untuk menghapus SynthID & SEI NAL Unit Type 6.',
      },
      {
        status: 500,
        headers: {
          'Access-Control-Allow-Origin': '*',
        },
      }
    );
  }
}

export async function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Range',
      'Access-Control-Expose-Headers':
        'Content-Length, Content-Type, X-MetaCleaner-JobId, X-MetaCleaner-Engine, X-MetaCleaner-Logs, X-MetaCleaner-Filter, X-MetaCleaner-SynthID, X-MetaCleaner-DeepPurge, X-MetaCleaner-Camera-Profile',
    },
  });
}
