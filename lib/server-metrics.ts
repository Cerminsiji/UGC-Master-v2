import * as fs from 'fs/promises';
import * as fsSync from 'fs';
import * as os from 'os';
import * as path from 'path';
import {
  SERVER_STATS_SCHEMA_VERSION,
  type CpuSource,
  type JobContextSnapshot,
  type MemoryContainerSource,
  type ProcessTreeMethod,
  type QuotaSource,
  type ServerStatsResponse,
  type ServerStatsWarning,
  formatBytesExact,
  formatCpuCores,
  formatPercentWithDenominator,
} from './server-metrics-format';

export {
  SERVER_STATS_SCHEMA_VERSION,
  type CpuSource,
  type JobContextSnapshot,
  type MemoryContainerSource,
  type ProcessTreeMethod,
  type QuotaSource,
  type ServerStatsResponse,
  type ServerStatsWarning,
  formatBytesExact,
  formatCpuCores,
  formatPercentWithDenominator,
};

// ---------------------------------------------------------------------------
// Pure cgroup / proc parsers (exported for deterministic fixture tests)
// ---------------------------------------------------------------------------

export function parseCgroupV2CpuMax(raw: string | null | undefined, hostCores: number): number | null {
  if (!raw || !Number.isFinite(hostCores) || hostCores <= 0) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parts = trimmed.split(/\s+/);
  if (parts.length < 2) return null;
  const [quotaStr, periodStr] = parts;
  if (quotaStr === 'max') return null;
  const quota = Number(quotaStr);
  const period = Number(periodStr);
  if (!Number.isFinite(quota) || !Number.isFinite(period) || quota <= 0 || period <= 0) {
    return null;
  }
  const eff = quota / period;
  if (!Number.isFinite(eff) || eff <= 0) return null;
  return Number(Math.min(hostCores * 2, eff).toFixed(2));
}

export function parseCgroupV1CpuQuota(
  quotaRaw: string | null | undefined,
  periodRaw: string | null | undefined,
  hostCores: number
): number | null {
  if (!quotaRaw || !periodRaw || !Number.isFinite(hostCores) || hostCores <= 0) return null;
  const quota = Number(quotaRaw.trim());
  const period = Number(periodRaw.trim());
  if (!Number.isFinite(quota) || !Number.isFinite(period) || quota <= 0 || period <= 0) {
    return null;
  }
  const eff = quota / period;
  if (!Number.isFinite(eff) || eff <= 0) return null;
  return Number(Math.min(hostCores * 2, eff).toFixed(2));
}

export function parseCgroupV2CpuStat(raw: string | null | undefined): {
  usageUsec: number;
  nrThrottled: number | null;
  throttledUsec: number | null;
} | null {
  if (!raw) return null;
  const usageMatch = raw.match(/^\s*usage_usec\s+(\d+)\s*$/m);
  if (!usageMatch) return null;
  const usageUsec = Number(usageMatch[1]);
  if (!Number.isFinite(usageUsec) || usageUsec < 0) return null;

  const nrMatch = raw.match(/^\s*nr_throttled\s+(\d+)\s*$/m);
  const thMatch = raw.match(/^\s*throttled_usec\s+(\d+)\s*$/m);
  const nrThrottled = nrMatch ? Number(nrMatch[1]) : null;
  const throttledUsec = thMatch ? Number(thMatch[1]) : null;

  return {
    usageUsec,
    nrThrottled: nrThrottled !== null && Number.isFinite(nrThrottled) ? nrThrottled : null,
    throttledUsec:
      throttledUsec !== null && Number.isFinite(throttledUsec) ? throttledUsec : null,
  };
}

export function parseCgroupV1CpuStat(raw: string | null | undefined): {
  nrThrottled: number | null;
  throttledUsec: number | null;
} {
  if (!raw) return { nrThrottled: null, throttledUsec: null };
  const nrMatch = raw.match(/^\s*nr_throttled\s+(\d+)\s*$/m);
  const thMatch = raw.match(/^\s*throttled_time\s+(\d+)\s*$/m);
  const nr = nrMatch ? Number(nrMatch[1]) : null;
  // cgroup v1 throttled_time is in nanoseconds
  const thNs = thMatch ? Number(thMatch[1]) : null;
  return {
    nrThrottled: nr !== null && Number.isFinite(nr) ? nr : null,
    throttledUsec: thNs !== null && Number.isFinite(thNs) ? Math.round(thNs / 1000) : null,
  };
}

export function parseCgroupV1CpuAcctUsageUsec(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const ns = Number(raw.trim());
  if (!Number.isFinite(ns) || ns < 0) return null;
  return Math.round(ns / 1000);
}

export function computeCpuFromDelta(
  prevUsageUsec: number,
  currUsageUsec: number,
  elapsedMs: number,
  quotaCores: number | null,
  hostCores: number
): {
  usedCores: number;
  percentOfQuota: number | null;
  percentOfHost: number | null;
} | null {
  if (
    !Number.isFinite(prevUsageUsec) ||
    !Number.isFinite(currUsageUsec) ||
    !Number.isFinite(elapsedMs) ||
    prevUsageUsec < 0 ||
    currUsageUsec < prevUsageUsec ||
    elapsedMs < 100
  ) {
    return null;
  }

  const deltaUsec = currUsageUsec - prevUsageUsec;
  const elapsedUsec = elapsedMs * 1000;
  const rawCores = deltaUsec / elapsedUsec;
  if (!Number.isFinite(rawCores) || rawCores < 0) return null;

  const safeHostCores = Number.isFinite(hostCores) && hostCores > 0 ? hostCores : 0;
  const usedCores = Number(Math.max(0, rawCores).toFixed(2));
  const percentOfQuota =
    quotaCores !== null && Number.isFinite(quotaCores) && quotaCores > 0
      ? Number(Math.max(0, Math.min(100, (rawCores / quotaCores) * 100)).toFixed(1))
      : null;
  const percentOfHost =
    safeHostCores > 0
      ? Number(Math.max(0, Math.min(100, (rawCores / safeHostCores) * 100)).toFixed(1))
      : null;

  return { usedCores, percentOfQuota, percentOfHost };
}

