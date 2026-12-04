#!/bin/bash
# Lectio macOS 首次启动脚本。
#
# Gatekeeper 会给通过网络传来的 .app 打 quarantine 标记；未做 Apple
# Developer ID 公证时，必须在本机 ad-hoc 重签一次才能稳定启动。
# 这个脚本只处理同目录下的 Lectio.app，不碰用户数据。
set -euo pipefail

cd "$(dirname "$0")"

if [[ ! -d "Lectio.app" ]]; then
  echo "找不到 Lectio.app，请把本脚本与 App 放在同一目录。" >&2
  exit 1
fi

echo "== 1/3 移除下载隔离标记 =="
xattr -dr com.apple.quarantine "Lectio.app" 2>/dev/null || true

echo "== 2/3 ad-hoc 签名（本机，无需开发者证书）=="
codesign --force --deep --sign - "Lectio.app"
codesign --verify --deep --strict --verbose=2 "Lectio.app"

echo "== 3/3 打开 Lectio =="
open "Lectio.app"

cat <<'NOTE'

首次打开后：
- 数据目录：~/Library/Application Support/Lectio（如存在旧目录 Symbiote 将自动沿用）
- 备份目录：~/Library/Application Support/Lectio-backups（或沿用 Symbiote-backups）
- 首次启动会种入随包真实数据（工具一至工具八、术语表、MOC 等）
- 已存在 symbiote.db 时不会覆盖

如果 macOS 仍提示“无法验证开发者”：
  右键 Lectio.app → 打开 → 再点“打开”
或到 系统设置 → 隐私与安全性 → 仍要打开。
NOTE
