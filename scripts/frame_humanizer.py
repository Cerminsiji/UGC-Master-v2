#!/usr/bin/env python3
"""
MetaCleaner Frame-by-Frame De-Ghost, De-Duplicate & Sensor CMOS Humanizer loader.
Uses the prebuilt native binary at scripts/bin/frame_humanizer compiled from
scripts/native/frame_humanizer.c during image/app build (zero runtime gcc).
"""

import os
import json
import shutil
import subprocess

_SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
_PREBUILT_BIN = os.path.join(_SCRIPT_DIR, "bin", "frame_humanizer")
_NATIVE_SRC = os.path.join(_SCRIPT_DIR, "native", "frame_humanizer.c")


def ensure_frame_humanizer_binary() -> str | None:
    if os.path.isfile(_PREBUILT_BIN):
        if not os.access(_PREBUILT_BIN, os.X_OK):
            try:
                os.chmod(_PREBUILT_BIN, 0o755)
            except OSError:
                pass
        if os.access(_PREBUILT_BIN, os.X_OK):
            return _PREBUILT_BIN
        # Read-only container fallback: copy prebuilt binary to writable tmp dir with +x
        try:
            import tempfile
            tmp_bin = os.path.join(tempfile.gettempdir(), "mc_frame_humanizer_bin")
            if not os.path.isfile(tmp_bin) or os.path.getsize(tmp_bin) != os.path.getsize(_PREBUILT_BIN):
                shutil.copyfile(_PREBUILT_BIN, tmp_bin)
            os.chmod(tmp_bin, 0o755)
            if os.access(tmp_bin, os.X_OK):
                return tmp_bin
        except Exception:
            pass
    # Optional opt-in dev fallback only (disabled by default in production/read-only containers)
    if os.environ.get("MC_ALLOW_RUNTIME_CC") != "1":
        return None
    gcc = shutil.which("gcc")
    if not gcc or not os.path.isfile(_NATIVE_SRC):
        return None
    try:
        out_bin = "/tmp/mc_frame_humanizer_dev"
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


if __name__ == "__main__":
    bp = ensure_frame_humanizer_binary()
    print(json.dumps({"ok": bool(bp), "binary": bp, "prebuilt": bp == _PREBUILT_BIN}))
