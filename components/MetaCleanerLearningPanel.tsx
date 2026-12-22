'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import {
  Activity,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react';
import type {
  CameraProfileId,
  LearningSummaryResponse,
  ProfileTuningDeltas,
} from '@/lib/metacleaner-learning';
import type { CleanerProgressState } from '@/lib/meta-cleaner-progress';
import { SelfHealCycleIndicator } from './SelfHealCycleIndicator';

interface Props {
  refreshToken?: string;
  activeCameraProfile?: CameraProfileId;
  isProcessing?: boolean;
  progressStage?: CleanerProgressState['stage'];
  cycleStatus?: CleanerProgressState['cycleStatus'];
  lastSelfHeal?: CleanerProgressState['selfHeal'] | null;
}

const PROFILE_LABELS: Record<CameraProfileId, string> = {
  apple: 'Apple iPhone',
  samsung: 'Samsung Galaxy',
  xiaomi: 'Xiaomi Leica',
  neutral: 'Netral MP4',
};

const PROFILE_ORDER: CameraProfileId[] = ['apple', 'samsung', 'xiaomi', 'neutral'];

type PanelTab = 'tuning' | 'advisories' | 'history';

function fmtDelta(n: number, digits = 2): string {
  const rounded = Number(n || 0);
  if (Math.abs(rounded) < 1e-6) return '0';
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(digits)}`;
}

function hasAnyTuning(d?: ProfileTuningDeltas): boolean {
  if (!d) return false;
  return (
    Math.abs(d.grainMultDelta) > 0 ||
    Math.abs(d.aqBiasDelta) > 0 ||
    Math.abs(d.warpScaleDelta) > 0 ||
    Math.abs(d.pinkScaleDelta) > 0 ||
    d.bframeMinFloor > 3 ||
    d.preferMcfiDedup
  );
}

interface SafeRangeMeterProps {
  label: string;
  value: number;
  min: number;
  max: number;
  reducedMotion: boolean;
}

const SafeRangeMeter: React.FC<SafeRangeMeterProps> = ({
  label,
  value,
  min,
  max,
  reducedMotion,
}) => {
  const span = Math.max(1e-6, max - min);
  const zeroPct = ((0 - min) / span) * 100;
  const clamped = Math.max(min, Math.min(max, Number(value || 0)));
  const valPct = ((clamped - min) / span) * 100;
  const barLeft = Math.min(zeroPct, valPct);
  const barWidth = Math.abs(valPct - zeroPct);
  const isPositive = clamped > 1e-6;
  const isNegative = clamped < -1e-6;

  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-[11px]">
        <span className="text-slate-400">{label}</span>
        <span
          className={`font-mono tabular-nums font-medium ${
            isPositive ? 'text-emerald-300' : isNegative ? 'text-sky-300' : 'text-slate-300'
          }`}
        >
          {fmtDelta(clamped)}
        </span>
      </div>
      <div className="relative h-1.5 w-full rounded-full bg-slate-800/90 overflow-hidden">
        {/* Baseline zero tick */}
        <div
          className="absolute inset-y-0 w-px bg-slate-500/70"
          style={{ left: `${zeroPct}%` }}
        />
        {barWidth > 0.2 && (
          <motion.div
            initial={reducedMotion ? false : { scaleX: 0 }}
            animate={{ scaleX: 1 }}
            transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
            className={`absolute inset-y-0 rounded-full ${
              isPositive ? 'bg-emerald-400 origin-left' : 'bg-sky-400 origin-right'
            }`}
            style={{ left: `${barLeft}%`, width: `${barWidth}%` }}
          />
        )}
      </div>
      <div className="flex justify-between text-[10px] font-mono tabular-nums text-slate-600">
        <span>{min.toFixed(2)}</span>
        <span>+{max.toFixed(2)}</span>
      </div>
    </div>
  );
};

export const MetaCleanerLearningPanel: React.FC<Props> = ({
  refreshToken,
  activeCameraProfile,
  isProcessing = false,
  progressStage,
  cycleStatus,
  lastSelfHeal,
}) => {
  const prefersReducedMotion = Boolean(useReducedMotion());
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<PanelTab>('tuning');
  const [data, setData] = useState<LearningSummaryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyReset, setBusyReset] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/meta-cleaner/learning', { cache: 'no-store' });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Gagal memuat catatan auto-tuning.');
      }
      setData(json.learning as LearningSummaryResponse);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Gagal memuat data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary, refreshToken]);

  const handleReset = async (scope: 'profile' | 'all', cam?: CameraProfileId) => {
    setBusyReset(scope === 'all' ? 'all' : cam || 'profile');
    setError(null);
    try {
      const res = await fetch('/api/meta-cleaner/learning', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          scope === 'all'
            ? { action: 'reset_all' }
            : { action: 'reset_profile', cameraProfile: cam }
        ),
      });
      const json = await res.json();
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || 'Gagal mereset parameter tuning.');
      }
      setData(json.learning as LearningSummaryResponse);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Gagal mereset tuning.');
    } finally {
      setBusyReset(null);
    }
  };

  const handleExportJson = () => {
    if (!data) return;
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `metacleaner-3lapis-acuan-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const advisoryCount = data?.advisories?.length ?? 0;
  const reviewCount =
    data?.advisories?.filter((a) => a.status === 'needs_code_review').length ?? 0;
  const totalJobs = data?.totals.totalJobs ?? 0;
  const cleanFirstPass = data?.totals.cleanFirstPass ?? 0;
  const healedClean = data?.totals.healedClean ?? 0;
  const residualCount = data?.totals.residualAfterHeal ?? 0;
  const cleanRatePct =
    totalJobs > 0 ? Math.round(((cleanFirstPass + healedClean) / totalJobs) * 100) : null;

  const bounds = data?.bounds ?? {
    grainMultDelta: { min: -0.12, max: 0.28 },
    aqBiasDelta: { min: -0.04, max: 0.12 },
    warpScaleDelta: { min: -0.08, max: 0.2 },
    pinkScaleDelta: { min: -0.2, max: 0.35 },
    bframeMinFloor: { min: 3, max: 4 },
  };

  return (
    <div className="bg-[#0c1220] border border-white/[0.08] rounded-2xl overflow-hidden">
      {/* Header Row */}
      <div className="p-4 sm:px-5 sm:py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex flex-wrap items-center gap-2 text-xs sm:text-sm font-semibold text-slate-200 hover:text-white cursor-pointer transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 rounded-md min-h-[36px] text-left"
        >
          {open ? (
            <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
          )}
          <SlidersHorizontal className="w-4 h-4 text-emerald-400 shrink-0" />
          <span>Catatan 3-Lapis &amp; Auto-Tuning</span>
          {data && (
            <span className="text-xs font-normal text-slate-400 tabular-nums">
              <span aria-hidden="true" className="mr-1.5 text-slate-600">·</span>
              {totalJobs} uji
              <span aria-hidden="true" className="mx-1.5 text-slate-600">·</span>
              {healedClean} auto-healed
              {cleanRatePct !== null && (
                <>
                  <span aria-hidden="true" className="mx-1.5 text-slate-600">·</span>
                  {cleanRatePct}% lolos bersih
                </>
              )}
              {reviewCount > 0 && (
                <>
                  <span aria-hidden="true" className="mx-1.5 text-slate-600">·</span>
                  <span className="text-amber-300">{reviewCount} perlu review</span>
                </>
              )}
            </span>
          )}
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadSummary()}
            className="min-h-[38px] sm:min-h-[34px] px-3 py-1.5 rounded-xl bg-[#090d16] hover:bg-[#141c2e] border border-white/[0.06] text-xs font-medium text-slate-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-40 whitespace-nowrap shrink-0 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${loading ? 'animate-spin' : ''}`} />
            <span>Segarkan</span>
          </button>
          <button
            type="button"
            disabled={!data}
            onClick={handleExportJson}
            className="min-h-[38px] sm:min-h-[34px] px-3 py-1.5 rounded-xl bg-emerald-500/12 hover:bg-emerald-500/20 border border-emerald-500/25 text-xs font-medium text-emerald-300 flex items-center gap-1.5 cursor-pointer disabled:opacity-40 whitespace-nowrap shrink-0 transition-colors"
          >
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span>Ekspor Acuan JSON</span>
          </button>
        </div>
      </div>

      {/* Live / Latest Automatic Cycle Summary (visible even while collapsed) */}
      {(isProcessing || lastSelfHeal || cycleStatus) && (
        <div className="px-4 sm:px-5 pb-4 pt-1 border-t border-white/[0.05]">
          <SelfHealCycleIndicator
            isProcessing={isProcessing}
            stage={progressStage}
            cycleStatus={cycleStatus}
            selfHeal={lastSelfHeal || undefined}
          />
        </div>
      )}

      {/* Expandable Detail Drawer */}
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            initial={prefersReducedMotion ? false : { opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.18 }}
            className="border-t border-white/[0.06]"
          >
            <div className="p-4 sm:p-5 space-y-5">
              {error && (
                <div className="text-xs text-rose-300 pb-3 border-b border-rose-500/20">
                  {error}
                </div>
              )}

              {/* Flat Hairline KPI Strip (no nested cards) */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 pb-4 border-b border-white/[0.06]">
                <div>
                  <div className="text-[11px] text-slate-400">Total Diuji</div>
                  <div className="mt-1 text-xl font-semibold text-slate-100 tabular-nums">
                    {totalJobs}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-400">Bersih 1× Pass</div>
                  <div className="mt-1 text-xl font-semibold text-emerald-400 tabular-nums">
                    {cleanFirstPass}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-400">Auto-Healed Bersih</div>
                  <div className="mt-1 text-xl font-semibold text-sky-300 tabular-nums">
                    {healedClean}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-400">Sisa Pasca-Heal</div>
                  <div
                    className={`mt-1 text-xl font-semibold tabular-nums ${
                      residualCount > 0 ? 'text-amber-300' : 'text-slate-200'
                    }`}
                  >
                    {residualCount}
                  </div>
                </div>
              </div>

              {/* Clean Segmented Sub-tabs */}
              <div className="flex items-center gap-1 p-1 bg-[#090d16] rounded-xl">
                {(
                  [
                    { id: 'tuning', label: 'Tuning Profil' },
                    { id: 'advisories', label: `Rekomendasi (${advisoryCount})` },
                    { id: 'history', label: `Riwayat (${data?.recentRuns.length ?? 0})` },
                  ] as const
                ).map((item) => {
                  const active = tab === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setTab(item.id)}
                      className={`flex-1 min-h-[38px] px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer whitespace-nowrap truncate ${
                        active
                          ? 'bg-[#151f33] text-slate-100'
                          : 'text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>

              <AnimatePresence mode="wait" initial={false}>
                {/* Tab 1: Tuning Profil with Safe-Range Animated Meters */}
                {tab === 'tuning' && (
                  <motion.div
                    key="tab-tuning"
                    initial={prefersReducedMotion ? false : { opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={prefersReducedMotion ? undefined : { opacity: 0, y: -4 }}
                    transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                    className="space-y-4"
                  >
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-6">
                      {PROFILE_ORDER.map((id) => {
                        const d = data?.profileTuning?.[id];
                        const tuned = hasAnyTuning(d);
                        const isCurrent = activeCameraProfile === id;
                        return (
                          <div
                            key={id}
                            className="pb-5 border-b border-white/[0.06] space-y-3"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div>
                                <div className="text-sm font-semibold text-slate-100 flex items-center gap-2">
                                  <span>{PROFILE_LABELS[id]}</span>
                                  {isCurrent && (
                                    <span className="text-[11px] font-normal text-emerald-400">
                                      · Aktif
                                    </span>
                                  )}
                                </div>
                                <div className="text-xs text-slate-400 tabular-nums">
                                  {tuned
                                    ? `${d?.tuneEvents ?? 0} penyesuaian aman · Min B ${d?.bframeMinFloor ?? 3} · MCFI ${d?.preferMcfiDedup ? 'Prioritas' : 'Auto'}`
                                    : `Baseline awal · Min B ${d?.bframeMinFloor ?? 3} · MCFI ${d?.preferMcfiDedup ? 'Prioritas' : 'Auto'}`}
                                </div>
                              </div>
                              <button
                                type="button"
                                disabled={!tuned || busyReset !== null}
                                onClick={() => void handleReset('profile', id)}
                                className="min-h-[34px] px-2.5 rounded-lg text-[11px] font-medium text-slate-300 hover:text-white hover:bg-white/[0.05] flex items-center gap-1 cursor-pointer disabled:opacity-30 transition-colors whitespace-nowrap shrink-0"
                                title={`Reset tuning ${PROFILE_LABELS[id]} ke baseline`}
                              >
                                <RotateCcw className="w-3 h-3" />
                                <span>Reset</span>
                              </button>
                            </div>

                            <div className="grid grid-cols-2 gap-x-5 gap-y-3">
                              <SafeRangeMeter
                                label="Grain"
                                value={d?.grainMultDelta ?? 0}
                                min={bounds.grainMultDelta.min}
                                max={bounds.grainMultDelta.max}
                                reducedMotion={prefersReducedMotion}
                              />
                              <SafeRangeMeter
                                label="AQ Bias"
                                value={d?.aqBiasDelta ?? 0}
                                min={bounds.aqBiasDelta.min}
                                max={bounds.aqBiasDelta.max}
                                reducedMotion={prefersReducedMotion}
                              />
                              <SafeRangeMeter
                                label="Warp"
                                value={d?.warpScaleDelta ?? 0}
                                min={bounds.warpScaleDelta.min}
                                max={bounds.warpScaleDelta.max}
                                reducedMotion={prefersReducedMotion}
                              />
                              <SafeRangeMeter
                                label="Room Bed"
                                value={d?.pinkScaleDelta ?? 0}
                                min={bounds.pinkScaleDelta.min}
                                max={bounds.pinkScaleDelta.max}
                                reducedMotion={prefersReducedMotion}
                              />
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                      <span>
                        Batang menunjukkan posisi delta di dalam rentang aman dari titik nol (baseline).
                      </span>
                      <button
                        type="button"
                        disabled={busyReset !== null}
                        onClick={() => void handleReset('all')}
                        className="text-slate-300 hover:text-white underline underline-offset-2 cursor-pointer disabled:opacity-40 whitespace-nowrap"
                      >
                        {busyReset === 'all' ? 'Mereset...' : 'Reset semua profil'}
                      </button>
                    </div>
                  </motion.div>
                )}

                {/* Tab 2: Rekomendasi Perbaikan */}
                {tab === 'advisories' && (
                  <motion.div
                    key="tab-advisories"
                    initial={prefersReducedMotion ? false : { opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={prefersReducedMotion ? undefined : { opacity: 0, y: -4 }}
                    transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                  >
                    {!data || data.advisories.length === 0 ? (
                      <div className="py-5 text-xs text-slate-400 flex items-center gap-2">
                        <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
                        <span>
                          Belum ada anomali berulang. Temuan baru akan dirangkum di sini sebagai acuan upgrade sistem.
                        </span>
                      </div>
                    ) : (
                      <div className="divide-y divide-white/[0.06]">
                        {data.advisories.map((adv) => (
                          <div key={adv.id} className="py-3.5 first:pt-1 space-y-1">
                            <div className="flex flex-wrap items-baseline justify-between gap-2">
                              <div className="text-xs font-semibold text-slate-100">
                                {adv.title}
                              </div>
                              <span
                                className={`text-[11px] font-medium tabular-nums ${
                                  adv.status === 'needs_code_review'
                                    ? 'text-amber-300'
                                    : 'text-emerald-300'
                                }`}
                              >
                                {adv.status === 'needs_code_review'
                                  ? 'Perlu Review Kode'
                                  : 'Auto-Tuned'}
                                <span aria-hidden="true" className="mx-1.5 text-slate-600">·</span>
                                {adv.occurrences}×
                              </span>
                            </div>
                            <p className="text-xs text-slate-400 leading-relaxed">
                              {adv.recommendation}
                            </p>
                          </div>
                        ))}
                      </div>
                    )}
                  </motion.div>
                )}

                {/* Tab 3: Riwayat Uji */}
                {tab === 'history' && (
                  <motion.div
                    key="tab-history"
                    initial={prefersReducedMotion ? false : { opacity: 0, y: 4 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={prefersReducedMotion ? undefined : { opacity: 0, y: -4 }}
                    transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
                  >
                    {!data || data.recentRuns.length === 0 ? (
                      <div className="py-5 text-xs text-slate-400 flex items-center gap-2">
                        <Activity className="w-4 h-4 text-slate-400 shrink-0" />
                        <span>
                          Belum ada riwayat siklus tertutup. Jalankan pembersihan video agar probe akhir mulai tercatat.
                        </span>
                      </div>
                    ) : (
                      <div className="divide-y divide-white/[0.06]">
                        {data.recentRuns.slice(0, 12).map((run) => (
                          <div
                            key={run.id}
                            className="py-3 first:pt-1 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                          >
                            <div className="space-y-0.5 min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-200">
                                <span className="font-medium">
                                  {PROFILE_LABELS[run.cameraProfile] || run.cameraProfile}
                                </span>
                                <span aria-hidden="true" className="text-slate-600">·</span>
                                <span className="text-slate-400">{run.mode}</span>
                                <span aria-hidden="true" className="text-slate-600">·</span>
                                <span className="text-slate-400 tabular-nums">
                                  {new Date(run.timestamp).toLocaleString('id-ID', {
                                    day: '2-digit',
                                    month: 'short',
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}
                                </span>
                              </div>
                              {run.initialTriggers.length > 0 ? (
                                <div className="text-[11px] text-slate-400 break-words">
                                  Temuan: {run.initialTriggers.join(', ')}
                                  {run.remainingTriggers.length > 0
                                    ? ` · Sisa: ${run.remainingTriggers.join(', ')}`
                                    : ''}
                                </div>
                              ) : (
                                <div className="text-[11px] text-emerald-400">
                                  Bersih pada putaran pertama
                                </div>
                              )}
                            </div>
                            <div className="flex items-center gap-3 text-xs font-mono tabular-nums shrink-0">
                              <span className="text-slate-300">
                                {run.initialRisk} →{' '}
                                <strong
                                  className={
                                    run.finalClean ? 'text-emerald-400' : 'text-amber-300'
                                  }
                                >
                                  {run.finalRisk}
                                </strong>
                              </span>
                              <span className="text-[11px] text-slate-400">
                                {run.healPasses}× heal
                              </span>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </motion.div>
                )}
              </AnimatePresence>

              {data && (
                <div className="text-[11px] text-slate-500 flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-white/[0.06]">
                  <span>
                    Penyimpanan:{' '}
                    {data.storageMode === 'workspace_file'
                      ? 'File referensi proyek (data/metacleaner-tuning.json)'
                      : 'Memori sementara server (fallback read-only)'}
                  </span>
                  <span className="tabular-nums">
                    Diperbarui{' '}
                    {new Date(data.updatedAt).toLocaleString('id-ID', {
                      day: '2-digit',
                      month: 'short',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
};
