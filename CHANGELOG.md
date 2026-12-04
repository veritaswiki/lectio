# Changelog

All notable changes to Lectio are documented in this file.

## [0.3.0] - 2026-12-04

Zenith 100× Scale, Zero-Entropy (`<= 800L`), Ceiling Aesthetics & Full Multi-Platform Release.

### Added
- **Multi-Platform Desktop Releases**: Automated MyGo v0.9.1 cross-compilation shipping self-contained offline bundles (Node 22 + CPython 3.12 + `rwkv_srs` + RWKV-7 weights) for **macOS Apple Silicon (`arm64`)**, **macOS Intel (`x64`)**, **Windows (`x64`)**, and **Linux (`x64` `.deb` / `.rpm` / `.tar.gz`)**.
- **Native Android App (`packaging/android/`)**: Signed universal APK (`Lectio-0.3.0-android-universal.apk`, `wiki.lectio.app`, Android 8.0+) with zero-flash Stone-Paper Light / Deep-Sea Dark status-bar sync, native file import/export, offline PWA review queue, and a launcher-shortcut self-hosted server switcher (`app.lectio.wiki` by default).
- **100× Realistic Complex Benchmark Suite**: Added `scripts/bench-100x.ts`, `scripts/bench-browser-100x.mjs`, `scripts/lib/x100-fixture.ts`, and `test/scale-100x.test.ts` validating 510 MiB corpora (10k topics, 100k cards, 200k extracts, 500k reviews, 3,000-block monographs).

### Changed
- **Zero-Scan SQLite Schema v21 & Windowed Streams**: Eliminated all full-table scans and Temp B-Trees (`0 / 0`), replaced O(N²) vault overview indexing with O(N) (`>163,000×` cold init), added pre-computed FSRS-6 power-law kernel + O(N log K) windowed review stream (`579×` faster warm, `187×` smaller payload), and slim on-demand boot snapshots.
- **120fps Virtualized Frontend & Barnes-Hut Topology**: Added variable-height `BlockCanvas` virtualization (`58.7 FPS / 16.8 ms P50 / 1,063 DOM` on 3,000-block monographs), O(N) `LibraryTree`, and O(N log N) Barnes-Hut Quadtree Canvas 2D topology (`16.3×` faster).
- **Zero-Entropy Architecture Ratchets & Visual Polish**: Tightened `MAX_FILE_LOC` to `<= 800L` (258 non-allowlisted files, max `794L`), tightened CSS ceiling to `<= 13,800L` with `0` duplicate top-level selectors, and converged multi-viewport Light/Dark aesthetics (`0 P0 / 0 P1 / 0 P2 PASS`).

## [0.2.0] - 2026-12-04

First public open-source release of **Lectio** (<https://lectio.wiki>).

### Added
- **Cognitive-Minimal UI/UX**: Rebuilt around 70 verified cognitive-science papers ([docs/cognitive-minimal-redesign.md](docs/cognitive-minimal-redesign.md)) with dual Stone-Paper Light and Deep-Sea Observatory Dark themes, `68ch` default reading measure, infinite-nesting Folder/Document/Extract/Card library tree, distraction-free active recall stage, and unified 4-group searchable Settings center.
- **Dual-Track Spaced Repetition**: Real-time **RWKV-7** neural memory stream (`rwkv-v1-5k` / `rwkv-v1-100` / `rwkv-v5o`) with automatic pure TypeScript **FSRS-6** fallback, response-time fluency calibration, anti-interference flow queue, i+1 contextual cloze hints (`H`), and 0ms optimistic review grading.
- **High-Throughput Local-First Backend**: SQLite WAL (schema v19) with FTS5 full-text search, covering indexes, weak ETag `304` snapshot caching, atomic writes, immutable Brotli asset serving, and OpenViking L0/L1/L2 Markdown Vault projection.
- **Multi-User Self-Hosting**: Optional `open`, `invite`, and `single` auth modes with physically isolated per-user SQLite stores, role-based quotas, license code redemption, and Owner Admin Console.
- **macOS Apple Silicon Desktop Bundle**: Automated MyGo v0.9.1 cross-compilation (`Lectio-0.2.0-macOS-arm64.zip`) with bundled Node 22, CPython 3.12, `rwkv_srs`, and RWKV-7 weights.
- **Static Website (`site/`)**: Dedicated marketing and documentation site for <https://lectio.wiki>, separated from the live web application at <https://app.lectio.wiki>.
- **Enforceable Architecture & Zero-PII Gate**: TypeScript AST static verifier (`npm run check`) covering circular dependencies, layer boundaries, IO/config SSOT, file LOC ratchets, CSS discipline (`<= 14,500` lines, `0 !important`), and Zero-PII checks.
