#!/usr/bin/env bash
# Lectio Isolated Release Installer & Auto-Updater (SHA-256 Verified + Atomic Rollback)
#
# Installs immutable Lectio release tarballs into <install-root>/releases/<version>,
# keeps user data physically isolated in <data-dir>, atomically swaps <install-root>/current,
# restarts the service, probes /api/health, and atomically rolls back on failure.

set -euo pipefail
umask 0077

export PATH="${HOME}/.local/bin:/usr/local/bin:/usr/bin:/bin:${PATH:-}"
if [ -z "${XDG_RUNTIME_DIR:-}" ] && [ -d "/run/user/$(id -u)" ]; then
  export XDG_RUNTIME_DIR="/run/user/$(id -u)"
fi

REPO="${LECTIO_REPO:-veritaswiki/lectio}"
INSTALL_ROOT="${LECTIO_INSTALL_ROOT:-${HOME}/.local/share/lectio}"
DATA_DIR="${SYMBIOTE_DATA_DIR:-${HOME}/.local/share/lectio-data}"
RELEASE_URL="${LECTIO_RELEASE_URL:-}"
SHA256_URL="${LECTIO_SHA256_URL:-}"
LOCAL_BUNDLE="${LECTIO_LOCAL_BUNDLE:-}"
SHA256_FILE="${LECTIO_SHA256_FILE:-}"
TARGET_VERSION="${LECTIO_VERSION:-}"
HEALTH_URL="${LECTIO_HEALTH_URL:-http://127.0.0.1:4318/api/health}"
HEALTH_RETRIES="${LECTIO_HEALTH_RETRIES:-30}"
HEALTH_INTERVAL="${LECTIO_HEALTH_INTERVAL:-1}"
KEEP_RELEASES="${LECTIO_KEEP_RELEASES:-3}"
SERVICE_NAME="${LECTIO_SERVICE:-lectio.service}"
RESTART_CMD="${LECTIO_RESTART_CMD:-}"
SKIP_SYSTEMCTL="${LECTIO_SKIP_SYSTEMCTL:-0}"
GH_BIN="${LECTIO_GH_BIN:-gh}"

DRY_RUN=0
FORCE=0
DO_ROLLBACK=0

log() {
  printf '[lectio-update] %s %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*"
}

err() {
  printf '[lectio-update] %s ERROR: %s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$*" >&2
}

usage() {
  cat <<'USAGE'
Usage: lectio-update.sh [OPTIONS]

Options:
  --repo <owner/repo>        GitHub repository for formal releases (default: veritaswiki/lectio)
  --install-root <dir>       Isolated release root (default: ~/.local/share/lectio)
  --data-dir <dir>           Physically isolated data dir (default: $SYMBIOTE_DATA_DIR or ~/.local/share/lectio-data)
  --release-url <url>        Direct release tarball URL (expects <url>.sha256 unless --sha256-url is set)
  --sha256-url <url>         Explicit SHA-256 checksum URL for --release-url
  --local-bundle <path>      Local release tarball path (expects <path>.sha256 unless --sha256-file is set)
  --sha256-file <path>       Explicit local SHA-256 checksum file
  --version <ver>            Explicit version identifier (e.g. v0.3.1)
  --health-url <url>         Health check endpoint (default: http://127.0.0.1:4318/api/health)
  --health-retries <n>       Health probe retry attempts (default: 30)
  --health-interval <sec>    Seconds between health probes (default: 1)
  --keep-releases <n>        Number of historical releases to retain (default: 3)
  --service <unit>           User systemd service unit (default: lectio.service)
  --restart-cmd <cmd>        Custom restart command (overrides systemctl --user restart)
  --rollback                 Atomically roll back current symlink to previous release
  --dry-run                  Validate inputs and print planned actions without mutating state
  --force                    Reinstall even when target version matches active release
  -h, --help                 Show this help message
USAGE
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --repo) REPO="${2:?missing value for --repo}"; shift 2 ;;
    --install-root) INSTALL_ROOT="${2:?missing value for --install-root}"; shift 2 ;;
    --data-dir) DATA_DIR="${2:?missing value for --data-dir}"; shift 2 ;;
    --release-url) RELEASE_URL="${2:?missing value for --release-url}"; shift 2 ;;
    --sha256-url) SHA256_URL="${2:?missing value for --sha256-url}"; shift 2 ;;
    --local-bundle) LOCAL_BUNDLE="${2:?missing value for --local-bundle}"; shift 2 ;;
    --sha256-file) SHA256_FILE="${2:?missing value for --sha256-file}"; shift 2 ;;
    --version) TARGET_VERSION="${2:?missing value for --version}"; shift 2 ;;
    --health-url) HEALTH_URL="${2:?missing value for --health-url}"; shift 2 ;;
    --health-retries) HEALTH_RETRIES="${2:?missing value for --health-retries}"; shift 2 ;;
    --health-interval) HEALTH_INTERVAL="${2:?missing value for --health-interval}"; shift 2 ;;
    --keep-releases) KEEP_RELEASES="${2:?missing value for --keep-releases}"; shift 2 ;;
    --service) SERVICE_NAME="${2:?missing value for --service}"; shift 2 ;;
    --restart-cmd) RESTART_CMD="${2:?missing value for --restart-cmd}"; shift 2 ;;
    --rollback) DO_ROLLBACK=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --force) FORCE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) err "unknown option: $1"; usage >&2; exit 2 ;;
  esac
