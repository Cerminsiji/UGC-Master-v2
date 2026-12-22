'use client';

import React from 'react';
import { motion, useReducedMotion } from 'motion/react';
import {
  AlertTriangle,
  CheckCircle2,
  FileSearch,
  Layers,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
} from 'lucide-react';
import type { CleanerProgressState } from '@/lib/meta-cleaner-progress';

export type CycleStageKey = 'cleaning' | 'probing_final' | 'healing' | 'auto_tuning';

interface Props {
  isProcessing?: boolean;
  stage?: CleanerProgressState['stage'];
  cycleStatus?: CleanerProgressState['cycleStatus'];
  selfHeal?: CleanerProgressState['selfHeal'];
  compact?: boolean;
}

const TRIGGER_LABELS: Record<string, string> = {
  pulldown_duplicates: 'duplikat cadence',
  blended_ghost_frames: 'ghost frame',
  plastic_zero_grain: 'tekstur mulus',
  zero_bframes: '0 B-frame',
  audio_vocoder_cliff: 'vocoder cliff',
  audio_digital_silence: 'hening digital',
  audio_hiss: 'desisan HF',
  audio_stereo_ms: 'anomali stereo',
  container_brand: 'brand container',
  metadata_residual: 'residu metadata',
  color_matrix: 'color matrix',
  resolution_sub1080: 'resolusi <1080p',
  other: 'sinyal forensik',
};

function formatTriggers(keys?: string[]): string {
  if (!keys || keys.length === 0) return '';
  return keys.map((k) => TRIGGER_LABELS[k] || k).join(', ');
}

function resolveActiveStep(
  isProcessing: boolean,
  stage?: CleanerProgressState['stage'],
  cycleStatus?: CleanerProgressState['cycleStatus'],
  selfHeal?: CleanerProgressState['selfHeal']
): {
  activeIdx: number;
  allDone: boolean;
  hasWarning: boolean;
  failed: boolean;
  healingSkipped: boolean;
} {
  if (stage === 'failed' || stage === 'lost') {
    return { activeIdx: 0, allDone: false, hasWarning: true, failed: true, healingSkipped: false };
  }

  if (stage === 'completed' || cycleStatus?.phase === 'done' || (selfHeal && !isProcessing)) {
    const healed = (selfHeal?.healPasses ?? cycleStatus?.healPass ?? 0) > 0;
    const finalClean = selfHeal ? selfHeal.finalClean : true;
    return {
      activeIdx: 4,
      allDone: true,
      hasWarning: !finalClean,
      failed: false,
      healingSkipped: !healed && finalClean,
    };
  }

  const phase = cycleStatus?.phase;
  if (phase === 'auto_tuning' || phase === 'recording') {
    return { activeIdx: 3, allDone: false, hasWarning: false, failed: false, healingSkipped: false };
  }
  if (phase === 'healing') {
    return { activeIdx: 2, allDone: false, hasWarning: false, failed: false, healingSkipped: false };
  }
  if (phase === 'probing_final') {
    return { activeIdx: 1, allDone: false, hasWarning: false, failed: false, healingSkipped: false };
  }
  if (isProcessing) {
    return { activeIdx: 0, allDone: false, hasWarning: false, failed: false, healingSkipped: false };
  }

  return { activeIdx: -1, allDone: false, hasWarning: false, failed: false, healingSkipped: false };
}

