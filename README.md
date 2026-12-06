# Lectio

Local-first tri-fusion knowledge workbench unifying Incremental Reading, Roam-style Outliner & Query, Heptabase Spatial Whiteboard & Tag Property DB, and RWKV-7 / FSRS-6 real-time spaced repetition on SQLite WAL.

[Architecture](#architecture) · [Benchmarks](#benchmarks) · [Quick Start](#quick-start) · [Non-Goals](#non-goals) · [Docs](#docs) · [简体中文](README.zh-CN.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/lectio-arch-dark.svg">
  <img src="docs/assets/lectio-arch-light.svg" alt="Lectio Tri-Fusion Architecture">
</picture>

## Architecture

Lectio collapses reading, structured outlining, spatial synthesis, and active recall into a single local-first runtime with zero external cloud dependencies:

1. **Workspace Surfaces (`src/`)** — React 19 + TypeScript + vanilla CSS (`tokens.css`, `app.css`, `reading.css`; `0 !important`). Four interoperable views share one data graph: the `68ch` Incremental Reading Atelier (`0.00px` inline block editing, extracts, contextual vocabulary), Roam-style nested Outliner with `((block-ref))` live embeds and structured query blocks, Heptabase-style spatial Whiteboard and multi-column Pinboard, and a typed Tag Property Database (Table / Grid / Kanban).
2. **Unified Domain & Security Core (`shared/`, `server/vault/`)** — Pure isomorphic TypeScript with zero external imports: unified `shared/parser.ts` (cloze, `[[WikiLink]]`, AST), `shared/structuredQuery.ts` (AST filter/sort/join), safe recursive-descent `shared/calcEval.ts` (zero `eval` / `Function`), and SSRF fail-closed Vault web clipping and bidirectional Markdown sync.
3. **Persistence & Real-Time Memory Engine (`server/db/`, `engine/`)** — Single-file SQLite WAL (Schema v23: `outliner_blocks`, `block_refs`, `tag_schemas`) with FTS5 and zero-scan covering indexes, paired with a Python 3.11 RWKV-7 five-stream neural memory sidecar (`rwkv-v1-5k` / `rwkv-v1-100` / `rwkv-v5o` over NDJSON/stdio) and pure-TypeScript FSRS-6 (`ts-fsrs@6.0.0`) automatic fallback.

```text
shared/            Isomorphic domain core: parser, structuredQuery, calcEval, cognitiveScheduler (0 external deps)
src/               React 19 + TypeScript + Vanilla CSS (3 stylesheets, 0 !important)
server/            Node 22 built-in node:sqlite (WAL, FTS5, Schema v23, ETag 304, SSRF-hardened Vault)
engine/            Python 3.11 RWKV-7 sidecar worker (NDJSON-over-stdio + checkpointing)
packaging/mygo/    Native desktop wrapper (macOS arm64/x64, Windows x64, Linux x64)
packaging/android/ Native Kotlin Android shell (app.lectio.wiki & self-hosted servers)
```

## Benchmarks

All invariants below are enforced mechanically by CI and local verification gates. For the full reproducible FSRS-6/SM-2/RWKV-7 calibration scorecard, Kleppmann local-first chaos fuzz, and 100+ SSRF bypass matrix, see [BENCHMARKS.md](BENCHMARKS.md) (`benchmarks/scorecard-p1-3.json`):

| Dimension | Baseline (`a7504c6`) | Verification Gate |
|---|---|---|
| Tri-Fusion Core (H0–H6 / R4) | Incremental Reading, Roam Outliner & `((block-ref))` embeds, Heptabase Whiteboard & Pinboard, Tag Property DB, structured query & safe `calcEval` | `npm test` (unit & integration suites) |
| Chromium E2E Regression | Full desktop & mobile viewport coverage (`smoke-v2`, `h1-pinboard`, `h2-whiteboard`, `h3-trifusion`, `h35-r2`, `h4-r3`, `h5-r4`) — all green | `npm run test:browser` |
| Dual-Track Memory Engine | Python 3.11 RWKV-7 five-stream `R(t)` recall stream + automatic pure-TS FSRS-6 fallback; monotonic forgetting curve & RT-Fluency `[0.88, 1.12]` | `npm run test:engine` + `npm test` |
| SQLite Storage & Query Plan | Schema v23 (`outliner_blocks`, `block_refs`, `tag_schemas`), WAL + FTS5, `0` full-table scans & `0` temp B-trees on hot paths, weak ETag `304` | `npm run test:perf` + `test/scale-100x.test.ts` |
| Security & Forward Compatibility | SSRF fail-closed URL validation on Vault sync/clipping, zero `eval` in `calcEval`, forward-compatible local-first migrations, zero-sidecar L0/L1/L2 Markdown vault | `test/wave6-ssrf-localfirst.test.ts` + `test/vault-and-io.test.ts` |
| Static & AST Discipline | Zero circular imports, zero orphaned `.ts`/`.tsx` files, zero PII leaks, `<= 700` LOC file ratchet, React 19 + Python AST hygiene | `npm run check` (`check:css`, `check:arch`, `check:l1`, `tsc`) |

## Quick Start

**Hosted Web** — Open [app.lectio.wiki](https://app.lectio.wiki) for per-user isolated SQLite workspaces with FSRS-6 enabled out of the box.

**Desktop & Android Releases** — Download prebuilt offline bundles (macOS arm64/x64, Windows x64, Linux `.deb`/`.rpm`/`.tar.gz`, Android APK) from [GitHub Releases](https://github.com/veritaswiki/lectio/releases/latest).

**Self-Host from Source (Node 22+)**

```bash
git clone https://github.com/veritaswiki/lectio.git
cd lectio
npm ci

# Optional: fetch pretrained RWKV-7 weights (without them, FSRS-6 runs automatically)
python3 scripts/fetch-models.py

# Development server (http://127.0.0.1:5173)
npm run dev

# Production build & server (http://127.0.0.1:4318)
npm run build
LECTIO_DATA_DIR=./data npm run server
```

Run the full verification gate locally:

```bash
npm run check && npm test && npm run test:engine
```

## Non-Goals

- **No real-time multiplayer CRDT editing**: Lectio is engineered around a single-writer local-first SQLite WAL database. Multi-user self-hosting (`LECTIO_AUTH_MODE=open|invite`) physically isolates one SQLite database and Vault directory per user rather than merging concurrent multi-user edits.
- **No opaque proprietary storage**: Every topic, extract, atomic note, card overview, and vocabulary table projects asynchronously to a zero-sidecar Progressive L0 / L1 / L2 Markdown vault (`AGENTS.md`, `index.md`, `_overview.md`, `reading/`, `notes/`), alongside standard Vault ZIP, Anki TSV, and Revlog CSV exports.
- **No arbitrary code execution in formulas or clippers**: `shared/calcEval.ts` is strictly a pure recursive-descent evaluator with zero `eval`/`Function` usage, and server-side web clipping / Vault sync enforces fail-closed SSRF protection against private, loopback, and metadata IP ranges.
- **Optional neural weights**: Pretrained RWKV-7 checkpoints require Python 3.11+ and additional disk space. Without them, Lectio seamlessly runs pure-TypeScript FSRS-6 with identical review, hint, and analytics contracts.

## Docs

- [BENCHMARKS.md](BENCHMARKS.md) — Living technical paper: FSRS-6/SM-2/RWKV-7 calibration scorecard (LogLoss/RMSE/AUC + 95% Bootstrap CI), Kleppmann local-first chaos fuzz, and 100+ SSRF matrix.
- [DESIGN.md](DESIGN.md) — VeritasWiki v2.0 three-theme visual system (Crisp White, Stone-Paper, Carbon Noir) and typography contract.
- [docs/architecture/ARCHITECTURE_MAP.md](docs/architecture/ARCHITECTURE_MAP.md) — Enforced layer DAG, SSOT ownership map, and 100x SQLite query invariants.
- [docs/architecture/ADR.md](docs/architecture/ADR.md) — Architecture Decision Records.
- [docs/rwkv-engine-spec.md](docs/rwkv-engine-spec.md) — RWKV-7 five-stream coupled memory engine specification.
- [docs/cognitive-minimal-redesign.md](docs/cognitive-minimal-redesign.md) — Evidence-grounded reading typography and distraction-free recall calibration.
- [docs/module-architecture.md](docs/module-architecture.md) — Module decomposition and boundary rules.
- [docs/supermemo19-migration.md](docs/supermemo19-migration.md) — Incremental reading workflow and migration reference.
- [deploy/systemd/README.md](deploy/systemd/README.md) — Linux systemd + Cloudflare Tunnel self-hosting guide.

Released under the [MIT License](LICENSE).
