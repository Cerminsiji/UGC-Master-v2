import { NextRequest, NextResponse } from 'next/server';
import {
  loadCalibrationDatabase,
  saveCalibrationDatabase,
  addManualLabel,
  getCalibrationStats,
  type CalibrationDatabaseSchema,
  type ManualLabelRecord,
} from '@/lib/calibration-db';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const VALID_SAMPLE_ID_RE = /^[a-zA-Z0-9._:-]{1,80}$/;
const ALLOWED_LABELS = new Set([
  'berhasil',
  'pola_masih_ada',
  'kurang_kuat',
  'terlalu_agresif',
  'teks_rusak',
  'audio_rusak',
  'kualitas_turun',
]);

function sanitizeShortText(value: unknown, maxLen = 500): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, maxLen);
}

function sanitizeFiniteNumber(value: unknown, fallback = 0): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function validateAndSanitizeImportedDb(raw: unknown): CalibrationDatabaseSchema | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.samples) || obj.samples.length > 500) return null;

  const samples = obj.samples
    .filter((s): s is Record<string, unknown> => Boolean(s) && typeof s === 'object' && VALID_SAMPLE_ID_RE.test(String((s as any).id || '')))
    .slice(0, 500)
    .map((s) => ({
      id: sanitizeShortText(s.id, 80),
      created_at: sanitizeShortText(s.created_at, 64) || new Date().toISOString(),
      pipeline_version: sanitizeShortText(s.pipeline_version, 32) || 'v7.0',
      git_commit: sanitizeShortText(s.git_commit, 48),
      source_type: sanitizeShortText(s.source_type, 32) || 'unknown',
      input_hash: sanitizeShortText(s.input_hash, 128),
      output_hash: sanitizeShortText(s.output_hash, 128),
      duration_sec: sanitizeFiniteNumber(s.duration_sec),
      width: Math.max(0, Math.round(sanitizeFiniteNumber(s.width))),
      height: Math.max(0, Math.round(sanitizeFiniteNumber(s.height))),
      fps: sanitizeFiniteNumber(s.fps, 30),
      vfr: Boolean(s.vfr),
      rotation: sanitizeFiniteNumber(s.rotation),
      sar: sanitizeShortText(s.sar, 16) || '1:1',
      codec: sanitizeShortText(s.codec, 24) || 'h264',
      pixel_format: sanitizeShortText(s.pixel_format, 24) || 'yuv420p',
      bit_depth: Math.max(8, Math.round(sanitizeFiniteNumber(s.bit_depth, 8))),
      color_primaries: sanitizeShortText(s.color_primaries, 24) || 'bt709',
      color_transfer: sanitizeShortText(s.color_transfer, 24) || 'bt709',
      color_range: sanitizeShortText(s.color_range, 16) || 'tv',
      hdr: Boolean(s.hdr),
      bitrate: Math.max(0, Math.round(sanitizeFiniteNumber(s.bitrate))),
      bits_per_pixel: sanitizeFiniteNumber(s.bits_per_pixel),
      archetype: sanitizeShortText(s.archetype, 48) || 'balanced_standard',
      mode: sanitizeShortText(s.mode, 32) || 'all_in_one',
      status: sanitizeShortText(s.status, 32) || 'pending_label',
    }));

  const validSampleIds = new Set(samples.map((s) => s.id));

  const input_profiles = (Array.isArray(obj.input_profiles) ? obj.input_profiles : [])
    .filter((p): p is Record<string, unknown> => Boolean(p) && typeof p === 'object' && validSampleIds.has(String((p as any).sample_id || '')))
    .slice(0, 500)
    .map((p) => ({
      sample_id: sanitizeShortText(p.sample_id, 80),
      sampling_segments: Array.isArray(p.sampling_segments) ? p.sampling_segments.slice(0, 12).map((x) => sanitizeShortText(x, 32)) : [],
      luma_mean: sanitizeFiniteNumber(p.luma_mean, 120),
      luma_variance: sanitizeFiniteNumber(p.luma_variance),
      entropy: sanitizeFiniteNumber(p.entropy, 0.85),
      noise_score: sanitizeFiniteNumber(p.noise_score),
      blur_score: sanitizeFiniteNumber(p.blur_score),
      sharpness_score: sanitizeFiniteNumber(p.sharpness_score),
      edge_density: sanitizeFiniteNumber(p.edge_density),
      text_risk_score: sanitizeFiniteNumber(p.text_risk_score),
      small_text_score: sanitizeFiniteNumber(p.small_text_score),
      motion_score: sanitizeFiniteNumber(p.motion_score, 1.5),
      scene_cut_count: Math.max(0, Math.round(sanitizeFiniteNumber(p.scene_cut_count))),
      freeze_ratio: sanitizeFiniteNumber(p.freeze_ratio),
      black_ratio: sanitizeFiniteNumber(p.black_ratio),
      color_histogram_signature: Array.isArray(p.color_histogram_signature) ? p.color_histogram_signature.slice(0, 32).map((n) => sanitizeFiniteNumber(n)) : [],
      spatial_frequency_signature: Array.isArray(p.spatial_frequency_signature) ? p.spatial_frequency_signature.slice(0, 32).map((n) => sanitizeFiniteNumber(n)) : [],
      temporal_pattern_signature: Array.isArray(p.temporal_pattern_signature) ? p.temporal_pattern_signature.slice(0, 32).map((n) => sanitizeFiniteNumber(n)) : [],
      residual_pattern_score_before: sanitizeFiniteNumber(p.residual_pattern_score_before),
      residual_pattern_type: sanitizeShortText(p.residual_pattern_type, 48),
      audio_present: Boolean(p.audio_present),
      channel_layout: sanitizeShortText(p.channel_layout, 24) || 'stereo',
      lufs: sanitizeFiniteNumber(p.lufs, -22),
      true_peak: sanitizeFiniteNumber(p.true_peak, -1),
      rms: sanitizeFiniteNumber(p.rms, -22),
      noise_floor: sanitizeFiniteNumber(p.noise_floor, -60),
      snr: sanitizeFiniteNumber(p.snr),
      clipping_ratio: sanitizeFiniteNumber(p.clipping_ratio),
      silence_ratio: sanitizeFiniteNumber(p.silence_ratio),
      hf_energy: sanitizeFiniteNumber(p.hf_energy, -70),
      audio_class: sanitizeShortText(p.audio_class, 32) || 'speech',
      confidence: sanitizeFiniteNumber(p.confidence, 1),
      probe_errors: Array.isArray(p.probe_errors) ? p.probe_errors.slice(0, 10).map((e) => sanitizeShortText(e, 160)) : [],
    }));

  const cleaning_attempts = (Array.isArray(obj.cleaning_attempts) ? obj.cleaning_attempts : [])
    .filter((a): a is Record<string, unknown> => Boolean(a) && typeof a === 'object' && validSampleIds.has(String((a as any).sample_id || '')))
    .slice(0, 1000)
    .map((a) => ({
      id: sanitizeShortText(a.id, 80) || crypto.randomUUID(),
      sample_id: sanitizeShortText(a.sample_id, 80),
      attempt_number: Math.max(1, Math.round(sanitizeFiniteNumber(a.attempt_number, 1))),
      decision_source: sanitizeShortText(a.decision_source, 32) || 'rule_fallback',
      matched_sample_ids: Array.isArray(a.matched_sample_ids) ? a.matched_sample_ids.slice(0, 10).map((x) => sanitizeShortText(x, 80)) : [],
      similarity_score: sanitizeFiniteNumber(a.similarity_score),
      decision_confidence: sanitizeFiniteNumber(a.decision_confidence, 1),
      warp_strength: sanitizeFiniteNumber(a.warp_strength),
      warp_frequency: sanitizeFiniteNumber(a.warp_frequency),
      warp_edge_guard: Boolean(a.warp_edge_guard),
      grain_pre: sanitizeFiniteNumber(a.grain_pre),
      grain_post: sanitizeFiniteNumber(a.grain_post),
      grain_temporal: sanitizeFiniteNumber(a.grain_temporal),
      grain_chroma: sanitizeFiniteNumber(a.grain_chroma),
      cas_strength: sanitizeFiniteNumber(a.cas_strength),
      unsharp_luma: sanitizeFiniteNumber(a.unsharp_luma),
      unsharp_chroma: sanitizeFiniteNumber(a.unsharp_chroma),
      curves_r: sanitizeShortText(a.curves_r, 80),
      curves_g: sanitizeShortText(a.curves_g, 80),
      curves_b: sanitizeShortText(a.curves_b, 80),
      hue_shift: sanitizeFiniteNumber(a.hue_shift),
      saturation: sanitizeFiniteNumber(a.saturation, 1),
      contrast: sanitizeFiniteNumber(a.contrast, 1),
      fps_conversion: sanitizeShortText(a.fps_conversion, 32),
      interpolation_method: sanitizeShortText(a.interpolation_method, 32),
      crf: sanitizeShortText(a.crf, 8) || '23',
      encoder_preset: sanitizeShortText(a.encoder_preset, 24) || 'faster',
      psy_rd: sanitizeShortText(a.psy_rd, 24) || '1.0,0.0',
      rc_lookahead: Math.round(sanitizeFiniteNumber(a.rc_lookahead, 30)),
      trellis: Math.round(sanitizeFiniteNumber(a.trellis, 1)),
      subme: Math.round(sanitizeFiniteNumber(a.subme, 8)),
      me_method: sanitizeShortText(a.me_method, 16) || 'umh',
      audio_gain: sanitizeFiniteNumber(a.audio_gain),
      pitch_shift: sanitizeFiniteNumber(a.pitch_shift, 1),
      eq_profile: sanitizeShortText(a.eq_profile, 64),
      compressor: Boolean(a.compressor),
      limiter: Boolean(a.limiter),
      pink_noise_level: sanitizeFiniteNumber(a.pink_noise_level),
      brown_noise_level: sanitizeFiniteNumber(a.brown_noise_level),
      room_air_level: sanitizeFiniteNumber(a.room_air_level),
      hf_air_level: sanitizeFiniteNumber(a.hf_air_level),
      random_seed: Math.round(sanitizeFiniteNumber(a.random_seed)),
      random_bound: sanitizeFiniteNumber(a.random_bound),
      quality_budget: {},
      active_guards: Array.isArray(a.active_guards) ? a.active_guards.slice(0, 16).map((x) => sanitizeShortText(x, 48)) : [],
      ffmpeg_filter_graph: sanitizeShortText(a.ffmpeg_filter_graph, 300),
    }));

  const validAttemptIds = new Set(cleaning_attempts.map((a) => a.id));

  const output_measurements = (Array.isArray(obj.output_measurements) ? obj.output_measurements : [])
    .filter((m): m is Record<string, unknown> => Boolean(m) && typeof m === 'object' && validAttemptIds.has(String((m as any).attempt_id || '')))
    .slice(0, 1000)
    .map((m) => ({
      attempt_id: sanitizeShortText(m.attempt_id, 80),
      output_duration: sanitizeFiniteNumber(m.output_duration),
      width: Math.max(0, Math.round(sanitizeFiniteNumber(m.width))),
      height: Math.max(0, Math.round(sanitizeFiniteNumber(m.height))),
      fps: sanitizeFiniteNumber(m.fps, 30),
      codec: sanitizeShortText(m.codec, 24) || 'h264',
      audio_present: Boolean(m.audio_present),
      audio_sync_offset_ms: sanitizeFiniteNumber(m.audio_sync_offset_ms),
      residual_pattern_score_after: sanitizeFiniteNumber(m.residual_pattern_score_after),
      residual_pattern_reduction_percent: sanitizeFiniteNumber(m.residual_pattern_reduction_percent),
      ssim: sanitizeFiniteNumber(m.ssim),
      psnr: sanitizeFiniteNumber(m.psnr),
      sharpness_delta: sanitizeFiniteNumber(m.sharpness_delta),
      noise_delta: sanitizeFiniteNumber(m.noise_delta),
      color_delta: sanitizeFiniteNumber(m.color_delta),
      text_readability_score: sanitizeFiniteNumber(m.text_readability_score),
      ghosting_score: sanitizeFiniteNumber(m.ghosting_score),
      flicker_score: sanitizeFiniteNumber(m.flicker_score),
      blocking_score: sanitizeFiniteNumber(m.blocking_score),
      lufs_after: sanitizeFiniteNumber(m.lufs_after, -21),
      true_peak_after: sanitizeFiniteNumber(m.true_peak_after, -1),
      noise_floor_after: sanitizeFiniteNumber(m.noise_floor_after, -42),
      hiss_score: sanitizeFiniteNumber(m.hiss_score),
      file_size: Math.max(0, Math.round(sanitizeFiniteNumber(m.file_size))),
      bitrate_after: Math.max(0, Math.round(sanitizeFiniteNumber(m.bitrate_after))),
      validation_status: sanitizeShortText(m.validation_status, 24) || 'pass',
      validation_errors: Array.isArray(m.validation_errors) ? m.validation_errors.slice(0, 16).map((e) => sanitizeShortText(e, 160)) : [],
    }));

  const manual_labels = (Array.isArray(obj.manual_labels) ? obj.manual_labels : [])
    .filter(
      (l): l is Record<string, unknown> =>
        Boolean(l) &&
        typeof l === 'object' &&
        validSampleIds.has(String((l as any).sample_id || '')) &&
        ALLOWED_LABELS.has(String((l as any).label || ''))
    )
    .slice(0, 500)
    .map((l) => ({
      sample_id: sanitizeShortText(l.sample_id, 80),
      attempt_id: sanitizeShortText(l.attempt_id, 80) || '1',
      label: String(l.label),
      notes: sanitizeShortText(l.notes, 1000),
      platform_test_result: sanitizeShortText(l.platform_test_result, 500),
      labeled_at: sanitizeShortText(l.labeled_at, 64) || new Date().toISOString(),
    }));

  return {
    samples,
    input_profiles,
    cleaning_attempts,
    output_measurements,
    manual_labels,
    calibration_rules: [],
  };
}

