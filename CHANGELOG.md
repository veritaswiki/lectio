# Changelog

All notable changes to Lectio are documented in this file.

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
