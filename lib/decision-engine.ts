import crypto from 'node:crypto';
import policyData from '@/data/metacleaner-policy.json';

export type AudioRoute =
  | 'preserve_music_ambient'
  | 'quiet_dry_vocal_room'
  | 'vocoder_cliff_repair'
  | 'denoise_hissy_input'
  | 'muted_hf_hiss';

export interface ContainerSpec {
  majorBrand: string;
  compatibleBrands: string;
  minorVersion: string;
  videoHandler: string;
  audioHandler: string;
  maxWidth: number;
  maxHeight: number;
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

export interface DecisionPlan {
  policyVersion: string;
  calibrationMode: string;
  empiricalBenchmarkRun: boolean;
  confidence: number;
  reasons: string[];
  archetype: string;
  audioRoute: AudioRoute;
  containerSpec: ContainerSpec;
  basePinkScale: number;
  maxPinkScale: number;
  baseAirScale: number;
  enableVoiceHumanizerAir: boolean;
  enableExciter: boolean;
  useAdaptiveDenoise: boolean;
  roomBedLowpassHz: number;
}

export const METACLEANER_POLICY = policyData;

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

  const avgLuma = Number(metrics.avgLuma ?? 120);
  const entropyY = Number(metrics.entropyY ?? 0.85);
  const avgTdiff = Number(metrics.avgTemporalDiff ?? 1.5);
  const audioNfDb = Number(metrics.audioNfDb ?? -60);
  const audioHi14Db = Number(metrics.audioHi14Db ?? -65);
  const audioHi17Db = Number(metrics.audioHi17Db ?? -80);
  const audioMeanDb = Number(metrics.audioMeanDb ?? -22);
  const audioLowDb = Number(metrics.audioLowDb ?? audioMeanDb);
  const channels = Number(metrics.channels ?? 2);
  const digitalSilences = Number(metrics.digitalSilences ?? 0);
  const suppressHfHiss = Boolean(metrics.suppressHfHiss);
  const speechGainDb = suppressHfHiss ? 0 : Number(metrics.speechGainDb ?? 0);

  const isDark = avgLuma < vt.darkLumaMax;
  const isBright = avgLuma > vt.brightLumaMin;
  const isPlastic =
    (entropyY > 0 && entropyY < vt.plasticEntropyMax) ||
    (avgTdiff > 0 && avgTdiff < vt.plasticTemporalDiffMax);
  const isHighMotion = avgTdiff >= vt.highMotionTemporalDiffMin;

  const baseVoiceRef = suppressHfHiss ? audioLowDb : audioMeanDb;
  const monoComp = channels === 1 ? at.monoCompDb : 0;
  const expectedVoiceDb = baseVoiceRef + speechGainDb - monoComp;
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
  const containerSpec = getContainerSpec(cameraProfile);
  if (isPlastic) reasons.push(`video:plastic_low_grain(ent=${entropyY.toFixed(3)},tdiff=${avgTdiff.toFixed(2)})`);
  if (isHighMotion) reasons.push(`video:high_motion(tdiff=${avgTdiff.toFixed(2)})`);
  if (isDark) reasons.push(`video:dark_luma(${avgLuma.toFixed(1)})`);
  else if (isBright) reasons.push(`video:bright_luma(${avgLuma.toFixed(1)})`);
  reasons.push(`container:${containerSpec.majorBrand}:${containerSpec.videoHandler}`);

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
  let confidence = 0.42 + 0.46 * completeness + (reasons.length >= 2 ? 0.04 : 0);
  if (metrics.hasAudio === false) confidence = Math.min(confidence, 0.85);
  confidence = Number(Math.max(0.35, Math.min(0.96, confidence)).toFixed(3));

  return {
    policyVersion: policyData.policyVersion,
    calibrationMode: policyData.calibrationStatus.mode,
    empiricalBenchmarkRun: Boolean(policyData.calibrationStatus.empiricalBenchmarkRun),
    confidence,
    reasons,
    archetype,
    audioRoute,
    containerSpec,
    basePinkScale: Number(routeCfg.basePinkScale),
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
  metrics: PolicyInputMetrics = {}
): Buffer {
  const key = [
    'mc_v1',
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
  const routes = policyData.audioRoutes as Record<string, any>;
  const cfg = routes[audioRoute] || routes.quiet_dry_vocal_room;
  const clampedScale = Math.max(0, Math.min(Number(cfg.maxPinkScale ?? 0.95), pinkScale));
  const voiceScale = Math.max(0.75, Math.min(1.15, Math.pow(10, (expectedVoiceDb + 22.0) / 40.0)));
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
  const deficit17 = Math.max(0, -56.0 - effHi17);
  const factor = Math.min(1, deficit17 / 22.0);
  const quietDamp = expectedVoiceDb < -28.0 ? 0.35 : 1.0;
  return {
    pinkAmp,
    brownAmp,
    wMidAmp: 0,
    wHiAmp: 0,
    exAmount: Number(Math.min(Number(cfg.exciterAmountCap ?? 0.16), (0.06 + 0.10 * factor) * quietDamp).toFixed(2)),
    exDrive: Number(Math.min(Number(cfg.exciterDriveCap ?? 1.05), 1.02 + 0.03 * factor).toFixed(2)),
    exBlend: Number(Math.min(Number(cfg.exciterBlendCap ?? 0.10), (0.04 + 0.06 * factor) * quietDamp).toFixed(2)),
    exFreq: Number(cfg.exciterFreqHz ?? 7200),
  };
}
