export const SERVER_STATS_SCHEMA_VERSION = 1;

export type CpuSource = 'cgroup-v2' | 'cgroup-v1' | 'os-ticks' | 'unavailable';
export type QuotaSource = 'cgroup-v2' | 'cgroup-v1' | 'unavailable';
export type MemoryContainerSource = 'cgroup-v2' | 'cgroup-v1' | 'host-os' | 'unavailable';
export type ProcessTreeMethod = 'pss' | 'rss' | 'unavailable';

export interface ServerStatsWarning {
  code:
    | 'cpu_near_quota'
    | 'cpu_throttled'
    | 'memory_near_limit'
    | 'temp_near_capacity';
  severity: 'warning' | 'critical';
  message: string;
}

export interface JobContextSnapshot {
  idShort: string;
  status: 'active' | 'last';
  stage: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  elapsedSec: number | null;
  durationSeconds: number | null;
  width: number | null;
  height: number | null;
  fps: number | null;
  preset: string | null;
  peakCpuCores: number | null;
  peakPercentOfQuota: number | null;
  peakCgroupMemoryBytes: number | null;
  peakProcessTreeBytes: number | null;
  peakTempBytes: number | null;
  peakStage: string | null;
  throttleDeltaEvents: number | null;
  throttleDeltaMs: number | null;
  sampleCount: number;
}

export interface ServerStatsResponse {
  schemaVersion: 1;
  sampledAt: string;
  dataStatus: 'live' | 'stale' | 'unavailable';
  cpu: {
    usedCores: number | null;
    quotaCores: number | null;
    quotaSource: QuotaSource;
    percentOfQuota: number | null;
    hostCores: number;
    percentOfHost: number | null;
    loadAverage: {
      oneMinute: number | null;
      fiveMinutes: number | null;
      fifteenMinutes: number | null;
    };
    throttling: {
      available: boolean;
      events: number | null;
      throttledMs: number | null;
      jobDeltaEvents: number | null;
      jobDeltaThrottledMs: number | null;
      reason?: string;
    };
    source: CpuSource;
    reason?: string;
  };
  memory: {
    cgroupUsedBytes: number | null;
    cgroupLimitBytes: number | null;
    cgroupPeakBytes: number | null;
    cgroupAvailableBytes: number | null;
    percentOfLimit: number | null;
    cgroupSource: MemoryContainerSource;
    cgroupReason?: string;
    processTreeBytes: number | null;
    processTreeMethod: ProcessTreeMethod;
    processTreeCount: number | null;
    processTreeReason?: string;
    mainProcessRssBytes: number;
    source: string;
  };
  temp: {
    usedBytes: number | null;
    capacityBytes: number | null;
    availableBytes: number | null;
    availablePercent: number | null;
    jobCurrentBytes: number | null;
    jobPeakBytes: number | null;
    mountLabel: string;
    source: 'statfs' | 'unavailable';
    reason?: string;
    mounts: Array<{
      id: string;
      label: string;
      usedBytes: number;
      capacityBytes: number;
      availableBytes: number;
    }>;
  };
  gpu: {
    available: boolean;
    mode: 'nvidia' | 'drm' | 'none';
    name: string;
    utilizationPercent: number | null;
    memoryUsedBytes: number | null;
    memoryTotalBytes: number | null;
    reason?: string;
  };
  job: {
    available: boolean;
    activeCount: number;
    queuedCount: number;
    currentJob: JobContextSnapshot | null;
    reason?: string;
  };
  warnings: ServerStatsWarning[];
  definitions: {
    cpuBarDenominator: 'quota' | 'host' | 'none';
    cpuExplanation: string;
    memoryExplanation: string;
    tempExplanation: string;
  };
}

export function formatBytesExact(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return 'Tidak tersedia';
  }
  const kb = 1024;
  const mb = kb * 1024;
  const gb = mb * 1024;
  if (bytes < kb) return `${Math.round(bytes)} B`;
  if (bytes < mb) return `${(bytes / kb).toFixed(1)} KB`;
  if (bytes < gb) {
    const val = bytes / mb;
    return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} MB`;
  }
  return `${(bytes / gb).toFixed(2)} GB`;
}

export function formatPercentWithDenominator(
  value: number | null | undefined,
  denominator: 'kuota' | 'host' | 'limit' | 'tersedia',
  decimals = 1
): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) {
    return 'Tidak tersedia';
  }
  const clamped = Math.min(100, Math.max(0, value));
  return `${clamped.toFixed(decimals)}% ${denominator}`;
}

export function formatCpuCores(cores: number | null | undefined): string {
  if (cores === null || cores === undefined || !Number.isFinite(cores) || cores < 0) {
    return 'Tidak tersedia';
  }
  return `${cores.toFixed(2)} core`;
}
