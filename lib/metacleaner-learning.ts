import * as fs from 'fs/promises';
import * as fsSync from 'fs';
import * as os from 'os';
import * as path from 'path';
import type { ExternalProbeReport } from '@/lib/video-probe';

export type CameraProfileId = 'apple' | 'samsung' | 'xiaomi' | 'neutral';

export const CAMERA_PROFILE_IDS: readonly CameraProfileId[] = [
  'apple',
  'samsung',
  'xiaomi',
  'neutral',
] as const;

export type TriggerCategory =
  | 'pulldown_duplicates'
  | 'blended_ghost_frames'
  | 'plastic_zero_grain'
  | 'zero_bframes'
  | 'audio_vocoder_cliff'
  | 'audio_digital_silence'
  | 'audio_hiss'
  | 'audio_stereo_ms'
  | 'container_brand'
  | 'metadata_residual'
  | 'color_matrix'
  | 'resolution_sub1080'
  | 'other';

export interface ProfileTuningDeltas {
  grainMultDelta: number;
  aqBiasDelta: number;
  warpScaleDelta: number;
  pinkScaleDelta: number;
  bframeMinFloor: 3 | 4;
  preferMcfiDedup: boolean;
  lastTunedAt: string | null;
  tuneEvents: number;
}

export interface LearningAdvisory {
  id: string;
  profile: CameraProfileId;
  triggerCategory: TriggerCategory;
  severity: 'info' | 'warning' | 'critical';
  status: 'auto_tuned' | 'monitoring' | 'needs_code_review';
  occurrences: number;
  residualAfterHealCount: number;
  title: string;
  recommendation: string;
  updatedAt: string;
}

export interface LearningRunRecord {
  id: string;
  timestamp: string;
  cameraProfile: CameraProfileId;
  mode: string;
  engine: string;
  initialRisk: number;
  finalRisk: number;
  initialClean: boolean;
  finalClean: boolean;
  healPasses: number;
  initialTriggers: TriggerCategory[];
  remainingTriggers: TriggerCategory[];
  appliedActions: string[];
  tuningApplied: Partial<Pick<ProfileTuningDeltas, 'grainMultDelta' | 'aqBiasDelta' | 'warpScaleDelta' | 'pinkScaleDelta' | 'bframeMinFloor' | 'preferMcfiDedup'>>;
  fallbackReason?: string;
}

export interface LearningTotals {
  totalJobs: number;
  cleanFirstPass: number;
  healedClean: number;
  residualAfterHeal: number;
  totalHealPasses: number;
}

export interface LearningStoreState {
  schemaVersion: '1.0.0';
  updatedAt: string;
  totals: LearningTotals;
  profileTuning: Record<CameraProfileId, ProfileTuningDeltas>;
  triggerStats: Record<CameraProfileId, Partial<Record<TriggerCategory, number>>>;
  residualTriggerStats: Record<CameraProfileId, Partial<Record<TriggerCategory, number>>>;
  advisories: LearningAdvisory[];
  recentRuns: LearningRunRecord[];
}

export interface LearningSummaryResponse {
  storageMode: 'workspace_file' | 'tmp_fallback';
  schemaVersion: string;
  updatedAt: string;
  bounds: typeof TUNING_BOUNDS;
  totals: LearningTotals;
  profileTuning: Record<CameraProfileId, ProfileTuningDeltas>;
  triggerStats: Record<CameraProfileId, Partial<Record<TriggerCategory, number>>>;
  residualTriggerStats: Record<CameraProfileId, Partial<Record<TriggerCategory, number>>>;
  advisories: LearningAdvisory[];
  recentRuns: LearningRunRecord[];
}

export const TUNING_BOUNDS = {
  grainMultDelta: { min: -0.12, max: 0.28 },
  aqBiasDelta: { min: -0.04, max: 0.12 },
  warpScaleDelta: { min: -0.08, max: 0.2 },
  pinkScaleDelta: { min: -0.2, max: 0.35 },
  bframeMinFloor: { min: 3, max: 4 },
} as const;

