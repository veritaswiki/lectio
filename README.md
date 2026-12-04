# Lectio

**Local-first incremental reading, distillation, and RWKV-7 / FSRS-6 spaced repetition workbench.**

[Website](https://lectio.wiki) · [Launch Web App](https://app.lectio.wiki) · [Desktop & Android Downloads](https://github.com/veritaswiki/lectio/releases/latest) · [Documentation](https://lectio.wiki/docs/) · [简体中文](README.zh-CN.md)

![Lectio Reading Atelier (Stone-Paper Light)](docs/assets/reading-light.png)

---

## What, Why, and How

- **What**: Lectio is an open-source, local-first reading and memory workbench built on SQLite WAL, React 19, and a dual-track spaced repetition core (**RWKV-7** neural memory stream + **FSRS-6** fallback).
- **Why**: Traditional learning splits reading, note-taking, vocabulary acquisition, and flashcard review across disconnected apps, while fixed due dates trigger review backlogs and dense toolbars fracture attention.
- **How**: Lectio unifies the full loop in one calm, zero-jump workspace: read and edit blocks inline (`0.00px` layout shift), highlight phrases into extracts, contextual vocabulary, or progressive cloze cards directly from the text, and review from a real-time recall-probability stream $R(t)$ projected to a transparent Markdown vault.

---

## Core Capabilities

### 1. Cognitive-Minimal Reading Atelier
- **Evidence-grounded typography**: `68ch` default measure, `18px / 1.72` line rhythm, dual **Stone-Paper Light** and **Deep-Sea Observatory Dark** themes, calibrated against 70 peer-reviewed cognitive-science studies ([docs/cognitive-minimal-redesign.md](docs/cognitive-minimal-redesign.md)).
- **Jump-free inline block editing**: Single-DOM `.blk-body` editor (`120fps` memoized blocks) with `/` slash commands, `[[WikiLink]]` completion, and `0.00px` vertical shift between reading and editing.
- **Infinite-nesting Knowledge Tree**: Clean Folder → Document → Extract → Sub-Extract → Card hierarchy with priority-sorted reading queue, branch subset review, and smart whole-book chapter splitting.
- **Contextual Language Learning**: Viewport-scoped `CSS.highlights` vocabulary layer (levels 1–5 + part-of-speech underlines), multi-source dictionary lookups with SQLite caching, TTS playback, and one-click `i+1` sentence cloze generation.

### 2. Dual-Track Neural & FSRS-6 Memory Stream
- **Real-time recall probability $R(t)$**: Runs **RWKV-7** (`rwkv-v1-5k` / `rwkv-v1-100` / `rwkv-v5o`, five-stream coupled `user / preset / deck / note / card` state via Rust/PyO3 + wgpu) alongside pure TypeScript **FSRS-6** (`ts-fsrs@6.0.0`) with transparent automatic fallback.
- **Distraction-free active recall**: Zero algorithm telemetry before reveal (`Space` to reveal, `H` for progressive hints, `1–4` for 0ms optimistic grading, `⌘Z` undo), response-time fluency calibration, and anti-interference flow ordering.
- **On-demand Memory Observatory**: Collapsible post-answer drawer showing dual-track forgetting curves, cross-card memory ripples, 30-day load forecast, and 16-week review heatmap.

![Lectio Memory Stream (Deep-Sea Observatory Dark)](docs/assets/memory-dark.png)

### 3. Local-First Open Data & Multi-User Self-Hosting
- **SQLite WAL + FTS5 + ETag 304**: Single-file SQLite truth source (schema v21, zero full-table scans & zero Temp B-Trees) with covering indexes, atomic writes, and immutable Brotli static serving.
- **AI-Readable Markdown Vault**: Asynchronous projection to an OpenViking-compatible L0/L1/L2 Markdown vault (`index.md`, `_overview.md`, `cards-overview.md`, `vocabulary.md`, `reading/`, `notes/`), plus Vault ZIP, Anki TSV, and Revlog CSV exports.
- **Optional Multi-User Cloud Mode**: Set `LECTIO_AUTH_MODE=open` (or `invite` / `single`) to host a multi-user instance (like [app.lectio.wiki](https://app.lectio.wiki)) with physically isolated per-user SQLite directories, quotas, license codes, and an Owner Admin Console.

---

## Quick Start

### Option A: Use the Hosted Web App
Open **[https://app.lectio.wiki](https://app.lectio.wiki)** to sign up and start immediately (isolated per-user SQLite storage, FSRS-6 enabled out of the box).

### Option B: Download Desktop & Android Apps (`v0.3.0`)
Download prebuilt releases from **[GitHub Releases](https://github.com/veritaswiki/lectio/releases/latest)**:
- **macOS**: `Lectio-0.3.0-macOS-arm64.zip` (Apple Silicon) & `Lectio-0.3.0-macOS-x64.zip` (Intel) — offline bundles with Node 22, CPython 3.12, `rwkv_srs`, and RWKV-7 weights.
- **Windows**: `Lectio-0.3.0-windows-amd64.zip` — portable WebView2 desktop app with bundled offline Node 22 / Python 3.12 / RWKV-7.
- **Linux**: `Lectio-0.3.0-linux-amd64.deb`, `.rpm`, and `.tar.gz` — native WebKitGTK desktop app with bundled offline runtimes.
- **Android (8.0+)**: `Lectio-0.3.0-android-universal.apk` — native Kotlin shell connecting to `app.lectio.wiki` or any self-hosted server (long-press the launcher icon to switch servers).

### Option C: Self-Host from Source (Node 22+)

```bash
git clone https://github.com/veritaswiki/lectio.git
cd lectio
npm ci

# Optional: fetch pretrained RWKV-7 weights (without them, FSRS-6 runs automatically)
python3 scripts/fetch-models.py

# Development mode (http://127.0.0.1:5173)
npm run dev

# Production build & server (http://127.0.0.1:4318)
npm run build
LECTIO_DATA_DIR=./data npm run server
```

For Linux systemd + Cloudflare Tunnel multi-user deployment, see [deploy/systemd/README.md](deploy/systemd/README.md) and [https://lectio.wiki/docs/](https://lectio.wiki/docs/).

---

## CLI Reference

```bash
node bin/symbiote.mjs status
node bin/symbiote.mjs queue
node bin/symbiote.mjs stream [--at +6h]
node bin/symbiote.mjs import <file.md> [--priority 80]
node bin/symbiote.mjs extract <topicId> "<excerpt>"
node bin/symbiote.mjs cloze <topicId> "<text with {{cloze}}>"
node bin/symbiote.mjs review <cardId> <1|2|3|4>
node bin/symbiote.mjs undo
node bin/symbiote.mjs mirror
node bin/symbiote.mjs export-revlog [out.csv]
```

---

## Architecture & Verification Gates

```text
shared/            Isomorphic types, parser, vocabulary, stream math (0 external imports)
src/               React 19 + TypeScript + Vanilla CSS (3 stylesheets, 0 !important)
server/            Node 22 built-in node:sqlite (WAL, FTS5, ETag 304, multi-user auth)
engine/            Python RWKV-7 sidecar worker (NDJSON-over-stdio + checkpointing)
packaging/mygo/    MyGo native desktop wrapper (macOS arm64/x64, Windows x64, Linux x64)
packaging/android/ Native Kotlin Android APK shell (app.lectio.wiki & self-hosted servers)
site/              Static marketing & documentation site for https://lectio.wiki
```

Every commit is mechanically guarded by AST and browser checks:

```bash
npm run check                        # CSS discipline + AST arch & Zero-PII gate + tsc
npm run build                        # Typecheck + Vite production build + Brotli/PWA
npm test                             # Node 22 unit & integration test suite
npm run test:engine                  # Python RWKV sidecar tests
(cd packaging/mygo && go test ./...) # MyGo desktop shell tests
npm run test:browser                 # Headless Chrome E2E across desktop & mobile viewports
```

---

## License

Released under the [MIT License](LICENSE).
