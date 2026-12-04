# Lectio Architecture Map (Authoritative Living Map)

> Authoritative living map of the **Lectio** (`lectio.wiki`, repo formerly Symbiote) codebase on `feat/zenith-100x-zero-entropy`.
> Updated at the end of every architecture refactor batch and enforced statically via `npm run check` and `test/architecture.test.ts`.

---

## 1. Layer Topology & Enforced Dependency DAG

```
┌────────────────────────────────────────────────────────────────────────────┐
│  shared/   (Zero external dependencies — Pure TypeScript domain core)      │
│  constants.ts · types.ts · vaultTypes.ts · parser.ts · vocab.ts ·          │
│  cognitiveScheduler.ts · cognitiveHintsAndFlow.ts · posTagger.ts ·         │
│  lemmatizer.ts · knowledgeTree.ts · supermemo18.ts · ...                   │
└──────────────────▲──────────────────────────────────────▲──────────────────┘
                   │                                      │
   ┌───────────────┴──────────────────┐    ┌──────────────┴──────────────────┐
   │  Frontend (src/)                 │    │  Backend (server/)              │
   │  (Zero server/ imports)          │    │  (Zero src/ imports)            │
   ├──────────────────────────────────┤    ├─────────────────────────────────┤
   │  src/lib/                        │    │  server/config.ts (env SSOT)    │
   │    storage.ts (Web Storage SSOT) │    │  server/logger.ts (log SSOT)    │
   │    clientEvents.ts (Event SSOT)  │    │  server/errors.ts (AppError)    │
   │    speech.ts · dom.ts · domText  │    │  server/lib/common.ts (pure)    │
   │    offlineReviewQueue.ts         │    │  server/db/                     │
   │  src/api/                        │    │    schema · migrations{,Late}   │
   │    http.ts (Sole fetch() SSOT)   │    │    context{,Helpers} (LRU cache)│
   │    contentApi · memoryApi        │    │    rows · wikiLinks             │
   │    vocabApi · authAdminApi       │    │  server/auth/                   │
   │    systemApi · client.ts (18L)   │    │    authCodec · licenseService   │
   │  src/ui/                         │    │    adminService · authStore     │
   │    Dialog · Primitives · Toast   │    │    quotaGuard · storePool       │
   │    FloatingPanel · Formatters    │    │  server/scheduler/              │
   │    dockGeometry · motion         │    │    fsrsAdapter · rwkvAdapter    │
   │  src/features/* (all <= 800L)    │    │    engineManager                │
   │    reading · memory · editor     │    │  server/domains/ (all <= 800L)  │
   │    studio · library · system     │    │    topics{,Query,Branch}        │
   │    auth                          │    │    cards{,Query} · streamAndCrv │
   │  src/app/ (Shell & Hooks <= 800L)│    │    dict{Merger,Parsers,Lookup}  │
   │    App · KnowledgeDrawer         │    │    memoryAnalytics{Math,        │
   │    useStore · useAuthState       │    │      Activity,Topology,Service} │
   │    useWorkspaceNav · LibraryTree │    │    safety -> {snapshotEngine,   │
   │    LibraryTree{Row,Dialogs}      │    │      undo,trash,revision}       │
   │    useApp{Shortcuts,Commands,VP} │    │    reviews · extracts · vocab   │
   │    use{Reading,Review}Prefs      │    │    planner · subsets · semantic │
   └──────────────────────────────────┘    │  server/vault/                  │
                                           │  server/store.ts (facade)       │
                                           │  server/http/                   │
                                           │    routePaths.ts (Route SSOT)   │
                                           │    httpUtils · authRoutes       │
                                           │    contentRoutes · vaultRoutes  │
                                           │    safetyAndFontRoutes · v2     │
                                           │    adminRoutes · advancedRoutes │
                                           │  server/router.ts · standalone  │
                                           └──────────────▲──────────────────┘
                                                          │ stdio JSON-RPC
                                           ┌──────────────┴──────────────────┐
                                           │  engine/ (Python RWKV-7)        │
                                           └─────────────────────────────────┘
```

