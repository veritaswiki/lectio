#!/usr/bin/env bash
# 构建 Lectio 桌面包（MyGo 壳 + 随包 Node 22 / CPython 3.12 / rwkv_srs / RWKV-7 权重）。
#
# 用法：
#   packaging/mygo/build.sh                                # 仅组装当前平台资源并 go build
#   packaging/mygo/build.sh --package                      # 当前 Linux 平台 mygo build (.deb/.rpm/.tar.gz)
#   packaging/mygo/build.sh --mac                          # 等价 --target darwin-arm64
#   packaging/mygo/build.sh --target darwin-arm64          # macOS Apple Silicon (.app)
#   packaging/mygo/build.sh --target darwin-amd64          # macOS Intel (.app)
#   packaging/mygo/build.sh --target linux-amd64           # Linux x86_64 (.deb/.rpm/.tar.gz)
#   packaging/mygo/build.sh --target windows-amd64         # Windows x86_64 (Lectio.exe + resources)
#
# 约束：不读取、不写入真实数据目录；仅将构建产物复制到 packaging/mygo/resources/（已 gitignore）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HERE="$ROOT/packaging/mygo"
RES="$HERE/resources"
DEFAULT_GO="${HOME}/.local/toolchains/go/bin/go"
[[ -x "$DEFAULT_GO" ]] || DEFAULT_GO="$(command -v go || echo go)"
GO="${GO:-$DEFAULT_GO}"
NODE="${NODE:-$(command -v node)}"
PYTHON="${PYTHON:-$(command -v python3)}"
NODE_VERSION="${NODE_VERSION:-v22.22.0}"
PY_VER="3.12"
CACHE_ROOT="${RUNTIME_CACHE_ROOT:-/tmp/lectio-runtime-cache}"

MODE="local"
TARGET=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --package)
      MODE="package-local"
      shift
      ;;
    --mac)
      MODE="target"
      TARGET="darwin-arm64"
      shift
      ;;
    --target)
      MODE="target"
      TARGET="${2:-}"
      shift 2
      ;;
    --target=*)
      MODE="target"
      TARGET="${1#--target=}"
      shift
      ;;
    *)
      echo "未知参数：$1" >&2
      exit 1
      ;;
  esac
done

if [[ "$MODE" == "target" ]]; then
  unset PYTHONPATH PYTHONHOME
fi

need() {
  if ! command -v "$1" >/dev/null 2>&1 && [[ ! -x "$1" ]]; then
    echo "缺少依赖：$1" >&2
    exit 1
  fi
}

need "$GO"
need "$NODE"
need "$PYTHON"

echo "[1/6] 构建前端与类型检查"
cd "$ROOT"
npm run build

echo "[2/6] 组装资源目录 $RES"
if [[ -d "$RES" ]]; then
  find "$RES" -mindepth 1 -delete
fi
mkdir -p "$RES/app" "$RES/runtime/node" "$RES/runtime/python"

# Node 服务端源码、同构共享层与前端产物
cp -a "$ROOT/dist" "$RES/app/dist"
cp -a "$ROOT/shared" "$RES/app/shared"
cp -a "$ROOT/server" "$RES/app/server"
if [[ -d "$ROOT/src/types" ]]; then
  mkdir -p "$RES/app/src"
  cp -a "$ROOT/src/types" "$RES/app/src/types"
fi
cp -a "$ROOT/package.json" "$RES/app/package.json"
mkdir -p "$RES/app/node_modules"
cp -a "$ROOT/node_modules/ts-fsrs" "$RES/app/node_modules/ts-fsrs"
mkdir -p "$RES/app/node_modules/@open-spaced-repetition"
cp -a "$ROOT/node_modules/@open-spaced-repetition/srs-kit" \
      "$RES/app/node_modules/@open-spaced-repetition/srs-kit"

# Python 侧车与 RWKV-7 权重
cp -a "$ROOT/engine" "$RES/app/engine"
find "$RES/app/engine" -type d -name __pycache__ -prune -exec find {} -mindepth 1 -delete \; -exec rmdir {} \;

mkdir -p "$RES/app/scripts"
cp -a "$ROOT/scripts/backup-data.mjs" "$RES/app/scripts/backup-data.mjs"
mkdir -p "$RES/seed"
if [[ -f "$HERE/seed/symbiote.db" ]]; then
  cp -a "$HERE/seed/." "$RES/seed/"
else
  echo "提示：未找到 packaging/mygo/seed/symbiote.db，桌面包将使用内置引导材料"
fi

write_posix_py_wrapper() {
  local py_prefix="$1"
  cat > "$py_prefix/bin/python3.sh" <<WRAP
#!/bin/sh
here=\$(CDPATH= cd -- "\$(dirname -- "\$0")" && pwd)
prefix=\$(dirname "\$here")
export PYTHONHOME="\$prefix"
export PYTHONPATH="\$prefix/lib/python${PY_VER}:\$prefix/lib/python${PY_VER}/site-packages"
export PYTHONNOUSERSITE=1
exec "\$here/python3" "\$@"
WRAP
  chmod 755 "$py_prefix/bin/python3.sh"
}