const MAX_RECENT_RUNS = 40;

const TRIGGER_META: Record<
  TriggerCategory,
  {
    label: string;
    tunable: boolean;
    recommendation: string;
  }
> = {
  pulldown_duplicates: {
    label: 'Duplikat Frame Pulldown / Cadence',
    tunable: true,
    recommendation:
      'Aktifkan preferensi MCFI dedup lebih agresif dan tinjau ambang deteksi duplikat frame_humanizer bila masih berulang.',
  },
  blended_ghost_frames: {
    label: 'Blended / Ghost Frame',
    tunable: false,
    recommendation:
      'Perlu peninjauan logika pembuangan frame campuran di frame_humanizer.c agar tidak ada frame transisi buram yang lolos.',
  },
  plastic_zero_grain: {
    label: 'Tekstur Terlalu Mulus / Kurang Grain',
    tunable: true,
    recommendation:
      'Auto-tuning menaikkan grainMult & AQ strength dalam batas aman. Jika masih berulang, tinjau PRNU texture pass & kurva entropyToWarpBase.',
  },
  zero_bframes: {
    label: 'Struktur GOP 0 B-Frames',
    tunable: true,
    recommendation:
      'Auto-tuning menaikkan batas minimum B-frame ke 4. Periksa parameter x264 b-adapt/bframes dan jalur remux apabila masih muncul.',
  },
  audio_vocoder_cliff: {
    label: 'Vocoder Cliff >17kHz pada Audio',
    tunable: true,
    recommendation:
      'Tinjau kurva hi17DeficitToExciterFactor & harmonic bridge di decision engine untuk input TTS dengan potongan pita atas ekstrem.',
  },
  audio_digital_silence: {
    label: 'Jeda Hening Digital (0 Amplitude)',
    tunable: true,
    recommendation:
      'Auto-tuning menaikkan warm room bed (pinkScale) dalam batas aman untuk menghilangkan jeda hening digital tanpa menambah hiss.',
  },
  audio_hiss: {
    label: 'Desisan HF / Hiss Sintetis',
    tunable: true,
    recommendation:
      'Auto-tuning menurunkan pinkScale pada profil ini agar lantai ruangan tidak terdengar berdesis.',
  },
  audio_stereo_ms: {
    label: 'Anomali Stereo Mid/Side',
    tunable: false,
    recommendation:
      'Periksa aturan widening/recentering stereo M/S di ffmpeg_cleaner.py agar tetap berada di rentang kamera natural (2–25 dB).',
  },
  container_brand: {
    label: 'Brand / Handler Container Non-Kamera',
    tunable: false,
    recommendation:
      'Audit majorBrand, compatibleBrands, dan handler_name di data/metacleaner-policy.json agar sesuai profil perangkat asli.',
  },
  metadata_residual: {
    label: 'Residu SEI / UUID / JUMBF / Atom Free',
    tunable: false,
    recommendation:
      'Perkuat eksisi binary atom MP4 dan filter_units=remove_types=6 pada tahap remux akhir.',
  },
  color_matrix: {
    label: 'Ketidakcocokan Color Matrix / Primaries',
    tunable: false,
    recommendation:
      'Pastikan filter setparams bt709/tv terpasang di semua cabang re-encode dan auto-heal.',
  },
  resolution_sub1080: {
    label: 'Resolusi Di Bawah Standar 1080p',
    tunable: false,
    recommendation:
      'Pastikan mode upscale 1080p aktif untuk klip difusi beresolusi rendah agar tidak memicu penanda resolusi AI.',
  },
  other: {
    label: 'Sinyal Forensik Lainnya',
    tunable: false,
    recommendation:
      'Tinjau log ekspor JSON secara manual untuk mengidentifikasi pola deteksi baru dan menambahkan aturan ke decision engine.',
  },
};

