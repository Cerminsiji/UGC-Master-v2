import crypto from 'node:crypto';
import policyData from '@/data/metacleaner-policy.json';

export type AudioRoute =
  | 'preserve_music_ambient'
  | 'quiet_dry_vocal_room'
  | 'vocoder_cliff_repair'
  | 'denoise_hissy_input'
  | 'muted_hf_hiss';

export interface ContainerSpec {
  label?: string;
  majorBrand: string;
  compatibleBrands: string;
  minorVersion: string;
  videoHandler: string;
  audioHandler: string;
  language?: string;
  videoTimescale?: number;
  maxWidth: number;
  maxHeight: number;
  bframes?: number;
  refs?: number;
  keyintBias?: number;
  aqBias?: number;
  grainMult?: number;
  casScale?: number;
  unsharpScale?: number;
  contrastOffset?: number;
  saturationMult?: number;
  gammaOffset?: number;
  wbRMult?: number;
  wbGMult?: number;
  wbBMult?: number;
  vignetteAngle?: number;
  aacBitrate?: string;
  audioWarmthTiltDb?: number;
}

export interface PolicyInputMetrics {
  width?: number;
  height?: number;
  durationSec?: number;
  srcFps?: number;
  avgLuma?: number;
  entropyY?: number;
  avgTemporalDiff?: number;
  audioNfDb?: number;
  audioHi14Db?: number;
  audioHi17Db?: number;
  audioMeanDb?: number;
  audioLowDb?: number;
  audioMsGap?: number;
  channels?: number;
  digitalSilences?: number;
  suppressHfHiss?: boolean;
  speechGainDb?: number;
  hasAudio?: boolean;
}

export interface MatchedReference {
  id: string;
  category: string;
  label: string;
  similarity: number;
  distance: number;
}

export interface CurveOutputs {
  aqStrength: number;
  grainBias: number;
  warpBasePx: number;
  warpMotionScale: number;
  effectiveWarpPx: number;
  keyint: number;
  casStrength: number;
  bitBudgetBoost: number;
  cadenceRisk: number;
  nfRoomScale: number;
  voiceBedScale: number;
  exciterFactor: number;
  stereoWidthFactor: number;
}

export interface DecisionPlan {
  policyVersion: string;
  calibrationMode: string;
  empiricalBenchmarkRun: boolean;
  confidence: number;
  reasons: string[];
  archetype: string;
  cameraProfile: string;
  audioRoute: AudioRoute;
  containerSpec: ContainerSpec;
  matchedReference: MatchedReference;
  curveOutputs: CurveOutputs;
  cadenceRisk: 'low' | 'medium' | 'high';
  basePinkScale: number;
  maxPinkScale: number;
  baseAirScale: number;
  enableVoiceHumanizerAir: boolean;
  enableExciter: boolean;
  useAdaptiveDenoise: boolean;
  roomBedLowpassHz: number;
}

export const METACLEANER_POLICY = policyData;

export function evalCurve(points: number[][] | undefined, x: number, fallback = 0): number {
  if (!points || points.length === 0) return fallback;
  if (x <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    if (x <= x1) {
      const span = x1 - x0;
      if (span <= 1e-9) return y1;
      const t = (x - x0) / span;
      return y0 + t * (y1 - y0);
    }
  }
  return points[points.length - 1][1];
}

