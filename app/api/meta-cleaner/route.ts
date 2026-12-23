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
import { probeVideoFile, resolveMediaBinary, type ExternalProbeReport } from '@/lib/video-probe';
import {
  buildDecisionPlan,
  detInt,
  detRange,
  detSeed,
  getContainerSpec,
  resolveAudioAirFromPolicy,
  resolveDeterministicVideoSeed,
} from '@/lib/decision-engine';
import {
  scrambleWatermarkBitstreamsInPlace,
  type SynthIdScrambleMode,
} from '@/lib/bitstream-scrambler';
import {
  classifyProbeTriggers,
  getProfileTuningOverrides,
  recordProbeOutcomeAndAutoTune,
  type ProfileTuningDeltas,
} from '@/lib/metacleaner-learning';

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

function resolveVoiceHumanizerScriptPath(): string | null {
  const candidates = [
    path.join(process.cwd(), 'scripts', 'voice_humanizer.py'),
    path.join(process.cwd(), '.next', 'standalone', 'scripts', 'voice_humanizer.py'),
    path.resolve(process.cwd(), '..', '..', 'scripts', 'voice_humanizer.py'),
    '/workspace/scripts/voice_humanizer.py',
    '/app/applet/scripts/voice_humanizer.py',
  ];
  for (const candidate of candidates) {
    try {
      if (fsSync.existsSync(candidate) && fsSync.statSync(candidate).isFile()) {
        return candidate;
      }
    } catch {}
  }
  return null;
}

function resolveFrameHumanizerBinary(): string | null {
  const candidates = [
    path.join(process.cwd(), 'scripts', 'bin', 'frame_humanizer'),
    path.join(process.cwd(), '.next', 'standalone', 'scripts', 'bin', 'frame_humanizer'),
    path.resolve(process.cwd(), '..', '..', 'scripts', 'bin', 'frame_humanizer'),
    '/workspace/scripts/bin/frame_humanizer',
    '/app/applet/scripts/bin/frame_humanizer',
  ];
  for (const candidate of candidates) {
    try {
      if (!fsSync.existsSync(candidate) || !fsSync.statSync(candidate).isFile()) continue;
      try {
        fsSync.accessSync(candidate, fsSync.constants.X_OK);
        return candidate;
      } catch {
        try {
          fsSync.chmodSync(candidate, 0o755);
          fsSync.accessSync(candidate, fsSync.constants.X_OK);
          return candidate;
        } catch {
          const tmpBin = path.join(os.tmpdir(), 'mc_frame_humanizer_node_bin');
          const srcSize = fsSync.statSync(candidate).size;
          const dstSize = fsSync.existsSync(tmpBin) ? fsSync.statSync(tmpBin).size : -1;
          if (dstSize !== srcSize) {
            fsSync.copyFileSync(candidate, tmpBin);
          }
          fsSync.chmodSync(tmpBin, 0o755);
          fsSync.accessSync(tmpBin, fsSync.constants.X_OK);
          return tmpBin;
        }
      }
    } catch {}
  }
  return null;
}