function defaultProfileTuning(): ProfileTuningDeltas {
  return {
    grainMultDelta: 0,
    aqBiasDelta: 0,
    warpScaleDelta: 0,
    pinkScaleDelta: 0,
    bframeMinFloor: 3,
    preferMcfiDedup: false,
    lastTunedAt: null,
    tuneEvents: 0,
  };
}

function createEmptyStore(): LearningStoreState {
  return {
    schemaVersion: '1.0.0',
    updatedAt: new Date().toISOString(),
    totals: {
      totalJobs: 0,
      cleanFirstPass: 0,
      healedClean: 0,
      residualAfterHeal: 0,
      totalHealPasses: 0,
    },
    profileTuning: {
      apple: defaultProfileTuning(),
      samsung: defaultProfileTuning(),
      xiaomi: defaultProfileTuning(),
      neutral: defaultProfileTuning(),
    },
    triggerStats: {
      apple: {},
      samsung: {},
      xiaomi: {},
      neutral: {},
    },
    residualTriggerStats: {
      apple: {},
      samsung: {},
      xiaomi: {},
      neutral: {},
    },
    advisories: [],
    recentRuns: [],
  };
}

export function normalizeCameraProfileId(raw: string | null | undefined): CameraProfileId {
  const key = String(raw || 'samsung').toLowerCase().trim();
  if (key === 'apple' || key === 'samsung' || key === 'xiaomi' || key === 'neutral') {
    return key;
  }
  return 'samsung';
}

function clamp(val: number, min: number, max: number, decimals = 3): number {
  const n = Number.isFinite(val) ? val : 0;
  return Number(Math.max(min, Math.min(max, n)).toFixed(decimals));
}

function sanitizeDeltas(raw?: Partial<ProfileTuningDeltas> | null): ProfileTuningDeltas {
  const base = defaultProfileTuning();
  if (!raw || typeof raw !== 'object') return base;
  return {
    grainMultDelta: clamp(
      Number(raw.grainMultDelta ?? 0),
      TUNING_BOUNDS.grainMultDelta.min,
      TUNING_BOUNDS.grainMultDelta.max
    ),
    aqBiasDelta: clamp(
      Number(raw.aqBiasDelta ?? 0),
      TUNING_BOUNDS.aqBiasDelta.min,
      TUNING_BOUNDS.aqBiasDelta.max
    ),
    warpScaleDelta: clamp(
      Number(raw.warpScaleDelta ?? 0),
      TUNING_BOUNDS.warpScaleDelta.min,
      TUNING_BOUNDS.warpScaleDelta.max
    ),
    pinkScaleDelta: clamp(
      Number(raw.pinkScaleDelta ?? 0),
      TUNING_BOUNDS.pinkScaleDelta.min,
      TUNING_BOUNDS.pinkScaleDelta.max
    ),
    bframeMinFloor: Number(raw.bframeMinFloor) >= 4 ? 4 : 3,
    preferMcfiDedup: Boolean(raw.preferMcfiDedup),
    lastTunedAt: typeof raw.lastTunedAt === 'string' ? raw.lastTunedAt : null,
    tuneEvents: Math.max(0, Math.floor(Number(raw.tuneEvents ?? 0) || 0)),
  };
}

function getWorkspaceTuningPath(): string {
  return path.resolve(process.cwd(), 'data', 'metacleaner-tuning.json');
}

function getTmpTuningPath(): string {
  return path.resolve(os.tmpdir(), 'metacleaner_tuning_state.json');
}

let cachedStorageMode: 'workspace_file' | 'tmp_fallback' = 'workspace_file';

