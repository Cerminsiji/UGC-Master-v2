'use client';

import React, { useEffect, useState, useRef } from 'react';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Cpu,
  HardDrive,
  Info,
  MemoryStick,
  Monitor,
  RefreshCw,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import type { ServerStatsResponse } from '@/lib/server-metrics-format';
import {
  formatBytesExact,
  formatCpuCores,
  formatPercentWithDenominator,
} from '@/lib/server-metrics-format';

const POLL_INTERVAL_MS = 15000;
const MIN_VISIBILITY_REFETCH_MS = 10000;
const MAX_BACKOFF_MS = 120000;
const STALE_AFTER_MS = 45000;

function formatCompactBytesShort(bytes: number | null): string {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return '—';
  const mb = 1024 * 1024;
  const gb = mb * 1024;
  if (bytes < mb) return `${Math.max(1, Math.round(bytes / 1024))}K`;
  if (bytes < gb) {
    const v = bytes / mb;
    return `${v >= 100 ? v.toFixed(0) : v.toFixed(1)}M`;
  }
  return `${(bytes / gb).toFixed(1)}G`;
}

function getLevelColor(pct: number | null): {
  text: string;
  bar: string;
  icon: string;
} {
  if (pct === null || !Number.isFinite(pct)) {
    return {
      text: 'text-slate-400',
      bar: 'bg-slate-600/60',
      icon: 'text-slate-500',
    };
  }
  if (pct >= 90) {
    return {
      text: 'text-rose-300',
      bar: 'bg-rose-400',
      icon: 'text-rose-400',
    };
  }
  if (pct >= 75) {
    return {
      text: 'text-amber-300',
      bar: 'bg-amber-400',
      icon: 'text-amber-400',
    };
  }
  return {
    text: 'text-emerald-300',
    bar: 'bg-emerald-400',
    icon: 'text-emerald-400',
  };
}

function getCpuBarMetric(stats: ServerStatsResponse | null): {
  pct: number | null;
  denominator: 'kuota' | 'host' | null;
} {
  if (!stats) return { pct: null, denominator: null };
  if (stats.cpu.percentOfQuota !== null) {
    return { pct: stats.cpu.percentOfQuota, denominator: 'kuota' };
  }
  if (stats.cpu.percentOfHost !== null) {
    return { pct: stats.cpu.percentOfHost, denominator: 'host' };
  }
  return { pct: null, denominator: null };
}

function formatStageLabel(stage: string | null): string {
  if (!stage) return 'Tidak tersedia';
  switch (stage) {
    case 'queued':
      return 'antre';
    case 'probing':
      return 'probe';
    case 'pass1_reencode':
      return 'encode';
    case 'pass2_remux':
      return 'remux';
    case 'binary_sanitize':
      return 'sanitize';
    case 'completed':
      return 'selesai';
    case 'failed':
      return 'gagal';
    case 'lost':
      return 'terhenti';
    default:
      return stage;
  }
}

