#!/usr/bin/env python3
"""
MetaCleaner Deterministic Decision Engine (Single Source of Truth).
Reads calibrated rules & invariants from data/metacleaner-policy.json so Python
and Node/TypeScript stay 100% synchronized with zero manual drift and zero random.SystemRandom().
"""

from __future__ import annotations

import hashlib
import json
import math
import os
from functools import lru_cache
from typing import Any

_SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
_ROOT_DIR = os.path.dirname(_SCRIPT_DIR)
_POLICY_PATH = os.path.join(_ROOT_DIR, "data", "metacleaner-policy.json")


@lru_cache(maxsize=1)
def load_policy() -> dict[str, Any]:
    with open(_POLICY_PATH, "r", encoding="utf-8") as fh:
        return json.load(fh)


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


def build_deterministic_profile(
    metrics: dict[str, Any] | None = None,
    synthid_scramble: str = "aggressive",
    humanization_preset: str = "full_human",
    fingerprint: str = "",
) -> dict[str, Any]:
    """
    Build a deterministic, evidence-bounded camera/ISP/GOP profile.
    No random.SystemRandom(): identical input metrics + fingerprint always produce identical parameters.
    """
    policy = load_policy()
    m = metrics or {}
    vt = policy["thresholds"]["video"]
    vd = policy["videoDefaults"]

    avg_luma = float(m.get("avg_luma") or 120.0)
    entropy_y = float(m.get("entropy_y") or 0.85)
    avg_tdiff = float(m.get("avg_temporal_diff") or 1.5)
    duration_sec = float(m.get("duration_sec") or 0.0)
    src_fps = float(m.get("src_fps") or 0.0)

    is_dark = avg_luma < float(vt["darkLumaMax"])
    is_bright = avg_luma > float(vt["brightLumaMin"])
    is_plastic = (0.0 < entropy_y < float(vt["plasticEntropyMax"])) or (
        0.0 < avg_tdiff < float(vt["plasticTemporalDiffMax"])
    )
    is_high_motion = avg_tdiff >= float(vt["highMotionTemporalDiffMin"])

    archetype = (
        ("dark_" if is_dark else "bright_" if is_bright else "balanced_")
        + ("plastic" if is_plastic else "motion" if is_high_motion else "standard")
    )

    seed_basis = fingerprint or (
        f"{m.get('width', 0)}x{m.get('height', 0)}:{duration_sec:.3f}:{src_fps:.3f}:"
        f"{avg_luma:.1f}:{entropy_y:.4f}:{avg_tdiff:.3f}:{synthid_scramble}:{humanization_preset}"
    )
    dg = _det_digest(f"mc_v1|{seed_basis}")

    is_agg = synthid_scramble == "aggressive"
    has_grain = humanization_preset in ("grain", "full_human")
    has_handheld = humanization_preset in ("handheld", "full_human")
    has_warmth = humanization_preset in ("warmth", "full_human")

    sign = -1.0 if (dg[0] & 1) else 1.0
    # Tight calibrated speed/pitch shifts (avoids noticeable pitch/timing artifacts)
    speed_pts = _det_range(dg, 1, float(vd["speedLow"]), float(vd["speedHigh"]), 4)
    pitch_ratio = _det_range(dg, 2, float(vd["pitchLow"]), float(vd["pitchHigh"]), 4)
    if abs(speed_pts - 1.0) < 0.002:
        speed_pts = 0.996 if sign < 0 else 1.004
    if abs(pitch_ratio - 1.0) < 0.002:
        pitch_ratio = 0.996 if sign < 0 else 1.004

    keyint = int(vd["keyintByArchetype"].get(archetype, 64))
    min_keyint = int(vd["minKeyintByArchetype"].get(archetype, 18))
    bframes = int(vd.get("bframes", 2))
    refs = int(vd.get("refs", 3))
    aq_mode = int(vd.get("aqMode", 3))
    crf_val = str(vd.get("crf", "21"))
    deblock = str(vd.get("deblock", "-2,-2"))

    # Adapt grain/warp deterministically from visual evidence
    low_entropy = 0.0 < entropy_y < float(vt["lowEntropyMax"])
    if is_plastic and is_agg:
        noise_y = 2 if low_entropy else 1
        post_noise_y = 3 if low_entropy else 2
        warp_ax = round(sign * (3.0 if low_entropy else 2.7), 2)
        warp_ay = round(sign * (2.6 if low_entropy else 2.4), 2)
        unsharp_luma = 0.09
        unsharp_chroma = 0.04
        cas_strength = 0.11
    elif is_high_motion:
        noise_y = 1 if has_grain else 1
        post_noise_y = 2
        warp_ax = round(sign * 2.0, 2)
        warp_ay = round(sign * 1.8, 2)
        unsharp_luma = 0.07
        unsharp_chroma = 0.03
        cas_strength = 0.09
    else:
        noise_y = 2 if has_grain else 1
        post_noise_y = 3 if has_grain else 2
        warp_ax = round(sign * _det_range(dg, 3, 2.2, 2.8 if is_agg else 2.4, 2), 2)
        warp_ay = round(sign * _det_range(dg, 4, 1.9, 2.5 if is_agg else 2.1, 2), 2)
        unsharp_luma = 0.08 if not is_dark else 0.07
        unsharp_chroma = 0.03
        cas_strength = 0.10

    cycles = vd.get("warpCycles", [[3, 7], [4, 9], [5, 8]])
    k1_cyc, k2_cyc = cycles[dg[5] % len(cycles)]

    aq_strength_f = 1.18 if is_dark else (1.14 if is_plastic else 1.12)
    echo_d1 = 7 if is_high_motion else 8
    echo_d2 = 16 if is_high_motion else 17
    echo_d3 = 27 if is_high_motion else 29

    # Deterministic creation-time offset (1h..12h before call site uses this integer)
    ctime_offset_sec = 3600 + (int.from_bytes(dg[8:12], "big") % 39600)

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
        "vignette_angle": 0.088,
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
        "contrast": 1.010,
        "saturation": 0.978 if has_warmth else 0.970,
        "gamma": 1.003,
        "wb_r": 1.004 if has_warmth else 1.001,
        "wb_g": 1.001,
        "wb_b": 0.998 if has_warmth else 1.001,
        "psy_rd": "1.14,0.13",
        "aq_mode": aq_mode,
        "aq_strength": f"{aq_strength_f:.2f}",
        "deblock": deblock,
        "keyint": keyint,
        "min_keyint": min_keyint,
        "bframes": bframes,
        "refs": refs,
        "crf": crf_val,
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
    }