if [[ "$MODE" == "target" ]]; then
  CACHE_DIR="${CACHE_ROOT}/${TARGET}"
  case "$TARGET" in
    darwin-arm64)
      NODE_SRC="$CACHE_DIR/node-${NODE_VERSION}-darwin-arm64/bin/node"
      GO_OS="darwin"; GO_ARCH="arm64"; EXPECT_FILE="Mach-O 64-bit arm64"
      ;;
    darwin-amd64)
      NODE_SRC="$CACHE_DIR/node-${NODE_VERSION}-darwin-x64/bin/node"
      GO_OS="darwin"; GO_ARCH="amd64"; EXPECT_FILE="Mach-O 64-bit x86_64"
      ;;
    linux-amd64)
      NODE_SRC="$CACHE_DIR/node-${NODE_VERSION}-linux-x64/bin/node"
      GO_OS="linux"; GO_ARCH="amd64"; EXPECT_FILE="ELF 64-bit LSB"
      ;;
    windows-amd64)
      NODE_SRC="$CACHE_DIR/node-${NODE_VERSION}-win-x64/node.exe"
      GO_OS="windows"; GO_ARCH="amd64"; EXPECT_FILE="PE32+ executable"
      ;;
    *)
      echo "不支持的 target：$TARGET（支持 darwin-arm64|darwin-amd64|linux-amd64|windows-amd64）" >&2
      exit 1
      ;;
  esac

  RWKV_SRC="$CACHE_DIR/wheel_extract/rwkv_srs"
  if [[ ! -d "$RWKV_SRC" || ! -e "$NODE_SRC" ]]; then
    echo "缺少目标运行时缓存：$CACHE_DIR（请先运行 packaging/mygo/prepare-runtime.sh $TARGET）" >&2
    exit 1
  fi

  PY_PREFIX="$RES/runtime/python"
  if [[ "$GO_OS" == "windows" ]]; then
    cp -a "$NODE_SRC" "$RES/runtime/node/node.exe"
    cp -a "$CACHE_DIR/python/." "$PY_PREFIX/"
    mkdir -p "$PY_PREFIX/Lib/site-packages"
    cp -a "$RWKV_SRC" "$PY_PREFIX/Lib/site-packages/rwkv_srs"
    if compgen -G "$CACHE_DIR/wheel_extract/rwkv_srs-*.dist-info" >/dev/null; then
      cp -a "$CACHE_DIR/wheel_extract"/rwkv_srs-*.dist-info "$PY_PREFIX/Lib/site-packages/"
    fi
  else
    cp -a "$NODE_SRC" "$RES/runtime/node/node"
    chmod 0755 "$RES/runtime/node/node"
    mkdir -p "$PY_PREFIX/bin" "$PY_PREFIX/lib"
    cp -a "$CACHE_DIR/python/bin/python${PY_VER}" "$PY_PREFIX/bin/python3"
    chmod 0755 "$PY_PREFIX/bin/python3"
    cp -a "$CACHE_DIR/python/lib/python${PY_VER}" "$PY_PREFIX/lib/python${PY_VER}"
    if [[ "$GO_OS" == "darwin" ]]; then
      cp -a "$CACHE_DIR/python/lib/libpython${PY_VER}.dylib" "$PY_PREFIX/lib/libpython${PY_VER}.dylib"
    else
      cp -a "$CACHE_DIR/python/lib"/libpython${PY_VER}*.so* "$PY_PREFIX/lib/"
    fi
    mkdir -p "$PY_PREFIX/lib/python${PY_VER}/site-packages"
    cp -a "$RWKV_SRC" "$PY_PREFIX/lib/python${PY_VER}/site-packages/rwkv_srs"
    if compgen -G "$CACHE_DIR/wheel_extract/rwkv_srs-*.dist-info" >/dev/null; then
      cp -a "$CACHE_DIR/wheel_extract"/rwkv_srs-*.dist-info "$PY_PREFIX/lib/python${PY_VER}/site-packages/"
    fi
    write_posix_py_wrapper "$PY_PREFIX"
  fi