export function parseCgroupMemoryValue(
  raw: string | null | undefined,
  opts?: { treatUnlimitedAsNull?: boolean; hostTotalBytes?: number }
): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed === 'max') return null;
  const val = Number(trimmed);
  if (!Number.isFinite(val) || val < 0) return null;
  if (opts?.treatUnlimitedAsNull) {
    // cgroup v1 reports ~2^63 when no limit is configured
    const maxSentinel = opts.hostTotalBytes ? opts.hostTotalBytes * 1.15 : 2 ** 50;
    if (val <= 0 || val >= maxSentinel) return null;
  }
  return Math.round(val);
}

export function parseProcStatusRssBytes(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const m = raw.match(/^\s*VmRSS:\s+(\d+)\s+kB\s*$/m);
  if (!m) return null;
  const kb = Number(m[1]);
  if (!Number.isFinite(kb) || kb < 0) return null;
  return kb * 1024;
}

export function parseProcSmapsRollupPssBytes(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const m = raw.match(/^\s*Pss:\s+(\d+)\s+kB\s*$/m);
  if (!m) return null;
  const kb = Number(m[1]);
  if (!Number.isFinite(kb) || kb < 0) return null;
  return kb * 1024;
}

export function parseProcStatPpid(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const closeIdx = raw.lastIndexOf(')');
  if (closeIdx === -1) return null;
  const after = raw.slice(closeIdx + 1).trim();
  const fields = after.split(/\s+/);
  // fields[0] = state, fields[1] = ppid
  if (fields.length < 2) return null;
  const ppid = Number(fields[1]);
  return Number.isInteger(ppid) && ppid >= 0 ? ppid : null;
}

export interface ProcReader {
  listPids(): number[];
  readChildren?(pid: number): number[] | null;
  readStat(pid: number): string | null;
  readStatus(pid: number): string | null;
  readSmapsRollup(pid: number): string | null;
}

function createNodeProcReader(): ProcReader {
  return {
    listPids() {
      try {
        return fsSync
          .readdirSync('/proc')
          .filter((name) => /^\d+$/.test(name))
          .map((n) => Number(n))
          .filter((n) => Number.isInteger(n) && n > 0);
      } catch {
        return [];
      }
    },
    readChildren(pid: number) {
      try {
        const taskDir = `/proc/${pid}/task`;
        const tids = fsSync.readdirSync(taskDir).filter((t) => /^\d+$/.test(t));
        const kids = new Set<number>();
        for (const tid of tids) {
          try {
            const raw = fsSync.readFileSync(`${taskDir}/${tid}/children`, 'utf8').trim();
            if (!raw) continue;
            for (const token of raw.split(/\s+/)) {
              const kid = Number(token);
              if (Number.isInteger(kid) && kid > 0) kids.add(kid);
            }
          } catch {
            // thread exited during read
          }
        }
        return Array.from(kids);
      } catch {
        return null;
      }
    },
    readStat(pid: number) {
      try {
        return fsSync.readFileSync(`/proc/${pid}/stat`, 'utf8');
      } catch {
        return null;
      }
    },
    readStatus(pid: number) {
      try {
        return fsSync.readFileSync(`/proc/${pid}/status`, 'utf8');
      } catch {
        return null;
      }
    },
    readSmapsRollup(pid: number) {
      try {
        return fsSync.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8');
      } catch {
        return null;
      }
    },
  };
}

export function walkProcessTreeMemory(
  rootPids: number[],
  reader: ProcReader = createNodeProcReader()
): {
  totalBytes: number | null;
  method: ProcessTreeMethod;
  processCount: number | null;
  skippedCount: number;
  reason?: string;
} {
  const validRoots = Array.from(
    new Set(rootPids.filter((p) => Number.isInteger(p) && p > 0))
  );
  if (validRoots.length === 0) {
    return {
      totalBytes: null,
      method: 'unavailable',
      processCount: null,
      skippedCount: 0,
      reason: 'PID akar proses tidak tersedia.',
    };
  }

  // BFS via task/*/children first; fall back to scanning /proc/*/stat PPIDs if unavailable
  const visited = new Set<number>(validRoots);
  const queue: number[] = [...validRoots];
  let ppidMap: Map<number, number[]> | null = null;

  const ensurePpidMap = () => {
    if (ppidMap) return ppidMap;
    ppidMap = new Map<number, number[]>();
    const allPids = reader.listPids();
    for (const pid of allPids) {
      const stat = reader.readStat(pid);
      const ppid = parseProcStatPpid(stat);
      if (ppid !== null && ppid > 0) {
        const list = ppidMap.get(ppid);
        if (list) list.push(pid);
        else ppidMap.set(ppid, [pid]);
      }
    }
    return ppidMap;
  };

  while (queue.length > 0 && visited.size < 256) {
    const pid = queue.shift()!;
    let children = reader.readChildren ? reader.readChildren(pid) : null;
    if (children === null) {
      children = ensurePpidMap().get(pid) || [];
    }
    for (const kid of children) {
      if (!visited.has(kid)) {
        visited.add(kid);
        queue.push(kid);
      }
    }
  }

  let pssSum = 0;
  let pssCount = 0;
  let rssSum = 0;
  let rssCount = 0;
  let skippedCount = 0;

  for (const pid of visited) {
    const pss = parseProcSmapsRollupPssBytes(reader.readSmapsRollup(pid));
    if (pss !== null) {
      pssSum += pss;
      pssCount += 1;
      continue;
    }
    const rss = parseProcStatusRssBytes(reader.readStatus(pid));
    if (rss !== null) {
      rssSum += rss;
      rssCount += 1;
    } else {
      skippedCount += 1;
    }
  }

  // Prefer PSS only if EVERY readable process in the tree exposed PSS (avoid mixing PSS + RSS silently)
  if (pssCount > 0 && rssCount === 0) {
    return {
      totalBytes: pssSum,
      method: 'pss',
      processCount: pssCount,
      skippedCount,
    };
  }

  if (pssCount > 0 && rssCount > 0) {
    // Re-read PSS PIDs via RSS so all entries share a consistent unit
    let unifiedRss = rssSum;
    let unifiedCount = rssCount;
    for (const pid of visited) {
      const pss = parseProcSmapsRollupPssBytes(reader.readSmapsRollup(pid));
      if (pss !== null) {
        const rss = parseProcStatusRssBytes(reader.readStatus(pid));
        if (rss !== null) {
          unifiedRss += rss;
          unifiedCount += 1;
        } else {
          unifiedRss += pss;
          unifiedCount += 1;
        }
      }
    }
    return {
      totalBytes: unifiedRss,
      method: 'rss',
      processCount: unifiedCount,
      skippedCount,
    };
  }

  if (rssCount > 0) {
    return {
      totalBytes: rssSum,
      method: 'rss',
      processCount: rssCount,
      skippedCount,
    };
  }

  return {
    totalBytes: null,
    method: 'unavailable',
    processCount: null,
    skippedCount,
    reason: 'Tidak dapat membaca memori process tree dari /proc.',
  };
}

