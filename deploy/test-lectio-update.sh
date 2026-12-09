#!/usr/bin/env bash
# Offline Deterministic Sandbox Test Suite for deploy/lectio-update.sh
#
# Tests:
#   1. First isolated install (v1.0.0) + isolated DATA_DIR preservation
#   2. Same-version idempotent skip (v1.0.0 without --force)
#   3. Incremental atomic upgrade (v1.0.0 -> v1.1.0) with byte-for-byte DATA_DIR integrity
#   4. SHA-256 checksum failure fail-closed (v1.2.0-bad-sha)
#   5. Health check failure automatic atomic rollback (v1.3.0-unhealthy -> v1.1.0)
#   6. Dry-run non-mutation + release retention pruning (--keep-releases 2)
#
# Runs entirely in an isolated /tmp sandbox with a localhost ephemeral mock HTTP server
# and removes all temporary files automatically on exit.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UPDATER="${SCRIPT_DIR}/lectio-update.sh"

TMP_ROOT="$(mktemp -d "${TMPDIR:-/tmp}/lectio-update-sandbox-XXXXXX")"
MOCK_PID=""

cleanup() {
  if [ -n "$MOCK_PID" ]; then
    kill "$MOCK_PID" 2>/dev/null || true
    wait "$MOCK_PID" 2>/dev/null || true
  fi
  rm -rf "$TMP_ROOT"
}
trap cleanup EXIT

INSTALL_ROOT="${TMP_ROOT}/install"
DATA_DIR="${TMP_ROOT}/data"
BUNDLES_DIR="${TMP_ROOT}/bundles"
STATE_FILE="${TMP_ROOT}/mock-health-state"
RESTART_COUNT_FILE="${TMP_ROOT}/restart-count"
PORT_FILE="${TMP_ROOT}/mock-port"

mkdir -p "$BUNDLES_DIR" "$DATA_DIR"
printf '0\n' > "$RESTART_COUNT_FILE"
printf 'PROD-SQLITE-SENTINEL-2026\n' > "${DATA_DIR}/symbiote.sqlite"

# Start ephemeral localhost mock HTTP health server (returns 200 when state == healthy, else 500)
python3 -B - "$STATE_FILE" "$PORT_FILE" <<'PY' &
import http.server
import pathlib
import sys

state_path = pathlib.Path(sys.argv[1])
port_path = pathlib.Path(sys.argv[2])

class Handler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path != "/api/health":
            self.send_response(404)
            self.end_headers()
            return
        status = state_path.read_text(encoding="utf-8").strip() if state_path.exists() else "unhealthy"
        if status == "healthy":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"ok":true,"data":{"alive":true,"db_ok":true,"runtime_channel":"release"}}')
        elif status == "degraded-200":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(b'{"ok":true,"data":{"alive":false,"db_ok":false}}')
        else:
            self.send_response(500)
            self.end_headers()
            self.wfile.write(b'{"alive":false}')

    def log_message(self, format, *args):
        pass

server = http.server.HTTPServer(("127.0.0.1", 0), Handler)
port_path.write_text(str(server.server_port), encoding="utf-8")
server.serve_forever()
PY
MOCK_PID=$!

# Wait for ephemeral port file
for _ in $(seq 1 50); do
  if [ -s "$PORT_FILE" ]; then
    break
  fi
  sleep 0.05
done
MOCK_PORT="$(cat "$PORT_FILE")"
HEALTH_URL="http://127.0.0.1:${MOCK_PORT}/api/health"

# Mock restart hook: increments counter and sets health status from current/HEALTH_MODE
RESTART_HOOK="${TMP_ROOT}/mock-restart.sh"
cat > "$RESTART_HOOK" <<HOOK
#!/usr/bin/env bash
set -euo pipefail
c="\$(cat "$RESTART_COUNT_FILE")"
printf '%d\n' "\$((c + 1))" > "$RESTART_COUNT_FILE"
mode="\$(cat "${INSTALL_ROOT}/current/HEALTH_MODE")"
printf '%s\n' "\$mode" > "$STATE_FILE"
HOOK
chmod +x "$RESTART_HOOK"

