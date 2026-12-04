# Architecture Decision Records (ADR)

---

## ADR-001: Enforceable Zero-Dependency Static Architecture Gates
- **Status**: Accepted
- **Context**: `scripts/css-discipline.mjs` existed as a standalone script not wired into `package.json`, while circular dependencies, cross-layer imports, undefined CSS variables, scattered `process.env` / `localStorage`, and dead npm dependencies crept in silently.
- **Decision**: Maintain a fast (<200ms), TypeScript AST-powered static verifier (`scripts/arch-discipline.mjs`) backed by `test/architecture.test.ts` (run on every `npm test`) and a GitHub Actions CI workflow (`.github/workflows/ci.yml`).
- **Consequences**: Every architectural boundary established during refactoring becomes permanently self-enforcing for both human engineers and parallel AI agents.

## ADR-002: Single Source of Truth for Config (`server/config.ts`) & Storage (`src/lib/storage.ts`)
- **Status**: Accepted
- **Context**: `process.env` reads and upload byte limits were scattered across 9 server files; `localStorage` was accessed directly across 8 frontend files with inconsistent key prefixes and a mount overwrite race + unbounded key leak in `PlannerStudio`.
- **Decision**:
  1. Centralize all server environment variables and size/cache limits in `server/config.ts`.
  2. Centralize all browser persistence behind `src/lib/storage.ts` with a single `STORAGE_KEYS` registry, transparent legacy-key read migration (zero user data loss), and bounded retention for daily keys.
- **Deletion Test**: Removing these modules would scatter env-parsing, limit constants, try/catch JSON guards, and key names across 17+ files. Retaining them encapsulates genuine cross-cutting complexity.

## ADR-003: Shared Domain Constants & Enum Tuples (`shared/constants.ts`)
- **Status**: Accepted
- **Context**: Target retention bounds (`0.70..0.99`), leech threshold (`4`), mature threshold (`21`), priority bounds (`0..100`), `DAY_MS`, and runtime validation enum arrays (`SUBSET_TARGETS`, `VOCAB_STATUSES`, `SCHEDULER_MODES`, `FONT_FAMILIES`, etc.) were duplicated across `shared/`, `server/http/`, `server/domains/`, and `src/features/`.
- **Decision**: Define canonical `as const` tuples and domain bounds in `shared/constants.ts`, derive TypeScript union types from them in `shared/types.ts`, and consume the exact same constants across backend validators, domain services, and frontend UI.

## ADR-004: Strictly Acyclic Layering (`shared` → `lib`/`api`/`ui` → `features` → `app`)
- **Status**: Accepted
- **Context**: Four file-level circular dependencies existed (`shared/types ↔ vaultTypes`, `useStore ↔ moduleRegistry`, `FloatingPanel → useLayoutConfig → ReadingMargin → FloatingPanel`, `useLayoutConfig ↔ ReadingMargin`) plus runtime cross-feature cycle `editor ↔ reading`.
- **Decision**:
  1. Make `src/ui/dockGeometry.ts` the canonical home of `PanelRect` (aliased as `FloatRect`), eliminating `src/ui/ → src/app/`.
  2. Extract leaf navigation/layout types into `src/app/workspaceTypes.ts` so `moduleRegistry.ts`, `useLayoutConfig.ts`, `useStore.ts`, and `ReadingMargin.tsx` form a strict DAG.
  3. Extract shared highlight DOM text-mapping (`domTextMap.ts`) into `src/lib/domTextMap.ts` so `editor/BlockCanvas.tsx` never imports from `features/reading/`.
  4. Break `shared/types.ts ↔ shared/vaultTypes.ts` by keeping `shared/vaultTypes.ts` self-contained or one-way.

## ADR-005: Deletion over Accumulation for Legacy Sidebar & Dead Shims
- **Status**: Accepted
- **Context**: After Lectio evolved to a drawer-based Knowledge Library (no permanent left sidebar), unreachable sidebar/floating-library code, dead CSS selectors, legacy v1 smoke scripts, dead shims (`server/starter.ts`, `server/domains/cardsFsrs.ts`, `rwkvBridge.ts`, `rwkvTypes.ts`), and unused npm packages accumulated.
- **Decision**: Delete all confirmed unreachable code, dead CSS selectors, dead shims, and unused dependencies rather than preserving speculative compatibility layers. Retain `localStorage` sanitization tolerance so old persisted layout objects upgrade cleanly without crashing.

