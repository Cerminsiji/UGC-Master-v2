#!/usr/bin/env python3
"""
Cloud Python FFmpeg Wrapper & Strict Frame-by-Frame Filter Pipeline
Engineered for Anti-SynthID Disruption, Zero-SEI Bitstream Scrubbing,
Hardware OEM Stamping, Deep MP4 Binary Sanitization, and Live Progress Reporting.
"""

import sys
import os
import re
import time
import math
import shutil
import subprocess
import json
import argparse
import tempfile
import random
import threading
from datetime import datetime, timezone

_SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
if _SCRIPT_DIR not in sys.path:
    sys.path.insert(0, _SCRIPT_DIR)
try:
    from voice_humanizer import humanize_voice_wav
except Exception:
    humanize_voice_wav = None
try:
    from frame_humanizer import ensure_frame_humanizer_binary
except Exception:
    ensure_frame_humanizer_binary = None

def _map_node_arch(machine: str) -> str:
    m = machine.lower()
    if m in ("x86_64", "amd64"):
        return "x64"
    if m in ("aarch64", "arm64"):
        return "arm64"
    if m in ("i386", "i686", "x86"):
        return "ia32"
    return m

def find_binary(name: str) -> str:
    """Locate executable binary across env overrides, static modules, standalone roots, and linux paths."""
    env_override = os.environ.get("FFMPEG_BIN" if name == "ffmpeg" else "FFPROBE_BIN")
    script_root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    arch = _map_node_arch(os.uname().machine)
    plat = "linux" if sys.platform.startswith("linux") else sys.platform

    candidates = []
    if env_override:
        candidates.append(env_override)

    roots = [
        os.getcwd(),
        script_root,
        os.path.join(os.getcwd(), ".next", "standalone"),
        "/workspace",
        "/app/applet",
    ]
    for root in roots:
        if name == "ffmpeg":
            candidates.append(os.path.join(root, "node_modules", "ffmpeg-static", "ffmpeg"))
        else:
            candidates.append(os.path.join(root, "node_modules", "ffprobe-static", "bin", plat, arch, "ffprobe"))
            candidates.append(os.path.join(root, "node_modules", "ffprobe-static", "bin", "linux", "x64", "ffprobe"))

    candidates.extend([
        f"/usr/bin/{name}",
        f"/usr/local/bin/{name}",
        f"/bin/{name}",
    ])

    for c in candidates:
        if c and os.path.isfile(c):
            if not os.access(c, os.X_OK):
                try:
                    os.chmod(c, 0o755)
                except Exception:
                    pass
            if os.access(c, os.X_OK):
                return c

    system_path = shutil.which(name)
    if system_path:
        return system_path
    return name

FFMPEG_BIN = find_binary("ffmpeg")
FFPROBE_BIN = find_binary("ffprobe")

def _get_safe_cloud_threads() -> tuple[str, str]:
    """Read container cgroup CPU quota so libx264 never over-allocates thread pools/RAM on Cloud Run."""
    quota_cores = float(os.cpu_count() or 2)
    try:
        with open("/sys/fs/cgroup/cpu.max", "r", encoding="utf-8") as f:
            parts = f.read().strip().split()
            if len(parts) == 2 and parts[0] != "max":
                quota = float(parts[0])
                period = float(parts[1])
                if period > 0 and quota > 0:
                    quota_cores = quota / period
    except Exception:
        try:
            with open("/sys/fs/cgroup/cpu/cpu.cfs_quota_us", "r", encoding="utf-8") as fq, open(
                "/sys/fs/cgroup/cpu/cpu.cfs_period_us", "r", encoding="utf-8"
            ) as fp:
                q = float(fq.read().strip())
                p = float(fp.read().strip())
                if q > 0 and p > 0:
                    quota_cores = q / p
        except Exception:
            pass
    enc_threads = max(2, min(4, int(round(quota_cores)) or 2))
    return str(enc_threads), "2"


CLOUD_ENC_THREADS, CLOUD_FILTER_THREADS = _get_safe_cloud_threads()


