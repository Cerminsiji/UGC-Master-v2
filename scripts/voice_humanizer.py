#!/usr/bin/env python3
"""
MetaCleaner Voice Humanizer loader.
Uses the prebuilt native binary at scripts/bin/voice_humanizer compiled from
scripts/native/voice_humanizer.c during image/app build (zero runtime gcc).
Synthetic white-noise HF air is DISABLED by default (enable_air=False) to prevent audible hiss.
"""

import os
import sys
import json
import shutil
import hashlib
import subprocess

_SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
_PREBUILT_BIN = os.path.join(_SCRIPT_DIR, "bin", "voice_humanizer")
_NATIVE_SRC = os.path.join(_SCRIPT_DIR, "native", "voice_humanizer.c")


def _get_voice_dsp_binary() -> str | None:
    if os.path.isfile(_PREBUILT_BIN):
        if not os.access(_PREBUILT_BIN, os.X_OK):
            try:
                os.chmod(_PREBUILT_BIN, 0o755)
            except OSError:
                pass
        if os.access(_PREBUILT_BIN, os.X_OK):
            return _PREBUILT_BIN
        try:
            import tempfile
            tmp_bin = os.path.join(tempfile.gettempdir(), "mc_voice_humanizer_bin")
            if not os.path.isfile(tmp_bin) or os.path.getsize(tmp_bin) != os.path.getsize(_PREBUILT_BIN):
                shutil.copyfile(_PREBUILT_BIN, tmp_bin)
            os.chmod(tmp_bin, 0o755)
            if os.access(tmp_bin, os.X_OK):
                return tmp_bin
        except Exception:
            pass
    if os.environ.get("MC_ALLOW_RUNTIME_CC") != "1":
        return None
    gcc = shutil.which("gcc")
    if not gcc or not os.path.isfile(_NATIVE_SRC):
        return None
    try:
        out_bin = "/tmp/mc_voice_dsp_dev"
        res = subprocess.run(
            [gcc, "-O3", "-std=c99", _NATIVE_SRC, "-lm", "-o", out_bin],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=25,
        )
        if res.returncode == 0 and os.path.isfile(out_bin):
            os.chmod(out_bin, 0o755)
            return out_bin
    except Exception:
        pass
    return None


def _derive_deterministic_seed(in_wav: str) -> int:
    try:
        st = os.stat(in_wav)
        key = f"{os.path.basename(in_wav)}:{st.st_size}"
    except Exception:
        key = os.path.basename(in_wav)
    return (int(hashlib.sha256(key.encode("utf-8")).hexdigest()[:8], 16) % 899999999) + 100000


def humanize_voice_wav(
    in_wav: str,
    out_wav: str,
    seed: int = 0,
    enable_air: bool = False,
) -> dict:
    if seed <= 0:
        seed = _derive_deterministic_seed(in_wav)
    bin_path = _get_voice_dsp_binary()
    if not bin_path:
        return {"ok": False, "error": "prebuilt_binary_missing", "expected": _PREBUILT_BIN}
    try:
        res = subprocess.run(
            [bin_path, in_wav, out_wav, str(seed), "1" if enable_air else "0"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            timeout=30,
        )
        if res.returncode == 0 and os.path.isfile(out_wav) and os.path.getsize(out_wav) > 4096:
            try:
                return json.loads(res.stdout.strip())
            except Exception:
                return {"ok": True, "engine": "c_lpc_lsf_intonation_prebuilt"}
        return {"ok": False, "error": res.stderr.strip()[:200] or f"exit_{res.returncode}"}
    except Exception as exc:
        return {"ok": False, "error": str(exc)[:200]}


if __name__ == "__main__":
    if len(sys.argv) < 3:
        print(json.dumps({"ok": False, "error": "Usage: voice_humanizer.py <in.wav> <out.wav> [seed] [enable_air]"}))
        sys.exit(1)
    in_p = sys.argv[1]
    out_p = sys.argv[2]
    sd = int(sys.argv[3]) if len(sys.argv) >= 4 else 0
    air = (sys.argv[4] == "1") if len(sys.argv) >= 5 else False
    stats = humanize_voice_wav(in_p, out_p, sd, enable_air=air)
    print(json.dumps(stats))
    sys.exit(0 if stats.get("ok") else 1)