export function matchReferenceProfile(metrics: PolicyInputMetrics = {}): MatchedReference {
  const refs = (policyData as any).referenceProfiles as Array<{
    id: string;
    category: string;
    label: string;
    features: Record<string, number>;
  }> | undefined;
  if (!refs || refs.length === 0) {
    return { id: 'default', category: 'unknown', label: 'Default', similarity: 0.5, distance: 1.0 };
  }

  const dims: Array<[number | undefined, string, number, number, number]> = [
    [metrics.srcFps, 'srcFps', 12.0, 1.35, 30.0],
    [metrics.avgLuma, 'avgLuma', 60.0, 0.85, 125.0],
    [metrics.entropyY, 'entropyY', 0.14, 1.15, 0.88],
    [metrics.avgTemporalDiff, 'avgTemporalDiff', 4.0, 1.05, 2.5],
    [metrics.audioNfDb, 'audioNfDb', 22.0, 1.45, -55.0],
    [metrics.audioHi14Db, 'audioHi14Db', 14.0, 1.05, -58.0],
    [metrics.audioHi17Db, 'audioHi17Db', 16.0, 1.15, -68.0],
    [metrics.audioMsGap, 'audioMsGap', 10.0, 1.0, 18.0],
    [metrics.digitalSilences, 'digitalSilences', 1.2, 1.35, 0.0],
  ];

  let best: MatchedReference | null = null;
  let bestDist = Infinity;
  for (const ref of refs) {
    let sqSum = 0;
    let wSum = 0;
    for (const [raw, key, scale, weight, defVal] of dims) {
      if (raw === undefined || raw === null || !Number.isFinite(Number(raw))) continue;
      const rv = Number(ref.features[key] ?? defVal);
      const normD = (Number(raw) - rv) / scale;
      sqSum += weight * normD * normD;
      wSum += weight;
    }
    const dist = wSum > 0 ? Math.sqrt(sqSum / wSum) : 1.0;
    if (dist < bestDist) {
      bestDist = dist;
      const sim = Math.exp(-0.55 * dist);
      best = {
        id: ref.id,
        category: ref.category,
        label: ref.label,
        similarity: Number(Math.max(0.05, Math.min(0.99, sim)).toFixed(3)),
        distance: Number(dist.toFixed(3)),
      };
    }
  }
  return best || { id: 'default', category: 'unknown', label: 'Default', similarity: 0.5, distance: 1.0 };
}

function computeCurveOutputs(metrics: PolicyInputMetrics = {}): CurveOutputs {
  const curves = (policyData as any).curves || {};
  const targetFps = Number(policyData.thresholds.video.targetFps ?? 30);

  const avgLuma = Number(metrics.avgLuma ?? 120);
  const entropyY = Number(metrics.entropyY ?? 0.85);
  const avgTdiff = Number(metrics.avgTemporalDiff ?? 1.5);
  const srcFps = Number(metrics.srcFps ?? targetFps);
  const audioNfDb = Number(metrics.audioNfDb ?? -60);
  const audioMeanDb = Number(metrics.audioMeanDb ?? -22);
  const audioHi17Db = Number(metrics.audioHi17Db ?? -80);
  const audioMsGap = Number(metrics.audioMsGap ?? 12);
  const fpsRatio = targetFps > 0 && srcFps > 0 ? srcFps / targetFps : 1.0;

  const aqStrength = evalCurve(curves.lumaToAqStrength, avgLuma, 1.12);
  const grainBias = evalCurve(curves.lumaToGrainBias, avgLuma, 1.0);
  const warpBasePx = evalCurve(curves.entropyToWarpBase, entropyY, 2.35);
  const warpMotionScale = evalCurve(curves.motionToWarpScale, avgTdiff, 0.96);
  const keyint = evalCurve(curves.motionToKeyint, avgTdiff, 60);
  const casStrength = evalCurve(curves.motionToCasStrength, avgTdiff, 0.095);
  const bitBudgetBoost = evalCurve(curves.entropyToBitBudgetBoost, entropyY, 1.08);
  const cadenceRisk = evalCurve(curves.fpsRatioToCadenceRisk, fpsRatio, 0.05);
  const nfRoomScale = evalCurve(curves.nfToRoomBedScale, audioNfDb, 0.65);
  const voiceBedScale = evalCurve(curves.voiceToBedScale, audioMeanDb, 1.0);
  const exciterFactor = evalCurve(curves.hi17DeficitToExciterFactor, audioHi17Db, 0.0);
  const stereoWidthFactor = evalCurve(curves.msGapToStereoWidth, audioMsGap, 1.0);

  return {
    aqStrength: Number(aqStrength.toFixed(3)),
    grainBias: Number(grainBias.toFixed(3)),
    warpBasePx: Number(warpBasePx.toFixed(3)),
    warpMotionScale: Number(warpMotionScale.toFixed(3)),
    effectiveWarpPx: Number(Math.max(1.35, Math.min(3.4, warpBasePx * warpMotionScale)).toFixed(2)),
    keyint: Number(keyint.toFixed(1)),
    casStrength: Number(Math.max(0.075, Math.min(0.12, casStrength)).toFixed(3)),
    bitBudgetBoost: Number(Math.max(1.0, Math.min(1.22, bitBudgetBoost)).toFixed(3)),
    cadenceRisk: Number(Math.max(0.0, Math.min(1.0, cadenceRisk)).toFixed(3)),
    nfRoomScale: Number(Math.max(0.0, Math.min(1.25, nfRoomScale)).toFixed(3)),
    voiceBedScale: Number(Math.max(0.7, Math.min(1.15, voiceBedScale)).toFixed(3)),
    exciterFactor: Number(Math.max(0.0, Math.min(1.0, exciterFactor)).toFixed(3)),
    stereoWidthFactor: Number(Math.max(0.65, Math.min(1.45, stereoWidthFactor)).toFixed(3)),
  };
}

