import { NextRequest, NextResponse } from 'next/server';
import * as fsSync from 'fs';
import * as fs from 'fs/promises';
import {
  CleanerProgressState,
  META_CLEANER_AUTO_CLEAN_MS,
  activeMetaCleanerJobs,
  buildCleanOutputFilename,
  cleanupJobArtifacts,
  getResultFilePath,
  isProcessAlive,
  readProgressSafe,
  readUploadMetaRaw,
  sanitizeJobId,
  sweepExpiredMetaCleanerFiles,
  writeProgressAtomic,
} from '@/lib/meta-cleaner-progress';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

function buildDefaultState(jobId: string, missingOnDisk = false): CleanerProgressState {
  if (missingOnDisk && !activeMetaCleanerJobs.has(jobId)) {
    return {
      jobId,
      stage: 'lost',
      missing: true,
      recoverable: true,
      message: 'Sesi worker container direset atau berpindah instance — memulihkan otomatis...',
      percent: 0,
      frame: 0,
      totalFrames: 0,
      fps: 0,
      speed: '0x',
      outTimeSec: 0,
      durationSec: 0,
      engine: 'Cloud Python/Node FFmpeg',
      logs: [],
      updatedAt: new Date(0).toISOString(),
    };
  }
  return {
    jobId,
    stage: 'queued',
    message: 'Menunggu inisialisasi worker cloud FFmpeg...',
    percent: 2,
    frame: 0,
    totalFrames: 0,
    fps: 0,
    speed: '0x',
    outTimeSec: 0,
    durationSec: 0,
    engine: 'Cloud Python/Node FFmpeg',
    logs: [],
    updatedAt: new Date().toISOString(),
  };
}

