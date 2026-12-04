#!/usr/bin/env bash
# Download and SHA-256 verify self-contained desktop runtimes for any supported MyGo target:
#   - Node.js v22.22.0
#   - python-build-standalone CPython 3.12.16+20261110 (install_only)
#   - rwkv_srs 0.1.1 ABI3 native wheel
#
# Usage:
#   packaging/mygo/prepare-runtime.sh <darwin-arm64|darwin-amd64|linux-amd64|windows-amd64>
set -euo pipefail

TARGET="${1:-darwin-arm64}"
NODE_VERSION="${NODE_VERSION:-v22.22.0}"
PY_VERSION="${PY_VERSION:-3.12.16}"
PY_TAG="${PY_TAG:-20261110}"
RWKV_VERSION="${RWKV_VERSION:-0.1.1}"
CACHE_ROOT="${RUNTIME_CACHE_ROOT:-/tmp/lectio-runtime-cache}"
CACHE_DIR="${CACHE_ROOT}/${TARGET}"

case "$TARGET" in
  darwin-arm64)
    NODE_ARCHIVE="node-${NODE_VERSION}-darwin-arm64.tar.gz"
    NODE_DIR="node-${NODE_VERSION}-darwin-arm64"
    PY_ARCHIVE="cpython-${PY_VERSION}+${PY_TAG}-aarch64-apple-darwin-install_only.tar.gz"
    WHEEL="rwkv_srs-${RWKV_VERSION}-cp39-abi3-macosx_11_0_arm64.whl"
    ;;
  darwin-amd64)
    NODE_ARCHIVE="node-${NODE_VERSION}-darwin-x64.tar.gz"
    NODE_DIR="node-${NODE_VERSION}-darwin-x64"
    PY_ARCHIVE="cpython-${PY_VERSION}+${PY_TAG}-x86_64-apple-darwin-install_only.tar.gz"
    WHEEL="rwkv_srs-${RWKV_VERSION}-cp39-abi3-macosx_10_12_x86_64.whl"
    ;;
  linux-amd64)
    NODE_ARCHIVE="node-${NODE_VERSION}-linux-x64.tar.xz"
    NODE_DIR="node-${NODE_VERSION}-linux-x64"
    PY_ARCHIVE="cpython-${PY_VERSION}+${PY_TAG}-x86_64-unknown-linux-gnu-install_only.tar.gz"
    WHEEL="rwkv_srs-${RWKV_VERSION}-cp39-abi3-manylinux_2_38_x86_64.whl"
    ;;
  windows-amd64)
    NODE_ARCHIVE="node-${NODE_VERSION}-win-x64.zip"
    NODE_DIR="node-${NODE_VERSION}-win-x64"
    PY_ARCHIVE="cpython-${PY_VERSION}+${PY_TAG}-x86_64-pc-windows-msvc-install_only.tar.gz"
    WHEEL="rwkv_srs-${RWKV_VERSION}-cp39-abi3-win_amd64.whl"
    ;;
  *)
    echo "Unsupported target: $TARGET (expected darwin-arm64|darwin-amd64|linux-amd64|windows-amd64)" >&2
    exit 1
    ;;
esac

mkdir -p "$CACHE_DIR"
cd "$CACHE_DIR"

fetch() {
  local url="$1" out="$2"
  if [[ -s "$out" ]]; then
    echo "Cached: $out"
    return
  fi
  echo "Downloading: $url"
  curl -fL --retry 3 --retry-delay 2 -o "$out.part" "$url"
  mv "$out.part" "$out"
}

fetch "https://nodejs.org/dist/${NODE_VERSION}/${NODE_ARCHIVE}" "$NODE_ARCHIVE"
if [[ ! -d "$NODE_DIR" ]]; then
  case "$NODE_ARCHIVE" in
    *.tar.gz) tar -xzf "$NODE_ARCHIVE" ;;
    *.tar.xz) tar -xJf "$NODE_ARCHIVE" ;;
    *.zip)    python3 -m zipfile -e "$NODE_ARCHIVE" . ;;
  esac
fi

fetch "https://github.com/astral-sh/python-build-standalone/releases/download/${PY_TAG}/${PY_ARCHIVE}" "$PY_ARCHIVE"
if [[ ! -d "python" ]]; then
  tar -xzf "$PY_ARCHIVE"
fi

fetch "https://github.com/zaguk/rwkv-srs/releases/download/v${RWKV_VERSION}/${WHEEL}" "$WHEEL"
fetch "https://github.com/zaguk/rwkv-srs/releases/download/v${RWKV_VERSION}/${WHEEL}.sha256" "$WHEEL.sha256"

expected="$(awk '{print $1}' "$WHEEL.sha256")"
actual="$(sha256sum "$WHEEL" | awk '{print $1}')"
if [[ "$expected" != "$actual" ]]; then
  echo "rwkv_srs wheel SHA-256 mismatch: expected=$expected actual=$actual" >&2
  exit 1
fi

if [[ ! -d "wheel_extract/rwkv_srs" ]]; then
  mkdir -p wheel_extract
  python3 -m zipfile -e "$WHEEL" wheel_extract
fi

if [[ "$TARGET" == "windows-amd64" ]]; then
  test -s "${NODE_DIR}/node.exe"
  test -s "python/python.exe"
  ls wheel_extract/rwkv_srs/_native*.pyd >/dev/null
  echo "Runtime ready ($TARGET): $CACHE_DIR"
  file "${NODE_DIR}/node.exe" python/python.exe wheel_extract/rwkv_srs/_native*.pyd
else
  test -x "${NODE_DIR}/bin/node"
  test -x "python/bin/python3.12"
  test -s "wheel_extract/rwkv_srs/_native.abi3.so"
  echo "Runtime ready ($TARGET): $CACHE_DIR"
  file "${NODE_DIR}/bin/node" python/bin/python3.12 wheel_extract/rwkv_srs/_native.abi3.so
fi