// ---------------------------------------------------------------------------
// Job Peak Tracker (strictly isolated per jobId; resets cleanly per job)
// ---------------------------------------------------------------------------

export interface JobPeakRecord {
  jobId: string;
  idShort: string;
  startedAt: string;
  finishedAt: string | null;
  peakCpuCores: number | null;
  peakPercentOfQuota: number | null;
  peakCgroupMemoryBytes: number | null;
  peakProcessTreeBytes: number | null;
  peakTempBytes: number | null;
  peakStage: string | null;
  baselineThrottleEvents: number | null;
  baselineThrottleMs: number | null;
  throttleDeltaEvents: number | null;
  throttleDeltaMs: number | null;
  sampleCount: number;
}

export class JobPeakTracker {
  private records = new Map<string, JobPeakRecord>();
  private lastJobId: string | null = null;
  private readonly maxRecords = 8;

  private anonymizeJobId(jobId: string): string {
    const clean = jobId.replace(/[^a-zA-Z0-9_-]/g, '');
    if (!clean) return 'job';
    return clean.length > 8 ? `job_${clean.slice(-6)}` : `job_${clean}`;
  }

  public recordSample(input: {
    jobId: string;
    stage: string | null;
    startedAt?: string | null;
    finishedAt?: string | null;
    cpuCores: number | null;
    percentOfQuota: number | null;
    cgroupMemoryBytes: number | null;
    processTreeBytes: number | null;
    tempBytes: number | null;
    throttleEvents: number | null;
    throttleMs: number | null;
    nowIso?: string;
  }): JobPeakRecord {
    const nowIso = input.nowIso || new Date().toISOString();
    let rec = this.records.get(input.jobId);
    if (!rec) {
      rec = {
        jobId: input.jobId,
        idShort: this.anonymizeJobId(input.jobId),
        startedAt: input.startedAt || nowIso,
        finishedAt: input.finishedAt || null,
        peakCpuCores: null,
        peakPercentOfQuota: null,
        peakCgroupMemoryBytes: null,
        peakProcessTreeBytes: null,
        peakTempBytes: null,
        peakStage: null,
        baselineThrottleEvents: input.throttleEvents,
        baselineThrottleMs: input.throttleMs,
        throttleDeltaEvents: input.throttleEvents !== null ? 0 : null,
        throttleDeltaMs: input.throttleMs !== null ? 0 : null,
        sampleCount: 0,
      };
      this.records.set(input.jobId, rec);
      // Prune oldest records safely
      while (this.records.size > this.maxRecords) {
        const oldestKey = this.records.keys().next().value;
        if (oldestKey && oldestKey !== input.jobId) {
          this.records.delete(oldestKey);
        } else {
          break;
        }
      }
    }

    this.lastJobId = input.jobId;
    rec.sampleCount += 1;
    if (input.finishedAt && !rec.finishedAt) {
      rec.finishedAt = input.finishedAt;
    }

    if (input.cpuCores !== null && Number.isFinite(input.cpuCores)) {
      if (rec.peakCpuCores === null || input.cpuCores > rec.peakCpuCores) {
        rec.peakCpuCores = input.cpuCores;
        if (input.stage) rec.peakStage = input.stage;
      }
    }
    if (input.percentOfQuota !== null && Number.isFinite(input.percentOfQuota)) {
      if (rec.peakPercentOfQuota === null || input.percentOfQuota > rec.peakPercentOfQuota) {
        rec.peakPercentOfQuota = input.percentOfQuota;
      }
    }
    if (input.cgroupMemoryBytes !== null && Number.isFinite(input.cgroupMemoryBytes)) {
      if (rec.peakCgroupMemoryBytes === null || input.cgroupMemoryBytes > rec.peakCgroupMemoryBytes) {
        rec.peakCgroupMemoryBytes = input.cgroupMemoryBytes;
      }
    }
    if (input.processTreeBytes !== null && Number.isFinite(input.processTreeBytes)) {
      if (rec.peakProcessTreeBytes === null || input.processTreeBytes > rec.peakProcessTreeBytes) {
        rec.peakProcessTreeBytes = input.processTreeBytes;
      }
    }
    if (input.tempBytes !== null && Number.isFinite(input.tempBytes)) {
      if (rec.peakTempBytes === null || input.tempBytes > rec.peakTempBytes) {
        rec.peakTempBytes = input.tempBytes;
      }
    }

    if (input.throttleEvents !== null && rec.baselineThrottleEvents !== null) {
      rec.throttleDeltaEvents = Math.max(0, input.throttleEvents - rec.baselineThrottleEvents);
    }
    if (input.throttleMs !== null && rec.baselineThrottleMs !== null) {
      rec.throttleDeltaMs = Math.max(0, input.throttleMs - rec.baselineThrottleMs);
    }

    return rec;
  }

