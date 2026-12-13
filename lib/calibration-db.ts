import * as fs from 'fs';
import * as path from 'path';

export interface CalibrationSample {
  id: string;
  created_at: string;
  pipeline_version: string;
  git_commit: string;
  source_type: string; // google_flow, veo, kling, runway, kamera, screen_record, unknown
  input_hash: string;
  output_hash: string;
  duration_sec: number;
  width: number;
  height: number;
  fps: number;
  vfr: boolean;
  rotation: number;
  sar: string;
  codec: string;
  pixel_format: string;
  bit_depth: number;
  color_primaries: string;
  color_transfer: string;
  color_range: string;
  hdr: boolean;
  bitrate: number;
  bits_per_pixel: number;
  archetype: string;
  mode: string; // safe, balanced, aggressive
  status: string; // pending_label, success, residual_pattern, too_weak, too_aggressive, quality_damaged, failed, degraded
}

export interface InputProfileRecord {
  sample_id: string;
  sampling_segments: string[];
  luma_mean: number;
  luma_variance: number;
  entropy: number;
  noise_score: number;
  blur_score: number;
  sharpness_score: number;
  edge_density: number;
  text_risk_score: number;
  small_text_score: number;
  motion_score: number;
  scene_cut_count: number;
  freeze_ratio: number;
  black_ratio: number;
  color_histogram_signature: number[];
  spatial_frequency_signature: number[];
  temporal_pattern_signature: number[];
  residual_pattern_score_before: number;
  residual_pattern_type: string;
  audio_present: boolean;
  channel_layout: string;
  lufs: number;
  true_peak: number;
  rms: number;
  noise_floor: number;
  snr: number;
  clipping_ratio: number;
  silence_ratio: number;
  hf_energy: number;
  audio_class: string; // speech, music, mixed, silence, unknown
  confidence: number;
  probe_errors: string[];
}

export interface CleaningAttemptRecord {
  id: string;
  sample_id: string;
  attempt_number: number;
  decision_source: string; // calibration_match, rule_fallback, manual_override
  matched_sample_ids: string[];
  similarity_score: number;
  decision_confidence: number;
  warp_strength: number;
  warp_frequency: number;
  warp_edge_guard: boolean;
  grain_pre: number;
  grain_post: number;
  grain_temporal: number;
  grain_chroma: number;
  cas_strength: number;
  unsharp_luma: number;
  unsharp_chroma: number;
  curves_r: string;
  curves_g: string;
  curves_b: string;
  hue_shift: number;
  saturation: number;
  contrast: number;
  fps_conversion: string;
  interpolation_method: string;
  crf: string;
  encoder_preset: string;
  psy_rd: string;
  rc_lookahead: number;
  trellis: number;
  subme: number;
  me_method: string;
  audio_gain: number;
  pitch_shift: number;
  eq_profile: string;
  compressor: boolean;
  limiter: boolean;
  pink_noise_level: number;
  brown_noise_level: number;
  room_air_level: number;
  hf_air_level: number;
  random_seed: number;
  random_bound: number;
  quality_budget: Record<string, any>;
  active_guards: string[];
  ffmpeg_filter_graph: string;
}

export interface OutputMeasurementRecord {
  attempt_id: string;
  output_duration: number;
  width: number;
  height: number;
  fps: number;
  codec: string;
  audio_present: boolean;
  audio_sync_offset_ms: number;
  residual_pattern_score_after: number;
  residual_pattern_reduction_percent: number;
  ssim: number;
  psnr: number;
  sharpness_delta: number;
  noise_delta: number;
  color_delta: number;
  text_readability_score: number;
  ghosting_score: number;
  flicker_score: number;
  blocking_score: number;
  lufs_after: number;
  true_peak_after: number;
  noise_floor_after: number;
  hiss_score: number;
  file_size: number;
  bitrate_after: number;
  validation_status: string; // pass, degraded, fail
  validation_errors: string[];
}