make_bundle() {
  local ver="$1"
  local health_mode="$2"
  local src="${TMP_ROOT}/src-${ver}"
  local tar_path="${BUNDLES_DIR}/lectio-${ver}.tar.gz"
  mkdir -p "${src}/lectio-${ver}/server"
  printf '%s\n' "$ver" > "${src}/lectio-${ver}/VERSION"
  printf '%s\n' "$health_mode" > "${src}/lectio-${ver}/HEALTH_MODE"
  printf '{"name":"lectio","version":"%s"}\n' "$ver" > "${src}/lectio-${ver}/package.json"
  printf '// standalone stub %s\n' "$ver" > "${src}/lectio-${ver}/server/standalone.ts"
  tar -czf "$tar_path" -C "$src" "lectio-${ver}"
  if command -v sha256sum >/dev/null 2>&1; then
    (cd "$BUNDLES_DIR" && sha256sum "lectio-${ver}.tar.gz" > "lectio-${ver}.tar.gz.sha256")
  else
    (cd "$BUNDLES_DIR" && shasum -a 256 "lectio-${ver}.tar.gz" > "lectio-${ver}.tar.gz.sha256")
  fi
}

assert_eq() {
  local actual="$1"
  local expected="$2"
  local label="$3"
  if [ "$actual" != "$expected" ]; then
    printf 'FAIL [%s]: expected=%s actual=%s\n' "$label" "$expected" "$actual" >&2
    exit 1
  fi
}

assert_data_intact() {
  local val
  val="$(cat "${DATA_DIR}/symbiote.sqlite")"
  assert_eq "$val" "PROD-SQLITE-SENTINEL-2026" "isolated DATA_DIR integrity"
}

run_updater() {
  "$UPDATER" \
    --install-root "$INSTALL_ROOT" \
    --data-dir "$DATA_DIR" \
    --health-url "$HEALTH_URL" \
    --health-retries 3 \
    --health-interval 0.1 \
    --restart-cmd "$RESTART_HOOK" \
    "$@"
}

make_bundle "v1.0.0" "healthy"
make_bundle "v1.1.0" "healthy"
make_bundle "v1.2.0" "healthy"
make_bundle "v1.3.0" "unhealthy"
make_bundle "v1.4.0" "healthy"
make_bundle "v1.5.0" "healthy"

# Corrupt v1.2.0 checksum intentionally
printf '0000000000000000000000000000000000000000000000000000000000000000  lectio-v1.2.0.tar.gz\n' \
  > "${BUNDLES_DIR}/lectio-v1.2.0.tar.gz.sha256"

# 1. First isolated install (v1.0.0)
run_updater --local-bundle "${BUNDLES_DIR}/lectio-v1.0.0.tar.gz"
assert_eq "$(basename "$(readlink -f "${INSTALL_ROOT}/current")")" "v1.0.0" "T1 first install active version"
assert_eq "$(cat "$RESTART_COUNT_FILE")" "1" "T1 restart count"
assert_data_intact
printf 'PASS T1: first isolated install (v1.0.0)\n'

# 2. Same-version idempotent skip
run_updater --local-bundle "${BUNDLES_DIR}/lectio-v1.0.0.tar.gz"
assert_eq "$(basename "$(readlink -f "${INSTALL_ROOT}/current")")" "v1.0.0" "T2 idempotent active version"
assert_eq "$(cat "$RESTART_COUNT_FILE")" "1" "T2 no extra restart on skip"
assert_data_intact
printf 'PASS T2: same-version idempotent skip\n'

# 3. Incremental atomic upgrade (v1.0.0 -> v1.1.0)
run_updater --local-bundle "${BUNDLES_DIR}/lectio-v1.1.0.tar.gz"
assert_eq "$(basename "$(readlink -f "${INSTALL_ROOT}/current")")" "v1.1.0" "T3 upgraded active version"
assert_eq "$(cat "$RESTART_COUNT_FILE")" "2" "T3 restart count"
assert_data_intact
printf 'PASS T3: incremental atomic upgrade (v1.0.0 -> v1.1.0)\n'

# 4. SHA-256 verification failure fail-closed
if run_updater --local-bundle "${BUNDLES_DIR}/lectio-v1.2.0.tar.gz" >/dev/null 2>&1; then
  printf 'FAIL [T4]: expected SHA-256 mismatch to fail closed\n' >&2
  exit 1
fi
assert_eq "$(basename "$(readlink -f "${INSTALL_ROOT}/current")")" "v1.1.0" "T4 current unchanged after bad SHA"
if [ -d "${INSTALL_ROOT}/releases/v1.2.0" ]; then
  printf 'FAIL [T4]: bad-SHA release directory must not be created\n' >&2
  exit 1
fi
assert_eq "$(cat "$RESTART_COUNT_FILE")" "2" "T4 no restart on bad SHA"
assert_data_intact
printf 'PASS T4: SHA-256 mismatch fail-closed\n'