  public get(jobId: string | null | undefined): JobPeakRecord | null {
    if (!jobId) return null;
    return this.records.get(jobId) || null;
  }

  public getLast(): JobPeakRecord | null {
    if (!this.lastJobId) return null;
    return this.records.get(this.lastJobId) || null;
  }

  public reset(jobId?: string): void {
    if (jobId) {
      this.records.delete(jobId);
      if (this.lastJobId === jobId) this.lastJobId = null;
    } else {
      this.records.clear();
      this.lastJobId = null;
    }
  }
}

// ---------------------------------------------------------------------------
// Runtime read-only collector helpers
// ---------------------------------------------------------------------------

function readTextSafe(filePath: string): string | null {
  try {
    return fsSync.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}

function readCpuQuota(): { quotaCores: number | null; quotaSource: QuotaSource } {
  const hostCores = Math.max(1, os.cpus().length);
  const v2Max = readTextSafe('/sys/fs/cgroup/cpu.max');
  const parsedV2 = parseCgroupV2CpuMax(v2Max, hostCores);
  if (parsedV2 !== null) {
    return { quotaCores: parsedV2, quotaSource: 'cgroup-v2' };
  }

  const v1Quota = readTextSafe('/sys/fs/cgroup/cpu/cpu.cfs_quota_us');
  const v1Period = readTextSafe('/sys/fs/cgroup/cpu/cpu.cfs_period_us');
  const parsedV1 = parseCgroupV1CpuQuota(v1Quota, v1Period, hostCores);
  if (parsedV1 !== null) {
    return { quotaCores: parsedV1, quotaSource: 'cgroup-v1' };
  }

  return { quotaCores: null, quotaSource: 'unavailable' };
}

interface CpuCounterSnapshot {
  source: 'cgroup-v2' | 'cgroup-v1' | 'os-ticks';
  usageUsec: number;
  idleUsec?: number;
  ts: number;
}

const ACTIVE_STAGES = new Set([
  'queued',
  'probing',
  'pass1_reencode',
  'pass2_remux',
  'binary_sanitize',
]);

interface RawJobProgressSummary {
  jobId: string;
  stage: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  completedAt: string | null;
  durationSec: number | null;
  workerPid: number | null;
  childPid: number | null;
  preset: string | null;
  isActive: boolean;
  isQueued: boolean;
}

async function readSafeMetaCleanerJobs(): Promise<{
  available: boolean;
  activeCount: number;
  queuedCount: number;
  selected: RawJobProgressSummary | null;
  extraPids: number[];
}> {
  const tmpDir = path.resolve(os.tmpdir());
  const globalJobs = (globalThis as typeof globalThis & { __metaCleanerActiveJobs?: Set<string> })
    .__metaCleanerActiveJobs;
  const inMemoryActiveCount = globalJobs ? globalJobs.size : 0;

  let entries: fsSync.Dirent[];
  try {
    entries = await fs.readdir(tmpDir, { withFileTypes: true });
  } catch {
    return {
      available: false,
      activeCount: inMemoryActiveCount,
      queuedCount: 0,
      selected: null,
      extraPids: [],
    };
  }

  const jobs: RawJobProgressSummary[] = [];
  for (const entry of entries) {
    if (
      !entry.isFile() ||
      entry.isSymbolicLink() ||
      !entry.name.startsWith('metacleaner_progress_') ||
      !entry.name.endsWith('.json')
    ) {
      continue;
    }
    const fullPath = path.resolve(tmpDir, path.basename(entry.name));
    if (!fullPath.startsWith(tmpDir + path.sep)) continue;
    try {
      const lstat = await fs.lstat(fullPath);
      if (!lstat.isFile() || lstat.isSymbolicLink() || lstat.size > 512 * 1024) continue;
      const raw = await fs.readFile(fullPath, 'utf8');
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const jobId = typeof parsed.jobId === 'string' ? parsed.jobId : '';
      if (!jobId) continue;
      const stage = typeof parsed.stage === 'string' ? parsed.stage : null;
      const expired = Boolean(parsed.expired);
      const isQueued = stage === 'queued' && !expired;
      const isActive = Boolean(stage && ACTIVE_STAGES.has(stage) && !expired);
      const durationSec =
        typeof parsed.durationSec === 'number' && Number.isFinite(parsed.durationSec) && parsed.durationSec > 0
          ? Number(parsed.durationSec.toFixed(1))
          : null;
      const workerPid =
        typeof parsed.workerPid === 'number' && Number.isInteger(parsed.workerPid) && parsed.workerPid > 0
          ? parsed.workerPid
          : null;
      const childPid =
        typeof parsed.childPid === 'number' && Number.isInteger(parsed.childPid) && parsed.childPid > 0
          ? parsed.childPid
          : null;
      const selfHeal =
        parsed.selfHeal && typeof parsed.selfHeal === 'object'
          ? (parsed.selfHeal as Record<string, unknown>)
          : null;
      const preset =
        selfHeal && typeof selfHeal.cameraProfile === 'string'
          ? selfHeal.cameraProfile
          : null;

      jobs.push({
        jobId,
        stage,
        createdAt: typeof parsed.createdAt === 'string' ? parsed.createdAt : null,
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : null,
        completedAt: typeof parsed.completedAt === 'string' ? parsed.completedAt : null,
        durationSec,
        workerPid,
        childPid,
        preset,
        isActive,
        isQueued,
      });
    } catch {
      // File may have been rotated/deleted mid-read
    }
  }

  jobs.sort((a, b) => {
    const tA = Date.parse(a.updatedAt || a.createdAt || '') || 0;
    const tB = Date.parse(b.updatedAt || b.createdAt || '') || 0;
    return tB - tA;
  });

  const activeJobs = jobs.filter((j) => j.isActive);
  const queuedCount = jobs.filter((j) => j.isQueued).length;
  const activeCount = Math.max(activeJobs.length, inMemoryActiveCount);
  const selected = activeJobs[0] || jobs[0] || null;
  const extraPids = activeJobs
    .flatMap((j) => [j.workerPid, j.childPid])
    .filter((p): p is number => typeof p === 'number' && p > 0);

  return { available: true, activeCount, queuedCount, selected, extraPids };
}

async function measureEntrySizeSafe(targetPath: string, depth = 0): Promise<number> {
  if (depth > 3) return 0;
  try {
    const st = await fs.lstat(targetPath);
    if (st.isSymbolicLink()) return 0;
    if (st.isFile()) return st.size;
    if (!st.isDirectory()) return 0;
    const children = await fs.readdir(targetPath);
    let total = 0;
    for (const child of children) {
      total += await measureEntrySizeSafe(path.join(targetPath, child), depth + 1);
    }
    return total;
  } catch {
    return 0;
  }
}

async function measureMetaCleanerTempBytes(): Promise<number | null> {
  const tmpDir = path.resolve(os.tmpdir());
  try {
    const entries = await fs.readdir(tmpDir, { withFileTypes: true });
    let total = 0;
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (
        entry.name.startsWith('metacleaner_') ||
        (entry.isDirectory() && entry.name.startsWith('tmp'))
      ) {
        const fullPath = path.resolve(tmpDir, path.basename(entry.name));
        if (!fullPath.startsWith(tmpDir + path.sep)) continue;
        if (entry.name.startsWith('tmp') && !entry.name.startsWith('metacleaner_')) {
          const children = await fs.readdir(fullPath).catch(() => []);
          const isCleanerDir = children.some(
            (c) =>
              c === 'pre_scrambled_input.mp4' ||
              c === 'pass1_reencoded.mp4' ||
              c === 'pass2_remuxed.mp4' ||
              c === 'output_clean.mp4'
          );
          if (!isCleanerDir) continue;
        }
        total += await measureEntrySizeSafe(fullPath);
      }
    }
    return total;
  } catch {
    return null;
  }
}