export interface ManualLabelRecord {
  sample_id: string;
  attempt_id: string;
  label: string; // berhasil, pola_masih_ada, kurang_kuat, terlalu_agresif, teks_rusak, audio_rusak, kualitas_turun
  notes: string;
  platform_test_result: string;
  labeled_at: string;
}

export interface CalibrationRuleRecord {
  id: string;
  rule_version: string;
  input_conditions: Record<string, any>;
  min_params: Record<string, any>;
  max_params: Record<string, any>;
  target_params: Record<string, any>;
  quality_budget: Record<string, any>;
  supporting_samples_count: number;
  success_rate: number;
  confidence: number;
  is_active: boolean;
  derived_from_sample_ids: string[];
}

export interface CalibrationDatabaseSchema {
  samples: CalibrationSample[];
  input_profiles: InputProfileRecord[];
  cleaning_attempts: CleaningAttemptRecord[];
  output_measurements: OutputMeasurementRecord[];
  manual_labels: ManualLabelRecord[];
  calibration_rules: CalibrationRuleRecord[];
}

const DB_FILE_PATH = path.join(process.cwd(), 'data', 'metacleaner_calibration.json');

function ensureDirExists() {
  const dir = path.dirname(DB_FILE_PATH);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function loadCalibrationDatabase(): CalibrationDatabaseSchema {
  try {
    ensureDirExists();
    if (fs.existsSync(DB_FILE_PATH)) {
      const raw = fs.readFileSync(DB_FILE_PATH, 'utf8');
      const data = JSON.parse(raw);
      return {
        samples: Array.isArray(data.samples) ? data.samples : [],
        input_profiles: Array.isArray(data.input_profiles) ? data.input_profiles : [],
        cleaning_attempts: Array.isArray(data.cleaning_attempts) ? data.cleaning_attempts : [],
        output_measurements: Array.isArray(data.output_measurements) ? data.output_measurements : [],
        manual_labels: Array.isArray(data.manual_labels) ? data.manual_labels : [],
        calibration_rules: Array.isArray(data.calibration_rules) ? data.calibration_rules : [],
      };
    }
  } catch (err) {
    console.error('Error loading calibration DB:', err);
  }
  return {
    samples: [],
    input_profiles: [],
    cleaning_attempts: [],
    output_measurements: [],
    manual_labels: [],
    calibration_rules: [],
  };
}

export function saveCalibrationDatabase(db: CalibrationDatabaseSchema): void {
  try {
    ensureDirExists();
    const tempPath = `${DB_FILE_PATH}.${Date.now()}.tmp`;
    fs.writeFileSync(tempPath, JSON.stringify(db, null, 2), 'utf8');
    fs.renameSync(tempPath, DB_FILE_PATH);
  } catch (err) {
    console.error('Error saving calibration DB:', err);
  }
}

export function addCalibrationJobRecord(
  sample: CalibrationSample,
  profile: InputProfileRecord,
  attempts: CleaningAttemptRecord[],
  measurements: OutputMeasurementRecord[]
): void {
  const db = loadCalibrationDatabase();
  // Remove existing sample with same id if any
  db.samples = db.samples.filter((s) => s.id !== sample.id);
  db.input_profiles = db.input_profiles.filter((p) => p.sample_id !== sample.id);
  db.cleaning_attempts = db.cleaning_attempts.filter((a) => a.sample_id !== sample.id);
  
  const attemptIds = new Set(attempts.map((a) => a.id));
  db.output_measurements = db.output_measurements.filter((m) => !attemptIds.has(m.attempt_id));

  db.samples.push(sample);
  db.input_profiles.push(profile);
  db.cleaning_attempts.push(...attempts);
  db.output_measurements.push(...measurements);

  saveCalibrationDatabase(db);
}

export function addManualLabel(labelRecord: ManualLabelRecord): void {
  const db = loadCalibrationDatabase();
  db.manual_labels = db.manual_labels.filter((l) => l.sample_id !== labelRecord.sample_id);
  db.manual_labels.push(labelRecord);

  // Update sample status based on label
  const sample = db.samples.find((s) => s.id === labelRecord.sample_id);
  if (sample) {
    if (labelRecord.label === 'berhasil') sample.status = 'success';
    else if (labelRecord.label === 'pola_masih_ada') sample.status = 'residual_pattern';
    else if (labelRecord.label === 'kurang_kuat') sample.status = 'too_weak';
    else if (labelRecord.label === 'terlalu_agresif') sample.status = 'too_aggressive';
    else if (labelRecord.label === 'kualitas_turun' || labelRecord.label === 'teks_rusak' || labelRecord.label === 'audio_rusak') {
      sample.status = 'quality_damaged';
    }
  }

  saveCalibrationDatabase(db);
}

export function findSimilarCalibrationAttempts(
  targetProfile: InputProfileRecord,
  targetSample: Partial<CalibrationSample>,
  limit = 5
): { attempt: CleaningAttemptRecord; sample: CalibrationSample; similarity: number }[] {
  const db = loadCalibrationDatabase();
  const successfulSampleIds = new Set(
    db.manual_labels.filter((l) => l.label === 'berhasil').map((l) => l.sample_id)
  );
  const badSampleIds = new Set(
    db.manual_labels
      .filter((l) => ['pola_masih_ada', 'teks_rusak', 'audio_rusak', 'kualitas_turun'].includes(l.label))
      .map((l) => l.sample_id)
  );

  const scored: { attempt: CleaningAttemptRecord; sample: CalibrationSample; similarity: number }[] = [];

  for (const sample of db.samples) {
    if (badSampleIds.has(sample.id)) continue; // skip bad samples
    const profile = db.input_profiles.find((p) => p.sample_id === sample.id);
    if (!profile) continue;

    let sim = 0.0;
    // Source type match
    if (sample.source_type === targetSample.source_type) sim += 0.25;
    // Archetype match
    if (sample.archetype === targetSample.archetype) sim += 0.25;
    // Resolution closeness
    const wDiff = Math.abs((sample.width || 1080) - (targetSample.width || 1080)) / 1080;
    sim += Math.max(0, 0.15 * (1 - wDiff));
    // Motion score closeness
    const motionDiff = Math.abs(profile.motion_score - targetProfile.motion_score) / 5.0;
    sim += Math.max(0, 0.15 * (1 - motionDiff));
    // Residual pattern before closeness
    const resDiff = Math.abs(profile.residual_pattern_score_before - targetProfile.residual_pattern_score_before) / 10.0;
    sim += Math.max(0, 0.20 * (1 - resDiff));

    if (successfulSampleIds.has(sample.id)) {
      sim += 0.15; // boost successful samples
    }

    const attempts = db.cleaning_attempts.filter((a) => a.sample_id === sample.id);
    for (const attempt of attempts) {
      scored.push({ attempt, sample, similarity: Math.min(1.0, sim) });
    }
  }

  scored.sort((a, b) => b.similarity - a.similarity);
  return scored.slice(0, limit);
}

export function getCalibrationStats() {
  const db = loadCalibrationDatabase();
  const totalSamples = db.samples.length;
  const labeledCount = db.manual_labels.length;
  const successCount = db.manual_labels.filter((l) => l.label === 'berhasil').length;
  const successRate = labeledCount > 0 ? (successCount / labeledCount) * 100 : 0;

  const archetypeStats: Record<string, { total: number; success: number }> = {};
  for (const s of db.samples) {
    if (!archetypeStats[s.archetype]) archetypeStats[s.archetype] = { total: 0, success: 0 };
    archetypeStats[s.archetype].total++;
  }
  for (const l of db.manual_labels) {
    const s = db.samples.find((x) => x.id === l.sample_id);
    if (s && archetypeStats[s.archetype] && l.label === 'berhasil') {
      archetypeStats[s.archetype].success++;
    }
  }

  return {
    totalSamples,
    labeledCount,
    successCount,
    successRate: Math.round(successRate * 10) / 10,
    archetypeStats,
  };
}
