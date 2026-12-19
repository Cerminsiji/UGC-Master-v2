#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NATIVE_DIR="${ROOT_DIR}/scripts/native"
BIN_DIR="${ROOT_DIR}/scripts/bin"

mkdir -p "${BIN_DIR}"

CC="${CC:-$(command -v gcc || command -v cc || true)}"
if [[ -z "${CC}" ]]; then
  echo "[build-native] ERROR: no C compiler (gcc/cc) found in PATH." >&2
  exit 1
fi

echo "[build-native] Compiling frame_humanizer..."
"${CC}" -O3 -std=c99 -Wall -Wextra -Wno-unused-result "${NATIVE_DIR}/frame_humanizer.c" -lm -o "${BIN_DIR}/frame_humanizer"
chmod 755 "${BIN_DIR}/frame_humanizer"

echo "[build-native] Compiling voice_humanizer..."
"${CC}" -O3 -std=c99 -Wall -Wextra -Wno-unused-result "${NATIVE_DIR}/voice_humanizer.c" -lm -o "${BIN_DIR}/voice_humanizer"
chmod 755 "${BIN_DIR}/voice_humanizer"

echo "[build-native] Done:"
ls -lh "${BIN_DIR}/frame_humanizer" "${BIN_DIR}/voice_humanizer"