# 5. Health check failure automatic atomic rollback (v1.3.0 -> auto-rollback to v1.1.0)
if run_updater --local-bundle "${BUNDLES_DIR}/lectio-v1.3.0.tar.gz" >/dev/null 2>&1; then
  printf 'FAIL [T5]: expected unhealthy release to fail and trigger rollback\n' >&2
  exit 1
fi
assert_eq "$(basename "$(readlink -f "${INSTALL_ROOT}/current")")" "v1.1.0" "T5 auto-rolled back to v1.1.0"
assert_eq "$(cat "$STATE_FILE")" "healthy" "T5 post-rollback service healthy"
assert_data_intact
printf 'PASS T5: health check failure automatic atomic rollback (v1.3.0 -> v1.1.0)\n'

# 6. Dry-run non-mutation + release retention pruning (--keep-releases 2)
run_updater --local-bundle "${BUNDLES_DIR}/lectio-v1.4.0.tar.gz" --dry-run
assert_eq "$(basename "$(readlink -f "${INSTALL_ROOT}/current")")" "v1.1.0" "T6 dry-run did not mutate current"

run_updater --local-bundle "${BUNDLES_DIR}/lectio-v1.4.0.tar.gz" --keep-releases 2
sleep 1
run_updater --local-bundle "${BUNDLES_DIR}/lectio-v1.5.0.tar.gz" --keep-releases 2
assert_eq "$(basename "$(readlink -f "${INSTALL_ROOT}/current")")" "v1.5.0" "T6 latest release active"
rel_count="$(ls -1 "${INSTALL_ROOT}/releases" | wc -l | tr -d ' ')"
assert_eq "$rel_count" "2" "T6 release retention pruned to 2"
assert_data_intact
printf 'PASS T6: dry-run non-mutation & release retention pruning (keep=2)\n'

# 7. lectio-server-<ver>.tar.gz naming + SHA256SUMS.txt + 200-with-alive:false rollback + symlink tarball rejection
srv_src="${TMP_ROOT}/src-srv-1.6.0"
mkdir -p "${srv_src}/lectio-server-1.6.0/server"
printf '1.6.0\n' > "${srv_src}/lectio-server-1.6.0/VERSION"
printf 'degraded-200\n' > "${srv_src}/lectio-server-1.6.0/HEALTH_MODE"
printf '{"name":"lectio","version":"1.6.0"}\n' > "${srv_src}/lectio-server-1.6.0/package.json"
tar -czf "${BUNDLES_DIR}/lectio-server-1.6.0.tar.gz" -C "$srv_src" "lectio-server-1.6.0"
(cd "$BUNDLES_DIR" && sha256sum "lectio-server-1.6.0.tar.gz" > "SHA256SUMS.txt")
if run_updater --local-bundle "${BUNDLES_DIR}/lectio-server-1.6.0.tar.gz" --sha256-file "${BUNDLES_DIR}/SHA256SUMS.txt" >/dev/null 2>&1; then
  printf 'FAIL [T7]: expected HTTP 200 alive:false release to fail and auto-rollback\n' >&2
  exit 1
fi
assert_eq "$(basename "$(readlink -f "${INSTALL_ROOT}/current")")" "v1.5.0" "T7 auto-rolled back to v1.5.0 on alive:false"
assert_eq "$(cat "$STATE_FILE")" "healthy" "T7 post-rollback healthy"

sym_src="${TMP_ROOT}/src-sym-1.7.0"
mkdir -p "${sym_src}/lectio-server-1.7.0"
ln -s /etc/passwd "${sym_src}/lectio-server-1.7.0/escape.txt"
tar -czf "${BUNDLES_DIR}/lectio-server-1.7.0.tar.gz" -C "$sym_src" "lectio-server-1.7.0"
(cd "$BUNDLES_DIR" && sha256sum "lectio-server-1.7.0.tar.gz" > "lectio-server-1.7.0.tar.gz.sha256")
if run_updater --local-bundle "${BUNDLES_DIR}/lectio-server-1.7.0.tar.gz" >/dev/null 2>&1; then
  printf 'FAIL [T7]: expected symlink tarball to fail closed\n' >&2
  exit 1
fi
assert_eq "$(basename "$(readlink -f "${INSTALL_ROOT}/current")")" "v1.5.0" "T7 symlink tarball did not mutate current"
assert_data_intact
printf 'PASS T7: lectio-server-* naming, SHA256SUMS.txt, alive:false rollback & symlink tarball fail-closed\n'

printf 'ALL 7 LECTIO DEPLOY SANDBOX TESTS PASSED\n'