## ADR-006: Fail-Closed Security & Explicit Error Semantics on Local API
- **Status**: Accepted
- **Context**: `POST /api/folders/import` accepted arbitrary `abs_path` values outside registered external folders; `sendApiError` mapped all unexpected exceptions to HTTP `400` and leaked raw internal error messages; mutating endpoints lacked browser `Origin` CSRF checks.
- **Decision**:
  1. Restrict `importExternalDoc` to canonical `realpathSync` descendants of registered `external_folders` (with allowed text extensions).
  2. Default unexpected non-`AppError` exceptions in `sendApiError` to HTTP `500`, log full diagnostics via `server/logger.ts`, and return a safe generic client message on 5xx.
  3. Reject mutating `/api/*` requests whose `Origin` header is present and does not match a local loopback origin (`localhost` / `127.0.0.1` / `[::1]`) or the server's own `Host`.

## ADR-007: Domain-Cohesive Service & Feature Boundaries (No Grab-Bag Files)
- **Status**: Accepted
- **Context**: `server/domains/advancedService.ts` (1,549 LOC) bundled 8 unrelated domains, `v2IterationService.ts` (917 LOC) bundled 6 domains, and frontend god components mixed UI layout, shortcut orchestration, media/TTS side effects, and dialogs.
- **Decision**: Split grab-bag services and god components along true domain boundaries (each module owning one clear concept and clean public contract), preserving `SymbioteStore` facade compatibility while improving locality of change for parallel agent work.

## ADR-008: Hide-First Document Sidebar & Unified Topbar Navigation
- **Status**: Accepted
- **Context**: After rapid feature iteration, the sidebar mixed document trees with inline card rows, dense lifecycle/count/priority pills, hover text collisions, left/bottom edge hotzones that intercepted reading clicks, and a desktop floating dock duplicating mode switches; meanwhile Lexicon, Memory, and Settings accumulated multi-color pill noise and technical jargon.
- **Decision**:
  1. Keep `LibraryTree.tsx` strictly document-only (`indent + fold chevron + readable title`) with a single masked hover `⋯` action and 2 drawer tabs (`全部` / `待读`); suppress the drawer entirely on `system` / `lexicon` views and eliminate left/bottom edge hotzones.
  2. Unify primary navigation (`精读` / `复习` / `词库`) into the centered topbar with Reading scroll focus-fade, removing the desktop floating dock while retaining a compact mobile bottom bar.
  3. Enforce 90/10 monochrome calm-chrome restraint across Reading, Memory (unbiased pre-reveal canvas, 0ms instant rating grid), Lexicon, and plain-Chinese progressive-disclosure Settings with 1:1 row search.
- **Consequences**: Eliminated ~4,585 lines of dead/bloated CSS (`21,809L → 17,224L`) and lifted reading-first clarity with zero visual regressions across all 54 browser E2E assertions.

## ADR-009: Fail-Closed Multi-User Export, Quota & Proxy Trust Hardening
- **Status**: Accepted
- **Context**: Stage B audit uncovered a P0 multi-user exposure (`GET /api/export/project.zip` lacked an `owner` check), stale route strings in `quotaGuard.ts` allowing vault/batch/chunked-upload quota bypasses, blind `CF-Connecting-IP`/`X-Forwarded-*` trust enabling rate-limit/origin spoofing, raw error leakage in `pipeFileSafely`, permanent 4xx poison-pill freezes in `offlineReviewQueue`, and wedged Python stdio workers after RWKV RPC timeouts.
- **Decision**:
  1. Gate `/api/export/project.zip` strictly to `owner` (`403`, `code: 'OWNER_ONLY'`) in multi-user mode while preserving single-user local workflow.
  2. Establish `server/http/routePaths.ts` as the canonical route-path SSOT shared by routers and `quotaGuard.ts`; enforce quotas across all vault/import/batch/tag-generation endpoints and chunked uploads via streaming `setRequestByteQuota` + 30s TTL storage byte caching.
  3. Gate all forwarded proxy headers (`CF-Connecting-IP`, `X-Forwarded-For`, `X-Forwarded-Proto`, `X-Forwarded-Host`) behind explicit `LECTIO_TRUST_PROXY` (default `false` in `server/config.ts`).
  4. Propagate structured `AppError.code` / `ApiHttpError.code`, drop permanent 4xx poison pills (except `408`/`429`) in `offlineReviewQueue.ts`, and recycle wedged RWKV workers on RPC timeout (`stopUnlocked()` + rehydration).