async function reconcileStateWithDisk(jobId: string, opts?: { wakeAliveWorker?: boolean }): Promise<{
  state: CleanerProgressState;
  resultReady: boolean;
  ageMs: number;
  workerAlive: boolean;
}> {
  const existingDiskState = await readProgressSafe(jobId);
  const missingOnDisk = !existingDiskState;
  let state = existingDiskState || buildDefaultState(jobId, true);
  const resultPath = getResultFilePath(jobId);
  const now = Date.now();

  // Enforce 30-minute auto-clean expiration on completed jobs
  if (state.stage === 'completed') {
    const expiresMs = state.expiresAt ? Date.parse(state.expiresAt) : NaN;
    const isExpiredByTime = Number.isFinite(expiresMs) && now >= expiresMs;
    const fileExists = fsSync.existsSync(resultPath);

    if (isExpiredByTime || state.expired || !fileExists) {
      if (fileExists || !state.expired) {
        await cleanupJobArtifacts(jobId, {
          reasonMessage:
            'Auto-Clean 5 Menit: File video input & output telah dihapus otomatis dari server.',
        });
        state = (await readProgressSafe(jobId)) || {
          ...state,
          resultReady: false,
          expired: true,
          cleanedUpAt: state.cleanedUpAt || new Date().toISOString(),
        };
      }
      return { state, resultReady: false, ageMs: 0, workerAlive: false };
    }
  }

  let resultReady = false;
  let resultSize = 0;

  try {
    if (fsSync.existsSync(resultPath)) {
      const stat = await fs.stat(resultPath);
      if (stat.size > 16384) {
        if (now - stat.mtimeMs >= META_CLEANER_AUTO_CLEAN_MS) {
          await cleanupJobArtifacts(jobId);
          state = (await readProgressSafe(jobId)) || {
            ...state,
            resultReady: false,
            expired: true,
            cleanedUpAt: new Date().toISOString(),
          };
          return { state, resultReady: false, ageMs: 0, workerAlive: false };
        }
        resultReady = true;
        resultSize = stat.size;
      }
    }
  } catch {}

  let resolvedOriginalName = state.originalFileName;
  if (!resolvedOriginalName && state.uploadId) {
    const uploadMeta = await readUploadMetaRaw(state.uploadId);
    if (uploadMeta?.filename) {
      resolvedOriginalName = uploadMeta.filename;
    }
  }
  const resolvedOutputName =
    state.outputFileName ||
    (resolvedOriginalName ? buildCleanOutputFilename(resolvedOriginalName) : undefined);

  if (resolvedOriginalName && !state.originalFileName) {
    state = {
      ...state,
      originalFileName: resolvedOriginalName,
      outputFileName: resolvedOutputName,
    };
  }

  const downloadUrlWithName = resolvedOutputName
    ? `/api/meta-cleaner/download?jobId=${encodeURIComponent(jobId)}&filename=${encodeURIComponent(resolvedOutputName)}`
    : `/api/meta-cleaner/download?jobId=${encodeURIComponent(jobId)}`;

  if (resultReady && state.stage !== 'completed') {
    const completedAt = state.completedAt || new Date().toISOString();
    const expiresAt =
      state.expiresAt || new Date(now + META_CLEANER_AUTO_CLEAN_MS).toISOString();
    state = {
      ...state,
      originalFileName: resolvedOriginalName,
      outputFileName: resolvedOutputName,
      stage: 'completed',
      missing: false,
      recoverable: false,
      percent: 100,
      resultReady: true,
      completedAt,
      expiresAt,
      ttlSeconds: Math.round(META_CLEANER_AUTO_CLEAN_MS / 1000),
      expired: false,
      outputSizeBytes: resultSize,
      downloadUrl: downloadUrlWithName,
      message: `Output siap (${(resultSize / (1024 * 1024)).toFixed(2)} MB) • Auto-Clean dalam 30 menit`,
      updatedAt: new Date().toISOString(),
    };
    await writeProgressAtomic(state);
  } else if (resultReady) {
    const existingHasFilename = Boolean(state.downloadUrl && state.downloadUrl.includes('filename='));
    state = {
      ...state,
      originalFileName: resolvedOriginalName,
      outputFileName: resolvedOutputName,
      missing: false,
      recoverable: false,
      resultReady: true,
      expired: false,
      ttlSeconds: state.ttlSeconds || Math.round(META_CLEANER_AUTO_CLEAN_MS / 1000),
      outputSizeBytes: state.outputSizeBytes || resultSize,
      downloadUrl: existingHasFilename ? state.downloadUrl : downloadUrlWithName,
    };
  }

  if (missingOnDisk && !resultReady) {
    return {
      state,
      resultReady: false,
      ageMs: activeMetaCleanerJobs.has(jobId) ? 0 : Infinity,
      workerAlive: activeMetaCleanerJobs.has(jobId),
    };
  }

  const updatedMs = Date.parse(state.updatedAt || '');
  const ageMs = Number.isFinite(updatedMs) ? Math.max(0, now - updatedMs) : 0;
  const workerAlive =
    activeMetaCleanerJobs.has(jobId) ||
    isProcessAlive(state.workerPid) ||
    isProcessAlive(state.childPid);

  const isActiveStage =
    state.stage === 'queued' ||
    state.stage === 'probing' ||
    state.stage === 'pass1_reencode' ||
    state.stage === 'pass2_remux' ||
    state.stage === 'binary_sanitize';

  if (!resultReady && isActiveStage) {
    // If Cloud Run paused the container (e.g. phone screen turned off) and the worker process is still alive,
    // keep the job alive when a resync/stream reconnects unless it genuinely exceeded 12 minutes.
    if (workerAlive && ageMs < 12 * 60_000) {
      if (opts?.wakeAliveWorker && ageMs > 15_000) {
        state = {
          ...state,
          resyncCount: (state.resyncCount || 0) + 1,
          lastResyncAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        };
        await writeProgressAtomic(state);
      }
      return { state, resultReady: false, ageMs, workerAlive };
    }

    // If the worker/ffmpeg process is actually dead on this container (OOM/crash/restart) or hung > 12m:
    const staleThresholdMs = workerAlive ? 12 * 60_000 : 25_000;
    if (ageMs > staleThresholdMs) {
      state = {
        ...state,
        stage: 'failed',
        recoverable: true,
        error: workerAlive
          ? 'Proses server melebihi batas waktu 12 menit.'
          : 'Worker FFmpeg di server terhenti (restart container / batas memori).',
        message: workerAlive
          ? 'Gagal: Proses FFmpeg melebihi batas waktu maksimal di server.'
          : 'Worker terhenti di tengah proses — siap memulihkan ulang.',
        updatedAt: new Date().toISOString(),
      };
      await writeProgressAtomic(state);
      return { state, resultReady: false, ageMs, workerAlive: false };
    }
  }

  return { state, resultReady, ageMs, workerAlive };
}

