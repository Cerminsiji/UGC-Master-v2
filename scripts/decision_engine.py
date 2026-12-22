#!/usr/bin/env python3
"""
MetaCleaner Deterministic Curve-Based Decision Engine v2.0 (Single Source of Truth).
Reads calibrated piecewise-linear response curves, 9 reference archetype profiles,
and container invariants from data/metacleaner-policy.json so Python and Node/TypeScript
stay 100% synchronized with zero manual drift and zero random.SystemRandom().
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import sys
from functools import lru_cache
from typing import Any

_SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
_ROOT_DIR = os.path.dirname(_SCRIPT_DIR)
_POLICY_PATH = os.path.join(_ROOT_DIR, "data", "metacleaner-policy.json")


@lru_cache(maxsize=1)
def load_policy() -> dict[str, Any]:
    with open(_POLICY_PATH, "r", encoding="utf-8") as fh:
        return json.load(fh)


def eval_curve(points: list[list[float]] | list[tuple[float, float]], x: float, fallback: float = 0.0) -> float:
    """Smooth clamped piecewise-linear interpolation across sorted [x, y] calibration knots."""
    if not points:
        return float(fallback)
    val = float(x)
    if val <= float(points[0][0]):
        return float(points[0][1])
    for i in range(1, len(points)):
        x0, y0 = float(points[i - 1][0]), float(points[i - 1][1])
        x1, y1 = float(points[i][0]), float(points[i][1])
        if val <= x1:
            span = x1 - x0
            if span <= 1e-9:
                return y1
            t = (val - x0) / span
            return y0 + t * (y1 - y0)
    return float(points[-1][1])


def match_reference_profile(metrics: dict[str, Any]) -> dict[str, Any]:
    """Weighted normalized distance match against the expanded referenceProfiles catalog."""
    policy = load_policy()
    refs = policy.get("referenceProfiles", [])
    if not refs:
        return {"id": "default", "category": "unknown", "label": "Default", "similarity": 0.5, "distance": 1.0}

    # Feature vector: (metric_key, ref_key, scale, weight, default)
    dims = (
        ("src_fps", "srcFps", 12.0, 1.35, 30.0),
        ("avg_luma", "avgLuma", 60.0, 0.85, 125.0),
        ("entropy_y", "entropyY", 0.14, 1.15, 0.88),
        ("avg_temporal_diff", "avgTemporalDiff", 4.0, 1.05, 2.5),
        ("audio_nf_db", "audioNfDb", 22.0, 1.45, -55.0),
        ("audio_hi14_db", "audioHi14Db", 14.0, 1.05, -58.0),
        ("audio_hi17_db", "audioHi17Db", 16.0, 1.15, -68.0),
        ("audio_ms_gap", "audioMsGap", 10.0, 1.00, 18.0),
        ("audio_silence_cnt", "digitalSilences", 1.2, 1.35, 0.0),
    )

    best: dict[str, Any] | None = None
    best_dist = 1e9
    for ref in refs:
        feats = ref.get("features", {})
        sq_sum = 0.0
        w_sum = 0.0
        for m_key, r_key, scale, weight, default in dims:
            raw_m = metrics.get(m_key)
            if raw_m is None and m_key == "audio_silence_cnt":
                raw_m = metrics.get("digital_silences")
            if raw_m is None:
                continue
            mv = float(raw_m)
            rv = float(feats.get(r_key, default))
            norm_d = (mv - rv) / scale
            sq_sum += weight * norm_d * norm_d
            w_sum += weight
        dist = math.sqrt(sq_sum / w_sum) if w_sum > 0 else 1.0
        if dist < best_dist:
            best_dist = dist
            sim = math.exp(-0.55 * dist)
            best = {
                "id": str(ref.get("id", "unknown")),
                "category": str(ref.get("category", "unknown")),
                "label": str(ref.get("label", "")),
                "similarity": round(max(0.05, min(0.99, sim)), 3),
                "distance": round(dist, 3),
            }
    return best or {"id": "default", "category": "unknown", "label": "Default", "similarity": 0.5, "distance": 1.0}


def get_container_spec(camera_profile: str = "apple") -> dict[str, Any]:
    policy = load_policy()
    profiles = policy.get("containerProfiles", {})
    key = str(camera_profile or "apple").lower()
    if key in profiles:
        return dict(profiles[key])
    return dict(profiles.get("apple", {
        "majorBrand": "mp42",
        "compatibleBrands": "isommp42",
        "minorVersion": "0",
        "videoHandler": "VideoHandler",
        "audioHandler": "SoundHandler",
        "maxWidth": 1080,
        "maxHeight": 1920,
    }))


def _det_digest(seed_key: str) -> bytes:
    return hashlib.sha256(seed_key.encode("utf-8")).digest()


def _det_unit(digest: bytes, slot: int) -> float:
    b0 = digest[(slot * 2) % len(digest)]
    b1 = digest[(slot * 2 + 1) % len(digest)]
    return ((b0 << 8) | b1) / 65535.0


def _det_range(digest: bytes, slot: int, lo: float, hi: float, decimals: int = 3) -> float:
    return round(lo + _det_unit(digest, slot) * (hi - lo), decimals)


def _det_int(digest: bytes, slot: int, lo: int, hi: int) -> int:
    if hi <= lo:
        return lo
    span = hi - lo + 1
    return lo + (int(_det_unit(digest, slot) * span * 0.999999))


def _det_seed(digest: bytes, slot: int) -> int:
    off = (slot * 4) % (len(digest) - 4)
    val = int.from_bytes(digest[off:off + 4], "big")
    return 100000 + (val % 899999)


def _compute_curve_outputs(metrics: dict[str, Any]) -> dict[str, float]:
    policy = load_policy()
    curves = policy.get("curves", {})
    target_fps = float(policy.get("thresholds", {}).get("video", {}).get("targetFps", 30))

    avg_luma = float(metrics.get("avg_luma") if metrics.get("avg_luma") is not None else 120.0)
    entropy_y = float(metrics.get("entropy_y") if metrics.get("entropy_y") is not None else 0.85)
    avg_tdiff = float(metrics.get("avg_temporal_diff") if metrics.get("avg_temporal_diff") is not None else 1.5)
    src_fps = float(metrics.get("src_fps") or target_fps)
    audio_nf_db = float(metrics.get("audio_nf_db") if metrics.get("audio_nf_db") is not None else -60.0)
    audio_mean_db = float(metrics.get("audio_mean_db") if metrics.get("audio_mean_db") is not None else -22.0)
    audio_hi17_db = float(metrics.get("audio_hi17_db") if metrics.get("audio_hi17_db") is not None else -80.0)
    audio_ms_gap = float(metrics.get("audio_ms_gap") if metrics.get("audio_ms_gap") is not None else 12.0)
    fps_ratio = (src_fps / target_fps) if target_fps > 0 and src_fps > 0 else 1.0

    aq_strength = eval_curve(curves.get("lumaToAqStrength", []), avg_luma, 1.12)
    grain_bias = eval_curve(curves.get("lumaToGrainBias", []), avg_luma, 1.0)
    warp_base = eval_curve(curves.get("entropyToWarpBase", []), entropy_y, 2.35)
    warp_motion_scale = eval_curve(curves.get("motionToWarpScale", []), avg_tdiff, 0.96)
    keyint_f = eval_curve(curves.get("motionToKeyint", []), avg_tdiff, 60.0)
    cas_strength = eval_curve(curves.get("motionToCasStrength", []), avg_tdiff, 0.095)
    bit_budget_boost = eval_curve(curves.get("entropyToBitBudgetBoost", []), entropy_y, 1.08)
    cadence_risk = eval_curve(curves.get("fpsRatioToCadenceRisk", []), fps_ratio, 0.05)
    nf_room_scale = eval_curve(curves.get("nfToRoomBedScale", []), audio_nf_db, 0.65)
    voice_bed_scale = eval_curve(curves.get("voiceToBedScale", []), audio_mean_db, 1.0)
    exciter_factor = eval_curve(curves.get("hi17DeficitToExciterFactor", []), audio_hi17_db, 0.0)
    stereo_width_factor = eval_curve(curves.get("msGapToStereoWidth", []), audio_ms_gap, 1.0)

    return {
        "aq_strength": round(aq_strength, 3),
        "grain_bias": round(grain_bias, 3),
        "warp_base_px": round(warp_base, 3),
        "warp_motion_scale": round(warp_motion_scale, 3),
        "effective_warp_px": round(max(1.35, min(3.40, warp_base * warp_motion_scale)), 2),
        "keyint": round(keyint_f, 1),
        "cas_strength": round(max(0.075, min(0.12, cas_strength)), 3),
        "bit_budget_boost": round(max(1.0, min(1.22, bit_budget_boost)), 3),
        "cadence_risk": round(max(0.0, min(1.0, cadence_risk)), 3),
        "nf_room_scale": round(max(0.0, min(1.25, nf_room_scale)), 3),
        "voice_bed_scale": round(max(0.70, min(1.15, voice_bed_scale)), 3),
        "exciter_factor": round(max(0.0, min(1.0, exciter_factor)), 3),
        "stereo_width_factor": round(max(0.65, min(1.45, stereo_width_factor)), 3),
    }


def _clamp_tuning_overrides(raw: dict[str, Any] | None) -> dict[str, Any]:
    if not isinstance(raw, dict):
        return {
            "grain_mult_delta": 0.0,
            "aq_bias_delta": 0.0,
            "warp_scale_delta": 0.0,
            "pink_scale_delta": 0.0,
            "bframe_min_floor": 3,
            "prefer_mcfi_dedup": False,
        }

    def _f(k1: str, k2: str, lo: float, hi: float) -> float:
        val = raw.get(k1, raw.get(k2, 0.0))
        try:
            f = float(val)
        except Exception:
            f = 0.0
        if not math.isfinite(f):
            f = 0.0
        return max(lo, min(hi, f))

    bf_raw = raw.get("bframeMinFloor", raw.get("bframe_min_floor", 3))
    try:
        bf_floor = 4 if int(bf_raw) >= 4 else 3
    except Exception:
        bf_floor = 3

    return {
        "grain_mult_delta": _f("grainMultDelta", "grain_mult_delta", -0.12, 0.28),
        "aq_bias_delta": _f("aqBiasDelta", "aq_bias_delta", -0.04, 0.12),
        "warp_scale_delta": _f("warpScaleDelta", "warp_scale_delta", -0.08, 0.20),
        "pink_scale_delta": _f("pinkScaleDelta", "pink_scale_delta", -0.20, 0.35),
        "bframe_min_floor": bf_floor,
        "prefer_mcfi_dedup": bool(raw.get("preferMcfiDedup", raw.get("prefer_mcfi_dedup", False))),
    }


def build_deterministic_profile(
    metrics: dict[str, Any] | None = None,
    synthid_scramble: str = "aggressive",
    humanization_preset: str = "full_human",
    fingerprint: str = "",
    camera_profile: str = "apple",
    tuning_overrides: dict[str, Any] | None = None,
) -> dict[str, Any]:
    """
    Build a deterministic, curve-interpolated camera/ISP/GOP profile.
    Incorporates camera_profile (apple/samsung/xiaomi/neutral) into ISP curves, GOP structure,
    timescale, AAC bitrate, and PRNG seed basis so switching profiles leaves zero cross-profile residue.
    """
    policy = load_policy()
    m = metrics or {}
    vt = policy["thresholds"]["video"]
    vd = policy["videoDefaults"]
    cv = _compute_curve_outputs(m)
    cam_key = str(camera_profile or "apple").lower()
    cam_spec = get_container_spec(cam_key)

    avg_luma = float(m.get("avg_luma") if m.get("avg_luma") is not None else 120.0)
    entropy_y = float(m.get("entropy_y") if m.get("entropy_y") is not None else 0.85)
    avg_tdiff = float(m.get("avg_temporal_diff") if m.get("avg_temporal_diff") is not None else 1.5)
    duration_sec = float(m.get("duration_sec") or 0.0)
    src_fps = float(m.get("src_fps") or 0.0)

    is_dark = avg_luma < float(vt["darkLumaMax"])
    is_bright = avg_luma > float(vt["brightLumaMin"])
    is_plastic = (0.0 <= entropy_y < float(vt["plasticEntropyMax"])) or (
        0.0 <= avg_tdiff < float(vt["plasticTemporalDiffMax"])
    )
    is_high_motion = avg_tdiff >= float(vt["highMotionTemporalDiffMin"])

    archetype = (
        ("dark_" if is_dark else "bright_" if is_bright else "balanced_")
        + ("plastic" if is_plastic else "motion" if is_high_motion else "standard")
    )

    raw_basis = fingerprint or (
        f"{m.get('width', 0)}x{m.get('height', 0)}:{duration_sec:.3f}:{src_fps:.3f}:"
        f"{avg_luma:.1f}:{entropy_y:.4f}:{avg_tdiff:.3f}:{synthid_scramble}:{humanization_preset}"
    )
    dg = _det_digest(f"mc_v3|{cam_key}|{raw_basis}")

    is_agg = synthid_scramble == "aggressive"
    has_grain = humanization_preset in ("grain", "full_human")
    has_handheld = humanization_preset in ("handheld", "full_human")
    has_warmth = humanization_preset in ("warmth", "full_human")

    sign = -1.0 if (dg[0] & 1) else 1.0
    speed_pts = _det_range(dg, 1, float(vd["speedLow"]), float(vd["speedHigh"]), 4)
    pitch_ratio = _det_range(dg, 2, float(vd["pitchLow"]), float(vd["pitchHigh"]), 4)
    if abs(speed_pts - 1.0) < 0.002:
        speed_pts = 0.996 if sign < 0 else 1.004
    if abs(pitch_ratio - 1.0) < 0.002:
        pitch_ratio = 0.996 if sign < 0 else 1.004

    tune = _clamp_tuning_overrides(tuning_overrides)
    keyint = max(36, min(90, int(round(cv["keyint"] + float(cam_spec.get("keyintBias", 0))))))
    min_keyint = max(12, min(24, int(round(keyint * 0.28))))
    bframes = max(tune["bframe_min_floor"], int(cam_spec.get("bframes", vd.get("bframes", 3))))
    refs = int(cam_spec.get("refs", vd.get("refs", 3)))
    aq_mode = int(vd.get("aqMode", 3))
    crf_val = str(vd.get("crf", "20"))
    deblock = str(vd.get("deblock", "-1,-1"))

    # Continuous curve-driven warp, grain, sharpening, and AQ shaped by camera ISP signature + safe auto-tuning
    scramble_mult = 1.08 if is_agg else (0.94 if synthid_scramble == "balanced" else 0.0)
    warp_mag = round(max(0.0, cv["effective_warp_px"] * scramble_mult * (1.0 + tune["warp_scale_delta"])), 2)
    warp_ax = round(sign * warp_mag, 2)
    warp_ay = round(sign * warp_mag * 0.88, 2)

    low_entropy = 0.0 <= entropy_y < float(vt["lowEntropyMax"])
    cam_grain_mult = max(0.75, float(cam_spec.get("grainMult", 1.0)) + tune["grain_mult_delta"])
    base_grain = (1.35 if has_grain else 1.0) * cv["grain_bias"] * cam_grain_mult
    noise_y = max(1, min(3, int(round(base_grain))))
    post_noise_y = max(2, min(5, int(round(base_grain + (1.25 if (is_plastic or low_entropy) else 0.75)))))
    cas_strength = round(max(0.075, min(0.12, cv["cas_strength"] * float(cam_spec.get("casScale", 1.0)))), 3)
    unsharp_luma = round(max(0.07, min(0.09, (0.065 + (cas_strength - 0.075) * 0.55) * float(cam_spec.get("unsharpScale", 1.0)))), 2)
    unsharp_chroma = 0.04 if (is_plastic or low_entropy) else 0.03

    cycles = vd.get("warpCycles", [[3, 7], [4, 9], [5, 8]])
    k1_cyc, k2_cyc = cycles[dg[5] % len(cycles)]

    aq_floor = 1.18 if (is_plastic or low_entropy) else cv["aq_strength"]
    aq_strength_f = round(
        min(1.34, max(cv["aq_strength"], aq_floor) + float(cam_spec.get("aqBias", 0.0)) + tune["aq_bias_delta"]),
        2,
    )
    echo_d1 = 7 if is_high_motion else 8
    echo_d2 = 16 if is_high_motion else 17
    echo_d3 = 27 if is_high_motion else 29
    ctime_offset_sec = 3600 + (int.from_bytes(dg[8:12], "big") % 39600)

    cam_contrast = round(max(0.99, min(1.03, 1.010 + float(cam_spec.get("contrastOffset", 0.0)))), 3)
    cam_sat_base = 0.978 if has_warmth else 0.970
    cam_saturation = round(max(0.94, min(1.03, cam_sat_base * float(cam_spec.get("saturationMult", 1.0)))), 3)
    cam_gamma = round(max(0.985, min(1.02, 1.003 + float(cam_spec.get("gammaOffset", 0.0)))), 3)
    cam_wb_r = round((1.004 if has_warmth else 1.001) * float(cam_spec.get("wbRMult", 1.0)), 4)
    cam_wb_g = round(1.001 * float(cam_spec.get("wbGMult", 1.0)), 4)
    cam_wb_b = round((0.998 if has_warmth else 1.001) * float(cam_spec.get("wbBMult", 1.0)), 4)
    cam_vignette = round(float(cam_spec.get("vignetteAngle", 0.088)), 3)
    cam_psy = (
        ("1.24,0.24" if cam_key == "samsung" else "1.22,0.22")
        if (is_plastic or low_entropy)
        else ("1.20,0.20" if cam_key == "samsung" else "1.18,0.18")
    )

    return {
        "trim_start": 0.008,
        "speed_pts": speed_pts,
        "pre_resample_x": _det_range(dg, 6, 1.034, 1.044, 3),
        "pre_resample_y": _det_range(dg, 7, 1.014, 1.022, 3),
        "warp_ax": warp_ax,
        "warp_ay": warp_ay,
        "warp_ph1": _det_range(dg, 8, 0.25, 2.85, 3),
        "warp_ph2": _det_range(dg, 9, 0.25, 2.85, 3),
        "warp_ph3": _det_range(dg, 10, 0.25, 2.85, 3),
        "warp_ph4": _det_range(dg, 11, 0.25, 2.85, 3),
        "warp_p1": round(12.0 / float(k1_cyc), 4),
        "warp_p2": round(12.0 / float(k2_cyc), 4),
        "lens_cx": _det_range(dg, 12, 0.486, 0.514, 3),
        "lens_cy": _det_range(dg, 13, 0.486, 0.514, 3),
        "lens_k1": -0.058,
        "lens_k2": 0.019,
        "rot_bias": round(sign * 0.036, 4),
        "rot_a1": 0.0084 if has_handheld else 0.0060,
        "rot_a2": 0.0038,
        "rot_a3": 0.0020,
        "freq1": 1.19,
        "freq2": 2.69,
        "freq3": 4.47,
        "bri_f1": 0.87,
        "bri_f2": 1.97,
        "hue_f1": 1.17,
        "hue_f2": 2.61,
        "trem_f": 0.29,
        "air_trem_f": 0.37,
        "crop_ratio": 0.872 if is_agg else 0.886,
        "vignette_angle": cam_vignette,
        "chroma_dx": -1 if (dg[1] & 1) else 1,
        "chroma_dy": -1 if (dg[2] & 1) else 1,
        "cas_strength": cas_strength,
        "unsharp_luma": unsharp_luma,
        "unsharp_chroma": unsharp_chroma,
        "noise_y": noise_y,
        "noise_c": 0,
        "post_noise_y": post_noise_y,
        "post_noise_c": 1,
        "hue_amp1": round(sign * 0.68, 3),
        "hue_amp2": round(-sign * 0.52, 3),
        "contrast": cam_contrast,
        "saturation": cam_saturation,
        "gamma": cam_gamma,
        "wb_r": cam_wb_r,
        "wb_g": cam_wb_g,
        "wb_b": cam_wb_b,
        "psy_rd": cam_psy,
        "aq_mode": aq_mode,
        "aq_strength": f"{aq_strength_f:.2f}",
        "deblock": deblock,
        "keyint": keyint,
        "min_keyint": min_keyint,
        "bframes": bframes,
        "refs": refs,
        "crf": crf_val,
        "camera_profile": cam_key,
        "video_timescale": int(cam_spec.get("videoTimescale", 90000)),
        "aac_bitrate": str(cam_spec.get("aacBitrate", "192k")),
        "audio_warmth_tilt_db": float(cam_spec.get("audioWarmthTiltDb", 0.0)),
        "pitch_ratio": pitch_ratio,
        "eq_g1": 0.95,
        "eq_g2": -0.75,
        "eq_g3": 0.65,
        "eq_g4": 0.85,
        "eq_g5": -0.60,
        "ap_f1": _det_int(dg, 14, 290, 390),
        "ap_f2": _det_int(dg, 15, 700, 920),
        "ap_f3": _det_int(dg, 0, 1580, 2100),
        "ap_f4": _det_int(dg, 1, 3300, 4100),
        "ap_f5": _det_int(dg, 2, 6100, 7500),
        "ap_side": 2120,
        "ap_side_r": 2420,
        "echo_delays": f"{echo_d1}|{echo_d2}|{echo_d3}",
        "st_delay": 0.13,
        "vib_f": 2.75,
        "vib_d": 0.0026,
        "seed_v_pre": _det_seed(dg, 0),
        "seed_v_post": _det_seed(dg, 1),
        "seed_l": _det_seed(dg, 2),
        "seed_r": _det_seed(dg, 3),
        "seed_b": _det_seed(dg, 4),
        "seed_air": _det_seed(dg, 5),
        "ctime_offset_sec": ctime_offset_sec,
        "archetype": archetype,
        "curve_outputs": cv,
    }


def _compute_confidence(metrics: dict[str, Any], reasons_count: int, ref_similarity: float = 0.5) -> float:
    """
    Honest evidence-completeness + reference-profile similarity confidence in [0.35, 0.95].
    Never reports 1.00 while calibrationStatus.empiricalBenchmarkRun is false.
    """
    expected_keys = (
        "avg_luma", "entropy_y", "avg_temporal_diff",
        "audio_nf_db", "audio_hi14_db", "audio_hi17_db",
        "audio_mean_db", "duration_sec", "src_fps",
    )
    present = sum(1 for k in expected_keys if metrics.get(k) is not None)
    completeness = present / float(len(expected_keys))
    score = 0.38 + 0.36 * completeness + 0.16 * ref_similarity + (0.04 if reasons_count >= 2 else 0.0)
    if metrics.get("has_audio") is False:
        score = min(score, 0.85)
    return round(max(0.35, min(0.95, score)), 3)


def build_decision_plan(
    metrics: dict[str, Any],
    job_profile: dict[str, Any] | None = None,
    mode: str = "all_in_one",
    camera_profile: str = "apple",
    synthid_scramble: str = "aggressive",
    humanization_preset: str = "full_human",
    use_upscale: bool = True,
    tuning_overrides: dict[str, Any] | None = None,
) -> dict[str, Any]:
    policy = load_policy()
    tune = _clamp_tuning_overrides(tuning_overrides)
    vt = policy["thresholds"]["video"]
    at = policy["thresholds"]["audio"]
    routes = policy["audioRoutes"]

    cv = _compute_curve_outputs(metrics)
    matched_ref = match_reference_profile(metrics)
    cam_key = str(camera_profile or "apple").lower()
    profile = job_profile if job_profile is not None else build_deterministic_profile(
        metrics,
        synthid_scramble=synthid_scramble,
        humanization_preset=humanization_preset,
        camera_profile=cam_key,
        tuning_overrides=tune,
    )
    container = get_container_spec(cam_key)

    avg_luma = float(metrics.get("avg_luma") if metrics.get("avg_luma") is not None else 120.0)
    entropy_y = float(metrics.get("entropy_y") if metrics.get("entropy_y") is not None else 0.85)
    avg_tdiff = float(metrics.get("avg_temporal_diff") if metrics.get("avg_temporal_diff") is not None else 1.5)
    audio_nf_db = float(metrics.get("audio_nf_db") if metrics.get("audio_nf_db") is not None else -60.0)
    audio_hi14_db = float(metrics.get("audio_hi14_db") if metrics.get("audio_hi14_db") is not None else -65.0)
    audio_hi17_db = float(metrics.get("audio_hi17_db") if metrics.get("audio_hi17_db") is not None else -80.0)
    audio_mean_db = float(metrics.get("audio_mean_db") if metrics.get("audio_mean_db") is not None else -22.0)
    audio_low_db = float(metrics.get("audio_low_db") if metrics.get("audio_low_db") is not None else audio_mean_db)
    audio_ms_gap = float(metrics.get("audio_ms_gap") if metrics.get("audio_ms_gap") is not None else 10.0)
    channels = int(metrics.get("channels") or 2)
    digital_silences = int(metrics.get("audio_silence_cnt") or 0)
    suppress_hf_hiss = bool(metrics.get("suppress_hf_hiss"))
    speech_gain_db = 0.0 if suppress_hf_hiss else float(metrics.get("speech_gain_db") or 0.0)

    is_dark = avg_luma < float(vt["darkLumaMax"])
    is_bright = avg_luma > float(vt["brightLumaMin"])
    is_plastic = (0.0 <= entropy_y < float(vt["plasticEntropyMax"])) or (
        0.0 <= avg_tdiff < float(vt["plasticTemporalDiffMax"])
    )
    is_high_motion = avg_tdiff >= float(vt["highMotionTemporalDiffMin"])

    base_voice_ref = audio_low_db if suppress_hf_hiss else audio_mean_db
    mono_comp_db = float(at["monoCompDb"]) if channels == 1 else 0.0
    expected_voice_db = base_voice_ref + speech_gain_db - mono_comp_db
    is_quiet_sparse = suppress_hf_hiss or (expected_voice_db < float(at["quietSparseVoiceMaxDb"]))
    recenter_stereo = suppress_hf_hiss or (audio_ms_gap < float(at["stereoRecenterMsGapMax"]))

    has_elevated_floor = (not suppress_hf_hiss) and (audio_nf_db > float(at["elevatedFloorDb"])) and (digital_silences == 0)
    is_continuous_bgm = (
        (not suppress_hf_hiss)
        and (digital_silences == 0)
        and (audio_nf_db > float(at["continuousBgmFloorDb"]))
        and ((audio_low_db - audio_hi14_db) >= float(at["continuousBgmLowToHi14GapDb"]))
        and (audio_hi14_db < float(at["continuousBgmHi14MaxDb"]))
    )
    has_real_hf_hiss = (
        (not suppress_hf_hiss)
        and (digital_silences == 0)
        and (
            (audio_nf_db > float(at["hissFloorDb"]) and audio_hi14_db > float(at["hissHi14Db"]))
            or (
                audio_nf_db > float(at["hissFlatFloorDb"])
                and (
                    audio_hi14_db > float(at["hissFlatHi14Db"])
                    or (audio_low_db - audio_hi14_db) < float(at["hissFlatLowToHi14GapDb"])
                )
            )
        )
    )
    has_native_air = (
        (not suppress_hf_hiss)
        and (audio_hi17_db >= float(at["nativeAirHi17MinDb"]))
        and ((audio_mean_db - audio_hi17_db) < float(at["nativeAirCliffMaxDb"]))
    )
    has_vocoder_cliff = (
        (not suppress_hf_hiss)
        and (audio_hi17_db <= float(at["vocoderCliffHi17MaxDb"]))
        and (audio_hi14_db <= float(at["vocoderCliffHi14MaxDb"]))
    )
    has_hot_hi14 = (audio_hi14_db > float(at["hotHi14Db"])) or (
        is_quiet_sparse and audio_hi14_db > expected_voice_db - 13.0
    )

    reasons: list[str] = []
    if suppress_hf_hiss:
        audio_route = "muted_hf_hiss"
        reasons.append("audio:hf_hiss_on_quiet_clip")
    elif has_real_hf_hiss:
        audio_route = "denoise_hissy_input"
        reasons.append(f"audio:real_hf_hiss(nf={audio_nf_db:.1f},hi14={audio_hi14_db:.1f})")
    elif is_continuous_bgm or (has_elevated_floor and has_native_air and not has_vocoder_cliff):
        audio_route = "preserve_music_ambient"
        reasons.append(f"audio:clean_bgm_or_ambient(nf={audio_nf_db:.1f},hi17={audio_hi17_db:.1f})")
    elif has_vocoder_cliff:
        audio_route = "vocoder_cliff_repair"
        reasons.append(f"audio:vocoder_cliff(hi14={audio_hi14_db:.1f},hi17={audio_hi17_db:.1f})")
    else:
        audio_route = "quiet_dry_vocal_room"
        reasons.append(f"audio:dry_vocal_zero_hiss(nf={audio_nf_db:.1f},sil={digital_silences})")

    route_cfg = routes[audio_route]
    if audio_route in ("quiet_dry_vocal_room", "vocoder_cliff_repair", "muted_hf_hiss"):
        # Smooth continuous curve-derived room bed scale + bounded safe auto-tuning delta
        raw_pink = max(
            float(route_cfg["basePinkScale"]) * 0.55,
            cv["nf_room_scale"] + float(tune["pink_scale_delta"]),
        )
        base_pink_scale = round(
            max(0.20, min(float(route_cfg["maxPinkScale"]), raw_pink)),
            3,
        )
        if digital_silences > 0:
            base_pink_scale = round(max(base_pink_scale, float(route_cfg["basePinkScale"])), 3)
    else:
        base_pink_scale = float(route_cfg["basePinkScale"])

    if cv["cadence_risk"] >= 0.55:
        reasons.append(f"video:fractional_fps_mcfi(risk={cv['cadence_risk']:.2f})")
    if is_plastic:
        reasons.append(f"video:plastic_low_grain(ent={entropy_y:.3f},tdiff={avg_tdiff:.2f})")
    if is_high_motion:
        reasons.append(f"video:high_motion(tdiff={avg_tdiff:.2f},warp={cv['effective_warp_px']:.2f}px)")
    if is_dark:
        reasons.append(f"video:dark_luma({avg_luma:.1f},aq={cv['aq_strength']:.2f})")
    elif is_bright:
        reasons.append(f"video:bright_luma({avg_luma:.1f})")
    if audio_ms_gap >= float(at.get("pseudoMonoMsGapMin", 26.0)):
        reasons.append(f"audio:pseudo_mono_widen(ms={audio_ms_gap:.1f}dB,w={cv['stereo_width_factor']:.2f})")
    reasons.append(f"ref:{matched_ref['id']}(sim={matched_ref['similarity']:.2f})")
    reasons.append(
        f"cam:{cam_key}({container['majorBrand']}/{container['videoHandler']}/ts={container.get('videoTimescale', 90000)}/refs={container.get('refs', 3)})"
    )

    archetype = (
        ("dark_" if is_dark else "bright_" if is_bright else "balanced_")
        + ("plastic" if is_plastic else "motion" if is_high_motion else "standard")
    )

    confidence = _compute_confidence(metrics, len(reasons), matched_ref["similarity"])
    cadence_level = "high" if cv["cadence_risk"] >= 0.60 else ("medium" if cv["cadence_risk"] >= 0.25 else "low")
    bit_boost = round(max(cv["bit_budget_boost"], 1.08 if use_upscale else 1.0), 3)

    return {
        "policy_version": policy["policyVersion"],
        "calibration_mode": policy["calibrationStatus"]["mode"],
        "empirical_benchmark_run": bool(policy["calibrationStatus"]["empiricalBenchmarkRun"]),
        "confidence": confidence,
        "reasons": reasons,
        "mode": mode,
        "camera_profile": cam_key,
        "archetype": archetype,
        "audio_archetype": audio_route,
        "audio_route": audio_route,
        "audio_route_cfg": dict(route_cfg),
        "container_spec": container,
        "matched_reference": matched_ref,
        "curve_outputs": cv,
        "cadence_risk": cadence_level,
        "is_dark": is_dark,
        "is_plastic": is_plastic,
        "is_quiet_sparse": is_quiet_sparse,
        "suppress_hf_hiss": suppress_hf_hiss,
        "recenter_stereo": recenter_stereo,
        "base_pink_scale": base_pink_scale,
        "max_pink_scale": float(route_cfg["maxPinkScale"]),
        "base_air_scale": float(route_cfg["baseAirScale"]),
        "enable_voice_humanizer_air": bool(route_cfg.get("enableVoiceHumanizerAir", False)),
        "enable_exciter": bool(route_cfg.get("enableExciter", False)),
        "use_adaptive_denoise": bool(route_cfg.get("enableAdaptiveDenoise", False)),
        "room_bed_lowpass_hz": int(at["roomBedLowpassHz"]),
        "mono_comp_db": mono_comp_db,
        "tame_hot_hi14": has_hot_hi14,
        "bit_budget_boost": bit_boost,
        "profile_keyint": int(profile.get("keyint", 60)),
    }


def resolve_audio_air_from_policy(
    audio_route: str = "quiet_dry_vocal_room",
    expected_voice_db: float = -22.0,
    input_hi14_db: float = -65.0,
    input_hi17_db: float = -80.0,
    pink_scale: float = 1.0,
) -> tuple[float, float, float, float, float, float, float, int]:
    """
    Zero-Hiss curve-driven audio bed & subtle harmonic bridge.
    Returns: (pink_amp, brown_amp, 0.0, 0.0, ex_amount, ex_drive, ex_blend, ex_freq)
    """
    policy = load_policy()
    curves = policy.get("curves", {})
    routes = policy["audioRoutes"]
    cfg = routes.get(audio_route, routes["quiet_dry_vocal_room"])
    clamped_scale = max(0.0, min(float(cfg.get("maxPinkScale", 1.50)), float(pink_scale)))
    voice_scale = eval_curve(curves.get("voiceToBedScale", []), expected_voice_db, 1.0)
    pink_amp = round(float(cfg.get("pinkAmpBase", 0.0)) * voice_scale * clamped_scale, 6)
    brown_amp = round(float(cfg.get("brownAmpBase", 0.0)) * voice_scale * clamped_scale, 6)

    if not cfg.get("enableExciter", False):
        return (pink_amp, brown_amp, 0.0, 0.0, 0.0, 1.0, 0.0, int(cfg.get("exciterFreqHz", 7200)))

    eff_hi17 = min(input_hi17_db, input_hi14_db - 2.5)
    factor = eval_curve(curves.get("hi17DeficitToExciterFactor", []), eff_hi17, 0.0)
    quiet_damp = 0.35 if expected_voice_db < -28.0 else 1.0
    ex_amount = round(min(float(cfg.get("exciterAmountCap", 0.16)), (0.06 + 0.10 * factor) * quiet_damp), 2)
    ex_drive = round(min(float(cfg.get("exciterDriveCap", 1.05)), 1.02 + 0.03 * factor), 2)
    ex_blend = round(min(float(cfg.get("exciterBlendCap", 0.10)), (0.04 + 0.06 * factor) * quiet_damp), 2)
    ex_freq = int(cfg.get("exciterFreqHz", 7200))
    return (pink_amp, brown_amp, 0.0, 0.0, ex_amount, ex_drive, ex_blend, ex_freq)


def _run_self_test() -> dict[str, Any]:
    policy = load_policy()
    results = []
    for ref in policy.get("referenceProfiles", []):
        f = ref["features"]
        m = {
            "src_fps": f["srcFps"],
            "avg_luma": f["avgLuma"],
            "entropy_y": f["entropyY"],
            "avg_temporal_diff": f["avgTemporalDiff"],
            "audio_nf_db": f["audioNfDb"],
            "audio_hi14_db": f["audioHi14Db"],
            "audio_hi17_db": f["audioHi17Db"],
            "audio_ms_gap": f["audioMsGap"],
            "audio_silence_cnt": int(f["digitalSilences"]),
            "audio_mean_db": -19.0,
            "audio_low_db": -19.5,
            "duration_sec": 10.0,
        }
        p = build_deterministic_profile(m)
        plan = build_decision_plan(m, p)
        results.append({
            "expected": ref["id"],
            "matched": plan["matched_reference"]["id"],
            "sim": plan["matched_reference"]["similarity"],
            "route": plan["audio_route"],
            "pinkScale": plan["base_pink_scale"],
            "warp": plan["curve_outputs"]["effective_warp_px"],
            "keyint": p["keyint"],
            "aq": p["aq_strength"],
            "cadenceRisk": plan["cadence_risk"],
            "conf": plan["confidence"],
        })
    passed = sum(1 for r in results if r["expected"] == r["matched"])
    return {"ok": passed == len(results), "policy": policy["policyVersion"], "matchedCount": passed, "total": len(results), "results": results}


if __name__ == "__main__":
    if "--self-test" in sys.argv:
        print(json.dumps(_run_self_test(), indent=2))
    else:
        p = build_deterministic_profile({"avg_luma": 120, "entropy_y": 0.91, "avg_temporal_diff": 1.6})
        plan = build_decision_plan({"avg_luma": 120, "entropy_y": 0.91, "avg_temporal_diff": 1.6, "audio_nf_db": -52.0, "audio_hi14_db": -60.0, "audio_hi17_db": -74.0, "audio_mean_db": -18.4, "audio_low_db": -18.5, "audio_silence_cnt": 0}, p)
        print(json.dumps({"ok": True, "policy": plan["policy_version"], "audio_route": plan["audio_route"], "matched_reference": plan["matched_reference"], "confidence": plan["confidence"], "curve_outputs": plan["curve_outputs"]}, indent=2))