async function sampleDiskMount(): Promise<{
  mount: {
    id: string;
    label: string;
    usedBytes: number;
    capacityBytes: number;
    availableBytes: number;
  } | null;
  reason?: string;
}> {
  const tmpDir = os.tmpdir();
  try {
    const st = await fs.statfs(tmpDir);
    const bsize = Number(st.bsize);
    const totalBytes = Number(st.blocks) * bsize;
    const availBytes = Number(st.bavail ?? st.bfree) * bsize;
    if (!Number.isFinite(totalBytes) || totalBytes <= 0 || !Number.isFinite(availBytes)) {
      return { mount: null, reason: 'Kapasitas temp filesystem tidak terbaca.' };
    }
    const safeAvail = Math.max(0, Math.min(totalBytes, availBytes));
    const usedBytes = Math.max(0, totalBytes - safeAvail);
    return {
      mount: {
        id: 'tmpdir',
        label: 'Direktori temp job',
        usedBytes: Math.round(usedBytes),
        capacityBytes: Math.round(totalBytes),
        availableBytes: Math.round(safeAvail),
      },
    };
  } catch {
    return { mount: null, reason: 'Filesystem temp tidak dapat diukur (statfs gagal).' };
  }
}

// Module-level state (persists inside warm server instance)
const globalForMetrics = globalThis as typeof globalThis & {
  __mcPrevCpuCounter?: CpuCounterSnapshot | null;
  __mcJobPeakTracker?: JobPeakTracker;
  __mcLastStats?: { data: ServerStatsResponse; expiresAt: number } | null;
  __mcSamplerTimer?: ReturnType<typeof setInterval> | null;
};

const jobPeakTracker =
  globalForMetrics.__mcJobPeakTracker ?? (globalForMetrics.__mcJobPeakTracker = new JobPeakTracker());

