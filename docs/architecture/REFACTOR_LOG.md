# Lectio Architecture De-Entropy Refactor Log & Task Pool

---

## Part II — PR #11 Cognitive-Minimal UI & Deep-Module Convergence (`feat/lectio-cognitive-minimal-ui`)

**Branch**: `feat/lectio-cognitive-minimal-ui` (from `main` @ `cf8028e` / `07cfdd3` baseline)

### Stage A & Stage B Batch Log

| Batch | Scope | Status | Commit |
|---|---|---|---|
| **Stage A (Baseline)** | Cognitive-minimal hide-first UI/UX and progressive-disclosure Settings redesign | Done | `07cfdd3` |
| **Stage A (Waves A1–A2)** | Minimal document-only `LibraryTree`, unified centered topbar nav, desktop floating dock removal, 90/10 zero-pill Memory/Lexicon/Settings alignment, `-4,228L` dead CSS purge (`21,809L → 17,581L`) | Done | `fb0d733` |
| **Stage B — B1 (Security & Reliability)** | Gate `/api/export/project.zip` to `owner` (`403 OWNER_ONLY`); canonical `server/http/routePaths.ts` SSOT; close vault/batch/chunked-upload quota bypasses + 30s dir cache; `LECTIO_TRUST_PROXY` proxy-header gate; `pipeFileSafely` safe 500 + `AppError.code`/`ApiHttpError.code`; `offlineReviewQueue` 4xx poison-pill recovery; RWKV timeout worker recycle; `dataRevision()` completeness; eliminate all raw `.db.prepare(` in domains/quota/wikiLinks | Done | `20f3453` |
| **Stage B — B2 (Dead Code, CSS & Util SSOT)** | Delete 12 dead files (`server/starter.ts`, `cardsFsrs.ts`, `bench-large.ts`, `browser-smoke.mjs`, `scripts/smoke/*`); purge remaining `-357L` dead CSS (`17,581L → 17,224L`); add `server/lib/common.ts`, `src/lib/clientEvents.ts`, `src/app/useReviewPrefs.ts`; unify `escapeRegExp`, `sha256Hex`, `decodeHtmlEntities`, `deriveChildExtractTitle`, `DAY_MS`, formatters | Done | `3c2f154` |
| **Stage B — B3 (Backend & API Deep Modules)** | Decompose `server/auth/authStore.ts` (`1,624→671L` + `authCodec`/`licenseService`/`adminService` + LRU `stmt()`), `safetyService.ts` (`1,570→47L` + `snapshotEngine`/`undoService`/`trashService`/`revisionService`), `dictLookupService.ts` (`1,114→369L` + `dictMerger`/`dictParsers`), `topicsService.ts` (`1,131→810L` + `topicBranchService`), `memoryAnalyticsService.ts` (`1,029→630L` + pure `memoryAnalyticsMath`), `src/api/client.ts` (`1,266→18L` + `http.ts` fetch SSOT + 5 domain slices) | Done | `fec3e6a` |
| **Stage B — B4 (Frontend Deep Modules)** | Decompose all 11 frontend god files strictly `<950L`: `ReviewStage` (`3,317→894L`), `ReadingAtelier` (`2,560→826L`), `SystemView` (`2,733→531L`), `RemNoteTopology` (`1,627→677L`), `PlannerStudio` (`1,481→251L`), `LexiconStudio` (`1,214→564L`), `App` (`1,182→638L`), `useStore` (`1,138→615L`), `MemoryObservatory` (`1,096→568L`), `CardReaderView` (`924→526L`), `AdminConsoleSection` (`884→261L`) | Done | `ef32c54` |
| **Stage B — B5 (Enforceable Gates & Docs)** | Upgrade `scripts/css-discipline.mjs` (`<= 17,500L` CSS ceiling), `scripts/arch-discipline.mjs` (orphan-file guard, raw `.db.prepare()` & `console.*` hygiene guard, `<= 1,000L` file LOC ratchet) & `test/architecture.test.ts`; sync `docs/architecture/{ARCHITECTURE_MAP,ADR,REFACTOR_LOG}.md`; full 5-gate verification | Done | `a78da0a` |
| **Stage B — B6 (Cold-Eyes Review Fixes)** | Preserve offline review queue on `401`/`403` auth expiry (`isPermanentClientError`), notify dropped offline items via `toast` in `App.tsx`, add `CLIENT_EVENTS.OFFLINE_QUEUE_CHANGED` SSOT (`offlineReviewQueue.ts` + `PWAControls.tsx`), fix `ARCHITECTURE_MAP.md` route/auth filenames, add `401`/`403` regression tests | Done | `8157055` |
| **Stage C (Infinite-Nesting Tree & Editorial Polish)** | Restore `Folder → Document → Extract → Card` infinite-nesting sidebar taxonomy with smooth hover mask, elevate whole-UI Stone-Paper/Observatory craft across Reading, Margin, Review, Lexicon & Settings (`56/56` browser E2E, 10 Light/Dark screenshots) | Done | `b4e94b7` |
| **Moonshot M1 (Backend Perf & Durability)** | SQLite WAL/PRAGMAs + startup `quick_check(1)`, v19 migration (9 covering/partial indexes + external-content FTS5 `rowid` triggers with `WHEN` guards), `writeFileAtomic`, revision-cached `getSnapshot`/`listTopics`/`listExtracts`/`buildLinkIndex`, O(log N) single-block edit fast path, weak ETag `304` on `/api/snapshot` (`0.144 ms` handler, `15,088×` vs 200 / `1,006×` loopback) & `/api/cards` (`0.086 ms`, `3,519×`), FTS5 cards `17.9×`, resilient `src/api/http.ts` GET/HEAD jittered retries + 30s timeout + ETag LRU | Done | `f02d593` |
| **Moonshot M2 (Cognitive Memory Scheduler)** | Pure `shared/cognitiveScheduler.ts` + live TS/Python `engine/model.py` parity: ACT-R × Bjork RT-Fluency (`[0.88, 1.12]`), O(N·W) anti-interference dispersion (`-99.2%` extract / `-90.9%` topic collisions), Bjork flow pacer & fatigue nudge, Krashen/Nation i+1 coverage, progressive tiered hints `H` (500-card × 60-day multi-user simulation: `+3.96 pp` Day-60 retention, `+17.7%` retained cards/min) | Done | `fd64d39` |
| **Moonshot M3 (Micro-Bundle & Immutable Brotli)** | Zero-KaTeX/cmdk/sonner/vocabDict/posTagger boot (`index-*.js` `408.5 KB → 242.9 KB` `-40.5%`, `76.4 KB` Brotli; full boot wire `-20.5%`; PWA precache `-144.4 KB`), AST boot-slice decoupling (`vite.config.ts`), pointer-intent/idle prefetch, per-panel `<ErrorBoundary label>`, immutable `/assets/*` Brotli/Gzip serving (`404 no-store` on misses) | Done | `141c573` |
| **Moonshot M4 (120fps UX & `-3.9k` CSS Slimming)** | Memoized `BlockRow` (`0` sibling re-renders) + `content-visibility: auto` + `pagehide` keepalive flush, `IntersectionObserver` viewport vocab highlights, 0ms optimistic review + `H` progressive hints, i+1 meters + `0.72×` shadowing + 1-click `语境例句挖空卡`, CSS slimmed `17,243L → 13,305L` (`-3,938L`), converged via 2 rounds of independent `Gemini 4 Hydrogen (Medium)` hands-on CDP critique (`R1: 0/1/3 → R2: 0/0/0 PASS`) | Done | `a964f73` |
| **Moonshot M5 (CSS Ratchet & Living Docs)** | Ratchet `scripts/css-discipline.mjs` CSS ceiling `17,500L → 14,500L` (`-39.0%` vs PR #11 peak `21,809L`); sync `ARCHITECTURE_MAP.md`, `ADR.md`, `REFACTOR_LOG.md`; full 6-gate verification on clean HEAD | Done | *(this commit)* |

### PR #11 Cumulative Metrics Snapshot (`07cfdd3` Baseline → Post-Moonshot M5)

| Metric | Baseline (`07cfdd3`) | Post-Stage B (`a78da0a`) | Post-Moonshot (M5) |
|---|---|---|---|
| Total CSS LOC (`tokens` + `app` + `reading`) | 21,809 LOC | 17,224 LOC (`<= 17,500L`) | **13,305 LOC** (`-8,504L` / `-39.0%`, enforced `<= 14,500L`) |
| Entry `index-*.js` (raw / gzip / brotli) | — | `408.5 KB` / `141.5 KB` / `126.3 KB` | **`242.9 KB` / `83.9 KB` / `76.4 KB`** (`-40.5%` raw / `-39.5%` br) |
| Full Boot Wire Payload (JS + CSS, brotli) | — | `239.1 KB` | **`190.0 KB`** (`-20.5%`, `0 B` KaTeX/cmdk/sonner/vocabDict) |
| T3 `GET /api/snapshot` `304` / `searchAll` (10k cards) | `2,172.6 ms` / `14.12 ms` | — | **`0.144 ms`** (`15,088×`) / **`0.79 ms`** (`17.9×`) |
| Cognitive Scheduler (500 cards × 60d sim) | Naive due-order FSRS-6 | — | **`-99.2%`** extract collisions · **`+3.96 pp`** retention · **`+17.7%`** cards/min |
| Source files `> 1,000 LOC` (`src/`, `server/`, `shared/`) | 17 monoliths (max `3,344L`) | 1 allowlisted (`shared/types.ts`) | **1 allowlisted** (`shared/types.ts` `1,208L`; max non-allowlisted `<= 975L`) |
| Circular deps / layer / SSOT / orphan / hygiene violations | Unchecked | 0 across all 8 AST gates | **0 across all 8 AST gates** |
| Independent Hands-On Visual Critique (Light/Dark, 4 viewports) | — | — | **2-round `Gemini 4 Hydrogen (Medium)` CDP PASS (`0 / 0 / 0`)** |

---

## Part I — Historical Archive (`refactor/arch-de-entropy`, from `main` @ `aa9fd67`)

| Batch | Scope | Status | Commit |
|---|---|---|---|
| **Batch 0** | Full-codebase 4-agent discovery, `ARCHITECTURE_MAP.md`, `ADR.md`, `REFACTOR_LOG.md`, baseline verification | Done | `a1637d8` |
| **Batch 1** | P0 Correctness, Security (`importExternalDoc`, `sendApiError` 500, CSRF Origin), Engine Crash Hydration, Cache Integrity, Frontend P0 Loops | Done | `549b4a5` |
| **Batch 2** | SSOT: `server/config.ts`, `server/logger.ts`, `shared/constants.ts`, `shared/parser.ts`, `src/lib/storage.ts`, `speech.ts`, `dom.ts`, `domTextMap.ts`, `Formatters.ts`, `api/client.ts` | Done | `7726e3c` |
| **Batch 3** | Zero Cycles & Layer DAG + Deletion Test Purge (legacy sidebar dead code, `server/mirror.ts` dead sync, shims, ~1,497 LOC dead CSS, unused npm deps) | Done | `f94ba31` |
| **Batch 4** | Backend Deep-Module Cohesion: split `advancedService.ts` & `v2IterationService.ts` into 7 cohesive domain services | Done | `2e0ca66` |
| **Batch 5** | Frontend Cohesion & State Simplification: canonical `emitToast`, unified `NotesStudio` on `useAutosave`, decomposed `ReadingMargin` | Done | `da444fc` |
| **Batch 6** | Enforceable Architecture Gates: `scripts/arch-discipline.mjs`, `test/architecture.test.ts`, `.github/workflows/ci.yml` | Done | `3b3b5d7` |
| **Batch 7** | Independent Cold-Eyes Review (`REQUEST CHANGES` → 4 P1 + 4 P2 fixed, full TypeScript AST `arch-discipline.mjs`) → Re-Review **APPROVE** | Done | Merged to `main` |