async function resolveReadableStore(): Promise<{
  state: LearningStoreState;
  storageMode: 'workspace_file' | 'tmp_fallback';
}> {
  const wsPath = getWorkspaceTuningPath();
  const tmpPath = getTmpTuningPath();

  const tryRead = async (p: string): Promise<LearningStoreState | null> => {
    try {
      const raw = await fs.readFile(p, 'utf8');
      const parsed = JSON.parse(raw) as Partial<LearningStoreState>;
      if (!parsed || typeof parsed !== 'object') return null;
      const empty = createEmptyStore();
      return {
        schemaVersion: '1.0.0',
        updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : empty.updatedAt,
        totals: {
          totalJobs: Math.max(0, Math.floor(Number(parsed.totals?.totalJobs ?? 0) || 0)),
          cleanFirstPass: Math.max(0, Math.floor(Number(parsed.totals?.cleanFirstPass ?? 0) || 0)),
          healedClean: Math.max(0, Math.floor(Number(parsed.totals?.healedClean ?? 0) || 0)),
          residualAfterHeal: Math.max(
            0,
            Math.floor(Number(parsed.totals?.residualAfterHeal ?? 0) || 0)
          ),
          totalHealPasses: Math.max(
            0,
            Math.floor(Number(parsed.totals?.totalHealPasses ?? 0) || 0)
          ),
        },
        profileTuning: {
          apple: sanitizeDeltas(parsed.profileTuning?.apple),
          samsung: sanitizeDeltas(parsed.profileTuning?.samsung),
          xiaomi: sanitizeDeltas(parsed.profileTuning?.xiaomi),
          neutral: sanitizeDeltas(parsed.profileTuning?.neutral),
        },
        triggerStats: {
          apple: parsed.triggerStats?.apple || {},
          samsung: parsed.triggerStats?.samsung || {},
          xiaomi: parsed.triggerStats?.xiaomi || {},
          neutral: parsed.triggerStats?.neutral || {},
        },
        residualTriggerStats: {
          apple: parsed.residualTriggerStats?.apple || {},
          samsung: parsed.residualTriggerStats?.samsung || {},
          xiaomi: parsed.residualTriggerStats?.xiaomi || {},
          neutral: parsed.residualTriggerStats?.neutral || {},
        },
        advisories: Array.isArray(parsed.advisories) ? parsed.advisories.slice(0, 40) : [],
        recentRuns: Array.isArray(parsed.recentRuns)
          ? parsed.recentRuns.slice(0, MAX_RECENT_RUNS)
          : [],
      };
    } catch {
      return null;
    }
  };

  // Prefer whichever file exists and is newest if both exist
  const wsExists = fsSync.existsSync(wsPath);
  const tmpExists = fsSync.existsSync(tmpPath);
  if (wsExists && tmpExists) {
    const wsStat = await fs.stat(wsPath).catch(() => null);
    const tmpStat = await fs.stat(tmpPath).catch(() => null);
    if (tmpStat && wsStat && tmpStat.mtimeMs > wsStat.mtimeMs) {
      const s = await tryRead(tmpPath);
      if (s) return { state: s, storageMode: 'tmp_fallback' };
    }
  }
  if (wsExists) {
    const s = await tryRead(wsPath);
    if (s) return { state: s, storageMode: 'workspace_file' };
  }
  if (tmpExists) {
    const s = await tryRead(tmpPath);
    if (s) return { state: s, storageMode: 'tmp_fallback' };
  }
  return { state: createEmptyStore(), storageMode: cachedStorageMode };
}

async function persistStore(
  state: LearningStoreState
): Promise<'workspace_file' | 'tmp_fallback'> {
  state.updatedAt = new Date().toISOString();
  const payload = JSON.stringify(state, null, 2);

  const tryWriteAtomic = async (targetPath: string): Promise<boolean> => {
    const dir = path.dirname(targetPath);
    const tmpWrite = `${targetPath}.tmp.${process.pid}.${Date.now()}`;
    try {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(tmpWrite, payload, 'utf8');
      await fs.rename(tmpWrite, targetPath);
      return true;
    } catch {
      await fs.unlink(tmpWrite).catch(() => {});
      return false;
    }
  };

  if (await tryWriteAtomic(getWorkspaceTuningPath())) {
    cachedStorageMode = 'workspace_file';
    return 'workspace_file';
  }
  if (await tryWriteAtomic(getTmpTuningPath())) {
    cachedStorageMode = 'tmp_fallback';
    return 'tmp_fallback';
  }
  return 'tmp_fallback';
}

