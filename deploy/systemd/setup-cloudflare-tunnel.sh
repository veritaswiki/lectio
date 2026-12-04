#!/usr/bin/env bash
# 一键配置 Lectio Cloudflare Tunnel（HTTP/2 稳连 + 仅本地监听 127.0.0.1:4318）
#
# 用法：
#   bash deploy/systemd/setup-cloudflare-tunnel.sh <CLOUDFLARE_TUNNEL_TOKEN>
#   或直接执行后按提示粘贴 Token（Token 仅写入 ~/.config/symbiote/tunnel.env，权限 600，绝不入库）。
set -euo pipefail

export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TOKEN="${1:-${CLOUDFLARE_TUNNEL_TOKEN:-}}"

if [[ -z "$TOKEN" ]]; then
  read -rsp "请粘贴 Cloudflare Zero Trust 后台生成的 Tunnel Token（输入不回显）: " TOKEN
  echo ""
fi

TOKEN="$(printf '%s' "$TOKEN" | tr -d '[:space:]')"
if [[ -z "$TOKEN" ]]; then
  echo "错误：Token 不能为空。" >&2
  exit 1
fi

echo "[1/4] 检查并安装 cloudflared"
CLOUDFLARED_BIN="$(command -v cloudflared || true)"
if [[ -z "$CLOUDFLARED_BIN" ]]; then
  for candidate in "$HOME/.local/bin/cloudflared" /usr/local/bin/cloudflared /usr/bin/cloudflared; do
    if [[ -x "$candidate" ]]; then
      CLOUDFLARED_BIN="$candidate"
      break
    fi
  done
fi
if [[ -z "$CLOUDFLARED_BIN" ]]; then
  ARCH="$(uname -m)"
  case "$ARCH" in
    x86_64|amd64) CF_ARCH="amd64" ;;
    aarch64|arm64) CF_ARCH="arm64" ;;
    *) echo "不支持的 CPU 架构：$ARCH" >&2; exit 1 ;;
  esac
  TMP_BIN="$(mktemp)"
  curl -fL --retry 3 "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${CF_ARCH}" -o "$TMP_BIN"
  chmod 0755 "$TMP_BIN"
  if [[ -w /usr/local/bin ]]; then
    mv "$TMP_BIN" /usr/local/bin/cloudflared
    CLOUDFLARED_BIN="/usr/local/bin/cloudflared"
  else
    mkdir -p "$HOME/.local/bin"
    mv "$TMP_BIN" "$HOME/.local/bin/cloudflared"
    CLOUDFLARED_BIN="$HOME/.local/bin/cloudflared"
  fi
fi
echo "  使用 cloudflared: $CLOUDFLARED_BIN ($("$CLOUDFLARED_BIN" --version | head -n 1))"

echo "[2/4] 写入本地 Token 配置 (~/.config/symbiote/tunnel.env, chmod 600)"
mkdir -p "$HOME/.config/symbiote" "$HOME/.local/state/symbiote" "$HOME/.config/systemd/user"
(
  umask 077
  printf 'CLOUDFLARE_TUNNEL_TOKEN=%s\n' "$TOKEN" > "$HOME/.config/symbiote/tunnel.env"
)
chmod 600 "$HOME/.config/symbiote/tunnel.env"

echo "[3/4] 安装并启动用户级 systemd 服务 symbiote-tunnel.service"
sed "s|/usr/local/bin/cloudflared|${CLOUDFLARED_BIN}|g" \
  "$ROOT/deploy/systemd/symbiote-tunnel.service" \
  > "$HOME/.config/systemd/user/symbiote-tunnel.service"
systemctl --user daemon-reload
systemctl --user enable --now symbiote-tunnel.service
systemctl --user restart symbiote-tunnel.service

echo "[4/4] 校验本地 Lectio 服务与隧道状态"
if curl -sf http://127.0.0.1:4318/api/health >/dev/null; then
  echo "  ✓ 本地 Lectio (127.0.0.1:4318) 健康"
else
  echo "  ! 提示：127.0.0.1:4318 暂未响应，请确认 symbiote.service 已启动："
  echo "    systemctl --user restart symbiote.service"
fi
if command -v loginctl >/dev/null 2>&1; then
  LINGER="$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || true)"
  if [[ "$LINGER" == "no" ]]; then
    echo "  ! 提示：当前用户尚未开启 linger，退出 SSH 后用户级服务可能停止，建议执行："
    echo "    sudo loginctl enable-linger $(id -un)"
  fi
fi
systemctl --user --no-pager status symbiote-tunnel.service | head -n 15
echo ""
echo "完成！请确保 Cloudflare Zero Trust 后台已为该 Tunnel 配置："
echo "  1. Public Hostname: app.<你的域名> -> HTTP -> 127.0.0.1:4318"
echo "  2. 如需私密访问，可在 Cloudflare Zero Trust 后台配置 Access Policy，或启用 LECTIO_AUTH_MODE=open/invite"