export async function GET(req: NextRequest) {
  await sweepExpiredMetaCleanerFiles();

  const url = new URL(req.url);
  const jobId = sanitizeJobId(url.searchParams.get('jobId'));
  const wantResync = url.searchParams.get('resync') === '1';
  const wantStream = url.searchParams.get('stream') === '1';

  if (!jobId) {
    return NextResponse.json({ error: 'jobId diperlukan' }, { status: 400 });
  }

  // SSE streaming keeps an active HTTP request open on Cloud Run so container CPU stays 100% unthrottled
  if (wantStream) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        let closed = false;
        let lastSentSig = '';
        let lastKeepaliveAt = Date.now();
        const streamStartedAt = Date.now();
        const maxStreamDurationMs = 180_000; // Roll over cleanly well below Cloud Run's 300s timeout
        let timer: ReturnType<typeof setInterval> | null = null;
        let polling = false;

        const closeCleanly = () => {
          if (closed) return;
          closed = true;
          if (timer) {
            clearInterval(timer);
            timer = null;
          }
          try {
            controller.close();
          } catch {}
        };

        const sendRaw = (chunk: string) => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(chunk));
          } catch {
            closeCleanly();
          }
        };

        const tick = async (firstTick = false) => {
          if (closed || polling) return;
          polling = true;
          try {
            const { state, resultReady } = await reconcileStateWithDisk(jobId, {
              wakeAliveWorker: firstTick,
            });
            if (closed) return;

            const sig = `${state.stage}:${state.percent}:${state.frame}:${state.message}:${Boolean(state.resultReady)}:${Boolean(state.expired)}:${Boolean(state.missing)}:${state.logs?.length || 0}`;
            const now = Date.now();

            if (sig !== lastSentSig || firstTick) {
              lastSentSig = sig;
              lastKeepaliveAt = now;
              sendRaw(`data: ${JSON.stringify(state)}\n\n`);
            } else if (now - lastKeepaliveAt >= 1500) {
              lastKeepaliveAt = now;
              sendRaw(`: keepalive ${now}\n\n`);
            }

            const isTerminal =
              (Boolean(resultReady) && state.stage === 'completed' && Boolean(state.downloadUrl)) ||
              state.stage === 'failed' ||
              state.stage === 'lost' ||
              Boolean(state.expired);

            if (isTerminal) {
              closeCleanly();
              return;
            }

            if (now - streamStartedAt >= maxStreamDurationMs) {
              sendRaw(`event: rollover\ndata: ${JSON.stringify({ rollover: true, jobId })}\n\n`);
              closeCleanly();
            }
          } catch {
            // Keep stream alive across transient read races
          } finally {
            polling = false;
          }
        };

        req.signal?.addEventListener('abort', closeCleanly, { once: true });
        void tick(true);
        timer = setInterval(() => {
          void tick(false);
        }, 250);
      },
      cancel() {
        // Intentional no-op: background FFmpeg job must never be killed on client disconnect/screen-off
      },
    });

    return new NextResponse(stream, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-store, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      },
    });
  }

  const { state, resultReady, ageMs, workerAlive } = await reconcileStateWithDisk(jobId, {
    wakeAliveWorker: wantResync,
  });

  if (wantResync) {
    const stalled =
      !resultReady &&
      !workerAlive &&
      state.stage !== 'completed' &&
      state.stage !== 'failed' &&
      state.stage !== 'lost' &&
      ageMs > 25_000;
    const updatedState: CleanerProgressState = {
      ...state,
      resyncCount: (state.resyncCount || 0) + 1,
      lastResyncAt: new Date().toISOString(),
      resultReady,
    };
    if (!state.missing) {
      await writeProgressAtomic(updatedState);
    }
    return NextResponse.json(
      {
        resynced: true,
        resultReady,
        workerAlive,
        stalled,
        ageMs: Number.isFinite(ageMs) ? ageMs : -1,
        state: updatedState,
      },
      {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  }

  return NextResponse.json(state, {
    status: 200,
    headers: { 'Cache-Control': 'no-store' },
  });
}

export async function POST(req: NextRequest) {
  await sweepExpiredMetaCleanerFiles();

  try {
    const body = await req.json().catch(() => ({}));
    const jobId = sanitizeJobId(body?.jobId);

    if (!jobId) {
      return NextResponse.json({ error: 'Parameter jobId tidak valid.' }, { status: 400 });
    }

    const { state, resultReady, ageMs, workerAlive } = await reconcileStateWithDisk(jobId, {
      wakeAliveWorker: true,
    });
    const stalled =
      !resultReady &&
      !workerAlive &&
      state.stage !== 'completed' &&
      state.stage !== 'failed' &&
      state.stage !== 'lost' &&
      ageMs > 25_000;

    return NextResponse.json(
      {
        resynced: true,
        resultReady,
        workerAlive,
        stalled,
        ageMs: Number.isFinite(ageMs) ? ageMs : -1,
        state,
      },
      {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || 'Gagal memeriksa status pekerjaan di server.' },
      { status: 500 }
    );
  }
}