function sampleCpuWithDelta(): ServerStatsResponse['cpu'] {
  const cpus = os.cpus();
  const hostCores = Math.max(1, cpus.length);
  const { quotaCores, quotaSource } = readCpuQuota();
  const load = os.loadavg();
  const loadAverage = {
    oneMinute: Number.isFinite(load[0]) ? Number(load[0].toFixed(2)) : null,
    fiveMinutes: Number.isFinite(load[1]) ? Number(load[1].toFixed(2)) : null,
    fifteenMinutes: Number.isFinite(load[2]) ? Number(load[2].toFixed(2)) : null,
  };
  const now = Date.now();

  // 1. Prefer cgroup v2 cpu.stat
  const v2Raw = readTextSafe('/sys/fs/cgroup/cpu.stat');
  const v2Parsed = parseCgroupV2CpuStat(v2Raw);
  if (v2Parsed) {
    const prev = globalForMetrics.__mcPrevCpuCounter;
    globalForMetrics.__mcPrevCpuCounter = {
      source: 'cgroup-v2',
      usageUsec: v2Parsed.usageUsec,
      ts: now,
    };
    const delta =
      prev && prev.source === 'cgroup-v2'
        ? computeCpuFromDelta(prev.usageUsec, v2Parsed.usageUsec, now - prev.ts, quotaCores, hostCores)
        : null;

    return {
      usedCores: delta ? delta.usedCores : null,
      quotaCores,
      quotaSource,
      percentOfQuota: delta ? delta.percentOfQuota : null,
      hostCores,
      percentOfHost: delta ? delta.percentOfHost : null,
      loadAverage,
      throttling: {
        available: v2Parsed.nrThrottled !== null || v2Parsed.throttledUsec !== null,
        events: v2Parsed.nrThrottled,
        throttledMs:
          v2Parsed.throttledUsec !== null ? Math.round(v2Parsed.throttledUsec / 1000) : null,
        jobDeltaEvents: null,
        jobDeltaThrottledMs: null,
        ...(v2Parsed.nrThrottled === null && v2Parsed.throttledUsec === null
          ? { reason: 'Field throttling tidak tersedia pada cpu.stat.' }
          : {}),
      },
      source: 'cgroup-v2',
      ...(delta ? {} : { reason: 'Menunggu sampel kedua untuk menghitung delta CPU.' }),
    };
  }

  // 2. Fallback: cgroup v1 cpuacct.usage + cpu.stat
  const v1AcctRaw = readTextSafe('/sys/fs/cgroup/cpuacct/cpuacct.usage');
  const v1UsageUsec = parseCgroupV1CpuAcctUsageUsec(v1AcctRaw);
  if (v1UsageUsec !== null) {
    const v1Stat = parseCgroupV1CpuStat(readTextSafe('/sys/fs/cgroup/cpu/cpu.stat'));
    const prev = globalForMetrics.__mcPrevCpuCounter;
    globalForMetrics.__mcPrevCpuCounter = {
      source: 'cgroup-v1',
      usageUsec: v1UsageUsec,
      ts: now,
    };
    const delta =
      prev && prev.source === 'cgroup-v1'
        ? computeCpuFromDelta(prev.usageUsec, v1UsageUsec, now - prev.ts, quotaCores, hostCores)
        : null;

    return {
      usedCores: delta ? delta.usedCores : null,
      quotaCores,
      quotaSource,
      percentOfQuota: delta ? delta.percentOfQuota : null,
      hostCores,
      percentOfHost: delta ? delta.percentOfHost : null,
      loadAverage,
      throttling: {
        available: v1Stat.nrThrottled !== null || v1Stat.throttledUsec !== null,
        events: v1Stat.nrThrottled,
        throttledMs: v1Stat.throttledUsec !== null ? Math.round(v1Stat.throttledUsec / 1000) : null,
        jobDeltaEvents: null,
        jobDeltaThrottledMs: null,
        ...(v1Stat.nrThrottled === null && v1Stat.throttledUsec === null
          ? { reason: 'Stat throttling cgroup v1 tidak tersedia.' }
          : {}),
      },
      source: 'cgroup-v1',
      ...(delta ? {} : { reason: 'Menunggu sampel kedua untuk menghitung delta CPU.' }),
    };
  }

  // 3. Fallback: host OS CPU ticks delta (converted to host cores & % host; quota only if readable)
  let totalMs = 0;
  let idleMs = 0;
  for (const cpu of cpus) {
    idleMs += cpu.times.idle;
    totalMs += cpu.times.user + cpu.times.nice + cpu.times.sys + cpu.times.idle + cpu.times.irq;
  }
  const activeUsec = Math.max(0, (totalMs - idleMs) * 1000);
  const prev = globalForMetrics.__mcPrevCpuCounter;
  globalForMetrics.__mcPrevCpuCounter = {
    source: 'os-ticks',
    usageUsec: activeUsec,
    idleUsec: idleMs * 1000,
    ts: now,
  };
  const delta =
    prev && prev.source === 'os-ticks'
      ? computeCpuFromDelta(prev.usageUsec, activeUsec, now - prev.ts, quotaCores, hostCores)
      : null;

  return {
    usedCores: delta ? delta.usedCores : null,
    quotaCores,
    quotaSource,
    percentOfQuota: delta ? delta.percentOfQuota : null,
    hostCores,
    percentOfHost: delta ? delta.percentOfHost : null,
    loadAverage,
    throttling: {
      available: false,
      events: null,
      throttledMs: null,
      jobDeltaEvents: null,
      jobDeltaThrottledMs: null,
      reason: 'cgroup cpu.stat tidak tersedia di lingkungan ini.',
    },
    source: cpus.length > 0 ? 'os-ticks' : 'unavailable',
    ...(delta
      ? {}
      : {
          reason:
            cpus.length > 0
              ? 'Menunggu sampel kedua untuk menghitung delta CPU.'
              : 'Informasi CPU tidak tersedia.',
        }),
  };
}