done

validate_safe_version() {
  local v="$1"
  if [ -z "$v" ] || [[ ! "$v" =~ ^[A-Za-z0-9._-]+$ ]] || [ "$v" = "." ] || [ "$v" = ".." ]; then
    err "unsafe or empty version identifier: '$v'"
    exit 1
  fi
}

compute_sha256() {
  local file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$file" | awk '{print $1}'
  else
    err "neither sha256sum nor shasum is installed"
    exit 1
  fi
}

extract_expected_sha256() {
  local sum_file="$1"
  local asset_name="$2"
  local raw=""
  if [ ! -f "$sum_file" ]; then
    err "checksum file not found: $sum_file"
    return 1
  fi
  # Match either "<64hex>  <filename>" or a single bare "<64hex>" line.
  raw="$(awk -v name="$asset_name" '
    NF >= 2 {
      f = $2
      sub(/^\*/, "", f)
      n = split(f, parts, "/")
      if (parts[n] == name) { print $1; exit }
    }
  ' "$sum_file")"
  if [ -z "$raw" ]; then
    raw="$(awk 'NF == 1 { print $1; exit }' "$sum_file")"
  fi
  if [ -z "$raw" ]; then
    raw="$(awk 'NF >= 1 { print $1; exit }' "$sum_file")"
  fi
  if [[ ! "$raw" =~ ^[0-9a-fA-F]{64}$ ]]; then
    err "invalid or missing 64-hex SHA-256 in $sum_file"
    return 1
  fi
  printf '%s\n' "${raw,,}"
}

verify_tarball_safety() {
  local tar_path="$1"
  local listing
  listing="$(tar -tzf "$tar_path")"
  while IFS= read -r entry; do
    [ -z "$entry" ] && continue
    if [[ "$entry" == /* ]] || [[ "$entry" == ".." ]] || [[ "$entry" == ../* ]] || [[ "$entry" == */../* ]] || [[ "$entry" == */.. ]]; then
      err "unsafe tarball entry rejected (path traversal): $entry"
      return 1
    fi
  done <<< "$listing"
  local verbose_listing
  verbose_listing="$(tar -tvzf "$tar_path")"
  while IFS= read -r line; do
    [ -z "$line" ] && continue
    case "${line:0:1}" in
      l|h|b|c|p)
        err "unsafe tarball entry rejected (symlink/hardlink/device): $line"
        return 1
        ;;
    esac
  done <<< "$verbose_listing"
}

atomic_swap_symlink() {
  local link_path="$1"
  local target="$2"
  local tmp_link="${link_path}.tmp.$$"
  ln -sfn "$target" "$tmp_link"
  mv -Tf "$tmp_link" "$link_path"
}

restart_service() {
  if [ -n "$RESTART_CMD" ]; then
    log "running custom restart command"
    bash -c "$RESTART_CMD"
    return $?
  fi
  if [ "$SKIP_SYSTEMCTL" = "1" ]; then
    log "LECTIO_SKIP_SYSTEMCTL=1; skipping systemd restart"
    return 0
  fi
  if command -v systemctl >/dev/null 2>&1; then
    log "restarting user unit: $SERVICE_NAME"
    systemctl --user restart "$SERVICE_NAME"
  else
    log "systemctl not found; skipping service restart"
  fi
}