export function classifyProbeTriggers(probe: ExternalProbeReport | null): TriggerCategory[] {
  if (!probe) return [];
  const found = new Set<TriggerCategory>();
  const vis = probe.audioVisualForensics?.visual;
  const aud = probe.audioVisualForensics?.audio;
  const cl = probe.cleanliness;

  if (vis) {
    if (vis.hasPulldownDuplicates || vis.nearDuplicateFrameRatio >= 0.08) {
      found.add('pulldown_duplicates');
    }
    if (Boolean(vis.hasBlendedGhostFrames)) {
      found.add('blended_ghost_frames');
    }
    if (vis.isPlasticZeroGrain) {
      found.add('plastic_zero_grain');
    }
    if (vis.isZeroBFrames || !vis.hasBFrames) {
      found.add('zero_bframes');
    }
    if (vis.hasColorMatrixMismatch) {
      found.add('color_matrix');
    }
    if (vis.isSub1080pDiffusionRes) {
      found.add('resolution_sub1080');
    }
    if (vis.hasFfmpegMuxerBrand || vis.hasSpoofedMdtaBox) {
      found.add('container_brand');
    }
    if (vis.hasMoovFreeTombstone || vis.hasEmptyMetaTombstone || vis.moovFreeBoxCount > 0) {
      found.add('metadata_residual');
    }
  }

  if (cl) {
    if (!cl.isZeroSei || !cl.isZeroUuid || !cl.isZeroJumbf || !cl.isZeroAiVendor) {
      found.add('metadata_residual');
    }
  }

  if (aud && aud.hasAudio) {
    const joinedFlags = (aud.audioAiFlags || []).join(' ').toLowerCase();
    if (aud.digitalSilenceCount > 0) {
      found.add('audio_digital_silence');
    }
    if (aud.hasVocoderCanyon || joinedFlags.includes('cliff') || joinedFlags.includes('vocoder')) {
      found.add('audio_vocoder_cliff');
    }
    if (
      joinedFlags.includes('hiss') ||
      joinedFlags.includes('desis') ||
      (aud.noiseFloorDb > -36.5 && aud.highBand14kDb > -45.0)
    ) {
      found.add('audio_hiss');
    }
    if (
      joinedFlags.includes('stereo') ||
      joinedFlags.includes('mid/side') ||
      joinedFlags.includes('mono') ||
      aud.stereoSideGapDb > 26.5 ||
      aud.stereoSideGapDb < 1.2
    ) {
      found.add('audio_stereo_ms');
    }
  }

  // Fallback inspection on checklist text for any unmapped trigger
  const checklist = probe.ffprobeDiagnostic?.aiTriggerChecklist || [];
  if (checklist.length > 0 && found.size === 0) {
    for (const item of checklist) {
      const txt = `${item.title} ${item.detail}`.toLowerCase();
      if (txt.includes('duplikat') || txt.includes('pulldown') || txt.includes('cadence')) {
        found.add('pulldown_duplicates');
      } else if (txt.includes('ghost') || txt.includes('blend')) {
        found.add('blended_ghost_frames');
      } else if (txt.includes('b-frame') || txt.includes('bframe')) {
        found.add('zero_bframes');
      } else if (txt.includes('grain') || txt.includes('plastik') || txt.includes('mulus')) {
        found.add('plastic_zero_grain');
      } else if (txt.includes('vocoder') || txt.includes('cliff') || txt.includes('17k')) {
        found.add('audio_vocoder_cliff');
      } else if (txt.includes('silence') || txt.includes('hening')) {
        found.add('audio_digital_silence');
      } else if (txt.includes('hiss') || txt.includes('desis')) {
        found.add('audio_hiss');
      } else if (txt.includes('brand') || txt.includes('muxer')) {
        found.add('container_brand');
      } else if (txt.includes('sei') || txt.includes('uuid') || txt.includes('jumbf') || txt.includes('c2pa')) {
        found.add('metadata_residual');
      } else if (txt.includes('color') || txt.includes('bt709')) {
        found.add('color_matrix');
      } else if (txt.includes('1080') || txt.includes('resolusi')) {
        found.add('resolution_sub1080');
      } else {
        found.add('other');
      }
    }
  }

  return Array.from(found);
}