### Enforced Dependency & Hygiene Invariants (`scripts/arch-discipline.mjs` + `scripts/css-discipline.mjs`)
1. `shared/` imports ONLY from `shared/` (zero Node stdlib, zero DOM, zero `src/`, zero `server/`).
2. `src/` NEVER imports from `server/`; `server/` NEVER imports from `src/` (only `vite.config.ts` bridges dev middleware).
3. `src/lib/` NEVER imports upward from `src/app/`, `src/features/`, or `src/ui/`.
4. `src/ui/` imports ONLY from `src/ui/`, `src/lib/`, `shared/` (never `src/app/`, `src/features/`, `src/api/`).
5. `src/api/` imports ONLY from `src/api/`, `src/lib/`, `shared/`.
6. `server/domains/` NEVER imports from `server/http/`.
7. `src/features/editor/` NEVER imports from `src/features/reading/`.
8. **Zero circular dependencies** across all modules in `shared/`, `src/`, and `server/`.
9. **Zero orphaned `.ts`/`.tsx` files** in `src/`, `server/`, `shared/` outside explicit entrypoints (`src/main.tsx`, `src/vite-env.d.ts`, `server/standalone.ts`, `server/index.ts`).
10. **Max file LOC ratchet**: every `.ts`/`.tsx` file in `src/`, `server/`, `shared/` is `<= 800L` (actual max `794L`; explicitly bounded allowlist: `shared/types.ts <= 1,220L`, currently `1,208L`).
11. **Server & client hygiene**: zero raw `.db.prepare()` outside the two LRU statement caches (`server/db/context.ts`, `server/auth/authStore.ts`); zero raw `console.*` in `server/` (outside `server/standalone.ts` banner & `server/logger.ts`); zero stray `console.log`/`console.debug` in `src/`; zero PII patterns across `410+` scanned repo files.
12. **CSS ceiling & craft ratchet**: exactly 3 files in `src/styles/` (`tokens.css`, `app.css`, `reading.css`), total CSS LOC `<= 13,800L` (currently `13,421L`, `-38.5%` vs PR #11 peak `21,809L`), **`0` duplicate top-level CSS selectors**, `0 !important`, `<= 4` `font-family` declarations, `0 <input type="range">`, `0` undefined `var(--*)`, `0` raw `vh` units, `0` narrow `toast` props.

---

## 2. Single Source of Truth (SSOT) Ownership Map

| Domain | Canonical Authority | Enforced Rule |
|---|---|---|
| Environment variables, trust proxy & server limits | `server/config.ts` | Zero `process.env` outside `server/config.ts` |
| HTTP route paths & regex patterns | `server/http/routePaths.ts` | Shared by `router.ts`, `vaultRoutes.ts`, `contentRoutes.ts`, `quotaGuard.ts` |
| Pure Node utilities (`sha256Hex`, `decodeHtmlEntities`) | `server/lib/common.ts` | Zero duplicated crypto/HTML entity decoders across `server/` |
| Structured server logging | `server/logger.ts` | Zero raw `console.*` in `server/` outside `server/standalone.ts` banner |
| SQLite prepared statements & atomic I/O | `server/db/context.ts` + `contextHelpers.ts` (`StoreContext.stmt`, `getCachedStatement`, `writeFileAtomic`, WAL/v21 PRAGMAs) & `server/auth/authStore.ts` (`AuthStore.stmt`) | Zero raw `.db.prepare()` anywhere else in `server/` |
| Cognitive memory scheduler & L2 i+1 core | `shared/cognitiveScheduler.ts` + `cognitiveHintsAndFlow.ts` (+ `engine/model.py` parity) | Pure zero-dep TS module (RT-Fluency `[0.88, 1.12]`, O(N·W) anti-interference dispersion, flow pacer, i+1 coverage, progressive hints `H`) |
| Domain constants, bounds & enum tuples | `shared/constants.ts` + `shared/types.ts` | Zero duplicate exported interfaces across `shared/` vs `src/`/`server/` |
| Cloze & WikiLink parsing | `shared/parser.ts` | Zero inline cloze/wiki regex re-implementations |
| Frontend HTTP transport | `src/api/http.ts` | Sole raw `fetch()` call site across `src/` (AST-enforced; GET/HEAD exponential retry w/ jitter, 30s timeout composition, client ETag `304` LRU) |
| Frontend typed API facade | `src/api/client.ts` (`contentApi`, `memoryApi`, `vocabApi`, `authAdminApi`, `systemApi`) | Clean domain slices `< 300L`, `18L` canonical barrel preserving 145 `api.*` methods |
| Browser Web Storage persistence | `src/lib/storage.ts` | Zero direct `localStorage`/`sessionStorage` outside `src/lib/storage.ts` |
| Typed client custom events & review prefs | `src/lib/clientEvents.ts` + `src/app/useReviewPrefs.ts` | Zero ad-hoc `CustomEvent` string literals |
| Web Speech & Dict Audio | `src/lib/speech.ts` | Single TTS & dictionary playback engine |
| DOM & highlight text-offset helpers | `src/lib/dom.ts` + `src/lib/domTextMap.ts` | Shared by `BlockCanvas`, `useVocabHighlights`, `usePosHighlights` |
| UI design tokens, CSS & z-index scale | `src/styles/{tokens,app,reading}.css` | `<= 13,800L` total CSS, `0` duplicate top-level selectors, `0 !important`, `0` undefined vars, `0` raw `vh` |
| Confirmation & prompt dialogs | `src/ui/Dialog.tsx` | Zero `window.confirm`/`alert`/`prompt` in `src/` |
| Toast notifications & shared formatters | `src/ui/Toast.tsx` + `src/ui/Formatters.ts` | Full `ToastFn` everywhere; canonical date/size formatters |

---

## 3. Decomposed Deep-Module & 100× Scale Capability Map (Post-Zenith 100×)

### Shared & Engine Core
- **`shared/cognitiveScheduler.ts` + `shared/cognitiveHintsAndFlow.ts`** & **`engine/model.py`**: ACT-R × Bjork RT-Fluency calibration (`[0.88, 1.12]` bit-parity across TS FSRS-6 & Python RWKV), O(N·W) anti-interference sibling/lexical dispersion (`-99.2%` extract / `-90.9%` topic collisions), Bjork flow pacer & fatigue nudge, Krashen/Nation i+1 coverage (`analyzeComprehensionCoverage`), and progressive tiered hints (`H`).

### Backend Deep Modules & 100× Zero-Scan SQLite Layer
- **`server/db/`**: `context.ts` + `contextHelpers.ts` (durable WAL/PRAGMAs, startup `quick_check(1)`, `writeFileAtomic`, monotonic `cacheRevision()`/`httpCacheTag()`, LRU `stmt()`, `compactCardsCache` / `joinedCardsCache`), `migrations.ts` + `migrationsLate.ts` (`SCHEMA_VERSION = 21`, v20–v21 covering indexes: `idx_review_log_rt_recent`, `idx_review_log_analytics`, `idx_vocab_occ_topic_word`, `idx_vocab_occ_word_latest`, `idx_cards_compact_cover`, `idx_extracts_topic_active_order`, `idx_cards_extract`, achieving **`0` full table scans / `0` temp B-trees** across all 12 hot queries).
- **`server/scheduler/fsrsAdapter.ts`**: Pre-computed FSRS-6 power-law decay kernel (`getFsrsKernel`) + monotonic forgetting-curve invariant (`t > 0 => R(t) < 1`).
- **`server/http/httpUtils.ts` & `server/router.ts`**: Weak ETag `304 Not Modified` on `/api/snapshot` & `/api/cards`, slim snapshot/stream query parameters (`include_extracts=0`, `stream_limit=240`, `reading_queue_limit=200`), pre-serialized immutable cache responses; `server/standalone.ts` serves immutable `/assets/*` with Brotli/Gzip caching and `404 no-store` for missing assets.
- **`server/auth/`**: `authCodec.ts` → `licenseService.ts` → `adminService.ts` → `authStore.ts` (all `<= 800L`).
- **`server/domains/safetyService.ts` (`47L` barrel)**: `snapshotEngine.ts` → `undoService.ts` → `trashService.ts` & `revisionService.ts`.
- **`server/domains/dictLookupService.ts`**: `dictMerger.ts` → `dictParsers.ts` → `dictLookupService.ts`.
- **`server/domains/topicsService.ts`, `topicsQueryService.ts`, `topicBranchService.ts`, `linksAndSearch.ts`**: Revision-cached `listTopics`/`buildLinkIndex`, O(log N) single-block edit fast path, external-content FTS5 `rowid DESC` search + deferred body fetch, O(N) `vaultOverviews.ts` (eliminating O(N²) startup hang).
- **`server/domains/cardsService.ts`, `cardsQueryService.ts`, `reviewsService.ts`, `streamAndCurve.ts`**: Zero-join `buildCompactFsrsStreamFast` + bounded top-K max-heap `buildWindowedFsrsStreamFast` (`O(N log K)`), in-place `compactCardsCache` patching after review submit/undo, live rolling median RT fluency calibration & cognitive flow dispersion.
- **`server/domains/memoryAnalyticsService.ts`**: Decomposed into `memoryAnalyticsMath.ts`, `memoryAnalyticsActivity.ts` (shared `finalizeReviewActivityStats`), `memoryAnalyticsTopology.ts`, and `memoryAnalyticsService.ts` (all `<= 800L`, `11.4 ms` warm on 500k reviews).
- **`server/textbook.ts` + `server/textbookAssets.ts`**: Acyclic textbook seeder & assets.

### Frontend Deep Modules & 120fps Virtualized Runtime
- **`vite.config.ts`**: AST boot-slice decoupling (`splitBootSlicesPlugin` for `posTagger`, `treeModel`, `cognitiveScheduler`), zero-KaTeX/cmdk/sonner/vocabDict/posTagger boot, explicit `modulePreload` filtering.
- **`src/api/`**: `http.ts` (sole `fetch()` SSOT with idempotent GET/HEAD jittered retries, 30s timeout signal composition & bounded ETag `304` LRU), `contentApi.ts`, `memoryApi.ts`, `vocabApi.ts`, `authAdminApi.ts`, `systemApi.ts`, `client.ts` (`18L`).
- **`src/features/editor/`**: Memoized `BlockRow.tsx` (`0` sibling re-renders), `useVirtualBlocks.ts` + `BlockCanvas.tsx` (true variable-height Fenwick/prefix-sum virtualization keeping 3,000-block monographs at `~22 .blk` DOM nodes & `58.7 FPS` / `16.8 ms` P50 frame time), `useAutosave.ts` (`visibilitychange` / `pagehide` keepalive flush).
- **`src/features/memory/`**: `ReviewStage.tsx` + `ReviewStageMicrobar.tsx` + `reviewUtils.ts` + `useReviewSession.ts` + `useReviewAuxEffects.ts` (0ms optimistic rating + FIFO undo + flow pacer) + `ReviewCardCanvas.tsx` + `ReviewCardActions.tsx` (tiered `H` progressive hints, Hide-First Sanctuary, 0 pre-reveal telemetry) + `ReviewDialogs.tsx`; `CardLibraryPanel.tsx` + `CardLibraryRow.tsx`; `RemNoteTopology.tsx` + `topologyLayout.ts` (Barnes-Hut O(N log N) Quadtree + frustum-culled batched Canvas 2D) + `TopologyInspector.tsx`; `PlannerStudio.tsx` + `Planner{Daily,Rhythm,Subsets}Tab.tsx`; `MemoryObservatory.tsx` + `ObservatoryCharts.tsx` + `ObservatoryActivityCharts.tsx` + `ForgettingCurveLab.tsx`.
- **`src/features/reading/`**: `ReadingAtelier.tsx` + `useReadingShortcuts.ts` + `ReadingHeaderBar.tsx` + `MarginVocabTab.tsx` + `VocabPopover.tsx` + `VocabPopoverDict.tsx` + `useVocabHighlights.ts` (fine-press paper-tint `CSS.highlights` with zero descender collision + viewport scoping) + `useReading{Vocab,Overlays,Document,Scroll,Audio,Find}.ts`; `CardReaderView.tsx` + `CardReaderEditorPane.tsx`.
- **`src/features/system/` & `src/features/studio/`**: `SystemView.tsx` + `settingsSearchIndex.ts` + `{Appearance,ReadingVocab,EngineMemory,DataWorkspace}SettingsPanel.tsx`; `AdminConsoleSection.tsx` + `AdminLicenseManager.tsx` + `AdminUserEditDialog.tsx`; `LexiconStudio.tsx` + `LexiconWordDetail.tsx`.
- **`src/app/` & `src/ui/`**: `App.tsx` + `KnowledgeDrawer.tsx` (per-panel `<ErrorBoundary label>`, pointer-intent & idle prefetch, lazy modals/margins) + `useApp{Shortcuts,Commands,Viewport}.ts`; `useStore.ts` (slim on-demand boot & windowed stream) + `useAuthState.ts` + `useWorkspaceNav.ts` + `useUndoHistory.ts`; `LibraryTree.tsx` + `LibraryTreeRow.tsx` + `LibraryTreeDialogs.tsx` + O(N) `treeModel.ts` (fixed-pitch virtualized infinite-nesting `Folder → Document → Extract → Card` tree).
