# Lectio Isolated Deployment & Auto-Update Kit

Physical separation between the development workspace and the live runtime installation, with SHA-256 verified immutable releases, atomic `current` symlink switching, and automatic rollback on `/api/health` failure.

## Directory Layout

- **Isolated Release Root (`--install-root`)**: `~/.local/share/lectio/`
  - `releases/<version>/` — immutable extracted release directories
  - `current` — POSIX-atomically swapped symlink pointing to the active release
  - `.previous-release` — last known good release path for instant rollback
- **Isolated Data Directory (`SYMBIOTE_DATA_DIR` / `--data-dir`)**: e.g. `~/Documents/Symbiote` or `~/.local/share/lectio-data`
  - Holds SQLite databases, vault Markdown files, assets, and checkpoints
  - Physically outside `releases/`; never overwritten or pruned during upgrades/rollbacks
- **Logs**: `~/.local/state/lectio/lectio.log`

## Manual Cutover (Operator Runbook)

1. Install the updater script and create state/config directories:

```bash
install -d -m 0700 ~/.local/bin ~/.local/state/lectio ~/.config/lectio
install -m 0700 deploy/lectio-update.sh ~/.local/bin/lectio-update.sh
```

2. Perform the first verified release install (formal GitHub Release or local tarball):

```bash
~/.local/bin/lectio-update.sh \
  --install-root ~/.local/share/lectio \
  --data-dir "$HOME/Documents/Symbiote" \
  --local-bundle /path/to/lectio-v0.3.1.tar.gz \
  --service lectio.service \
  --dry-run
```

Remove `--dry-run` once verified (pass `LECTIO_SKIP_SYSTEMCTL=1` if the unit is not yet enabled).

3. Render and install the user systemd units (replacing `{{DATA_DIR}}` with your isolated data path):

```bash
sed "s|{{DATA_DIR}}|$HOME/Documents/Symbiote|g" deploy/lectio.service.template \
  > ~/.config/systemd/user/lectio.service
cp deploy/lectio-update.service.template ~/.config/systemd/user/lectio-update.service
cp deploy/lectio-update.timer.template ~/.config/systemd/user/lectio-update.timer
systemctl --user daemon-reload
```

4. Cut over from legacy dev-coupled `symbiote.service` to isolated `lectio.service`:

```bash
systemctl --user stop symbiote.service
systemctl --user disable symbiote.service
systemctl --user enable --now lectio.service lectio-update.timer
curl -fsS http://127.0.0.1:4318/api/health
```

## Manual Rollback

```bash
~/.local/bin/lectio-update.sh --rollback --service lectio.service
```

## Offline Sandbox Verification

Run the self-contained offline test suite (uses `/tmp` sandbox + ephemeral localhost health server and cleans up automatically):

```bash
bash deploy/test-lectio-update.sh
```