def _compute_target_dimensions(width: int, height: int, upscale_1080p: bool = True) -> tuple[int, int]:
    if width < 64 or height < 64:
        return 0, 0
    even_w = (width // 2) * 2
    even_h = (height // 2) * 2
    if not upscale_1080p:
        return even_w, even_h
    short_side = min(even_w, even_h)
    if short_side != 1080 and (short_side < 1080 or short_side > 1080):
        scale_factor = 1080.0 / float(short_side)
        target_w = (int(round(even_w * scale_factor)) // 2) * 2
        target_h = (int(round(even_h * scale_factor)) // 2) * 2
        return target_w, target_h
    return even_w, even_h


def _compute_warp_dimensions(width: int, height: int, upscale_1080p: bool = True) -> tuple[int, int]:
    """
    Compute 1.33x supersampled warp resolution (e.g. 1440x2560 for 1080x1920) so FFmpeg remap
    anti-aliases cleanly when downsampled via Lanczos, eliminating stair-stepping and 1080p downscaling.
    """
    target_w, target_h = _compute_target_dimensions(width, height, upscale_1080p)
    if target_w < 64 or target_h < 64:
        return 1440, 2560
    short_side = min(target_w, target_h)
    warp_short = 1440 if short_side >= 1080 else min(1440, max(960, int(round(short_side * 1.35))))
    scale_factor = float(warp_short) / float(short_side)
    return (int(round(target_w * scale_factor)) // 2) * 2, (int(round(target_h * scale_factor)) // 2) * 2


def _generate_zero_crop_warp_maps(
    temp_dir: str,
    warp_w: int,
    warp_h: int,
    job_profile: dict,
) -> tuple[str | None, str | None]:
    """
    Generate a 225-frame (7.5s @ 30fps) dual-harmonic aperiodic 16-bit raw gray16le warp stream (.nut)
    for FFmpeg 'remap' using randomized incommensurate temporal periods and a border-reaching
    pow(sin(PI*X)*sin(PI*Y), 0.42) boundary envelope (strictly 0.0 px on all 4 borders).
    """
    if warp_w < 64 or warp_h < 64:
        return None, None
    xmap_path = os.path.join(temp_dir, "warp_x.nut")
    ymap_path = os.path.join(temp_dir, "warp_y.nut")
    mw = 144 if warp_w <= warp_h else 256
    mh = 256 if warp_w <= warp_h else 144
    ax = float(job_profile.get("warp_ax", 5.2))
    ay = float(job_profile.get("warp_ay", 4.6))
    ph1 = float(job_profile.get("warp_ph1", 0.7))
    ph2 = float(job_profile.get("warp_ph2", 1.2))
    ph3 = float(job_profile.get("warp_ph3", 0.4))
    ph4 = float(job_profile.get("warp_ph4", 1.7))
    p1 = float(job_profile.get("warp_p1", 3.47))
    p2 = float(job_profile.get("warp_p2", 1.79))

    env_expr = f"pow(max(0,sin(PI*X/{mw - 1})),0.42)*pow(max(0,sin(PI*Y/{mh - 1})),0.42)"
    x_expr = (
        f"clip(round((X/{mw - 1})*{warp_w - 1}+{ax:.3f}*{env_expr}"
        f"*(0.65*sin(2.4*PI*X/{mw - 1}+0.92*sin(2*PI*T/{p1:.2f})+{ph1:.3f})+0.35*cos(3.3*PI*Y/{mh - 1}+1.7*PI*X/{mw - 1}+0.78*cos(2*PI*T/{p2:.2f})+{ph2:.3f}))),0,{warp_w - 1})"
    )
    y_expr = (
        f"clip(round((Y/{mh - 1})*{warp_h - 1}+{ay:.3f}*{env_expr}"
        f"*(0.65*cos(2.2*PI*Y/{mh - 1}+0.88*cos(2*PI*T/{p1:.2f})+{ph3:.3f})+0.35*sin(3.1*PI*X/{mw - 1}-1.5*PI*Y/{mh - 1}+0.76*sin(2*PI*T/{p2:.2f})+{ph4:.3f}))),0,{warp_h - 1})"
    )
    cmd = [
        FFMPEG_BIN, "-nostdin", "-y",
        "-f", "lavfi", "-i", f"nullsrc=s={mw}x{mh}:d=12.0:r=30,format=gray16le",
        "-filter_complex",
        f"[0:v]split=2[gx][gy];"
        f"[gx]geq=lum='{x_expr}'[xm];"
        f"[gy]geq=lum='{y_expr}'[ym]",
        "-map", "[xm]", "-c:v", "rawvideo", "-pix_fmt", "gray16le", xmap_path,
        "-map", "[ym]", "-c:v", "rawvideo", "-pix_fmt", "gray16le", ymap_path,
    ]
    try:
        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=35)
        if (
            res.returncode == 0
            and os.path.isfile(xmap_path) and os.path.getsize(xmap_path) > 65536
            and os.path.isfile(ymap_path) and os.path.getsize(ymap_path) > 65536
        ):
            return xmap_path, ymap_path
    except Exception:
        pass
    for p in (xmap_path, ymap_path):
        try:
            if os.path.isfile(p):
                os.unlink(p)
        except Exception:
            pass
    return None, None


def generate_organic_job_profile(
    synthid_scramble: str = "aggressive",
    humanization_preset: str = "full_human",
) -> dict:
    """Per-job randomized organic camera/ISP parameters, compact x264 entropy & SynthID weights."""
    rng = random.SystemRandom()
    rot_sign = rng.choice((-1.0, 1.0))
    speed_pts = (
        round(rng.uniform(0.986, 0.994), 4)
        if rng.random() < 0.60
        else round(rng.uniform(1.006, 1.014), 4)
    )
    pitch_choice = (
        round(rng.uniform(0.974, 0.986), 4)
        if rng.random() < 0.60
        else round(rng.uniform(1.014, 1.026), 4)
    )
    is_agg = synthid_scramble == "aggressive"
    has_grain = humanization_preset in ("grain", "full_human")
    has_handheld = humanization_preset in ("handheld", "full_human")
    has_warmth = humanization_preset in ("warmth", "full_human")

    noise_y = 3 if has_grain else 2
    noise_c = 1
    post_noise_y = 5 if has_grain else 4
    post_noise_c = 2

    keyint = rng.randint(48, 84)
    min_keyint = rng.randint(12, 22)
    bframes = rng.choice((2, 3))
    refs = rng.choice((2, 3))
    aq_mode = 3
    crf_val = "21"

    echo_d1 = rng.randint(6, 10)
    echo_d2 = rng.randint(14, 21)
    echo_d3 = rng.randint(25, 36)
    k1_cyc, k2_cyc = rng.choice(((3, 7), (4, 9), (5, 8)))

    return {
        "trim_start": round(rng.uniform(0.006, 0.014), 3),
        "speed_pts": speed_pts,
        "pre_resample_x": round(rng.uniform(1.032, 1.048), 3),
        "pre_resample_y": round(rng.uniform(1.012, 1.024), 3),
        "warp_ax": round(rng.choice((-1.0, 1.0)) * rng.uniform(2.2, 3.2 if is_agg else 2.6), 2),
        "warp_ay": round(rng.choice((-1.0, 1.0)) * rng.uniform(1.9, 2.8 if is_agg else 2.3), 2),
        "warp_ph1": round(rng.uniform(0.15, 2.95), 3),
        "warp_ph2": round(rng.uniform(0.15, 2.95), 3),
        "warp_ph3": round(rng.uniform(0.15, 2.95), 3),
        "warp_ph4": round(rng.uniform(0.15, 2.95), 3),
        "warp_p1": round(12.0 / k1_cyc, 4),
        "warp_p2": round(12.0 / k2_cyc, 4),
        "lens_cx": round(rng.uniform(0.478, 0.522), 3),
        "lens_cy": round(rng.uniform(0.478, 0.522), 3),
        "lens_k1": round(rng.uniform(-0.072, -0.048), 4),
        "lens_k2": round(rng.uniform(0.015, 0.025), 4),
        "rot_bias": round(rot_sign * rng.uniform(0.0320, 0.0440), 4),
        "rot_a1": round(rng.uniform(0.0074, 0.0102) if has_handheld else rng.uniform(0.0052, 0.0072), 4),
        "rot_a2": round(rng.uniform(0.0032, 0.0046), 4),
        "rot_a3": round(rng.uniform(0.0016, 0.0025), 4),
        "freq1": round(rng.uniform(1.03, 1.39), 2),
        "freq2": round(rng.uniform(2.43, 2.97), 2),
        "freq3": round(rng.uniform(4.11, 4.89), 2),
        "bri_f1": round(rng.uniform(0.67, 1.09), 2),
        "bri_f2": round(rng.uniform(1.63, 2.39), 2),
        "hue_f1": round(rng.uniform(0.91, 1.47), 2),
        "hue_f2": round(rng.uniform(2.19, 3.13), 2),
        "trem_f": round(rng.uniform(0.21, 0.39), 2),
        "air_trem_f": round(rng.uniform(0.27, 0.49), 2),
        "crop_ratio": round(rng.uniform(0.864, 0.878) if is_agg else rng.uniform(0.880, 0.892), 3),
        "vignette_angle": round(rng.uniform(0.076, 0.108), 3),
        "chroma_dx": rng.choice((-1, 1)),
        "chroma_dy": rng.choice((-1, 1)),
        "cas_strength": round(rng.uniform(0.16, 0.19), 2),
        "unsharp_luma": 0.12,
        "unsharp_chroma": 0.06,
        "noise_y": noise_y,
        "noise_c": noise_c,
        "post_noise_y": post_noise_y,
        "post_noise_c": post_noise_c,
        "hue_amp1": round(rot_sign * rng.uniform(0.55, 0.88), 3),
        "hue_amp2": round(-rot_sign * rng.uniform(0.42, 0.68), 3),
        "contrast": round(rng.uniform(1.022, 1.036), 3),
        "saturation": round(rng.uniform(1.024, 1.042) if has_warmth else rng.uniform(1.012, 1.026), 3),
        "gamma": round(rng.uniform(1.006, 1.016), 3),
        "wb_r": round(rng.uniform(1.014, 1.026) if has_warmth else rng.uniform(1.006, 1.014), 3),
        "wb_g": round(rng.uniform(1.004, 1.010), 3),
        "wb_b": round(rng.uniform(0.986, 0.996) if has_warmth else rng.uniform(1.004, 1.010), 3),
        "psy_rd": f"{round(rng.uniform(1.10, 1.18), 2)},{round(rng.uniform(0.11, 0.16), 2)}",
        "aq_mode": aq_mode,
        "aq_strength": str(round(rng.uniform(1.10, 1.20), 2)),
        "deblock": "-2,-2",
        "keyint": keyint,
        "min_keyint": min_keyint,
        "bframes": bframes,
        "refs": refs,
        "crf": crf_val,
        "pitch_ratio": pitch_choice,
        "eq_g1": round(rng.uniform(0.85, 1.25), 2),
        "eq_g2": round(rng.uniform(-1.05, -0.65), 2),
        "eq_g3": round(rng.uniform(0.55, 0.95), 2),
        "eq_g4": round(rng.uniform(0.75, 1.15), 2),
        "eq_g5": round(rng.uniform(-0.90, -0.50), 2),
        "ap_f1": rng.randint(260, 420),
        "ap_f2": rng.randint(640, 980),
        "ap_f3": rng.randint(1480, 2240),
        "ap_f4": rng.randint(3100, 4400),
        "ap_f5": rng.randint(5800, 7900),
        "ap_side": rng.randint(2000, 2240),
        "ap_side_r": rng.randint(2300, 2560),
        "echo_delays": f"{echo_d1}|{echo_d2}|{echo_d3}",
        "st_delay": round(rng.uniform(0.09, 0.19), 2),
        "vib_f": round(rng.uniform(2.2, 3.5), 2),
        "vib_d": round(rng.uniform(0.0022, 0.0034), 4),
        "seed_v_pre": rng.randint(100000, 999999),
        "seed_v_post": rng.randint(100000, 999999),
        "seed_l": rng.randint(100000, 999999),
        "seed_r": rng.randint(100000, 999999),
        "seed_b": rng.randint(100000, 999999),
        "seed_air": rng.randint(100000, 999999),
    }


def resolve_adaptive_cleaning_plan(
    metrics: dict,
    job_profile: dict,
    mode: str,
    synthid_scramble: str,
    humanization_preset: str,
    use_upscale: bool,
) -> dict:
    """
    Adaptive Decision Engine & Quality Budget (V7.2):
    Reads InputProfile (luma, entropy, temporal motion delta, audio noise floor, >17kHz air, mono/stereo)
    and adapts visual/audio parameters within strict perceptual quality & bitrate budgets.
    """
    avg_luma = float(metrics.get("avg_luma") or 120.0)
    entropy_y = float(metrics.get("entropy_y") or 0.85)
    avg_tdiff = float(metrics.get("avg_temporal_diff") or 1.5)
    audio_nf_db = float(metrics.get("audio_nf_db") if metrics.get("audio_nf_db") is not None else -60.0)
    audio_hi17_db = float(metrics.get("audio_hi17_db") if metrics.get("audio_hi17_db") is not None else -80.0)
    audio_mean_db = float(metrics.get("audio_mean_db") if metrics.get("audio_mean_db") is not None else -22.0)
    channels = int(metrics.get("channels") or 2)
    digital_silences = int(metrics.get("audio_silence_cnt") or 0)

    is_dark = avg_luma < 75.0
    is_bright = avg_luma > 175.0
    is_plastic = (entropy_y > 0.0 and entropy_y < 0.78) or (avg_tdiff > 0.0 and avg_tdiff < 0.95)
    is_high_motion = avg_tdiff >= 2.2

    if is_plastic and synthid_scramble == "aggressive":
        job_profile["warp_ax"] = round(math.copysign(min(3.6, abs(float(job_profile["warp_ax"])) * 1.10), float(job_profile["warp_ax"])), 2)
        job_profile["warp_ay"] = round(math.copysign(min(3.2, abs(float(job_profile["warp_ay"])) * 1.10), float(job_profile["warp_ay"])), 2)
        low_entropy = entropy_y > 0.0 and entropy_y < 0.68
        job_profile["noise_y"] = 4 if low_entropy else 3
        job_profile["noise_c"] = 1
        job_profile["post_noise_y"] = 6 if low_entropy else 5
        job_profile["post_noise_c"] = 2
        job_profile["unsharp_luma"] = 0.13
        job_profile["unsharp_chroma"] = 0.06
        job_profile["cas_strength"] = min(0.19, round(float(job_profile["cas_strength"]) + 0.01, 2))
    elif is_high_motion:
        job_profile["warp_ax"] = round(math.copysign(max(2.0, abs(float(job_profile["warp_ax"])) * 0.85), float(job_profile["warp_ax"])), 2)
        job_profile["warp_ay"] = round(math.copysign(max(1.8, abs(float(job_profile["warp_ay"])) * 0.85), float(job_profile["warp_ay"])), 2)

    if is_dark:
        job_profile["crf"] = "21"
        job_profile["aq_strength"] = str(round(min(1.24, float(job_profile["aq_strength"]) + 0.06), 2))
        job_profile["post_noise_y"] = max(5, min(6, int(job_profile["post_noise_y"])))
        job_profile["post_noise_c"] = 2
        job_profile["unsharp_luma"] = min(0.12, float(job_profile["unsharp_luma"]))
    elif is_bright and humanization_preset in ("grain", "full_human"):
        job_profile["noise_y"] = max(3, int(job_profile["noise_y"]))
        job_profile["post_noise_y"] = max(5, min(6, int(job_profile["post_noise_y"])))
        job_profile["post_noise_c"] = 2

    audio_hi14_db = float(metrics.get("audio_hi14_db") if metrics.get("audio_hi14_db") is not None else -65.0)
    audio_low_db = float(metrics.get("audio_low_db") if metrics.get("audio_low_db") is not None else audio_mean_db)
    suppress_hf_hiss = bool(metrics.get("suppress_hf_hiss"))
    speech_gain_db = 0.0 if suppress_hf_hiss else float(metrics.get("speech_gain_db") or 0.0)
    audio_ms_gap = float(metrics.get("audio_ms_gap") if metrics.get("audio_ms_gap") is not None else 10.0)
    base_voice_ref = audio_low_db if suppress_hf_hiss else audio_mean_db
    expected_voice_db = base_voice_ref + speech_gain_db - (2.8 if channels == 1 else 0.0)
    has_elevated_floor = (not suppress_hf_hiss) and (audio_nf_db > -45.5) and (digital_silences == 0)
    is_continuous_bgm = (
        (not suppress_hf_hiss)
        and (digital_silences == 0)
        and (audio_nf_db > -40.5)
        and ((audio_low_db - audio_hi14_db) >= 16.0)
        and (audio_hi14_db < -40.5)
    )
    has_real_hf_hiss = (
        (not suppress_hf_hiss)
        and (digital_silences == 0)
        and (audio_nf_db > -45.5)
        and ((audio_hi14_db > -39.5) or ((audio_low_db - audio_hi14_db) < 14.0))
    )
    is_quiet_sparse = suppress_hf_hiss or (expected_voice_db < -27.5)
    recenter_stereo = suppress_hf_hiss or (audio_ms_gap < 2.5)
    has_native_air = (not suppress_hf_hiss) and (audio_hi17_db >= -54.5) and ((audio_mean_db - audio_hi17_db) < 31.8)
    has_hot_hi14 = (audio_hi14_db > -44.0) or (is_quiet_sparse and audio_hi14_db > expected_voice_db - 13.0)
    has_hot_hi17 = is_quiet_sparse and (audio_hi17_db > expected_voice_db - 16.0)
    if suppress_hf_hiss:
        base_pink_scale = 1.0
    elif is_continuous_bgm:
        base_pink_scale = 0.05 if is_quiet_sparse else 0.06
    elif audio_nf_db > -40.5:
        base_pink_scale = 0.35 if is_quiet_sparse else 0.42
    elif has_elevated_floor:
        base_pink_scale = 0.58 if is_quiet_sparse else 0.68
    else:
        base_pink_scale = 0.85 if is_quiet_sparse else 0.92
    if suppress_hf_hiss:
        base_air_scale = 1.0
    elif has_hot_hi17:
        base_air_scale = 0.45
    elif has_hot_hi14:
        base_air_scale = 0.62
    elif is_continuous_bgm or has_native_air:
        base_air_scale = 0.78
    else:
        base_air_scale = 0.90 if is_quiet_sparse else 0.98
    use_adaptive_denoise = has_real_hf_hiss
    mono_comp_db = 2.8 if channels == 1 else 0.0

    return {
        "archetype": (
            ("dark_" if is_dark else "bright_" if is_bright else "balanced_")
            + ("plastic" if is_plastic else "motion" if is_high_motion else "standard")
        ),
        "audio_archetype": (
            "muted_hf_hiss"
            if suppress_hf_hiss
            else "quiet_sparse" if is_quiet_sparse else "continuous_bgm" if is_continuous_bgm else "native_air" if has_native_air else "elevated_floor" if has_elevated_floor else "brickwall_tts"
        ),
        "is_dark": is_dark,
        "is_plastic": is_plastic,
        "is_quiet_sparse": is_quiet_sparse,
        "suppress_hf_hiss": suppress_hf_hiss,
        "recenter_stereo": recenter_stereo,
        "base_pink_scale": base_pink_scale,
        "base_air_scale": base_air_scale,
        "use_adaptive_denoise": use_adaptive_denoise,
        "mono_comp_db": mono_comp_db,
        "tame_hot_hi14": has_hot_hi14,
        "bit_budget_boost": 1.12 if (is_plastic or is_dark or use_upscale) else 1.0,
    }


def _resolve_cadence_plan(
    src_fps: float,
    pulldown_detected: bool,
    effective_fps: float,
    speed_pts: float,
    is_safe_mode: bool = False,
) -> tuple[int, float]:
    """
    Always normalize to authentic 30fps smartphone capture cadence (zero 24fps/25fps AI-conversion tell).
    """
    raw_speed = 1.0 if is_safe_mode else speed_pts
    return 30, raw_speed


def _build_cadence_prep(
    pulldown_detected: bool,
    effective_fps: float,
    pulldown_mode: str = "",
    in_label: str = "[0:v]",
) -> str:
    """Strips pre-existing 24->30 pulldown duplicates before trim/setpts timing (uses center ROI to bypass TikTok overlays)."""
    if pulldown_detected and pulldown_mode == "cycle5":
        return (
            f"{in_label}split=2[v_full][v_roi];"
            "[v_roi]crop=iw*0.70:ih*0.56:iw*0.15:ih*0.22[v_dec];"
            "[v_dec][v_full]decimate=cycle=5:dupthresh=100:scthresh=100:ppsrc=1,setpts=N/(24.0000*TB)"
        )
    if pulldown_detected and effective_fps >= 12.0:
        return f"mpdecimate=hi=64*6:lo=64*3:frac=0.33,setpts=N/({effective_fps:.4f}*TB)"
    return ""


def _build_cadence_finish(
    out_fps: int = 30,
    src_fps: float = 0.0,
    pulldown_detected: bool = False,
    effective_fps: float = 0.0,
) -> str:
    """
    Use crisp fps={out_fps} when fallback FFmpeg path runs (never alpha-blend ghosting).
    When frame_humanizer C99 MCFI is active, frame_humanizer handles 24->30fps motion-compensated synthesis directly.
    """
    return f"fps={out_fps}"


def build_safe_mode_video_filter(
    width: int = 0,
    height: int = 0,
    upscale_1080p: bool = True,
    src_fps: float = 0.0,
    pulldown_detected: bool = False,
    effective_fps: float = 0.0,
    job_profile: dict | None = None,
    extra_tail: str = "",
    use_remap: bool = False,
    xmap_idx: int = 1,
    ymap_idx: int = 2,
    in_label: str = "[0:v]",
    out_label: str = "",
    pulldown_mode: str = "",
) -> str:
    """
    Safe Mode Temporal Re-Encoding Filtergraph V 5.2 (Crystal-HD + Center-ROI De-Pulldown):
    True 30fps smartphone cadence + pre-upscale ISP color grading + 1.33x supersampled zero-crop warp ->
    Lanczos anti-aliased 1080p downsample + CAS + fine Bayer CMOS grain (zero blur, zero jaggy text, zero ghosting).
    """
    p = job_profile or generate_organic_job_profile()
    target_w, target_h = _compute_target_dimensions(width, height, upscale_1080p)
    warp_w, warp_h = _compute_warp_dimensions(width, height, upscale_1080p)
    down_flags = "lanczos+accurate_rnd" if use_remap else "spline+accurate_rnd"
    scale_expr = (
        f"scale={target_w}:{target_h}:flags={down_flags}:in_color_matrix=auto:out_color_matrix=bt709:out_range=tv,"
        if target_w >= 64 and target_h >= 64
        else f"scale=trunc(iw/2)*2:trunc(ih/2)*2:flags={down_flags}:in_color_matrix=auto:out_color_matrix=bt709:out_range=tv,"
    )
    prep = _build_cadence_prep(pulldown_detected, effective_fps, pulldown_mode, in_label)
    prep_has_label = bool(pulldown_detected and pulldown_mode == "cycle5")
    out_fps, eff_speed = _resolve_cadence_plan(src_fps, pulldown_detected, effective_fps, p["speed_pts"], is_safe_mode=True)
    finish = _build_cadence_finish(out_fps, src_fps, pulldown_detected, effective_fps)
    prefix = f"{prep}," if prep else ""

    pre_chain = (
        f"{prefix}"
        f"setpts={eff_speed}*(PTS-STARTPTS),"
        f"{finish},"
        "format=yuv420p,"
        f"colorchannelmixer=rr={p['wb_r']}:rg=-0.005:rb=-0.002:gr=-0.003:gg={p['wb_g']}:gb=-0.002:br=-0.002:bg=-0.003:bb={p['wb_b']},"
        "curves=all='0/0 0.24/0.232 0.52/0.528 0.78/0.790 1/1',"
        f"eq=contrast={p['contrast']}:brightness='0.0016*sin(t*{p['bri_f1']:.2f})+0.0010*cos(t*{p['bri_f2']:.2f})':saturation={p['saturation']}:gamma={p['gamma']}:eval=frame,"
        f"{extra_tail}"
    )
    if use_remap:
        pre_chain += (
            f"scale={warp_w}:{warp_h}:flags=spline+accurate_rnd[vpre_s];"
            f"[{xmap_idx}:v]scale={warp_w}:{warp_h}:flags=bicubic,format=gray16le[xm_s];"
            f"[{ymap_idx}:v]scale={warp_w}:{warp_h}:flags=bicubic,format=gray16le[ym_s];"
            f"[vpre_s][xm_s][ym_s]remap,format=yuv420p,noise=c0s={p['noise_y']}:c1s={p['noise_c']}:c2s={p['noise_c']}:allf=t:all_seed={p['seed_v_pre']},"
        )

    pre_noise_step = "" if use_remap else f"noise=c0s=2:c1s=1:c2s=1:allf=t:all_seed={p['seed_v_pre']},"
    post_chain = (
        f"{scale_expr}"
        "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,"
        f"unsharp=luma_msize_x=3:luma_msize_y=3:luma_amount={min(0.13, max(0.11, p.get('unsharp_luma', 0.12))):.2f}:chroma_msize_x=3:chroma_msize_y=3:chroma_amount={min(0.07, max(0.05, p.get('unsharp_chroma', 0.06))):.2f},"
        f"cas=strength={min(0.19, max(0.16, float(p['cas_strength']))):.2f},"
        f"{pre_noise_step}"
        f"noise=c0s={max(4, min(6, int(p['post_noise_y'])))}:c1s={max(1, min(3, int(p['post_noise_c'])))}:c2s={max(1, min(3, int(p['post_noise_c'])))}:allf=t:all_seed={p['seed_v_post']},"
        "setsar=1"
    )
    if prep_has_label:
        return f"{pre_chain}{post_chain}{out_label}"
    if use_remap or out_label:
        return f"{in_label}{pre_chain}{post_chain}{out_label}"
    return f"{pre_chain}{post_chain}"


def build_unified_video_filter(
    width: int = 0,
    height: int = 0,
    duration_sec: float = 0.0,
    upscale_1080p: bool = True,
    src_fps: float = 0.0,
    pulldown_detected: bool = False,
    effective_fps: float = 0.0,
    job_profile: dict | None = None,
    extra_tail: str = "",
    use_remap: bool = False,
    xmap_idx: int = 1,
    ymap_idx: int = 2,
    in_label: str = "[0:v]",
    out_label: str = "",
    pulldown_mode: str = "",
) -> str:
    """
    Unified All-in-One Pipeline V 7.3 (Center-ROI De-Pulldown & Adaptive Camera ISP):
    - Strips pulldown duplicates (cycle=5 center ROI) + wide-window 30fps interpolation
    - Pre-upscale ISP color grading (zero hqdn3d smear, zero chromashift fringing)
    - 1.33x supersampled aperiodic border-reaching zero-crop warp (remap@1440p) + Bayer-correlated pre-grain
    - Lanczos 1080p downsample + optical MTF unsharp + CAS + calibrated CMOS shot noise
    - Zero border crop/rotation/lenscorrection (100% full canvas & edge text retention)
    """
    p = job_profile or generate_organic_job_profile()
    prep = _build_cadence_prep(pulldown_detected, effective_fps, pulldown_mode, in_label)
    prep_has_label = bool(pulldown_detected and pulldown_mode == "cycle5")
    out_fps, eff_speed = _resolve_cadence_plan(src_fps, pulldown_detected, effective_fps, p["speed_pts"], is_safe_mode=False)
    finish = _build_cadence_finish(out_fps, src_fps, pulldown_detected, effective_fps)
    prefix = f"{prep}," if prep else ""
    trim_step = (
        f"trim=start={p['trim_start']},setpts={eff_speed}*(PTS-STARTPTS),"
        if duration_sec > 2.0
        else f"setpts={eff_speed}*(PTS-STARTPTS),"
    )
    target_w, target_h = _compute_target_dimensions(width, height, upscale_1080p)
    warp_w, warp_h = _compute_warp_dimensions(width, height, upscale_1080p)
    down_flags = "lanczos+accurate_rnd" if use_remap else "spline+accurate_rnd"
    scale_step = (
        f"scale={target_w}:{target_h}:flags={down_flags}:in_color_matrix=auto:out_color_matrix=bt709:out_range=tv,"
        if target_w >= 64 and target_h >= 64
        else f"scale=trunc(iw/2)*2:trunc(ih/2)*2:flags={down_flags}:in_color_matrix=auto:out_color_matrix=bt709:out_range=tv,"
    )

    pre_chain = (
        f"{prefix}"
        f"{trim_step}"
        f"{finish},"
        "format=yuv420p,"
        f"colorchannelmixer=rr={p['wb_r']}:rg=-0.005:rb=-0.002:gr=-0.003:gg={p['wb_g']}:gb=-0.002:br=-0.002:bg=-0.003:bb={p['wb_b']},"
        "curves=r='0/0 0.25/0.24 0.5/0.51 0.75/0.76 1/1':b='0/0 0.25/0.26 0.5/0.49 0.75/0.74 1/1',"
        f"eq=contrast={p['contrast']}:brightness='0.0017*sin(t*{p['bri_f1']:.2f})+0.0011*cos(t*{p['bri_f2']:.2f})':saturation={p['saturation']}:gamma={p['gamma']}:eval=frame,"
        f"{extra_tail}"
    )
    if use_remap:
        pre_chain += (
            f"scale={warp_w}:{warp_h}:flags=spline+accurate_rnd[vpre_u];"
            f"[{xmap_idx}:v]scale={warp_w}:{warp_h}:flags=bicubic,format=gray16le[xm_u];"
            f"[{ymap_idx}:v]scale={warp_w}:{warp_h}:flags=bicubic,format=gray16le[ym_u];"
            f"[vpre_u][xm_u][ym_u]remap,format=yuv420p,noise=c0s={max(2, p['noise_y'])}:c1s={max(1, p['noise_c'])}:c2s={max(1, p['noise_c'])}:allf=t:all_seed={p['seed_v_pre']},"
        )

    pre_noise_step = "" if use_remap else f"noise=c0s=2:c1s=1:c2s=1:allf=t:all_seed={p['seed_v_pre']},"
    post_chain = (
        f"{scale_step}"
        "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,"
        f"unsharp=luma_msize_x=3:luma_msize_y=3:luma_amount={min(0.13, max(0.11, p.get('unsharp_luma', 0.12))):.2f}:chroma_msize_x=3:chroma_msize_y=3:chroma_amount={min(0.07, max(0.05, p.get('unsharp_chroma', 0.06))):.2f},"
        f"cas=strength={min(0.19, max(0.16, float(p['cas_strength']))):.2f},"
        f"{pre_noise_step}"
        f"noise=c0s={max(4, min(6, int(p['post_noise_y'])))}:c1s={max(1, min(3, int(p['post_noise_c'])))}:c2s={max(1, min(3, int(p['post_noise_c'])))}:allf=t:all_seed={p['seed_v_post']},"
        "setsar=1"
    )
    if prep_has_label:
        return f"{pre_chain}{post_chain}{out_label}"
    if use_remap or out_label:
        return f"{in_label}{pre_chain}{post_chain}{out_label}"
    return f"{pre_chain}{post_chain}"


def _resolve_adaptive_audio_air_profile(
    expected_voice_db: float = -22.0,
    input_hi14_db: float = -65.0,
    input_hi17_db: float = -80.0,
    pink_scale: float = 1.0,
    air_scale: float = 1.0,
    suppress_hf_hiss: bool = False,
) -> tuple[float, float, float, float, float, float, float, int]:
    """
    Decoupled Self-Adapting Audio Room & Strictly Downward-Sloping Mic Air Profile (V12.3):
    - Low-stationary warm indoor room bed <3.4kHz (clean ~-47..-51dB floor; zero -35dB stationary hiss)
    - 3-band monotonic downward bridge [wBridgeAir] (8.0-13.8kHz) > [wMidAir] (13.8-16.9kHz) > [wHiAir] (17.4-20.6kHz)
      eliminating any 9-10.5kHz vocoder canyon or upward-sloping ultrasonic plateau
    - Matched L/R coherence (~+13..15dB M-S) & lag=0 symmetric acoustic early reflections
    Returns: (pink_amp, brown_amp, w_mid_amp, w_hi_amp, ex_amount, ex_drive, ex_blend, ex_freq)
    """
    if suppress_hf_hiss:
        pink_amp = round(max(0.00001, min(0.00300, 0.00018 * pink_scale)), 6)
        brown_amp = round(max(0.00001, min(0.00350, 0.00028 * pink_scale)), 6)
        w_mid_amp = round(max(0.00001, min(0.00400, 0.00038 * air_scale)), 6)
        w_hi_amp = round(max(0.00001, min(0.00220, 0.00018 * air_scale)), 6)
        return (pink_amp, brown_amp, w_mid_amp, w_hi_amp, 0.0, 1.0, 0.0, 5600)

    if expected_voice_db < -26.5:
        target_hi17 = max(-54.4, min(-52.2, expected_voice_db - 15.0))
    else:
        target_hi17 = max(-53.6, min(-51.4, expected_voice_db - 29.0))
    eff_hi17 = min(input_hi17_db, input_hi14_db - 3.6)
    deficit_17 = max(0.0, target_hi17 - eff_hi17)

    voice_scale = max(0.55, min(1.25, 10.0 ** ((expected_voice_db + 22.0) / 40.0)))
    pink_amp = round(max(0.00001, min(0.00400, 0.00015 * voice_scale * pink_scale)), 6)
    brown_amp = round(max(0.00001, min(0.00500, 0.00024 * voice_scale * pink_scale)), 6)

    rel_db = target_hi17 - (-52.6)
    air_mult = 10.0 ** (max(-10.0, min(8.0, rel_db)) / 20.0)
    if eff_hi17 > target_hi17 + 1.5:
        excess_ratio = min(0.45, 10.0 ** ((eff_hi17 - (target_hi17 + 1.5)) / 20.0) * 0.38)
        air_mult *= max(0.42, 1.0 - excess_ratio)
    w_mid_amp = round(max(0.00005, min(0.07500, 0.0056 * air_mult * air_scale)), 6)
    w_hi_amp = round(max(0.00002, min(0.04200, 0.0028 * air_mult * air_scale)), 6)

    factor = min(1.0, deficit_17 / 22.0)
    quiet_ex_damp = 0.35 if expected_voice_db < -28.0 else 1.0
    ex_amount = round((0.20 + 0.45 * factor) * quiet_ex_damp, 2)
    ex_drive = round(1.08 + 0.28 * factor * quiet_ex_damp, 2)
    ex_blend = round((0.18 + 0.20 * factor) * quiet_ex_damp, 2)
    ex_freq = 5400 if deficit_17 >= 8.0 else 6200
    return (pink_amp, brown_amp, w_mid_amp, w_hi_amp, ex_amount, ex_drive, ex_blend, ex_freq)


def _build_organic_room_and_voice_chain(
    voice_prefix: str,
    out_label: str,
    p: dict,
    atempo_val: float,
    apad_filter: str,
    extrastereo_m: float = 1.18,
    speech_gain_db: float = 0.0,
    expected_voice_db: float = -22.0,
    input_hi14_db: float = -65.0,
    input_hi17_db: float = -80.0,
    pink_scale: float = 1.0,
    air_scale: float = 1.0,
    use_adaptive_denoise: bool = False,
    recenter_stereo: bool = False,
    suppress_hf_hiss: bool = False,
) -> str:
    eff_speech_gain = 0.0 if suppress_hf_hiss else speech_gain_db
    gain_step = f"volume={eff_speech_gain:.2f}dB," if abs(eff_speech_gain) >= 0.4 else ""
    denoise_step = "afftdn=nr=6.0:nf=-44:tn=1," if (use_adaptive_denoise and not suppress_hf_hiss) else ""
    recenter_step = (
        "pan=stereo|c0=0.58*c0+0.42*c1|c1=0.42*c0+0.58*c1,"
        if recenter_stereo
        else "pan=stereo|c0=0.56*c0+0.44*c1|c1=0.44*c0+0.56*c1,"
    )
    pink_amp, brown_amp, w_mid_amp, w_hi_amp, ex_amount, ex_drive, ex_blend, ex_freq = _resolve_adaptive_audio_air_profile(
        expected_voice_db, input_hi14_db, input_hi17_db, pink_scale, air_scale, suppress_hf_hiss
    )
    w_air_slope_amp = round(min(0.03200, w_mid_amp * 1.35), 6)
    seed_air_l = int(p.get("seed_air", 404041))
    seed_air_r = (seed_air_l ^ 0x5A5A5) + 137
    eq_g1 = float(p.get("eq_g1", 1.05))
    eq_g2 = float(p.get("eq_g2", -0.85))
    eq_g3 = float(p.get("eq_g3", 0.75))
    eq_g4 = float(p.get("eq_g4", 0.95))
    eq_g5 = float(p.get("eq_g5", -0.70))
    trem_f = float(p.get("trem_f", 0.29))
    trem_f2 = round(trem_f * 1.73, 2)
    air_trem_f = float(p.get("air_trem_f", 0.37))
    ap_side_l = int(p.get("ap_side", 2120))
    ap_side_r = int(p.get("ap_side_r", 2420))
    echo_delays = str(p.get("echo_delays", "8|17|29"))
    has_pre_hf_shelf = (not suppress_hf_hiss) and (input_hi17_db > -55.5) and ((input_hi14_db - input_hi17_db) < 3.5)
    if suppress_hf_hiss:
        hi14_tame = "lowpass=f=4500:poles=2,"
    elif has_pre_hf_shelf:
        hi14_tame = "treble=g=-5.5:f=15000:t=q:w=0.65,highshelf=f=17200:g=-4.0:t=q:w=0.70,"
    elif expected_voice_db < -26.5 and (input_hi14_db > expected_voice_db - 13.0 or input_hi17_db > expected_voice_db - 16.0):
        hi14_tame = "treble=g=-4.5:f=14500:t=q:w=0.65,"
    elif input_hi14_db > -44.0 or (expected_voice_db < -26.5 and input_hi14_db > -51.0):
        hi14_tame = "treble=g=-4.0:f=14800:t=q:w=0.65,"
    else:
        hi14_tame = ""
    exciter_step = (
        ""
        if suppress_hf_hiss
        else f"aexciter=level_in=1:level_out=1:amount={ex_amount:.2f}:drive={ex_drive:.2f}:blend={ex_blend:.2f}:freq={ex_freq}:ceil=17200,"
    )
    echo_decays = "0.011|0.006|0.003" if pink_scale <= 0.15 else "0.016|0.010|0.005"
    return (
        f"anoisesrc=color=pink:amplitude={pink_amp:.6f}:sample_rate=48000:seed={p['seed_l']}[pL];"
        f"anoisesrc=color=pink:amplitude={pink_amp:.6f}:sample_rate=48000:seed={p['seed_r']}[pR];"
        f"anoisesrc=color=brown:amplitude={brown_amp:.6f}:sample_rate=48000:seed={p['seed_b']}[bRoom];"
        "[bRoom]highpass=f=45:poles=1,lowpass=f=1400:poles=2,pan=stereo|c0=c0|c1=c0[bSt];"
        "[pL][pR]amerge=inputs=2,pan=stereo|c0=0.88*c0+0.42*c1|c1=0.88*c1+0.42*c0,highpass=f=65:poles=1,"
        "equalizer=f=1600:t=q:w=0.65:g=-2.5,lowpass=f=3600:poles=2[ambPink];"
        f"[ambPink][bSt]amix=inputs=2:normalize=0,atrim=start=0.10,asetpts=PTS-STARTPTS,tremolo=f={trem_f:.2f}:d=0.14,tremolo=f={trem_f2:.2f}:d=0.09[ambRoom];"
        f"anoisesrc=color=white:amplitude={w_air_slope_amp:.6f}:sample_rate=48000:seed={seed_air_l}[aL];"
        f"anoisesrc=color=white:amplitude={w_air_slope_amp:.6f}:sample_rate=48000:seed={seed_air_r}[aR];"
        "[aL][aR]amerge=inputs=2,pan=stereo|c0=0.90*c0+0.44*c1|c1=0.90*c1+0.44*c0,"
        "highpass=f=8200:poles=2,treble=g=-2.5:f=12500:t=q:w=0.55,highshelf=f=16800:g=-2.5:t=q:w=0.65,lowpass=f=20200:poles=2,"
        f"atrim=start=0.10,asetpts=PTS-STARTPTS,tremolo=f={air_trem_f:.2f}:d=0.14[micAir];"
        "[ambRoom][micAir]amix=inputs=2:normalize=0[room];"
        f"{voice_prefix}aresample=48000:async=1:first_pts=0,"
        "aformat=channel_layouts=stereo,"
        f"{recenter_step}"
        f"{denoise_step}"
        f"{gain_step}"
        f"asetrate=48000*{p['pitch_ratio']},aresample=48000:resampler=soxr,atempo={atempo_val},"
        "highpass=f=72:poles=2,"
        f"{hi14_tame}"
        f"equalizer=f=500:t=q:w=1.2:g={eq_g1:.2f},"
        f"equalizer=f=1500:t=q:w=1.3:g={eq_g2:.2f},"
        f"equalizer=f=2500:t=q:w=1.4:g={eq_g3:.2f},"
        f"equalizer=f=3500:t=q:w=1.5:g={eq_g4:.2f},"
        f"equalizer=f=5400:t=q:w=1.1:g={eq_g5:.2f},"
        f"allpass=f={p['ap_f1']}:width_type=q:width=0.70,"
        f"allpass=f={p['ap_f2']}:width_type=q:width=0.80,"
        f"allpass=f={p['ap_f3']}:width_type=q:width=0.85,"
        f"allpass=f={p['ap_f4']}:width_type=q:width=0.80,"
        f"allpass=f={p['ap_f5']}:width_type=q:width=0.90,"
        f"{exciter_step}"
        f"aecho=0.96:0.94:{echo_delays}:{echo_decays},"
        "channelsplit=channel_layout=stereo[vL0][vR0];"
        f"[vL0]allpass=f={ap_side_l}:width_type=q:width=0.42,equalizer=f=2850:t=q:w=0.9:g=0.60,equalizer=f=5200:t=q:w=1.0:g=-0.60,aecho=0.96:0.94:11|23:0.048|0.024[vL1];"
        f"[vR0]allpass=f={ap_side_r}:width_type=q:width=0.42,equalizer=f=2850:t=q:w=0.9:g=-0.60,equalizer=f=5200:t=q:w=1.0:g=0.60,aecho=0.96:0.94:12|25:0.044|0.021[vR1];"
        "[vL1][vR1]amerge=inputs=2,"
        "acompressor=threshold=-15dB:ratio=1.18:attack=10:release=130:makeup=0dB,"
        f"{apad_filter}[voice];"
        "[voice][room]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,"
        f"highpass=f=30:poles=2,alimiter=limit=0.92:level=0,atrim=start=0.005,asetpts=PTS-STARTPTS{out_label}"
    )


def build_safe_mode_audio_filter_complex(
    voice_label: str = "[0:a]",
    out_label: str = "[aout]",
    job_profile: dict | None = None,
    pad_target_dur: float = 0.0,
    speech_gain_db: float = 0.0,
    effective_speed_pts: float | None = None,
    expected_voice_db: float = -22.0,
    input_hi14_db: float = -65.0,
    input_hi17_db: float = -80.0,
    pink_scale: float = 1.0,
    air_scale: float = 1.0,
    use_adaptive_denoise: bool = False,
    recenter_stereo: bool = False,
    suppress_hf_hiss: bool = False,
) -> str:
    """
    Safe Mode Temporal-Locked Audio Filtergraph V 8.3:
    Decoupled 1/f stereo room + narrow monotonic >14/17.5kHz air + phase dispersion + HF-hiss protection.
    """
    p = job_profile or generate_organic_job_profile()
    spd = effective_speed_pts if effective_speed_pts else 1.0
    atempo_val = max(0.5, min(2.0, round((1.0 / spd) / p["pitch_ratio"], 5)))
    apad_filter = "apad=pad_dur=0.60"
    return _build_organic_room_and_voice_chain(
        f"{voice_label}asetpts=PTS-STARTPTS,", out_label, p, atempo_val, apad_filter, 1.18,
        speech_gain_db, expected_voice_db, input_hi14_db, input_hi17_db, pink_scale, air_scale,
        use_adaptive_denoise, recenter_stereo, suppress_hf_hiss,
    )


def build_unified_audio_filter_complex(
    voice_label: str = "[0:a]",
    out_label: str = "[aout]",
    duration_sec: float = 0.0,
    job_profile: dict | None = None,
    audio_duration_sec: float = 0.0,
    pad_target_dur: float = 0.0,
    speech_gain_db: float = 0.0,
    effective_speed_pts: float | None = None,
    expected_voice_db: float = -22.0,
    input_hi14_db: float = -65.0,
    input_hi17_db: float = -80.0,
    pink_scale: float = 1.0,
    air_scale: float = 1.0,
    use_adaptive_denoise: bool = False,
    recenter_stereo: bool = False,
    suppress_hf_hiss: bool = False,
) -> str:
    """
    Unified Anti-TTS Audio Filtergraph V 8.3:
    Decoupled adaptive 1/f stereo room + speech-correlated HF exciter + narrow monotonic ultrasonic mic air.
    """
    p = job_profile or generate_organic_job_profile()
    spd = effective_speed_pts if effective_speed_pts else p["speed_pts"]
    pre_trim = max(0.0, round(p["trim_start"] - 0.005, 3))
    can_trim_audio = (
        duration_sec > 2.0
        and pre_trim > 0
        and (audio_duration_sec <= 0.0 or audio_duration_sec > pre_trim + 0.15)
    )
    atrim_prefix = f"atrim=start={pre_trim},asetpts=PTS-STARTPTS," if can_trim_audio else "asetpts=PTS-STARTPTS,"
    atempo_val = max(0.5, min(2.0, round((1.0 / spd) / p["pitch_ratio"], 5)))
    apad_filter = "apad=pad_dur=0.60"
    return _build_organic_room_and_voice_chain(
        f"{voice_label}{atrim_prefix}", out_label, p, atempo_val, apad_filter, 1.18,
        speech_gain_db, expected_voice_db, input_hi14_db, input_hi17_db, pink_scale, air_scale,
        use_adaptive_denoise, recenter_stereo, suppress_hf_hiss,
    )


def _audit_wav_forensics(wav_path: str, max_dur: float = 18.0) -> dict | None:
    """Measure exact per-band + Mid/Side levels matching probeVideoFile (interior span excluding apad tail)."""
    try:
        t_lim = f"{max(0.5, min(18.0, max_dur)):.2f}"
        res = subprocess.run(
            [
                FFMPEG_BIN, "-nostdin", "-hide_banner", "-threads", "2", "-filter_threads", "2",
                "-t", t_lim, "-i", wav_path, "-vn",
                "-filter_complex",
                "[0:a]silencedetect=noise=-55dB:d=0.05,astats=measure_perchannel=0[raw];"
                "[0:a]lowpass=f=4000,astats=measure_perchannel=0:measure_overall=RMS_level[low];"
                "[0:a]highpass=f=14500,highpass=f=14500,astats=measure_perchannel=0:measure_overall=RMS_level[hi14];"
                "[0:a]highpass=f=17500,highpass=f=17500,astats=measure_perchannel=0:measure_overall=RMS_level[hi17];"
                "[0:a]pan=mono|c0=0.5*c0+0.5*c1,astats=measure_perchannel=0:measure_overall=RMS_level[mid];"
                "[0:a]pan=mono|c0=0.5*c0-0.5*c1,astats=measure_perchannel=0:measure_overall=RMS_level[side]",
                "-map", "[raw]", "-f", "null", "-",
                "-map", "[low]", "-f", "null", "-",
                "-map", "[hi14]", "-f", "null", "-",
                "-map", "[hi17]", "-f", "null", "-",
                "-map", "[mid]", "-f", "null", "-",
                "-map", "[side]", "-f", "null", "-",
            ],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=22,
        )
        err = res.stderr or ""
        silence_cnt = max(err.count("silence_start:"), err.count("silence_duration:"))
        block_rms: dict[int, float] = {}
        noise_floor = -80.0
        cur_idx = None
        for line in err.splitlines():
            hm = re.search(r"\[Parsed_astats_(\d+)\s+@", line)
            if hm:
                cur_idx = int(hm.group(1))
            if cur_idx is not None:
                rm = re.search(r"RMS level dB:\s*(-?\d+(?:\.\d+)?|-inf)", line, re.I)
                if rm:
                    val = -96.0 if rm.group(1) == "-inf" else float(rm.group(1))
                    block_rms[cur_idx] = val
                nm = re.search(r"Noise floor dB:\s*(-?\d+(?:\.\d+)?|-inf)", line, re.I)
                if nm and cur_idx == 1:
                    noise_floor = -96.0 if nm.group(1) == "-inf" else float(nm.group(1))
        if noise_floor == -80.0:
            nf_fb = re.search(r"Noise floor dB:\s*(-?\d+(?:\.\d+)?|-inf)", err, re.I)
            if nf_fb:
                noise_floor = -96.0 if nf_fb.group(1) == "-inf" else float(nf_fb.group(1))
        ordered = [block_rms[k] for k in sorted(block_rms.keys())]
        if len(ordered) < 4:
            return None
        mid_db = ordered[4] if len(ordered) >= 5 else ordered[0]
        side_db = ordered[5] if len(ordered) >= 6 else -96.0
        return {
            "rms": round(ordered[0], 2),
            "nf": round(noise_floor, 2),
            "low": round(ordered[1], 2),
            "hi14": round(ordered[2], 2),
            "hi17": round(ordered[3], 2),
            "mid": round(mid_db, 2),
            "side": round(side_db, 2),
            "mid_side_gap": round(mid_db - side_db, 2),
            "silence_cnt": silence_cnt,
        }
    except Exception:
        return None


def _audit_output_visual_forensics(video_path: str) -> dict | None:
    """Measure output visual AI forensics matching probeVideoFile (static CMOS delta, entropy, duplicate frames, cadence)."""
    try:
        v_res = subprocess.run(
            [
                FFMPEG_BIN, "-nostdin", "-hide_banner", "-threads", "2", "-filter_threads", "2",
                "-t", "2.5", "-i", video_path,
                "-vf", "crop=min(iw/4\\,160):min(ih/4\\,160):16:16,tblend=all_mode=difference,signalstats,metadata=mode=print:file=-",
                "-an", "-f", "null", "-",
            ],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=14,
        )
        bg_text = (v_res.stdout or "") + "\n" + (v_res.stderr or "")
        bg_vals = sorted(float(x) for x in re.findall(r"lavfi\.signalstats\.YAVG=([\d.]+)", bg_text))
        static_delta = round(bg_vals[int(len(bg_vals) * 0.25)], 3) if len(bg_vals) >= 12 else -1.0

        ed_res = subprocess.run(
            [
                FFMPEG_BIN, "-nostdin", "-hide_banner", "-threads", "2", "-filter_threads", "2",
                "-t", "6", "-i", video_path,
                "-filter_complex",
                "[0:v]split=2[v1][v2];"
                "[v1]fps=4,entropy,metadata=mode=print:file=-[ent];"
                "[v2]trim=duration=4,tblend=all_mode=difference,signalstats,metadata=mode=print:file=-[dif]",
                "-map", "[ent]", "-f", "null", "-",
                "-map", "[dif]", "-f", "null", "-",
            ],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=16,
        )
        ed_text = (ed_res.stdout or "") + "\n" + (ed_res.stderr or "")
        y_ents = [float(x) for x in re.findall(r"lavfi\.entropy\.normalized_entropy\.normal\.Y=([\d.]+)", ed_text)]
        d_vals = [float(x) for x in re.findall(r"lavfi\.signalstats\.YAVG=([\d.]+)", ed_text)]
        luma_entropy = round(sum(y_ents) / len(y_ents), 4) if y_ents else 0.85
        dup_ratio = round(sum(1 for v in d_vals if v < 0.5) / len(d_vals), 4) if d_vals else 0.0
        return {
            "static_delta": static_delta,
            "luma_entropy": luma_entropy,
            "near_dup_ratio": dup_ratio,
        }
    except Exception:
        return None


def _is_synthetic_hiss_audit(aud: dict, cont: bool) -> bool:
    if cont:
        return False
    nf = float(aud["nf"])
    rms = float(aud["rms"])
    low = float(aud["low"])
    hi14 = float(aud["hi14"])
    hi17 = float(aud["hi17"])
    if nf >= -36.0:
        return True
    is_muted = low < -42.0
    req_m17 = max(-72.0, low - 26.0)
    if nf >= -38.8 and (hi17 <= (req_m17 if is_muted else -54.5) or hi14 >= -37.3 or (rms - nf) < 11.4):
        return True
    has_flat_hf = (hi14 > low - 2.5) or ((low - hi17) < 2.5) or (hi14 >= -45.0)
    if nf >= -42.8 and rms < -29.5 and (rms - nf) < 4.8 and has_flat_hf:
        return True
    return False


def _score_audio_audit_violations(aud: dict, suppress_hf_hiss: bool = False) -> int:
    c = aud["low"] - aud["hi17"]
    max_cliff = min(42.5, 32.2 + (aud["low"] + 22.0) * 0.8) if aud["low"] > -22.0 else 32.2
    is_muted = suppress_hf_hiss or (aud["low"] < -42.0)
    is_q = aud["low"] < -27.5
    if is_muted:
        req17 = max(-72.0, aud["low"] - 26.0)
        max17 = aud["low"] - 3.5
    else:
        req17 = max(-53.8, aud["low"] - 30.8) if is_q else max(-53.2, aud["low"] - 31.0)
        max17 = (aud["low"] - 3.0) if is_q else -38.5
    ms_gap = float(aud.get("mid_side_gap", 10.0))
    req_hi14_slope = 8.0 if (aud["rms"] - aud["nf"]) < 5.5 else 18.0
    cont = (
        aud["silence_cnt"] == 0
        and -38.5 <= aud["nf"] < -31.0
        and (aud["low"] - aud["hi14"]) >= req_hi14_slope
        and aud["hi14"] < -40.5
        and (aud["hi14"] - aud["hi17"]) >= 2.2
        and aud["hi17"] > (max(-72.0, aud["low"] - 26.0) if is_muted else -55.0)
        and 0.0 <= c < max_cliff
    )
    sc = 0
    if aud["silence_cnt"] > 0:
        sc += 20
    if is_muted:
        if aud["hi17"] < req17 or aud["hi17"] > max17 or (c >= 28.0 and aud["hi17"] <= -64.0) or c < 1.5:
            sc += 20
        if aud["hi14"] <= max(-68.0, aud["low"] - 22.0) or aud["hi14"] > -38.0 or (aud["hi17"] > -70.0 and (aud["hi14"] - aud["hi17"]) < 2.2):
            sc += 12
        if aud["low"] < -56.0:
            sc += 10
    else:
        if aud["hi17"] < req17 or aud["hi17"] > max17 or (c >= max_cliff and aud["hi17"] <= -52.5) or c < -0.5:
            sc += 20
        if aud["hi14"] <= -51.5 or aud["hi14"] > -38.0 or (aud["hi17"] > -55.0 and (aud["hi14"] - aud["hi17"]) < 2.2):
            sc += 12
    if not (1.5 <= ms_gap <= 26.5):
        sc += 16
    if aud["nf"] <= -54.0:
        sc += 16
    elif _is_synthetic_hiss_audit(aud, cont):
        sc += 16
    return sc


def _render_calibrated_audio_wav(
    effective_input_path: str,
    wav_path: str,
    is_safe_mode: bool,
    duration_sec: float,
    job_profile: dict,
    audio_duration_sec: float,
    expected_out_dur: float,
    speech_gain_db: float,
    eff_speed_pts: float,
    expected_voice_db: float,
    audio_hi14_db: float,
    audio_hi17_db: float,
    audio_mean_db: float,
    init_pink_scale: float = 1.0,
    init_air_scale: float = 1.0,
    use_adaptive_denoise: bool = False,
    recenter_stereo: bool = False,
    suppress_hf_hiss: bool = False,
) -> tuple[bool, float, float, float, bool, dict | None, dict | None]:
    """
    Closed-loop WAV pre-render (with 5-step Source-Filter Formant Trajectory & Intonation Humanizer) +
    6-metric interior audit with up to 5 analytical retune passes across 4 knobs
    (pink_scale, air_scale, voice_gain_adj, recenter_stereo) so >17kHz cliff, monotonic 6-band slope,
    zero digital silence, coherent Mid-Side (+2..+24dB), and organic noise floor (-53.5..-39.0dB) are locked BEFORE video encode.
    """
    pink_scale = max(0.01, init_pink_scale)
    air_scale = max(0.01, init_air_scale)
    voice_gain_adj = 0.0 if suppress_hf_hiss else float(speech_gain_db)
    recenter = bool(recenter_stereo) or suppress_hf_hiss
    best_score = 999
    best_state: tuple[float, float, float, bool, dict | None] = (pink_scale, air_scale, voice_gain_adj, recenter, None)
    best_wav_path = f"{wav_path}.best.wav"
    audit_dur = max(0.5, (expected_out_dur - 0.15) if expected_out_dur > 0.7 else 18.0)

    hum_stats: dict | None = None
    source_audio_path = effective_input_path
    hum_raw_wav = f"{wav_path}.hum_raw.wav"
    hum_proc_wav = f"{wav_path}.hum_proc.wav"
    if humanize_voice_wav is not None and (not suppress_hf_hiss) and audio_mean_db > -65.0:
        try:
            ext_res = subprocess.run(
                [
                    FFMPEG_BIN, "-nostdin", "-y", "-i", effective_input_path,
                    "-map", "0:a:0", "-vn", "-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2",
                    "-map_metadata", "-1", "-fflags", "+bitexact", hum_raw_wav,
                ],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=45,
            )
            if ext_res.returncode == 0 and os.path.isfile(hum_raw_wav) and os.path.getsize(hum_raw_wav) > 4096:
                st = humanize_voice_wav(hum_raw_wav, hum_proc_wav, int(job_profile.get("seed_air", 123456)))
                if isinstance(st, dict) and st.get("ok") and os.path.isfile(hum_proc_wav) and os.path.getsize(hum_proc_wav) > 4096:
                    hum_stats = st
                    source_audio_path = hum_proc_wav
        except Exception:
            source_audio_path = effective_input_path
        finally:
            if os.path.isfile(hum_raw_wav):
                try:
                    os.unlink(hum_raw_wav)
                except Exception:
                    pass

    try:
        for attempt in range(5):
            eff_voice_db = expected_voice_db + (0.0 if suppress_hf_hiss else (voice_gain_adj - speech_gain_db))
            if is_safe_mode:
                audio_fc = build_safe_mode_audio_filter_complex(
                    "[0:a]", "[aout]", job_profile, expected_out_dur, voice_gain_adj,
                    eff_speed_pts, eff_voice_db, audio_hi14_db, audio_hi17_db, pink_scale, air_scale,
                    use_adaptive_denoise, recenter, suppress_hf_hiss,
                )
            else:
                audio_fc = build_unified_audio_filter_complex(
                    "[0:a]", "[aout]", duration_sec, job_profile, audio_duration_sec, expected_out_dur,
                    voice_gain_adj, eff_speed_pts, eff_voice_db, audio_hi14_db, audio_hi17_db, pink_scale, air_scale,
                    use_adaptive_denoise, recenter, suppress_hf_hiss,
                )
            ap_res = subprocess.run(
                [
                    FFMPEG_BIN, "-nostdin", "-y", "-i", source_audio_path,
                    "-filter_complex", audio_fc, "-map", "[aout]", "-vn",
                    "-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2", wav_path,
                ],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=60,
            )
            if ap_res.returncode != 0 or not os.path.isfile(wav_path) or os.path.getsize(wav_path) <= 4096:
                if os.path.isfile(best_wav_path):
                    shutil.move(best_wav_path, wav_path)
                    return True, best_state[0], best_state[1], best_state[2], best_state[3], best_state[4], hum_stats
                return False, pink_scale, air_scale, voice_gain_adj, recenter, best_state[4], hum_stats

            audit = _audit_wav_forensics(wav_path, max_dur=audit_dur)
            if not audit:
                return True, pink_scale, air_scale, voice_gain_adj, recenter, None, hum_stats

            cur_score = _score_audio_audit_violations(audit, suppress_hf_hiss)
            if cur_score < best_score:
                best_score = cur_score
                best_state = (pink_scale, air_scale, voice_gain_adj, recenter, audit)
                try:
                    shutil.copyfile(wav_path, best_wav_path)
                except Exception:
                    pass

            is_muted_clip = suppress_hf_hiss or (audit["low"] < -42.0)
            is_quiet_clip = audit["low"] < -27.5
            max_cliff = min(42.5, 32.2 + (audit["low"] + 22.0) * 0.8) if audit["low"] > -22.0 else 32.2
            if is_muted_clip:
                req_hi17 = max(-72.0, audit["low"] - 26.0)
                max_hi17 = audit["low"] - 3.5
                hi17_ok = (req_hi17 <= audit["hi17"] <= max_hi17) and ((audit["low"] - audit["hi17"]) >= 1.5) and not ((audit["low"] - audit["hi17"]) >= 28.0 and audit["hi17"] <= -64.0)
                hi14_floor = max(-68.0, audit["low"] - 22.0)
                hi14_ok = (audit["hi14"] >= hi14_floor) and (audit["hi14"] <= -38.2) and (audit["hi17"] <= -70.0 or audit["hi14"] >= audit["hi17"] + 2.4)
            else:
                req_hi17 = max(-53.8, audit["low"] - 30.8) if is_quiet_clip else max(-53.2, audit["low"] - 31.0)
                max_hi17 = audit["low"] - 3.0 if is_quiet_clip else -38.5
                hi17_ok = (req_hi17 <= audit["hi17"] <= max_hi17) and ((audit["low"] - audit["hi17"]) < max_cliff or audit["hi17"] > -52.5) and ((audit["low"] - audit["hi17"]) >= -0.5)
                hi14_floor = max(-51.5 if is_quiet_clip else -51.2, req_hi17 + 2.4)
                hi14_ok = (audit["hi14"] >= hi14_floor) and (audit["hi14"] <= -38.2) and (audit["hi17"] <= -55.0 or audit["hi14"] >= audit["hi17"] + 2.4)
            req_hi14_slope_bed = 8.0 if (audit["rms"] - audit["nf"]) < 5.5 else 18.0
            is_cont_bed = (
                audit["silence_cnt"] == 0
                and -38.5 <= audit["nf"] < -31.0
                and (audit["low"] - audit["hi14"]) >= req_hi14_slope_bed
                and audit["hi14"] < -40.5
                and (audit["hi14"] - audit["hi17"]) >= 2.2
                and audit["hi17"] > (max(-72.0, audit["low"] - 26.0) if is_muted_clip else -55.0)
                and 0.0 <= (audit["low"] - audit["hi17"]) < max_cliff
            )
            synth_hiss = _is_synthetic_hiss_audit(audit, is_cont_bed)
            nf_ok = (
                (-53.5 <= audit["nf"] <= -39.0 and not synth_hiss)
                or (attempt == 4 and -54.0 <= audit["nf"] <= -38.7 and not synth_hiss and hi17_ok and hi14_ok)
                or is_cont_bed
            )
            low_ok = (not suppress_hf_hiss) or (audit["low"] >= -56.0)
            sil_ok = audit["silence_cnt"] == 0
            ms_ok = 2.0 <= float(audit.get("mid_side_gap", 10.0)) <= 25.5

            if hi17_ok and hi14_ok and nf_ok and low_ok and sil_ok and ms_ok:
                if os.path.isfile(best_wav_path):
                    try:
                        os.unlink(best_wav_path)
                    except Exception:
                        pass
                return True, pink_scale, air_scale, voice_gain_adj, recenter, audit, hum_stats

            if attempt == 4:
                break

            if float(audit.get("mid_side_gap", 10.0)) < 2.2:
                recenter = True

            if (not suppress_hf_hiss) and audit["low"] < -34.0 and audio_mean_db > -70.0 and voice_gain_adj < 24.0:
                gain_bump = min(14.0, -28.0 - audit["low"])
                voice_gain_adj = round(min(26.0, voice_gain_adj + gain_bump), 2)

            if not sil_ok or audit["nf"] < -53.2 or (suppress_hf_hiss and audit["low"] < -56.0 and audit["nf"] < -39.0):
                boost_f = 2.0 if audit["nf"] < -57.5 else 1.48
                pink_scale = min(12.0, pink_scale * boost_f)
            elif synth_hiss and not is_cont_bed:
                target_nf = -44.5 if suppress_hf_hiss else max(-51.5, min(-42.5, audit["rms"] - 13.5))
                drop_ratio = 10.0 ** ((target_nf - audit["nf"]) / 20.0)
                pink_scale = max(0.01, min(0.85, pink_scale * drop_ratio))
                if audit["hi17"] > max_hi17:
                    trim_db = max(-10.0, (max_hi17 - 1.5) - audit["hi17"])
                    air_scale = max(0.01, min(8.0, air_scale * (10.0 ** (trim_db / 20.0))))

            if audit["hi17"] > max_hi17 or audit["hi14"] > -38.2 or (audit["low"] - audit["hi17"]) < -0.5 or (audit["hi17"] > (req_hi17 - 0.5) and audit["hi14"] < audit["hi17"] + 2.4):
                target_air = min(max_hi17 - 1.5, audit["low"] - 7.0) if is_quiet_clip else -44.0
                air_scale = max(0.01, air_scale * (10.0 ** (max(-12.0, min(-1.5, target_air - audit["hi17"])) / 20.0)))
            elif audit["hi17"] < req_hi17 or audit["hi14"] < hi14_floor:
                deficit_air = max(req_hi17 + 0.5 - audit["hi17"], hi14_floor + 0.5 - audit["hi14"])
                air_scale = max(0.01, min(3.2, air_scale * (10.0 ** (max(0.8, min(10.0, deficit_air)) / 20.0))))

        if os.path.isfile(best_wav_path):
            try:
                shutil.move(best_wav_path, wav_path)
            except Exception:
                pass
        return True, best_state[0], best_state[1], best_state[2], best_state[3], best_state[4], hum_stats
    finally:
        if os.path.isfile(hum_proc_wav):
            try:
                os.unlink(hum_proc_wav)
            except Exception:
                pass

class ProgressTracker:
    def __init__(self, progress_file: str | None, job_id: str = ""):
        self.progress_file = progress_file
        self.job_id = job_id
        self.last_write_ts = 0.0
        self.max_percent = 4
        self._lock = threading.Lock()
        self.state = {
            "jobId": job_id,
            "stage": "probing",
            "message": "Menganalisis stream video via ffprobe...",
            "percent": 4,
            "frame": 0,
            "totalFrames": 0,
            "fps": 0.0,
            "speed": "0x",
            "outTimeSec": 0.0,
            "durationSec": 0.0,
            "engine": "Cloud Python FFmpeg Wrapper",
            "logs": [],
            "updatedAt": datetime.now(timezone.utc).isoformat(),
        }

    def load_existing_if_present(self):
        if not self.progress_file or not os.path.isfile(self.progress_file):
            return
        try:
            with self._lock:
                with open(self.progress_file, "r", encoding="utf-8") as f:
                    existing = json.load(f)
                if isinstance(existing, dict):
                    self.state.update(existing)
                    self.max_percent = max(self.max_percent, int(existing.get("percent") or 0))
        except Exception:
            pass

    def update(self, force: bool = False, **kwargs):
        with self._lock:
            if "percent" in kwargs and kwargs["percent"] is not None:
                requested_pct = int(kwargs["percent"])
                if requested_pct < self.max_percent and self.state.get("stage") != "failed":
                    kwargs["percent"] = self.max_percent
                else:
                    self.max_percent = max(self.max_percent, requested_pct)
            self.state.update(kwargs)
            self.state["updatedAt"] = datetime.now(timezone.utc).isoformat()
            if not self.progress_file:
                return
            now = time.monotonic()
            if not force and (now - self.last_write_ts) < 0.20:
                return
            self.last_write_ts = now
            tmp_path = f"{self.progress_file}.tmp.{os.getpid()}.{threading.get_ident()}"
            try:
                with open(tmp_path, "w", encoding="utf-8") as f:
                    json.dump(self.state, f)
                os.replace(tmp_path, self.progress_file)
            except Exception:
                try:
                    if os.path.exists(tmp_path):
                        os.unlink(tmp_path)
                except Exception:
                    pass

    def push_log(self, msg: str, force: bool = True):
        with self._lock:
            logs = self.state.get("logs", [])
            if not logs or logs[-1] != msg:
                logs.append(msg)
                self.state["logs"] = logs[-24:]
        self.update(force=force)

def parse_time_to_sec(time_str: str) -> float:
    try:
        parts = time_str.strip().split(":")
        if len(parts) == 3:
            return float(parts[0]) * 3600.0 + float(parts[1]) * 60.0 + float(parts[2])
    except Exception:
        pass
    return 0.0

def _parse_fps(rate_str: str) -> float:
    if not rate_str:
        return 0.0
    if "/" in rate_str:
        parts = rate_str.split("/")
        if len(parts) == 2:
            try:
                num = float(parts[0])
                den = float(parts[1])
                if num > 0 and den > 0:
                    return num / den
            except Exception:
                return 0.0
    try:
        return float(rate_str)
    except Exception:
        return 0.0


def probe_stream_metrics(input_file: str) -> dict:
    info = {
        "has_audio": False,
        "channels": 2,
        "audio_duration_sec": 0.0,
        "audio_mean_db": -22.0,
        "audio_low_db": -22.0,
        "audio_nf_db": -60.0,
        "audio_hi14_db": -65.0,
        "audio_hi17_db": -80.0,
        "audio_ms_gap": 10.0,
        "audio_silence_cnt": 0,
        "suppress_hf_hiss": False,
        "speech_gain_db": 0.0,
        "codec": "h264",
        "width": 0,
        "height": 0,
        "duration_sec": 0.0,
        "total_frames": 0,
        "src_fps": 0.0,
        "src_bitrate": 0,
        "pulldown_detected": False,
        "pulldown_mode": "",
        "effective_fps": 0.0,
        "avg_luma": 120.0,
        "entropy_y": 0.85,
        "avg_temporal_diff": 1.5,
    }
    try:
        cmd = [
            FFPROBE_BIN,
            "-v", "error",
            "-show_format",
            "-show_streams",
            "-of", "json",
            input_file,
        ]
        res = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=12)
        if res.returncode == 0 and res.stdout.strip():
            data = json.loads(res.stdout)
            fmt = data.get("format") or {}
            info["duration_sec"] = float(fmt.get("duration") or 0.0)
            info["src_bitrate"] = int(float(fmt.get("bit_rate") or 0))
            streams = data.get("streams") or []
            for st in streams:
                ctype = st.get("codec_type")
                if ctype == "audio":
                    info["has_audio"] = True
                    try:
                        ch = int(st.get("channels") or 2)
                        if ch > 0:
                            info["channels"] = ch
                        adur = float(st.get("duration") or 0.0)
                        if adur > info["audio_duration_sec"]:
                            info["audio_duration_sec"] = adur
                    except Exception:
                        pass
                elif ctype == "video" and info["width"] == 0:
                    info["codec"] = str(st.get("codec_name") or "h264").lower()
                    w = int(st.get("width") or 0)
                    h = int(st.get("height") or 0)
                    info["width"] = (w // 2) * 2
                    info["height"] = (h // 2) * 2
                    if info["src_bitrate"] <= 0:
                        try:
                            info["src_bitrate"] = int(float(st.get("bit_rate") or 0))
                        except Exception:
                            pass
                    fps_avg = _parse_fps(str(st.get("avg_frame_rate") or ""))
                    fps_r = _parse_fps(str(st.get("r_frame_rate") or ""))
                    info["src_fps"] = round(fps_avg or fps_r, 3)
                    nb_frames = int(st.get("nb_frames") or 0)
                    if nb_frames > 0:
                        info["total_frames"] = nb_frames
                    elif info["duration_sec"] > 0:
                        info["total_frames"] = max(1, int(info["duration_sec"] * 30.0))

            if info["has_audio"]:
                try:
                    vd = subprocess.run(
                        [
                            FFMPEG_BIN, "-nostdin", "-hide_banner", "-t", "12", "-i", input_file, "-vn",
                            "-filter_complex",
                            "[0:a]aformat=channel_layouts=stereo,asplit=7[a1][a2][a3][a4][a5][a6][a7];"
                            "[a1]highpass=f=85:poles=2,volumedetect[o1];"
                            "[a2]highpass=f=14500,highpass=f=14500,volumedetect[o2];"
                            "[a3]highpass=f=17500,highpass=f=17500,volumedetect[o3];"
                            "[a4]silencedetect=noise=-55dB:d=0.05,astats=measure_perchannel=0[o4];"
                            "[a5]pan=mono|c0=0.5*c0+0.5*c1,volumedetect[o5];"
                            "[a6]pan=mono|c0=0.5*c0-0.5*c1,volumedetect[o6];"
                            "[a7]lowpass=f=4000,volumedetect[o7]",
                            "-map", "[o1]", "-f", "null", "-",
                            "-map", "[o2]", "-f", "null", "-",
                            "-map", "[o3]", "-f", "null", "-",
                            "-map", "[o4]", "-f", "null", "-",
                            "-map", "[o5]", "-f", "null", "-",
                            "-map", "[o6]", "-f", "null", "-",
                            "-map", "[o7]", "-f", "null", "-",
                        ],
                        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=12
                    )
                    matches = re.findall(r"\[Parsed_volumedetect_(\d+)[^\]]*\]\s*mean_volume:\s*(-?\d+(?:\.\d+)?)\s*dB", vd.stderr)
                    max_m = re.search(r"max_volume:\s*(-?\d+(?:\.\d+)?)\s*dB", vd.stderr)
                    audio_max_db = float(max_m.group(1)) if max_m else -3.0
                    info["audio_max_db"] = audio_max_db
                    nf_m = re.search(r"Noise floor dB:\s*(-?\d+(?:\.\d+)?|-inf)", vd.stderr, re.I)
                    if nf_m:
                        info["audio_nf_db"] = -96.0 if nf_m.group(1) == "-inf" else float(nf_m.group(1))
                    info["audio_silence_cnt"] = max(vd.stderr.count("silence_start:"), vd.stderr.count("silence_duration:"))
                    if matches:
                        ordered = sorted(((int(idx), float(val)) for idx, val in matches), key=lambda x: x[0])
                        mean_db = ordered[0][1]
                        info["audio_mean_db"] = mean_db
                        if len(ordered) >= 2:
                            info["audio_hi14_db"] = ordered[1][1]
                        if len(ordered) >= 3:
                            info["audio_hi17_db"] = ordered[2][1]
                        if len(ordered) >= 5:
                            info["audio_ms_gap"] = round(ordered[3][1] - ordered[4][1], 2)
                        low_db = ordered[5][1] if len(ordered) >= 6 else mean_db
                        info["audio_low_db"] = low_db
                        suppress_hf_hiss = low_db < -48.0
                        info["suppress_hf_hiss"] = suppress_hf_hiss
                        if suppress_hf_hiss:
                            info["speech_gain_db"] = 0.0
                        else:
                            mono_bonus = 2.8 if info["channels"] == 1 else 0.0
                            cur_nf = float(info.get("audio_nf_db") or -60.0)
                            peak_headroom = max(0.0, (-1.2) - audio_max_db)
                            eff_nf = max(-75.0, cur_nf - 9.5) if (cur_nf > -45.5 and info["audio_silence_cnt"] == 0) else cur_nf
                            nf_headroom = max(0.0, (-44.0) - eff_nf) if eff_nf > -75.0 else 26.0
                            if -62.0 <= mean_db < -24.5:
                                raw_gain = min(26.0, -21.5 - mean_db + mono_bonus)
                                info["speech_gain_db"] = round(max(0.0, min(raw_gain, peak_headroom, nf_headroom)), 2)
                            elif -18.5 < mean_db <= -1.0:
                                info["speech_gain_db"] = round(max(-12.0, -20.5 - mean_db + mono_bonus), 2)
                            elif mono_bonus > 0:
                                info["speech_gain_db"] = round(max(0.0, min(mono_bonus, peak_headroom, nf_headroom)), 2)
                except Exception:
                    pass

            # Fast 1.4s visual InputProfile probe (luma brightness, entropy, motion smoothness)
            if info["width"] > 0 and info["duration_sec"] >= 0.4:
                try:
                    vp = subprocess.run(
                        [
                            FFMPEG_BIN, "-nostdin", "-hide_banner", "-t", "1.4", "-i", input_file, "-an",
                            "-filter_complex",
                            "[0:v]scale=320:-2,fps=6,split=2[vs][vd];"
                            "[vs]signalstats,entropy,metadata=mode=print:file=-[vso];"
                            "[vd]tblend=all_mode=difference,signalstats,metadata=mode=print[vdo]",
                            "-map", "[vso]", "-f", "null", "-",
                            "-map", "[vdo]", "-f", "null", "-",
                        ],
                        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=8
                    )
                    yavgs = [float(x) for x in re.findall(r"lavfi\.signalstats\.YAVG=([\d.]+)", vp.stdout)]
                    ents = [float(x) for x in re.findall(r"lavfi\.entropy\.normalized_entropy\.normal\.Y=([\d.]+)", vp.stdout)]
                    tdiffs = [float(x) for x in re.findall(r"lavfi\.signalstats\.YAVG=([\d.]+)", vp.stderr)]
                    if yavgs:
                        info["avg_luma"] = round(sum(yavgs) / len(yavgs), 2)
                    if ents:
                        info["entropy_y"] = round(sum(ents) / len(ents), 4)
                    if len(tdiffs) > 1:
                        info["avg_temporal_diff"] = round(sum(tdiffs[1:]) / max(1, len(tdiffs) - 1), 3)
                except Exception:
                    pass

            # Fast center-ROI mod-5 + mpdecimate pulldown probe when src_fps >= 28 (bypasses scrolling TikTok/Reels overlays)
            if info["src_fps"] >= 28.0 and info["duration_sec"] >= 1.5:
                try:
                    scan_dur = min(2.6, max(1.4, info["duration_sec"] * 0.75))
                    dp = subprocess.run(
                        [
                            FFMPEG_BIN, "-nostdin", "-hide_banner", "-t", f"{scan_dur:.2f}",
                            "-i", input_file,
                            "-filter_complex",
                            "[0:v]crop=iw*0.70:ih*0.56:iw*0.15:ih*0.22,split=2[vd][vm];"
                            "[vd]tblend=all_mode=difference,signalstats,metadata=mode=print:file=-[do];"
                            "[vm]mpdecimate=hi=64*8:lo=64*4:frac=0.33,showinfo[mo]",
                            "-map", "[do]", "-an", "-f", "null", "-",
                            "-map", "[mo]", "-an", "-f", "null", "-",
                        ],
                        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=10
                    )
                    dp_text = (dp.stdout or "") + "\n" + (dp.stderr or "")
                    kept = dp_text.count("pts_time:")
                    expected_in_window = info["src_fps"] * scan_dur
                    roi_diffs = [float(x) for x in re.findall(r"lavfi\.signalstats\.YAVG=([\d.]+)", dp_text)]
                    cycle5_hit = False
                    if len(roi_diffs) >= 25:
                        phase_meds: list[float] = []
                        for ph in range(5):
                            vals = sorted(roi_diffs[i] for i in range(1 + ph, len(roi_diffs), 5))
                            if vals:
                                phase_meds.append(vals[len(vals) // 2])
                        if len(phase_meds) == 5:
                            s_meds = sorted(phase_meds)
                            upper_med = 0.5 * (s_meds[2] + s_meds[3])
                            if upper_med > 0.35 and (s_meds[0] / upper_med) < 0.76:
                                cycle5_hit = True
                    if cycle5_hit:
                        info["pulldown_detected"] = True
                        info["pulldown_mode"] = "cycle5"
                        info["effective_fps"] = 24.0
                    elif 8 <= kept < expected_in_window * 0.90:
                        info["pulldown_detected"] = True
                        info["pulldown_mode"] = "mpdecimate"
                        info["effective_fps"] = round(kept / scan_dur, 3)
                except Exception:
                    pass
            return info
    except Exception:
        pass

    # Fallback check
    try:
        res = subprocess.run([FFMPEG_BIN, "-i", input_file], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=10)
        out = res.stderr + res.stdout
        info["has_audio"] = "Audio:" in out
    except Exception:
        pass
    return info

def _with_stats_period(cmd: list[str]) -> list[str]:
    if "-stats_period" in cmd:
        return cmd
    if len(cmd) >= 2 and cmd[1] == "-y":
        return [cmd[0], "-y", "-stats_period", "0.25", *cmd[2:]]
    return [cmd[0], "-stats_period", "0.25", *cmd[1:]]


def run_ffmpeg_streaming(
    cmd: list[str],
    tracker: ProgressTracker,
    stage: str,
    stage_label: str,
    start_pct: int,
    end_pct: int,
    expected_duration: float,
    expected_frames: int,
    prefix: str,
) -> tuple[int, str]:
    """Run FFmpeg via Popen, streaming stderr telemetry + anti-stall lookahead/remux heartbeat into ProgressTracker."""
    tracker.update(
        force=True,
        stage=stage,
        message=stage_label,
        percent=start_pct,
    )

    final_cmd = _with_stats_period(cmd)
    proc = subprocess.Popen(
        final_cmd,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        bufsize=0,
    )
    tracker.update(
        force=True,
        childPid=proc.pid,
    )

    stderr_lines: list[str] = []
    line_buf = b""
    frame_re = re.compile(r"frame=\s*(\d+)")
    fps_re = re.compile(r"fps=\s*([\d.]+)")
    time_re = re.compile(r"time=\s*(\d+:\d+:\d+(?:\.\d+)?)")
    speed_re = re.compile(r"speed=\s*([^\s]+)")

    last_telemetry_ts = [time.monotonic()]
    stop_heartbeat = threading.Event()

    def _heartbeat_loop():
        while not stop_heartbeat.wait(0.85):
            if proc.poll() is not None:
                break
            idle_sec = time.monotonic() - last_telemetry_ts[0]
            if idle_sec < 0.9:
                continue
            cur_pct = tracker.max_percent
            cur_stage = tracker.state.get("stage") or stage
            if cur_stage == "pass2_remux":
                hb_msg = "Relokasi atom MOOV (+faststart) & sinkronisasi muxing MP4..."
            elif tracker.state.get("frame", 0) > 0:
                hb_msg = f"{stage_label} — flushing B-frame buffer ({tracker.state.get('frame', 0)}/{expected_frames or '?'})..."
            else:
                hb_msg = f"{stage_label} — inisialisasi filtergraph & encoder..."
            tracker.update(
                force=True,
                stage=cur_stage,
                message=hb_msg,
                percent=min(end_pct - 1, cur_pct + 1) if cur_pct < end_pct - 1 else cur_pct,
                childPid=proc.pid,
            )
            last_telemetry_ts[0] = time.monotonic()

    hb_thread = threading.Thread(target=_heartbeat_loop, daemon=True)
    hb_thread.start()

    def _handle_stderr_line(line: str):
        if not line:
            return
        if len(stderr_lines) < 250 or not line.startswith("frame="):
            stderr_lines.append(line)
            if len(stderr_lines) > 350:
                del stderr_lines[:50]
        else:
            # Keep most recent frame line without unbounded growth
            stderr_lines[-1] = line

        if line.startswith("frame="):
            last_telemetry_ts[0] = time.monotonic()
            fm = frame_re.search(line)
            fpm = fps_re.search(line)
            tm = time_re.search(line)
            sm = speed_re.search(line)

            cur_frame = int(fm.group(1)) if fm else tracker.state["frame"]
            cur_fps = float(fpm.group(1)) if fpm else tracker.state["fps"]
            cur_time = parse_time_to_sec(tm.group(1)) if tm else tracker.state["outTimeSec"]
            cur_speed = sm.group(1) if sm else tracker.state["speed"]

            time_ratio = min(1.0, cur_time / expected_duration) if (expected_duration > 0.1 and cur_time > 0) else 0.0
            frame_ratio = min(1.0, cur_frame / float(expected_frames)) if (expected_frames > 0 and cur_frame > 0) else 0.0
            ratio = max(time_ratio, frame_ratio)

            encode_cap = max(start_pct, end_pct - 2)
            pct = min(encode_cap, max(start_pct, int(start_pct + ratio * (encode_cap - start_pct))))
            tracker.update(
                force=False,
                stage=stage,
                message=f"{stage_label} (frame {cur_frame}{'/' + str(expected_frames) if expected_frames > 0 else ''} • {cur_speed})",
                percent=pct,
                frame=cur_frame,
                totalFrames=expected_frames,
                fps=cur_fps,
                speed=cur_speed,
                outTimeSec=round(cur_time, 2),
                childPid=proc.pid,
            )
        elif "Starting second pass" in line:
            last_telemetry_ts[0] = time.monotonic()
            tracker.update(
                force=True,
                stage="pass2_remux",
                message="Remuxing atom MOOV (+faststart) & Zero-SEI Container...",
                percent=max(tracker.max_percent, max(start_pct, end_pct - 1)),
                childPid=proc.pid,
            )

    try:
        stderr_fd = proc.stderr.fileno() if proc.stderr else -1
        while stderr_fd >= 0:
            try:
                chunk = os.read(stderr_fd, 4096)
            except OSError:
                break
            if not chunk:
                break
            line_buf += chunk
            parts = line_buf.replace(b"\r", b"\n").split(b"\n")
            line_buf = parts.pop()
            for raw_part in parts:
                _handle_stderr_line(raw_part.decode("utf-8", errors="replace").strip())

        if line_buf:
            _handle_stderr_line(line_buf.decode("utf-8", errors="replace").strip())

        returncode = proc.wait()
    finally:
        stop_heartbeat.set()
        hb_thread.join(timeout=1.0)

    full_stderr = "\n".join(stderr_lines)
    if returncode == 0:
        tracker.update(force=True, percent=end_pct)
    return returncode, full_stderr


def run_frame_humanized_pipe_encode(
    input_path: str,
    fh_bin: str,
    pre_vf: str,
    target_w: int,
    target_h: int,
    eff_in_fps: float,
    out_fps: int,
    warp_ax: float,
    warp_ay: float,
    grain_amp: float,
    seed: int,
    audio_input_path: str | None,
    audio_fc_fallback: str | None,
    enc_tail_args: list[str],
    output_mp4: str,
    tracker: ProgressTracker,
    stage: str,
    stage_label: str,
    start_pct: int,
    end_pct: int,
    expected_duration: float,
    expected_frames: int,
    prefix: str,
) -> tuple[int, str, dict | None]:
    """
    3-Stage Streaming Pipe:
      ffmpeg (decode + ISP color/scale) -> C99 frame_humanizer (frame-by-frame de-ghost/de-dup,
      bidirectional MCFI, bilinear sub-pixel warp, PRNU/Bayer shot noise) -> ffmpeg libx264/aac
    """
    tracker.update(force=True, stage=stage, message=stage_label, percent=start_pct)

    pre_cmd = [
        FFMPEG_BIN, "-nostdin", "-hide_banner", "-loglevel", "error",
        "-threads", "2", "-i", input_path,
        "-vf", pre_vf,
        "-vsync", "passthrough",
        "-an", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-",
    ]
    fh_cmd = [
        fh_bin,
        str(target_w),
        str(target_h),
        f"{max(5.0, eff_in_fps):.5f}",
        f"{float(out_fps):.2f}",
        f"{abs(warp_ax):.3f}",
        f"{abs(warp_ay):.3f}",
        f"{grain_amp:.3f}",
        str(max(1, seed)),
    ]

    enc_cmd = [
        FFMPEG_BIN, "-nostdin", "-y", "-stats_period", "0.25",
        "-threads", CLOUD_ENC_THREADS,
        "-f", "rawvideo", "-pix_fmt", "yuv420p",
        "-s", f"{target_w}x{target_h}",
        "-r", str(out_fps),
        "-i", "-",
    ]
    if audio_input_path:
        enc_cmd.extend(["-i", audio_input_path, "-map", "0:v:0", "-map", "1:a:0", "-c:a", "aac", "-b:a", "224k", "-ar", "48000", "-cutoff", "22050"])
    elif audio_fc_fallback:
        enc_cmd.extend(["-i", input_path, "-filter_complex", audio_fc_fallback, "-map", "0:v:0", "-map", "[aout]", "-c:a", "aac", "-b:a", "224k", "-ar", "48000", "-cutoff", "22050"])
    else:
        enc_cmd.extend(["-map", "0:v:0", "-an"])
    enc_cmd.extend(enc_tail_args)
    enc_cmd.append(output_mp4)

    p_pre = subprocess.Popen(pre_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    p_fh = subprocess.Popen(fh_cmd, stdin=p_pre.stdout, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    p_enc = subprocess.Popen(enc_cmd, stdin=p_fh.stdout, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, bufsize=0)
    if p_pre.stdout:
        p_pre.stdout.close()
    if p_fh.stdout:
        p_fh.stdout.close()

    tracker.update(force=True, childPid=p_enc.pid)

    stderr_lines: list[str] = []
    line_buf = b""
    frame_re = re.compile(r"frame=\s*(\d+)")
    fps_re = re.compile(r"fps=\s*([\d.]+)")
    time_re = re.compile(r"time=\s*(\d+:\d+:\d+(?:\.\d+)?)")
    speed_re = re.compile(r"speed=\s*([^\s]+)")
    last_telemetry_ts = [time.monotonic()]
    stop_hb = threading.Event()

    def _hb():
        while not stop_hb.wait(0.9):
            if p_enc.poll() is not None:
                break
            if (time.monotonic() - last_telemetry_ts[0]) < 1.0:
                continue
            cur_pct = tracker.max_percent
            tracker.update(
                force=True,
                stage=stage,
                message=f"{stage_label} — frame-by-frame MCFI + PRNU encoding...",
                percent=min(end_pct - 1, cur_pct + 1) if cur_pct < end_pct - 1 else cur_pct,
                childPid=p_enc.pid,
            )
            last_telemetry_ts[0] = time.monotonic()

    hb_t = threading.Thread(target=_hb, daemon=True)
    hb_t.start()

    def _on_line(line: str):
        if not line:
            return
        if len(stderr_lines) < 250 or not line.startswith("frame="):
            stderr_lines.append(line)
        else:
            stderr_lines[-1] = line
        if line.startswith("frame="):
            last_telemetry_ts[0] = time.monotonic()
            fm = frame_re.search(line)
            fpm = fps_re.search(line)
            tm = time_re.search(line)
            sm = speed_re.search(line)
            cf = int(fm.group(1)) if fm else tracker.state["frame"]
            cfps = float(fpm.group(1)) if fpm else tracker.state["fps"]
            ct = parse_time_to_sec(tm.group(1)) if tm else tracker.state["outTimeSec"]
            cs = sm.group(1) if sm else tracker.state["speed"]
            tr = min(1.0, ct / expected_duration) if (expected_duration > 0.1 and ct > 0) else 0.0
            fr = min(1.0, cf / float(expected_frames)) if (expected_frames > 0 and cf > 0) else 0.0
            ratio = max(tr, fr)
            ecap = max(start_pct, end_pct - 2)
            pct = min(ecap, max(start_pct, int(start_pct + ratio * (ecap - start_pct))))
            tracker.update(
                force=False, stage=stage,
                message=f"{stage_label} (frame {cf}{'/' + str(expected_frames) if expected_frames > 0 else ''} • {cs})",
                percent=pct, frame=cf, totalFrames=expected_frames, fps=cfps, speed=cs, outTimeSec=round(ct, 2), childPid=p_enc.pid,
            )

    fh_stats = None
    try:
        fd = p_enc.stderr.fileno() if p_enc.stderr else -1
        while fd >= 0:
            try:
                chunk = os.read(fd, 4096)
            except OSError:
                break
            if not chunk:
                break
            line_buf += chunk
            parts = line_buf.replace(b"\r", b"\n").split(b"\n")
            line_buf = parts.pop()
            for rp in parts:
                _on_line(rp.decode("utf-8", errors="replace").strip())
        if line_buf:
            _on_line(line_buf.decode("utf-8", errors="replace").strip())

        rc_enc = p_enc.wait()
        try:
            _, fh_err = p_fh.communicate(timeout=10)
            fh_txt = (fh_err or b"").decode("utf-8", errors="replace").strip()
            for fl in reversed(fh_txt.splitlines()):
                if fl.startswith("{") and fl.endswith("}"):
                    fh_stats = json.loads(fl)
                    break
        except Exception:
            try:
                p_fh.kill()
                p_fh.wait(timeout=3)
            except Exception:
                pass
        try:
            p_pre.wait(timeout=5)
        except Exception:
            try:
                p_pre.kill()
                p_pre.wait(timeout=3)
            except Exception:
                pass
    finally:
        stop_hb.set()
        hb_t.join(timeout=1.0)

    if rc_enc == 0:
        tracker.update(force=True, percent=end_pct)
    return rc_enc, "\n".join(stderr_lines), fh_stats

def extract_ffmpeg_telemetry(stderr_text: str, prefix: str) -> list:
    if not stderr_text:
        return []
    normalized = stderr_text.replace("\r", "\n")
    relevant = []
    frame_lines = []
    for raw_line in normalized.splitlines():
        line = raw_line.strip()
        if not line:
            continue
        if line.startswith("frame="):
            frame_lines.append(f"[{prefix}] {line}")
        elif (
            "Input #0" in line
            or "Output #0" in line
            or "Stream #0" in line
            or "video:" in line
            or "muxing overhead:" in line
        ):
            relevant.append(f"[{prefix}] {line}")
    selected_frames = frame_lines[-2:] if len(frame_lines) > 2 else frame_lines
    combined = relevant[:4] + selected_frames + [l for l in relevant[4:] if "video:" in l or "muxing overhead:" in l]
    return combined[-8:]

def compact_mp4_remove_free_boxes(data: bytes) -> bytes:
    """
    Physically excises 'free' and 'skip' boxes at top-level and inside 'moov' containers,
    recomputes parent box sizes, and shifts stco/co64 chunk offsets so zero metadata-strip tombstones remain.
    """
    import struct
    container_types = {b"moov", b"trak", b"mdia", b"minf", b"stbl", b"edts", b"dinf", b"udta", b"ilst"}
    removed_ranges: list[tuple[int, int]] = []

    def rebuild_range(buf: bytes, start: int, end: int, depth: int) -> bytearray:
        out = bytearray()
        pos = start
        while pos + 8 <= end:
            sz = struct.unpack(">I", buf[pos:pos + 4])[0]
            tp = buf[pos + 4:pos + 8]
            hdr = 8
            if sz == 1:
                if pos + 16 > end:
                    out.extend(buf[pos:end])
                    break
                sz = struct.unpack(">Q", buf[pos + 8:pos + 16])[0]
                hdr = 16
            elif sz == 0:
                sz = end - pos
            if sz < hdr or pos + sz > end:
                out.extend(buf[pos:end])
                break

            if tp in (b"free", b"skip"):
                removed_ranges.append((pos, sz))
                pos += sz
                continue

            if tp == b"meta":
                inner_start = pos + hdr + 4
                if inner_start <= pos + sz:
                    child_bytes = rebuild_range(buf, inner_start, pos + sz, depth + 1)
                    body = buf[pos + hdr:inner_start] + child_bytes
                    out.extend(struct.pack(">I", 8 + len(body)) + tp + body)
                else:
                    out.extend(buf[pos:pos + sz])
            elif tp in container_types and depth < 6:
                child_bytes = rebuild_range(buf, pos + hdr, pos + sz, depth + 1)
                out.extend(struct.pack(">I", 8 + len(child_bytes)) + tp + child_bytes)
            else:
                out.extend(buf[pos:pos + sz])

            pos += sz
        return out

    rebuilt = rebuild_range(data, 0, len(data), 0)
    if not removed_ranges:
        return bytes(rebuilt)

    def shift_for_offset(orig_off: int) -> int:
        return sum(r_sz for r_pos, r_sz in removed_ranges if r_pos < orig_off)

    def fix_offsets(buf: bytearray, start: int, end: int, depth: int):
        if depth > 7:
            return
        pos = start
        while pos + 8 <= end:
            sz = struct.unpack(">I", buf[pos:pos + 4])[0]
            tp = bytes(buf[pos + 4:pos + 8])
            hdr = 8
            if sz == 1:
                if pos + 16 > end:
                    break
                sz = struct.unpack(">Q", buf[pos + 8:pos + 16])[0]
                hdr = 16
            elif sz == 0:
                sz = end - pos
            if sz < hdr or pos + sz > end:
                break

            if tp == b"stco" and pos + hdr + 8 <= pos + sz:
                cnt = struct.unpack(">I", buf[pos + hdr + 4:pos + hdr + 8])[0]
                for i in range(cnt):
                    off_pos = pos + hdr + 8 + i * 4
                    if off_pos + 4 > pos + sz:
                        break
                    val = struct.unpack(">I", buf[off_pos:off_pos + 4])[0]
                    delta = shift_for_offset(val)
                    if delta > 0 and val > delta:
                        buf[off_pos:off_pos + 4] = struct.pack(">I", val - delta)
            elif tp == b"co64" and pos + hdr + 8 <= pos + sz:
                cnt = struct.unpack(">I", buf[pos + hdr + 4:pos + hdr + 8])[0]
                for i in range(cnt):
                    off_pos = pos + hdr + 8 + i * 8
                    if off_pos + 8 > pos + sz:
                        break
                    val = struct.unpack(">Q", buf[off_pos:off_pos + 8])[0]
                    delta = shift_for_offset(val)
                    if delta > 0 and val > delta:
                        buf[off_pos:off_pos + 8] = struct.pack(">Q", val - delta)
            elif tp in container_types:
                fix_offsets(buf, pos + hdr, pos + sz, depth + 1)
            pos += sz

    fix_offsets(rebuilt, 0, len(rebuilt), 0)
    return bytes(rebuilt)


def sanitize_binary_boxes_in_place(file_path: str) -> int:
    sanitized_count = 0
    bad_markers = (
        "c2pa",
        "jumb",
        "synthid",
        "watermark",
        "adobe",
        "google",
        "iso media file produced by",
        "created on:",
        "mdta",
        "lavf",
        "lavc",
        "ffmpeg",
        "libav",
        "x264",
        "shopee",
        "s264",
        "garena",
        "live-tech",
        "sora",
        "veo",
        "kling",
        "runway",
        "seedance",
        "elevenlabs",
    )
    container_boxes = ("moov", "trak", "mdia", "minf", "stbl", "edts", "dinf")
    mac_epoch_ctime = int(time.time()) + 2082844800 - random.SystemRandom().randint(900, 86400)
    mac_epoch_mtime = mac_epoch_ctime + 1
    ctime_32 = mac_epoch_ctime.to_bytes(4, byteorder="big")
    mtime_32 = mac_epoch_mtime.to_bytes(4, byteorder="big")
    ctime_64 = mac_epoch_ctime.to_bytes(8, byteorder="big")
    mtime_64 = mac_epoch_mtime.to_bytes(8, byteorder="big")
    try:
        with open(file_path, "r+b") as f:
            data = bytearray(f.read())
            length = len(data)

            def walk_and_clean(start: int, end: int, depth: int):
                nonlocal sanitized_count
                if depth > 8:
                    return
                offset = start
                while offset + 8 <= end:
                    size = int.from_bytes(data[offset:offset+4], byteorder='big')
                    box_type = data[offset+4:offset+8].decode('ascii', errors='ignore')
                    hdr = 8
                    if size == 1:
                        if offset + 16 > end:
                            break
                        size = int.from_bytes(data[offset+8:offset+16], byteorder='big')
                        hdr = 16
                    elif size == 0:
                        size = end - offset

                    if size < hdr or offset + size > end:
                        break

                    if box_type == "ftyp" and offset + size >= offset + 16:
                        data[offset+12:offset+16] = b"\x00\x00\x00\x00"
                        major_b = bytes(data[offset+8:offset+12])
                        if size == 32 and offset + 32 <= end:
                            # Strip FFmpeg avc1/mp41 compatible brand pair by turning bytes 24..32 into a removable free box
                            data[offset:offset+4] = (24).to_bytes(4, byteorder="big")
                            data[offset+16:offset+20] = b"isom"
                            data[offset+20:offset+24] = b"iso5" if major_b == b"isom" else b"mp42"
                            data[offset+24:offset+28] = (8).to_bytes(4, byteorder="big")
                            data[offset+28:offset+32] = b"free"
                            sanitized_count += 1
                            offset += 24
                            continue
                        bpos = offset + 16
                        while bpos + 4 <= offset + size:
                            if data[bpos:bpos+4] in (b"iso2", b"avc1"):
                                data[bpos:bpos+4] = b"isom"
                            elif data[bpos:bpos+4] == b"mp41":
                                data[bpos:bpos+4] = b"mp42"
                            bpos += 4
                    elif box_type in ("mvhd", "tkhd", "mdhd") and offset + hdr + 12 <= offset + size:
                        ver = data[offset + hdr]
                        if ver == 0 and offset + hdr + 12 <= offset + size:
                            data[offset+hdr+4:offset+hdr+8] = ctime_32
                            data[offset+hdr+8:offset+hdr+12] = mtime_32
                        elif ver == 1 and offset + hdr + 20 <= offset + size:
                            data[offset+hdr+4:offset+hdr+12] = ctime_64
                            data[offset+hdr+12:offset+hdr+20] = mtime_64
                    elif box_type == "stsd" and offset + hdr + 8 < offset + size:
                        walk_and_clean(offset + hdr + 8, offset + size, depth + 1)
                    elif box_type in ("avc1", "avc3", "hev1", "hvc1", "mp4v") and size >= 86:
                        comp_slice = data[offset+50:offset+82]
                        if any(comp_slice):
                            data[offset+50:offset+82] = b"\x00" * 32
                            sanitized_count += 1
                        if any(data[offset+20:offset+24]):
                            data[offset+20:offset+24] = b"\x00\x00\x00\x00"
                    elif box_type in (
                        "uuid", "c2pa", "jumb", "c2ma", "c2cl", "XMP_",
                        "©too", "©enc", "tmcd", "udta", "meta", "ilst",
                        "keys", "cprt", "xml ", "bxml", "auth", "titl",
                        "dscp", "loci", "albm", "kywd",
                    ):
                        data[offset+4:offset+8] = b"free"
                        data[offset+hdr:offset+size] = os.urandom(size - hdr)
                        sanitized_count += 1
                    elif box_type in container_boxes:
                        walk_and_clean(offset + hdr, offset + size, depth + 1)

                    offset += size

            walk_and_clean(0, length, 0)
            compacted = compact_mp4_remove_free_boxes(bytes(data))
            if len(compacted) < length:
                sanitized_count += 1
            f.seek(0)
            f.write(compacted)
            f.truncate()
    except Exception as e:
        sys.stderr.write(f"Binary sanitize warning: {e}\n")
    return sanitized_count


def scramble_input_bitstream_watermarks(src_path: str, dst_path: str, codec_hint: str = "h264") -> dict:
    """
    Creates a pre-scrambled copy of src_path at dst_path where:
    1) Provenance/watermark atoms (uuid, c2pa, jumb, udta, meta, XMP_) & avc1/hev1 compressor tags are overwritten with CSPRNG entropy;
    2) H.264 SEI (NAL Type 6) & HEVC SEI (NAL Type 39/40) watermark payloads inside exact video sample ranges are randomized in-place prior to decoding.
    """
    import struct
    shutil.copyfile(src_path, dst_path)
    stats = {
        "sei_detected": 0,
        "sei_scrambled": 0,
        "atoms_scrambled": 0,
        "bytes_scrambled": 0,
        "samples_scanned": 0,
        "markers": [],
    }
    marker_hits: set[str] = set()
    markers = (
        "synthid", "c2pa", "jumb", "trainedalgorithmicmedia", "google", "deepmind",
        "veo", "sora", "kling", "runway", "pika", "luma", "hailuo", "midjourney",
        "seedance", "elevenlabs", "lavf", "lavc", "x264", "ffmpeg", "shopee", "s264",
    )
    container_types = {"moov", "trak", "mdia", "minf", "stbl", "edts", "dinf", "udta", "meta", "ilst"}

    try:
        with open(dst_path, "r+b") as f:
            data = bytearray(f.read())
            length = len(data)
            if length < 64:
                return stats

            is_hevc = "hevc" in codec_hint.lower() or "h265" in codec_hint.lower()
            moov_range: tuple[int, int] | None = None

            def scramble_containers(start: int, end: int, depth: int):
                nonlocal is_hevc, moov_range
                if depth > 8:
                    return
                pos = start
                while pos + 8 <= end:
                    sz = struct.unpack(">I", data[pos:pos + 4])[0]
                    tp = data[pos + 4:pos + 8].decode("latin-1", errors="ignore")
                    hdr = 8
                    if sz == 1 and pos + 16 <= end:
                        sz = struct.unpack(">Q", data[pos + 8:pos + 16])[0]
                        hdr = 16
                    elif sz == 0:
                        sz = end - pos
                    if sz < hdr or pos + sz > end:
                        break
                    if depth == 0 and tp == "moov":
                        moov_range = (pos + hdr, pos + sz)
                    if tp in ("hev1", "hvc1"):
                        is_hevc = True
                    if tp == "stsd" and pos + hdr + 8 < pos + sz:
                        scramble_containers(pos + hdr + 8, pos + sz, depth + 1)
                    elif tp in ("avc1", "avc3", "hev1", "hvc1", "mp4v") and sz >= 86:
                        if any(data[pos + 50:pos + 82]):
                            data[pos + 50:pos + 82] = b"\x00" * 32
                            stats["bytes_scrambled"] += 32
                        if any(data[pos + 20:pos + 24]):
                            data[pos + 20:pos + 24] = b"\x00\x00\x00\x00"
                            stats["bytes_scrambled"] += 4
                    elif tp in ("uuid", "c2pa", "jumb", "c2ma", "c2cl", "XMP_", "©too", "©enc", "tmcd"):
                        sample = data[pos + hdr:min(pos + sz, pos + 2048)].decode("ascii", errors="ignore").lower()
                        for mk in markers:
                            if mk in sample:
                                marker_hits.add(mk)
                        marker_hits.add(tp)
                        data[pos + 4:pos + 8] = b"free"
                        data[pos + hdr:pos + sz] = os.urandom(sz - hdr)
                        stats["atoms_scrambled"] += 1
                        stats["bytes_scrambled"] += sz - hdr
                    elif tp in ("udta", "meta", "ilst"):
                        sample = data[pos + hdr:min(pos + sz, pos + 2048)].decode("ascii", errors="ignore").lower()
                        hits = [mk for mk in markers if mk in sample]
                        if hits:
                            marker_hits.update(hits)
                            data[pos + 4:pos + 8] = b"free"
                            data[pos + hdr:pos + sz] = os.urandom(sz - hdr)
                            stats["atoms_scrambled"] += 1
                            stats["bytes_scrambled"] += sz - hdr
                        else:
                            nxt = pos + hdr + 4 if tp == "meta" else pos + hdr
                            if nxt < pos + sz:
                                scramble_containers(nxt, pos + sz, depth + 1)
                    elif tp in container_types:
                        nxt = pos + hdr + 4 if tp == "meta" else pos + hdr
                        if nxt < pos + sz:
                            scramble_containers(nxt, pos + sz, depth + 1)
                    pos += sz

            scramble_containers(0, length, 0)

            # Extract video sample ranges from moov
            video_ranges: list[tuple[int, int]] = []
            if moov_range is not None:
                m_start, m_end = moov_range
                m_off = m_start
                while m_off + 8 <= m_end:
                    m_sz = struct.unpack(">I", data[m_off:m_off + 4])[0]
                    m_tp = data[m_off + 4:m_off + 8].decode("latin-1", errors="ignore")
                    if m_sz < 8 or m_off + m_sz > m_end:
                        break
                    if m_tp == "trak":
                        is_vide = False
                        stco: list[int] = []
                        stsc: list[tuple[int, int]] = []
                        stsz: list[int] = []

                        def walk_trak(s: int, e: int, d: int):
                            nonlocal is_vide
                            if d > 6:
                                return
                            p = s
                            while p + 8 <= e:
                                sz = struct.unpack(">I", data[p:p + 4])[0]
                                tp = data[p + 4:p + 8].decode("latin-1", errors="ignore")
                                hdr = 8
                                if sz == 1 and p + 16 <= e:
                                    sz = struct.unpack(">Q", data[p + 8:p + 16])[0]
                                    hdr = 16
                                elif sz == 0:
                                    sz = e - p
                                if sz < hdr or p + sz > e:
                                    break
                                if tp == "hdlr" and p + hdr + 12 <= p + sz:
                                    if data[p + hdr + 8:p + hdr + 12] == b"vide":
                                        is_vide = True
                                elif tp == "stco" and p + hdr + 8 <= p + sz:
                                    cnt = struct.unpack(">I", data[p + hdr + 4:p + hdr + 8])[0]
                                    for i in range(cnt):
                                        op = p + hdr + 8 + i * 4
                                        if op + 4 > p + sz:
                                            break
                                        stco.append(struct.unpack(">I", data[op:op + 4])[0])
                                elif tp == "co64" and p + hdr + 8 <= p + sz:
                                    cnt = struct.unpack(">I", data[p + hdr + 4:p + hdr + 8])[0]
                                    for i in range(cnt):
                                        op = p + hdr + 8 + i * 8
                                        if op + 8 > p + sz:
                                            break
                                        stco.append(struct.unpack(">Q", data[op:op + 8])[0])
                                elif tp == "stsc" and p + hdr + 8 <= p + sz:
                                    cnt = struct.unpack(">I", data[p + hdr + 4:p + hdr + 8])[0]
                                    for i in range(cnt):
                                        op = p + hdr + 8 + i * 12
                                        if op + 12 > p + sz:
                                            break
                                        fc, spc = struct.unpack(">II", data[op:op + 8])
                                        stsc.append((fc, spc))
                                elif tp == "stsz" and p + hdr + 12 <= p + sz:
                                    fixed_sz, cnt = struct.unpack(">II", data[p + hdr + 4:p + hdr + 12])
                                    if fixed_sz > 0:
                                        stsz.extend([fixed_sz] * min(cnt, 200000))
                                    else:
                                        for i in range(cnt):
                                            op = p + hdr + 12 + i * 4
                                            if op + 4 > p + sz:
                                                break
                                            stsz.append(struct.unpack(">I", data[op:op + 4])[0])
                                elif tp in container_types:
                                    walk_trak(p + hdr, p + sz, d + 1)
                                p += sz

                        walk_trak(m_off + 8, m_off + m_sz, 0)
                        if is_vide and stco and stsz:
                            s_idx = 0
                            for c_idx, c_off in enumerate(stco):
                                if s_idx >= len(stsz):
                                    break
                                c_num = c_idx + 1
                                spc = 1
                                for fc, s_per_c in reversed(stsc):
                                    if c_num >= fc:
                                        spc = s_per_c
                                        break
                                cur = c_off
                                for _ in range(spc):
                                    if s_idx >= len(stsz):
                                        break
                                    sl = stsz[s_idx]
                                    s_idx += 1
                                    if 0 <= cur and cur + sl <= length:
                                        video_ranges.append((cur, cur + sl))
                                    cur += sl
                            break
                    m_off += m_sz

            stats["samples_scanned"] = len(video_ranges)
            for s_start, s_end in video_ranges:
                pos = s_start
                while pos + 6 <= s_end:
                    nal_len = struct.unpack(">I", data[pos:pos + 4])[0]
                    if nal_len < 2 or pos + 4 + nal_len > s_end:
                        break
                    nal_start = pos + 4
                    nal_end = nal_start + nal_len
                    hdr0 = data[nal_start]
                    forbidden = (hdr0 & 0x80) != 0
                    is_sei = False
                    cursor = nal_start + 1
                    if not is_hevc:
                        if not forbidden and (hdr0 & 0x1F) == 6 and ((hdr0 >> 5) & 0x03) == 0:
                            is_sei = True
                    else:
                        if not forbidden and ((hdr0 >> 1) & 0x3F) in (39, 40) and nal_start + 3 < nal_end:
                            is_sei = True
                            cursor = nal_start + 2

                    if is_sei and cursor + 2 < nal_end:
                        sei_offset = cursor
                        while sei_offset + 1 < nal_end and data[sei_offset] != 0x80:
                            p_type = 0
                            while sei_offset < nal_end - 1 and data[sei_offset] == 0xFF:
                                p_type += 255
                                sei_offset += 1
                            if sei_offset >= nal_end:
                                break
                            p_type += data[sei_offset]
                            sei_offset += 1

                            p_size = 0
                            while sei_offset < nal_end - 1 and data[sei_offset] == 0xFF:
                                p_size += 255
                                sei_offset += 1
                            if sei_offset >= nal_end:
                                break
                            p_size += data[sei_offset]
                            sei_offset += 1

                            stats["sei_detected"] += 1
                            msg_start = sei_offset
                            msg_end = min(nal_end, msg_start + p_size)

                            p_text = data[msg_start:min(msg_end, msg_start + 512)].decode("ascii", errors="ignore").lower()
                            for mk in markers:
                                if mk in p_text:
                                    marker_hits.add(mk)

                            if msg_end > msg_start:
                                rnd = os.urandom(msg_end - msg_start)
                                safe_bytes = bytes(0x04 + (b % 250) for b in rnd)
                                data[msg_start:msg_end] = safe_bytes
                                stats["sei_scrambled"] += 1
                                stats["bytes_scrambled"] += msg_end - msg_start

                            sei_offset = msg_end

                    pos = nal_end

            f.seek(0)
            f.write(data)
            f.truncate()
        stats["markers"] = sorted(marker_hits)
    except Exception as e:
        sys.stderr.write(f"Pre-decode bitstream scramble warning: {e}\n")
    return stats


def verify_cleaned_output(output_path: str, expect_audio: bool = False) -> dict:
    """Quickly verify MP4 atom integrity, zero residual provenance boxes, and playable streams before completion."""
    import struct
    if not os.path.isfile(output_path) or os.path.getsize(output_path) < 16384:
        raise RuntimeError("Output MP4 gagal verifikasi ukuran minimal.")

    bad_boxes = {
        "uuid", "c2pa", "jumb", "c2ma", "c2cl", "XMP_",
        "©too", "©enc", "tmcd", "free", "skip", "udta",
        "meta", "ilst", "keys", "cprt", "xml ", "bxml",
        "auth", "titl", "dscp", "loci", "albm", "kywd",
    }
    found_bad: list[str] = []
    has_ftyp = False
    has_moov = False
    has_mdat = False

    file_size = os.path.getsize(output_path)

    def _scan_boxes_seek(f, start: int, end: int, depth: int):
        nonlocal has_ftyp, has_moov, has_mdat
        if depth > 6:
            return
        pos = start
        while pos + 8 <= end:
            f.seek(pos)
            hdr_bytes = f.read(16)
            if len(hdr_bytes) < 8:
                break
            sz = struct.unpack(">I", hdr_bytes[0:4])[0]
            tp = hdr_bytes[4:8].decode("latin-1", errors="replace")
            hdr = 8
            if sz == 1 and len(hdr_bytes) >= 16:
                sz = struct.unpack(">Q", hdr_bytes[8:16])[0]
                hdr = 16
            elif sz == 0:
                sz = end - pos
            if sz < hdr or pos + sz > end:
                break
            if depth == 0:
                if tp == "ftyp":
                    has_ftyp = True
                elif tp == "moov":
                    has_moov = True
                elif tp == "mdat":
                    has_mdat = True
            if tp in bad_boxes and tp not in found_bad:
                found_bad.append(tp)
            if tp in ("moov", "trak", "mdia", "minf", "stbl"):
                _scan_boxes_seek(f, pos + hdr, pos + sz, depth + 1)
            pos += sz

    with open(output_path, "rb") as f:
        _scan_boxes_seek(f, 0, file_size, 0)

    if not (has_ftyp and has_moov and has_mdat):
        raise RuntimeError("Container MP4 tidak memiliki struktur ftyp/moov/mdat yang valid.")
    if found_bad:
        raise RuntimeError(f"Masih ditemukan sisa atom container AI/tombstone: {','.join(found_bad)}")

    res = subprocess.run(
        [FFPROBE_BIN, "-v", "error", "-show_format", "-show_streams", "-of", "json", output_path],
        stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=10
    )
    if res.returncode != 0 or not res.stdout.strip():
        raise RuntimeError("Verifikasi ffprobe gagal membaca stream output.")
    pdata = json.loads(res.stdout)
    streams = pdata.get("streams") or []
    has_v = any(st.get("codec_type") == "video" and int(st.get("width") or 0) >= 64 for st in streams)
    if not has_v:
        raise RuntimeError("Stream video tidak valid setelah remuxing.")
    return {
        "has_video": has_v,
        "has_audio": any(st.get("codec_type") == "audio" for st in streams),
        "expected_audio": expect_audio,
        "size_bytes": file_size,
    }

def process_video(
    input_path: str,
    output_path: str,
    mode: str = "all_in_one",
    deep_meta_purge: bool = True,
    force_keyframes: bool = True,
    camera_profile: str = "samsung",
    upscale_1080p: bool = True,
    deep_scan: bool = True,
    humanization_preset: str = "full_human",
    synthid_scramble: str = "aggressive",
    progress_file: str | None = None,
    job_id: str = "",
) -> dict:
    if mode in ("unified", "deep_synthid"):
        mode = "all_in_one"
    tracker = ProgressTracker(progress_file, job_id)
    tracker.load_existing_if_present()
    tracker.update(force=True, childPid=os.getpid())
    logs = []
    start_msg = f"[CLOUD PYTHON FFMPEG] Memulai pemrosesan video: {os.path.basename(input_path)}"
    logs.append(start_msg)
    logs.append(f"   -> Binary: {FFMPEG_BIN} (threads={CLOUD_ENC_THREADS})")
    tracker.push_log(start_msg)

    metrics = probe_stream_metrics(input_path)
    has_audio = metrics["has_audio"]
    audio_duration_sec = metrics["audio_duration_sec"]
    audio_mean_db = float(metrics.get("audio_mean_db") or -22.0)
    audio_low_db = float(metrics.get("audio_low_db") if metrics.get("audio_low_db") is not None else audio_mean_db)
    audio_hi14_db = float(metrics.get("audio_hi14_db") if metrics.get("audio_hi14_db") is not None else -65.0)
    audio_hi17_db = float(metrics.get("audio_hi17_db") if metrics.get("audio_hi17_db") is not None else -80.0)
    suppress_hf_hiss = bool(metrics.get("suppress_hf_hiss"))
    speech_gain_db = 0.0 if suppress_hf_hiss else float(metrics.get("speech_gain_db") or 0.0)
    expected_voice_db = (audio_low_db if suppress_hf_hiss else audio_mean_db) + speech_gain_db - float(metrics.get("channels") == 1 and 2.8 or 0.0)
    codec_name = metrics["codec"]
    vid_w, vid_h = metrics["width"], metrics["height"]
    duration_sec = metrics["duration_sec"]
    src_fps = metrics["src_fps"]
    src_bitrate = int(metrics.get("src_bitrate") or 0)
    pulldown_detected = metrics["pulldown_detected"]
    pulldown_mode = str(metrics.get("pulldown_mode") or "")
    effective_fps = metrics["effective_fps"]
    job_profile = generate_organic_job_profile(
        synthid_scramble=synthid_scramble,
        humanization_preset=humanization_preset,
    )
    use_upscale = upscale_1080p and camera_profile != "neutral"
    adaptive_plan = resolve_adaptive_cleaning_plan(
        metrics, job_profile, mode, synthid_scramble, humanization_preset, use_upscale
    )

    target_w, target_h = _compute_target_dimensions(vid_w, vid_h, use_upscale)

    budget_mult = float(adaptive_plan.get("bit_budget_boost") or 1.0)
    if use_upscale:
        target_max_bps = max(9_000_000, min(13_000_000, int((src_bitrate or 7_000_000) * 1.35 * budget_mult)))
    else:
        target_max_bps = max(6_500_000, min(10_000_000, int((src_bitrate or 4_500_000) * 1.25 * budget_mult)))
    maxrate_k = f"{max(2000, target_max_bps // 1000)}k"
    bufsize_k = f"{max(4000, (target_max_bps * 2) // 1000)}k"

    plan_msg = (
        f"   -> [ADAPTIVE DECISION V8.0] Profil={adaptive_plan['archetype']}/{adaptive_plan['audio_archetype']} "
        f"| Y={metrics.get('avg_luma', 120)} Ent={metrics.get('entropy_y', 0.85)} TDiff={metrics.get('avg_temporal_diff', 1.5)} "
        f"| Warp=({job_profile['warp_ax']},{job_profile['warp_ay']})px Grain=({job_profile['noise_y']}/{job_profile['post_noise_y']}) "
        f"| AirScale={adaptive_plan['base_air_scale']:.2f} RoomScale={adaptive_plan['base_pink_scale']:.2f} Denoise={adaptive_plan['use_adaptive_denoise']}"
    )
    logs.append(plan_msg)
    tracker.push_log(plan_msg)

    out_fps, eff_speed_pts = _resolve_cadence_plan(
        src_fps, pulldown_detected, effective_fps, job_profile["speed_pts"], is_safe_mode=(mode == "safe_mode")
    )

    if mode == "all_in_one" and duration_sec > 0:
        eff_dur = max(0.2, duration_sec - (job_profile["trim_start"] if duration_sec > 2.0 else 0.0))
        expected_out_dur = max(0.2, eff_dur * eff_speed_pts)
        expected_frames = max(1, int(expected_out_dur * float(out_fps)))
    elif mode == "safe_mode" and duration_sec > 0:
        expected_out_dur = max(0.2, duration_sec * eff_speed_pts)
        expected_frames = max(1, int(expected_out_dur * float(out_fps)))
    else:
        expected_out_dur = max(0.0, duration_sec)
        expected_frames = metrics["total_frames"]

    extra_color_tail = ""
    if humanization_preset in ("warmth", "full_human"):
        extra_color_tail += "colorbalance=rs=0.02:gs=0.008:bs=-0.02,"
    if synthid_scramble == "aggressive":
        extra_color_tail += f"hue=h='{job_profile['hue_amp1']}*sin(t*{job_profile['hue_f1']:.2f})+{job_profile['hue_amp2']}*cos(t*{job_profile['hue_f2']:.2f})',"

    res_label = f"{vid_w}x{vid_h} -> {target_w}x{target_h}" if (target_w and (target_w != vid_w or target_h != vid_h)) else (f"{vid_w}x{vid_h}" if vid_w else "Auto")
    fps_mode_label = (
        f"Phase-Interp Pulldown ({effective_fps}fps->{out_fps}fps)"
        if pulldown_detected
        else f"Phase-Interp 30fps ({src_fps}fps->{out_fps}fps)"
        if (0 < src_fps < 28.5)
        else f"Native {src_fps or out_fps}fps"
    )
    probe_msg = (
        f"   -> Stream Probe: Codec={codec_name.upper() or 'H264'} | "
        f"Res={res_label} | {fps_mode_label} | "
        f"Durasi={duration_sec:.2f}s | "
        f"Audio={'Ada Audio Stream' if has_audio else 'Hanya Video (Tanpa Audio)'}"
    )
    logs.append(probe_msg)
    tracker.update(
        force=True,
        stage="probing",
        durationSec=round(duration_sec, 2),
        totalFrames=expected_frames,
        percent=8,
    )
    tracker.push_log(probe_msg)

    if deep_scan:
        ds_msg = f"[DEEP SCAN AI BITSTREAM] Byte-level scan aktif (Preset: {humanization_preset.upper()}, Scramble: {synthid_scramble.upper()})."
        logs.append(ds_msg)
        tracker.push_log(ds_msg)

    if camera_profile == "apple":
        camera_brand = "mp42"
        v_handler = "VideoHandler"
        a_handler = "SoundHandler"
    elif camera_profile == "xiaomi":
        camera_brand = "mp42"
        v_handler = "VideoHandler"
        a_handler = "SoundHandler"
    elif camera_profile == "neutral":
        camera_brand = "isom"
        v_handler = "VideoHandler"
        a_handler = "SoundHandler"
    else:
        camera_brand = "mp42"
        v_handler = "VideoHandle"
        a_handler = "SoundHandle"

    cam_meta: list[str] = []
    encode_preset = "faster"
    b_adapt_mode = "2"
    movflags_str = "+faststart"

    with tempfile.TemporaryDirectory() as temp_dir:
        effective_input_path = input_path
        scrambled_in_path = None
        scramble_stats_payload = None
        if synthid_scramble != "off":
            scrambled_in_path = os.path.join(temp_dir, "pre_scrambled_input.mp4")
            sc_stats = scramble_input_bitstream_watermarks(input_path, scrambled_in_path, codec_name)
            if os.path.isfile(scrambled_in_path) and os.path.getsize(scrambled_in_path) > 16384:
                effective_input_path = scrambled_in_path
            scramble_stats_payload = {
                "seiUnitsDetected": int(sc_stats.get("sei_detected") or 0),
                "seiPayloadsScrambled": int(sc_stats.get("sei_scrambled") or 0),
                "watermarkAtomsScrambled": int(sc_stats.get("atoms_scrambled") or 0),
                "totalBytesScrambled": int(sc_stats.get("bytes_scrambled") or 0),
                "targetedMarkers": list(sc_stats.get("markers") or []),
            }
            tracker.update(force=True, scrambleStats=scramble_stats_payload)
            sc_msg = (
                f"✓ [SYNTHID BITSTREAM SCRAMBLER] Mode={synthid_scramble.upper()} • "
                f"{sc_stats['sei_scrambled']}/{sc_stats['sei_detected']} SEI Watermark NAL + "
                f"{sc_stats['atoms_scrambled']} Atom Provenance ({sc_stats['bytes_scrambled']} bytes) diacak (CSPRNG)"
                + (f" [{', '.join(sc_stats['markers'][:4])}]" if sc_stats['markers'] else "")
            )
            logs.append(sc_msg)
            tracker.push_log(sc_msg)

        pass1_path = os.path.join(temp_dir, "pass1_reencoded.mp4")
        source_for_pass2 = effective_input_path
        cal_pink_scale = float(adaptive_plan.get("base_pink_scale") or 1.0)
        cal_air_scale = float(adaptive_plan.get("base_air_scale") or 1.0)
        safe_pink_scale = cal_pink_scale
        safe_air_scale = cal_air_scale
        voice_hum_stats = None
        voice_hum_stats = None

        effective_force_keyframes = force_keyframes and (mode == "remux_only")

        keyframe_flags = [
            "-g", str(job_profile["keyint"]),
            "-keyint_min", str(job_profile["min_keyint"]),
            "-sc_threshold", "40",
            "-refs", str(job_profile["refs"]),
            "-color_primaries", "bt709",
            "-color_trc", "bt709",
            "-colorspace", "bt709",
            "-color_range", "tv",
        ]

        x264_params = (
            f"ref={job_profile['refs']}:bframes={job_profile['bframes']}:b-adapt={b_adapt_mode}:b-pyramid=normal:rc-lookahead=30:weightp=2:"
            f"psy-rd={job_profile['psy_rd']}:aq-mode={job_profile['aq_mode']}:aq-strength={job_profile['aq_strength']}:"
            f"deblock={job_profile['deblock']}:trellis=1:me=umh:subme=8:no-dct-decimate=1:no-fast-pskip=1:deadzone-inter=4:deadzone-intra=4:pbratio=1.18:"
            f"nal-hrd=none:force-cfr=1:"
            f"open-gop=0:scenecut=40:keyint={job_profile['keyint']}:min-keyint={job_profile['min_keyint']}"
        )

        fh_bin = ensure_frame_humanizer_binary() if ensure_frame_humanizer_binary is not None else None
        use_fh_pipe = bool(fh_bin and mode in ("all_in_one", "safe_mode") and vid_w >= 64 and vid_h >= 64 and target_w >= 64 and target_h >= 64)

        warp_w, warp_h = _compute_warp_dimensions(vid_w, vid_h, use_upscale)
        xmap_path, ymap_path = (None, None)
        if (not use_fh_pipe) and mode in ("all_in_one", "safe_mode") and synthid_scramble != "off":
            xmap_path, ymap_path = _generate_zero_crop_warp_maps(temp_dir, warp_w, warp_h, job_profile)
        has_warp_maps = bool(xmap_path and ymap_path)
        uses_complex_v = has_warp_maps or (pulldown_detected and pulldown_mode == "cycle5")

        pre_fh_vf = ""
        if use_fh_pipe:
            trim_pre = f"trim=start={job_profile['trim_start']},setpts=PTS-STARTPTS," if (mode == "all_in_one" and duration_sec > 2.0) else ""
            curves_pre = (
                "curves=r='0/0 0.25/0.24 0.5/0.51 0.75/0.76 1/1':b='0/0 0.25/0.26 0.5/0.49 0.75/0.74 1/1',"
                if mode == "all_in_one"
                else "curves=all='0/0 0.24/0.232 0.52/0.528 0.78/0.790 1/1',"
            )
            pre_fh_vf = (
                f"{trim_pre}"
                "format=yuv420p,"
                f"colorchannelmixer=rr={job_profile['wb_r']}:rg=-0.005:rb=-0.002:gr=-0.003:gg={job_profile['wb_g']}:gb=-0.002:br=-0.002:bg=-0.003:bb={job_profile['wb_b']},"
                f"{curves_pre}"
                f"eq=contrast={job_profile['contrast']}:brightness='0.0016*sin(t*{job_profile['bri_f1']:.2f})+0.0010*cos(t*{job_profile['bri_f2']:.2f})':saturation={job_profile['saturation']}:gamma={job_profile['gamma']}:eval=frame,"
                f"{extra_color_tail}"
                f"scale={target_w}:{target_h}:flags=lanczos+accurate_rnd:in_color_matrix=auto:out_color_matrix=bt709:out_range=tv,"
                f"unsharp=luma_msize_x=3:luma_msize_y=3:luma_amount={min(0.13, max(0.11, job_profile.get('unsharp_luma', 0.12))):.2f}:chroma_msize_x=3:chroma_msize_y=3:chroma_amount={min(0.07, max(0.05, job_profile.get('unsharp_chroma', 0.06))):.2f},"
                f"cas=strength={min(0.18, max(0.14, float(job_profile['cas_strength']) - 0.02)):.2f},"
                "format=yuv420p"
            )

        video_filter_str = ""
        if mode == "all_in_one":
            video_filter_str = build_unified_video_filter(
                vid_w, vid_h, duration_sec, use_upscale, src_fps, pulldown_detected, effective_fps, job_profile, extra_color_tail,
                use_remap=has_warp_maps, xmap_idx=1, ymap_idx=2, in_label="[0:v]", out_label="[vout]" if uses_complex_v else "", pulldown_mode=pulldown_mode,
            )
        elif mode == "safe_mode":
            video_filter_str = build_safe_mode_video_filter(
                vid_w, vid_h, use_upscale, src_fps, pulldown_detected, effective_fps, job_profile, extra_color_tail,
                use_remap=has_warp_maps, xmap_idx=1, ymap_idx=2, in_label="[0:v]", out_label="[vout]" if uses_complex_v else "", pulldown_mode=pulldown_mode,
            )

        # TWO-STAGE ALL-IN-ONE EXPORT PROFILE:
        # Stage A (10% -> 80%): Frame-by-frame de-ghost/de-dup + MCFI + PRNU + anti-AI audio into pass1_path
        # Stage B (81% -> 91%): Dedicated Zero-SEI (-bsf:v filter_units) + Hardware OEM + +faststart remux into output_path
        fh_stats_final = None
        if mode == "all_in_one":
            aio_msg = (
                f"-> [PASS 1/2 • ALL-IN-ONE V12.3] Frame-by-Frame De-Ghost & MCFI ({fps_mode_label}) + "
                f"Bilinear Micro-Warp & PRNU + Harmonic BWE & Downward Air (CRF {job_profile['crf']}, max {maxrate_k}, bf={job_profile['bframes']})..."
            )
            logs.append(aio_msg)
            tracker.push_log(aio_msg)

            lang_tag = "und" if camera_profile == "neutral" else "eng"
            aio_common_tail = [
                "-dn",
                "-sn",
                "-r", str(out_fps),
                "-fps_mode", "cfr",
                "-video_track_timescale", "90000",
                "-c:v", "libx264",
                "-preset", encode_preset,
                "-threads", CLOUD_ENC_THREADS,
                "-profile:v", "high",
                "-level", "4.1",
                "-crf", job_profile["crf"],
                "-maxrate", maxrate_k,
                "-bufsize", bufsize_k,
                "-bf", str(job_profile["bframes"]),
                "-pix_fmt", "yuv420p",
                *keyframe_flags,
                "-x264-params", x264_params,
                "-bsf:v", "filter_units=remove_types=6",
                "-map_metadata", "-1",
                "-map_metadata:g", "-1",
                "-map_metadata:s:v", "-1",
                "-map_metadata:s:a", "-1",
                "-map_chapters", "-1",
                "-write_tmcd", "0",
                *cam_meta,
                "-metadata:s:v:0", f"handler_name={v_handler}",
                "-metadata:s:v:0", f"language={lang_tag}",
            ]

            pass0_audio_wav = os.path.join(temp_dir, "pass0_audio.wav")
            prepared_audio_ok = False
            cal_pink_scale = float(adaptive_plan["base_pink_scale"])
            cal_air_scale = float(adaptive_plan["base_air_scale"])
            cal_voice_gain = float(speech_gain_db)
            cal_recenter = bool(adaptive_plan.get("recenter_stereo"))
            cal_denoise = bool(adaptive_plan.get("use_adaptive_denoise"))
            cal_suppress_hf = bool(adaptive_plan.get("suppress_hf_hiss"))
            if has_audio:
                prepared_audio_ok, cal_pink_scale, cal_air_scale, cal_voice_gain, cal_recenter, wav_audit, voice_hum_stats = _render_calibrated_audio_wav(
                    effective_input_path,
                    pass0_audio_wav,
                    False,
                    duration_sec,
                    job_profile,
                    audio_duration_sec,
                    expected_out_dur,
                    speech_gain_db,
                    eff_speed_pts,
                    expected_voice_db,
                    audio_hi14_db,
                    audio_hi17_db,
                    audio_mean_db,
                    cal_pink_scale,
                    cal_air_scale,
                    cal_denoise,
                    cal_recenter,
                    cal_suppress_hf,
                )
                if voice_hum_stats and voice_hum_stats.get("ok"):
                    vh_msg = (
                        f"   -> Formant & Intonation DSP ({voice_hum_stats.get('engine', 'lpc_lsf')}): "
                        f"Voiced={voice_hum_stats.get('voiced', 0)}fr | ArtefakSmoothed={voice_hum_stats.get('artifacts_smoothed', 0)} | "
                        f"FonemPreserved={voice_hum_stats.get('transitions_preserved', 0)} | "
                        f"F1={voice_hum_stats.get('mean_f1', 0.0)}Hz, F2={voice_hum_stats.get('mean_f2', 0.0)}Hz"
                    )
                    logs.append(vh_msg)
                    tracker.push_log(vh_msg, force=False)
                if wav_audit:
                    cal_msg = (
                        f"   -> Adaptive Audio 17kHz Audit: RMS={wav_audit['rms']:.1f}dB | NF={wav_audit['nf']:.1f}dB | "
                        f">14k={wav_audit['hi14']:.1f}dB | >17k={wav_audit['hi17']:.1f}dB "
                        f"(cliff={wav_audit['low'] - wav_audit['hi17']:.1f}dB, M/S={wav_audit.get('mid_side_gap', 0.0):.1f}dB, "
                        f"roomScale={cal_pink_scale:.2f}, airScale={cal_air_scale:.2f}, gain={cal_voice_gain:.1f}dB, recenter={cal_recenter})"
                    )
                    logs.append(cal_msg)
                    tracker.push_log(cal_msg, force=False)

            def build_aio_cmd(include_audio: bool) -> list[str]:
                cmd = [
                    FFMPEG_BIN,
                    "-nostdin",
                    "-y",
                    "-threads", CLOUD_ENC_THREADS,
                    "-filter_threads", CLOUD_FILTER_THREADS,
                    "-i", effective_input_path,
                ]
                v_fc = video_filter_str if uses_complex_v else f"[0:v]{video_filter_str}[vout]"
                if has_warp_maps:
                    cmd.extend(["-stream_loop", "-1", "-i", xmap_path, "-stream_loop", "-1", "-i", ymap_path])  # input indices 1 & 2
                    audio_in_idx = 3
                else:
                    audio_in_idx = 1

                if include_audio and prepared_audio_ok:
                    cmd.extend([
                        "-i", pass0_audio_wav,
                        "-filter_complex", v_fc,
                        "-map", "[vout]",
                        "-map", f"{audio_in_idx}:a:0",
                        "-c:a", "aac",
                        "-b:a", "224k",
                        "-ar", "48000",
                        "-cutoff", "22050",
                    ])
                elif include_audio:
                    audio_fc_fallback = build_unified_audio_filter_complex(
                        "[0:a]", "[aout]", duration_sec, job_profile, audio_duration_sec, expected_out_dur,
                        cal_voice_gain, eff_speed_pts, expected_voice_db + (0.0 if cal_suppress_hf else (cal_voice_gain - speech_gain_db)),
                        audio_hi14_db, audio_hi17_db, cal_pink_scale, cal_air_scale, cal_denoise, cal_recenter, cal_suppress_hf,
                    )
                    cmd.extend([
                        "-filter_complex", f"{v_fc};{audio_fc_fallback}",
                        "-map", "[vout]",
                        "-map", "[aout]",
                        "-c:a", "aac",
                        "-b:a", "224k",
                        "-ar", "48000",
                        "-cutoff", "22050",
                    ])
                else:
                    if uses_complex_v:
                        cmd.extend([
                            "-filter_complex", v_fc,
                            "-map", "[vout]",
                            "-an",
                        ])
                    else:
                        cmd.extend([
                            "-map", "0:v:0",
                            "-vf", video_filter_str,
                            "-an",
                        ])
                cmd.extend(aio_common_tail)
                if include_audio:
                    cmd.extend([
                        "-metadata:s:a:0", f"handler_name={a_handler}",
                        "-metadata:s:a:0", f"language={lang_tag}",
                    ])
                cmd.extend([
                    "-brand", camera_brand,
                    "-fflags", "+genpts+bitexact",
                    "-flags:v", "+bitexact",
                    "-flags:a", "+bitexact",
                    "-shortest",
                    pass1_path,
                ])
                return cmd

            rc_aio, err_aio = (1, "")
            aio_ok = False
            pass1_has_audio = False
            fh_grain_amp = max(1.3, min(2.4, 0.38 * float(job_profile.get("post_noise_y", 5))))
            fh_warp_x = abs(float(job_profile.get("warp_ax", 2.4))) * (0.0 if synthid_scramble == "off" else 0.72)
            fh_warp_y = abs(float(job_profile.get("warp_ay", 2.0))) * (0.0 if synthid_scramble == "off" else 0.72)
            fh_in_fps = (src_fps if src_fps >= 8.0 else 30.0) / float(eff_speed_pts or 1.0)
            fh_enc_tail = [
                "-vf", "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,setsar=1",
                *aio_common_tail,
                *(["-metadata:s:a:0", f"handler_name={a_handler}", "-metadata:s:a:0", f"language={lang_tag}"] if has_audio else []),
                "-brand", camera_brand,
                "-fflags", "+genpts+bitexact",
                "-flags:v", "+bitexact",
                "-flags:a", "+bitexact",
                "-shortest",
            ]
            if has_audio:
                if use_fh_pipe and fh_bin:
                    aud_in = pass0_audio_wav if prepared_audio_ok else None
                    aud_fc_fb = None if prepared_audio_ok else build_unified_audio_filter_complex(
                        "[0:a]", "[aout]", duration_sec, job_profile, audio_duration_sec, expected_out_dur,
                        cal_voice_gain, eff_speed_pts, expected_voice_db + (0.0 if cal_suppress_hf else (cal_voice_gain - speech_gain_db)),
                        audio_hi14_db, audio_hi17_db, cal_pink_scale, cal_air_scale, cal_denoise, cal_recenter, cal_suppress_hf,
                    )
                    rc_aio, err_aio, fh_stats_final = run_frame_humanized_pipe_encode(
                        effective_input_path, fh_bin, pre_fh_vf, target_w, target_h, fh_in_fps, out_fps,
                        fh_warp_x, fh_warp_y, fh_grain_amp, int(job_profile["seed_v_post"]),
                        aud_in, aud_fc_fb, fh_enc_tail, pass1_path, tracker,
                        stage="pass1_reencode",
                        stage_label="Pass 1/2 V12.3: Frame-by-Frame De-Ghost + MCFI + PRNU + Harmonic BWE",
                        start_pct=10, end_pct=80, expected_duration=expected_out_dur, expected_frames=expected_frames, prefix="ffmpeg-all-in-one",
                    )
                else:
                    rc_aio, err_aio = run_ffmpeg_streaming(
                        build_aio_cmd(True),
                        tracker,
                        stage="pass1_reencode",
                        stage_label="Pass 1/2 Encode V12.3: Warp + 30fps + Downward Air",
                        start_pct=10,
                        end_pct=80,
                        expected_duration=expected_out_dur,
                        expected_frames=expected_frames,
                        prefix="ffmpeg-all-in-one",
                    )
                aio_ok = rc_aio == 0 and os.path.isfile(pass1_path) and os.path.getsize(pass1_path) > 16384
                if aio_ok:
                    pass1_has_audio = True
                else:
                    try:
                        if os.path.isfile(pass1_path):
                            os.unlink(pass1_path)
                    except Exception:
                        pass
                    fb_msg = "[AUDIO FALLBACK PYTHON] Stream audio tidak standar — mencoba ulang All-in-One mode video-only (-an)..."
                    logs.append(fb_msg)
                    tracker.push_log(fb_msg)

            if not aio_ok:
                if use_fh_pipe and fh_bin:
                    fh_enc_vonly = [x for x in fh_enc_tail if not str(x).startswith("handler_name=Sound") and x != f"language={lang_tag}"]
                    rc_aio, err_aio, fh_stats_final = run_frame_humanized_pipe_encode(
                        effective_input_path, fh_bin, pre_fh_vf, target_w, target_h, fh_in_fps, out_fps,
                        fh_warp_x, fh_warp_y, fh_grain_amp, int(job_profile["seed_v_post"]),
                        None, None, fh_enc_vonly, pass1_path, tracker,
                        stage="pass1_reencode",
                        stage_label="Pass 1/2 V12.3: Frame-by-Frame MCFI Video-Only",
                        start_pct=10, end_pct=80, expected_duration=expected_out_dur, expected_frames=expected_frames, prefix="ffmpeg-all-in-one-v",
                    )
                else:
                    rc_aio, err_aio = run_ffmpeg_streaming(
                        build_aio_cmd(False),
                        tracker,
                        stage="pass1_reencode",
                        stage_label="Pass 1/2 Encode: Safe CFR Video-Only Fallback",
                        start_pct=10,
                        end_pct=80,
                        expected_duration=expected_out_dur,
                        expected_frames=expected_frames,
                        prefix="ffmpeg-all-in-one-v",
                    )
                aio_ok = rc_aio == 0 and os.path.isfile(pass1_path) and os.path.getsize(pass1_path) > 16384

            if not aio_ok:
                err_msg = err_aio.splitlines()[-1] if err_aio else "All-in-One Pass 1 FFmpeg pipeline failed"
                raise RuntimeError(f"FFmpeg All-in-One Pipeline gagal: {err_msg}")

            if fh_stats_final and fh_stats_final.get("ok"):
                fh_msg = (
                    f"✓ [FRAME-BY-FRAME CLEANER] Cek={fh_stats_final.get('frames_in', 0)}fr -> "
                    f"Simpan={fh_stats_final.get('frames_kept', 0)}fr | "
                    f"HapusGhostBlend={fh_stats_final.get('dropped_blend', 0)}fr | "
                    f"HapusDup={fh_stats_final.get('dropped_dup', 0)}fr | "
                    f"MCFI Output={fh_stats_final.get('frames_out', 0)}fr"
                )
                logs.append(fh_msg)
                tracker.push_log(fh_msg)

            logs.extend(extract_ffmpeg_telemetry(err_aio, "ffmpeg-all-in-one"))
            done_p1 = (
                f"✓ [PASS 1/2 SELESAI] {fps_mode_label} + Frame-by-Frame De-Ghost/MCFI + Sub-Pixel PRNU "
                "+ AAC 224k Downward-Air & Harmonic BWE selesai — melanjutkan Pass 2 Zero-SEI Remuxing..."
            )
            logs.append(done_p1)
            tracker.push_log(done_p1)

            if os.path.isfile(pass0_audio_wav):
                try:
                    os.unlink(pass0_audio_wav)
                except Exception:
                    pass
            if scrambled_in_path and os.path.isfile(scrambled_in_path):
                try:
                    os.unlink(scrambled_in_path)
                except Exception:
                    pass

            aio_pass2_cmd = [
                FFMPEG_BIN,
                "-y",
                "-i", pass1_path,
                "-map", "0:V:0",
                *(["-map", "0:a:0"] if pass1_has_audio else []),
                "-map", "-0:d",
                "-map", "-0:s",
                "-map", "-0:t",
                "-dn",
                "-sn",
                "-c", "copy",
                "-bsf:v", "filter_units=remove_types=6",
                "-map_metadata", "-1",
                "-map_metadata:g", "-1",
                "-map_metadata:s:v", "-1",
                "-map_metadata:s:a", "-1",
                "-map_chapters", "-1",
                "-write_tmcd", "0",
                *cam_meta,
                "-metadata:s:v:0", f"handler_name={v_handler}",
                "-metadata:s:v:0", f"language={lang_tag}",
                *(["-metadata:s:a:0", f"handler_name={a_handler}", "-metadata:s:a:0", f"language={lang_tag}"] if pass1_has_audio else []),
                "-brand", camera_brand,
                "-fflags", "+bitexact",
                "-flags:v", "+bitexact",
                "-flags:a", "+bitexact",
                "-movflags", movflags_str,
                output_path,
            ]
            rc2_aio, err2_aio = run_ffmpeg_streaming(
                aio_pass2_cmd,
                tracker,
                stage="pass2_remux",
                stage_label="Pass 2/2 Remux: Zero-SEI Strip, OEM Stamping & +faststart MOOV",
                start_pct=81,
                end_pct=91,
                expected_duration=expected_out_dur,
                expected_frames=expected_frames,
                prefix="ffmpeg-all-in-one-remux",
            )
            if rc2_aio != 0 or not os.path.isfile(output_path) or os.path.getsize(output_path) < 16384:
                err_msg2 = err2_aio.splitlines()[-1] if err2_aio else "All-in-One Pass 2 remux failed"
                raise RuntimeError(f"FFmpeg Pass 2 Remux gagal: {err_msg2}")

            if os.path.isfile(pass1_path):
                try:
                    os.unlink(pass1_path)
                except Exception:
                    pass

            logs.extend(extract_ffmpeg_telemetry(err2_aio, "ffmpeg-all-in-one-remux"))
            done_aio = "✓ [PASS 2/2 REMUX SELESAI] Zero-SEI Bitstream Scrub + MOOV +faststart Container Rewrite selesai."
            logs.append(done_aio)
            tracker.push_log(done_aio)
        else:
            if mode == "safe_mode":
                p1_msg = (
                    "-> [PASS 1/2 • SAFE MODE TEMPORAL V 2.4] "
                    f"{fps_mode_label} Anti-Glitch + Calibrated Grain + Audio Synced Anti-TTS..."
                )
                logs.append(p1_msg)
                tracker.push_log(p1_msg)

                pass1_bsf = "filter_units=remove_types=39|40" if codec_name in ("hevc", "h265") else "filter_units=remove_types=6"

                pass0_safe_wav = os.path.join(temp_dir, "pass0_safe_audio.wav")
                safe_audio_ok = False
                safe_pink_scale = float(adaptive_plan["base_pink_scale"])
                safe_air_scale = float(adaptive_plan["base_air_scale"])
                safe_voice_gain = float(speech_gain_db)
                safe_recenter = bool(adaptive_plan.get("recenter_stereo"))
                safe_denoise = bool(adaptive_plan.get("use_adaptive_denoise"))
                safe_suppress_hf = bool(adaptive_plan.get("suppress_hf_hiss"))
                if has_audio:
                    safe_audio_ok, safe_pink_scale, safe_air_scale, safe_voice_gain, safe_recenter, safe_audit, voice_hum_stats = _render_calibrated_audio_wav(
                        effective_input_path,
                        pass0_safe_wav,
                        True,
                        duration_sec,
                        job_profile,
                        audio_duration_sec,
                        expected_out_dur,
                        speech_gain_db,
                        eff_speed_pts,
                        expected_voice_db,
                        audio_hi14_db,
                        audio_hi17_db,
                        audio_mean_db,
                        safe_pink_scale,
                        safe_air_scale,
                        safe_denoise,
                        safe_recenter,
                        safe_suppress_hf,
                    )
                    if voice_hum_stats and voice_hum_stats.get("ok"):
                        svh_msg = (
                            f"   -> Safe Formant & Intonation DSP ({voice_hum_stats.get('engine', 'lpc_lsf')}): "
                            f"Voiced={voice_hum_stats.get('voiced', 0)}fr | ArtefakSmoothed={voice_hum_stats.get('artifacts_smoothed', 0)} | "
                            f"FonemPreserved={voice_hum_stats.get('transitions_preserved', 0)} | "
                            f"F1={voice_hum_stats.get('mean_f1', 0.0)}Hz, F2={voice_hum_stats.get('mean_f2', 0.0)}Hz"
                        )
                        logs.append(svh_msg)
                        tracker.push_log(svh_msg, force=False)
                    if safe_audit:
                        safe_cal_msg = (
                            f"   -> Safe Adaptive Audio 17kHz Audit: RMS={safe_audit['rms']:.1f}dB | NF={safe_audit['nf']:.1f}dB | "
                            f">14k={safe_audit['hi14']:.1f}dB | >17k={safe_audit['hi17']:.1f}dB "
                            f"(cliff={safe_audit['low'] - safe_audit['hi17']:.1f}dB, M/S={safe_audit.get('mid_side_gap', 0.0):.1f}dB, "
                            f"roomScale={safe_pink_scale:.2f}, airScale={safe_air_scale:.2f}, gain={safe_voice_gain:.1f}dB)"
                        )
                        logs.append(safe_cal_msg)
                        tracker.push_log(safe_cal_msg, force=False)

                def build_pass1_cmd(include_audio: bool) -> list[str]:
                    cmd = [
                        FFMPEG_BIN,
                        "-nostdin",
                        "-y",
                        "-threads", CLOUD_ENC_THREADS,
                        "-filter_threads", CLOUD_FILTER_THREADS,
                        "-i", effective_input_path,
                    ]
                    v_fc = video_filter_str if uses_complex_v else f"[0:v]{video_filter_str}[vout]"
                    if has_warp_maps:
                        cmd.extend(["-stream_loop", "-1", "-i", xmap_path, "-stream_loop", "-1", "-i", ymap_path])
                        audio_in_idx = 3
                    else:
                        audio_in_idx = 1

                    if include_audio and safe_audio_ok:
                        cmd.extend([
                            "-i", pass0_safe_wav,
                            "-filter_complex", v_fc,
                            "-map", "[vout]",
                            "-map", f"{audio_in_idx}:a:0",
                            "-c:a", "aac",
                            "-b:a", "224k",
                            "-ar", "48000",
                            "-cutoff", "22050",
                        ])
                    elif include_audio:
                        audio_fc = build_safe_mode_audio_filter_complex(
                            "[0:a]", "[aout]", job_profile, expected_out_dur, safe_voice_gain, eff_speed_pts,
                            expected_voice_db + (0.0 if safe_suppress_hf else (safe_voice_gain - speech_gain_db)),
                            audio_hi14_db, audio_hi17_db, safe_pink_scale, safe_air_scale,
                            safe_denoise, safe_recenter, safe_suppress_hf,
                        )
                        full_fc = f"{v_fc};{audio_fc}"
                        cmd.extend([
                            "-filter_complex", full_fc,
                            "-map", "[vout]",
                            "-map", "[aout]",
                            "-c:a", "aac",
                            "-b:a", "224k",
                            "-ar", "48000",
                            "-cutoff", "22050",
                        ])
                    else:
                        if uses_complex_v:
                            cmd.extend([
                                "-filter_complex", v_fc,
                                "-map", "[vout]",
                                "-an",
                            ])
                        else:
                            cmd.extend([
                                "-map", "0:v:0",
                                "-vf", video_filter_str,
                                "-an",
                            ])

                    cmd.extend([
                        "-r", str(out_fps),
                        "-fps_mode", "cfr",
                        "-video_track_timescale", "90000",
                        "-c:v", "libx264",
                        "-preset", encode_preset,
                        "-profile:v", "high",
                        "-level", "4.1",
                        "-crf", job_profile["crf"],
                        "-maxrate", maxrate_k,
                        "-bufsize", bufsize_k,
                        "-bf", str(job_profile["bframes"]),
                        "-pix_fmt", "yuv420p",
                        *keyframe_flags,
                        "-x264-params", x264_params,
                        "-bsf:v", pass1_bsf,
                        "-fflags", "+genpts+bitexact",
                        "-flags:v", "+bitexact",
                        "-flags:a", "+bitexact",
                        "-map_metadata", "-1",
                        "-map_chapters", "-1",
                        "-shortest",
                        pass1_path
                    ])
                    return cmd

                p1_label = "Pass 1/2 (Safe Mode): Strict Temporal CFR Frame Re-Encoding (Anti-Glitch)"
                p1_prefix = "ffmpeg-safemode"

                rc1, err1 = (1, "")
                p1_ok = False
                fh_grain_safe = max(1.3, min(2.4, 0.38 * float(job_profile.get("post_noise_y", 5))))
                fh_warp_sx = abs(float(job_profile.get("warp_ax", 2.2))) * (0.0 if synthid_scramble == "off" else 0.72)
                fh_warp_sy = abs(float(job_profile.get("warp_ay", 1.9))) * (0.0 if synthid_scramble == "off" else 0.72)
                fh_in_fps_safe = src_fps if src_fps >= 8.0 else 30.0
                safe_enc_tail = [
                    "-vf", "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,setsar=1",
                    "-r", str(out_fps), "-fps_mode", "cfr", "-video_track_timescale", "90000",
                    "-c:v", "libx264", "-preset", encode_preset, "-profile:v", "high", "-level", "4.1",
                    "-crf", job_profile["crf"], "-maxrate", maxrate_k, "-bufsize", bufsize_k,
                    "-bf", str(job_profile["bframes"]), "-pix_fmt", "yuv420p", *keyframe_flags,
                    "-x264-params", x264_params, "-bsf:v", pass1_bsf,
                    "-fflags", "+genpts+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact",
                    "-map_metadata", "-1", "-map_chapters", "-1", "-shortest",
                ]
                if has_audio:
                    if use_fh_pipe and fh_bin:
                        aud_in_s = pass0_safe_wav if safe_audio_ok else None
                        aud_fc_s = None if safe_audio_ok else build_safe_mode_audio_filter_complex(
                            "[0:a]", "[aout]", job_profile, expected_out_dur, safe_voice_gain, eff_speed_pts,
                            expected_voice_db + (0.0 if safe_suppress_hf else (safe_voice_gain - speech_gain_db)),
                            audio_hi14_db, audio_hi17_db, safe_pink_scale, safe_air_scale,
                            safe_denoise, safe_recenter, safe_suppress_hf,
                        )
                        rc1, err1, fh_stats_final = run_frame_humanized_pipe_encode(
                            effective_input_path, fh_bin, pre_fh_vf, target_w, target_h, fh_in_fps_safe, out_fps,
                            fh_warp_sx, fh_warp_sy, fh_grain_safe, int(job_profile["seed_v_post"]),
                            aud_in_s, aud_fc_s, safe_enc_tail, pass1_path, tracker,
                            stage="pass1_reencode", stage_label=p1_label, start_pct=10, end_pct=82,
                            expected_duration=expected_out_dur, expected_frames=expected_frames, prefix=p1_prefix,
                        )
                    else:
                        rc1, err1 = run_ffmpeg_streaming(
                            build_pass1_cmd(True),
                            tracker,
                            stage="pass1_reencode",
                            stage_label=p1_label,
                            start_pct=10,
                            end_pct=82,
                            expected_duration=expected_out_dur,
                            expected_frames=expected_frames,
                            prefix=p1_prefix,
                        )
                    p1_ok = rc1 == 0 and os.path.isfile(pass1_path) and os.path.getsize(pass1_path) > 16384
                    if not p1_ok:
                        try:
                            if os.path.isfile(pass1_path):
                                os.unlink(pass1_path)
                        except Exception:
                            pass
                        fb_msg1 = "[AUDIO FALLBACK PYTHON] Audio stream tidak kompatibel — mencoba ulang Pass 1 mode video-only..."
                        logs.append(fb_msg1)
                        tracker.push_log(fb_msg1)

                if not p1_ok:
                    if use_fh_pipe and fh_bin:
                        rc1, err1, fh_stats_final = run_frame_humanized_pipe_encode(
                            effective_input_path, fh_bin, pre_fh_vf, target_w, target_h, fh_in_fps_safe, out_fps,
                            fh_warp_sx, fh_warp_sy, fh_grain_safe, int(job_profile["seed_v_post"]),
                            None, None, safe_enc_tail, pass1_path, tracker,
                            stage="pass1_reencode", stage_label=f"{p1_label} (Video-Only)", start_pct=10, end_pct=82,
                            expected_duration=expected_out_dur, expected_frames=expected_frames, prefix=p1_prefix,
                        )
                    else:
                        rc1, err1 = run_ffmpeg_streaming(
                            build_pass1_cmd(False),
                            tracker,
                            stage="pass1_reencode",
                            stage_label=f"{p1_label} (Video-Only)",
                            start_pct=10,
                            end_pct=82,
                            expected_duration=expected_out_dur,
                            expected_frames=expected_frames,
                            prefix=p1_prefix,
                        )
                    p1_ok = rc1 == 0 and os.path.isfile(pass1_path) and os.path.getsize(pass1_path) > 16384

                if p1_ok:
                    source_for_pass2 = pass1_path
                    if fh_stats_final and fh_stats_final.get("ok"):
                        fh_s_msg = (
                            f"✓ [SAFE FRAME-BY-FRAME CLEANER] Cek={fh_stats_final.get('frames_in', 0)}fr -> "
                            f"Simpan={fh_stats_final.get('frames_kept', 0)}fr | "
                            f"HapusGhostBlend={fh_stats_final.get('dropped_blend', 0)}fr | "
                            f"HapusDup={fh_stats_final.get('dropped_dup', 0)}fr | "
                            f"MCFI Output={fh_stats_final.get('frames_out', 0)}fr"
                        )
                        logs.append(fh_s_msg)
                        tracker.push_log(fh_s_msg)
                    t_lines = extract_ffmpeg_telemetry(err1, p1_prefix)
                    logs.extend(t_lines)
                    done1_msg = "✓ [PASS 1/2 SAFE MODE] Re-encoding frame-by-frame MCFI CFR ketat selesai mulus (0% ghost, 0% SEI)."
                    logs.append(done1_msg)
                    tracker.push_log(done1_msg)
                else:
                    err_msg = err1.splitlines()[-1] if err1 else "Unknown error"
                    raise RuntimeError(f"FFmpeg Pass 1 Re-encode Frame Filter gagal: {err_msg}")
            elif effective_force_keyframes:
                kf_msg = f"-> [PASS 1/2 • FORCE KEYFRAME RE-ENCODE] Menyuntikkan IDR Keyframes & B-Frames (CRF {job_profile['crf']})..."
                logs.append(kf_msg)
                tracker.push_log(kf_msg)

                pass1_kf_cmd = [
                    FFMPEG_BIN,
                    "-y",
                    "-threads", "0",
                    "-i", effective_input_path,
                    "-map", "0:V:0",
                ]
                if has_audio:
                    pass1_kf_cmd.extend(["-map", "0:a:0?", "-c:a", "copy"])
                else:
                    pass1_kf_cmd.append("-an")
                lang_tag = "und" if camera_profile == "neutral" else "eng"
                pass1_kf_cmd.extend([
                    "-map", "-0:d",
                    "-map", "-0:s",
                    "-map", "-0:t",
                    "-dn",
                    "-sn",
                    "-c:v", "libx264",
                    "-preset", encode_preset,
                    "-profile:v", "high",
                    "-level", "4.1",
                    "-crf", job_profile["crf"],
                    "-maxrate", maxrate_k,
                    "-bufsize", bufsize_k,
                    "-bf", str(job_profile["bframes"]),
                    "-pix_fmt", "yuv420p",
                    *keyframe_flags,
                    "-x264-params", x264_params,
                    "-bsf:v", "filter_units=remove_types=6",
                    "-fflags", "+bitexact",
                    "-flags:v", "+bitexact",
                    "-flags:a", "+bitexact",
                    "-map_metadata", "-1",
                    "-map_metadata:g", "-1",
                    "-map_metadata:s:v", "-1",
                    "-map_metadata:s:a", "-1",
                    "-map_chapters", "-1",
                    "-write_tmcd", "0",
                    "-metadata:s:v:0", f"handler_name={v_handler}",
                    "-metadata:s:v:0", f"language={lang_tag}",
                    *(["-metadata:s:a:0", f"handler_name={a_handler}", "-metadata:s:a:0", f"language={lang_tag}"] if has_audio else []),
                    "-brand", camera_brand,
                    pass1_path
                ])
                rc1kf, err1kf = run_ffmpeg_streaming(
                    pass1_kf_cmd,
                    tracker,
                    stage="pass1_reencode",
                    stage_label="Pass 1/2: Re-encode IDR/B-Frame Tanpa Metadata",
                    start_pct=10,
                    end_pct=82,
                    expected_duration=duration_sec,
                    expected_frames=expected_frames,
                    prefix="ffmpeg-keyframe",
                )
                if rc1kf == 0 and os.path.isfile(pass1_path) and os.path.getsize(pass1_path) > 16384:
                    source_for_pass2 = pass1_path
                    logs.extend(extract_ffmpeg_telemetry(err1kf, "ffmpeg-keyframe"))
                    donekf_msg = "✓ [PASS 1/2] Re-encode H.264 IDR/B-Frames bersih selesai tanpa metadata tambahan."
                    logs.append(donekf_msg)
                    tracker.push_log(donekf_msg)

            # Detect codec on pass2 source
            p2_metrics = probe_stream_metrics(source_for_pass2)
            pass2_codec = p2_metrics["codec"]
            sei_filter = "filter_units=remove_types=39|40" if pass2_codec in ("hevc", "h265") else "filter_units=remove_types=6"

            p2_msg = f"-> [PASS 2/2 • AGGRESSIVE TRANSMUX & ZERO-SEI PURGE] Membangun ulang container MP4 (-c copy -bsf:v {sei_filter} -brand {camera_brand})..."
            logs.append(p2_msg)
            tracker.push_log(p2_msg)

            pass2_cmd = [
                FFMPEG_BIN,
                "-y",
                "-i", source_for_pass2,
                *(["-avoid_negative_ts", "make_zero"] if (mode == "remux_only" or (effective_force_keyframes and source_for_pass2 == effective_input_path)) else []),
                "-map", "0:V:0",
            ]
            if has_audio:
                pass2_cmd.extend(["-map", "0:a:0?"])

            pass2_cmd.extend([
                "-map", "-0:d",
                "-map", "-0:s",
                "-map", "-0:t",
                "-dn",
                "-sn",
                "-c", "copy",
                "-bsf:v", sei_filter,
                "-map_metadata", "-1",
                "-map_metadata:g", "-1",
                "-map_metadata:s:v", "-1",
                "-map_metadata:s:a", "-1",
                "-map_chapters", "-1",
                "-write_tmcd", "0",
                *cam_meta,
                "-metadata:s:v:0", f"handler_name={v_handler}",
                "-metadata:s:v:0", f"language={'und' if camera_profile == 'neutral' else 'eng'}",
            ])
            if has_audio:
                pass2_cmd.extend([
                    "-metadata:s:a:0", f"handler_name={a_handler}",
                    "-metadata:s:a:0", f"language={'und' if camera_profile == 'neutral' else 'eng'}",
                ])

            pass2_cmd.extend([
                "-brand", camera_brand,
                "-fflags", "+bitexact",
                "-flags:v", "+bitexact",
                "-flags:a", "+bitexact",
                "-movflags", movflags_str,
                output_path
            ])

            rc2, err2 = run_ffmpeg_streaming(
                pass2_cmd,
                tracker,
                stage="pass2_remux",
                stage_label="Pass 2/2: Zero-SEI Container Rewrite & Hardware OEM Stamping",
                start_pct=84,
                end_pct=94,
                expected_duration=p2_metrics["duration_sec"] or duration_sec,
                expected_frames=p2_metrics["total_frames"] or expected_frames,
                prefix="ffmpeg-remux",
            )
            if rc2 != 0 or not os.path.isfile(output_path) or os.path.getsize(output_path) < 1024:
                err_msg = err2.splitlines()[-1] if err2 else "Pass 2 failed"
                raise RuntimeError(f"FFmpeg Pass 2 Gagal: {err_msg}")

            if scrambled_in_path and os.path.isfile(scrambled_in_path):
                try:
                    os.unlink(scrambled_in_path)
                except Exception:
                    pass
            if os.path.isfile(pass1_path):
                try:
                    os.unlink(pass1_path)
                except Exception:
                    pass

            logs.extend(extract_ffmpeg_telemetry(err2, "ffmpeg-remux"))

        tracker.update(
            force=True,
            stage="binary_sanitize",
            message="Eksisi box C2PA/UUID/JUMBF & kompaksi atom free...",
            percent=92,
        )
        sanitized_boxes = sanitize_binary_boxes_in_place(output_path)
        tracker.update(
            force=True,
            stage="binary_sanitize",
            message="Memverifikasi integritas atom MOOV/MDAT & 0 sisa metadata...",
            percent=95,
        )
        verify_info = verify_cleaned_output(output_path, expect_audio=has_audio)
        vis_audit = None
        if mode in ("all_in_one", "safe_mode"):
            vis_audit = _audit_output_visual_forensics(output_path)
            if vis_audit:
                def _visual_violation_score(va: dict) -> int:
                    sc = 0
                    sd = float(va.get("static_delta", -1.0))
                    if 0.0 <= sd < 0.25:
                        sc += 25
                    elif 0.0 <= sd < 0.30:
                        sc += 10
                    if float(va.get("luma_entropy", 0.85)) < 0.74:
                        sc += 15
                    if float(va.get("near_dup_ratio", 0.0)) >= 0.09:
                        sc += 20
                    return sc

                if _visual_violation_score(vis_audit) >= 15:
                    heal_v_mp4 = os.path.join(temp_dir, "final_v_heal.mp4")
                    heal_ny = max(7, int(job_profile["post_noise_y"]) + 3)
                    heal_nc = max(3, int(job_profile["post_noise_c"]) + 1)
                    heal_v_vf = (
                        f"fps={out_fps},"
                        f"noise=c0s={heal_ny}:c1s={heal_nc}:c2s={heal_nc}:allf=t:all_seed={int(job_profile['seed_v_post']) + 71},"
                        "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,setsar=1"
                    )
                    heal_x264 = (
                        f"ref={job_profile['refs']}:bframes={job_profile['bframes']}:b-adapt=2:b-pyramid=normal:rc-lookahead=30:weightp=2:"
                        f"psy-rd=1.12,0.14:aq-mode=3:aq-strength=1.18:deblock=-1,-1:trellis=1:me=umh:subme=8:"
                        "no-dct-decimate=1:no-fast-pskip=1:deadzone-inter=5:deadzone-intra=5:pbratio=1.18:"
                        f"nal-hrd=none:force-cfr=1:open-gop=0:scenecut=40:keyint={job_profile['keyint']}:min-keyint={job_profile['min_keyint']}"
                    )
                    lang_tag_vh = "und" if camera_profile == "neutral" else "eng"
                    hv_cmd = [
                        FFMPEG_BIN, "-nostdin", "-y", "-threads", CLOUD_ENC_THREADS, "-i", output_path,
                        "-vf", heal_v_vf, "-r", str(out_fps), "-fps_mode", "cfr", "-video_track_timescale", "90000",
                        "-c:v", "libx264", "-preset", encode_preset, "-threads", CLOUD_ENC_THREADS,
                        "-profile:v", "high", "-level", "4.1", "-crf", "21",
                        "-maxrate", maxrate_k, "-bufsize", bufsize_k, "-bf", str(job_profile["bframes"]),
                        "-pix_fmt", "yuv420p", *keyframe_flags, "-x264-params", heal_x264,
                        "-bsf:v", "filter_units=remove_types=6",
                        *(["-c:a", "copy"] if has_audio else ["-an"]),
                        "-map_metadata", "-1", "-map_metadata:g", "-1", "-map_metadata:s:v", "-1", "-map_metadata:s:a", "-1",
                        "-map_chapters", "-1", "-write_tmcd", "0",
                        "-metadata:s:v:0", f"handler_name={v_handler}", "-metadata:s:v:0", f"language={lang_tag_vh}",
                        *(["-metadata:s:a:0", f"handler_name={a_handler}", "-metadata:s:a:0", f"language={lang_tag_vh}"] if has_audio else []),
                        "-brand", camera_brand, "-fflags", "+genpts+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact",
                        "-movflags", movflags_str, "-shortest", heal_v_mp4,
                    ]
                    hv_rc = subprocess.run(hv_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=180).returncode
                    if hv_rc == 0 and os.path.isfile(heal_v_mp4) and os.path.getsize(heal_v_mp4) > 16384:
                        sanitize_binary_boxes_in_place(heal_v_mp4)
                        h_vis_audit = _audit_output_visual_forensics(heal_v_mp4)
                        if h_vis_audit and (
                            _visual_violation_score(h_vis_audit) < _visual_violation_score(vis_audit)
                            or (
                                _visual_violation_score(h_vis_audit) <= _visual_violation_score(vis_audit)
                                and float(h_vis_audit.get("static_delta", -1.0)) > float(vis_audit.get("static_delta", -1.0))
                            )
                        ):
                            shutil.move(heal_v_mp4, output_path)
                            vis_audit = h_vis_audit
                            vheal_msg = (
                                f"✓ [AUTO-HEAL VISUAL CMOS] Grain latar diperkuat "
                                f"(StaticDelta={vis_audit['static_delta']:.3f}, Entropy={vis_audit['luma_entropy']:.3f}, Dup={vis_audit['near_dup_ratio']:.3f})."
                            )
                            logs.append(vheal_msg)
                            tracker.push_log(vheal_msg, force=False)
                vis_sum = (
                    f"✓ [FINAL VISUAL AUDIT] StaticDelta={vis_audit['static_delta']:.3f} | "
                    f"Entropy={vis_audit['luma_entropy']:.3f} | NearDup={vis_audit['near_dup_ratio']:.3f}"
                )
                logs.append(vis_sum)
                tracker.push_log(vis_sum, force=False)

        fin_audit = None
        # Final-output closed-loop validation & audio auto-heal if post-AAC >17kHz cliff, Mid-Side stereo, or noise floor drifted
        if has_audio and mode in ("all_in_one", "safe_mode"):
            fin_audit_dur = max(0.5, (expected_out_dur - 0.15) if expected_out_dur > 0.7 else 18.0)
            fin_audit = _audit_wav_forensics(output_path, max_dur=fin_audit_dur)
            if fin_audit:
                fin_suppress_hf = bool(adaptive_plan.get("suppress_hf_hiss"))
                fin_cliff = fin_audit["low"] - fin_audit["hi17"]
                fin_max_cliff = min(42.5, 32.2 + (fin_audit["low"] + 22.0) * 0.8) if fin_audit["low"] > -22.0 else 32.2
                is_muted_fin = fin_suppress_hf or (fin_audit["low"] < -42.0)
                is_q_fin = fin_audit["low"] < -27.5
                if is_muted_fin:
                    fin_req_hi17 = max(-72.0, fin_audit["low"] - 26.0)
                    fin_max_hi17 = fin_audit["low"] - 3.5
                    fin_hi14_floor = max(-68.0, fin_audit["low"] - 22.0)
                else:
                    fin_req_hi17 = max(-54.8, fin_audit["low"] - 31.2) if is_q_fin else max(-54.2, fin_audit["low"] - 31.6)
                    fin_max_hi17 = (fin_audit["low"] - 3.0) if is_q_fin else -38.5
                    fin_hi14_floor = max(-51.5 if is_q_fin else -51.2, fin_req_hi17 + 2.4)
                fin_ms_gap = float(fin_audit.get("mid_side_gap", 10.0))
                req_fin_hi14_slope = 8.0 if (fin_audit["rms"] - fin_audit["nf"]) < 5.5 else 18.0
                is_continuous_bed = (
                    fin_audit["silence_cnt"] == 0
                    and -38.5 <= fin_audit["nf"] < -31.0
                    and (fin_audit["low"] - fin_audit["hi14"]) >= req_fin_hi14_slope
                    and fin_audit["hi14"] < -40.5
                    and (fin_audit["hi14"] - fin_audit["hi17"]) >= 2.2
                    and fin_audit["hi17"] > (max(-72.0, fin_audit["low"] - 26.0) if is_muted_fin else -55.0)
                    and 0.0 <= fin_cliff < fin_max_cliff
                )
                fin_synth_hiss = _is_synthetic_hiss_audit(fin_audit, is_continuous_bed)
                needs_audio_heal = (
                    fin_audit["hi17"] < fin_req_hi17
                    or fin_audit["hi17"] > fin_max_hi17
                    or ((fin_cliff >= 28.0 and fin_audit["hi17"] <= -64.0) if is_muted_fin else (fin_cliff >= fin_max_cliff and fin_audit["hi17"] <= -52.5))
                    or fin_cliff < (1.5 if is_muted_fin else -0.5)
                    or fin_audit["hi14"] <= fin_hi14_floor
                    or fin_audit["hi14"] > -38.0
                    or (fin_audit["hi17"] > (-70.0 if is_muted_fin else -55.0) and fin_audit["hi14"] < (fin_audit["hi17"] + 2.2))
                    or (fin_suppress_hf and fin_audit["low"] < -56.0)
                    or not (1.5 <= fin_ms_gap <= 26.5)
                    or fin_audit["silence_cnt"] > 0
                    or fin_audit["nf"] <= -54.0
                    or fin_synth_hiss
                )
                if needs_audio_heal:
                    heal_wav = os.path.join(temp_dir, "final_heal_audio.wav")
                    heal_mp4 = os.path.join(temp_dir, "final_healed.mp4")
                    adj_pink = cal_pink_scale if mode == "all_in_one" else safe_pink_scale
                    adj_air = cal_air_scale if mode == "all_in_one" else safe_air_scale
                    heal_gain = 0.0 if fin_suppress_hf else (cal_voice_gain if mode == "all_in_one" else safe_voice_gain)
                    heal_recenter = (cal_recenter if mode == "all_in_one" else safe_recenter) or fin_suppress_hf or (fin_ms_gap < 2.2)
                    heal_dn = bool(adaptive_plan.get("use_adaptive_denoise")) and (not fin_suppress_hf)
                    heal_hi14_db = audio_hi14_db
                    heal_hi17_db = audio_hi17_db
                    if (not fin_suppress_hf) and fin_audit["low"] < -34.0 and audio_mean_db > -70.0 and heal_gain < 24.0:
                        heal_gain = round(min(26.0, heal_gain + min(14.0, -28.0 - fin_audit["low"])), 2)
                    if fin_synth_hiss and not is_continuous_bed:
                        adj_pink = max(0.01, adj_pink * 0.35)
                        if not fin_suppress_hf and ((fin_audit["hi14"] > -39.5) or ((fin_audit["low"] - fin_audit["hi14"]) < 14.0)):
                            heal_dn = True
                    elif fin_audit["nf"] <= -54.0 or fin_audit["silence_cnt"] > 0 or (fin_suppress_hf and fin_audit["low"] < -56.0 and fin_audit["nf"] < -39.0):
                        adj_pink = min(12.0, adj_pink * 1.60)
                    if fin_audit["hi17"] > fin_max_hi17 or fin_audit["hi14"] > -38.0 or fin_cliff < (1.5 if is_muted_fin else -0.5) or (fin_audit["hi17"] > (-70.0 if is_muted_fin else -55.0) and fin_audit["hi14"] < (fin_audit["hi17"] + 2.2)):
                        adj_air = max(0.01, adj_air * 0.50)
                        heal_hi14_db = max(audio_hi14_db, fin_audit["hi14"])
                        heal_hi17_db = max(audio_hi17_db, fin_audit["hi17"])
                    elif fin_audit["hi17"] < fin_req_hi17 or ((fin_cliff >= fin_max_cliff and fin_audit["hi17"] <= -52.5) if not is_muted_fin else False) or fin_audit["hi14"] <= fin_hi14_floor:
                        adj_air = min(8.0, adj_air * (10.0 ** (max(1.5, (fin_req_hi17 + 1.0 - fin_audit["hi17"])) / 20.0)))
                    h_ok, h_pink, h_air, h_gain, h_recenter, h_audit, _h_vh = _render_calibrated_audio_wav(
                        input_path,
                        heal_wav,
                        mode == "safe_mode",
                        duration_sec,
                        job_profile,
                        audio_duration_sec,
                        expected_out_dur,
                        heal_gain,
                        eff_speed_pts,
                        expected_voice_db + (0.0 if fin_suppress_hf else (heal_gain - speech_gain_db)),
                        heal_hi14_db,
                        heal_hi17_db,
                        audio_mean_db,
                        adj_pink,
                        adj_air,
                        heal_dn,
                        heal_recenter,
                        fin_suppress_hf,
                    )
                    if h_ok and os.path.isfile(heal_wav):
                        lang_tag_h = "und" if camera_profile == "neutral" else "eng"
                        h_cmd = [
                            FFMPEG_BIN, "-nostdin", "-y", "-i", output_path, "-i", heal_wav,
                            "-map", "0:V:0", "-map", "1:a:0",
                            "-c:v", "copy", "-bsf:v", "filter_units=remove_types=6",
                            "-c:a", "aac", "-b:a", "224k", "-ar", "48000", "-cutoff", "22050",
                            "-map_metadata", "-1", "-map_metadata:g", "-1", "-map_metadata:s:v", "-1", "-map_metadata:s:a", "-1",
                            "-map_chapters", "-1", "-write_tmcd", "0",
                            "-metadata:s:v:0", f"handler_name={v_handler}", "-metadata:s:v:0", f"language={lang_tag_h}",
                            "-metadata:s:a:0", f"handler_name={a_handler}", "-metadata:s:a:0", f"language={lang_tag_h}",
                            "-brand", camera_brand, "-fflags", "+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact",
                            "-movflags", movflags_str, "-shortest", heal_mp4,
                        ]
                        h_rc = subprocess.run(h_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60).returncode
                        if h_rc == 0 and os.path.isfile(heal_mp4) and os.path.getsize(heal_mp4) > 16384:
                            sanitize_binary_boxes_in_place(heal_mp4)
                            h_fin_audit = _audit_wav_forensics(heal_mp4, max_dur=fin_audit_dur)
                            cur_fin_sc = _score_audio_audit_violations(fin_audit, fin_suppress_hf)
                            new_fin_sc = _score_audio_audit_violations(h_fin_audit, fin_suppress_hf) if h_fin_audit else 999
                            nf_improved = bool(
                                h_fin_audit
                                and h_fin_audit["silence_cnt"] <= fin_audit["silence_cnt"]
                                and abs(h_fin_audit["nf"] - (-49.0)) < abs(fin_audit["nf"] - (-49.0))
                            )
                            if h_fin_audit and (new_fin_sc < cur_fin_sc or (new_fin_sc == cur_fin_sc and nf_improved)):
                                shutil.move(heal_mp4, output_path)
                                fin_audit = h_fin_audit
                                if mode == "all_in_one":
                                    cal_pink_scale, cal_air_scale = h_pink, h_air
                                else:
                                    safe_pink_scale, safe_air_scale = h_pink, h_air
                                heal_msg = (
                                    f"✓ [AUTO-HEAL FINAL OUTPUT] Re-kalibrasi AAC selesai "
                                    f"(NF={fin_audit['nf']:.1f}dB, >17k={fin_audit['hi17']:.1f}dB, M/S={fin_audit.get('mid_side_gap', 0.0):.1f}dB, Sil={fin_audit['silence_cnt']})."
                                )
                                logs.append(heal_msg)
                                tracker.push_log(heal_msg, force=False)
                if fin_audit:
                    aud_sum = (
                        f"✓ [FINAL OUTPUT AUDIT] RMS={fin_audit['rms']:.1f}dB | NF={fin_audit['nf']:.1f}dB | "
                        f">14k={fin_audit['hi14']:.1f}dB | >17k={fin_audit['hi17']:.1f}dB | "
                        f"Cliff={(fin_audit['low'] - fin_audit['hi17']):.1f}dB | M/S={fin_audit.get('mid_side_gap', 0.0):.1f}dB | Sil={fin_audit['silence_cnt']}"
                    )
                    logs.append(aud_sum)
                    tracker.push_log(aud_sum, force=False)

        verify_info = verify_cleaned_output(output_path, expect_audio=has_audio)
        out_size_mb = verify_info["size_bytes"] / (1024 * 1024)
        fin1 = f"✓ [EKSISI FISIK & KOMPAKSI MP4] {sanitized_boxes} residu/tombstone/free box dihapus total & offset stco disesuaikan."
        fin2 = f"✓ [VERIFIKASI CONTAINER] MP4 lolos audit integritas ({out_size_mb:.2f} MB, 0 tombstones) — menyimpan hasil akhir..."
        logs.append(fin1)
        logs.append(fin2)
        tracker.push_log(fin1, force=False)
        tracker.push_log(fin2, force=False)
        tracker.update(
            force=True,
            stage="binary_sanitize",
            message=f"Container terverifikasi ({out_size_mb:.2f} MB) — menulis file akhir...",
            percent=97,
        )

    used_pink_scale = cal_pink_scale if mode == "all_in_one" else (safe_pink_scale if mode == "safe_mode" else 1.0)
    used_air_scale = cal_air_scale if mode == "all_in_one" else (safe_air_scale if mode == "safe_mode" else 1.0)
    return {
        "success": True,
        "output_path": output_path,
        "size_bytes": os.path.getsize(output_path),
        "scramble_stats": scramble_stats_payload,
        "adaptive_meta": {
            "archetype": adaptive_plan.get("archetype", "balanced_standard"),
            "audio_archetype": adaptive_plan.get("audio_archetype", "brickwall_tts"),
            "width": target_w or vid_w,
            "height": target_h or vid_h,
            "src_width": vid_w,
            "src_height": vid_h,
            "src_fps": src_fps,
            "out_fps": out_fps,
            "duration_sec": round(duration_sec, 3),
            "out_duration_sec": round(expected_out_dur, 3),
            "codec": codec_name,
            "bitrate": src_bitrate,
            "has_audio": has_audio,
            "avg_luma": float(metrics.get("avg_luma") or 120.0),
            "entropy_y": float(metrics.get("entropy_y") or 0.85),
            "avg_temporal_diff": float(metrics.get("avg_temporal_diff") or 1.5),
            "audio_mean_db": audio_mean_db,
            "audio_nf_db": float(metrics.get("audio_nf_db") if metrics.get("audio_nf_db") is not None else -60.0),
            "audio_hi17_db": audio_hi17_db,
            "crf": str(job_profile.get("crf", "23")),
            "warp_ax": float(job_profile.get("warp_ax", 4.5)),
            "cas_strength": float(job_profile.get("cas_strength", 0.22)),
            "post_noise_y": int(job_profile.get("post_noise_y", 5)),
            "post_noise_c": int(job_profile.get("post_noise_c", 2)),
            "psy_rd": str(job_profile.get("psy_rd", "1.08,0.10")),
            "pink_scale": round(float(used_pink_scale), 3),
            "air_scale": round(float(used_air_scale), 3),
            "voice_humanizer": voice_hum_stats,
            "frame_humanizer": fh_stats_final,
            "fin_audit": fin_audit,
            "visual_audit": vis_audit,
        },
        "logs": logs,
    }

def main():
    parser = argparse.ArgumentParser(description="Cloud Python FFmpeg Cleaner Pipeline")
    parser.add_argument("--input", required=True, help="Path to input video")
    parser.add_argument("--output", required=True, help="Path to output cleaned video")
    parser.add_argument("--mode", default="all_in_one", choices=["all_in_one", "unified", "deep_synthid", "safe_mode", "remux_only"])
    parser.add_argument("--deep-meta-purge", default="true", choices=["true", "false"])
    parser.add_argument("--force-keyframes", default="true", choices=["true", "false"])
    parser.add_argument("--camera-profile", default="samsung", choices=["samsung", "apple", "xiaomi", "neutral"])
    parser.add_argument("--upscale-1080p", default="true", choices=["true", "false"])
    parser.add_argument("--deep-scan", default="true", choices=["true", "false"])
    parser.add_argument("--humanization-preset", default="full_human")
    parser.add_argument("--synthid-scramble", default="aggressive", choices=["aggressive", "balanced", "off"])
    parser.add_argument("--progress-file", default=None, help="Optional JSON progress file path")
    parser.add_argument("--job-id", default="", help="Job identifier for progress reporting")
    parser.add_argument("--defer-fail-to-caller", default="false", choices=["true", "false"])

    args = parser.parse_args()

    try:
        result = process_video(
            input_path=args.input,
            output_path=args.output,
            mode=args.mode,
            deep_meta_purge=(args.deep_meta_purge == "true"),
            force_keyframes=(args.force_keyframes == "true"),
            camera_profile=args.camera_profile,
            upscale_1080p=(args.upscale_1080p == "true"),
            deep_scan=(args.deep_scan == "true"),
            humanization_preset=args.humanization_preset,
            synthid_scramble=args.synthid_scramble,
            progress_file=args.progress_file,
            job_id=args.job_id,
        )
        print(json.dumps(result))
        sys.exit(0)
    except Exception as e:
        if args.progress_file:
            tracker = ProgressTracker(args.progress_file, args.job_id)
            tracker.load_existing_if_present()
            if args.defer_fail_to_caller == "true":
                tracker.push_log(
                    f"[PYTHON PIPELINE FALLBACK] {str(e)} — beralih ke fallback Node FFmpeg...",
                    force=True,
                )
            else:
                tracker.update(
                    force=True,
                    stage="failed",
                    message=f"Gagal: {str(e)}",
                    error=str(e),
                )
        sys.stderr.write(f"Error: {str(e)}\n")
        print(json.dumps({"success": False, "error": str(e)}))
        sys.exit(1)

if __name__ == "__main__":
    main()
