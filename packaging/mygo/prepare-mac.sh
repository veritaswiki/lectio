#!/usr/bin/env bash
# 下载并校验 macOS arm64 桌面运行时：
#   - Node 22.22.0（与开发机主版本一致）
#   - python-build-standalone CPython 3.12.16
#   - rwkv_srs 0.1.1 macOS arm64 wheel
#
# 产物落在 MAC_CACHE（默认 /tmp/symbiote-mac-build），
# build.sh --mac 会从这里取文件，不会把 200MB 运行时提交进 Git。
set -euo pipefail

MAC_CACHE="${MAC_CACHE:-/tmp/symbiote-mac-build}"
NODE_VERSION="${NODE_VERSION:-v22.22.0}"
PY_VERSION="${PY_VERSION:-3.12.16}"
PY_TAG="${PY_TAG:-20261110}"
RWKV_VERSION="${RWKV_VERSION:-0.1.1}"

mkdir -p "$MAC_CACHE"
cd "$MAC_CACHE"

fetch() {
  local url="$1" out="$2"
  if [[ -s "$out" ]]; then
    echo "已存在：$out"
    return
  fi
  echo "下载：$url"
  curl -fL --retry 3 --retry-delay 2 -o "$out.part" "$url"
  mv "$out.part" "$out"
}

NODE_ARCHIVE="node-${NODE_VERSION}-darwin-arm64.tar.gz"
fetch "https://nodejs.org/dist/${NODE_VERSION}/${NODE_ARCHIVE}" "$NODE_ARCHIVE"
if [[ ! -d "node-${NODE_VERSION}-darwin-arm64" ]]; then
  tar -xzf "$NODE_ARCHIVE"
fi

PY_ARCHIVE="cpython-${PY_VERSION}+${PY_TAG}-aarch64-apple-darwin-install_only.tar.gz"
fetch "https://github.com/astral-sh/python-build-standalone/releases/download/${PY_TAG}/${PY_ARCHIVE}" "$PY_ARCHIVE"
if [[ ! -x python/bin/python3.12 ]]; then
  tar -xzf "$PY_ARCHIVE"
fi

WHEEL="rwkv_srs-${RWKV_VERSION}-cp39-abi3-macosx_11_0_arm64.whl"
fetch "https://github.com/zaguk/rwkv-srs/releases/download/v${RWKV_VERSION}/${WHEEL}" "$WHEEL"
fetch "https://github.com/zaguk/rwkv-srs/releases/download/v${RWKV_VERSION}/${WHEEL}.sha256" "$WHEEL.sha256"

expected="$(awk '{print $1}' "$WHEEL.sha256")"
actual="$(sha256sum "$WHEEL" | awk '{print $1}')"
if [[ "$expected" != "$actual" ]]; then
  echo "rwkv_srs wheel 校验失败：expected=$expected actual=$actual" >&2
  exit 1
fi

if [[ ! -d pyextract2/rwkv_srs ]]; then
  mkdir -p pyextract2
  python3 -m zipfile -e "$WHEEL" pyextract2
fi

test -x "node-${NODE_VERSION}-darwin-arm64/bin/node"
test -x python/bin/python3.12
test -s pyextract2/rwkv_srs/_native.abi3.so

echo "macOS 运行时就绪：$MAC_CACHE"
file "node-${NODE_VERSION}-darwin-arm64/bin/node" python/bin/python3.12 pyextract2/rwkv_srs/_native.abi3.so