function resolveVoiceHumanizerBinary(): string | null {
  const candidates = [
    path.join(process.cwd(), 'scripts', 'bin', 'voice_humanizer'),
    path.join(process.cwd(), '.next', 'standalone', 'scripts', 'bin', 'voice_humanizer'),
    path.resolve(process.cwd(), '..', '..', 'scripts', 'bin', 'voice_humanizer'),
    '/workspace/scripts/bin/voice_humanizer',
    '/app/applet/scripts/bin/voice_humanizer',
  ];
  for (const candidate of candidates) {
    try {
      if (!fsSync.existsSync(candidate) || !fsSync.statSync(candidate).isFile()) continue;
      try {
        fsSync.accessSync(candidate, fsSync.constants.X_OK);
        return candidate;
      } catch {
        try {
          fsSync.chmodSync(candidate, 0o755);
          fsSync.accessSync(candidate, fsSync.constants.X_OK);
          return candidate;
        } catch {
          const tmpBin = path.join(os.tmpdir(), 'mc_voice_humanizer_node_bin');
          const srcSize = fsSync.statSync(candidate).size;
          const dstSize = fsSync.existsSync(tmpBin) ? fsSync.statSync(tmpBin).size : -1;
          if (dstSize !== srcSize) {
            fsSync.copyFileSync(candidate, tmpBin);
          }
          fsSync.chmodSync(tmpBin, 0o755);
          fsSync.accessSync(tmpBin, fsSync.constants.X_OK);
          return tmpBin;
        }
      }
    } catch {}
  }
  return null;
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
  tuningOverrides?: ProfileTuningDeltas | null
): Promise<{
  success: boolean;
  timedOut?: boolean;
  output_path?: string;
  size_bytes?: number;
  scramble_stats?: CleanerProgressState['scrambleStats'];
  adaptive_meta?: Record<string, any>;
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
  if (tuningOverrides) {
    args.push(
      '--tuning-json',
      JSON.stringify({
        grainMultDelta: tuningOverrides.grainMultDelta,
        aqBiasDelta: tuningOverrides.aqBiasDelta,
        warpScaleDelta: tuningOverrides.warpScaleDelta,
        pinkScaleDelta: tuningOverrides.pinkScaleDelta,
        bframeMinFloor: tuningOverrides.bframeMinFloor,
        preferMcfiDedup: tuningOverrides.preferMcfiDedup,
      })
    );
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
        const trimmedOut = stdout.trim();
        let parsed: any = null;
        if (trimmedOut.startsWith('{') && trimmedOut.endsWith('}')) {
          parsed = JSON.parse(trimmedOut);
        } else {
          const jsonLine = trimmedOut
            .split(/\r?\n/)
            .map((l) => l.trim())
            .reverse()
            .find((l) => l.startsWith('{') && l.endsWith('}'));
          if (!jsonLine) throw new Error('No JSON payload in Python stdout');
          parsed = JSON.parse(jsonLine);
        }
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
  const mw = warpW <= warpH ? 144 : 256;
  const mh = warpW <= warpH ? 256 : 144;
  const warpDur = 12.0;
  const envExpr = `pow(max(0,sin(PI*X/${mw - 1})),0.42)*pow(max(0,sin(PI*Y/${mh - 1})),0.42)`;
  const xExpr =
    `clip(round((X/${mw - 1})*${warpW - 1}+${p.warpAx.toFixed(3)}*${envExpr}` +
    `*(0.65*sin(2.4*PI*X/${mw - 1}+0.92*sin(2*PI*T/${p.warpP1.toFixed(4)})+${p.warpPh1.toFixed(3)})+0.35*cos(3.3*PI*Y/${mh - 1}+1.7*PI*X/${mw - 1}+0.78*cos(2*PI*T/${p.warpP2.toFixed(4)})+${p.warpPh2.toFixed(3)}))),0,${warpW - 1})`;
  const yExpr =
    `clip(round((Y/${mh - 1})*${warpH - 1}+${p.warpAy.toFixed(3)}*${envExpr}` +
    `*(0.65*cos(2.2*PI*Y/${mh - 1}+0.88*cos(2*PI*T/${p.warpP1.toFixed(4)})+${p.warpPh3.toFixed(3)})+0.35*sin(3.1*PI*X/${mw - 1}-1.5*PI*Y/${mh - 1}+0.76*sin(2*PI*T/${p.warpP2.toFixed(4)})+${p.warpPh4.toFixed(3)}))),0,${warpH - 1})`;

  try {
    await runFfmpeg(
      [
        '-y',
        '-f',
        'lavfi',
        '-i',
        `nullsrc=s=${mw}x${mh}:d=${warpDur.toFixed(1)}:r=30,format=gray16le`,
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
      35000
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
  warpP1: number;
  warpP2: number;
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
  briF1: number;
  briF2: number;
  hueF1: number;
  hueF2: number;
  tremF: number;
  airTremF: number;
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
  cameraProfile: string;
  videoTimescale: number;
  aacBitrate: string;
  audioWarmthTiltDb: number;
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
  apSideR: number;
  echoDelays: string;
  stDelay: number;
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
  humanizationPreset = 'full_human',
  cameraProfile = 'apple'
): OrganicJobProfile {
  const camKey = String(cameraProfile || 'apple').toLowerCase();
  const camSpec = getContainerSpec(camKey);
  const dg = resolveDeterministicVideoSeed(synthidScrambleMode, humanizationPreset, {}, camKey);
  const rotSign = dg[0] & 1 ? -1 : 1;
  const warpSignX = rotSign;
  const warpSignY = dg[1] & 1 ? -1 : 1;
  const speedPts = detRange(dg, 1, 0.992, 1.008, 4);
  const pitchChoice = detRange(dg, 2, 0.988, 1.012, 4);
  const isAgg = synthidScrambleMode === 'aggressive';
  const hasGrain = humanizationPreset === 'grain' || humanizationPreset === 'full_human';
  const hasHandheld = humanizationPreset === 'handheld' || humanizationPreset === 'full_human';
  const hasWarmth = humanizationPreset === 'warmth' || humanizationPreset === 'full_human';

  const grainMult = Number(camSpec.grainMult ?? 1.0);
  const noiseY = Math.max(1, Math.min(3, Math.round((hasGrain ? 1.35 : 1.0) * grainMult)));
  const noiseC = 0;
  const postNoiseY = Math.max(2, Math.min(5, Math.round((hasGrain ? 1.35 : 1.0) * grainMult + 0.75)));
  const postNoiseC = 1;

  const warpLoopCycles: Array<[number, number]> = [
    [3, 7],
    [4, 9],
    [5, 8],
  ];
  const [warpK1, warpK2] = warpLoopCycles[dg[5] % warpLoopCycles.length];

  const keyint = Math.max(36, Math.min(90, Math.round(60 + Number(camSpec.keyintBias ?? 0))));
  const minKeyint = Math.max(12, Math.min(24, Math.round(keyint * 0.28)));
  const bframes = Number(camSpec.bframes ?? 3);
  const refs = Number(camSpec.refs ?? 3);
  const aqBase = Math.min(1.28, Math.max(1.06, 1.12 + Number(camSpec.aqBias ?? 0)));
  const casStrength = Number(Math.max(0.075, Math.min(0.12, 0.095 * Number(camSpec.casScale ?? 1.0))).toFixed(3));
  const unsharpLuma = Number(
    Math.max(0.07, Math.min(0.09, (0.065 + (casStrength - 0.075) * 0.55) * Number(camSpec.unsharpScale ?? 1.0))).toFixed(2)
  );
  const camContrast = Number(Math.max(0.99, Math.min(1.03, 1.01 + Number(camSpec.contrastOffset ?? 0))).toFixed(3));
  const camSat = Number(Math.max(0.94, Math.min(1.03, (hasWarmth ? 0.978 : 0.97) * Number(camSpec.saturationMult ?? 1.0))).toFixed(3));
  const camGamma = Number(Math.max(0.985, Math.min(1.02, 1.003 + Number(camSpec.gammaOffset ?? 0))).toFixed(3));
  const wbR = Number(((hasWarmth ? 1.004 : 1.001) * Number(camSpec.wbRMult ?? 1.0)).toFixed(4));
  const wbG = Number((1.001 * Number(camSpec.wbGMult ?? 1.0)).toFixed(4));
  const wbB = Number(((hasWarmth ? 0.998 : 1.001) * Number(camSpec.wbBMult ?? 1.0)).toFixed(4));

  return {
    trimStart: 0.008,
    speedPts: Math.abs(speedPts - 1.0) < 0.002 ? (rotSign < 0 ? 0.996 : 1.004) : speedPts,
    preResampleX: detRange(dg, 6, 1.034, 1.044, 3),
    preResampleY: detRange(dg, 7, 1.014, 1.022, 3),
    warpAx: Number((warpSignX * detRange(dg, 3, 2.2, isAgg ? 2.8 : 2.4, 2)).toFixed(2)),
    warpAy: Number((warpSignY * detRange(dg, 4, 1.9, isAgg ? 2.5 : 2.1, 2)).toFixed(2)),
    warpPh1: detRange(dg, 8, 0.25, 2.85, 3),
    warpPh2: detRange(dg, 9, 0.25, 2.85, 3),
    warpPh3: detRange(dg, 10, 0.25, 2.85, 3),
    warpPh4: detRange(dg, 11, 0.25, 2.85, 3),
    warpP1: Number((12.0 / warpK1).toFixed(4)),
    warpP2: Number((12.0 / warpK2).toFixed(4)),
    lensCx: detRange(dg, 12, 0.486, 0.514, 3),
    lensCy: detRange(dg, 13, 0.486, 0.514, 3),
    lensK1: -0.058,
    lensK2: 0.019,
    rotBias: Number((rotSign * 0.036).toFixed(4)),
    rotA1: hasHandheld ? 0.0084 : 0.006,
    rotA2: 0.0038,
    rotA3: 0.002,
    freq1: 1.19,
    freq2: 2.69,
    freq3: 4.47,
    briF1: 0.87,
    briF2: 1.97,
    hueF1: 1.17,
    hueF2: 2.61,
    tremF: 0.29,
    airTremF: 0.37,
    cropRatio: isAgg ? 0.872 : 0.886,
    vignetteAngle: Number((camSpec.vignetteAngle ?? 0.088).toFixed(3)),
    chromaDx: dg[1] & 1 ? -1 : 1,
    chromaDy: dg[2] & 1 ? -1 : 1,
    casStrength,
    unsharpLuma,
    unsharpChroma: 0.03,
    noiseY,
    noiseC,
    postNoiseY,
    postNoiseC,
    hueAmp1: Number((rotSign * 0.68).toFixed(3)),
    hueAmp2: Number((-rotSign * 0.52).toFixed(3)),
    contrast: camContrast,
    saturation: camSat,
    gamma: camGamma,
    wbR,
    wbG,
    wbB,
    psyRd: camKey === 'samsung' ? '1.20,0.20' : '1.18,0.18',
    aqMode: 3,
    aqStrength: aqBase.toFixed(2),
    deblock: '-1,-1',
    keyint,
    minKeyint,
    bframes,
    refs,
    crf: '20',
    cameraProfile: camKey,
    videoTimescale: Number(camSpec.videoTimescale ?? 90000),
    aacBitrate: String(camSpec.aacBitrate || '192k'),
    audioWarmthTiltDb: Number(camSpec.audioWarmthTiltDb ?? 0),
    pitchRatio: Math.abs(pitchChoice - 1.0) < 0.002 ? (rotSign < 0 ? 0.996 : 1.004) : pitchChoice,
    eqG1: 0.95,
    eqG2: -0.75,
    eqG3: 0.65,
    eqG4: 0.85,
    eqG5: -0.6,
    apF1: detInt(dg, 14, 290, 390),
    apF2: detInt(dg, 15, 700, 920),
    apF3: detInt(dg, 0, 1580, 2100),
    apF4: detInt(dg, 1, 3300, 4100),
    apF5: detInt(dg, 2, 6100, 7500),
    apSide: 2120,
    apSideR: 2420,
    echoDelays: '8|17|29',
    stDelay: 0.13,
    vibF: 2.75,
    vibD: 0.0026,
    seedVPre: detSeed(dg, 0),
    seedVPost: detSeed(dg, 1),
    seedL: detSeed(dg, 2),
    seedR: detSeed(dg, 3),
    seedB: detSeed(dg, 4),
    seedAir: detSeed(dg, 5),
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

function buildCadencePrep(
  pulldownDetected = false,
  effectiveFps = 0,
  pulldownMode = '',
  inLabel = '[0:v]'
): string {
  if (pulldownDetected && pulldownMode === 'cycle5') {
    return `${inLabel}split=2[v_full][v_roi];[v_roi]crop=iw*0.70:ih*0.56:iw*0.15:ih*0.22[v_dec];[v_dec][v_full]decimate=cycle=5:dupthresh=100:scthresh=100:ppsrc=1,setpts=N/(24.0000*TB)`;
  }
  if (pulldownDetected && effectiveFps >= 12.0) {
    return `mpdecimate=hi=64*6:lo=64*3:frac=0.33,setpts=N/(${effectiveFps.toFixed(4)}*TB)`;
  }
  return '';
}

function buildCadenceFinish(
  outFps = 30,
  _srcFps = 0,
  _pulldownDetected = false,
  _effectiveFps = 0
): string {
  // Never emit framerate=interp_start/end linear alpha-blending (creates double-exposure AI ghosts)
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
  outLabel = '',
  pulldownMode = ''
): string {
  const p = jobProfile || generateOrganicJobProfile();
  const [targetW, targetH] = computeTargetDimensions(width, height, upscale1080p);
  const [warpW, warpH] = computeWarpDimensions(width, height, upscale1080p);
  const downFlags = useRemap ? 'lanczos+accurate_rnd' : 'spline+accurate_rnd';
  const scaleStep =
    targetW >= 64 && targetH >= 64
      ? `scale=${targetW}:${targetH}:flags=${downFlags}:in_color_matrix=auto:out_color_matrix=bt709:out_range=tv`
      : `scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=${downFlags}:in_color_matrix=auto:out_color_matrix=bt709:out_range=tv`;

  const prep = buildCadencePrep(pulldownDetected, effectiveFps, pulldownMode, inLabel);
  const prepHasLabel = Boolean(pulldownDetected && pulldownMode === 'cycle5');
  const { outFps, effSpeedPts } = resolveCadencePlan(srcFps, pulldownDetected, effectiveFps, p.speedPts, true);
  const finish = buildCadenceFinish(outFps, srcFps, pulldownDetected, effectiveFps);

  const preParts = [
    ...(prep ? [prep] : []),
    `setpts=${effSpeedPts}*(PTS-STARTPTS)`,
    finish,
    'format=yuv420p',
    `colorchannelmixer=rr=${p.wbR}:rg=-0.005:rb=-0.002:gr=-0.003:gg=${p.wbG}:gb=-0.002:br=-0.002:bg=-0.003:bb=${p.wbB}`,
    "curves=all='0/0 0.24/0.232 0.52/0.528 0.78/0.790 1/1'",
    `eq=contrast=${p.contrast}:brightness='0.0016*sin(t*${p.briF1.toFixed(2)})+0.0010*cos(t*${p.briF2.toFixed(2)})':saturation=${p.saturation}:gamma=${p.gamma}:eval=frame`,
    ...(extraColorTail ? [extraColorTail] : []),
  ];
  let preStr = preParts.join(',');
  if (useRemap) {
    preStr += `,scale=${warpW}:${warpH}:flags=spline+accurate_rnd[vpre_s];[${xmapIdx}:v]scale=${warpW}:${warpH}:flags=bicubic,format=gray16le[xm_s];[${ymapIdx}:v]scale=${warpW}:${warpH}:flags=bicubic,format=gray16le[ym_s];[vpre_s][xm_s][ym_s]remap,format=yuv420p,noise=c0s=${Math.max(1, Math.min(2, p.noiseY))}:c1s=${Math.max(0, Math.min(1, p.noiseC))}:c2s=${Math.max(0, Math.min(1, p.noiseC))}:allf=t:all_seed=${p.seedVPre}`;
  }

  const postParts = [
    scaleStep,
    'setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
    `unsharp=luma_msize_x=3:luma_msize_y=3:luma_amount=${Math.min(0.09, Math.max(0.07, p.unsharpLuma || 0.08)).toFixed(2)}:chroma_msize_x=3:chroma_msize_y=3:chroma_amount=${Math.min(0.04, Math.max(0.03, p.unsharpChroma || 0.03)).toFixed(2)}`,
    `cas=strength=${Math.min(0.12, Math.max(0.08, p.casStrength)).toFixed(2)}`,
    ...(useRemap ? [] : [`noise=c0s=1:c1s=0:c2s=0:allf=t:all_seed=${p.seedVPre}`]),
    `noise=c0s=${Math.max(2, Math.min(5, p.postNoiseY))}:c1s=${Math.max(1, Math.min(2, p.postNoiseC))}:c2s=${Math.max(1, Math.min(2, p.postNoiseC))}:allf=t:all_seed=${p.seedVPost}`,
    'setsar=1',
  ];
  const fullBody = `${preStr},${postParts.join(',')}`;
  if (prepHasLabel) return `${fullBody}${outLabel}`;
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
  outLabel = '',
  pulldownMode = ''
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

  const prep = buildCadencePrep(pulldownDetected, effectiveFps, pulldownMode, inLabel);
  const prepHasLabel = Boolean(pulldownDetected && pulldownMode === 'cycle5');
  const finish = buildCadenceFinish(outFps, srcFps, pulldownDetected, effectiveFps);

  const preParts = [
    ...(prep ? [prep] : []),
    trimPrefix,
    finish,
    'format=yuv420p',
    `colorchannelmixer=rr=${p.wbR}:rg=-0.005:rb=-0.002:gr=-0.003:gg=${p.wbG}:gb=-0.002:br=-0.002:bg=-0.003:bb=${p.wbB}`,
    "curves=r='0/0 0.25/0.24 0.5/0.51 0.75/0.76 1/1':b='0/0 0.25/0.26 0.5/0.49 0.75/0.74 1/1'",
    `eq=contrast=${p.contrast}:brightness='0.0017*sin(t*${p.briF1.toFixed(2)})+0.0011*cos(t*${p.briF2.toFixed(2)})':saturation=${p.saturation}:gamma=${p.gamma}:eval=frame`,
    ...(extraColorTail ? [extraColorTail] : []),
  ];
  let preStr = preParts.join(',');
  if (useRemap) {
    preStr += `,scale=${warpW}:${warpH}:flags=spline+accurate_rnd[vpre_u];[${xmapIdx}:v]scale=${warpW}:${warpH}:flags=bicubic,format=gray16le[xm_u];[${ymapIdx}:v]scale=${warpW}:${warpH}:flags=bicubic,format=gray16le[ym_u];[vpre_u][xm_u][ym_u]remap,format=yuv420p,noise=c0s=${Math.max(1, Math.min(2, p.noiseY))}:c1s=${Math.max(0, Math.min(1, p.noiseC))}:c2s=${Math.max(0, Math.min(1, p.noiseC))}:allf=t:all_seed=${p.seedVPre}`;
  }

  const postParts = [
    scaleStep,
    'setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv',
    `unsharp=luma_msize_x=3:luma_msize_y=3:luma_amount=${Math.min(0.09, Math.max(0.07, p.unsharpLuma || 0.08)).toFixed(2)}:chroma_msize_x=3:chroma_msize_y=3:chroma_amount=${Math.min(0.04, Math.max(0.03, p.unsharpChroma || 0.03)).toFixed(2)}`,
    `cas=strength=${Math.min(0.12, Math.max(0.08, p.casStrength)).toFixed(2)}`,
    ...(useRemap ? [] : [`noise=c0s=1:c1s=0:c2s=0:allf=t:all_seed=${p.seedVPre}`]),
    `noise=c0s=${Math.max(2, Math.min(5, p.postNoiseY))}:c1s=${Math.max(1, Math.min(2, p.postNoiseC))}:c2s=${Math.max(1, Math.min(2, p.postNoiseC))}:allf=t:all_seed=${p.seedVPost}`,
    'setsar=1',
  ];
  const fullBody = `${preStr},${postParts.join(',')}`;
  if (prepHasLabel) return `${fullBody}${outLabel}`;
  return useRemap || outLabel ? `${inLabel}${fullBody}${outLabel}` : fullBody;
}

/**
 * Zero-Hiss Warm Indoor Room Tone & Speech-Coupled Air Profile (V12.4):
 * - Quiet warm indoor room bed <1.8kHz only (target NF ~-48..-53dB; zero continuous audible white hiss)
 * - High-frequency voice air (>6kHz) comes from speech-coupled harmonic energy (quiet during pauses)
 * - Coherent positive L/R acoustic cross-feed (zero Haas lag comb notch)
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
  const audioRoute = suppressHfHiss
    ? 'muted_hf_hiss'
    : airScale <= 0.05 && pinkScale <= 0.05
    ? 'preserve_music_ambient'
    : inputHi17Db <= -72.0 && inputHi14Db <= -64.0
    ? 'vocoder_cliff_repair'
    : 'quiet_dry_vocal_room';
  return resolveAudioAirFromPolicy(audioRoute, expectedVoiceDb, inputHi14Db, inputHi17Db, pinkScale);
}

function buildOrganicRoomAndVoiceChain(
  voicePrefix: string,
  outLabel: string,
  p: OrganicJobProfile,
  atempoVal: string,
  apadFilter: string,
  _extrastereoM = 1.18,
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
  const denoiseStep = useAdaptiveDenoise && !suppressHfHiss ? 'afftdn=nr=14.0:nf=-34:tn=1,' : '';
  const recenterStep = recenterStereo
    ? 'pan=stereo|c0=0.58*c0+0.42*c1|c1=0.42*c0+0.58*c1,'
    : 'pan=stereo|c0=0.56*c0+0.44*c1|c1=0.44*c0+0.56*c1,';
  const { pinkAmp, brownAmp, exAmount, exDrive, exBlend, exFreq } = resolveAdaptiveAudioAirProfile(
    expectedVoiceDb,
    inputHi14Db,
    inputHi17Db,
    pinkScale,
    airScale,
    suppressHfHiss
  );
  const tremF = (p.tremF || 0.29).toFixed(2);
  const tremF2 = ((p.tremF || 0.29) * 1.73).toFixed(2);
  const apSideL = p.apSide || 2120;
  const apSideR = p.apSideR || 2420;
  const echoDelays = p.echoDelays || '8|17|29';
  const hasPreHfShelf = !suppressHfHiss && inputHi17Db > -55.5 && inputHi14Db - inputHi17Db < 3.5;
  let hi14Tame = '';
  if (suppressHfHiss) {
    hi14Tame = 'lowpass=f=4500:poles=2,';
  } else if (useAdaptiveDenoise) {
    hi14Tame = 'treble=g=-5.0:f=11000:t=q:w=0.60,agate=threshold=0.012:ratio=2.4:attack=8:release=140:range=0.22:knee=2.5,';
  } else if (hasPreHfShelf) {
    hi14Tame = 'treble=g=-5.5:f=15000:t=q:w=0.65,highshelf=f=17200:g=-4.0:t=q:w=0.70,';
  } else if (expectedVoiceDb < -26.5 && (inputHi14Db > expectedVoiceDb - 13.0 || inputHi17Db > expectedVoiceDb - 16.0)) {
    hi14Tame = 'treble=g=-4.5:f=14500:t=q:w=0.65,';
  } else if (inputHi14Db > -44.0 || (expectedVoiceDb < -26.5 && inputHi14Db > -51.0)) {
    hi14Tame = 'treble=g=-4.0:f=14800:t=q:w=0.65,';
  }
  const exciterStep =
    suppressHfHiss || useAdaptiveDenoise || exAmount <= 0.01 || exBlend <= 0.01
      ? ''
      : `aexciter=level_in=1:level_out=1:amount=${exAmount.toFixed(2)}:drive=${exDrive.toFixed(2)}:blend=${exBlend.toFixed(2)}:freq=${exFreq}:ceil=17200,`;
  const echoDecays = pinkScale <= 0.15 ? '0.011|0.006|0.003' : '0.016|0.010|0.005';
  const hasRoomBed = pinkAmp > 0.00001 || brownAmp > 0.00001;
  const roomParts = hasRoomBed
    ? [
        `anoisesrc=color=pink:amplitude=${pinkAmp.toFixed(6)}:sample_rate=48000:seed=${p.seedL}[pL]`,
        `anoisesrc=color=pink:amplitude=${pinkAmp.toFixed(6)}:sample_rate=48000:seed=${p.seedR}[pR]`,
        `anoisesrc=color=brown:amplitude=${brownAmp.toFixed(6)}:sample_rate=48000:seed=${p.seedB}[bRoom]`,
        '[bRoom]highpass=f=45:poles=1,lowpass=f=420:poles=2,pan=stereo|c0=c0|c1=c0[bSt]',
        '[pL][pR]amerge=inputs=2,pan=stereo|c0=0.88*c0+0.42*c1|c1=0.88*c1+0.42*c0,highpass=f=65:poles=1,lowpass=f=620:poles=2,lowpass=f=620:poles=2[ambPink]',
        `[ambPink][bSt]amix=inputs=2:normalize=0,atrim=start=0.10,asetpts=PTS-STARTPTS,tremolo=f=${tremF}:d=0.12,tremolo=f=${tremF2}:d=0.08[room]`,
      ]
    : [];
  const mixPrefix = hasRoomBed
    ? '[voice][room]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,'
    : '[voice]';

  const echoGain = 0.98;
  const compMakeup = !suppressHfHiss && expectedVoiceDb < -15.5 ? 1.4 : 0.0;
  const warmthTilt = Number(p.audioWarmthTiltDb ?? 0);
  const tiltStep =
    Math.abs(warmthTilt) >= 0.05
      ? `equalizer=f=320:t=q:w=0.9:g=${warmthTilt.toFixed(2)},equalizer=f=6800:t=q:w=1.0:g=${(-warmthTilt * 0.75).toFixed(2)},`
      : '';

  return [
    ...roomParts,
    `${voicePrefix}aresample=48000:async=1:first_pts=0,aformat=channel_layouts=stereo,${recenterStep}${denoiseStep}${gainStep}asetrate=48000*${p.pitchRatio},aresample=48000:resampler=soxr,atempo=${atempoVal},highpass=f=72:poles=2,${tiltStep}${hi14Tame}equalizer=f=500:t=q:w=1.2:g=${p.eqG1.toFixed(2)},equalizer=f=1500:t=q:w=1.3:g=${p.eqG2.toFixed(2)},equalizer=f=2500:t=q:w=1.4:g=${p.eqG3.toFixed(2)},equalizer=f=3500:t=q:w=1.5:g=${p.eqG4.toFixed(2)},equalizer=f=5400:t=q:w=1.1:g=${p.eqG5.toFixed(2)},allpass=f=${p.apF1}:width_type=q:width=0.70,allpass=f=${p.apF2}:width_type=q:width=0.80,allpass=f=${p.apF3}:width_type=q:width=0.85,allpass=f=${p.apF4}:width_type=q:width=0.80,allpass=f=${p.apF5}:width_type=q:width=0.90,${exciterStep}aecho=${echoGain.toFixed(2)}:0.96:${echoDelays}:${echoDecays},channelsplit=channel_layout=stereo[vL0][vR0];[vL0]allpass=f=${apSideL}:width_type=q:width=0.42,equalizer=f=2850:t=q:w=0.9:g=0.60,equalizer=f=5200:t=q:w=1.0:g=-0.60,aecho=${echoGain.toFixed(2)}:0.96:11|23:0.048|0.024[vL1];[vR0]allpass=f=${apSideR}:width_type=q:width=0.42,equalizer=f=2850:t=q:w=0.9:g=-0.60,equalizer=f=5200:t=q:w=1.0:g=0.60,aecho=${echoGain.toFixed(2)}:0.96:12|25:0.044|0.021[vR1];[vL1][vR1]amerge=inputs=2,acompressor=threshold=-16dB:ratio=1.24:attack=10:release=130:makeup=${compMakeup.toFixed(1)}dB,${apadFilter}[voice]`,
    `${mixPrefix}highpass=f=30:poles=2,alimiter=limit=0.93:level=0,afade=t=in:st=0:d=0.003,asetpts=PTS-STARTPTS${outLabel}`,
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
  hasBFrames: number;
  bFrameCount: number;
  sampledFrames: number;
}

async function auditWavForensicsNode(wavPath: string, maxDur = 18.0): Promise<WavForensicAudit | null> {
  try {
    const tLim = Math.max(0.5, Math.min(18.0, maxDur)).toFixed(2);
    const res = await runFfmpeg(
      [
        '-hide_banner',
        '-threads',
        '1',
        '-filter_threads',
        '1',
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
        '1',
        '-filter_threads',
        '1',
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
        '1',
        '-filter_threads',
        '1',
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
    let hasBFrames = 0;
    let bFrameCount = 0;
    let sampledFrames = 0;
    try {
      const bfRes = await runFfprobe([
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'stream=has_b_frames:frame=pict_type',
        '-show_streams',
        '-show_frames',
        '-read_intervals',
        '%+#36',
        '-of',
        'json',
        videoPath,
      ]);
      const bfJson = JSON.parse(String(bfRes.stdout || '{}'));
      const streamsBf = Array.isArray(bfJson.streams) ? bfJson.streams : [];
      if (streamsBf.length > 0) {
        hasBFrames = Number(streamsBf[0].has_b_frames || 0);
      }
      const framesBf = Array.isArray(bfJson.frames) ? bfJson.frames : [];
      sampledFrames = framesBf.length;
      bFrameCount = framesBf.filter((fr: any) => String(fr?.pict_type || '').toUpperCase() === 'B').length;
    } catch {}
    return { staticDelta, lumaEntropy, nearDupRatio, hasBFrames, bFrameCount, sampledFrames };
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
      ? Math.max(-53.8, aud.low - 30.8)
      : Math.max(-53.2, aud.low - 31.0);
  const max17 = isMuted ? aud.low - 3.5 : isQ ? aud.low - 3.0 : -38.5;
  const reqHi14Slope = aud.rms - aud.nf < 5.5 ? 8.0 : 18.0;
  const cont =
    aud.silenceCnt === 0 &&
    aud.nf >= -38.5 &&
    aud.nf < -31.0 &&
    aud.low - aud.hi14 >= reqHi14Slope &&
    aud.hi14 < -40.5 &&
    aud.hi14 - aud.hi17 >= 2.2 &&
    aud.hi17 > (isMuted ? Math.max(-72.0, aud.low - 26.0) : -55.0) &&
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
  let pinkScale = Math.max(0.01, params.initPinkScale ?? 1.0);
  let airScale = Math.max(0.01, params.initAirScale ?? 1.0);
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

  let sourceAudioPath = params.effectiveInputPath;
  const humRawWav = `${params.wavPath}.hum_raw.wav`;
  const humProcWav = `${params.wavPath}.hum_proc.wav`;
  const vhBin = resolveVoiceHumanizerBinary();
  const humScript = vhBin ? null : resolveVoiceHumanizerScriptPath();
  if ((vhBin || humScript) && !suppressHfHiss && params.audioMeanDb > -65.0) {
    try {
      await runFfmpeg(
        [
          '-y',
          '-i',
          params.effectiveInputPath,
          '-map',
          '0:a:0',
          '-vn',
          '-c:a',
          'pcm_s16le',
          '-ar',
          '48000',
          '-ac',
          '2',
          '-map_metadata',
          '-1',
          '-fflags',
          '+bitexact',
          humRawWav,
        ],
        45000
      );
      const rawSt = await fs.stat(humRawWav).catch(() => null);
      if (rawSt && rawSt.size > 4096) {
        if (vhBin) {
          await execFileAsync(
            vhBin,
            [humRawWav, humProcWav, String(params.jobProfile.seedAir || 123456), '0'],
            { env: getExecEnv(), timeout: 35000, maxBuffer: 4 * 1024 * 1024 }
          );
        } else if (humScript) {
          await execFileAsync(
            'python3',
            [humScript, humRawWav, humProcWav, String(params.jobProfile.seedAir || 123456)],
            { env: getExecEnv(), timeout: 35000, maxBuffer: 4 * 1024 * 1024 }
          );
        }
        const procSt = await fs.stat(humProcWav).catch(() => null);
        if (procSt && procSt.size > 4096) {
          sourceAudioPath = humProcWav;
        }
      }
    } catch {
      sourceAudioPath = params.effectiveInputPath;
    } finally {
      await fs.unlink(humRawWav).catch(() => {});
    }
  }

  try {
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
            sourceAudioPath,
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
      reqHi17 = isQuietClip ? Math.max(-53.8, audit.low - 30.8) : Math.max(-53.2, audit.low - 31.0);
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
    const reqHi14SlopeBed = audit.rms - audit.nf < 5.5 ? 8.0 : 18.0;
    const isContBed =
      audit.silenceCnt === 0 &&
      audit.nf >= -38.5 &&
      audit.nf < -31.0 &&
      audit.low - audit.hi14 >= reqHi14SlopeBed &&
      audit.hi14 < -40.5 &&
      audit.hi14 - audit.hi17 >= 2.2 &&
      audit.hi17 > (isMutedClip ? Math.max(-72.0, audit.low - 26.0) : -55.0) &&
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
      pinkScale = Math.max(0.01, Math.min(0.85, pinkScale * dropRatio));
      if (audit.hi17 > maxHi17) {
        const trimDb = Math.max(-10.0, maxHi17 - 1.5 - audit.hi17);
        airScale = Math.max(0.01, Math.min(8.0, airScale * Math.pow(10, trimDb / 20.0)));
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
        0.01,
        airScale * Math.pow(10, Math.max(-12.0, Math.min(-1.5, targetAir - audit.hi17)) / 20.0)
      );
    } else if (audit.hi17 < reqHi17 || audit.hi14 < hi14Floor) {
      const deficitAir = Math.max(reqHi17 + 1.2 - audit.hi17, hi14Floor + 1.0 - audit.hi14) + 2.5;
      airScale = Math.max(
        0.01,
        Math.min(32.0, airScale * Math.pow(10, Math.max(1.5, Math.min(16.0, deficitAir)) / 20.0))
      );
    }
    }

    await fs.rename(bestWavPath, params.wavPath).catch(() => {});
    return { ok: true, pinkScale: bestPink, airScale: bestAir, voiceGainAdj: bestGain, recenterStereo: bestRecenter, audit: bestAudit };
  } finally {
    await fs.unlink(humProcWav).catch(() => {});
  }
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

function shiftChunkOffsetsInPlace(buf: Buffer, delta: number): void {
  if (delta === 0) return;
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const decoder = new TextDecoder('ascii', { fatal: false });
  const containerTypes = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf']);

  const walk = (start: number, end: number, depth: number) => {
    if (depth > 7) return;
    let pos = start;
    while (pos + 8 <= end) {
      let sz = view.getUint32(pos, false);
      const tp = decoder.decode(buf.subarray(pos + 4, pos + 8));
      let hdr = 8;
      if (sz === 1) {
        if (pos + 16 > end) break;
        const hi = view.getUint32(pos + 8, false);
        const lo = view.getUint32(pos + 12, false);
        sz = hi * 4294967296 + lo;
        hdr = 16;
      } else if (sz === 0) {
        sz = end - pos;
      }
      if (sz < hdr || pos + sz > end) break;
      if (tp === 'stco' && pos + hdr + 8 <= pos + sz) {
        const cnt = view.getUint32(pos + hdr + 4, false);
        for (let i = 0; i < cnt; i++) {
          const offPos = pos + hdr + 8 + i * 4;
          if (offPos + 4 > pos + sz) break;
          const val = view.getUint32(offPos, false);
          view.setUint32(offPos, Math.max(0, val - delta), false);
        }
      } else if (tp === 'co64' && pos + hdr + 8 <= pos + sz) {
        const cnt = view.getUint32(pos + hdr + 4, false);
        for (let i = 0; i < cnt; i++) {
          const offPos = pos + hdr + 8 + i * 8;
          if (offPos + 8 > pos + sz) break;
          const hi = view.getUint32(offPos, false);
          const lo = view.getUint32(offPos + 4, false);
          const next = Math.max(0, hi * 4294967296 + lo - delta);
          view.setUint32(offPos, Math.floor(next / 4294967296), false);
          view.setUint32(offPos + 4, next >>> 0, false);
        }
      } else if (containerTypes.has(tp)) {
        walk(pos + hdr, pos + sz, depth + 1);
      }
      pos += sz;
    }
  };
  walk(0, buf.length, 0);
}

function neutralizeContainerMetadataInPlace(buf: Buffer, cameraProfile = 'apple'): Buffer {
  const decoder = new TextDecoder('ascii', { fatal: false });
  const camSpec = getContainerSpec(cameraProfile);
  const majorFourCC = `${camSpec.majorBrand || 'mp42'}    `.slice(0, 4);
  const minorNum = Number.parseInt(String(camSpec.minorVersion || '0'), 10) || 0;
  const compatRaw = String(camSpec.compatibleBrands || 'mp42isom');
  const compatTokens: string[] = [];
  for (let i = 0; i + 4 <= compatRaw.length; i += 4) {
    compatTokens.push(compatRaw.slice(i, i + 4));
  }
  if (compatTokens.length === 0) compatTokens.push(majorFourCC, 'isom');
  const targetFtyp = Buffer.alloc(16 + compatTokens.length * 4);
  targetFtyp.writeUInt32BE(targetFtyp.length, 0);
  targetFtyp.write('ftyp', 4, 4, 'ascii');
  targetFtyp.write(majorFourCC, 8, 4, 'ascii');
  targetFtyp.writeUInt32BE(minorNum >>> 0, 12);
  compatTokens.forEach((tok, idx) => targetFtyp.write(tok, 16 + idx * 4, 4, 'ascii'));

  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const macEpochCtime = Math.floor(Date.now() / 1000) + 2082844800 - crypto.randomInt(900, 86401);
  const macEpochMtime = macEpochCtime + 1;

  // 1. Recursive box neutralization + timestamp authenticity normalization + stsd compressorname wipe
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

      if ((type === 'mvhd' || type === 'tkhd' || type === 'mdhd') && offset + hdr + 12 <= offset + size) {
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
  let workingBuf = buf;
  if (workingBuf.length >= 16 && decoder.decode(workingBuf.subarray(4, 8)) === 'ftyp') {
    const origFtypSz = workingBuf.readUInt32BE(0);
    if (origFtypSz >= 16 && origFtypSz <= workingBuf.length && !workingBuf.subarray(0, origFtypSz).equals(targetFtyp)) {
      const delta = origFtypSz - targetFtyp.length;
      workingBuf = Buffer.concat([targetFtyp, workingBuf.subarray(origFtypSz)]);
      if (delta !== 0) shiftChunkOffsetsInPlace(workingBuf, delta);
    }
  }
  // Cryptographically scramble any remaining watermark/C2PA/UUID payloads prior to free-box excision
  scrambleWatermarkBitstreamsInPlace(workingBuf, { scrambleSeiPayloads: false });
  return compactMp4RemoveFreeBoxes(workingBuf);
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
        'Auto-Clean 30 Menit: File video input & output telah dihapus otomatis dari server.',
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
    const activeTuning = await getProfileTuningOverrides(cameraProfileField).catch(() => null);
    const shouldRunClosedLoopProbe = cleanerMode === 'all_in_one' || cleanerMode === 'safe_mode';

    const neutralizeFileInPlace = async (filePath: string): Promise<boolean> => {
      const st = await fs.stat(filePath).catch(() => null);
      if (!st || st.size <= 16384 || st.size > 250 * 1024 * 1024) return false;
      const rawBuf = await fs.readFile(filePath);
      const cleanBuf = neutralizeContainerMetadataInPlace(rawBuf, cameraProfileField);
      const tmpPath = `${filePath}.neut.${process.pid}.${Date.now()}.mp4`;
      try {
        await fs.writeFile(tmpPath, cleanBuf);
        await fs.rename(tmpPath, filePath);
        return true;
      } catch (err) {
        await fs.unlink(tmpPath).catch(() => {});
        throw err;
      }
    };

    const runClosedLoopProbeAutoHeal = async (
      targetPath: string,
      engineLabel: string,
      existingLogs: string[],
      fallbackReason?: string
    ): Promise<{
      selfHeal: CleanerProgressState['selfHeal'];
      logs: string[];
    }> => {
      const extraLogs: string[] = [];
      let initialProbe: ExternalProbeReport | null = null;
      const emitCycleStatus = async (
        percentFloor: number,
        message: string,
        cycleStatus: NonNullable<CleanerProgressState['cycleStatus']>
      ) => {
        const snap = await readProgressSafe(activeJobId);
        await writeProgressAtomic({
          ...(snap || nodeProgressState),
          stage: 'binary_sanitize',
          percent: Math.max(snap?.percent || 0, percentFloor),
          message,
          cycleStatus,
        });
      };

      await emitCycleStatus(94, 'Probe akhir menyeluruh: memeriksa sisa metadata, visual & audio...', {
        phase: 'probing_final',
        healPass: 0,
        maxHealPasses: 2,
      });

      try {
        initialProbe = await probeVideoFile(targetPath);
      } catch (probeErr: any) {
        extraLogs.push(
          `[AUTO-HEAL PROBE] Probe akhir dilewati (${probeErr?.message || 'probe unavailable'}).`
        );
        return { selfHeal: undefined, logs: [...existingLogs, ...extraLogs] };
      }

      let currentProbe = initialProbe;
      const appliedActions: string[] = [];
      let healPasses = 0;
      const spec = getContainerSpec(cameraProfileField);
      const brand = spec.majorBrand || 'mp42';
      const vHandler =
        spec.videoHandler && !spec.videoHandler.toLowerCase().includes('core media')
          ? spec.videoHandler
          : 'VideoHandler';
      const aHandler =
        spec.audioHandler && !spec.audioHandler.toLowerCase().includes('core media')
          ? spec.audioHandler
          : 'SoundHandler';
      const langTag = spec.language || (cameraProfileField === 'neutral' ? 'und' : 'eng');
      const vTimescale = String(spec.videoTimescale || 90000);
      const aacBitrate = String(spec.aacBitrate || '192k');
      const hasAudStream = Boolean(currentProbe.audioStream);
      const maxHealPasses = 2;

      const isBetterProbe = (cand: ExternalProbeReport, prev: ExternalProbeReport): boolean => {
        if (cand.cleanliness.overallClean && !prev.cleanliness.overallClean) return true;
        const cRisk = Number(cand.audioVisualForensics?.aiRiskScore ?? 100);
        const pRisk = Number(prev.audioVisualForensics?.aiRiskScore ?? 100);
        if (cRisk < pRisk) return true;
        const cTrig = cand.ffprobeDiagnostic?.aiTriggerChecklist?.length ?? 0;
        const pTrig = prev.ffprobeDiagnostic?.aiTriggerChecklist?.length ?? 0;
        return cRisk === pRisk && cTrig < pTrig;
      };

      const neutralRemuxInPlace = async (srcFile: string, dstFile: string): Promise<void> => {
        const remuxArgs = [
          '-y',
          '-i',
          srcFile,
          '-map',
          '0:V:0',
          ...(hasAudStream ? ['-map', '0:a:0'] : []),
          '-c:v',
          'copy',
          '-bsf:v',
          'filter_units=remove_types=6',
          ...(hasAudStream ? ['-c:a', 'copy'] : ['-an']),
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
          `handler_name=${vHandler}`,
          '-metadata:s:v:0',
          `language=${langTag}`,
          ...(hasAudStream
            ? ['-metadata:s:a:0', `handler_name=${aHandler}`, '-metadata:s:a:0', `language=${langTag}`]
            : []),
          '-brand',
          brand,
          '-fflags',
          '+genpts+bitexact',
          '-flags:v',
          '+bitexact',
          '-flags:a',
          '+bitexact',
          '-movflags',
          '+faststart',
          dstFile,
        ];
        await runFfmpeg(remuxArgs, 90000);
        const rawBuf = await fs.readFile(dstFile);
        const cleanBuf = neutralizeContainerMetadataInPlace(rawBuf, cameraProfileField);
        await fs.writeFile(dstFile, cleanBuf);
      };

      const runNodeMcfiDedupHeal = async (
        videoSrcFile: string,
        audioSrcFile: string,
        dstFile: string,
        passNum: number,
        probeSnap: ExternalProbeReport
      ): Promise<boolean> => {
        const fhBin = resolveFrameHumanizerBinary();
        if (!fhBin) {
          extraLogs.push('[AUTO-HEAL NODE MCFI] Binary frame_humanizer tidak ditemukan / tidak dapat dieksekusi.');
          return false;
        }
        const vW = Number(probeSnap.videoStream?.width || 0);
        const vH = Number(probeSnap.videoStream?.height || 0);
        if (vW < 64 || vH < 64) return false;
        const evenW = Math.floor(vW / 2) * 2;
        const evenH = Math.floor(vH / 2) * 2;
        const rateStr = String(
          probeSnap.videoStream?.avgFrameRate || probeSnap.videoStream?.rFrameRate || '30/1'
        );
        const rateParts = rateStr.split('/');
        const rawFps =
          rateParts.length === 2 && Number(rateParts[1]) > 0
            ? Number(rateParts[0]) / Number(rateParts[1])
            : Number(rateStr) || 30;
        const inFps = Number.isFinite(rawFps) && rawFps >= 5 && rawFps <= 120 ? rawFps : 30;
        const outFps = 30;
        const grainAmp = passNum === 1 ? '1.850' : '2.250';
        const aqStr = passNum === 1 ? '1.22' : '1.28';
        const seed = String(181000 + passNum * 997);
        const ffmpegBin = resolveMediaBinary('ffmpeg');
        const execEnv = getExecEnv();

        const preArgs = [
          '-nostdin',
          '-hide_banner',
          '-loglevel',
          'error',
          '-threads',
          '1',
          '-i',
          videoSrcFile,
          '-vf',
          `scale=${evenW}:${evenH}:flags=lanczos+accurate_rnd:in_color_matrix=auto:out_color_matrix=bt709:out_range=tv,format=yuv420p`,
          '-vsync',
          'passthrough',
          '-an',
          '-f',
          'rawvideo',
          '-pix_fmt',
          'yuv420p',
          '-',
        ];
        const fhArgs = [
          String(evenW),
          String(evenH),
          inFps.toFixed(5),
          outFps.toFixed(2),
          '1.350',
          '1.150',
          grainAmp,
          seed,
        ];
        const encArgs = [
          '-nostdin',
          '-y',
          '-threads',
          CLOUD_ENC_THREADS,
          '-f',
          'rawvideo',
          '-pix_fmt',
          'yuv420p',
          '-s',
          `${evenW}x${evenH}`,
          '-r',
          String(outFps),
          '-i',
          '-',
          ...(hasAudStream ? ['-i', audioSrcFile, '-map', '0:v:0', '-map', '1:a:0', '-c:a', 'copy'] : ['-map', '0:v:0', '-an']),
          '-vf',
          'setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,setsar=1',
          '-r',
          String(outFps),
          '-fps_mode',
          'cfr',
          '-video_track_timescale',
          vTimescale,
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
          '-threads',
          CLOUD_ENC_THREADS,
          '-profile:v',
          'high',
          '-level',
          '4.1',
          '-crf',
          '20',
          '-bf',
          '4',
          '-pix_fmt',
          'yuv420p',
          '-x264-params',
          `ref=${spec.refs || 3}:bframes=4:b-adapt=1:b-pyramid=normal:rc-lookahead=15:weightp=1:psy-rd=1.22,0.22:aq-mode=3:aq-strength=${aqStr}:deblock=-1,-1:trellis=0:me=hex:subme=5:no-dct-decimate=1:no-fast-pskip=1:nal-hrd=none:force-cfr=1:open-gop=0:scenecut=40:keyint=56:min-keyint=16`,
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
          `handler_name=${vHandler}`,
          '-metadata:s:v:0',
          `language=${langTag}`,
          ...(hasAudStream
            ? ['-metadata:s:a:0', `handler_name=${aHandler}`, '-metadata:s:a:0', `language=${langTag}`]
            : []),
          '-brand',
          brand,
          '-fflags',
          '+genpts+bitexact',
          '-flags:v',
          '+bitexact',
          '-flags:a',
          '+bitexact',
          '-movflags',
          '+faststart',
          '-shortest',
          dstFile,
        ];

        const ok = await new Promise<boolean>((resolve) => {
          let settled = false;
          const pPre = spawn(ffmpegBin, preArgs, { env: execEnv, stdio: ['ignore', 'pipe', 'pipe'] });
          const pFh = spawn(fhBin, fhArgs, { env: execEnv, stdio: ['pipe', 'pipe', 'pipe'] });
          const pEnc = spawn(ffmpegBin, encArgs, { env: execEnv, stdio: ['pipe', 'ignore', 'pipe'] });

          const killAll = () => {
            try { pPre.kill('SIGKILL'); } catch {}
            try { pFh.kill('SIGKILL'); } catch {}
            try { pEnc.kill('SIGKILL'); } catch {}
          };

          const finish = (val: boolean) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            killAll();
            resolve(val);
          };

          const timer = setTimeout(() => finish(false), 180000);

          let encErr = '';
          let fhErr = '';
          pPre.stdout.pipe(pFh.stdin);
          pFh.stdout.pipe(pEnc.stdin);
          pFh.stdin.on('error', () => {});
          pEnc.stdin.on('error', () => {});
          pPre.stderr.on('data', () => {});
          pFh.stderr.on('data', (c: Buffer) => {
            if (fhErr.length < 1024) fhErr += c.toString('utf8');
          });
          pEnc.stderr.on('data', (c: Buffer) => {
            if (encErr.length < 2048) encErr += c.toString('utf8');
          });
          pPre.on('error', () => finish(false));
          pFh.on('error', () => finish(false));
          pEnc.on('error', () => finish(false));

          let encCode: number | null = null;
          let fhCode: number | null = null;
          let preCode: number | null = null;
          const maybeDone = () => {
            if (encCode === null) return;
            const allOk = encCode === 0 && (fhCode === null || fhCode === 0) && (preCode === null || preCode === 0);
            if (!allOk && (fhErr || encErr)) {
              extraLogs.push(
                `[AUTO-HEAL NODE MCFI] Pipe exit (pre=${preCode}, fh=${fhCode}, enc=${encCode}): ${(fhErr || encErr).replace(/\s+/g, ' ').trim().slice(0, 220)}`
              );
            }
            finish(encCode === 0 && fsSync.existsSync(dstFile));
          };
          pPre.on('close', (code) => {
            preCode = code;
            if (code !== 0 && code !== null) killAll();
          });
          pFh.on('close', (code) => {
            fhCode = code;
            if (code !== 0 && code !== null) killAll();
          });
          pEnc.on('close', (code) => {
            encCode = code;
            maybeDone();
          });
        });

        if (!ok) return false;
        const stDst = await fs.stat(dstFile).catch(() => null);
        if (!stDst || stDst.size <= 16384) return false;
        if (stDst.size <= 250 * 1024 * 1024) {
          await neutralizeFileInPlace(dstFile);
        }
        return true;
      };

      const attemptedActions = new Set<string>();
      let metaScrubAttempted = false;

      while (!currentProbe.cleanliness.overallClean && healPasses < maxHealPasses) {
        const triggers = classifyProbeTriggers(currentProbe);
        if (triggers.length === 0) break;
        const hasMetaOrBrandTrigger =
          triggers.includes('metadata_residual') || triggers.includes('container_brand');

        const nextPass = healPasses + 1;
        const healTmp = `${targetPath}.loopheal${nextPass}.mp4`;
        await emitCycleStatus(
          nextPass === 1 ? 95 : 97,
          `Self-Heal otomatis (${nextPass}/${maxHealPasses}): memperbaiki ${triggers.join(', ')}...`,
          {
            phase: 'healing',
            healPass: nextPass,
            maxHealPasses,
            activeTriggers: triggers,
            initialRisk: Number(initialProbe.audioVisualForensics?.aiRiskScore ?? 0),
            currentRisk: Number(currentProbe.audioVisualForensics?.aiRiskScore ?? 0),
          }
        );

        let actionTaken = '';
        let ran = false;

        try {
          const needsMetaOnly = triggers.every(
            (t) => t === 'metadata_residual' || t === 'container_brand'
          );
          const needsDedup =
            triggers.includes('pulldown_duplicates') || triggers.includes('blended_ghost_frames');
          const needsVisual =
            needsDedup ||
            triggers.includes('plastic_zero_grain') ||
            triggers.includes('zero_bframes') ||
            triggers.includes('color_matrix') ||
            triggers.includes('resolution_sub1080');
          const needsAudio =
            triggers.includes('audio_digital_silence') ||
            triggers.includes('audio_vocoder_cliff') ||
            triggers.includes('audio_hiss') ||
            triggers.includes('audio_stereo_ms');

          if (needsMetaOnly && !metaScrubAttempted) {
            actionTaken = 'lossless_meta_brand_scrub';
            metaScrubAttempted = true;
            await neutralRemuxInPlace(targetPath, healTmp);
            ran = true;
          } else if (needsDedup && !attemptedActions.has(`dedup_p${nextPass}`)) {
            attemptedActions.add(`dedup_p${nextPass}`);
            const skipPyHeal = engineLabel === 'node_fallback';
            if (!skipPyHeal) {
              actionTaken = `mcfi_dedup_reheal_p${nextPass}`;
              const boostedTune: ProfileTuningDeltas = {
                grainMultDelta: Math.min(0.28, (activeTuning?.grainMultDelta ?? 0) + 0.06 * nextPass),
                aqBiasDelta: Math.min(0.12, (activeTuning?.aqBiasDelta ?? 0) + 0.03 * nextPass),
                warpScaleDelta: Math.min(0.2, (activeTuning?.warpScaleDelta ?? 0) + 0.04 * nextPass),
                pinkScaleDelta: Math.min(0.35, (activeTuning?.pinkScaleDelta ?? 0) + 0.05),
                bframeMinFloor: 4,
                preferMcfiDedup: true,
                lastTunedAt: activeTuning?.lastTunedAt ?? null,
                tuneEvents: activeTuning?.tuneEvents ?? 0,
              };
              const pyHeal = await runPythonCleaner(
                targetPath,
                healTmp,
                cleanerMode,
                true,
                true,
                cameraProfileField,
                upscale1080p,
                activeJobId,
                undefined,
                true,
                humanizationPreset,
                'aggressive',
                boostedTune
              );
              ran = Boolean(pyHeal?.success && fsSync.existsSync(healTmp));
              if (!ran) {
                const reasonTxt = String(pyHeal?.error || pyHeal?.logs?.slice(-1)[0] || 'unknown')
                  .replace(/\s+/g, ' ')
                  .trim()
                  .slice(0, 220);
                extraLogs.push(
                  `[AUTO-HEAL LAPIS-1 #${nextPass}] Python MCFI heal gagal (${reasonTxt}) — mencoba fallback Node MCFI...`
                );
              }
            }
            if (!ran) {
              actionTaken = `node_mcfi_dedup_reheal_p${nextPass}`;
              const cleanVideoSrc =
                fsSync.existsSync(inputPath) && cleanerMode !== 'remux_only' ? inputPath : targetPath;
              ran = await runNodeMcfiDedupHeal(cleanVideoSrc, targetPath, healTmp, nextPass, currentProbe);
            }
            if (!ran && hasMetaOrBrandTrigger && !metaScrubAttempted) {
              actionTaken = 'lossless_meta_brand_scrub';
              metaScrubAttempted = true;
              await neutralRemuxInPlace(targetPath, healTmp);
              ran = true;
            }
          } else if (needsVisual && !attemptedActions.has(`visual_p${nextPass}`)) {
            attemptedActions.add(`visual_p${nextPass}`);
            actionTaken = `visual_grain_bframe_reheal_p${nextPass}`;
            const ny = nextPass === 1 ? 4 : 5;
            const aq = nextPass === 1 ? '1.22' : '1.28';
            const needScale = triggers.includes('resolution_sub1080');
            const vWidth = currentProbe.videoStream?.width || 1080;
            const vHeight = currentProbe.videoStream?.height || 1920;
            const scaleExpr = needScale
              ? vHeight >= vWidth
                ? 'scale=1080:1920:flags=lanczos,'
                : 'scale=1920:1080:flags=lanczos,'
              : '';
            const vf = `${scaleExpr}fps=30,noise=c0s=${ny}:c1s=1:c2s=1:allf=t:all_seed=${170000 + nextPass * 913},setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,setsar=1`;
            await runFfmpeg(
              [
                '-y',
                '-threads',
                CLOUD_ENC_THREADS,
                '-i',
                targetPath,
                '-vf',
                vf,
                '-r',
                '30',
                '-fps_mode',
                'cfr',
                '-video_track_timescale',
                vTimescale,
                '-c:v',
                'libx264',
                '-preset',
                'veryfast',
                '-threads',
                CLOUD_ENC_THREADS,
                '-profile:v',
                'high',
                '-level',
                '4.1',
                '-crf',
                '20',
                '-bf',
                '4',
                '-pix_fmt',
                'yuv420p',
                '-x264-params',
                `ref=${spec.refs || 3}:bframes=4:b-adapt=1:b-pyramid=normal:rc-lookahead=15:weightp=1:psy-rd=1.22,0.22:aq-mode=3:aq-strength=${aq}:deblock=-1,-1:trellis=0:me=hex:subme=5:no-dct-decimate=1:no-fast-pskip=1:nal-hrd=none:force-cfr=1:open-gop=0:scenecut=40:keyint=56:min-keyint=16`,
                '-bsf:v',
                'filter_units=remove_types=6',
                ...(hasAudStream ? ['-c:a', 'copy'] : ['-an']),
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
                `handler_name=${vHandler}`,
                '-metadata:s:v:0',
                `language=${langTag}`,
                ...(hasAudStream
                  ? ['-metadata:s:a:0', `handler_name=${aHandler}`, '-metadata:s:a:0', `language=${langTag}`]
                  : []),
                '-brand',
                brand,
                '-fflags',
                '+genpts+bitexact',
                '-flags:v',
                '+bitexact',
                '-flags:a',
                '+bitexact',
                '-movflags',
                '+faststart',
                '-shortest',
                healTmp,
              ],
              180000
            );
            const rawBuf = await fs.readFile(healTmp);
            await fs.writeFile(healTmp, neutralizeContainerMetadataInPlace(rawBuf, cameraProfileField));
            ran = true;
          } else if (needsAudio && hasAudStream) {
            actionTaken = `audio_floor_reheal_p${nextPass}`;
            const addBed = triggers.includes('audio_digital_silence');
            const fixCliff = triggers.includes('audio_vocoder_cliff');
            const fixStereo = triggers.includes('audio_stereo_ms');
            const fixHiss = triggers.includes('audio_hiss');
            const pinkAirAmp = nextPass === 1 ? '0.0018' : '0.0032';
            const exVol = nextPass === 1 ? '0.16' : '0.26';

            const curAud = currentProbe.audioVisualForensics?.audio;
            const curCh = Number(curAud?.channels ?? 2);
            const curGap = Number(curAud?.stereoSideGapDb ?? 99);
            const isNarrowOrMono = curCh === 1 || curGap >= 26.5;
            const isWideOrInverted = curCh >= 2 && curGap < 1.2;

            let filterComplex = '';
            let baseAudioIn = '[0:a:0]';
            if (fixCliff && addBed) {
              filterComplex =
                `[0:a:0]highpass=f=24,asplit=2[va][exsrc];` +
                `[exsrc]highpass=f=3000,lowpass=f=8800,aexciter=level_in=1:level_out=1:amount=1.8:drive=4.5:blend=0:freq=6800:ceil=20000,highpass=f=7800,lowpass=f=20500,equalizer=f=10000:t=q:w=1.0:g=2.5,equalizer=f=18500:t=q:w=1.2:g=-3.0,volume=${exVol}[exair];` +
                `anoisesrc=c=pink:r=48000:a=0.0022,lowpass=f=560[lowbed];` +
                `anoisesrc=c=pink:r=48000:a=${pinkAirAmp},highpass=f=7500,lowpass=f=19500,equalizer=f=10000:t=q:w=1.0:g=3.0,equalizer=f=18200:t=q:w=1.2:g=-4.5[airbed];` +
                `[va][exair][lowbed][airbed]amix=inputs=4:duration=first:dropout_transition=0:normalize=0[abase]`;
              baseAudioIn = '[abase]';
            } else if (fixCliff) {
              actionTaken = `audio_vocoder_bridge_reheal_p${nextPass}`;
              filterComplex =
                `[0:a:0]highpass=f=24,asplit=2[va][exsrc];` +
                `[exsrc]highpass=f=3000,lowpass=f=8800,aexciter=level_in=1:level_out=1:amount=1.8:drive=4.5:blend=0:freq=6800:ceil=20000,highpass=f=7800,lowpass=f=20500,equalizer=f=10000:t=q:w=1.0:g=2.5,equalizer=f=18500:t=q:w=1.2:g=-3.0,volume=${exVol}[exair];` +
                `anoisesrc=c=pink:r=48000:a=${pinkAirAmp},highpass=f=7500,lowpass=f=19500,equalizer=f=10000:t=q:w=1.0:g=3.0,equalizer=f=18200:t=q:w=1.2:g=-4.5[airbed];` +
                `[va][exair][airbed]amix=inputs=3:duration=first:dropout_transition=0:normalize=0[abase]`;
              baseAudioIn = '[abase]';
            } else if (addBed) {
              filterComplex =
                '[0:a:0]highpass=f=24,volume=1.0[va];anoisesrc=c=pink:r=48000:a=0.0022,lowpass=f=560[bed];[va][bed]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[abase]';
              baseAudioIn = '[abase]';
            }

            if (fixStereo) {
              if (!addBed && !fixCliff) {
                actionTaken = `audio_stereo_ms_reheal_p${nextPass}`;
              }
              const prefix = filterComplex ? `${filterComplex};` : '';
              if (isNarrowOrMono) {
                // Asymmetric subtle room reflection converts mono/pseudo-stereo into natural 10-20 dB M/S stereo
                filterComplex =
                  `${prefix}${baseAudioIn}highpass=f=24,aformat=channel_layouts=stereo,channelsplit=channel_layout=stereo[msL0][msR0];` +
                  `[msL0]aecho=0.92:0.90:11|23:0.18|0.09[msL1];` +
                  `[msR0]aecho=0.92:0.90:17|31:0.18|0.09[msR1];` +
                  `[msL1][msR1]amerge=inputs=2,aformat=channel_layouts=stereo[ast]`;
              } else if (isWideOrInverted) {
                // Attenuate side energy (0.60/0.40 => -14 dB S vs M; 0.56/0.44 on extreme inversion) to restore natural camera M/S balance
                const a = curGap < -6 ? '0.56' : '0.60';
                const b = curGap < -6 ? '0.44' : '0.40';
                filterComplex =
                  `${prefix}${baseAudioIn}highpass=f=24,aformat=channel_layouts=stereo,pan=stereo|c0=${a}*c0+${b}*c1|c1=${b}*c0+${a}*c1[ast]`;
              } else {
                filterComplex =
                  `${prefix}${baseAudioIn}highpass=f=24,aformat=channel_layouts=stereo,pan=stereo|c0=0.72*c0+0.28*c1|c1=0.28*c0+0.72*c1[ast]`;
              }
              baseAudioIn = '[ast]';
            }

            if (fixHiss) {
              if (!addBed && !fixCliff && !fixStereo) {
                actionTaken = `audio_hiss_reheal_p${nextPass}`;
              }
              const prefix = filterComplex ? `${filterComplex};` : '';
              filterComplex = `${prefix}${baseAudioIn}treble=g=-4.5:f=13500:w=0.6,lowpass=f=18500[ahiss]`;
              baseAudioIn = '[ahiss]';
            }

            if (!filterComplex) {
              filterComplex = '[0:a:0]highpass=f=24,lowpass=f=20500[aout]';
            } else {
              const postSep = ';';
              filterComplex = `${filterComplex}${postSep}${baseAudioIn}lowpass=f=20500[aout]`;
            }
            await runFfmpeg(
              [
                '-y',
                '-i',
                targetPath,
                '-filter_complex',
                filterComplex,
                '-map',
                '0:V:0',
                '-map',
                '[aout]',
                '-c:v',
                'copy',
                '-bsf:v',
                'filter_units=remove_types=6',
                '-c:a',
                'aac',
                '-b:a',
                aacBitrate,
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
                `handler_name=${vHandler}`,
                '-metadata:s:v:0',
                `language=${langTag}`,
                '-metadata:s:a:0',
                `handler_name=${aHandler}`,
                '-metadata:s:a:0',
                `language=${langTag}`,
                '-brand',
                brand,
                '-fflags',
                '+genpts+bitexact',
                '-flags:v',
                '+bitexact',
                '-flags:a',
                '+bitexact',
                '-movflags',
                '+faststart',
                '-shortest',
                healTmp,
              ],
              90000
            );
            const rawBuf = await fs.readFile(healTmp);
            await fs.writeFile(healTmp, neutralizeContainerMetadataInPlace(rawBuf, cameraProfileField));
            ran = true;
          }

          if (ran && fsSync.existsSync(healTmp)) {
            const stHeal = await fs.stat(healTmp).catch(() => null);
            if (stHeal && stHeal.size > 16384) {
              const healedProbe = await probeVideoFile(healTmp);
              if (isBetterProbe(healedProbe, currentProbe)) {
                const prevRisk = currentProbe.audioVisualForensics?.aiRiskScore ?? 0;
                const nextRisk = healedProbe.audioVisualForensics?.aiRiskScore ?? 0;
                await fs.rename(healTmp, targetPath);
                currentProbe = healedProbe;
                healPasses = nextPass;
                appliedActions.push(actionTaken);
                extraLogs.push(
                  `✓ [AUTO-HEAL LAPIS-1 #${nextPass}] ${actionTaken} berhasil (Risiko ${prevRisk} → ${nextRisk}, Bersih=${healedProbe.cleanliness.overallClean}).`
                );
              } else {
                await fs.unlink(healTmp).catch(() => {});
                extraLogs.push(
                  `[AUTO-HEAL LAPIS-1 #${nextPass}] ${actionTaken} tidak menurunkan skor risiko — mempertahankan output terbaik sebelumnya.`
                );
                if (hasMetaOrBrandTrigger && !metaScrubAttempted && actionTaken !== 'lossless_meta_brand_scrub') {
                  metaScrubAttempted = true;
                  try {
                    await neutralRemuxInPlace(targetPath, healTmp);
                    const metaProbe = await probeVideoFile(healTmp);
                    if (isBetterProbe(metaProbe, currentProbe)) {
                      const prevRisk = currentProbe.audioVisualForensics?.aiRiskScore ?? 0;
                      const nextRisk = metaProbe.audioVisualForensics?.aiRiskScore ?? 0;
                      await fs.rename(healTmp, targetPath);
                      currentProbe = metaProbe;
                      healPasses = nextPass;
                      appliedActions.push('lossless_meta_brand_scrub');
                      extraLogs.push(
                        `✓ [AUTO-HEAL LAPIS-1 #${nextPass}] lossless_meta_brand_scrub berhasil (Risiko ${prevRisk} → ${nextRisk}, Bersih=${metaProbe.cleanliness.overallClean}).`
                      );
                    } else {
                      await fs.unlink(healTmp).catch(() => {});
                    }
                  } catch {
                    await fs.unlink(healTmp).catch(() => {});
                  }
                }
                break;
              }
            } else {
              await fs.unlink(healTmp).catch(() => {});
              break;
            }
          } else if (hasMetaOrBrandTrigger && !metaScrubAttempted) {
            metaScrubAttempted = true;
            try {
              await neutralRemuxInPlace(targetPath, healTmp);
              const metaProbe = await probeVideoFile(healTmp);
              if (isBetterProbe(metaProbe, currentProbe)) {
                const prevRisk = currentProbe.audioVisualForensics?.aiRiskScore ?? 0;
                const nextRisk = metaProbe.audioVisualForensics?.aiRiskScore ?? 0;
                await fs.rename(healTmp, targetPath);
                currentProbe = metaProbe;
                healPasses = nextPass;
                appliedActions.push('lossless_meta_brand_scrub');
                extraLogs.push(
                  `✓ [AUTO-HEAL LAPIS-1 #${nextPass}] lossless_meta_brand_scrub berhasil (Risiko ${prevRisk} → ${nextRisk}, Bersih=${metaProbe.cleanliness.overallClean}).`
                );
                continue;
              }
            } catch {}
            await fs.unlink(healTmp).catch(() => {});
            break;
          } else {
            await fs.unlink(healTmp).catch(() => {});
            break;
          }
        } catch (healErr: any) {
          await fs.unlink(healTmp).catch(() => {});
          extraLogs.push(
            `[AUTO-HEAL LAPIS-1 #${nextPass}] Gagal (${healErr?.message || 'error'}) — mempertahankan output terbaik sebelumnya.`
          );
          break;
        }
      }

      let recorded: Awaited<ReturnType<typeof recordProbeOutcomeAndAutoTune>> | null = null;
      await emitCycleStatus(98, 'Menyimpan log referensi & mengevaluasi auto-tuning aman...', {
        phase: 'auto_tuning',
        healPass: healPasses,
        maxHealPasses,
        initialRisk: Number(initialProbe.audioVisualForensics?.aiRiskScore ?? 0),
        currentRisk: Number(currentProbe.audioVisualForensics?.aiRiskScore ?? 0),
      });
      try {
        recorded = await recordProbeOutcomeAndAutoTune({
          cameraProfile: cameraProfileField,
          mode: cleanerMode,
          engine: engineLabel,
          initialProbe,
          finalProbe: currentProbe,
          healPasses,
          appliedActions,
          ...(fallbackReason ? { fallbackReason } : {}),
        });
        const tuneKeys = Object.keys(recorded.tuningApplied || {});
        if (tuneKeys.length > 0) {
          extraLogs.push(
            `✓ [AUTO-TUNE LAPIS-2] Profil ${cameraProfileField.toUpperCase()} diperbarui aman: ${tuneKeys.join(', ')}.`
          );
        }
        if (recorded.remainingTriggers.length > 0) {
          extraLogs.push(
            `[CATATAN LAPIS-3] Sisa trigger (${recorded.remainingTriggers.join(', ')}) dicatat ke referensi perbaikan sistem.`
          );
        }
        await emitCycleStatus(99, 'Siklus 3-lapis selesai — menyelesaikan output bersih...', {
          phase: 'done',
          healPass: healPasses,
          maxHealPasses,
          initialRisk: Number(initialProbe.audioVisualForensics?.aiRiskScore ?? 0),
          currentRisk: Number(currentProbe.audioVisualForensics?.aiRiskScore ?? 0),
          tuningUpdated: tuneKeys.length > 0,
          tuningKeys: tuneKeys,
        });
      } catch (learnErr: any) {
        extraLogs.push(`[CATATAN LAPIS-3] Gagal menyimpan log tuning (${learnErr?.message || 'error'}).`);
      }

      const selfHealSummary: CleanerProgressState['selfHeal'] = {
        cameraProfile: cameraProfileField,
        initialClean: Boolean(initialProbe.cleanliness?.overallClean),
        finalClean: Boolean(currentProbe.cleanliness?.overallClean),
        initialRisk: Number(initialProbe.audioVisualForensics?.aiRiskScore ?? 0),
        finalRisk: Number(currentProbe.audioVisualForensics?.aiRiskScore ?? 0),
        healPasses,
        appliedActions,
        initialTriggers: recorded?.initialTriggers || classifyProbeTriggers(initialProbe),
        remainingTriggers: recorded?.remainingTriggers || classifyProbeTriggers(currentProbe),
        tuningUpdated: Boolean(recorded && Object.keys(recorded.tuningApplied || {}).length > 0),
      };

      return { selfHeal: selfHealSummary, logs: [...existingLogs, ...extraLogs] };
    };

    // PRIMARY CLOUD ENGINE: Cloud Python FFmpeg Wrapper with Strict Frame-by-Frame Filtering
    let pyFallbackReason: string | undefined = undefined;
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
        activeTuning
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

          let pySelfHeal: CleanerProgressState['selfHeal'] = undefined;
          let pyLogs: string[] = Array.isArray(pyResult.logs) ? [...pyResult.logs] : [];
          if (shouldRunClosedLoopProbe) {
            const loopRes = await runClosedLoopProbeAutoHeal(outputPath, 'python', pyLogs);
            pySelfHeal = loopRes.selfHeal;
            pyLogs = loopRes.logs;
          }

          let cleanedBuffer: Buffer = Buffer.alloc(0);
          const refreshedStatPy = (await fs.stat(outputPath).catch(() => statPy)) || statPy;
          let finalSizeBytes = refreshedStatPy.size;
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
            cleanedBuffer = neutralizeContainerMetadataInPlace(rawCleanedBuffer, cameraProfileField);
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
            selfHeal: pySelfHeal,
            logs: pyLogs.length > 0 ? pyLogs : existingPyProgress?.logs || [],
            message: `Selesai 100% (${(finalSizeBytes / (1024 * 1024)).toFixed(2)} MB) • Auto-Clean server dalam 30 menit`,
          });

          const encodedLogs = Buffer.from(
            JSON.stringify({
              engine: 'Cloud Python FFmpeg Wrapper (Strict Frame-by-Frame Filtering)',
              jobId: activeJobId,
              synthIdScrubbed: true,
              deepMetaPurge,
              selfHeal: pySelfHeal,
              logs: pyLogs,
            }),
            'utf-8'
          ).toString('base64');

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
        pyFallbackReason = `Python output missing or too small (<16KB, size=${statPy?.size ?? 0})`;
      } else {
        const lastLog = Array.isArray(pyResult?.logs) && pyResult.logs.length > 0 ? pyResult.logs[pyResult.logs.length - 1] : '';
        pyFallbackReason = String(pyResult?.error || lastLog || 'Python returned success=false')
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, 400);
      }
    } catch (pyErr: any) {
      if (String(pyErr?.message || '').includes('batas waktu')) {
        throw pyErr;
      }
      pyFallbackReason = String(pyErr?.message || pyErr || 'Unknown Python error')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 400);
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
    if (pyFallbackReason) {
      serverLogs.push(`[PYTHON FALLBACK REASON] ${pyFallbackReason}`);
    }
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

    const jobProfile = generateOrganicJobProfile(synthidScrambleMode, humanizationPreset, cameraProfileField);
    let probedDurationSec = 0;
    let probedAudioDurationSec = 0;
    let probedFrames = 0;
    let vidW = 0;
    let vidH = 0;
    let srcFps = 0;
    let srcBitrate = 0;
    let pulldownDetected = false;
    let pulldownMode = '';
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
          const scanDur = Math.min(2.6, Math.max(1.4, probedDurationSec * 0.75));
          const dpRes = await runFfmpeg(
            [
              '-hide_banner',
              '-t',
              scanDur.toFixed(2),
              '-i',
              inputPath,
              '-filter_complex',
              '[0:v]crop=iw*0.70:ih*0.56:iw*0.15:ih*0.22,split=2[vd][vm];[vd]tblend=all_mode=difference,signalstats,metadata=mode=print:file=-[do];[vm]mpdecimate=hi=64*8:lo=64*4:frac=0.33,showinfo[mo]',
              '-map',
              '[do]',
              '-an',
              '-f',
              'null',
              '-',
              '-map',
              '[mo]',
              '-an',
              '-f',
              'null',
              '-',
            ],
            12000
          ).catch((e: any) => ({ stdout: e?.stdout || '', stderr: e?.stderr || '' }));
          const dpText = `${String(dpRes.stdout || '')}\n${String(dpRes.stderr || '')}`;
          const keptMatches = dpText.match(/pts_time:/g);
          const kept = keptMatches ? keptMatches.length : 0;
          const expectedInWindow = srcFps * scanDur;
          const roiDiffs = Array.from(dpText.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+)/g)).map((m) =>
            Number(m[1])
          );
          let cycle5Hit = false;
          if (roiDiffs.length >= 25) {
            const phaseMeds: number[] = [];
            for (let ph = 0; ph < 5; ph++) {
              const vals: number[] = [];
              for (let i = 1 + ph; i < roiDiffs.length; i += 5) {
                vals.push(roiDiffs[i]);
              }
              if (vals.length > 0) {
                vals.sort((a, b) => a - b);
                phaseMeds.push(vals[Math.floor(vals.length / 2)]);
              }
            }
            if (phaseMeds.length === 5) {
              const sMeds = [...phaseMeds].sort((a, b) => a - b);
              const upperMed = 0.5 * (sMeds[2] + sMeds[3]);
              if (upperMed > 0.35 && sMeds[0] / upperMed < 0.76) {
                cycle5Hit = true;
              }
            }
          }
          if (cycle5Hit) {
            pulldownDetected = true;
            pulldownMode = 'cycle5';
            effectiveFps = 24.0;
          } else if (kept >= 8 && kept < expectedInWindow * 0.9) {
            pulldownDetected = true;
            pulldownMode = 'mpdecimate';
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
        const vdRes = await runFfmpeg(
          [
            '-hide_banner',
            '-t',
            '12',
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
          14000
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
            const peakHeadroom = Math.max(0.0, -0.4 - audioMaxDb);
            const effNf =
              audioNfDb > -45.5 && audioSilenceCnt === 0 ? Math.max(-75.0, audioNfDb - 9.5) : audioNfDb;
            const nfHeadroom = effNf > -75.0 ? Math.max(0.0, -44.0 - effNf) : 26.0;
            if (meanDb >= -62.0 && meanDb < -18.0) {
              const rawGain = Math.min(26.0, -16.2 - meanDb + monoBonus);
              speechGainDb = Number(Math.max(0.0, Math.min(rawGain, peakHeadroom, nfHeadroom)).toFixed(2));
            } else if (meanDb > -13.5 && meanDb <= -1.0) {
              speechGainDb = Number(Math.max(-12.0, -15.5 - meanDb + monoBonus).toFixed(2));
            } else if (audioMaxDb > -0.8) {
              speechGainDb = Number(Math.max(-3.0, -1.2 - audioMaxDb).toFixed(2));
            } else if (monoBonus > 0) {
              speechGainDb = Number(Math.max(0.0, Math.min(monoBonus, peakHeadroom, nfHeadroom)).toFixed(2));
            }
          }
        }
      } catch {}
    }

    let avgLumaNode = 120.0;
    let entropyYNode = 0.85;
    let avgTdiffNode = 1.5;
    if (vidW > 0 && probedDurationSec >= 0.4) {
      try {
        const vpRes = await runFfmpeg(
          [
            '-hide_banner',
            '-t',
            '1.4',
            '-i',
            inputPath,
            '-an',
            '-filter_complex',
            '[0:v]scale=320:-2,fps=6,split=2[vs][vd];[vs]signalstats,entropy,metadata=mode=print:file=-[vso];[vd]tblend=all_mode=difference,signalstats,metadata=mode=print[vdo]',
            '-map',
            '[vso]',
            '-f',
            'null',
            '-',
            '-map',
            '[vdo]',
            '-f',
            'null',
            '-',
          ],
          8000
        ).catch((e: any) => ({ stdout: e?.stdout || '', stderr: e?.stderr || '' }));
        const vpOut = String(vpRes.stdout || '');
        const vpErr = String(vpRes.stderr || '');
        const yAvgs = Array.from(vpOut.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+)/g)).map((m) => Number(m[1]));
        const yEnts = Array.from(vpOut.matchAll(/lavfi\.entropy\.normalized_entropy\.normal\.Y=([\d.]+)/g)).map((m) => Number(m[1]));
        const tDiffs = Array.from(vpErr.matchAll(/lavfi\.signalstats\.YAVG=([\d.]+)/g)).map((m) => Number(m[1]));
        if (yAvgs.length) avgLumaNode = Number((yAvgs.reduce((a, b) => a + b, 0) / yAvgs.length).toFixed(2));
        if (yEnts.length) entropyYNode = Number((yEnts.reduce((a, b) => a + b, 0) / yEnts.length).toFixed(4));
        if (tDiffs.length > 1) {
          const tail = tDiffs.slice(1);
          avgTdiffNode = Number((tail.reduce((a, b) => a + b, 0) / tail.length).toFixed(3));
        }
      } catch {}
    }

    const decisionPlanNode = buildDecisionPlan(
      {
        width: vidW,
        height: vidH,
        durationSec: probedDurationSec,
        srcFps,
        avgLuma: avgLumaNode,
        entropyY: entropyYNode,
        avgTemporalDiff: avgTdiffNode,
        audioNfDb,
        audioHi14Db,
        audioHi17Db,
        audioMeanDb,
        audioLowDb,
        audioMsGap,
        channels: audioChannels,
        digitalSilences: audioSilenceCnt,
        suppressHfHiss: suppressHfHissNode,
        speechGainDb,
        hasAudio,
      },
      cameraProfileField
    );

    const curveOut = decisionPlanNode.curveOutputs;
    const camSpecNode = decisionPlanNode.containerSpec;
    const isPlasticNode = String(decisionPlanNode.archetype || '').endsWith('plastic');
    const warpMultNode = synthidScrambleMode === 'aggressive' ? 1.08 : synthidScrambleMode === 'balanced' ? 0.94 : 0.0;
    const warpSignNode = jobProfile.warpAx < 0 ? -1 : 1;
    const effWarpMag = Math.max(0, curveOut.effectiveWarpPx * warpMultNode);
    jobProfile.warpAx = Number((warpSignNode * effWarpMag).toFixed(2));
    jobProfile.warpAy = Number((warpSignNode * effWarpMag * 0.88).toFixed(2));
    jobProfile.keyint = Math.max(36, Math.min(90, Math.round(curveOut.keyint + Number(camSpecNode.keyintBias ?? 0))));
    jobProfile.minKeyint = Math.max(12, Math.min(24, Math.round(jobProfile.keyint * 0.28)));
    jobProfile.bframes = Number(camSpecNode.bframes ?? jobProfile.bframes);
    jobProfile.refs = Number(camSpecNode.refs ?? jobProfile.refs);
    jobProfile.casStrength = Number(Math.max(0.075, Math.min(0.12, curveOut.casStrength * Number(camSpecNode.casScale ?? 1.0))).toFixed(3));
    const aqFloored = isPlasticNode ? Math.max(1.18, curveOut.aqStrength) : curveOut.aqStrength;
    jobProfile.aqStrength = Math.min(1.28, aqFloored + Number(camSpecNode.aqBias ?? 0)).toFixed(2);
    jobProfile.crf = '20';
    jobProfile.deblock = '-1,-1';
    jobProfile.psyRd = isPlasticNode
      ? cameraProfileField === 'samsung'
        ? '1.24,0.24'
        : '1.22,0.22'
      : cameraProfileField === 'samsung'
        ? '1.20,0.20'
        : '1.18,0.18';
    const hasGrainPreset = humanizationPreset === 'grain' || humanizationPreset === 'full_human';
    const camGrainBase = (hasGrainPreset ? 1.35 : 1.0) * curveOut.grainBias * Number(camSpecNode.grainMult ?? 1.0);
    jobProfile.noiseY = Math.max(1, Math.min(3, Math.round(camGrainBase)));
    jobProfile.postNoiseY = Math.max(2, Math.min(5, Math.round(camGrainBase + (isPlasticNode ? 1.25 : 0.75))));
    jobProfile.unsharpLuma = Number(
      Math.max(0.07, Math.min(0.09, (0.065 + (jobProfile.casStrength - 0.075) * 0.55) * Number(camSpecNode.unsharpScale ?? 1.0))).toFixed(2)
    );
    const nodeTimescaleStr = String(jobProfile.videoTimescale);
    const nodeAacBitrate = jobProfile.aacBitrate;
    const nodeLangTag = camSpecNode.language || (cameraProfileField === 'neutral' ? 'und' : 'eng');

    const baseVoiceRefNode = suppressHfHissNode ? audioLowDb : audioMeanDb;
    const expectedVoiceDb = baseVoiceRefNode + speechGainDb - (audioChannels === 1 ? 2.8 : 0.0);
    const isQuietSparse = suppressHfHissNode || expectedVoiceDb < -27.5;
    const initRecenterNode = suppressHfHissNode || audioMsGap < 2.5;
    const initPinkNode = decisionPlanNode.basePinkScale;
    const initAirNode = decisionPlanNode.baseAirScale;
    const useAdaptiveDenoiseNode = decisionPlanNode.useAdaptiveDenoise;
    serverLogs.push(
      `   -> [DECISION ENGINE ${decisionPlanNode.policyVersion}] Cam=${cameraProfileField.toUpperCase()} Profil=${decisionPlanNode.archetype}/${decisionPlanNode.audioRoute} (conf=${decisionPlanNode.confidence.toFixed(2)}) | Y=${avgLumaNode} Ent=${entropyYNode} TDiff=${avgTdiffNode} | Refs=${jobProfile.refs} TS=${nodeTimescaleStr} AAC=${nodeAacBitrate} | Warp=(${jobProfile.warpAx},${jobProfile.warpAy})px RoomScale=${initPinkNode.toFixed(2)}`
    );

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

    const bAdaptMode = '1';
    const x264ParamString =
      `ref=${jobProfile.refs}:bframes=${jobProfile.bframes}:b-adapt=${bAdaptMode}:b-pyramid=normal:rc-lookahead=15:weightp=1:psy-rd=${jobProfile.psyRd}:aq-mode=${jobProfile.aqMode}:aq-strength=${jobProfile.aqStrength}:deblock=${jobProfile.deblock}:trellis=0:me=hex:subme=5:no-dct-decimate=1:no-fast-pskip=1:deadzone-inter=3:deadzone-intra=3:pbratio=1.18:nal-hrd=none:force-cfr=1:open-gop=0:scenecut=40:keyint=${jobProfile.keyint}:min-keyint=${jobProfile.minKeyint}`;

    const movflagsStr = '+faststart';
    const shouldUpscale = upscale1080p;
    const budgetBoostNode = Math.max(curveOut.bitBudgetBoost, shouldUpscale ? 1.08 : 1.0);
    const targetMaxBps = shouldUpscale
      ? Math.max(5_500_000, Math.min(8_000_000, Math.round((srcBitrate || 4_500_000) * 1.35 * budgetBoostNode)))
      : Math.max(3_200_000, Math.min(5_200_000, Math.round((srcBitrate || 3_000_000) * 1.25 * budgetBoostNode)));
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
        extraColorParts.push('colorbalance=rs=0.006:gs=0.002:bs=-0.006');
      }
      if (synthidScrambleMode === 'aggressive') {
        extraColorParts.push(`hue=h='${jobProfile.hueAmp1}*sin(t*${jobProfile.hueF1.toFixed(2)})+${jobProfile.hueAmp2}*cos(t*${jobProfile.hueF2.toFixed(2)})'`);
      }
      const extraColorTail = extraColorParts.join(',');

      const cadencePlan = resolveCadencePlan(
        srcFps,
        pulldownDetected,
        effectiveFps,
        jobProfile.speedPts,
        isSafeMode
      );
      const outFps = cadencePlan.outFps;
      let effSpeedPts = cadencePlan.effSpeedPts;
      const [warpW, warpH] = computeWarpDimensions(vidW, vidH, shouldUpscale);
      const hasWarpMaps =
        synthidScrambleMode !== 'off'
          ? await generateZeroCropWarpMaps(warpXPath, warpYPath, warpW, warpH, jobProfile)
          : false;
      const usesComplexV = hasWarpMaps || (pulldownDetected && pulldownMode === 'cycle5');
      const dynamicSynthIdVideoFilter = isAllInOne
        ? buildUnifiedVideoFilter(vidW, vidH, probedDurationSec, shouldUpscale, srcFps, pulldownDetected, effectiveFps, jobProfile, extraColorTail, hasWarpMaps, 1, 2, '[0:v]', usesComplexV ? '[vout]' : '', pulldownMode)
        : buildSafeModeVideoFilter(vidW, vidH, shouldUpscale, srcFps, pulldownDetected, effectiveFps, jobProfile, extraColorTail, hasWarpMaps, 1, 2, '[0:v]', usesComplexV ? '[vout]' : '', pulldownMode);
      const vFcNode = usesComplexV ? dynamicSynthIdVideoFilter : `[0:v]${dynamicSynthIdVideoFilter}[vout]`;
      const warpInputArgs = hasWarpMaps ? ['-stream_loop', '-1', '-i', warpXPath, '-stream_loop', '-1', '-i', warpYPath] : [];
      const audioInIdxNode = hasWarpMaps ? 3 : 1;
      const encodePreset = 'veryfast';

      const [fhTargetW, fhTargetH] = computeTargetDimensions(vidW, vidH, shouldUpscale);
      const fhBinNode = resolveFrameHumanizerBinary();
      const canUseNodeFhPipe =
        Boolean(fhBinNode) &&
        vidW >= 64 &&
        vidH >= 64 &&
        fhTargetW >= 64 &&
        fhTargetH >= 64;
      // Keep native frame_humanizer cadence and audio 1:1 on near-30fps inputs
      // so Pass 0 matches runNodeMcfiDedupHeal with zero speedPts drift or A/V desync.
      if (canUseNodeFhPipe && srcFps >= 28.5 && srcFps <= 31.5) {
        effSpeedPts = 1.0;
      }
      const expectedOutDur =
        probedDurationSec > 0
          ? isAllInOne
            ? Math.max(0.2, (probedDurationSec - (probedDurationSec > 2.0 ? jobProfile.trimStart : 0)) * effSpeedPts)
            : Math.max(0.2, probedDurationSec * effSpeedPts)
          : 0;

      const buildNodeFhPreVf = (isAio: boolean): string => {
        const trimPre =
          isAio && probedDurationSec > 2.0 ? `trim=start=${jobProfile.trimStart},setpts=PTS-STARTPTS,` : '';
        const curvesPre = isAio
          ? "curves=r='0/0 0.25/0.24 0.5/0.51 0.75/0.76 1/1':b='0/0 0.25/0.26 0.5/0.49 0.75/0.74 1/1',"
          : "curves=all='0/0 0.24/0.232 0.52/0.528 0.78/0.790 1/1',";
        const staticBal =
          humanizationPreset === 'warmth' || humanizationPreset === 'full_human'
            ? 'colorbalance=rs=0.006:gs=0.002:bs=-0.006,'
            : '';
        const unsharpL = Math.min(0.09, Math.max(0.07, Number(jobProfile.unsharpLuma || 0.08))).toFixed(2);
        const unsharpC = Math.min(0.04, Math.max(0.03, Number(jobProfile.unsharpChroma || 0.03))).toFixed(2);
        const casS = Math.min(0.12, Math.max(0.08, Number(jobProfile.casStrength || 0.1))).toFixed(2);
        return (
          `${trimPre}` +
          'format=yuv420p,' +
          `colorchannelmixer=rr=${jobProfile.wbR}:rg=-0.005:rb=-0.002:gr=-0.003:gg=${jobProfile.wbG}:gb=-0.002:br=-0.002:bg=-0.003:bb=${jobProfile.wbB},` +
          curvesPre +
          `eq=contrast=${jobProfile.contrast}:saturation=${jobProfile.saturation}:gamma=${jobProfile.gamma},` +
          staticBal +
          `scale=${fhTargetW}:${fhTargetH}:flags=lanczos+accurate_rnd:in_color_matrix=auto:out_color_matrix=bt709:out_range=tv,` +
          `unsharp=luma_msize_x=3:luma_msize_y=3:luma_amount=${unsharpL}:chroma_msize_x=3:chroma_msize_y=3:chroma_amount=${unsharpC},` +
          `cas=strength=${casS},format=yuv420p`
        );
      };

      const buildNodeFhPostVf = (): string => {
        const parts: string[] = [
          `eq=brightness='0.0016*sin(t*${jobProfile.briF1.toFixed(2)})+0.0010*cos(t*${jobProfile.briF2.toFixed(2)})':eval=frame`,
        ];
        if (synthidScrambleMode === 'aggressive') {
          parts.push(
            `hue=h='${jobProfile.hueAmp1}*sin(t*${jobProfile.hueF1.toFixed(2)})+${jobProfile.hueAmp2}*cos(t*${jobProfile.hueF2.toFixed(2)})'`
          );
        }
        parts.push('setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,setsar=1');
        return parts.join(',');
      };

      const runNodePrimaryFrameHumanizerPipe = async (params: {
        isAio: boolean;
        audioWavPath?: string;
        audioFcFallback?: string;
        outPath: string;
        stageLabel: string;
      }): Promise<{ ok: boolean; statsText?: string }> => {
        if (!fhBinNode) return { ok: false };
        const ffmpegBin = resolveMediaBinary('ffmpeg');
        const execEnv = getExecEnv();
        const fhInFps = (srcFps >= 8.0 ? srcFps : 30.0) / (effSpeedPts || 1.0);
        const tuneGrainBoost = activeTuning?.grainMultDelta ? activeTuning.grainMultDelta * 1.5 : 0;
        const fhGrainAmp = Math.max(
          1.45,
          Math.min(2.65, 0.62 * Number(jobProfile.postNoiseY || 3) + tuneGrainBoost)
        );
        const tuneWarpMult = activeTuning?.warpScaleDelta ? 1 + activeTuning.warpScaleDelta : 1;
        const fhWarpX =
          Math.abs(Number(jobProfile.warpAx || 2.4)) *
          (synthidScrambleMode === 'off' ? 0.0 : 0.78 * tuneWarpMult);
        const fhWarpY =
          Math.abs(Number(jobProfile.warpAy || 2.0)) *
          (synthidScrambleMode === 'off' ? 0.0 : 0.78 * tuneWarpMult);
        const fhBframes = Math.max(Number(jobProfile.bframes || 3), activeTuning?.bframeMinFloor || 3);
        const fhSeed = Math.max(1, Number(jobProfile.seedVPost || 170001));
        const preVf = buildNodeFhPreVf(params.isAio);
        const postVf = buildNodeFhPostVf();

        const preArgs = [
          '-nostdin',
          '-hide_banner',
          '-loglevel',
          'error',
          '-threads',
          '1',
          '-i',
          effectiveInputPath,
          '-vf',
          preVf,
          '-vsync',
          'passthrough',
          '-an',
          '-f',
          'rawvideo',
          '-pix_fmt',
          'yuv420p',
          '-',
        ];
        const fhArgs = [
          String(fhTargetW),
          String(fhTargetH),
          fhInFps.toFixed(5),
          Number(outFps).toFixed(2),
          fhWarpX.toFixed(3),
          fhWarpY.toFixed(3),
          fhGrainAmp.toFixed(3),
          String(fhSeed),
        ];
        const encArgs = [
          '-nostdin',
          '-y',
          '-stats_period',
          '0.5',
          '-threads',
          CLOUD_ENC_THREADS,
          '-f',
          'rawvideo',
          '-pix_fmt',
          'yuv420p',
          '-s',
          `${fhTargetW}x${fhTargetH}`,
          '-r',
          String(outFps),
          '-i',
          '-',
          ...(params.audioWavPath
            ? [
                '-i',
                params.audioWavPath,
                '-map',
                '0:v:0',
                '-map',
                '1:a:0',
                '-c:a',
                'aac',
                '-b:a',
                nodeAacBitrate,
                '-ar',
                '48000',
                '-cutoff',
                '22050',
              ]
            : params.audioFcFallback
              ? [
                  '-i',
                  effectiveInputPath,
                  '-filter_complex',
                  params.audioFcFallback.replace(/\[0:a([^\]]*)\]/g, '[1:a$1]'),
                  '-map',
                  '0:v:0',
                  '-map',
                  '[aout]',
                  '-c:a',
                  'aac',
                  '-b:a',
                  nodeAacBitrate,
                  '-ar',
                  '48000',
                  '-cutoff',
                  '22050',
                ]
              : ['-map', '0:v:0', '-an']),
          '-vf',
          postVf,
          '-dn',
          '-sn',
          '-r',
          String(outFps),
          '-fps_mode',
          'cfr',
          '-video_track_timescale',
          nodeTimescaleStr,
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
          String(fhBframes),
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
          `language=${nodeLangTag}`,
          ...(params.audioWavPath || params.audioFcFallback
            ? ['-metadata:s:a:0', `handler_name=${audioHandlerName}`, '-metadata:s:a:0', `language=${nodeLangTag}`]
            : []),
          '-brand',
          cameraBrand,
          '-fflags',
          '+genpts+bitexact',
          '-flags:v',
          '+bitexact',
          '-flags:a',
          '+bitexact',
          '-shortest',
          params.outPath,
        ];

        nodeProgressState.stage = 'pass1_reencode';
        nodeProgressState.percent = Math.max(nodeProgressState.percent || 0, 12);
        nodeProgressState.message = params.stageLabel;
        await writeProgressAtomic(nodeProgressState);

        return new Promise<{ ok: boolean; statsText?: string }>((resolve) => {
          let settled = false;
          const pPre = spawn(ffmpegBin, preArgs, { env: execEnv, stdio: ['ignore', 'pipe', 'pipe'] });
          const pFh = spawn(fhBinNode, fhArgs, { env: execEnv, stdio: ['pipe', 'pipe', 'pipe'] });
          const pEnc = spawn(ffmpegBin, encArgs, { env: execEnv, stdio: ['pipe', 'ignore', 'pipe'] });

          const killAll = () => {
            try { pPre.kill('SIGKILL'); } catch {}
            try { pFh.kill('SIGKILL'); } catch {}
            try { pEnc.kill('SIGKILL'); } catch {}
          };
          const finish = (res: { ok: boolean; statsText?: string }) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            clearInterval(hb);
            killAll();
            resolve(res);
          };
          const timer = setTimeout(() => finish({ ok: false }), 420000);
          let lastPct = Math.max(nodeProgressState.percent || 12, 12);
          const hb = setInterval(() => {
            if (settled) return;
            if (lastPct < 79) {
              lastPct += 1;
              nodeProgressState.percent = lastPct;
              nodeProgressState.message = `${params.stageLabel} — C99 MCFI + PRNU...`;
              void writeProgressAtomic(nodeProgressState);
            }
          }, 1800);

          let fhStderr = '';
          let encStderr = '';
          pPre.stdout.pipe(pFh.stdin);
          pFh.stdout.pipe(pEnc.stdin);
          pFh.stdin.on('error', () => {});
          pEnc.stdin.on('error', () => {});
          pPre.stderr.on('data', () => {});
          pFh.stderr.on('data', (c: Buffer) => {
            if (fhStderr.length < 4096) fhStderr += c.toString('utf8');
          });
          pEnc.stderr.on('data', (c: Buffer) => {
            const chunk = c.toString('utf8');
            if (encStderr.length < 4096) encStderr += chunk;
            const timeM = chunk.match(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/);
            if (timeM && expectedOutDur > 0.2) {
              const sec = Number(timeM[1]) * 3600 + Number(timeM[2]) * 60 + Number(timeM[3]);
              const pct = Math.min(80, Math.max(lastPct, Math.round(10 + (sec / expectedOutDur) * 70)));
              if (pct > lastPct) {
                lastPct = pct;
                nodeProgressState.percent = pct;
                void writeProgressAtomic(nodeProgressState);
              }
            }
          });
          pPre.on('error', () => finish({ ok: false }));
          pFh.on('error', () => finish({ ok: false }));
          pEnc.on('error', () => finish({ ok: false }));
          pPre.on('close', (code) => {
            if (code !== 0 && code !== null) killAll();
          });
          pFh.on('close', (code) => {
            if (code !== 0 && code !== null) killAll();
          });
          pEnc.on('close', (code) => {
            const ok = code === 0 && fsSync.existsSync(params.outPath);
            if (!ok) {
              serverLogs.push(
                `[NODE C99 MCFI PIPE] Exit ${code}: ${(fhStderr || encStderr).replace(/\s+/g, ' ').trim().slice(0, 220)}`
              );
              finish({ ok: false });
              return;
            }
            let statsText: string | undefined;
            const jsonLine = fhStderr
              .split(/\r?\n/)
              .map((l) => l.trim())
              .reverse()
              .find((l) => l.startsWith('{') && l.endsWith('}'));
            if (jsonLine) {
              try {
                const st = JSON.parse(jsonLine) as Record<string, number>;
                statsText = `in=${st.frames_in ?? '?'} kept=${st.frames_kept ?? '?'} dup_drop=${st.dropped_dup ?? 0} blend_drop=${st.dropped_blend ?? 0} out=${st.frames_out ?? '?'}`;
              } catch {}
            }
            finish({ ok: true, statsText });
          });
        });
      };

      if (isAllInOne) {
        serverLogs.push(
          `[ALL-IN-ONE SINGLE PIPELINE V 8.0] ${canUseNodeFhPipe ? 'Native C99 MCFI + ' : ''}${pulldownDetected ? `Zero-Dup Pulldown (${effectiveFps}fps->${outFps}fps)` : `Crisp ${outFps}fps Zero-Ghosting (${srcFps || outFps}fps)`} + ${hasWarpMaps ? 'Time-Varying Zero-Crop Warp + ' : ''}Dual-Layer CMOS PRNU/Grain + Coherent Pink Room & Monotonic Air (CRF ${jobProfile.crf}, max ${maxrateK}, bf=${jobProfile.bframes})...`
        );

        const langTag = nodeLangTag;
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
          nodeTimescaleStr,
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
                nodeAacBitrate,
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
                nodeAacBitrate,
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
          ...(usesComplexV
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
        if (canUseNodeFhPipe) {
          const fhRes = await runNodePrimaryFrameHumanizerPipe({
            isAio: true,
            audioWavPath: hasAudio && preparedAioAudioOk ? pass0AudioWavPath : undefined,
            audioFcFallback: hasAudio && !preparedAioAudioOk ? aioAudioFc : undefined,
            outPath: pass1Path,
            stageLabel: 'Pass 1/2 Native C99 MCFI (Node): De-Dup/De-Ghost + PRNU + Clean Audio',
          });
          const statFh = await fs.stat(pass1Path).catch(() => null);
          if (fhRes.ok && statFh && statFh.size > 16384) {
            aioDone = true;
            sourceForSeiStrip = pass1Path;
            synthIdScrubbed = true;
            serverLogs.push(
              `✓ [PASS 1/2 NATIVE C99 MCFI (NODE)] Frame-by-frame de-dup/de-ghost selesai${fhRes.statsText ? ` (${fhRes.statsText})` : ''} — melanjutkan Pass 2 Zero-SEI Remux...`
            );
          } else {
            await fs.unlink(pass1Path).catch(() => {});
          }
        }
        if (!aioDone && hasAudio) {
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
          ...(usesComplexV
            ? ['-filter_complex', vFcNode, '-map', '[vout]']
            : ['-map', '0:v:0', '-vf', dynamicSynthIdVideoFilter]),
          '-r',
          String(outFps),
          '-fps_mode',
          'cfr',
          '-video_track_timescale',
          nodeTimescaleStr,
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
          '-metadata:s:v:0',
          `handler_name=${videoHandlerName}`,
          '-metadata:s:v:0',
          `language=${nodeLangTag}`,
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
          '-video_track_timescale',
          nodeTimescaleStr,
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
          nodeAacBitrate,
          '-ar',
          '48000',
          '-cutoff',
          '22050',
          ...cameraMetadataArgs,
          '-metadata:s:v:0',
          `handler_name=${videoHandlerName}`,
          '-metadata:s:v:0',
          `language=${nodeLangTag}`,
          '-metadata:s:a:0',
          `handler_name=${audioHandlerName}`,
          '-metadata:s:a:0',
          `language=${nodeLangTag}`,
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
        if (canUseNodeFhPipe) {
          const fhRes = await runNodePrimaryFrameHumanizerPipe({
            isAio: false,
            audioWavPath: hasAudio && preparedSafeAudioOk ? pass0AudioWavPath : undefined,
            audioFcFallback: hasAudio && !preparedSafeAudioOk ? safeAudioFc : undefined,
            outPath: pass1Path,
            stageLabel: 'Pass 1/2 Native C99 MCFI (Node Safe Mode): De-Dup/De-Ghost + PRNU',
          });
          const statFh = await fs.stat(pass1Path).catch(() => null);
          if (fhRes.ok && statFh && statFh.size > 16384) {
            sourceForSeiStrip = pass1Path;
            synthIdScrubbed = true;
            reencodeDone = true;
            serverLogs.push(
              `✓ [STEP 1/2 NATIVE C99 MCFI SAFE MODE (NODE)] Re-encoding de-dup/de-ghost selesai${fhRes.statsText ? ` (${fhRes.statsText})` : ''}.`
            );
          } else {
            await fs.unlink(pass1Path).catch(() => {});
          }
        }
        if (!reencodeDone && hasAudio) {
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
          '-video_track_timescale',
          nodeTimescaleStr,
          '-c:v',
          'libx264',
          '-preset',
          'veryfast',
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
          '-metadata:s:v:0',
          `language=${nodeLangTag}`,
          '-metadata:s:a:0',
          `handler_name=${audioHandlerName}`,
          '-metadata:s:a:0',
          `language=${nodeLangTag}`,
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
        CLOUD_ENC_THREADS,
        '-i',
        sourceForSeiStrip,
        ...(cleanerMode === 'remux_only' || (effectiveForceKeyframes && sourceForSeiStrip === effectiveInputPath)
          ? ['-avoid_negative_ts', 'make_zero']
          : []),
        ...activeStripFlags,
        '-metadata:s:v:0',
        `language=${nodeLangTag}`,
        ...(hasAudio ? ['-metadata:s:a:0', `language=${nodeLangTag}`] : []),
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
      const scoreVisualViolationsNode = (va: VisualForensicAudit): number => {
        let sc = 0;
        if (va.staticDelta >= 0 && va.staticDelta < 0.35) sc += 25;
        else if (va.staticDelta >= 0 && va.staticDelta < 0.42) sc += 15;
        if (va.lumaEntropy < 0.74) sc += 15;
        if (va.nearDupRatio >= 0.09) sc += 20;
        if (va.hasBFrames <= 0 || (va.sampledFrames >= 8 && va.bFrameCount === 0)) sc += 35;
        return sc;
      };
      if (nodeLastVisAudit && scoreVisualViolationsNode(nodeLastVisAudit) >= 15) {
        const healVPath = `${outputPath}.vheal.mp4`;
        const healNy = Math.max(3, Math.min(5, jobProfile.postNoiseY + 1));
        const healNc = 1;
        const healBframes = Math.max(3, jobProfile.bframes);
        const healAq = Math.max(Number(jobProfile.aqStrength || 1.15), 1.18).toFixed(2);
        const langTagVh = nodeLangTag;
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
              nodeTimescaleStr,
              '-c:v',
              'libx264',
              '-preset',
              'veryfast',
              '-threads',
              CLOUD_ENC_THREADS,
              '-profile:v',
              'high',
              '-level',
              '4.1',
              '-crf',
              '20',
              '-maxrate',
              maxrateK,
              '-bufsize',
              bufsizeK,
              '-bf',
              String(healBframes),
              '-pix_fmt',
              'yuv420p',
              ...keyframeInsertionFlags,
              '-x264-params',
              `ref=${jobProfile.refs}:bframes=${healBframes}:b-adapt=1:b-pyramid=normal:rc-lookahead=15:weightp=1:psy-rd=${jobProfile.psyRd}:aq-mode=3:aq-strength=${healAq}:deblock=-1,-1:trellis=0:me=hex:subme=5:no-dct-decimate=1:no-fast-pskip=1:deadzone-inter=3:deadzone-intra=3:pbratio=1.18:nal-hrd=none:force-cfr=1:open-gop=0:scenecut=40:keyint=${jobProfile.keyint}:min-keyint=${jobProfile.minKeyint}`,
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
            if (
              hVisAudit &&
              (scoreVisualViolationsNode(hVisAudit) < scoreVisualViolationsNode(nodeLastVisAudit) ||
                (scoreVisualViolationsNode(hVisAudit) <= scoreVisualViolationsNode(nodeLastVisAudit) &&
                  hVisAudit.staticDelta > nodeLastVisAudit.staticDelta))
            ) {
              await fs.rename(healVPath, outputPath);
              nodeLastVisAudit = hVisAudit;
              serverLogs.push(
                `✓ [AUTO-HEAL VISUAL CMOS (NODE)] Grain & B-frame GOP diperkuat (StaticDelta=${hVisAudit.staticDelta.toFixed(3)}, B=${hVisAudit.bFrameCount}/${hVisAudit.sampledFrames}).`
              );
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
                  ? Math.max(0.01, nodeLastPinkScale * 0.35)
                  : nodeLastPinkScale;
            const finCliff = finAud.low - finAud.hi17;
            const isMutedFin = suppressHfHissNode || finAud.low < -42.0;
            const healAir =
              finAud.hi17 > -38.5 ||
              finAud.hi14 > -38.0 ||
              finCliff < (isMutedFin ? 1.5 : -0.5) ||
              (finAud.hi17 > (isMutedFin ? -70.0 : -55.0) && finAud.hi14 < finAud.hi17 + 2.2)
                ? Math.max(0.01, nodeLastAirScale * 0.45)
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
              useAdaptiveDenoise: !suppressHfHissNode && (useAdaptiveDenoiseNode || (finAud.nf > -38.6 && (finAud.hi14 > -39.5 || finAud.low - finAud.hi14 < 14.0))),
              recenterStereo: initRecenterNode || suppressHfHissNode || finAud.midSideGap < 2.2,
              suppressHfHiss: suppressHfHissNode,
            });
            if (hCal.ok) {
              const langTagAh = nodeLangTag;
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
                    nodeAacBitrate,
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
                const curScNode = scoreAudioAuditViolationsNode(finAud, suppressHfHissNode);
                const newScNode = hAud ? scoreAudioAuditViolationsNode(hAud, suppressHfHissNode) : 999;
                const nfImprovedNode =
                  Boolean(hAud) &&
                  hAud!.silenceCnt <= finAud.silenceCnt &&
                  Math.abs(hAud!.nf - -49.0) < Math.abs(finAud.nf - -49.0);
                if (hAud && (newScNode < curScNode || (newScNode === curScNode && nfImprovedNode))) {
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

    // Neutralize any residual udta, meta, ilst, free, or non-camera ftyp brand boxes BEFORE the closed-loop final probe
    nodeProgressState.stage = 'binary_sanitize';
    nodeProgressState.percent = Math.max(nodeProgressState.percent || 0, 93);
    nodeProgressState.message = 'Eksisi box C2PA/UUID & kompaksi atom free MP4...';
    await writeProgressAtomic(nodeProgressState);

    let nodePreNeutralized = false;
    try {
      nodePreNeutralized = await neutralizeFileInPlace(outputPath);
      if (nodePreNeutralized) {
        serverLogs.push('✓ [BINARY SANITIZE (NODE)] Neutralisasi atom ftyp/udta/meta/free selesai sebelum probe akhir.');
      }
    } catch (neutErr: any) {
      serverLogs.push(`[BINARY SANITIZE (NODE)] Peringatan pre-neutralize: ${neutErr?.message || 'error'}`);
    }

    let nodeSelfHeal: CleanerProgressState['selfHeal'] = undefined;
    if (shouldRunClosedLoopProbe) {
      const loopRes = await runClosedLoopProbeAutoHeal(
        outputPath,
        'node_fallback',
        serverLogs,
        pyFallbackReason
      );
      nodeSelfHeal = loopRes.selfHeal;
      serverLogs.length = 0;
      serverLogs.push(...loopRes.logs);
    }

    let cleanedBuffer: Buffer = Buffer.alloc(0);
    let finalSizeBytes = (await fs.stat(outputPath).catch(() => outStat))?.size ?? outStat.size;
    let persisted: {
      downloadUrl: string;
      completedAt: string;
      expiresAt: string;
      ttlSeconds: number;
    };

    if (!returnBuffer && finalSizeBytes > 25 * 1024 * 1024) {
      if (!nodePreNeutralized && finalSizeBytes <= 250 * 1024 * 1024) {
        await neutralizeFileInPlace(outputPath).catch(() => {});
        finalSizeBytes = (await fs.stat(outputPath).catch(() => outStat))?.size ?? finalSizeBytes;
      }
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
      cleanedBuffer = nodePreNeutralized
        ? rawCleanedBuffer
        : neutralizeContainerMetadataInPlace(rawCleanedBuffer, cameraProfileField);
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
    nodeProgressState.selfHeal = nodeSelfHeal;
    nodeProgressState.logs = serverLogs;
    nodeProgressState.message = `Selesai 100% (${(finalSizeBytes / (1024 * 1024)).toFixed(2)} MB) • Auto-Clean server dalam 30 menit`;
    await writeProgressAtomic(nodeProgressState);

    const encodedLogs = Buffer.from(
      JSON.stringify({
        command: displayCommand,
        appliedFilter,
        jobId: activeJobId,
        synthIdScrubbed: true,
        deepMetaPurge,
        selfHeal: nodeSelfHeal,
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
  const spec = getContainerSpec(profile);
  const brand = spec.majorBrand || 'mp42';
  let videoHandlerName = spec.videoHandler || 'VideoHandler';
  let audioHandlerName = spec.audioHandler || 'SoundHandler';
  if (videoHandlerName.toLowerCase().includes('core media') && brand.toLowerCase() !== 'qt') {
    videoHandlerName = 'VideoHandler';
  }
  if (audioHandlerName.toLowerCase().includes('core media') && brand.toLowerCase() !== 'qt') {
    audioHandlerName = 'SoundHandler';
  }
  return {
    cameraBrand: brand,
    videoHandlerName,
    audioHandlerName,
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