def _compute_confidence(metrics: dict[str, Any], reasons_count: int) -> float:
    """
    Honest evidence-completeness & rule-margin confidence in [0.35, 0.96].
    Never reports 1.00 because calibrationStatus.empiricalBenchmarkRun is false.
    """
    expected_keys = (
        "avg_luma", "entropy_y", "avg_temporal_diff",
        "audio_nf_db", "audio_hi14_db", "audio_hi17_db",
        "audio_mean_db", "duration_sec", "src_fps",
    )
    present = sum(1 for k in expected_keys if metrics.get(k) is not None)
    completeness = present / float(len(expected_keys))
    score = 0.42 + 0.46 * completeness + (0.04 if reasons_count >= 2 else 0.0)
    # Slightly discount when audio is missing or extreme sparse
    if metrics.get("has_audio") is False:
        score = min(score, 0.85)
    return round(max(0.35, min(0.96, score)), 3)


def build_decision_plan(
    metrics: dict[str, Any],
    job_profile: dict[str, Any] | None = None,
    mode: str = "all_in_one",
    camera_profile: str = "apple",
    synthid_scramble: str = "aggressive",
    humanization_preset: str = "full_human",
    use_upscale: bool = True,
) -> dict[str, Any]:
    policy = load_policy()
    vt = policy["thresholds"]["video"]
    at = policy["thresholds"]["audio"]
    routes = policy["audioRoutes"]

    profile = job_profile if job_profile is not None else build_deterministic_profile(
        metrics, synthid_scramble=synthid_scramble, humanization_preset=humanization_preset
    )
    container = get_container_spec(camera_profile)

    avg_luma = float(metrics.get("avg_luma") or 120.0)
    entropy_y = float(metrics.get("entropy_y") or 0.85)
    avg_tdiff = float(metrics.get("avg_temporal_diff") or 1.5)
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
    is_plastic = (0.0 < entropy_y < float(vt["plasticEntropyMax"])) or (
        0.0 < avg_tdiff < float(vt["plasticTemporalDiffMax"])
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
    if is_plastic:
        reasons.append(f"video:plastic_low_grain(ent={entropy_y:.3f},tdiff={avg_tdiff:.2f})")
    if is_high_motion:
        reasons.append(f"video:high_motion(tdiff={avg_tdiff:.2f})")
    if is_dark:
        reasons.append(f"video:dark_luma({avg_luma:.1f})")
    elif is_bright:
        reasons.append(f"video:bright_luma({avg_luma:.1f})")
    reasons.append(f"container:{container['majorBrand']}:{container['videoHandler']}")

    archetype = (
        ("dark_" if is_dark else "bright_" if is_bright else "balanced_")
        + ("plastic" if is_plastic else "motion" if is_high_motion else "standard")
    )

    confidence = _compute_confidence(metrics, len(reasons))
    return {
        "policy_version": policy["policyVersion"],
        "calibration_mode": policy["calibrationStatus"]["mode"],
        "empirical_benchmark_run": bool(policy["calibrationStatus"]["empiricalBenchmarkRun"]),
        "confidence": confidence,
        "reasons": reasons,
        "mode": mode,
        "archetype": archetype,
        "audio_archetype": audio_route,
        "audio_route": audio_route,
        "audio_route_cfg": dict(route_cfg),
        "container_spec": container,
        "is_dark": is_dark,
        "is_plastic": is_plastic,
        "is_quiet_sparse": is_quiet_sparse,
        "suppress_hf_hiss": suppress_hf_hiss,
        "recenter_stereo": recenter_stereo,
        "base_pink_scale": float(route_cfg["basePinkScale"]),
        "max_pink_scale": float(route_cfg["maxPinkScale"]),
        "base_air_scale": float(route_cfg["baseAirScale"]),
        "enable_voice_humanizer_air": bool(route_cfg.get("enableVoiceHumanizerAir", False)),
        "enable_exciter": bool(route_cfg.get("enableExciter", False)),
        "use_adaptive_denoise": bool(route_cfg.get("enableAdaptiveDenoise", False)),
        "room_bed_lowpass_hz": int(at["roomBedLowpassHz"]),
        "mono_comp_db": mono_comp_db,
        "tame_hot_hi14": has_hot_hi14,
        "bit_budget_boost": 1.12 if (is_plastic or is_dark or use_upscale) else 1.0,
    }


def resolve_audio_air_from_policy(
    audio_route: str = "quiet_dry_vocal_room",
    expected_voice_db: float = -22.0,
    input_hi14_db: float = -65.0,
    input_hi17_db: float = -80.0,
    pink_scale: float = 1.0,
) -> tuple[float, float, float, float, float, float, float, int]:
    """
    Zero-Hiss policy-driven audio bed & subtle harmonic bridge.
    Returns: (pink_amp, brown_amp, 0.0, 0.0, ex_amount, ex_drive, ex_blend, ex_freq)
    """
    policy = load_policy()
    routes = policy["audioRoutes"]
    cfg = routes.get(audio_route, routes["quiet_dry_vocal_room"])
    clamped_scale = max(0.0, min(float(cfg.get("maxPinkScale", 0.95)), float(pink_scale)))
    voice_scale = max(0.75, min(1.15, 10.0 ** ((expected_voice_db + 22.0) / 40.0)))
    pink_amp = round(float(cfg.get("pinkAmpBase", 0.0)) * voice_scale * clamped_scale, 6)
    brown_amp = round(float(cfg.get("brownAmpBase", 0.0)) * voice_scale * clamped_scale, 6)

    if not cfg.get("enableExciter", False):
        return (pink_amp, brown_amp, 0.0, 0.0, 0.0, 1.0, 0.0, int(cfg.get("exciterFreqHz", 7200)))

    eff_hi17 = min(input_hi17_db, input_hi14_db - 2.5)
    deficit_17 = max(0.0, -56.0 - eff_hi17)
    factor = min(1.0, deficit_17 / 22.0)
    quiet_damp = 0.35 if expected_voice_db < -28.0 else 1.0
    ex_amount = round(min(float(cfg.get("exciterAmountCap", 0.16)), (0.06 + 0.10 * factor) * quiet_damp), 2)
    ex_drive = round(min(float(cfg.get("exciterDriveCap", 1.05)), 1.02 + 0.03 * factor), 2)
    ex_blend = round(min(float(cfg.get("exciterBlendCap", 0.10)), (0.04 + 0.06 * factor) * quiet_damp), 2)
    ex_freq = int(cfg.get("exciterFreqHz", 7200))
    return (pink_amp, brown_amp, 0.0, 0.0, ex_amount, ex_drive, ex_blend, ex_freq)


if __name__ == "__main__":
    p = build_deterministic_profile({"avg_luma": 120, "entropy_y": 0.91, "avg_temporal_diff": 1.6})
    plan = build_decision_plan({"avg_luma": 120, "entropy_y": 0.91, "avg_temporal_diff": 1.6, "audio_nf_db": -52.0, "audio_hi14_db": -60.0, "audio_hi17_db": -74.0, "audio_mean_db": -18.4, "audio_low_db": -18.5, "audio_silence_cnt": 0}, p)
    print(json.dumps({"ok": True, "policy": plan["policy_version"], "audio_route": plan["audio_route"], "confidence": plan["confidence"], "reasons": plan["reasons"]}, indent=2))
