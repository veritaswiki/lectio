#!/usr/bin/env bash
# Compatibility wrapper for macOS Apple Silicon runtime download.
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
exec bash "$HERE/prepare-runtime.sh" darwin-arm64