function computeSafeTuneStep(
  current: ProfileTuningDeltas,
  confirmedTriggers: TriggerCategory[],
  triggerCounts: Partial<Record<TriggerCategory, number>> = {},
  residualCounts: Partial<Record<TriggerCategory, number>> = {}
): {
  updated: ProfileTuningDeltas;
  changed: Partial<
    Pick<
      ProfileTuningDeltas,
      | 'grainMultDelta'
      | 'aqBiasDelta'
      | 'warpScaleDelta'
      | 'pinkScaleDelta'
      | 'bframeMinFloor'
      | 'preferMcfiDedup'
    >
  >;
} {
  const next: ProfileTuningDeltas = { ...current };
  const changed: Partial<
    Pick<
      ProfileTuningDeltas,
      | 'grainMultDelta'
      | 'aqBiasDelta'
      | 'warpScaleDelta'
      | 'pinkScaleDelta'
      | 'bframeMinFloor'
      | 'preferMcfiDedup'
    >
  > = {};

  for (const trig of confirmedTriggers) {
    if (trig === 'plastic_zero_grain') {
      const g = clamp(
        next.grainMultDelta + 0.04,
        TUNING_BOUNDS.grainMultDelta.min,
        TUNING_BOUNDS.grainMultDelta.max
      );
      if (g !== next.grainMultDelta) {
        next.grainMultDelta = g;
        changed.grainMultDelta = g;
      }
      const aq = clamp(
        next.aqBiasDelta + 0.02,
        TUNING_BOUNDS.aqBiasDelta.min,
        TUNING_BOUNDS.aqBiasDelta.max
      );
      if (aq !== next.aqBiasDelta) {
        next.aqBiasDelta = aq;
        changed.aqBiasDelta = aq;
      }
      const w = clamp(
        next.warpScaleDelta + 0.03,
        TUNING_BOUNDS.warpScaleDelta.min,
        TUNING_BOUNDS.warpScaleDelta.max
      );
      if (w !== next.warpScaleDelta) {
        next.warpScaleDelta = w;
        changed.warpScaleDelta = w;
      }
    } else if (trig === 'zero_bframes') {
      if (next.bframeMinFloor < 4) {
        next.bframeMinFloor = 4;
        changed.bframeMinFloor = 4;
      }
    } else if (trig === 'pulldown_duplicates') {
      const seenCount = Number(triggerCounts.pulldown_duplicates ?? 0);
      const resCount = Number(residualCounts.pulldown_duplicates ?? 0);
      if (!next.preferMcfiDedup && (seenCount >= 2 || resCount >= 1)) {
        next.preferMcfiDedup = true;
        changed.preferMcfiDedup = true;
      }
    } else if (trig === 'audio_digital_silence') {
      const p = clamp(
        next.pinkScaleDelta + 0.08,
        TUNING_BOUNDS.pinkScaleDelta.min,
        TUNING_BOUNDS.pinkScaleDelta.max
      );
      if (p !== next.pinkScaleDelta) {
        next.pinkScaleDelta = p;
        changed.pinkScaleDelta = p;
      }
    } else if (trig === 'audio_hiss') {
      const p = clamp(
        next.pinkScaleDelta - 0.06,
        TUNING_BOUNDS.pinkScaleDelta.min,
        TUNING_BOUNDS.pinkScaleDelta.max
      );
      if (p !== next.pinkScaleDelta) {
        next.pinkScaleDelta = p;
        changed.pinkScaleDelta = p;
      }
    }
  }

  if (Object.keys(changed).length > 0) {
    next.lastTunedAt = new Date().toISOString();
    next.tuneEvents += 1;
  }

  return { updated: sanitizeDeltas(next), changed };
}

