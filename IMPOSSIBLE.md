# IMPOSSIBLE.md — Explicit Scope & Physical Boundaries

This ledger records capabilities that Lectio intentionally does NOT claim or attempt at the current architecture stage, so marketing, UI affordances, and engineering plans stay 100% honest.

1. **Hosted Multi-Tenant Real-Time GPU RWKV-7 Inference**
   - *Boundary*: Hosted web (`app.lectio.wiki`) runs `rwkv_policy = "disabled"` on CPU-only multi-tenant infrastructure and schedules exclusively with pure TypeScript `FSRS-6`.
   - *Unlock Condition*: Dedicated GPU sidecar pool or client-side WebGPU/WASM RWKV runtime with verified memory/latency budgets.

2. **Full Multi-Device Offline CRDT Sync Across All 33 Tables**
   - *Boundary*: `shared/causalSync.ts` currently materializes `review` append events only; `topics`, `cards`, `notes`, `outliner_blocks`, `whiteboards/*`, and `tag_schemas/tag_rows` are NOT replicated via CRDT delta bundles.
   - *Unlock Condition*: Unified causal op-log materializer across canonical entities (or explicit SQLite/Vault snapshot sync) scheduled post-R2/R3.

3. **Unverified Multi-OS Offline Installer Claims**
   - *Boundary*: Until automated signed CI artifacts exist for Windows x64, Linux `.deb/.rpm`, macOS x64, and Android APK under GitHub Releases, public docs and landing pages must only advertise verified published binaries.

4. **Concurrent Real-Time Multiplayer Editing on a Single SQLite WAL File**
   - *Boundary*: Each user tenant is backed by an isolated single-writer SQLite WAL file. Sub-second Google-Docs-style collaborative editing across multiple simultaneous users on the same document is out of scope.

5. **Out-of-Scope in R1 (Deferred to R2–R4)**
   - Cross-surface persistent Library Drawer (`useAppViewport.ts`), mobile Daily collapsible rail, CSS 29→≤9 module `Delete Half` consolidation, z-index token enforcement, Guest-First `AuthModal` unlock, and JSON Canvas v1.0 `.canvas` interchange are explicitly tracked in R2–R4.