function sampleMemoryWithProcessTree(extraRootPids: number[]): ServerStatsResponse['memory'] {
  const hostTotal = os.totalmem();
  const hostFree = os.freemem();
  const mainProcessRssBytes = process.memoryUsage().rss;

  let cgroupUsedBytes: number | null = null;
  let cgroupLimitBytes: number | null = null;
  let cgroupPeakBytes: number | null = null;
  let cgroupSource: MemoryContainerSource = 'unavailable';
  let cgroupReason: string | undefined;

  const v2Cur = parseCgroupMemoryValue(readTextSafe('/sys/fs/cgroup/memory.current'));
  const v2Max = parseCgroupMemoryValue(readTextSafe('/sys/fs/cgroup/memory.max'), {
    treatUnlimitedAsNull: true,
    hostTotalBytes: hostTotal,
  });
  const v2Peak = parseCgroupMemoryValue(readTextSafe('/sys/fs/cgroup/memory.peak'));

  if (v2Cur !== null) {
    cgroupUsedBytes = v2Cur;
    cgroupLimitBytes = v2Max;
    cgroupPeakBytes = v2Peak;
    cgroupSource = 'cgroup-v2';
    if (v2Max === null) {
      cgroupReason = 'Limit memory.max tidak dibatasi (max) atau tidak tersedia.';
    }
  } else {
    const v1Cur = parseCgroupMemoryValue(
      readTextSafe('/sys/fs/cgroup/memory/memory.usage_in_bytes')
    );
    const v1Max = parseCgroupMemoryValue(
      readTextSafe('/sys/fs/cgroup/memory/memory.limit_in_bytes'),
      { treatUnlimitedAsNull: true, hostTotalBytes: hostTotal }
    );
    const v1Peak = parseCgroupMemoryValue(
      readTextSafe('/sys/fs/cgroup/memory/memory.max_usage_in_bytes')
    );
    if (v1Cur !== null) {
      cgroupUsedBytes = v1Cur;
      cgroupLimitBytes = v1Max;
      cgroupPeakBytes = v1Peak;
      cgroupSource = 'cgroup-v1';
      if (v1Max === null) {
        cgroupReason = 'Limit memory.limit_in_bytes tidak dibatasi atau tidak tersedia.';
      }
    } else if (hostTotal > 0 && Number.isFinite(hostFree)) {
      cgroupUsedBytes = Math.max(0, hostTotal - hostFree);
      cgroupLimitBytes = hostTotal;
      cgroupPeakBytes = null;
      cgroupSource = 'host-os';
      cgroupReason = 'cgroup tidak tersedia; menampilkan memori host OS.';
    } else {
      cgroupReason = 'Sumber memori cgroup dan host OS tidak tersedia.';
    }
  }

  const cgroupAvailableBytes =
    cgroupUsedBytes !== null && cgroupLimitBytes !== null
      ? Math.max(0, cgroupLimitBytes - cgroupUsedBytes)
      : null;
  const percentOfLimit =
    cgroupUsedBytes !== null && cgroupLimitBytes !== null && cgroupLimitBytes > 0
      ? Number(Math.max(0, Math.min(100, (cgroupUsedBytes / cgroupLimitBytes) * 100)).toFixed(1))
      : null;

  const tree = walkProcessTreeMemory([process.pid, ...extraRootPids]);
  const sourceLabel =
    tree.method !== 'unavailable' ? `${cgroupSource}+proc-${tree.method}` : cgroupSource;

  return {
    cgroupUsedBytes,
    cgroupLimitBytes,
    cgroupPeakBytes,
    cgroupAvailableBytes,
    percentOfLimit,
    cgroupSource,
    ...(cgroupReason ? { cgroupReason } : {}),
    processTreeBytes: tree.totalBytes,
    processTreeMethod: tree.method,
    processTreeCount: tree.processCount,
    ...(tree.reason ? { processTreeReason: tree.reason } : {}),
    mainProcessRssBytes,
    source: sourceLabel,
  };
}

function buildWarnings(
  cpu: ServerStatsResponse['cpu'],
  memory: ServerStatsResponse['memory'],
  temp: ServerStatsResponse['temp']
): ServerStatsWarning[] {
  const warnings: ServerStatsWarning[] = [];
  if (cpu.percentOfQuota !== null) {
    if (cpu.percentOfQuota >= 92) {
      warnings.push({
        code: 'cpu_near_quota',
        severity: 'critical',
        message: `CPU sangat tinggi (${cpu.percentOfQuota.toFixed(1)}%).`,
      });
    } else if (cpu.percentOfQuota >= 80) {
      warnings.push({
        code: 'cpu_near_quota',
        severity: 'warning',
        message: `CPU tinggi (${cpu.percentOfQuota.toFixed(1)}%).`,
      });
    }
  }
  if (
    cpu.throttling.jobDeltaEvents !== null &&
    cpu.throttling.jobDeltaEvents > 0
  ) {
    warnings.push({
      code: 'cpu_throttled',
      severity: 'warning',
      message: `CPU throttling bertambah +${cpu.throttling.jobDeltaEvents} event (${cpu.throttling.jobDeltaThrottledMs ?? 0} ms) pada job ini.`,
    });
  }
  if (memory.percentOfLimit !== null) {
    if (memory.percentOfLimit >= 90) {
      warnings.push({
        code: 'memory_near_limit',
        severity: 'critical',
        message: `RAM sangat tinggi (${memory.percentOfLimit.toFixed(1)}%).`,
      });
    } else if (memory.percentOfLimit >= 80) {
      warnings.push({
        code: 'memory_near_limit',
        severity: 'warning',
        message: `RAM cukup tinggi (${memory.percentOfLimit.toFixed(1)}%).`,
      });
    }
  }
  if (temp.availablePercent !== null && temp.availablePercent <= 15) {
    warnings.push({
      code: 'temp_near_capacity',
      severity: temp.availablePercent <= 5 ? 'critical' : 'warning',
      message: `Ruang temp menipis (sisa ${temp.availablePercent.toFixed(1)}% tersedia).`,
    });
  }
  return warnings;
}

