#!/usr/bin/env bash
# 给已构建的 macOS .app 写 ad-hoc 签名。
#
# Linux 上用 rcodesign（https://github.com/indygreg/apple-platform-rs）；
# macOS 上不需要本脚本，直接运行：
#   codesign --force --deep --sign - Lectio.app
#
# 用法：
#   packaging/mygo/sign-mac.sh [App 路径]
#   RCODESIGN=/path/to/rcodesign packaging/mygo/sign-mac.sh
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP="${1:-$HERE/dist-packages/darwin-arm64/Lectio.app}"

if [[ ! -d "$APP" ]]; then
  echo "找不到 App：$APP" >&2
  exit 1
fi
if [[ "$(uname -s)" == "Darwin" ]]; then
  codesign --force --deep --sign - "$APP"
  codesign --verify --deep --strict --verbose=2 "$APP"
  exit 0
fi

RCODESIGN="${RCODESIGN:-$(command -v rcodesign || true)}"
if [[ -z "$RCODESIGN" || ! -x "$RCODESIGN" ]]; then
  echo "缺少 rcodesign。下载 macOS 或 Linux 版后设置 RCODESIGN 再运行：" >&2
  echo "  https://github.com/indygreg/apple-platform-rs/releases" >&2
  exit 1
fi

"$RCODESIGN" sign "$APP"
"$RCODESIGN" print-signature-info "$APP/Contents/MacOS/Lectio" \
  | grep -E 'identifier:|flags:|CMS Signature' >/dev/null
echo "ad-hoc 签名完成：$APP"
