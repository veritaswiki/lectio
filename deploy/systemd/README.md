# systemd User Units (Lectio · https://lectio.wiki)

The unit files in this directory provide a reproducible self-hosted Linux deployment template. Service unit filenames retain `symbiote.*` for smooth backward compatibility with existing upgrades; all environment variables prefer `LECTIO_*` and fall back to legacy `SYMBIOTE_*` automatically.

```bash
mkdir -p ~/.config/systemd/user ~/.local/state/lectio
cp deploy/systemd/*.service deploy/systemd/*.timer ~/.config/systemd/user/
systemctl --user daemon-reload
systemctl --user enable --now symbiote.service
systemctl --user enable --now symbiote-backup.timer
```

- `symbiote.service`: Persistent Node 22 API + static frontend bound strictly to `127.0.0.1:4318`.
- `symbiote-backup.service`: On-demand consistent SQLite (`VACUUM INTO`) snapshot (`systemctl --user start symbiote-backup.service`).
- `symbiote-backup.timer`: Daily backup at ~03:15 (±5 min jitter), retaining 14 days by default.

Before enabling, edit `WorkingDirectory`, `LECTIO_DATA_DIR`, and `ExecStart` if your clone or data directory differs from `%h/lectio` and `%h/Documents/Lectio`.

## Cloudflare Tunnel ($0/mo Reverse Proxy)

- `symbiote-tunnel.service`: Uses `cloudflared --protocol http2` to expose local `127.0.0.1:4318` to your custom domain (e.g. `https://app.lectio.wiki`) without opening any inbound firewall ports.
- Quick setup:

```bash
export XDG_RUNTIME_DIR=/run/user/$(id -u)
bash deploy/systemd/setup-cloudflare-tunnel.sh <CLOUDFLARE_TUNNEL_TOKEN>
```

The token is stored only in `~/.config/symbiote/tunnel.env` (`chmod 600`, never committed to Git).

## Multi-User Authentication & Owner Bootstrap

Default self-hosted service configuration:

- `LECTIO_AUTH_MODE=open`: Enables sign-up and sign-in; every registered user gets a physically isolated data directory under `<LECTIO_DATA_DIR>/users/<user_id>/`. Set to `invite` for invite-only registration, `single` for personal single-owner mode, or `off` for local single-user mode.
- `LECTIO_RWKV_POLICY=disabled`: Uses the pure TypeScript FSRS-6 scheduler by default in multi-user cloud mode (zero resident Python memory), while supporting `owner-only`, `per-user` (admin/license-gated), or `all`.
- The Owner can manage user tiers (`Free / Pro / VIP`), quotas, RWKV eligibility, and batch license/invite codes in **Settings → Admin Console**.

Before enabling multi-user auth on a server that already holds local reading data, initialize the Owner account so existing root data is securely claimed:

```bash
LECTIO_DATA_DIR=/path/to/lectio-data npm run auth:init-owner
```
