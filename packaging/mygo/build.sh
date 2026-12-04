#!/usr/bin/env bash
# 构建 Lectio 桌面包（MyGo 壳 + 随包 Node/Python 运行时）。
#
# 用法：
#   packaging/mygo/build.sh            # 只准备资源并直接 go build
#   packaging/mygo/build.sh --package  # 走 mygo build，生成 .deb/.rpm/tar.gz
#   packaging/mygo/build.sh --mac      # 交叉打 macOS arm64 .app（需 Linux + 下载缓存）
#
# 约束：不读取、不写入真实数据目录；只把应用代码与运行时复制到
# packaging/mygo/resources/（已 gitignore）。
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
HERE="$ROOT/packaging/mygo"
RES="$HERE/resources"
DEFAULT_GO="${HOME}/.local/toolchains/go/bin/go"
[[ -x "$DEFAULT_GO" ]] || DEFAULT_GO="$(command -v go || echo go)"
DEFAULT_BUN="${HOME}/.local/toolchains/bun/bin/bun"
[[ -x "$DEFAULT_BUN" ]] || DEFAULT_BUN="$(command -v bun || echo bun)"
GO="${GO:-$DEFAULT_GO}"
BUN="${BUN:-$DEFAULT_BUN}"
NODE="${NODE:-$(command -v node)}"
PYTHON="${PYTHON:-$(command -v python3)}"
MYGO_CLI="${MYGO_CLI:-}"

PACKAGE=0
TARGET="${1:-}"
if [[ "$TARGET" == "--package" ]]; then
  PACKAGE=1
elif [[ "$TARGET" == "--mac" ]]; then
  PACKAGE=2
fi
if [[ "$PACKAGE" == "2" ]]; then
  # macOS 包需要 Darwin 运行时和 mygo build，Linux 上不跑 Linux 便携解释器。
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

# Node 服务端源码、同构共享层与前端产物。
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
# ts-fsrs 的运行时依赖（ESM 直接 import），漏掉会在安装包里才炸。
mkdir -p "$RES/app/node_modules/@open-spaced-repetition"
cp -a "$ROOT/node_modules/@open-spaced-repetition/srs-kit" \
      "$RES/app/node_modules/@open-spaced-repetition/srs-kit"

# Python 侧车与 RWKV 权重。权重不入 git，但打包必须带上。
cp -a "$ROOT/engine" "$RES/app/engine"
find "$RES/app/engine" -type d -name __pycache__ -prune -exec find {} -mindepth 1 -delete \; -exec rmdir {} \;

# 桌面版备份脚本与真实数据快照。快照只含 SQLite/镜像/资产/checkpoint，
# 不含任何密钥或登录态；首次启动由 MyGo 壳按“不存在才种”复制。
mkdir -p "$RES/app/scripts"
cp -a "$ROOT/scripts/backup-data.mjs" "$RES/app/scripts/backup-data.mjs"
mkdir -p "$RES/seed"
if [[ -f "$HERE/seed/symbiote.db" ]]; then
  cp -a "$HERE/seed/." "$RES/seed/"
else
  echo "提示：未找到 packaging/mygo/seed/symbiote.db，桌面包将使用空示例库"
fi

if [[ "$PACKAGE" == "2" ]]; then
  PY_VER="3.12"
  MAC_CACHE="${MAC_CACHE:-/tmp/symbiote-mac-build}"
  MAC_NODE="$MAC_CACHE/node-v22.22.0-darwin-arm64/bin/node"
  MAC_PY="$MAC_CACHE/python/bin/python${PY_VER}"
  MAC_RWKV="$MAC_CACHE/pyextract2/rwkv_srs"
  for f in "$MAC_NODE" "$MAC_PY" "$MAC_RWKV/_native.abi3.so"; do
    if [[ ! -e "$f" ]]; then
      echo "缺少 macOS 运行时：$f（先运行 packaging/mygo/prepare-mac.sh）" >&2
      exit 1
    fi
  done

  # macOS 版 Node / Python 是另一个架构的 Mach-O，不能在 Linux 上执行，
  # 只能做文件存在性与魔数校验。
  cp -a "$MAC_NODE" "$RES/runtime/node/node"
  chmod 0755 "$RES/runtime/node/node"
  PY_PREFIX="$RES/runtime/python"
  mkdir -p "$PY_PREFIX/bin" "$PY_PREFIX/lib"
  cp -a "$MAC_PY" "$PY_PREFIX/bin/python3"
  chmod 0755 "$PY_PREFIX/bin/python3"
  cp -a "$MAC_CACHE/python/lib/python${PY_VER}" "$PY_PREFIX/lib/python${PY_VER}"
  cp -a "$MAC_CACHE/python/lib/libpython${PY_VER}.dylib" "$PY_PREFIX/lib/libpython${PY_VER}.dylib"
  mkdir -p "$PY_PREFIX/lib/python${PY_VER}/site-packages"
  cp -a "$MAC_RWKV" "$PY_PREFIX/lib/python${PY_VER}/site-packages/rwkv_srs"
  if [[ -d "$MAC_CACHE/pyextract2/rwkv_srs-0.1.1.dist-info" ]]; then
    cp -a "$MAC_CACHE/pyextract2/rwkv_srs-0.1.1.dist-info" \
          "$PY_PREFIX/lib/python${PY_VER}/site-packages/rwkv_srs-0.1.1.dist-info"
  fi