export function getContainerSpec(cameraProfile = 'apple'): ContainerSpec {
  const profiles = policyData.containerProfiles as Record<string, ContainerSpec>;
  const key = String(cameraProfile || 'apple').toLowerCase();
  return { ...(profiles[key] || profiles.apple) };
}

function digestForKey(seedKey: string): Buffer {
  return crypto.createHash('sha256').update(seedKey, 'utf8').digest();
}

function detUnit(dg: Buffer, slot: number): number {
  const b0 = dg[(slot * 2) % dg.length];
  const b1 = dg[(slot * 2 + 1) % dg.length];
  return ((b0 << 8) | b1) / 65535;
}

export function detRange(dg: Buffer, slot: number, lo: number, hi: number, decimals = 3): number {
  return Number((lo + detUnit(dg, slot) * (hi - lo)).toFixed(decimals));
}

export function detInt(dg: Buffer, slot: number, lo: number, hi: number): number {
  if (hi <= lo) return lo;
  return lo + Math.floor(detUnit(dg, slot) * (hi - lo + 1) * 0.999999);
}

export function detSeed(dg: Buffer, slot: number): number {
  const off = (slot * 4) % (dg.length - 4);
  return 100000 + (dg.readUInt32BE(off) % 899999);
}

export function buildDecisionPlan(
  metrics: PolicyInputMetrics = {},
  cameraProfile = 'apple'
): DecisionPlan {
  const vt = policyData.thresholds.video;
  const at = policyData.thresholds.audio;
  const routes = policyData.audioRoutes as Record<string, any>;

  const curveOutputs = computeCurveOutputs(metrics);
  const matchedReference = matchReferenceProfile(metrics);

  const avgLuma = Number(metrics.avgLuma ?? 120);
  const entropyY = Number(metrics.entropyY ?? 0.85);
  const avgTdiff = Number(metrics.avgTemporalDiff ?? 1.5);
  const audioNfDb = Number(metrics.audioNfDb ?? -60);
  const audioHi14Db = Number(metrics.audioHi14Db ?? -65);
  const audioHi17Db = Number(metrics.audioHi17Db ?? -80);
  const audioMeanDb = Number(metrics.audioMeanDb ?? -22);
  const audioLowDb = Number(metrics.audioLowDb ?? audioMeanDb);
  const audioMsGap = Number(metrics.audioMsGap ?? 10);
  const digitalSilences = Number(metrics.digitalSilences ?? 0);
  const suppressHfHiss = Boolean(metrics.suppressHfHiss);

  const isDark = avgLuma < vt.darkLumaMax;
  const isBright = avgLuma > vt.brightLumaMin;
  const isPlastic =
    (entropyY >= 0 && entropyY < vt.plasticEntropyMax) ||
    (avgTdiff >= 0 && avgTdiff < vt.plasticTemporalDiffMax);
  const isHighMotion = avgTdiff >= vt.highMotionTemporalDiffMin;

  const hasElevatedFloor = !suppressHfHiss && audioNfDb > at.elevatedFloorDb && digitalSilences === 0;
  const isContinuousBgm =
    !suppressHfHiss &&
    digitalSilences === 0 &&
    audioNfDb > at.continuousBgmFloorDb &&
    audioLowDb - audioHi14Db >= at.continuousBgmLowToHi14GapDb &&
    audioHi14Db < at.continuousBgmHi14MaxDb;
  const hasRealHfHiss =
    !suppressHfHiss &&
    digitalSilences === 0 &&
    ((audioNfDb > at.hissFloorDb && audioHi14Db > at.hissHi14Db) ||
      (audioNfDb > at.hissFlatFloorDb &&
        (audioHi14Db > at.hissFlatHi14Db || audioLowDb - audioHi14Db < at.hissFlatLowToHi14GapDb)));
  const hasNativeAir =
    !suppressHfHiss &&
    audioHi17Db >= at.nativeAirHi17MinDb &&
    audioMeanDb - audioHi17Db < at.nativeAirCliffMaxDb;
  const hasVocoderCliff =
    !suppressHfHiss &&
    audioHi17Db <= at.vocoderCliffHi17MaxDb &&
    audioHi14Db <= at.vocoderCliffHi14MaxDb;

  const reasons: string[] = [];
  let audioRoute: AudioRoute;
  if (suppressHfHiss) {
    audioRoute = 'muted_hf_hiss';
    reasons.push('audio:hf_hiss_on_quiet_clip');
  } else if (hasRealHfHiss) {
    audioRoute = 'denoise_hissy_input';
    reasons.push(`audio:real_hf_hiss(nf=${audioNfDb.toFixed(1)},hi14=${audioHi14Db.toFixed(1)})`);
  } else if (isContinuousBgm || (hasElevatedFloor && hasNativeAir && !hasVocoderCliff)) {
    audioRoute = 'preserve_music_ambient';
    reasons.push(`audio:clean_bgm_or_ambient(nf=${audioNfDb.toFixed(1)},hi17=${audioHi17Db.toFixed(1)})`);
  } else if (hasVocoderCliff) {
    audioRoute = 'vocoder_cliff_repair';
    reasons.push(`audio:vocoder_cliff(hi14=${audioHi14Db.toFixed(1)},hi17=${audioHi17Db.toFixed(1)})`);
  } else {
    audioRoute = 'quiet_dry_vocal_room';
    reasons.push(`audio:dry_vocal_zero_hiss(nf=${audioNfDb.toFixed(1)},sil=${digitalSilences})`);
  }

  const routeCfg = routes[audioRoute];
  let basePinkScale = Number(routeCfg.basePinkScale);
  if (audioRoute === 'quiet_dry_vocal_room' || audioRoute === 'vocoder_cliff_repair' || audioRoute === 'muted_hf_hiss') {
    basePinkScale = Number(
      Math.max(0.2, Math.min(Number(routeCfg.maxPinkScale), Math.max(basePinkScale * 0.55, curveOutputs.nfRoomScale))).toFixed(3)
    );
    if (digitalSilences > 0) {
      basePinkScale = Number(Math.max(basePinkScale, Number(routeCfg.basePinkScale)).toFixed(3));
    }
  }

  const normalizedCam = String(cameraProfile || 'apple').toLowerCase();
  const containerSpec = getContainerSpec(normalizedCam);
  if (curveOutputs.cadenceRisk >= 0.55) {
    reasons.push(`video:fractional_fps_mcfi(risk=${curveOutputs.cadenceRisk.toFixed(2)})`);
  }
  if (isPlastic) reasons.push(`video:plastic_low_grain(ent=${entropyY.toFixed(3)},tdiff=${avgTdiff.toFixed(2)})`);
  if (isHighMotion) reasons.push(`video:high_motion(tdiff=${avgTdiff.toFixed(2)},warp=${curveOutputs.effectiveWarpPx.toFixed(2)}px)`);
  if (isDark) reasons.push(`video:dark_luma(${avgLuma.toFixed(1)},aq=${curveOutputs.aqStrength.toFixed(2)})`);
  else if (isBright) reasons.push(`video:bright_luma(${avgLuma.toFixed(1)})`);
  if (audioMsGap >= Number((at as any).pseudoMonoMsGapMin ?? 26.0)) {
    reasons.push(`audio:pseudo_mono_widen(ms=${audioMsGap.toFixed(1)}dB,w=${curveOutputs.stereoWidthFactor.toFixed(2)})`);
  }
  reasons.push(`ref:${matchedReference.id}(sim=${matchedReference.similarity.toFixed(2)})`);
  reasons.push(
    `cam:${normalizedCam}(${containerSpec.majorBrand}/${containerSpec.videoHandler}/ts=${containerSpec.videoTimescale ?? 90000}/refs=${containerSpec.refs ?? 3})`
  );

  const archetype =
    (isDark ? 'dark_' : isBright ? 'bright_' : 'balanced_') +
    (isPlastic ? 'plastic' : isHighMotion ? 'motion' : 'standard');

  const presentKeys = [
    metrics.avgLuma,
    metrics.entropyY,
    metrics.avgTemporalDiff,
    metrics.audioNfDb,
    metrics.audioHi14Db,
    metrics.audioHi17Db,
    metrics.audioMeanDb,
    metrics.durationSec,
    metrics.srcFps,
  ].filter((v) => v !== undefined && v !== null).length;
  const completeness = presentKeys / 9;
  let confidence = 0.38 + 0.36 * completeness + 0.16 * matchedReference.similarity + (reasons.length >= 2 ? 0.04 : 0);
  if (metrics.hasAudio === false) confidence = Math.min(confidence, 0.85);
  confidence = Number(Math.max(0.35, Math.min(0.95, confidence)).toFixed(3));

  const cadenceRisk: 'low' | 'medium' | 'high' =
    curveOutputs.cadenceRisk >= 0.6 ? 'high' : curveOutputs.cadenceRisk >= 0.25 ? 'medium' : 'low';

  return {
    policyVersion: policyData.policyVersion,
    calibrationMode: policyData.calibrationStatus.mode,
    empiricalBenchmarkRun: Boolean(policyData.calibrationStatus.empiricalBenchmarkRun),
    confidence,
    reasons,
    archetype,
    cameraProfile: normalizedCam,
    audioRoute,
    containerSpec,
    matchedReference,
    curveOutputs,
    cadenceRisk,
    basePinkScale,
    maxPinkScale: Number(routeCfg.maxPinkScale),
    baseAirScale: Number(routeCfg.baseAirScale),
    enableVoiceHumanizerAir: Boolean(routeCfg.enableVoiceHumanizerAir),
    enableExciter: Boolean(routeCfg.enableExciter),
    useAdaptiveDenoise: Boolean(routeCfg.enableAdaptiveDenoise),
    roomBedLowpassHz: Number(at.roomBedLowpassHz),
  };
}