## ADR-010: Deep-Module Decomposition & Enforceable `<1,000L` / CSS Ceiling / Orphan-File Ratchets
- **Status**: Accepted
- **Context**: Despite zero circular dependencies, 17 core backend/frontend files grew above 1,000 LOC (up to 3,344L in `ReviewStage.tsx`, 2,752L in `SystemView.tsx`, 2,566L in `ReadingAtelier.tsx`, 1,625L in `authStore.ts`, 1,570L in `safetyService.ts`, 1,266L in `src/api/client.ts`), creating high merge friction and cognitive overhead.
- **Decision**:
  1. Apply Ousterhout's Deep Modules principle & Deletion Test to decompose all 6 backend monoliths, `src/api/client.ts` (tightening raw `fetch()` SSOT solely to `src/api/http.ts`), and all 11 frontend god components into cohesive single-responsibility modules while preserving 100% of external contracts (`SymbioteStore`, `AuthStore`, `api.*`, React props, DOM selectors).
  2. Permanently lock in the gains via AST-enforced ratchets in `scripts/arch-discipline.mjs` + `scripts/css-discipline.mjs` + `test/architecture.test.ts`:
     - **Max file LOC ratchet (`<= 1,000L`)** across all `.ts`/`.tsx` files in `src/`, `server/`, `shared/` (explicit bounded allowlist solely for `shared/types.ts <= 1,220L`).
     - **Total CSS LOC ceiling (`<= 14,500L`)** across `tokens.css`, `app.css`, `reading.css` (ratcheted down from `17,500L` after Moonshot M4 slimmed CSS to `13,305L`).
     - **Orphaned source file guard**: 0 unimported `.ts`/`.tsx` files outside explicit entrypoints.
     - **Server & client hygiene guard**: 0 raw `.db.prepare()` outside LRU statement caches (`server/db/context.ts`, `server/auth/authStore.ts`); 0 raw `console.*` in `server/` (outside `standalone.ts`/`logger.ts`); 0 `console.log`/`console.debug` in `src/`.

## ADR-011: Moonshot Performance, Cognitive Scheduling & Zero-Regression Visual Convergence (M1–M5)
- **Status**: Accepted
- **Context**: Large workspaces (`2k topics / 10k cards / 50k extracts / 100k reviews`), 408 KB entry JS bundles, naive sibling-clustering SRS queues, and 17.2k lines of accumulated CSS constrained responsiveness, retention efficiency, and boot latency.
- **Decision**:
  1. **SQLite/HTTP Supercharging (M1)**: Enforce durable WAL PRAGMAs + startup `quick_check(1)`, v19 covering/partial indexes, external-content FTS5 (`rowid` triggers with `WHEN` guards + deferred body fetch), `writeFileAtomic`, revision-verified server caches, weak ETag `304 Not Modified` on `/api/snapshot` & `/api/cards`, and idempotent GET/HEAD jittered retries + 30s timeout composition + client ETag LRU in `src/api/http.ts`.
  2. **Cognitive Memory Engine (M2)**: Centralize ACT-R × Bjork RT-Fluency calibration (`[0.88, 1.12]`, parity in `engine/model.py`), O(N·W) anti-interference dispersion, Bjork flow pacer, Krashen/Nation i+1 comprehension coverage, and progressive tiered hints (`H`) in pure zero-dep `shared/cognitiveScheduler.ts`.
  3. **Micro-Bundle Boot & Immutable Serving (M3)**: Lazy-load KaTeX, `cmdk`, `sonner`, dictionaries, POS tagger, and overlays with pointer-intent/idle prefetch and AST boot-slice decoupling (`vite.config.ts`), isolate top-level panels in `<ErrorBoundary label>`, and serve hashed `/assets/*` as `immutable` Brotli/Gzip (`404 no-store` on misses).
  4. **120fps UX & CSS Ceiling Ratchet (M4–M5)**: Memoize `BlockRow`, scope long-doc vocab highlights via `IntersectionObserver`, adopt 0ms optimistic reviews with rollback + FIFO undo, consolidate CSS by `-3,938L` (`17,243L → 13,305L`), ratchet `scripts/css-discipline.mjs` ceiling permanently to `<= 14,500L`, and validate visually via 2 independent short-session `Gemini 4 Hydrogen (Medium)` hands-on CDP critique rounds (`R1: 0/1/3 → R2: 0/0/0 PASS`).