export const ServerResourceBar: React.FC = () => {
  const [stats, setStats] = useState<ServerStatsResponse | null>(null);
  const [error, setError] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [showDefinitions, setShowDefinitions] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [isRateLimited, setIsRateLimited] = useState(false);
  const [isStale, setIsStale] = useState(false);

  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const inFlightRef = useRef(false);
  const lastFetchAtRef = useRef(0);
  const backoffMsRef = useRef(0);
  const timerRef = useRef<number | null>(null);

  const parseRetryAfterMs = (res: Response): number | null => {
    const raw = res.headers.get('retry-after');
    if (!raw) return null;
    const sec = Number(raw);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.min(MAX_BACKOFF_MS, Math.round(sec * 1000));
    }
    return null;
  };

  const fetchStats = async (manual = false): Promise<'ok' | 'rate_limited' | 'error' | 'skipped'> => {
    if (inFlightRef.current) return 'skipped';
    inFlightRef.current = true;
    lastFetchAtRef.current = Date.now();
    if (manual) setIsRefreshing(true);
    try {
      const res = await fetch('/api/meta-cleaner/server-stats', {
        cache: 'no-store',
      });
      if (res.status === 429) {
        const retryAfter = parseRetryAfterMs(res);
        backoffMsRef.current =
          retryAfter ??
          Math.min(MAX_BACKOFF_MS, Math.max(30000, backoffMsRef.current * 2 || 30000));
        setIsRateLimited(true);
        setError(true);
        return 'rate_limited';
      }
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        if (/rate\s*exceeded|too\s*many\s*requests/i.test(text)) {
          backoffMsRef.current = Math.min(
            MAX_BACKOFF_MS,
            Math.max(30000, backoffMsRef.current * 2 || 30000)
          );
          setIsRateLimited(true);
          setError(true);
          return 'rate_limited';
        }
        throw new Error('status');
      }
      const data = (await res.json()) as { success?: boolean; stats?: ServerStatsResponse };
      if (data.success && data.stats && data.stats.schemaVersion === 1) {
        setStats(data.stats);
        setError(false);
        setIsRateLimited(false);
        setIsStale(false);
        backoffMsRef.current = 0;
        return 'ok';
      }
      backoffMsRef.current = Math.min(
        MAX_BACKOFF_MS,
        Math.max(POLL_INTERVAL_MS * 2, backoffMsRef.current * 2 || POLL_INTERVAL_MS * 2)
      );
      setError(true);
      return 'error';
    } catch {
      backoffMsRef.current = Math.min(
        MAX_BACKOFF_MS,
        Math.max(POLL_INTERVAL_MS * 2, backoffMsRef.current * 2 || POLL_INTERVAL_MS * 2)
      );
      setError(true);
      return 'error';
    } finally {
      inFlightRef.current = false;
      if (manual) setIsRefreshing(false);
    }
  };

  useEffect(() => {
    let active = true;

    const clearTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const scheduleNext = (delayMs: number) => {
      clearTimer();
      if (!active) return;
      timerRef.current = window.setTimeout(() => {
        void runCycle();
      }, delayMs);
    };

    const runCycle = async () => {
      if (!active) return;
      if (document.visibilityState === 'hidden') {
        scheduleNext(POLL_INTERVAL_MS);
        return;
      }
      await fetchStats(false);
      if (!active) return;
      scheduleNext(backoffMsRef.current > 0 ? backoffMsRef.current : POLL_INTERVAL_MS);
    };

    void runCycle();

    const staleTimer = window.setInterval(() => {
      if (lastFetchAtRef.current > 0 && Date.now() - lastFetchAtRef.current > STALE_AFTER_MS) {
        setIsStale(true);
      }
    }, 10000);

    const handleVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      const elapsed = Date.now() - lastFetchAtRef.current;
      const requiredGap = backoffMsRef.current > 0 ? backoffMsRef.current : MIN_VISIBILITY_REFETCH_MS;
      if (elapsed >= requiredGap) {
        clearTimer();
        void runCycle();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      active = false;
      clearTimer();
      window.clearInterval(staleTimer);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [isOpen]);

  const cpuBar = getCpuBarMetric(stats);
  const memPct = stats?.memory.percentOfLimit ?? null;
  const tempUsedPct =
    stats?.temp.availablePercent !== null && stats?.temp.availablePercent !== undefined
      ? Number(Math.max(0, Math.min(100, 100 - stats.temp.availablePercent)).toFixed(1))
      : null;
  const gpuPct = stats?.gpu.utilizationPercent ?? null;

  const cpuStyle = getLevelColor(cpuBar.pct);
  const memStyle = getLevelColor(memPct);
  const diskStyle = getLevelColor(tempUsedPct);
  const gpuStyle = stats?.gpu.available ? getLevelColor(gpuPct) : getLevelColor(null);

  const dataBadge =
    !stats && error
      ? { label: 'Tidak tersedia', cls: 'text-rose-300 bg-rose-500/15 border-rose-500/30' }
      : isRateLimited
      ? { label: 'Jeda', cls: 'text-amber-200 bg-amber-500/15 border-amber-500/30' }
      : !stats || stats.dataStatus === 'unavailable'
      ? { label: 'Memuat', cls: 'text-slate-300 bg-slate-700/40 border-white/10' }
      : isStale || error
      ? { label: 'Stale', cls: 'text-amber-200 bg-amber-500/15 border-amber-500/30' }
      : { label: 'Live', cls: 'text-emerald-300 bg-emerald-500/15 border-emerald-500/30' };

  const compactCpuText = (() => {
    if (!stats) return error ? '—' : '…';
    if (cpuBar.pct !== null && cpuBar.denominator) {
      return cpuBar.denominator === 'host'
        ? `${Math.round(cpuBar.pct)}% host`
        : `${Math.round(cpuBar.pct)}%`;
    }
    if (stats.cpu.usedCores !== null) return `${stats.cpu.usedCores.toFixed(2)}c`;
    return 'N/A';
  })();

  const compactMemText = (() => {
    if (!stats) return error ? '—' : '…';
    if (memPct !== null) return `${Math.round(memPct)}%`;
    if (stats.memory.cgroupUsedBytes !== null) {
      return formatCompactBytesShort(stats.memory.cgroupUsedBytes);
    }
    return 'N/A';
  })();

  const compactTempText = (() => {
    if (!stats) return error ? '—' : '…';
    if (stats.temp.jobCurrentBytes !== null && stats.temp.jobCurrentBytes > 0) {
      return formatCompactBytesShort(stats.temp.jobCurrentBytes);
    }
    if (stats.temp.usedBytes !== null) {
      return formatCompactBytesShort(stats.temp.usedBytes);
    }
    return 'N/A';
  })();

  const jobCtx = stats?.job.currentJob ?? null;

  return (
    <div ref={wrapperRef} className="relative shrink-0">
      <button
        type="button"
        onClick={() => setIsOpen((v) => !v)}
        aria-expanded={isOpen}
        aria-label="Ringkasan beban server MetaCleaner (CPU dengan denominator, RAM container/process tree, temp, GPU)"
        className="flex items-center gap-2.5 sm:gap-3 bg-[#101625] hover:bg-[#141c2e] border border-[#1e293f] hover:border-[#2a3956] rounded-xl px-2.5 py-1.5 transition-colors cursor-pointer max-w-full overflow-x-auto custom-scrollbar"
      >
        {/* CPU with explicit denominator */}
        <div className="flex items-center gap-1.5 shrink-0">
          <Cpu className={`w-3.5 h-3.5 ${cpuStyle.icon}`} />
          <div className="flex flex-col leading-none">
            <div className="flex items-baseline gap-1 font-mono tabular-nums text-[11px] whitespace-nowrap">
              <span className="text-[10px] font-sans font-semibold text-slate-400">CPU</span>
              <span className={`font-semibold ${cpuStyle.text}`}>{compactCpuText}</span>
            </div>
            <div className="w-12 h-1 rounded-full bg-slate-800 overflow-hidden mt-1">
              <div
                className={`h-full rounded-full transition-all duration-500 ${cpuStyle.bar}`}
                style={{ width: `${cpuBar.pct ?? 0}%` }}
              />
            </div>
          </div>
        </div>

        <div className="w-px h-5 bg-[#1e293f] shrink-0" />

        {/* RAM container limit */}
        <div className="flex items-center gap-1.5 shrink-0">
          <MemoryStick className={`w-3.5 h-3.5 ${memStyle.icon}`} />
          <div className="flex flex-col leading-none">
            <div className="flex items-baseline gap-1 font-mono tabular-nums text-[11px] whitespace-nowrap">
              <span className="text-[10px] font-sans font-semibold text-slate-400">RAM</span>
              <span className={`font-semibold ${memStyle.text}`}>{compactMemText}</span>
            </div>
            <div className="w-12 h-1 rounded-full bg-slate-800 overflow-hidden mt-1">
              <div
                className={`h-full rounded-full transition-all duration-500 ${memStyle.bar}`}
                style={{ width: `${memPct ?? 0}%` }}
              />
            </div>
          </div>
        </div>

        <div className="w-px h-5 bg-[#1e293f] shrink-0" />

        {/* Temp exact compact bytes */}
        <div className="flex items-center gap-1.5 shrink-0">
          <HardDrive className={`w-3.5 h-3.5 ${diskStyle.icon}`} />
          <div className="flex flex-col leading-none">
            <div className="flex items-baseline gap-1 font-mono tabular-nums text-[11px] whitespace-nowrap">
              <span className="text-[10px] font-sans font-semibold text-slate-400">TMP</span>
              <span className={`font-semibold ${diskStyle.text}`}>{compactTempText}</span>
            </div>
            <div className="w-10 h-1 rounded-full bg-slate-800 overflow-hidden mt-1">
              <div
                className={`h-full rounded-full transition-all duration-500 ${diskStyle.bar}`}
                style={{ width: `${tempUsedPct ?? 0}%` }}
              />
            </div>
          </div>
        </div>

        <div className="w-px h-5 bg-[#1e293f] shrink-0" />

        {/* VGA / GPU */}
        <div className="flex items-center gap-1.5 shrink-0">
          <Monitor className={`w-3.5 h-3.5 ${gpuStyle.icon}`} />
          <div className="flex flex-col leading-none">
            <div className="flex items-baseline gap-1 font-mono tabular-nums text-[11px] whitespace-nowrap">
              <span className="text-[10px] font-sans font-semibold text-slate-400">GPU</span>
              <span className={`font-semibold ${gpuStyle.text}`}>
                {!stats
                  ? error
                    ? '—'
                    : '…'
                  : stats.gpu.utilizationPercent !== null
                  ? `${stats.gpu.utilizationPercent}%`
                  : stats.gpu.available
                  ? 'Aktif'
                  : 'CPU'}
              </span>
            </div>
            <div className="w-8 h-1 rounded-full bg-slate-800 overflow-hidden mt-1">
              <div
                className={`h-full rounded-full transition-all duration-500 ${gpuStyle.bar}`}
                style={{ width: `${gpuPct ?? 0}%` }}
              />
            </div>
          </div>
        </div>
      </button>

      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ opacity: 0, y: 6, scale: 0.98 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 4, scale: 0.98 }}
            transition={{ duration: 0.16, ease: 'easeOut' }}
            className="absolute left-0 sm:left-auto sm:right-0 mt-2 w-[calc(100vw-2rem)] max-w-[23rem] sm:w-[24rem] rounded-2xl bg-[#0c1220]/98 backdrop-blur-xl border border-[#22304d] shadow-2xl shadow-black/60 p-3.5 z-50 text-xs max-h-[80vh] overflow-y-auto custom-scrollbar"
          >
            {/* Header */}
            <div className="flex items-start justify-between gap-2 pb-2.5 mb-2.5 border-b border-white/[0.06]">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-slate-100 font-semibold text-xs truncate">
                    Beban Server MetaCleaner
                  </span>
                  <span
                    className={`text-[10px] font-semibold px-1.5 py-0.5 rounded border shrink-0 ${dataBadge.cls}`}
                  >
                    {dataBadge.label}
                  </span>
                </div>
                <div className="text-[11px] text-slate-400 mt-0.5 tabular-nums">
                  {isRateLimited
                    ? 'Terbatas sementara — jeda otomatis'
                    : stats
                    ? `Diperbarui ${new Date(stats.sampledAt).toLocaleTimeString('id-ID')}`
                    : error
                    ? 'Koneksi metrik terganggu'
                    : 'Membaca sumber daya…'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void fetchStats(true)}
                className="p-1.5 rounded-lg bg-[#121a2d] hover:bg-[#19243d] border border-[#22304d] text-slate-300 hover:text-white transition-colors cursor-pointer shrink-0"
                title="Segarkan metrik sekarang"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {stats ? (
              <div className="space-y-3">
                {/* Warnings */}
                {stats.warnings.length > 0 && (
                  <div className="space-y-1.5">
                    {stats.warnings.map((w) => (
                      <div
                        key={w.code}
                        className={`flex items-start gap-2 rounded-xl px-2.5 py-2 border text-[11px] leading-snug ${
                          w.severity === 'critical'
                            ? 'bg-rose-500/10 border-rose-500/30 text-rose-200'
                            : 'bg-amber-500/10 border-amber-500/30 text-amber-200'
                        }`}
                      >
                        <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
                        <span>{w.message}</span>
                      </div>
                    ))}
                  </div>
                )}

                {/* CPU Section */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-slate-200 font-medium shrink-0">
                      <Cpu className={`w-3.5 h-3.5 ${cpuStyle.icon}`} />
                      CPU
                    </span>
                    <span className={`font-mono tabular-nums font-semibold text-right ${cpuStyle.text}`}>
                      {stats.cpu.usedCores !== null
                        ? formatCpuCores(stats.cpu.usedCores)
                        : stats.cpu.reason
                        ? 'Menunggu delta'
                        : 'Tidak tersedia'}
                    </span>
                  </div>

                  <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono tabular-nums text-slate-300">
                    <span>
                      {stats.cpu.percentOfQuota !== null
                        ? `${Math.min(100, Math.max(0, stats.cpu.percentOfQuota)).toFixed(1)}% terpakai`
                        : 'Kapasitas tidak tersedia'}
                    </span>
                    <span className="text-slate-600">·</span>
                    <span>
                      {stats.cpu.percentOfHost !== null
                        ? formatPercentWithDenominator(stats.cpu.percentOfHost, 'host')
                        : 'Host N/A'}
                    </span>
                  </div>

                  <div className="w-full h-1.5 rounded-full bg-slate-800/90 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${cpuStyle.bar}`}
                      style={{ width: `${cpuBar.pct ?? 0}%` }}
                    />
                  </div>
                  <div className="text-[11px] text-slate-400 font-mono tabular-nums leading-snug">
                    {stats.cpu.quotaCores !== null
                      ? `Kapasitas ${stats.cpu.quotaCores} vCPU`
                      : 'Kapasitas tidak tersedia'}{' '}
                    · Host {stats.cpu.hostCores} core · Bar:{' '}
                    {cpuBar.denominator === 'kuota'
                      ? '% kapasitas'
                      : cpuBar.denominator === 'host'
                      ? '% host'
                      : 'N/A'}
                  </div>
                  <div className="text-[11px] text-slate-400 font-mono tabular-nums leading-snug">
                    Load 1/5/15m:{' '}
                    {stats.cpu.loadAverage.oneMinute !== null
                      ? `${stats.cpu.loadAverage.oneMinute} / ${stats.cpu.loadAverage.fiveMinutes ?? '—'} / ${stats.cpu.loadAverage.fifteenMinutes ?? '—'}`
                      : 'Tidak tersedia'}
                  </div>
                  <div className="text-[11px] text-slate-400 font-mono tabular-nums leading-snug">
                    Throttling:{' '}
                    {stats.cpu.throttling.available
                      ? `${stats.cpu.throttling.events ?? 0} event · ${stats.cpu.throttling.throttledMs ?? 0} ms${
                          stats.cpu.throttling.jobDeltaEvents !== null
                            ? ` (job +${stats.cpu.throttling.jobDeltaEvents} / +${stats.cpu.throttling.jobDeltaThrottledMs ?? 0} ms)`
                            : ''
                        }`
                      : `Tidak tersedia`}
                  </div>
                </div>

                {/* RAM Section (Container vs Process Tree vs Main Process separated!) */}
                <div className="space-y-1 pt-2 border-t border-white/[0.06]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-slate-200 font-medium shrink-0">
                      <MemoryStick className={`w-3.5 h-3.5 ${memStyle.icon}`} />
                      {stats.memory.cgroupSource === 'host-os'
                        ? 'RAM Host OS'
                        : 'RAM Container'}
                    </span>
                    <span className={`font-mono tabular-nums font-semibold text-right ${memStyle.text}`}>
                      {stats.memory.cgroupUsedBytes !== null
                        ? `${formatBytesExact(stats.memory.cgroupUsedBytes)} / ${formatBytesExact(stats.memory.cgroupLimitBytes)}`
                        : 'Tidak tersedia'}
                    </span>
                  </div>
                  <div className="w-full h-1.5 rounded-full bg-slate-800/90 overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${memStyle.bar}`}
                      style={{ width: `${memPct ?? 0}%` }}
                    />
                  </div>
                  <div className="text-[11px] text-slate-400 font-mono tabular-nums leading-snug">
                    {stats.memory.percentOfLimit !== null
                      ? `${Math.min(100, Math.max(0, stats.memory.percentOfLimit)).toFixed(1)}% terpakai`
                      : 'Kapasitas tidak tersedia'}{' '}
                    · Sisa: {formatBytesExact(stats.memory.cgroupAvailableBytes)}
                  </div>
                  <div className="text-[11px] text-slate-400 font-mono tabular-nums leading-snug">
                    Peak cgroup:{' '}
                    {stats.memory.cgroupPeakBytes !== null
                      ? formatBytesExact(stats.memory.cgroupPeakBytes)
                      : jobCtx?.peakCgroupMemoryBytes !== null && jobCtx?.peakCgroupMemoryBytes !== undefined
                      ? `${formatBytesExact(jobCtx.peakCgroupMemoryBytes)} (job)`
                      : 'Tidak tersedia'}
                  </div>
                  <div className="text-[11px] text-slate-300 font-mono tabular-nums leading-snug">
                    Process tree ({stats.memory.processTreeMethod === 'unavailable' ? 'N/A' : stats.memory.processTreeMethod.toUpperCase()}):{' '}
                    {stats.memory.processTreeBytes !== null
                      ? `${formatBytesExact(stats.memory.processTreeBytes)}${stats.memory.processTreeCount ? ` (${stats.memory.processTreeCount} proc)` : ''}`
                      : 'Tidak tersedia'}
                  </div>
                  <div className="text-[11px] text-slate-400 font-mono tabular-nums leading-snug">
                    Proses utama (RSS): {formatBytesExact(stats.memory.mainProcessRssBytes)}
                  </div>
                </div>

                {/* Temp Storage Section */}
                <div className="space-y-1 pt-2 border-t border-white/[0.06]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-slate-200 font-medium shrink-0">
                      <HardDrive className={`w-3.5 h-3.5 ${diskStyle.icon}`} />
                      Temp / Disk
                    </span>
                    <span className={`font-mono tabular-nums font-semibold text-right ${diskStyle.text}`}>
                      {stats.temp.usedBytes !== null
                        ? `${formatBytesExact(stats.temp.usedBytes)} / ${formatBytesExact(stats.temp.capacityBytes)}`
                        : 'Tidak tersedia'}
                    </span>
                  </div>
                  {stats.temp.capacityBytes !== null && (
                    <div className="w-full h-1.5 rounded-full bg-slate-800/90 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all duration-500 ${diskStyle.bar}`}
                        style={{ width: `${tempUsedPct ?? 0}%` }}
                      />
                    </div>
                  )}
                  <div className="text-[11px] text-slate-400 font-mono tabular-nums leading-snug">
                    Tersedia: {formatBytesExact(stats.temp.availableBytes)}
                    {stats.temp.availablePercent !== null
                      ? ` (${formatPercentWithDenominator(stats.temp.availablePercent, 'tersedia')})`
                      : ''}
                  </div>
                  <div className="text-[11px] text-slate-300 font-mono tabular-nums leading-snug">
                    Temp job: {formatBytesExact(stats.temp.jobCurrentBytes)} · Peak job:{' '}
                    {formatBytesExact(stats.temp.jobPeakBytes)}
                  </div>
                </div>

                {/* GPU Section */}
                <div className="space-y-0.5 pt-2 border-t border-white/[0.06]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-slate-200 font-medium shrink-0">
                      <Monitor className={`w-3.5 h-3.5 ${gpuStyle.icon}`} />
                      GPU / VGA
                    </span>
                    <span className={`font-mono tabular-nums font-semibold truncate ${gpuStyle.text}`}>
                      {stats.gpu.utilizationPercent !== null
                        ? `${stats.gpu.utilizationPercent}%`
                        : stats.gpu.available
                        ? 'Terdeteksi'
                        : 'CPU Mode'}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-400 leading-snug">
                    {stats.gpu.name}
                    {stats.gpu.memoryUsedBytes !== null && stats.gpu.memoryTotalBytes !== null
                      ? ` · VRAM ${formatBytesExact(stats.gpu.memoryUsedBytes)} / ${formatBytesExact(stats.gpu.memoryTotalBytes)}`
                      : ''}
                  </div>
                </div>

                {/* Job Context & Peak Summary */}
                <div className="space-y-1 pt-2 border-t border-white/[0.06]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-slate-200 font-medium">Konteks Job</span>
                    <span className="font-mono tabular-nums text-[11px] text-slate-300">
                      {stats.job.activeCount} aktif · {stats.job.queuedCount} antre
                    </span>
                  </div>
                  {jobCtx ? (
                    <div className="space-y-0.5 text-[11px] font-mono tabular-nums text-slate-400 leading-snug">
                      <div>
                        {jobCtx.status === 'active' ? 'Aktif' : 'Terakhir'} ({jobCtx.idShort}) · tahap{' '}
                        <span className="text-slate-200">{formatStageLabel(jobCtx.stage)}</span>
                      </div>
                      <div>
                        Durasi video:{' '}
                        {jobCtx.durationSeconds !== null ? `${jobCtx.durationSeconds}d` : 'N/A'} ·
                        Preset: {jobCtx.preset || 'N/A'} · Berjalan:{' '}
                        {jobCtx.elapsedSec !== null ? `${jobCtx.elapsedSec}d` : 'N/A'}
                      </div>
                      <div>
                        Peak job: CPU{' '}
                        {jobCtx.peakCpuCores !== null ? formatCpuCores(jobCtx.peakCpuCores) : 'N/A'}
                        {jobCtx.peakPercentOfQuota !== null
                          ? ` (${jobCtx.peakPercentOfQuota.toFixed(1)}%)`
                          : ''}
                        {jobCtx.peakStage ? ` @ ${formatStageLabel(jobCtx.peakStage)}` : ''}
                      </div>
                      <div>
                        Peak RAM container: {formatBytesExact(jobCtx.peakCgroupMemoryBytes)} · Peak tree:{' '}
                        {formatBytesExact(jobCtx.peakProcessTreeBytes)}
                      </div>
                    </div>
                  ) : (
                    <div className="text-[11px] text-slate-400">
                      {stats.job.available
                        ? 'Belum ada job aktif atau terakhir pada sesi ini.'
                        : stats.job.reason || 'Konteks job tidak tersedia.'}
                    </div>
                  )}
                </div>

                {/* Expandable Sources & Denominator Definitions */}
                <div className="pt-2 border-t border-white/[0.06]">
                  <button
                    type="button"
                    onClick={() => setShowDefinitions((v) => !v)}
                    className="w-full flex items-center justify-between text-[11px] text-slate-400 hover:text-slate-200 transition-colors cursor-pointer"
                  >
                    <span className="flex items-center gap-1.5">
                      <Info className="w-3.5 h-3.5 shrink-0" />
                      <span>Sumber &amp; Definisi Metrik</span>
                    </span>
                    {showDefinitions ? (
                      <ChevronUp className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <ChevronDown className="w-3.5 h-3.5 shrink-0" />
                    )}
                  </button>
                  {showDefinitions && (
                    <div className="mt-2 space-y-1.5 text-[11px] text-slate-400 leading-relaxed bg-[#090d16] rounded-xl p-2.5 border border-white/[0.06]">
                      <div>
                        <span className="text-slate-300 font-medium">Sumber:</span> CPU{' '}
                        <code className="text-slate-300">{stats.cpu.source}</code>, kapasitas{' '}
                        <code className="text-slate-300">{stats.cpu.quotaSource}</code>, RAM{' '}
                        <code className="text-slate-300">{stats.memory.source}</code>, temp{' '}
                        <code className="text-slate-300">{stats.temp.source}</code>.
                      </div>
                      <div>{stats.definitions.cpuExplanation}</div>
                      <div>{stats.definitions.memoryExplanation}</div>
                      <div>{stats.definitions.tempExplanation}</div>
                      {stats.cpu.throttling.reason && (
                        <div>Throttling: {stats.cpu.throttling.reason}</div>
                      )}
                      {stats.memory.cgroupReason && (
                        <div>Catatan RAM: {stats.memory.cgroupReason}</div>
                      )}
                      {stats.memory.processTreeReason && (
                        <div>Catatan process tree: {stats.memory.processTreeReason}</div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            ) : (
              <div className="text-slate-400 py-3 text-center">
                {error
                  ? 'Tidak dapat memuat statistik server saat ini.'
                  : 'Menyiapkan data sumber daya server…'}
              </div>
            )}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