probe_health() {
  local attempt=1
  local body=""
  while [ "$attempt" -le "$HEALTH_RETRIES" ]; do
    if body="$(curl -fsS --max-time 3 "$HEALTH_URL" 2>/dev/null)" && [[ "$body" == *'"alive":true'* ]]; then
      log "health probe OK ($HEALTH_URL) on attempt $attempt/$HEALTH_RETRIES"
      return 0
    fi
    if [ "$attempt" -lt "$HEALTH_RETRIES" ]; then
      sleep "$HEALTH_INTERVAL"
    fi
    attempt=$((attempt + 1))
  done
  err "health probe FAILED after $HEALTH_RETRIES attempts ($HEALTH_URL)"
  return 1
}

prune_old_releases() {
  local releases_dir="$1"
  local active_name="$2"
  local prev_name="$3"
  local keep="$4"
  if ! [[ "$keep" =~ ^[0-9]+$ ]] || [ "$keep" -lt 1 ]; then
    return 0
  fi
  local entries=()
  while IFS= read -r name; do
    [ -z "$name" ] && continue
    [[ "$name" == .staging-* ]] && continue
    entries+=("$name")
  done <<< "$(ls -1t "$releases_dir" 2>/dev/null || true)"

  local kept=0
  local name
  for name in "${entries[@]}"; do
    if [ "$name" = "$active_name" ] || [ "$name" = "$prev_name" ]; then
      kept=$((kept + 1))
      continue
    fi
    if [ "$kept" -lt "$keep" ]; then
      kept=$((kept + 1))
      continue
    fi
    log "pruning old release: $releases_dir/$name"
    rm -rf "${releases_dir:?}/${name:?}"
  done
}

# Verify data dir is physically isolated from install-root/releases
RELEASES_DIR="${INSTALL_ROOT}/releases"
CURRENT_LINK="${INSTALL_ROOT}/current"
PREV_STATE_FILE="${INSTALL_ROOT}/.previous-release"
LOCK_DIR="${INSTALL_ROOT}/.update.lock"
WORK_DIR=""

cleanup() {
  if [ -n "$WORK_DIR" ] && [ -d "$WORK_DIR" ]; then
    rm -rf "$WORK_DIR"
  fi
  if [ -d "$LOCK_DIR" ]; then
    rmdir "$LOCK_DIR" 2>/dev/null || true
  fi
}
trap cleanup EXIT

canonicalize_path() {
  local p="$1"
  if command -v realpath >/dev/null 2>&1; then
    realpath -m "$p" 2>/dev/null || printf '%s\n' "$p"
  else
    printf '%s\n' "$p"
  fi
}