export function resolveDeterministicVideoSeed(
  synthidScrambleMode = 'aggressive',
  humanizationPreset = 'full_human',
  metrics: PolicyInputMetrics = {},
  cameraProfile = 'apple'
): Buffer {
  const key = [
    'mc_v3',
    String(cameraProfile || 'apple').toLowerCase(),
    `${metrics.width ?? 0}x${metrics.height ?? 0}`,
    (metrics.durationSec ?? 0).toFixed(3),
    (metrics.srcFps ?? 0).toFixed(3),
    (metrics.avgLuma ?? 120).toFixed(1),
    (metrics.entropyY ?? 0.85).toFixed(4),
    (metrics.avgTemporalDiff ?? 1.5).toFixed(3),
    synthidScrambleMode,
    humanizationPreset,
  ].join(':');
  return digestForKey(key);
}

export function resolveAudioAirFromPolicy(
  audioRoute: AudioRoute = 'quiet_dry_vocal_room',
  expectedVoiceDb = -22.0,
  inputHi14Db = -65.0,
  inputHi17Db = -80.0,
  pinkScale = 1.0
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
  const curves = (policyData as any).curves || {};
  const routes = policyData.audioRoutes as Record<string, any>;
  const cfg = routes[audioRoute] || routes.quiet_dry_vocal_room;
  const clampedScale = Math.max(0, Math.min(Number(cfg.maxPinkScale ?? 1.5), pinkScale));
  const voiceScale = evalCurve(curves.voiceToBedScale, expectedVoiceDb, 1.0);
  const pinkAmp = Number((Number(cfg.pinkAmpBase ?? 0) * voiceScale * clampedScale).toFixed(6));
  const brownAmp = Number((Number(cfg.brownAmpBase ?? 0) * voiceScale * clampedScale).toFixed(6));

  if (!cfg.enableExciter) {
    return {
      pinkAmp,
      brownAmp,
      wMidAmp: 0,
      wHiAmp: 0,
      exAmount: 0,
      exDrive: 1,
      exBlend: 0,
      exFreq: Number(cfg.exciterFreqHz ?? 7200),
    };
  }

  const effHi17 = Math.min(inputHi17Db, inputHi14Db - 2.5);
  const factor = evalCurve(curves.hi17DeficitToExciterFactor, effHi17, 0.0);
  const quietDamp = expectedVoiceDb < -28.0 ? 0.35 : 1.0;
  return {
    pinkAmp,
    brownAmp,
    wMidAmp: 0,
    wHiAmp: 0,
    exAmount: Number(Math.min(Number(cfg.exciterAmountCap ?? 0.16), (0.06 + 0.1 * factor) * quietDamp).toFixed(2)),
    exDrive: Number(Math.min(Number(cfg.exciterDriveCap ?? 1.05), 1.02 + 0.03 * factor).toFixed(2)),
    exBlend: Number(Math.min(Number(cfg.exciterBlendCap ?? 0.1), (0.04 + 0.06 * factor) * quietDamp).toFixed(2)),
    exFreq: Number(cfg.exciterFreqHz ?? 7200),
  };
}