function rebuildAdvisories(state: LearningStoreState): LearningAdvisory[] {
  const list: LearningAdvisory[] = [];
  const now = new Date().toISOString();

  for (const profile of CAMERA_PROFILE_IDS) {
    const seen = state.triggerStats[profile] || {};
    const residual = state.residualTriggerStats[profile] || {};
    const keys = Object.keys(seen) as TriggerCategory[];

    for (const trig of keys) {
      const count = Number(seen[trig] ?? 0);
      if (count <= 0) continue;
      const resCount = Number(residual[trig] ?? 0);
      const meta = TRIGGER_META[trig] || TRIGGER_META.other;
      let status: LearningAdvisory['status'] = 'monitoring';
      let severity: LearningAdvisory['severity'] = 'info';

      if (resCount >= 1 || (!meta.tunable && count >= 1)) {
        status = 'needs_code_review';
        severity = resCount >= 2 || !meta.tunable ? 'critical' : 'warning';
      } else if (
        meta.tunable &&
        trig === 'pulldown_duplicates' &&
        !state.profileTuning[profile].preferMcfiDedup &&
        count < 2
      ) {
        status = 'monitoring';
        severity = 'info';
      } else if (meta.tunable && count >= 1) {
        status = 'auto_tuned';
        severity = count >= 3 ? 'warning' : 'info';
      }

      list.push({
        id: `${profile}:${trig}`,
        profile,
        triggerCategory: trig,
        severity,
        status,
        occurrences: count,
        residualAfterHealCount: resCount,
        title: `${profile.toUpperCase()} · ${meta.label}`,
        recommendation: meta.recommendation,
        updatedAt: now,
      });
    }
  }

  list.sort((a, b) => {
    const sevRank = { critical: 3, warning: 2, info: 1 };
    const diff = sevRank[b.severity] - sevRank[a.severity];
    if (diff !== 0) return diff;
    return b.occurrences - a.occurrences;
  });

  return list.slice(0, 30);
}

export async function getProfileTuningOverrides(
  cameraProfile: string
): Promise<ProfileTuningDeltas> {
  const id = normalizeCameraProfileId(cameraProfile);
  const { state } = await resolveReadableStore();
  return sanitizeDeltas(state.profileTuning[id]);
}

export async function getLearningSummary(): Promise<LearningSummaryResponse> {
  const { state, storageMode } = await resolveReadableStore();
  return {
    storageMode,
    schemaVersion: state.schemaVersion,
    updatedAt: state.updatedAt,
    bounds: TUNING_BOUNDS,
    totals: state.totals,
    profileTuning: state.profileTuning,
    triggerStats: state.triggerStats,
    residualTriggerStats: state.residualTriggerStats,
    advisories: state.advisories,
    recentRuns: state.recentRuns,
  };
}