export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url);
    const action = searchParams.get('action');

    if (action === 'stats') {
      const stats = getCalibrationStats();
      return NextResponse.json({ success: true, stats });
    }

    if (action === 'export') {
      const db = loadCalibrationDatabase();
      return NextResponse.json(db, {
        headers: {
          'Content-Disposition': 'attachment; filename="metacleaner_calibration_export.json"',
          'Cache-Control': 'no-store',
        },
      });
    }

    const db = loadCalibrationDatabase();
    return NextResponse.json(
      { success: true, database: db, stats: getCalibrationStats() },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error) {
    console.error('Calibration DB GET error:', error);
    return NextResponse.json(
      { success: false, error: 'Gagal memuat database kalibrasi.' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const rawText = await req.text();
    if (rawText.length > 2 * 1024 * 1024) {
      return NextResponse.json(
        { success: false, error: 'Ukuran payload melebihi batas maksimal 2 MB.' },
        { status: 413 }
      );
    }

    let body: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return NextResponse.json({ success: false, error: 'Payload JSON tidak valid.' }, { status: 400 });
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return NextResponse.json({ success: false, error: 'Payload JSON tidak dapat dibaca.' }, { status: 400 });
    }

    const action = typeof body.action === 'string' ? body.action : '';

    if (action === 'label') {
      const sampleId = sanitizeShortText(body.sample_id, 80);
      const attemptId = sanitizeShortText(body.attempt_id, 80) || '1';
      const label = typeof body.label === 'string' ? body.label.trim() : '';

      if (!VALID_SAMPLE_ID_RE.test(sampleId)) {
        return NextResponse.json({ success: false, error: 'ID sampel tidak valid.' }, { status: 400 });
      }
      if (!ALLOWED_LABELS.has(label)) {
        return NextResponse.json({ success: false, error: 'Nilai label tidak dikenali.' }, { status: 400 });
      }

      const db = loadCalibrationDatabase();
      if (!db.samples.some((s) => s.id === sampleId)) {
        return NextResponse.json({ success: false, error: 'Sampel kalibrasi tidak ditemukan.' }, { status: 404 });
      }

      const labelRecord: ManualLabelRecord = {
        sample_id: sampleId,
        attempt_id: attemptId,
        label,
        notes: sanitizeShortText(body.notes, 1000),
        platform_test_result: sanitizeShortText(body.platform_test_result, 500),
        labeled_at: new Date().toISOString(),
      };
      addManualLabel(labelRecord);
      return NextResponse.json({ success: true, message: 'Label berhasil disimpan.' });
    }

    if (action === 'import') {
      const sanitizedDb = validateAndSanitizeImportedDb(body.database);
      if (!sanitizedDb) {
        return NextResponse.json(
          { success: false, error: 'Format database JSON tidak valid atau melebihi kapasitas.' },
          { status: 400 }
        );
      }
      saveCalibrationDatabase(sanitizedDb);
      return NextResponse.json({
        success: true,
        message: `Database kalibrasi berhasil diimpor (${sanitizedDb.samples.length} sampel).`,
      });
    }

    if (action === 'delete') {
      const sampleId = sanitizeShortText(body.sample_id, 80);
      if (!VALID_SAMPLE_ID_RE.test(sampleId)) {
        return NextResponse.json({ success: false, error: 'ID sampel tidak valid.' }, { status: 400 });
      }
      const db = loadCalibrationDatabase();
      const attemptIdsToRemove = new Set(
        db.cleaning_attempts.filter((a) => a.sample_id === sampleId).map((a) => a.id)
      );
      db.samples = db.samples.filter((s) => s.id !== sampleId);
      db.input_profiles = db.input_profiles.filter((p) => p.sample_id !== sampleId);
      db.cleaning_attempts = db.cleaning_attempts.filter((a) => a.sample_id !== sampleId);
      db.output_measurements = db.output_measurements.filter((m) => !attemptIdsToRemove.has(m.attempt_id));
      db.manual_labels = db.manual_labels.filter((l) => l.sample_id !== sampleId);
      saveCalibrationDatabase(db);
      return NextResponse.json({ success: true, message: 'Sampel berhasil dihapus.' });
    }

    return NextResponse.json({ success: false, error: 'Aksi tidak dikenal.' }, { status: 400 });
  } catch (error) {
    console.error('Calibration DB POST error:', error);
    return NextResponse.json(
      { success: false, error: 'Gagal memproses permintaan kalibrasi.' },
      { status: 500 }
    );
  }
}