else
  PY_VER="$("$PYTHON" -c 'import sys; print(f"{sys.version_info.major}.{sys.version_info.minor}")')"
  # 便携 Node：单文件可执行即可，服务只依赖内置模块 + ts-fsrs。
  cp -a "$(readlink -f "$NODE")" "$RES/runtime/node/node"
  chmod 0755 "$RES/runtime/node/node"

  # 便携 Python：把解释器、标准库与 rwkv_srs 放进同一前缀。
  # 不复制整个系统 Python，避免把无关包和 site-packages 带进来。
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
fi

# 让随包 python3 在资源目录内找到自己的标准库（不依赖系统 /usr/lib）。
# 注意：调用者可能已设置 PYTHONHOME/PYTHONPATH（例如从 .venv 里启动），
# 这里必须覆盖而不是追加，否则会串到宿主的 site-packages。
# 桌面壳 main.go 固定调用 python3.sh，Linux 与 macOS 都必须生成。
cat > "$PY_PREFIX/bin/python3.sh" <<WRAP
#!/bin/sh
here=\$(CDPATH= cd -- "\$(dirname -- "\$0")" && pwd)
prefix=\$(dirname "\$here")
export PYTHONHOME="\$prefix"
export PYTHONPATH="\$prefix/lib/python${PY_VER}:\$prefix/lib/python${PY_VER}/site-packages"
export PYTHONNOUSERSITE=1
exec "\$here/python3" "\$@"
WRAP
chmod 755 "$PY_PREFIX/bin/python3.sh"

echo "[3/6] 校验资源"
test -s "$RES/app/dist/index.html"
test -s "$RES/app/server/standalone.ts"
test -s "$RES/app/engine/models/RWKV_trained_on_5000_10000.safetensors"
test -x "$RES/runtime/node/node"
if [[ "$PACKAGE" != "2" ]]; then
  test -x "$RES/runtime/python/bin/python3.sh"
  "$RES/runtime/python/bin/python3.sh" -c 'import rwkv_srs; print("python ok", rwkv_srs.__name__)'
else
  test -x "$RES/runtime/python/bin/python3"
  test -x "$RES/runtime/python/bin/python3.sh"
  test -s "$RES/runtime/python/lib/python3.12/site-packages/rwkv_srs/_native.abi3.so"
  file "$RES/runtime/node/node" | grep -q 'Mach-O 64-bit arm64'
  file "$RES/runtime/python/bin/python3" | grep -q 'Mach-O 64-bit arm64'
fi

echo "[4/6] 编译 MyGo 壳"
cd "$HERE"
"$GO" mod tidy
if [[ "$PACKAGE" == "2" ]]; then
  CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 "$GO" build -o "$HERE/build/lectio-desktop-darwin-arm64" .
else
  CGO_ENABLED=0 "$GO" build -o "$HERE/build/lectio-desktop" .
fi

if [[ "$PACKAGE" == "0" ]]; then
  echo "[5/6] 跳过 mygo build（未指定 --package）"
  echo "[6/6] 产物：$HERE/build/lectio-desktop"
  exit 0
fi

if [[ "$PACKAGE" == "2" ]]; then
  echo "[5/6] mygo build（darwin/arm64）"
  export PATH="$(dirname "$GO"):$("$GO" env GOPATH)/bin:$PATH"
  MYGO_BIN="${MYGO_BIN:-$(command -v mygo || echo "$("$GO" env GOPATH)/bin/mygo")}"
  if [[ ! -x "$MYGO_BIN" ]]; then
    echo "缺少 mygo CLI：$MYGO_BIN（go install github.com/egoist/mygo/cmd/mygo@v0.9.1）" >&2
    exit 1
  fi
  "$MYGO_BIN" build -platform darwin/arm64 -skip-dmg -o "$HERE/dist-packages"
  echo "[6/6] 完成：$HERE/dist-packages/darwin-arm64/Lectio.app"
  exit 0
fi

echo "[5/6] mygo build"
if [[ -z "$MYGO_CLI" ]]; then
  if [[ -x "$ROOT/node_modules/.bin/mygo" ]]; then
    MYGO_CLI="$ROOT/node_modules/.bin/mygo"
  else
    MYGO_CLI="npx --yes mygo-cli"
  fi
fi
# mygo.json 的 resources 指向 resources/；mygo build 会把它复制进包。
cd "$HERE"
$MYGO_CLI build -o "$HERE/dist-packages"

echo "[6/6] 完成：$HERE/dist-packages"