export async function recordProbeOutcomeAndAutoTune(input: {
  cameraProfile: string;
  mode: string;
  engine: string;
  initialProbe: ExternalProbeReport;
  finalProbe: ExternalProbeReport;
  healPasses: number;
  appliedActions: string[];
  fallbackReason?: string;
}): Promise<{
  initialTriggers: TriggerCategory[];
  remainingTriggers: TriggerCategory[];
  tuningApplied: LearningRunRecord['tuningApplied'];
  storageMode: 'workspace_file' | 'tmp_fallback';
}> {
  const profile = normalizeCameraProfileId(input.cameraProfile);
  const { state } = await resolveReadableStore();

  const initialTriggers = classifyProbeTriggers(input.initialProbe);
  const remainingTriggers = classifyProbeTriggers(input.finalProbe);
  const initialClean = Boolean(input.initialProbe.cleanliness?.overallClean);
  const finalClean = Boolean(input.finalProbe.cleanliness?.overallClean);
  const initialRisk = Number(input.initialProbe.audioVisualForensics?.aiRiskScore ?? 0);
  const finalRisk = Number(input.finalProbe.audioVisualForensics?.aiRiskScore ?? 0);

  state.totals.totalJobs += 1;
  state.totals.totalHealPasses += Math.max(0, Math.floor(input.healPasses || 0));
  if (initialClean) {
    state.totals.cleanFirstPass += 1;
  } else if (finalClean) {
    state.totals.healedClean += 1;
  } else {
    state.totals.residualAfterHeal += 1;
  }

  for (const trig of initialTriggers) {
    state.triggerStats[profile][trig] = (state.triggerStats[profile][trig] ?? 0) + 1;
  }
  for (const trig of remainingTriggers) {
    state.residualTriggerStats[profile][trig] =
      (state.residualTriggerStats[profile][trig] ?? 0) + 1;
  }

  // Only auto-tune from confirmed initial/residual triggers (strictly clamped safe step)
  const tuneTargets = Array.from(new Set([...initialTriggers, ...remainingTriggers]));
  const { updated, changed } =
    tuneTargets.length > 0
      ? computeSafeTuneStep(
          state.profileTuning[profile],
          tuneTargets,
          state.triggerStats[profile],
          state.residualTriggerStats[profile]
        )
      : { updated: state.profileTuning[profile], changed: {} };

  state.profileTuning[profile] = updated;
  state.advisories = rebuildAdvisories(state);

  const safeFallbackReason =
    typeof input.fallbackReason === 'string' && input.fallbackReason.trim().length > 0
      ? input.fallbackReason.replace(/\s+/g, ' ').trim().slice(0, 400)
      : undefined;

  const runRecord: LearningRunRecord = {
    id: `run_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: new Date().toISOString(),
    cameraProfile: profile,
    mode: input.mode,
    engine: input.engine,
    initialRisk,
    finalRisk,
    initialClean,
    finalClean,
    healPasses: Math.max(0, Math.floor(input.healPasses || 0)),
    initialTriggers,
    remainingTriggers,
    appliedActions: input.appliedActions.slice(0, 12),
    tuningApplied: changed,
    ...(safeFallbackReason ? { fallbackReason: safeFallbackReason } : {}),
  };
  state.recentRuns = [runRecord, ...state.recentRuns].slice(0, MAX_RECENT_RUNS);

  const storageMode = await persistStore(state);
  return {
    initialTriggers,
    remainingTriggers,
    tuningApplied: changed,
    storageMode,
  };
}

export async function resetTuningState(
  scope: 'profile' | 'all',
  cameraProfile?: string
): Promise<LearningSummaryResponse> {
  const { state } = await resolveReadableStore();

  if (scope === 'all') {
    for (const id of CAMERA_PROFILE_IDS) {
      state.profileTuning[id] = defaultProfileTuning();
    }
    state.advisories = rebuildAdvisories(state);
  } else {
    const id = normalizeCameraProfileId(cameraProfile);
    state.profileTuning[id] = defaultProfileTuning();
    state.advisories = rebuildAdvisories(state);
  }

  const storageMode = await persistStore(state);
  return {
    storageMode,
    schemaVersion: state.schemaVersion,
    updatedAt: state.updatedAt,
    bounds: TUNING_BOUNDS,
    totals: state.totals,
    profileTuning: state.profileTuning,
    triggerStats: state.triggerStats,
    residualTriggerStats: state.residualTriggerStats,
    advisories: state.advisories,
    recentRuns: state.recentRuns,
  };
}