export const SelfHealCycleIndicator: React.FC<Props> = ({
  isProcessing = false,
  stage,
  cycleStatus,
  selfHeal,
  compact = false,
}) => {
  const prefersReducedMotion = useReducedMotion();
  const { activeIdx, allDone, hasWarning, failed, healingSkipped } = resolveActiveStep(
    isProcessing,
    stage,
    cycleStatus,
    selfHeal
  );

  const healPass = selfHeal?.healPasses ?? cycleStatus?.healPass ?? 0;
  const maxHealPasses = cycleStatus?.maxHealPasses ?? 2;

  const steps: Array<{
    key: CycleStageKey;
    label: string;
    sub: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    {
      key: 'cleaning',
      label: 'Cleaning',
      sub: stage === 'pass2_remux' ? 'Zero-SEI remux' : 'Pass 1/2',
      icon: Layers,
    },
    {
      key: 'probing_final',
      label: 'Probe Akhir',
      sub: 'Audit penuh',
      icon: FileSearch,
    },
    {
      key: 'healing',
      label: 'Self-Heal',
      sub:
        healPass > 0
          ? `Putaran ${healPass}/${maxHealPasses}`
          : healingSkipped
            ? 'Tidak perlu'
            : `Maks ${maxHealPasses}×`,
      icon: RefreshCw,
    },
    {
      key: 'auto_tuning',
      label: 'Auto-Tune',
      sub: selfHeal?.tuningUpdated || cycleStatus?.tuningUpdated ? 'Delta aktif' : 'Kalibrasi aman',
      icon: SlidersHorizontal,
    },
  ];

  // Live contextual detail string (unboxed clean prose)
  let detailText = 'Menunggu video untuk menjalankan siklus 4 tahap.';
  if (failed) {
    detailText = 'Proses berhenti sebelum siklus audit akhir selesai.';
  } else if (activeIdx === 0) {
    detailText = 'Membersihkan metadata, frame sintetis, dan karakter audio sesuai profil kamera.';
  } else if (activeIdx === 1) {
    detailText = 'Menjalankan pemeriksaan bitstream, duplikat frame, B-frame, dan spektrum audio.';
  } else if (activeIdx === 2) {
    const trig = formatTriggers(cycleStatus?.activeTriggers);
    detailText = trig
      ? `Perbaikan otomatis ${healPass}/${maxHealPasses} aktif untuk ${trig}.`
      : `Menjalankan perbaikan otomatis ${healPass}/${maxHealPasses} dan verifikasi ulang.`;
  } else if (activeIdx === 3) {
    detailText = 'Menyimpan statistik Lapis-3 dan mengevaluasi batas aman auto-tuning profil.';
  } else if (allDone && selfHeal) {
    if (selfHeal.finalClean && selfHeal.healPasses > 0) {
      detailText = `Sisa artefak diperbaiki otomatis dalam ${selfHeal.healPasses} putaran · Risiko ${selfHeal.initialRisk} → ${selfHeal.finalRisk}/100`;
    } else if (selfHeal.finalClean) {
      detailText = `Bersih organik pada putaran pertama · Risiko ${selfHeal.finalRisk}/100`;
    } else {
      const rem = formatTriggers(selfHeal.remainingTriggers);
      detailText = `Sisa (${rem || 'anomali'}) dicatat ke Lapis-3 · Risiko ${selfHeal.initialRisk} → ${selfHeal.finalRisk}/100`;
    }
  } else if (allDone) {
    detailText = 'Siklus pembersihan dan pencatatan selesai.';
  }

  return (
    <div className={compact ? 'space-y-2.5 pt-2 border-t border-white/[0.06]' : 'space-y-3'}>
      {/* Step Rail Grid */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3">
        {steps.map((step, idx) => {
          const isStepDone = allDone || idx < activeIdx;
          const isStepActive = !allDone && !failed && idx === activeIdx;
          const isStepWarning = allDone && hasWarning && (idx === 2 || idx === 3);
          const isStepSkipped = allDone && idx === 2 && healingSkipped;
          const Icon = step.icon;

          const railFillColor = isStepWarning
            ? 'bg-amber-400'
            : isStepSkipped
              ? 'bg-slate-600'
              : isStepDone
                ? 'bg-emerald-400'
                : isStepActive
                  ? 'bg-emerald-400'
                  : 'bg-slate-800';

          return (
            <div key={step.key} className="min-w-0 space-y-1.5">
              {/* Animated compositor-only progress rail */}
              <div className="relative h-1 w-full bg-slate-800/90 rounded-full overflow-hidden">
                {isStepDone && (
                  <motion.div
                    initial={prefersReducedMotion ? false : { scaleX: 0 }}
                    animate={{ scaleX: 1 }}
                    transition={{ duration: 0.25, ease: [0.16, 1, 0.3, 1] }}
                    className={`absolute inset-0 origin-left ${railFillColor}`}
                  />
                )}
                {isStepActive && (
                  <>
                    <div className="absolute inset-0 bg-emerald-500/30" />
                    {prefersReducedMotion ? (
                      <div className="absolute inset-0 bg-emerald-400/80" />
                    ) : (
                      <motion.div
                        className="absolute inset-y-0 w-1/2 rounded-full bg-gradient-to-r from-transparent via-emerald-300 to-transparent"
                        initial={{ x: '-100%' }}
                        animate={{ x: '220%' }}
                        transition={{
                          repeat: Infinity,
                          duration: 1.35,
                          ease: 'easeInOut',
                        }}
                      />
                    )}
                  </>
                )}
              </div>

              {/* Clean unboxed step label & icon */}
              <div className="flex items-start justify-between gap-1.5 min-w-0">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {isStepWarning ? (
                      <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    ) : isStepDone && !isStepSkipped ? (
                      <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
                    ) : isStepActive ? (
                      <motion.span
                        className="inline-flex shrink-0"
                        animate={
                          prefersReducedMotion
                            ? undefined
                            : step.key === 'healing'
                              ? { rotate: 360 }
                              : { opacity: [0.55, 1, 0.55] }
                        }
                        transition={
                          step.key === 'healing'
                            ? { repeat: Infinity, duration: 1.4, ease: 'linear' }
                            : { repeat: Infinity, duration: 1.5, ease: 'easeInOut' }
                        }
                      >
                        <Icon className="w-3.5 h-3.5 text-emerald-300" />
                      </motion.span>
                    ) : (
                      <Icon className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                    )}
                    <span
                      className={`text-xs font-medium truncate whitespace-nowrap ${
                        isStepWarning
                          ? 'text-amber-200'
                          : isStepDone || isStepActive
                            ? 'text-slate-100'
                            : 'text-slate-500'
                      }`}
                    >
                      {step.label}
                    </span>
                  </div>
                  <div className="pl-5 text-[11px] text-slate-400 tabular-nums truncate">
                    {step.sub}
                  </div>
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* Quiet contextual cycle caption (zero pills) */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
        <span className="flex items-center gap-1.5 min-w-0">
          {allDone && !hasWarning ? (
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          ) : hasWarning ? (
            <AlertTriangle className="w-3.5 h-3.5 text-amber-400 shrink-0" />
          ) : null}
          <span className={allDone && hasWarning ? 'text-amber-200' : 'text-slate-300'}>
            {detailText}
          </span>
        </span>
        {(selfHeal?.tuningUpdated || cycleStatus?.tuningUpdated) && (
          <span className="text-emerald-300 font-medium tabular-nums whitespace-nowrap">
            Auto-tuning profil {(selfHeal?.cameraProfile || '').toUpperCase()} diperbarui
          </span>
        )}
      </div>
    </div>
  );
};
