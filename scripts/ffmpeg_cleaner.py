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
import hashlib
import hashlib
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
from decision_engine import (
    build_deterministic_profile as _de_build_profile,
    build_decision_plan as _de_build_plan,
    get_container_spec as _de_get_container_spec,
    resolve_audio_air_from_policy as _de_resolve_audio_air,
)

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
    metrics: dict | None = None,
    fingerprint: str = "",
    camera_profile: str = "apple",
    tuning_overrides: dict | None = None,
) -> dict:
    """Deterministic, evidence-bounded profile from shared data/metacleaner-policy.json (zero random.SystemRandom)."""
    return _de_build_profile(
        metrics=metrics,
        synthid_scramble=synthid_scramble,
        humanization_preset=humanization_preset,
        fingerprint=fingerprint,
        camera_profile=camera_profile,
        tuning_overrides=tuning_overrides,
    )


def resolve_adaptive_cleaning_plan(
    metrics: dict,
    job_profile: dict,
    mode: str,
    synthid_scramble: str,
    humanization_preset: str,
    use_upscale: bool,
    camera_profile: str = "apple",
    tuning_overrides: dict | None = None,
) -> dict:
    """Delegate adaptive routing & confidence calculation to shared decision_engine.py."""
    return _de_build_plan(
        metrics=metrics,
        job_profile=job_profile,
        mode=mode,
        camera_profile=camera_profile,
        synthid_scramble=synthid_scramble,
        humanization_preset=humanization_preset,
        use_upscale=use_upscale,
        tuning_overrides=tuning_overrides,
    )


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
            f"[vpre_s][xm_s][ym_s]remap,format=yuv420p,noise=c0s={max(1, min(2, int(p['noise_y'])))}:c1s={max(0, min(1, int(p['noise_c'])))}:c2s={max(0, min(1, int(p['noise_c'])))}:allf=t:all_seed={p['seed_v_pre']},"
        )

    pre_noise_step = "" if use_remap else f"noise=c0s=1:c1s=0:c2s=0:allf=t:all_seed={p['seed_v_pre']},"
    post_chain = (
        f"{scale_expr}"
        "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,"
        f"unsharp=luma_msize_x=3:luma_msize_y=3:luma_amount={min(0.09, max(0.07, p.get('unsharp_luma', 0.08))):.2f}:chroma_msize_x=3:chroma_msize_y=3:chroma_amount={min(0.04, max(0.03, p.get('unsharp_chroma', 0.03))):.2f},"
        f"cas=strength={min(0.12, max(0.08, float(p['cas_strength']))):.2f},"
        f"{pre_noise_step}"
        f"noise=c0s={max(2, min(5, int(p['post_noise_y'])))}:c1s={max(1, min(2, int(p['post_noise_c'])))}:c2s={max(1, min(2, int(p['post_noise_c'])))}:allf=t:all_seed={p['seed_v_post']},"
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
            f"[vpre_u][xm_u][ym_u]remap,format=yuv420p,noise=c0s={max(1, min(2, int(p['noise_y'])))}:c1s={max(0, min(1, int(p['noise_c'])))}:c2s={max(0, min(1, int(p['noise_c'])))}:allf=t:all_seed={p['seed_v_pre']},"
        )

    pre_noise_step = "" if use_remap else f"noise=c0s=1:c1s=0:c2s=0:allf=t:all_seed={p['seed_v_pre']},"
    post_chain = (
        f"{scale_step}"
        "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,"
        f"unsharp=luma_msize_x=3:luma_msize_y=3:luma_amount={min(0.09, max(0.07, p.get('unsharp_luma', 0.08))):.2f}:chroma_msize_x=3:chroma_msize_y=3:chroma_amount={min(0.04, max(0.03, p.get('unsharp_chroma', 0.03))):.2f},"
        f"cas=strength={min(0.12, max(0.08, float(p['cas_strength']))):.2f},"
        f"{pre_noise_step}"
        f"noise=c0s={max(2, min(5, int(p['post_noise_y'])))}:c1s={max(1, min(2, int(p['post_noise_c'])))}:c2s={max(1, min(2, int(p['post_noise_c'])))}:allf=t:all_seed={p['seed_v_post']},"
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
    audio_route: str = "",
) -> tuple[float, float, float, float, float, float, float, int]:
    """Policy-driven zero-hiss audio profile backed by data/metacleaner-policy.json."""
    eff_route = audio_route
    if not eff_route:
        if suppress_hf_hiss:
            eff_route = "muted_hf_hiss"
        elif air_scale <= 0.05 and pink_scale <= 0.05:
            eff_route = "preserve_music_ambient"
        elif input_hi17_db <= -72.0 and input_hi14_db <= -64.0:
            eff_route = "vocoder_cliff_repair"
        else:
            eff_route = "quiet_dry_vocal_room"
    return _de_resolve_audio_air(eff_route, expected_voice_db, input_hi14_db, input_hi17_db, pink_scale)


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
    denoise_step = "afftdn=nr=14.0:nf=-34:tn=1," if (use_adaptive_denoise and not suppress_hf_hiss) else ""
    recenter_step = (
        "pan=stereo|c0=0.58*c0+0.42*c1|c1=0.42*c0+0.58*c1,"
        if recenter_stereo
        else "pan=stereo|c0=0.56*c0+0.44*c1|c1=0.44*c0+0.56*c1,"
    )
    pink_amp, brown_amp, _w_mid_amp, _w_hi_amp, ex_amount, ex_drive, ex_blend, ex_freq = _resolve_adaptive_audio_air_profile(
        expected_voice_db, input_hi14_db, input_hi17_db, pink_scale, air_scale, suppress_hf_hiss
    )
    eq_g1 = float(p.get("eq_g1", 1.05))
    eq_g2 = float(p.get("eq_g2", -0.85))
    eq_g3 = float(p.get("eq_g3", 0.75))
    eq_g4 = float(p.get("eq_g4", 0.95))
    eq_g5 = float(p.get("eq_g5", -0.70))
    trem_f = float(p.get("trem_f", 0.29))
    trem_f2 = round(trem_f * 1.73, 2)
    ap_side_l = int(p.get("ap_side", 2120))
    ap_side_r = int(p.get("ap_side_r", 2420))
    echo_delays = str(p.get("echo_delays", "8|17|29"))
    has_pre_hf_shelf = (not suppress_hf_hiss) and (input_hi17_db > -55.5) and ((input_hi14_db - input_hi17_db) < 3.5)
    if suppress_hf_hiss:
        hi14_tame = "lowpass=f=4500:poles=2,"
    elif use_adaptive_denoise:
        hi14_tame = "treble=g=-5.0:f=11000:t=q:w=0.60,agate=threshold=0.012:ratio=2.4:attack=8:release=140:range=0.22:knee=2.5,"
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
        if (suppress_hf_hiss or use_adaptive_denoise or ex_amount <= 0.01 or ex_blend <= 0.01)
        else f"aexciter=level_in=1:level_out=1:amount={ex_amount:.2f}:drive={ex_drive:.2f}:blend={ex_blend:.2f}:freq={ex_freq}:ceil=17200,"
    )
    echo_decays = "0.011|0.006|0.003" if pink_scale <= 0.15 else "0.016|0.010|0.005"
    # Zero-Hiss warm low-frequency bed (<620Hz, 3-pole steep roll-off) — omitted entirely when pink_amp & brown_amp == 0.
    has_room_bed = (pink_amp > 0.00001) or (brown_amp > 0.00001)
    if has_room_bed:
        room_nodes = (
            f"anoisesrc=color=pink:amplitude={pink_amp:.6f}:sample_rate=48000:seed={p['seed_l']}[pL];"
            f"anoisesrc=color=pink:amplitude={pink_amp:.6f}:sample_rate=48000:seed={p['seed_r']}[pR];"
            f"anoisesrc=color=brown:amplitude={brown_amp:.6f}:sample_rate=48000:seed={p['seed_b']}[bRoom];"
            "[bRoom]highpass=f=45:poles=1,lowpass=f=420:poles=2,pan=stereo|c0=c0|c1=c0[bSt];"
            "[pL][pR]amerge=inputs=2,pan=stereo|c0=0.88*c0+0.42*c1|c1=0.88*c1+0.42*c0,highpass=f=65:poles=1,"
            "lowpass=f=620:poles=2,lowpass=f=620:poles=2[ambPink];"
            f"[ambPink][bSt]amix=inputs=2:normalize=0,atrim=start=0.10,asetpts=PTS-STARTPTS,tremolo=f={trem_f:.2f}:d=0.12,tremolo=f={trem_f2:.2f}:d=0.08[room];"
        )
        mix_tail = "[voice][room]amix=inputs=2:duration=first:dropout_transition=0:normalize=0,"
    else:
        room_nodes = ""
        mix_tail = "[voice]"
    echo_gain = 0.98
    comp_makeup = 1.4 if (not suppress_hf_hiss and expected_voice_db < -15.5) else 0.0
    warmth_tilt = float(p.get("audio_warmth_tilt_db", 0.0) or 0.0)
    tilt_step = (
        f"equalizer=f=320:t=q:w=0.9:g={warmth_tilt:.2f},equalizer=f=6800:t=q:w=1.0:g={-warmth_tilt * 0.75:.2f},"
        if abs(warmth_tilt) >= 0.05
        else ""
    )
    return (
        f"{room_nodes}"
        f"{voice_prefix}aresample=48000:async=1:first_pts=0,"
        "aformat=channel_layouts=stereo,"
        f"{recenter_step}"
        f"{denoise_step}"
        f"{gain_step}"
        f"asetrate=48000*{p['pitch_ratio']},aresample=48000:resampler=soxr,atempo={atempo_val},"
        "highpass=f=72:poles=2,"
        f"{tilt_step}"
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
        f"aecho={echo_gain:.2f}:0.96:{echo_delays}:{echo_decays},"
        "channelsplit=channel_layout=stereo[vL0][vR0];"
        f"[vL0]allpass=f={ap_side_l}:width_type=q:width=0.42,equalizer=f=2850:t=q:w=0.9:g=0.60,equalizer=f=5200:t=q:w=1.0:g=-0.60,aecho={echo_gain:.2f}:0.96:11|23:0.048|0.024[vL1];"
        f"[vR0]allpass=f={ap_side_r}:width_type=q:width=0.42,equalizer=f=2850:t=q:w=0.9:g=-0.60,equalizer=f=5200:t=q:w=1.0:g=0.60,aecho={echo_gain:.2f}:0.96:12|25:0.044|0.021[vR1];"
        "[vL1][vR1]amerge=inputs=2,"
        f"acompressor=threshold=-16dB:ratio=1.24:attack=10:release=130:makeup={comp_makeup:.1f}dB,"
        f"{apad_filter}[voice];"
        f"{mix_tail}"
        f"highpass=f=30:poles=2,alimiter=limit=0.93:level=0,afade=t=in:st=0:d=0.003,asetpts=PTS-STARTPTS{out_label}"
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
                FFMPEG_BIN, "-nostdin", "-hide_banner", "-threads", "1", "-filter_threads", "1",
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
    """Measure output visual AI forensics matching probeVideoFile (static CMOS delta, entropy, duplicate frames, B-frame GOP presence)."""
    try:
        v_res = subprocess.run(
            [
                FFMPEG_BIN, "-nostdin", "-hide_banner", "-threads", "1", "-filter_threads", "1",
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
                FFMPEG_BIN, "-nostdin", "-hide_banner", "-threads", "1", "-filter_threads", "1",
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

        has_b_frames = 0
        b_frame_count = 0
        sampled_frames = 0
        try:
            bf_res = subprocess.run(
                [
                    FFPROBE_BIN, "-v", "error", "-select_streams", "v:0",
                    "-show_entries", "stream=has_b_frames:frame=pict_type",
                    "-show_streams", "-show_frames", "-read_intervals", "%+#36",
                    "-of", "json", video_path,
                ],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=8,
            )
            if bf_res.returncode == 0 and bf_res.stdout.strip():
                bf_data = json.loads(bf_res.stdout)
                streams_bf = bf_data.get("streams") or []
                if streams_bf:
                    has_b_frames = int(streams_bf[0].get("has_b_frames") or 0)
                frames_bf = bf_data.get("frames") or []
                sampled_frames = len(frames_bf)
                b_frame_count = sum(1 for fr in frames_bf if str(fr.get("pict_type", "")).upper() == "B")
        except Exception:
            pass

        roi_mod5_ratio = 1.0
        roi_cycle5_dip = False
        try:
            roi_res = subprocess.run(
                [
                    FFMPEG_BIN, "-nostdin", "-hide_banner", "-threads", "1", "-filter_threads", "1",
                    "-t", "6", "-i", video_path,
                    "-vf", "crop=floor(iw*0.70/2)*2:floor(ih*0.56/2)*2:floor(iw*0.15/2)*2:floor(ih*0.22/2)*2,tblend=all_mode=difference,signalstats,metadata=mode=print:file=-",
                    "-an", "-f", "null", "-",
                ],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=12,
            )
            roi_text = (roi_res.stdout or "") + "\n" + (roi_res.stderr or "")
            roi_vals = [float(x) for x in re.findall(r"lavfi\.signalstats\.YAVG=([\d.]+)", roi_text)]
            if len(roi_vals) >= 25:
                buckets: list[list[float]] = [[], [], [], [], []]
                for idx, val in enumerate(roi_vals):
                    buckets[idx % 5].append(val)
                means = [(sum(b) / len(b)) if b else 0.0 for b in buckets]
                min_i = min(range(5), key=lambda k: means[k])
                others = sorted(means[k] for k in range(5) if k != min_i)
                med_other = 0.5 * (others[1] + others[2]) if len(others) >= 4 else 0.0
                if med_other > 0.05:
                    roi_mod5_ratio = round(means[min_i] / med_other, 4)
                    roi_cycle5_dip = roi_mod5_ratio < 0.72
        except Exception:
            pass

        return {
            "static_delta": static_delta,
            "luma_entropy": luma_entropy,
            "near_dup_ratio": dup_ratio,
            "roi_mod5_ratio": roi_mod5_ratio,
            "roi_cycle5_dip": roi_cycle5_dip,
            "has_b_frames": has_b_frames,
            "b_frame_count": b_frame_count,
            "sampled_frames": sampled_frames,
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
    if nf >= -36.5 and hi14 >= -50.0:
        return True
    if nf >= -35.0:
        return True
    if hi17 > -62.0 and (hi14 - hi17) < 1.5:
        return True
    has_flat_hf = (hi14 > low - 2.5) or ((low - hi17) < 2.5) or (hi14 >= -43.5)
    if nf >= -41.5 and rms < -29.5 and (rms - nf) < 5.5 and has_flat_hf:
        return True
    return False


def _score_audio_audit_violations(aud: dict, suppress_hf_hiss: bool = False) -> int:
    ms_gap = float(aud.get("mid_side_gap", 10.0))
    sc = 0
    if aud["silence_cnt"] > 0:
        sc += 24
    if aud["nf"] <= -54.5:
        sc += 18
    elif _is_synthetic_hiss_audit(aud, False):
        sc += 22
    if aud["nf"] > -40.5:
        sc += 12
    if aud["hi17"] > -62.0 and (aud["hi14"] - aud["hi17"]) < 1.5:
        sc += 16
    if suppress_hf_hiss and aud["low"] < -56.0:
        sc += 10
    if not (1.5 <= ms_gap <= 26.5):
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
    pink_scale = max(0.0, init_pink_scale)
    air_scale = max(0.0, init_air_scale)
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
                st = humanize_voice_wav(hum_raw_wav, hum_proc_wav, int(job_profile.get("seed_air", 123456)), enable_air=False)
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

            synth_hiss = _is_synthetic_hiss_audit(audit, False)
            hf_slope_ok = (audit["hi17"] <= -62.0) or (audit["hi14"] >= audit["hi17"] + 1.5)
            nf_ok = (-53.8 <= audit["nf"] <= -40.5) and (not synth_hiss)
            low_ok = (not suppress_hf_hiss) or (audit["low"] >= -56.0)
            sil_ok = audit["silence_cnt"] == 0
            ms_ok = 2.0 <= float(audit.get("mid_side_gap", 10.0)) <= 25.5

            if hf_slope_ok and nf_ok and low_ok and sil_ok and ms_ok:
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

            if not sil_ok or audit["nf"] < -53.8 or (suppress_hf_hiss and audit["low"] < -56.0 and audit["nf"] < -42.0):
                boost_f = 1.65 if audit["nf"] < -57.5 else 1.30
                pink_scale = min(1.50, max(0.35, pink_scale * boost_f))
            elif synth_hiss or audit["nf"] > -45.0:
                target_nf = -50.5
                drop_ratio = 10.0 ** ((target_nf - audit["nf"]) / 20.0)
                pink_scale = max(0.0, min(0.85, pink_scale * drop_ratio))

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
                            peak_headroom = max(0.0, (-0.4) - audio_max_db)
                            eff_nf = max(-75.0, cur_nf - 9.5) if (cur_nf > -45.5 and info["audio_silence_cnt"] == 0) else cur_nf
                            nf_headroom = max(0.0, (-44.0) - eff_nf) if eff_nf > -75.0 else 26.0
                            if -62.0 <= mean_db < -18.0:
                                raw_gain = min(26.0, -16.2 - mean_db + mono_bonus)
                                info["speech_gain_db"] = round(max(0.0, min(raw_gain, peak_headroom, nf_headroom)), 2)
                            elif -13.5 < mean_db <= -1.0:
                                info["speech_gain_db"] = round(max(-12.0, -15.5 - mean_db + mono_bonus), 2)
                            elif audio_max_db > -0.8:
                                info["speech_gain_db"] = round(max(-3.0, -1.2 - audio_max_db), 2)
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
    aac_bitrate: str = "192k",
) -> tuple[int, str, dict | None]:
    """
    3-Stage Streaming Pipe:
      ffmpeg (decode + ISP color/scale) -> C99 frame_humanizer (frame-by-frame de-ghost/de-dup,
      bidirectional MCFI, bilinear sub-pixel warp, PRNU/Bayer shot noise) -> ffmpeg libx264/aac
    """
    tracker.update(force=True, stage=stage, message=stage_label, percent=start_pct)

    pre_cmd = [
        FFMPEG_BIN, "-nostdin", "-hide_banner", "-loglevel", "error",
        "-threads", "1", "-i", input_path,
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
    eff_aac_br = str(aac_bitrate or "192k")
    if audio_input_path:
        enc_cmd.extend(["-i", audio_input_path, "-map", "0:v:0", "-map", "1:a:0", "-c:a", "aac", "-b:a", eff_aac_br, "-ar", "48000", "-cutoff", "22050"])
    elif audio_fc_fallback:
        enc_cmd.extend(["-i", input_path, "-filter_complex", audio_fc_fallback, "-map", "0:v:0", "-map", "[aout]", "-c:a", "aac", "-b:a", eff_aac_br, "-ar", "48000", "-cutoff", "22050"])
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


def _shift_chunk_offsets_in_place(buf: bytearray, delta: int) -> None:
    """Adjust all stco/co64 chunk offsets by -delta after resizing the leading ftyp box."""
    if delta == 0:
        return
    import struct
    container_types = {b"moov", b"trak", b"mdia", b"minf", b"stbl", b"edts", b"dinf"}

    def walk(start: int, end: int, depth: int) -> None:
        if depth > 7:
            return
        pos = start
        while pos + 8 <= end:
            sz = struct.unpack(">I", buf[pos:pos + 4])[0]
            tp = bytes(buf[pos + 4:pos + 8])
            hdr = 8
            if sz == 1 and pos + 16 <= end:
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
                    new_val = max(0, val - delta)
                    buf[off_pos:off_pos + 4] = struct.pack(">I", new_val)
            elif tp == b"co64" and pos + hdr + 8 <= pos + sz:
                cnt = struct.unpack(">I", buf[pos + hdr + 4:pos + hdr + 8])[0]
                for i in range(cnt):
                    off_pos = pos + hdr + 8 + i * 8
                    if off_pos + 8 > pos + sz:
                        break
                    val = struct.unpack(">Q", buf[off_pos:off_pos + 8])[0]
                    new_val = max(0, val - delta)
                    buf[off_pos:off_pos + 8] = struct.pack(">Q", new_val)
            elif tp in container_types:
                walk(pos + hdr, pos + sz, depth + 1)
            pos += sz

    walk(0, len(buf), 0)


def sanitize_binary_boxes_in_place(file_path: str, camera_profile: str = "apple") -> int:
    import struct
    sanitized_count = 0
    container_boxes = ("moov", "trak", "mdia", "minf", "stbl", "edts", "dinf")
    cam_key = str(camera_profile or "apple").lower()
    c_spec = _de_get_container_spec(cam_key)
    major_str = (str(c_spec.get("majorBrand", "mp42")) + "    ")[:4]
    major_b = major_str.encode("ascii", errors="ignore")
    try:
        minor_i = int(c_spec.get("minorVersion", "0") or 0)
    except Exception:
        minor_i = 0
    compat_str = str(c_spec.get("compatibleBrands", "mp42isom"))
    compat_tokens = [
        compat_str[i:i + 4].encode("ascii", errors="ignore").ljust(4, b" ")[:4]
        for i in range(0, len(compat_str) - (len(compat_str) % 4), 4)
        if len(compat_str[i:i + 4]) == 4
    ]
    if not compat_tokens:
        compat_tokens = [major_b, b"isom"]
    target_ftyp = (
        struct.pack(">I", 16 + len(compat_tokens) * 4)
        + b"ftyp"
        + major_b
        + struct.pack(">I", minor_i)
        + b"".join(compat_tokens)
    )

    seed_tag = f"{cam_key}:{os.path.basename(file_path)}".encode("utf-8")
    det_off = 3600 + (int.from_bytes(hashlib.sha256(seed_tag).digest()[:4], "big") % 39600)
    mac_epoch_ctime = int(time.time()) + 2082844800 - det_off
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

                    if box_type in ("mvhd", "tkhd", "mdhd") and offset + hdr + 12 <= offset + size:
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
            # Rewrite top-level ftyp atom to the canonical profile-exact signature (no FFmpeg iso2/avc1/mp41 residue)
            if len(data) >= 16 and data[4:8] == b"ftyp":
                orig_ftyp_sz = struct.unpack(">I", data[0:4])[0]
                if 16 <= orig_ftyp_sz <= len(data) and bytes(data[0:orig_ftyp_sz]) != target_ftyp:
                    delta = orig_ftyp_sz - len(target_ftyp)
                    data = bytearray(target_ftyp) + data[orig_ftyp_sz:]
                    if delta != 0:
                        _shift_chunk_offsets_in_place(data, delta)
                    sanitized_count += 1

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
    tuning_overrides: dict | None = None,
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
    prefer_mcfi_dedup = bool(
        isinstance(tuning_overrides, dict)
        and tuning_overrides.get("preferMcfiDedup", tuning_overrides.get("prefer_mcfi_dedup", False))
    )
    job_profile = generate_organic_job_profile(
        synthid_scramble=synthid_scramble,
        humanization_preset=humanization_preset,
        metrics=metrics,
        fingerprint=f"{os.path.basename(input_path)}:{vid_w}x{vid_h}:{duration_sec:.3f}",
        camera_profile=camera_profile,
        tuning_overrides=tuning_overrides,
    )
    use_upscale = upscale_1080p
    adaptive_plan = resolve_adaptive_cleaning_plan(
        metrics,
        job_profile,
        mode,
        synthid_scramble,
        humanization_preset,
        use_upscale,
        camera_profile=camera_profile,
        tuning_overrides=tuning_overrides,
    )

    target_w, target_h = _compute_target_dimensions(vid_w, vid_h, use_upscale)

    budget_mult = float(adaptive_plan.get("bit_budget_boost") or 1.0)
    if use_upscale:
        target_max_bps = max(5_500_000, min(8_000_000, int((src_bitrate or 4_500_000) * 1.35 * budget_mult)))
    else:
        target_max_bps = max(3_200_000, min(5_200_000, int((src_bitrate or 3_000_000) * 1.25 * budget_mult)))
    maxrate_k = f"{max(2000, target_max_bps // 1000)}k"
    bufsize_k = f"{max(4000, (target_max_bps * 2) // 1000)}k"

    c_spec = _de_get_container_spec(camera_profile)
    camera_brand = str(c_spec.get("majorBrand", "mp42"))
    v_handler = str(c_spec.get("videoHandler", "VideoHandler"))
    a_handler = str(c_spec.get("audioHandler", "SoundHandler"))
    if "core media" in v_handler.lower() and camera_brand.strip().lower() != "qt":
        v_handler = "VideoHandler"
    if "core media" in a_handler.lower() and camera_brand.strip().lower() != "qt":
        a_handler = "SoundHandler"
    v_timescale = str(int(job_profile.get("video_timescale", c_spec.get("videoTimescale", 90000))))
    aac_bitrate = str(job_profile.get("aac_bitrate", c_spec.get("aacBitrate", "192k")))
    lang_tag = str(c_spec.get("language") or ("und" if camera_profile == "neutral" else "eng"))

    plan_msg = (
        f"   -> [DECISION ENGINE {adaptive_plan.get('policy_version', 'v1')}] "
        f"Cam={camera_profile.upper()} Profil={adaptive_plan['archetype']}/{adaptive_plan['audio_route']} (conf={adaptive_plan.get('confidence', 0):.2f}) "
        f"| Y={metrics.get('avg_luma', 120)} Ent={metrics.get('entropy_y', 0.85)} TDiff={metrics.get('avg_temporal_diff', 1.5)} "
        f"| Refs={job_profile['refs']} TS={v_timescale} AAC={aac_bitrate} "
        f"| Warp=({job_profile['warp_ax']},{job_profile['warp_ay']})px Grain=({job_profile['noise_y']}/{job_profile['post_noise_y']}) "
        f"| RoomScale={adaptive_plan['base_pink_scale']:.2f} Exciter={adaptive_plan.get('enable_exciter', False)} Denoise={adaptive_plan['use_adaptive_denoise']}"
        f"{' | TuneMCFI=ON' if prefer_mcfi_dedup else ''}"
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
        extra_color_tail += "colorbalance=rs=0.006:gs=0.002:bs=-0.006,"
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

    cam_meta: list[str] = []
    encode_preset = "veryfast"
    b_adapt_mode = "1"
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
            f"ref={job_profile['refs']}:bframes={job_profile['bframes']}:b-adapt={b_adapt_mode}:b-pyramid=normal:rc-lookahead=15:weightp=1:"
            f"psy-rd={job_profile['psy_rd']}:aq-mode={job_profile['aq_mode']}:aq-strength={job_profile['aq_strength']}:"
            f"deblock={job_profile['deblock']}:trellis=0:me=hex:subme=5:no-dct-decimate=1:no-fast-pskip=1:deadzone-inter=3:deadzone-intra=3:pbratio=1.18:"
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
        post_fh_dyn_vf = ""
        if use_fh_pipe:
            trim_pre = f"trim=start={job_profile['trim_start']},setpts=PTS-STARTPTS," if (mode == "all_in_one" and duration_sec > 2.0) else ""
            curves_pre = (
                "curves=r='0/0 0.25/0.24 0.5/0.51 0.75/0.76 1/1':b='0/0 0.25/0.26 0.5/0.49 0.75/0.74 1/1',"
                if mode == "all_in_one"
                else "curves=all='0/0 0.24/0.232 0.52/0.528 0.78/0.790 1/1',"
            )
            static_balance = "colorbalance=rs=0.006:gs=0.002:bs=-0.006," if humanization_preset in ("warmth", "full_human") else ""
            # Keep time-varying brightness/hue jitter AFTER frame_humanizer so duplicate/pulldown detection sees clean un-jittered frames across all 4 camera profiles.
            pre_fh_vf = (
                f"{trim_pre}"
                "format=yuv420p,"
                f"colorchannelmixer=rr={job_profile['wb_r']}:rg=-0.005:rb=-0.002:gr=-0.003:gg={job_profile['wb_g']}:gb=-0.002:br=-0.002:bg=-0.003:bb={job_profile['wb_b']},"
                f"{curves_pre}"
                f"eq=contrast={job_profile['contrast']}:saturation={job_profile['saturation']}:gamma={job_profile['gamma']},"
                f"{static_balance}"
                f"scale={target_w}:{target_h}:flags=lanczos+accurate_rnd:in_color_matrix=auto:out_color_matrix=bt709:out_range=tv,"
                f"unsharp=luma_msize_x=3:luma_msize_y=3:luma_amount={min(0.09, max(0.07, job_profile.get('unsharp_luma', 0.08))):.2f}:chroma_msize_x=3:chroma_msize_y=3:chroma_amount={min(0.04, max(0.03, job_profile.get('unsharp_chroma', 0.03))):.2f},"
                f"cas=strength={min(0.12, max(0.08, float(job_profile['cas_strength']))):.2f},"
                "format=yuv420p"
            )
            dyn_parts = [
                f"eq=brightness='0.0016*sin(t*{job_profile['bri_f1']:.2f})+0.0010*cos(t*{job_profile['bri_f2']:.2f})':eval=frame"
            ]
            if synthid_scramble == "aggressive":
                dyn_parts.append(
                    f"hue=h='{job_profile['hue_amp1']}*sin(t*{job_profile['hue_f1']:.2f})+{job_profile['hue_amp2']}*cos(t*{job_profile['hue_f2']:.2f})'"
                )
            dyn_parts.append("setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,setsar=1")
            post_fh_dyn_vf = ",".join(dyn_parts)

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
                f"-> [PASS 1/2 • ALL-IN-ONE V12.5] Natural Smartphone Finish ({fps_mode_label}) + "
                f"Bilinear Micro-Warp & PRNU + Zero-Hiss Warm Room & Speech-Coupled Air (CRF {job_profile['crf']}, max {maxrate_k}, bf={job_profile['bframes']})..."
            )
            logs.append(aio_msg)
            tracker.push_log(aio_msg)

            aio_common_tail = [
                "-dn",
                "-sn",
                "-r", str(out_fps),
                "-fps_mode", "cfr",
                "-video_track_timescale", v_timescale,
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
                        "-b:a", aac_bitrate,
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
                        "-b:a", aac_bitrate,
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
            is_plastic_clip = bool(adaptive_plan.get("is_plastic"))
            fh_grain_amp = max(1.45, min(2.65, 0.62 * float(job_profile.get("post_noise_y", 3)) + (0.28 if is_plastic_clip else 0.0)))
            fh_warp_x = abs(float(job_profile.get("warp_ax", 2.4))) * (0.0 if synthid_scramble == "off" else 0.78)
            fh_warp_y = abs(float(job_profile.get("warp_ay", 2.0))) * (0.0 if synthid_scramble == "off" else 0.78)
            fh_in_fps = (src_fps if src_fps >= 8.0 else 30.0) / float(eff_speed_pts or 1.0)
            fh_enc_tail = [
                "-vf", post_fh_dyn_vf or "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,setsar=1",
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
                        stage_label="Pass 1/2 V12.5: Natural Finish + PRNU + Clean Audio",
                        start_pct=10, end_pct=80, expected_duration=expected_out_dur, expected_frames=expected_frames, prefix="ffmpeg-all-in-one",
                        aac_bitrate=aac_bitrate,
                    )
                else:
                    rc_aio, err_aio = run_ffmpeg_streaming(
                        build_aio_cmd(True),
                        tracker,
                        stage="pass1_reencode",
                        stage_label="Pass 1/2 Encode V12.5: Warp + 30fps + Clean Audio",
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
                    fh_enc_vonly = [
                        "-vf", "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,setsar=1",
                        *aio_common_tail,
                        "-brand", camera_brand,
                        "-fflags", "+genpts+bitexact",
                        "-flags:v", "+bitexact",
                        "-flags:a", "+bitexact",
                        "-shortest",
                    ]
                    rc_aio, err_aio, fh_stats_final = run_frame_humanized_pipe_encode(
                        effective_input_path, fh_bin, pre_fh_vf, target_w, target_h, fh_in_fps, out_fps,
                        fh_warp_x, fh_warp_y, fh_grain_amp, int(job_profile["seed_v_post"]),
                        None, None, fh_enc_vonly, pass1_path, tracker,
                        stage="pass1_reencode",
                        stage_label="Pass 1/2 V12.5: Natural Finish Video-Only",
                        start_pct=10, end_pct=80, expected_duration=expected_out_dur, expected_frames=expected_frames, prefix="ffmpeg-all-in-one-v",
                        aac_bitrate=aac_bitrate,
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
                f"+ AAC {aac_bitrate} Downward-Air & Harmonic BWE selesai — melanjutkan Pass 2 Zero-SEI Remuxing..."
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
                            "-b:a", aac_bitrate,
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
                            "-b:a", aac_bitrate,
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
                        "-video_track_timescale", v_timescale,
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
                is_plastic_safe = bool(adaptive_plan.get("is_plastic"))
                fh_grain_safe = max(1.45, min(2.65, 0.62 * float(job_profile.get("post_noise_y", 3)) + (0.28 if is_plastic_safe else 0.0)))
                fh_warp_sx = abs(float(job_profile.get("warp_ax", 2.2))) * (0.0 if synthid_scramble == "off" else 0.78)
                fh_warp_sy = abs(float(job_profile.get("warp_ay", 1.9))) * (0.0 if synthid_scramble == "off" else 0.78)
                fh_in_fps_safe = src_fps if src_fps >= 8.0 else 30.0
                safe_enc_tail = [
                    "-vf", post_fh_dyn_vf or "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,setsar=1",
                    "-r", str(out_fps), "-fps_mode", "cfr", "-video_track_timescale", v_timescale,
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
                            aac_bitrate=aac_bitrate,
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
                            aac_bitrate=aac_bitrate,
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
                    "-threads", CLOUD_ENC_THREADS,
                    "-i", effective_input_path,
                    "-map", "0:V:0",
                ]
                if has_audio:
                    pass1_kf_cmd.extend(["-map", "0:a:0?", "-c:a", "copy"])
                else:
                    pass1_kf_cmd.append("-an")
                pass1_kf_cmd.extend([
                    "-map", "-0:d",
                    "-map", "-0:s",
                    "-map", "-0:t",
                    "-dn",
                    "-sn",
                    "-video_track_timescale", v_timescale,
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
                "-metadata:s:v:0", f"language={lang_tag}",
            ])
            if has_audio:
                pass2_cmd.extend([
                    "-metadata:s:a:0", f"handler_name={a_handler}",
                    "-metadata:s:a:0", f"language={lang_tag}",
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
        sanitized_boxes = sanitize_binary_boxes_in_place(output_path, camera_profile=camera_profile)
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
                dup_heal_thresh = 0.055 if prefer_mcfi_dedup else 0.09

                def _visual_violation_score(va: dict) -> int:
                    sc = 0
                    sd = float(va.get("static_delta", -1.0))
                    if 0.0 <= sd < 0.35:
                        sc += 25
                    elif 0.0 <= sd < 0.42:
                        sc += 15
                    if float(va.get("luma_entropy", 0.85)) < 0.74:
                        sc += 15
                    if float(va.get("near_dup_ratio", 0.0)) >= dup_heal_thresh or bool(va.get("roi_cycle5_dip", False)):
                        sc += 20
                    hb = int(va.get("has_b_frames", 0) or 0)
                    bc = int(va.get("b_frame_count", 0) or 0)
                    sf = int(va.get("sampled_frames", 0) or 0)
                    if hb <= 0 or (sf >= 8 and bc == 0):
                        sc += 35
                    return sc

                if _visual_violation_score(vis_audit) >= 15:
                    heal_v_mp4 = os.path.join(temp_dir, "final_v_heal.mp4")
                    heal_ny = max(3, min(5, int(job_profile["post_noise_y"]) + 1))
                    heal_nc = 1
                    heal_bframes = max(3, int(job_profile.get("bframes", 3)))
                    heal_aq = max(float(job_profile.get("aq_strength", 1.15)), 1.18)
                    heal_x264 = (
                        f"ref={job_profile['refs']}:bframes={heal_bframes}:b-adapt=1:b-pyramid=normal:rc-lookahead=15:weightp=1:"
                        f"psy-rd={job_profile.get('psy_rd', '1.20,0.20')}:aq-mode=3:aq-strength={heal_aq:.2f}:deblock=-1,-1:trellis=0:me=hex:subme=5:"
                        "no-dct-decimate=1:no-fast-pskip=1:deadzone-inter=3:deadzone-intra=3:pbratio=1.18:"
                        f"nal-hrd=none:force-cfr=1:open-gop=0:scenecut=40:keyint={job_profile['keyint']}:min-keyint={job_profile['min_keyint']}"
                    )
                    needs_dedup_heal = float(vis_audit.get("near_dup_ratio", 0.0)) >= dup_heal_thresh or bool(vis_audit.get("roi_cycle5_dip", False))
                    hv_rc = 1
                    if needs_dedup_heal and fh_bin and (target_w or vid_w) >= 64 and (target_h or vid_h) >= 64:
                        hw_w = target_w or vid_w
                        hw_h = target_h or vid_h
                        heal_enc_tail = [
                            "-vf", "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,setsar=1",
                            "-r", str(out_fps), "-fps_mode", "cfr", "-video_track_timescale", v_timescale,
                            "-c:v", "libx264", "-preset", encode_preset, "-threads", CLOUD_ENC_THREADS,
                            "-profile:v", "high", "-level", "4.1", "-crf", "20",
                            "-maxrate", maxrate_k, "-bufsize", bufsize_k, "-bf", str(heal_bframes),
                            "-pix_fmt", "yuv420p", *keyframe_flags, "-x264-params", heal_x264,
                            "-bsf:v", "filter_units=remove_types=6",
                            "-map_metadata", "-1", "-map_metadata:g", "-1", "-map_metadata:s:v", "-1", "-map_metadata:s:a", "-1",
                            "-map_chapters", "-1", "-write_tmcd", "0",
                            "-metadata:s:v:0", f"handler_name={v_handler}", "-metadata:s:v:0", f"language={lang_tag}",
                            *(["-metadata:s:a:0", f"handler_name={a_handler}", "-metadata:s:a:0", f"language={lang_tag}"] if has_audio else []),
                            "-brand", camera_brand, "-fflags", "+genpts+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact",
                            "-movflags", movflags_str, "-shortest",
                        ]
                        heal_aud_wav = os.path.join(temp_dir, "final_v_heal_aud.wav")
                        heal_aud_in = None
                        if has_audio:
                            ex_rc = subprocess.run(
                                [FFMPEG_BIN, "-nostdin", "-y", "-i", output_path, "-map", "0:a:0", "-vn", "-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2", heal_aud_wav],
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=30,
                            ).returncode
                            if ex_rc == 0 and os.path.isfile(heal_aud_wav) and os.path.getsize(heal_aud_wav) > 4096:
                                heal_aud_in = heal_aud_wav
                        hv_rc, _hv_err, _hv_st = run_frame_humanized_pipe_encode(
                            output_path, fh_bin, "format=yuv420p", hw_w, hw_h, float(out_fps), out_fps,
                            1.4, 1.2, max(1.65, min(2.6, 0.58 * heal_ny)), int(job_profile["seed_v_post"]) + 97,
                            heal_aud_in, None, heal_enc_tail, heal_v_mp4, tracker,
                            stage="binary_sanitize", stage_label="Auto-Heal MCFI: Hapus Duplikat Cadence",
                            start_pct=95, end_pct=96, expected_duration=expected_out_dur, expected_frames=expected_frames, prefix="ffmpeg-heal-mcfi",
                            aac_bitrate=aac_bitrate,
                        )
                        if os.path.isfile(heal_aud_wav):
                            try:
                                os.unlink(heal_aud_wav)
                            except Exception:
                                pass
                    else:
                        heal_v_vf = (
                            f"fps={out_fps},"
                            f"noise=c0s={heal_ny}:c1s={heal_nc}:c2s={heal_nc}:allf=t:all_seed={int(job_profile['seed_v_post']) + 71},"
                            "setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv,setsar=1"
                        )
                        hv_cmd = [
                            FFMPEG_BIN, "-nostdin", "-y", "-threads", CLOUD_ENC_THREADS, "-i", output_path,
                            "-vf", heal_v_vf, "-r", str(out_fps), "-fps_mode", "cfr", "-video_track_timescale", v_timescale,
                            "-c:v", "libx264", "-preset", encode_preset, "-threads", CLOUD_ENC_THREADS,
                            "-profile:v", "high", "-level", "4.1", "-crf", "20",
                            "-maxrate", maxrate_k, "-bufsize", bufsize_k, "-bf", str(heal_bframes),
                            "-pix_fmt", "yuv420p", *keyframe_flags, "-x264-params", heal_x264,
                            "-bsf:v", "filter_units=remove_types=6",
                            *(["-c:a", "copy"] if has_audio else ["-an"]),
                            "-map_metadata", "-1", "-map_metadata:g", "-1", "-map_metadata:s:v", "-1", "-map_metadata:s:a", "-1",
                            "-map_chapters", "-1", "-write_tmcd", "0",
                            "-metadata:s:v:0", f"handler_name={v_handler}", "-metadata:s:v:0", f"language={lang_tag}",
                            *(["-metadata:s:a:0", f"handler_name={a_handler}", "-metadata:s:a:0", f"language={lang_tag}"] if has_audio else []),
                            "-brand", camera_brand, "-fflags", "+genpts+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact",
                            "-movflags", movflags_str, "-shortest", heal_v_mp4,
                        ]
                        hv_rc = subprocess.run(hv_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=180).returncode
                    if hv_rc == 0 and os.path.isfile(heal_v_mp4) and os.path.getsize(heal_v_mp4) > 16384:
                        sanitize_binary_boxes_in_place(heal_v_mp4, camera_profile=camera_profile)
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
                                f"✓ [AUTO-HEAL VISUAL CMOS] {'De-dup MCFI + ' if needs_dedup_heal else ''}Grain & B-frame GOP diperkuat "
                                f"(StaticDelta={vis_audit['static_delta']:.3f}, Entropy={vis_audit['luma_entropy']:.3f}, "
                                f"Dup={vis_audit['near_dup_ratio']:.3f}, Mod5={vis_audit.get('roi_mod5_ratio', 1.0):.3f}, B={vis_audit.get('b_frame_count', 0)}/{vis_audit.get('sampled_frames', 0)})."
                            )
                            logs.append(vheal_msg)
                            tracker.push_log(vheal_msg, force=False)
                vis_sum = (
                    f"✓ [FINAL VISUAL AUDIT] StaticDelta={vis_audit['static_delta']:.3f} | "
                    f"Entropy={vis_audit['luma_entropy']:.3f} | NearDup={vis_audit['near_dup_ratio']:.3f} | "
                    f"BFrames={vis_audit.get('b_frame_count', 0)}/{vis_audit.get('sampled_frames', 0)} (has_b={vis_audit.get('has_b_frames', 0)})"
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
                        h_cmd = [
                            FFMPEG_BIN, "-nostdin", "-y", "-i", output_path, "-i", heal_wav,
                            "-map", "0:V:0", "-map", "1:a:0",
                            "-c:v", "copy", "-bsf:v", "filter_units=remove_types=6",
                            "-c:a", "aac", "-b:a", aac_bitrate, "-ar", "48000", "-cutoff", "22050",
                            "-map_metadata", "-1", "-map_metadata:g", "-1", "-map_metadata:s:v", "-1", "-map_metadata:s:a", "-1",
                            "-map_chapters", "-1", "-write_tmcd", "0",
                            "-metadata:s:v:0", f"handler_name={v_handler}", "-metadata:s:v:0", f"language={lang_tag}",
                            "-metadata:s:a:0", f"handler_name={a_handler}", "-metadata:s:a:0", f"language={lang_tag}",
                            "-brand", camera_brand, "-fflags", "+bitexact", "-flags:v", "+bitexact", "-flags:a", "+bitexact",
                            "-movflags", movflags_str, "-shortest", heal_mp4,
                        ]
                        h_rc = subprocess.run(h_cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=60).returncode
                        if h_rc == 0 and os.path.isfile(heal_mp4) and os.path.getsize(heal_mp4) > 16384:
                            sanitize_binary_boxes_in_place(heal_mp4, camera_profile=camera_profile)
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
            "camera_profile": camera_profile,
            "video_timescale": int(v_timescale),
            "aac_bitrate": aac_bitrate,
            "refs": int(job_profile.get("refs", 3)),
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
            "avg_luma": float(metrics.get("avg_luma") if metrics.get("avg_luma") is not None else 120.0),
            "entropy_y": float(metrics.get("entropy_y") if metrics.get("entropy_y") is not None else 0.85),
            "avg_temporal_diff": float(metrics.get("avg_temporal_diff") if metrics.get("avg_temporal_diff") is not None else 1.5),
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
            "decision_plan": {
                "policy_version": adaptive_plan.get("policy_version"),
                "calibration_mode": adaptive_plan.get("calibration_mode"),
                "empirical_benchmark_run": adaptive_plan.get("empirical_benchmark_run"),
                "archetype": adaptive_plan.get("archetype"),
                "audio_route": adaptive_plan.get("audio_route"),
                "cadence_risk": adaptive_plan.get("cadence_risk"),
                "matched_reference": adaptive_plan.get("matched_reference"),
                "curve_outputs": adaptive_plan.get("curve_outputs"),
                "confidence": adaptive_plan.get("confidence"),
                "reasons": adaptive_plan.get("reasons", []),
            },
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
    parser.add_argument("--tuning-json", default=None, help="Optional bounded JSON tuning deltas from Layer-2 learning store")

    args = parser.parse_args()
    parsed_tuning = None
    if args.tuning_json:
        try:
            cand = json.loads(args.tuning_json)
            if isinstance(cand, dict):
                parsed_tuning = cand
        except Exception:
            parsed_tuning = None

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
            tuning_overrides=parsed_tuning,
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