else
  PY_VER="$("$PYTHON" -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")')"
  cp -a "$(readlink -f "$NODE")" "$RES/runtime/node/node"
  chmod 0755 "$RES/runtime/node/node"
  PY_PREFIX="$RES/runtime/python"
  mkdir -p "$PY_PREFIX/bin" "$PY_PREFIX/lib"
  cp -a "$(readlink -f "$PYTHON")" "$PY_PREFIX/bin/python3"
  chmod 0755 "$PY_PREFIX/bin/python3"
  cp -a "/usr/lib/python${PY_VER}" "$PY_PREFIX/lib/python${PY_VER}"
  for d in site-packages dist-packages test idlelib tkinter turtledemo ensurepip lib2to3; do
    if [[ -d "$PY_PREFIX/lib/python${PY_VER}/$d" ]]; then
      find "$PY_PREFIX/lib/python${PY_VER}/$d" -mindepth 1 -delete
      rmdir "$PY_PREFIX/lib/python${PY_VER}/$d"
    fi
  done
  mkdir -p "$PY_PREFIX/lib/python${PY_VER}/site-packages"
  cp -a "$ROOT/.venv/lib/python${PY_VER}/site-packages/rwkv_srs" \
        "$PY_PREFIX/lib/python${PY_VER}/site-packages/rwkv_srs"
  write_posix_py_wrapper "$PY_PREFIX"
fi

echo "[3/6] 校验资源"
test -s "$RES/app/dist/index.html"
test -s "$RES/app/server/standalone.ts"
test -s "$RES/app/engine/models/RWKV_trained_on_5000_10000.safetensors"

if [[ "$MODE" == "target" ]]; then
  if [[ "$GO_OS" == "windows" ]]; then
    test -s "$RES/runtime/node/node.exe"
    test -s "$RES/runtime/python/python.exe"
    ls "$RES/runtime/python/Lib/site-packages/rwkv_srs"/_native*.pyd >/dev/null
    file "$RES/runtime/node/node.exe" | grep -q "$EXPECT_FILE"
    file "$RES/runtime/python/python.exe" | grep -q "$EXPECT_FILE"
  else
    test -x "$RES/runtime/node/node"
    test -x "$RES/runtime/python/bin/python3"
    test -x "$RES/runtime/python/bin/python3.sh"
    test -s "$RES/runtime/python/lib/python${PY_VER}/site-packages/rwkv_srs/_native.abi3.so"
    file "$RES/runtime/node/node" | grep -q "$EXPECT_FILE"
    file "$RES/runtime/python/bin/python3" | grep -q "$EXPECT_FILE"
    if [[ "$GO_OS" == "linux" && "$(uname -s)" == "Linux" && "$(uname -m)" == "x86_64" ]]; then
      "$RES/runtime/python/bin/python3.sh" -c 'import rwkv_srs; print("linux portable python ok:", rwkv_srs.__name__)'
    fi
  fi
else
  test -x "$RES/runtime/node/node"
  test -x "$RES/runtime/python/bin/python3.sh"
  "$RES/runtime/python/bin/python3.sh" -c 'import rwkv_srs; print("python ok", rwkv_srs.__name__)'
fi

echo "[4/6] 编译 MyGo 壳"
cd "$HERE"
"$GO" mod tidy
if [[ "$MODE" == "target" ]]; then
  EXT=""
  [[ "$GO_OS" == "windows" ]] && EXT=".exe"
  CGO_ENABLED=0 GOOS="$GO_OS" GOARCH="$GO_ARCH" "$GO" build -o "$HERE/build/lectio-desktop-${TARGET}${EXT}" .
else
  CGO_ENABLED=0 "$GO" build -o "$HERE/build/lectio-desktop" .
fi

if [[ "$MODE" == "local" ]]; then
  echo "[5/6] 跳过 mygo build（未指定 --package 或 --target）"
  echo "[6/6] 产物：$HERE/build/lectio-desktop"
  exit 0
fi

export PATH="$(dirname "$GO"):$("$GO" env GOPATH)/bin:$PATH"
MYGO_BIN="${MYGO_BIN:-$(command -v mygo || echo "$("$GO" env GOPATH)/bin/mygo")}"
if [[ ! -x "$MYGO_BIN" ]]; then
  echo "缺少 mygo CLI：$MYGO_BIN（go install github.com/egoist/mygo/cmd/mygo@v0.9.1）" >&2
  exit 1
fi

if [[ "$MODE" == "target" ]]; then
  echo "[5/6] mygo build（${GO_OS}/${GO_ARCH}）"
  EXTRA_FLAGS=()
  [[ "$GO_OS" == "darwin" ]] && EXTRA_FLAGS+=("-skip-dmg")
  [[ "$GO_OS" == "windows" ]] && EXTRA_FLAGS+=("-skip-installer")
  rm -rf "$HERE/dist-packages/${TARGET}"
  "$MYGO_BIN" build -platform "${GO_OS}/${GO_ARCH}" "${EXTRA_FLAGS[@]}" -o "$HERE/dist-packages"
  echo "[6/6] 完成：$HERE/dist-packages/${TARGET}"
  ls -la "$HERE/dist-packages/${TARGET}"
  exit 0
fi

echo "[5/6] mygo build（当前平台）"
"$MYGO_BIN" build -o "$HERE/dist-packages"
echo "[6/6] 完成：$HERE/dist-packages"