export async function collectServerStats(
  gpu: ServerStatsResponse['gpu'],
  opts?: { forceFresh?: boolean; cacheTtlMs?: number }
): Promise<ServerStatsResponse> {
  const now = Date.now();
  const cached = globalForMetrics.__mcLastStats;
  if (!opts?.forceFresh && cached && now < cached.expiresAt) {
    return cached.data;
  }

  const [jobInfo, diskResult, jobTempBytes] = await Promise.all([
    readSafeMetaCleanerJobs(),
    sampleDiskMount(),
    measureMetaCleanerTempBytes(),
  ]);

  const cpu = sampleCpuWithDelta();
  const memory = sampleMemoryWithProcessTree(jobInfo.extraPids);

  const selected = jobInfo.selected;
  let peakRec: JobPeakRecord | null = null;
  if (selected) {
    peakRec = jobPeakTracker.recordSample({
      jobId: selected.jobId,
      stage: selected.stage,
      startedAt: selected.createdAt,
      finishedAt: selected.completedAt,
      cpuCores: cpu.usedCores,
      percentOfQuota: cpu.percentOfQuota,
      cgroupMemoryBytes: memory.cgroupUsedBytes,
      processTreeBytes: memory.processTreeBytes,
      tempBytes: jobTempBytes,
      throttleEvents: cpu.throttling.events,
      throttleMs: cpu.throttling.throttledMs,
    });
    cpu.throttling.jobDeltaEvents = peakRec.throttleDeltaEvents;
    cpu.throttling.jobDeltaThrottledMs = peakRec.throttleDeltaMs;
  }

  const elapsedSec =
    selected?.createdAt
      ? (() => {
          const start = Date.parse(selected.createdAt);
          const end = selected.completedAt ? Date.parse(selected.completedAt) : now;
          if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
          return Number(((end - start) / 1000).toFixed(1));
        })()
      : null;

  const currentJob: JobContextSnapshot | null = selected
    ? {
        idShort: peakRec?.idShort || `job_${selected.jobId.slice(-6)}`,
        status: selected.isActive ? 'active' : 'last',
        stage: selected.stage,
        startedAt: peakRec?.startedAt || selected.createdAt,
        finishedAt: selected.completedAt,
        elapsedSec,
        durationSeconds: selected.durationSec,
        width: null,
        height: null,
        fps: null,
        preset: selected.preset,
        peakCpuCores: peakRec?.peakCpuCores ?? null,
        peakPercentOfQuota: peakRec?.peakPercentOfQuota ?? null,
        peakCgroupMemoryBytes: peakRec?.peakCgroupMemoryBytes ?? null,
        peakProcessTreeBytes: peakRec?.peakProcessTreeBytes ?? null,
        peakTempBytes: peakRec?.peakTempBytes ?? null,
        peakStage: peakRec?.peakStage ?? null,
        throttleDeltaEvents: peakRec?.throttleDeltaEvents ?? null,
        throttleDeltaMs: peakRec?.throttleDeltaMs ?? null,
        sampleCount: peakRec?.sampleCount ?? 0,
      }
    : null;

  const mount = diskResult.mount;
  const availablePercent =
    mount && mount.capacityBytes > 0
      ? Number(Math.max(0, Math.min(100, (mount.availableBytes / mount.capacityBytes) * 100)).toFixed(1))
      : null;

  const temp: ServerStatsResponse['temp'] = {
    usedBytes: mount ? mount.usedBytes : null,
    capacityBytes: mount ? mount.capacityBytes : null,
    availableBytes: mount ? mount.availableBytes : null,
    availablePercent,
    jobCurrentBytes: jobTempBytes,
    jobPeakBytes: peakRec?.peakTempBytes ?? null,
    mountLabel: mount ? mount.label : 'Tidak tersedia',
    source: mount ? 'statfs' : 'unavailable',
    ...(diskResult.reason ? { reason: diskResult.reason } : {}),
    mounts: mount ? [mount] : [],
  };

  const warnings = buildWarnings(cpu, memory, temp);
  const cpuBarDenominator: 'quota' | 'host' | 'none' =
    cpu.percentOfQuota !== null
      ? 'quota'
      : cpu.percentOfHost !== null
      ? 'host'
      : 'none';

  const dataStatus: 'live' | 'stale' | 'unavailable' =
    cpu.source === 'unavailable' && memory.cgroupSource === 'unavailable'
      ? 'unavailable'
      : 'live';

  const response: ServerStatsResponse = {
    schemaVersion: SERVER_STATS_SCHEMA_VERSION,
    sampledAt: new Date(now).toISOString(),
    dataStatus,
    cpu,
    memory,
    temp,
    gpu,
    job: {
      available: jobInfo.available,
      activeCount: jobInfo.activeCount,
      queuedCount: jobInfo.queuedCount,
      currentJob,
      ...(jobInfo.available ? {} : { reason: 'Direktori progres job tidak dapat dibaca.' }),
    },
    warnings,
    definitions: {
      cpuBarDenominator,
      cpuExplanation:
        cpu.quotaCores !== null
          ? `Bar CPU dihitung terhadap kapasitas ${cpu.quotaCores} vCPU (${cpu.quotaSource}). Persen host dihitung terhadap ${cpu.hostCores} core.`
          : `Kapasitas cgroup tidak tersedia di server ini; bar CPU dihitung terhadap ${cpu.hostCores} core host.`,
      memoryExplanation:
        memory.processTreeMethod === 'pss'
          ? 'RAM container & PSS process tree adalah sudut pandang berbeda yang saling tumpang tindih (tidak dijumlahkan).'
          : memory.processTreeMethod === 'rss'
          ? 'RAM container & RSS process tree (proses utama + proses anak) saling tumpang tindih; RSS bisa menghitung shared library lebih dari sekali.'
          : 'Process tree /proc tidak tersedia; RAM proses utama ditampilkan terpisah tanpa menggantikan total process tree.',
      tempExplanation:
        'Temp diukur dari kapasitas filesystem os.tmpdir() serta ukuran file sementara MetaCleaner (tanpa mengikuti symlink).',
    },
  };

  // Start lightweight 2s peak sampler only while at least one job is active
  if (jobInfo.activeCount > 0 && !globalForMetrics.__mcSamplerTimer) {
    const timer = setInterval(() => {
      void collectServerStats(gpu, { forceFresh: true, cacheTtlMs: 1500 }).then((latest) => {
        if (latest.job.activeCount <= 0 && globalForMetrics.__mcSamplerTimer) {
          clearInterval(globalForMetrics.__mcSamplerTimer);
          globalForMetrics.__mcSamplerTimer = null;
        }
      });
    }, 2000);
    if (typeof timer.unref === 'function') timer.unref();
    globalForMetrics.__mcSamplerTimer = timer;
  }

  const ttl =
    opts?.cacheTtlMs ??
    (cpu.usedCores === null ? 500 : jobInfo.activeCount > 0 ? 2000 : 8000);
  globalForMetrics.__mcLastStats = { data: response, expiresAt: now + ttl };
  return response;
}