## ADR-012: 100× Realistic Scale Zero-Scan SQLite (v20–v21), Variable-Height Virtualization, Barnes-Hut Topology, `<= 800L` / Zero-Duplicate-CSS Ratchets & Ceiling Aesthetics
- **Status**: Accepted
- **Context**: Pushing Lectio to a realistic 100× complex corpus (`10k hierarchical topics · 100k cards · 200k extracts · 500k reviews · 20k vocab words · 100k occurrences · 3,000-block mega-monograph`, `~510 MiB` SQLite DB) exposed five O(N)/O(N²) scaling cliffs: (1) O(N²) `writeVaultOverviews` startup hang (`>150s`), (2) un-windowed 88–297 MiB JSON snapshot/stream payloads and full-scan/temp-B-tree SQLite queries, (3) 46k DOM nodes & 22.9 FPS scroll jank on 3,000-block monographs, (4) O(N²) `treeModel` & force-directed `topologyLayout`, and (5) subtle typography/contrast/alignment craft gaps across desktop/mobile Light/Dark surfaces.
- **Decision**:
  1. **Zero-Scan SQLite v20–v21 & Windowed Streams**: Add covering/composite indexes (`idx_review_log_rt_recent`, `idx_review_log_analytics`, `idx_vocab_occ_topic_word`, `idx_vocab_occ_word_latest`, `idx_cards_compact_cover`, `idx_extracts_topic_active_order`, `idx_cards_extract`) eliminating all full scans and temp B-trees (`0 / 0`); replace O(N²) `writeVaultOverviews` with O(N) parent-index lookup; add `buildCompactFsrsStreamFast` and O(N log K) bounded-heap `buildWindowedFsrsStreamFast` with pre-computed FSRS-6 power-law kernel + in-place `compactCardsCache` patching; wire slim on-demand boot & windowed stream parameters (`include_extracts=0`, `stream_limit=240`, `reading_queue_limit=200`).
  2. **120fps Frontend Virtualization & Barnes-Hut Canvas**: Add variable-height virtualization (`useVirtualBlocks.ts` + `BlockCanvas.tsx`), fixed-pitch virtualization (`LibraryTree.tsx`), O(N) `treeModel.ts`, and O(N log N) Barnes-Hut Quadtree + frustum-culled batched Canvas 2D (`topologyLayout.ts` + `RemNoteTopology.tsx`).
  3. **Zero-Entropy Structural Ratchets**: Decompose all 17 remaining `>800L` files so every non-allowlisted `.ts`/`.tsx` file across `src/`, `server/`, `shared/` (`258` files) sits `<= 800L` (actual max `794L`, `0` cycles, `0` orphans, `0` PII across `410+` files); tighten `scripts/arch-discipline.mjs` to `MAX_FILE_LOC = 800` and `scripts/css-discipline.mjs` to `<= 13,800L` plus a new 6th gate enforcing **`0` duplicate top-level CSS selectors**.
  4. **Ceiling Editorial Aesthetics**: Eliminate Chromium `::highlight()` descender collision via calm paper-tint learned-word washes (`showUnseenVocab: false` default while retaining 1-click lookup), lock Memory split-pane microbar alignment into `.mem-stage-main`, refine Deep-Sea Observatory Dark CTA/heatmap/telemetry contrast (`site/` harmonized under strict CSP), and converge across 4 independent real-Chrome visual audit passes (`Gemini 4 Hydrogen / medium`: `R1 0/4/7 → R2 0/0/5 → R3 0/0/1 → Sign-Off 0/0/0 PASS`).
- **Consequences**: On the `510 MiB` X100 DB, startup drops `>150,000 ms → 0.92 ms`, real-app slim boot drops `6,223 ms → 298 ms` cold / `1.13 ms` 304, windowed 100k-card stream drops `2,969 ms → 5.13 ms` warm (`187×` smaller payload), 3,000-block Chrome scroll climbs `22.9 FPS (46.3k DOM) → 58.7 FPS (1,063 DOM, 16.8 ms P50)`, and all 6 automated CI gates remain green.

---

## Pending Product / Breaking Decisions (Do NOT Auto-Execute Without User Approval)
1. **Pruned PR #7 Backend & Shared Code (`~1,450 LOC`)**: `server/domains/mediaService.ts`, `shared/mediaSync.ts`, `server/domains/outlinerAndTagTablesService.ts`, `shared/outliner.ts`, 16 routes in `advancedRoutes.ts`, and 19 `api.*` client methods have 0 UI callers in `src/` (exercised only by `test/phase123-features.test.ts`). Decide whether to keep as headless/future API or remove cleanly.
2. **`rwkv_state_precision` (`fp16` vs `fp32`)**: Settings UI and DB persist `rwkv_state_precision`, while `server/scheduler/rwkvAdapter.ts` hardcodes `--state-precision fp32` for numerical stability. Decide whether to wire the setting into Python worker spawn (with restart-on-change) or remove the UI toggle.
3. **Lockfile consolidation (`bun.lock` vs `package-lock.json`)**: Both lockfiles are checked in (CI runs `npm ci`). Confirm deleting `bun.lock` once `deploy/` and `packaging/` scripts are verified.
4. **Dual SSOT for `read_font_family` (`localStorage` vs `/api/settings`)**: Currently client `localStorage` shadows server `/api/settings` on boot. Decide whether reading typography is strictly per-device (`localStorage`) or vault-synced (`/api/settings` authoritative).
5. **Default data directory (`~/Documents/Symbiote`)**: `server/config.ts` preserves the legacy `Symbiote` folder name for existing installs. Decide whether to keep permanently or migrate to `~/Documents/Lectio` with transparent fallback.
6. **URL deep linking (`#read/<topicId>`, `#memory/planner`)**: Currently only top-level workspace mode syncs to `window.location.hash`; deeper URL routing remains a product choice deferred for explicit approval.
