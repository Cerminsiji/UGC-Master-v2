import { NextRequest, NextResponse } from 'next/server';
import * as fsSync from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { collectServerStats, type ServerStatsResponse } from '@/lib/server-metrics';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const execFileAsync = promisify(execFile);
const GPU_PROBE_TIMEOUT_MS = 1500;

function isAllowedSameOrigin(req: NextRequest): boolean {
  const origin = req.headers.get('origin');
  if (!origin) return true;
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host');
  if (!host) return false;
  try {
    const parsed = new URL(origin);
    return parsed.host === host;
  } catch {
    return false;
  }
}

async function sampleGpu(): Promise<ServerStatsResponse['gpu']> {
  const hasNvidiaDev =
    fsSync.existsSync('/dev/nvidia0') || fsSync.existsSync('/dev/nvidiactl');

  if (hasNvidiaDev) {
    try {
      const { stdout } = await execFileAsync(
        'nvidia-smi',
        [
          '--query-gpu=name,utilization.gpu,memory.used,memory.total',
          '--format=csv,noheader,nounits',
        ],
        {
          timeout: GPU_PROBE_TIMEOUT_MS,
          maxBuffer: 64 * 1024,
          windowsHide: true,
        }
      );
      const firstLine = stdout.trim().split('\n')[0] || '';
      const parts = firstLine.split(',').map((s) => s.trim());
      if (parts.length >= 4) {
        const util = Number(parts[1]);
        const memUsedMb = Number(parts[2]);
        const memTotalMb = Number(parts[3]);
        return {
          available: true,
          mode: 'nvidia',
          name: parts[0].slice(0, 60) || 'NVIDIA GPU',
          utilizationPercent: Number.isFinite(util)
            ? Math.max(0, Math.min(100, Math.round(util)))
            : null,
          memoryUsedBytes: Number.isFinite(memUsedMb)
            ? Math.max(0, Math.round(memUsedMb * 1024 * 1024))
            : null,
          memoryTotalBytes: Number.isFinite(memTotalMb)
            ? Math.max(0, Math.round(memTotalMb * 1024 * 1024))
            : null,
        };
      }
    } catch {
      return {
        available: true,
        mode: 'nvidia',
        name: 'GPU NVIDIA terdeteksi (driver sibuk)',
        utilizationPercent: null,
        memoryUsedBytes: null,
        memoryTotalBytes: null,
        reason: 'nvidia-smi gagal membaca telemetri GPU saat ini.',
      };
    }
  }

  if (fsSync.existsSync('/dev/dri/renderD128')) {
    return {
      available: true,
      mode: 'drm',
      name: 'GPU Terintegrasi (DRI)',
      utilizationPercent: null,
      memoryUsedBytes: null,
      memoryTotalBytes: null,
      reason: 'Telemetri utilisasi DRI tidak tersedia tanpa driver khusus.',
    };
  }

  return {
    available: false,
    mode: 'none',
    name: 'CPU Mode (tidak ada GPU)',
    utilizationPercent: null,
    memoryUsedBytes: null,
    memoryTotalBytes: null,
    reason: 'Tidak ada perangkat GPU pada instance server ini.',
  };
}

export async function GET(req: NextRequest) {
  if (!isAllowedSameOrigin(req)) {
    return NextResponse.json(
      { success: false, error: 'Permintaan lintas origin ditolak.' },
      { status: 403 }
    );
  }

  try {
    const gpu = await sampleGpu();
    const stats = await collectServerStats(gpu);
    return NextResponse.json(
      { success: true, schemaVersion: stats.schemaVersion, stats },
      {
        status: 200,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  } catch {
    return NextResponse.json(
      { success: false, error: 'Gagal membaca metrik server.' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}