CANON_DATA_DIR="$(canonicalize_path "$DATA_DIR")"
CANON_RELEASES_DIR="$(canonicalize_path "$RELEASES_DIR")"
CANON_CURRENT_LINK="$(canonicalize_path "$CURRENT_LINK")"
case "$CANON_DATA_DIR" in
  "$CANON_RELEASES_DIR"|"$CANON_RELEASES_DIR"/*|"$CANON_CURRENT_LINK"|"$CANON_CURRENT_LINK"/*)
    err "DATA_DIR ($DATA_DIR) must be physically isolated from INSTALL_ROOT releases ($RELEASES_DIR)"
    exit 1
    ;;
esac

if [ "$DRY_RUN" = "0" ]; then
  mkdir -p "$RELEASES_DIR" "$DATA_DIR"
  chmod 0700 "$DATA_DIR" || true
  if ! mkdir "$LOCK_DIR" 2>/dev/null; then
    err "another lectio-update process holds lock: $LOCK_DIR"
    exit 1
  fi
fi

# Manual rollback mode
if [ "$DO_ROLLBACK" = "1" ]; then
  if [ ! -f "$PREV_STATE_FILE" ]; then
    err "no previous release recorded in $PREV_STATE_FILE"
    exit 1
  fi
  prev_target="$(cat "$PREV_STATE_FILE")"
  if [ -z "$prev_target" ] || [ ! -d "$prev_target" ]; then
    err "previous release directory missing: $prev_target"
    exit 1
  fi
  if [ "$DRY_RUN" = "1" ]; then
    log "[dry-run] would roll back $CURRENT_LINK -> $prev_target and restart $SERVICE_NAME"
    exit 0
  fi
  log "rolling back $CURRENT_LINK -> $prev_target"
  atomic_swap_symlink "$CURRENT_LINK" "$prev_target"
  restart_service
  probe_health
  log "rollback succeeded: active release is $(basename "$prev_target")"
  exit 0
fi

# Resolve bundle & checksum source
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/lectio-update-work-XXXXXX")"
TARBALL_PATH=""
CHECKSUM_PATH=""
ASSET_NAME=""

if [ -n "$LOCAL_BUNDLE" ]; then
  if [ ! -f "$LOCAL_BUNDLE" ]; then
    err "local bundle not found: $LOCAL_BUNDLE"
    exit 1
  fi
  TARBALL_PATH="$LOCAL_BUNDLE"
  ASSET_NAME="$(basename "$LOCAL_BUNDLE")"
  CHECKSUM_PATH="${SHA256_FILE:-${LOCAL_BUNDLE}.sha256}"
  if [ -z "$TARGET_VERSION" ]; then
    TARGET_VERSION="${ASSET_NAME%.tar.gz}"
    TARGET_VERSION="${TARGET_VERSION%.tgz}"
    TARGET_VERSION="${TARGET_VERSION#lectio-server-}"
    TARGET_VERSION="${TARGET_VERSION#lectio-}"
  fi
elif [ -n "$RELEASE_URL" ]; then
  ASSET_NAME="$(basename "${RELEASE_URL%%\?*}")"
  TARBALL_PATH="${WORK_DIR}/${ASSET_NAME}"
  CHECKSUM_PATH="${WORK_DIR}/${ASSET_NAME}.sha256"
  if [ -z "$TARGET_VERSION" ]; then
    TARGET_VERSION="${ASSET_NAME%.tar.gz}"
    TARGET_VERSION="${TARGET_VERSION%.tgz}"
    TARGET_VERSION="${TARGET_VERSION#lectio-server-}"
    TARGET_VERSION="${TARGET_VERSION#lectio-}"
  fi
  local_sha_url="${SHA256_URL:-${RELEASE_URL}.sha256}"
  log "downloading release tarball: $RELEASE_URL"
  curl -fsSL --max-time 120 -o "$TARBALL_PATH" "$RELEASE_URL"
  log "downloading checksum: $local_sha_url"
  curl -fsSL --max-time 30 -o "$CHECKSUM_PATH" "$local_sha_url"
else
  if ! command -v "$GH_BIN" >/dev/null 2>&1; then
    err "gh CLI not found (set --local-bundle, --release-url, or install gh)"
    exit 1
  fi
  if [ -z "$TARGET_VERSION" ]; then
    TARGET_VERSION="$("$GH_BIN" release view --repo "$REPO" --json tagName -q '.tagName')"
  fi
  validate_safe_version "$TARGET_VERSION"
  VER_NO_V="${TARGET_VERSION#v}"
  ASSET_NAME="lectio-server-${VER_NO_V}.tar.gz"
  TARBALL_PATH="${WORK_DIR}/${ASSET_NAME}"
  CHECKSUM_PATH="${WORK_DIR}/SHA256SUMS.txt"
  log "fetching formal GitHub release $TARGET_VERSION from $REPO"
  "$GH_BIN" release download "$TARGET_VERSION" --repo "$REPO" \
    --pattern "$ASSET_NAME" --pattern "SHA256SUMS.txt" --dir "$WORK_DIR"
fi

validate_safe_version "$TARGET_VERSION"
TARGET_DIR="${RELEASES_DIR}/${TARGET_VERSION}"

# Determine current active release
PREV_TARGET=""
ACTIVE_VERSION=""
if [ -L "$CURRENT_LINK" ]; then
  PREV_TARGET="$(readlink -f "$CURRENT_LINK" 2>/dev/null || true)"
  if [ -n "$PREV_TARGET" ]; then
    ACTIVE_VERSION="$(basename "$PREV_TARGET")"
  fi
fi

# Idempotent skip if already on target version
if [ "$ACTIVE_VERSION" = "$TARGET_VERSION" ] && [ -d "$TARGET_DIR" ] && [ "$FORCE" = "0" ]; then
  log "version $TARGET_VERSION is already active at $TARGET_DIR; skipping (use --force to reinstall)"
  exit 0
fi

# Mandatory fail-closed SHA-256 verification before extraction
EXPECTED_SHA="$(extract_expected_sha256 "$CHECKSUM_PATH" "$ASSET_NAME")"
ACTUAL_SHA="$(compute_sha256 "$TARBALL_PATH")"
if [ "$ACTUAL_SHA" != "$EXPECTED_SHA" ]; then
  err "SHA-256 mismatch for $ASSET_NAME (expected=$EXPECTED_SHA actual=$ACTUAL_SHA)"
  exit 1
fi
log "SHA-256 verified OK: $ACTUAL_SHA"

# Mandatory tarball path-traversal check before extraction
verify_tarball_safety "$TARBALL_PATH"

if [ "$DRY_RUN" = "1" ]; then
  log "[dry-run] verified $ASSET_NAME ($TARGET_VERSION); would install to $TARGET_DIR, swap $CURRENT_LINK, restart $SERVICE_NAME, and probe $HEALTH_URL (data dir isolated at $DATA_DIR)"
  exit 0
fi

# Stage extraction into immutable release directory
STAGING_DIR="${RELEASES_DIR}/.staging-${TARGET_VERSION}-$$"
rm -rf "$STAGING_DIR"
mkdir -p "$STAGING_DIR"
tar -xzf "$TARBALL_PATH" -C "$STAGING_DIR"

# Flatten single top-level wrapper directory if tarball has one
top_entries=()
while IFS= read -r item; do
  [ -n "$item" ] && top_entries+=("$item")
done <<< "$(ls -1A "$STAGING_DIR")"
if [ "${#top_entries[@]}" -eq 1 ] && [ -d "${STAGING_DIR}/${top_entries[0]}" ] && [ ! -f "${STAGING_DIR}/package.json" ]; then
  inner="${STAGING_DIR}/${top_entries[0]}"
  mv "$inner" "${STAGING_DIR}.flat"
  rm -rf "$STAGING_DIR"
  mv "${STAGING_DIR}.flat" "$STAGING_DIR"
fi

printf '%s\n' "$TARGET_VERSION" > "${STAGING_DIR}/.lectio-version"

if [ -d "$TARGET_DIR" ]; then
  rm -rf "$TARGET_DIR"
fi
mv "$STAGING_DIR" "$TARGET_DIR"

# Record previous target before atomic switch
if [ -n "$PREV_TARGET" ] && [ "$PREV_TARGET" != "$TARGET_DIR" ] && [ -d "$PREV_TARGET" ]; then
  printf '%s\n' "$PREV_TARGET" > "$PREV_STATE_FILE"
fi

log "atomically switching $CURRENT_LINK -> $TARGET_DIR"
atomic_swap_symlink "$CURRENT_LINK" "$TARGET_DIR"

# Restart service and verify health; auto-rollback on failure
if ! restart_service || ! probe_health; then
  err "upgrade to $TARGET_VERSION failed health verification; initiating automatic atomic rollback"
  if [ -n "$PREV_TARGET" ] && [ -d "$PREV_TARGET" ]; then
    atomic_swap_symlink "$CURRENT_LINK" "$PREV_TARGET"
    restart_service || true
    if probe_health; then
      log "automatic rollback succeeded: restored $(basename "$PREV_TARGET")"
    else
      err "automatic rollback restored symlink to $PREV_TARGET, but post-rollback health probe failed"
    fi
  else
    rm -f "$CURRENT_LINK"
    err "no previous release available; removed broken $CURRENT_LINK"
  fi
  exit 1
fi

PREV_VERSION_NAME=""
if [ -n "$PREV_TARGET" ]; then
  PREV_VERSION_NAME="$(basename "$PREV_TARGET")"
fi
prune_old_releases "$RELEASES_DIR" "$TARGET_VERSION" "$PREV_VERSION_NAME" "$KEEP_RELEASES"
log "upgrade complete: Lectio $TARGET_VERSION is live and healthy (data dir isolated at $DATA_DIR)"
