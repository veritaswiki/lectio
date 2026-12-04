# Lectio Architecture Map (Authoritative Living Map)

> Authoritative living map of the **Lectio** (`lectio.wiki`, repo formerly Symbiote) codebase on `feat/lectio-cognitive-minimal-ui`.
> Updated at the end of every architecture refactor batch and enforced statically via `npm run check` and `test/architecture.test.ts`.

---

## 1. Layer Topology & Enforced Dependency DAG

```
┌────────────────────────────────────────────────────────────────────────────┐
│  shared/   (Zero external dependencies — Pure TypeScript domain core)      │
│  constants.ts · types.ts · vaultTypes.ts · parser.ts · vocab.ts ·          │
│  cognitiveScheduler.ts · posTagger.ts · lemmatizer.ts · knowledgeTree · ...│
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
   │  src/api/                        │    │    schema · migrations · rows   │
   │    http.ts (Sole fetch() SSOT)   │    │    context (LRU stmt cache)     │
   │    contentApi · memoryApi        │    │    wikiLinks                    │
   │    vocabApi · authAdminApi       │    │  server/auth/                   │
   │    systemApi · client.ts (18L)   │    │    authCodec · licenseService   │
   │  src/ui/                         │    │    adminService · authStore     │
   │    Dialog · Primitives · Toast   │    │    quotaGuard · storePool       │
   │    FloatingPanel · Formatters    │    │  server/scheduler/              │
   │    dockGeometry · motion         │    │    fsrsAdapter · rwkvAdapter    │
   │  src/features/* (all <1,000L)    │    │    engineManager                │
   │    reading · memory · editor     │    │  server/domains/ (all <1,000L)  │
   │    studio · library · system     │    │    topics · topicBranch · cards │
   │    auth                          │    │    dict{Merger,Parsers,Lookup}  │
   │  src/app/ (Shell & Hooks <1,000L)│    │    memoryAnalytics{Math,Service}│
   │    App · useStore · useAuthState │    │    safety -> {snapshotEngine,   │
   │    useWorkspaceNav · LibraryTree │    │      undo,trash,revision}       │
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
10. **Max file LOC ratchet**: every `.ts`/`.tsx` file in `src/`, `server/`, `shared/` is `<= 1,000L` (explicitly bounded allowlist: `shared/types.ts <= 1,220L`, currently `1,208L`).
11. **Server & client hygiene**: zero raw `.db.prepare()` outside the two LRU statement caches (`server/db/context.ts`, `server/auth/authStore.ts`); zero raw `console.*` in `server/` (outside `server/standalone.ts` banner & `server/logger.ts`); zero stray `console.log`/`console.debug` in `src/`.
12. **CSS ceiling & craft ratchet**: exactly 3 files in `src/styles/` (`tokens.css`, `app.css`, `reading.css`), total CSS LOC `<= 14,500L` (currently `13,305L`, `-39.0%` vs PR #11 peak `21,809L`), `0 !important`, `<= 4` `font-family` declarations, `0 <input type="range">`, `0` undefined `var(--*)`, `0` raw `vh` units, `0` narrow `toast` props.

---

## 2. Single Source of Truth (SSOT) Ownership Map

| Domain | Canonical Authority | Enforced Rule |
|---|---|---|
| Environment variables, trust proxy & server limits | `server/config.ts` | Zero `process.env` outside `server/config.ts` |
| HTTP route paths & regex patterns | `server/http/routePaths.ts` | Shared by `router.ts`, `vaultRoutes.ts`, `contentRoutes.ts`, `quotaGuard.ts` |
| Pure Node utilities (`sha256Hex`, `decodeHtmlEntities`) | `server/lib/common.ts` | Zero duplicated crypto/HTML entity decoders across `server/` |
| Structured server logging | `server/logger.ts` | Zero raw `console.*` in `server/` outside `server/standalone.ts` banner |
| SQLite prepared statements & atomic I/O | `server/db/context.ts` (`StoreContext.stmt`, `getCachedStatement`, `writeFileAtomic`, WAL/v19 PRAGMAs) & `server/auth/authStore.ts` (`AuthStore.stmt`) | Zero raw `.db.prepare()` anywhere else in `server/` |
| Cognitive memory scheduler & L2 i+1 core | `shared/cognitiveScheduler.ts` (+ `engine/model.py` parity) | Pure zero-dep TS module (RT-Fluency `[0.88, 1.12]`, O(N·W) anti-interference dispersion, flow pacer, i+1 coverage, progressive hints `H`) |
| Domain constants, bounds & enum tuples | `shared/constants.ts` + `shared/types.ts` | Zero duplicate exported interfaces across `shared/` vs `src/`/`server/` |
| Cloze & WikiLink parsing | `shared/parser.ts` | Zero inline cloze/wiki regex re-implementations |
| Frontend HTTP transport | `src/api/http.ts` | Sole raw `fetch()` call site across `src/` (AST-enforced; GET/HEAD exponential retry w/ jitter, 30s timeout composition, client ETag `304` LRU) |
| Frontend typed API facade | `src/api/client.ts` (`contentApi`, `memoryApi`, `vocabApi`, `authAdminApi`, `systemApi`) | Clean domain slices `< 300L`, `18L` canonical barrel preserving 145 `api.*` methods |
| Browser Web Storage persistence | `src/lib/storage.ts` | Zero direct `localStorage`/`sessionStorage` outside `src/lib/storage.ts` |
| Typed client custom events & review prefs | `src/lib/clientEvents.ts` + `src/app/useReviewPrefs.ts` | Zero ad-hoc `CustomEvent` string literals |
| Web Speech & Dict Audio | `src/lib/speech.ts` | Single TTS & dictionary playback engine |
| DOM & highlight text-offset helpers | `src/lib/dom.ts` + `src/lib/domTextMap.ts` | Shared by `BlockCanvas`, `useVocabHighlights`, `usePosHighlights` |
| UI design tokens, CSS & z-index scale | `src/styles/{tokens,app,reading}.css` | `<= 14,500L` total CSS, `0 !important`, `0` undefined vars, `0` raw `vh` |
| Confirmation & prompt dialogs | `src/ui/Dialog.tsx` | Zero `window.confirm`/`alert`/`prompt` in `src/` |
| Toast notifications & shared formatters | `src/ui/Toast.tsx` + `src/ui/Formatters.ts` | Full `ToastFn` everywhere; canonical date/size formatters |

---

## 3. Decomposed Deep-Module & Moonshot Capability Map (Post-Moonshot Convergence)

### Shared & Engine Core
- **`shared/cognitiveScheduler.ts` (`957L`)** & **`engine/model.py` (`789L`)**: ACT-R × Bjork RT-Fluency calibration (`[0.88, 1.12]` bit-parity across TS FSRS-6 & Python RWKV), O(N·W) anti-interference sibling/lexical dispersion (`-99.2%` extract / `-90.9%` topic collisions), Bjork flow pacer & fatigue nudge, Krashen/Nation i+1 coverage (`analyzeComprehensionCoverage`), and progressive tiered hints (`H`).

### Backend Deep Modules & Performance Layer
- **`server/db/`**: `context.ts` (`664L`, durable WAL/PRAGMAs, startup `quick_check(1)`, `writeFileAtomic`, monotonic `cacheRevision()`/`httpCacheTag()`, LRU `stmt()`), `migrations.ts` (`828L`, `SCHEMA_VERSION = 19`, 9 covering/partial indexes + external-content FTS5 `rowid` triggers with `WHEN` guards).
- **`server/http/httpUtils.ts` (`602L`) & `server/router.ts` (`533L`)**: weak ETag `304 Not Modified` on `GET /api/snapshot` (`0.144 ms` handler) and `GET /api/cards` (`0.086 ms` handler); `server/standalone.ts` (`242L`) serves immutable `/assets/*` with Brotli/Gzip caching and `404 no-store` for missing assets.
- **`server/auth/`**: `authCodec.ts` (`396L`, scrypt/token hashing, validation, tier capabilities) → `licenseService.ts` (`389L`, invite & license redemption) → `adminService.ts` (`259L`, owner console) → `authStore.ts` (`671L`, DB migrations, LRU `stmt()`, user/session/token repo & facade).
- **`server/domains/safetyService.ts` (`47L` barrel)**: `snapshotEngine.ts` (`628L`) → `undoService.ts` (`226L`) → `trashService.ts` (`250L`) & `revisionService.ts` (`495L`).
- **`server/domains/dictLookupService.ts` (`369L`)**: `dictMerger.ts` (`345L`, normalization/POS merge) → `dictParsers.ts` (`428L`, Iciba/Youdao/DictCn/MyMemory) → `dictLookupService.ts` (HTTP orchestration & SQLite `dict_cache`).
- **`server/domains/topicsService.ts` (`961L`) & `linksAndSearch.ts` (`397L`)**: `topicBranchService.ts` (`371L`); revision-cached `listTopics`/`buildLinkIndex`, O(log N) single-block edit fast path, external-content FTS5 `rowid DESC` search + deferred body fetch.
- **`server/domains/cardsService.ts` (`872L`), `reviewsService.ts` (`372L`), `streamAndCurve.ts` (`179L`)**: live rolling median RT fluency calibration & cognitive flow queue dispersion.
- **`server/domains/memoryAnalyticsService.ts` (`630L`)**: extracted `memoryAnalyticsMath.ts` (`604L`, pure zero-SQLite deterministic statistics, S-R-D phase space, heatmap, workload forecast, interval histogram, aggregate forgetting curve).

### Frontend Deep Modules & Boot-Sliced Runtime
- **`vite.config.ts` (`259L`)**: AST boot-slice decoupling (`splitBootSlicesPlugin` for `posTagger`, `treeModel`, `cognitiveScheduler`), zero-KaTeX/cmdk/sonner/vocabDict/posTagger boot (`index-*.js` `242.9 KB` raw / `76.4 KB` Brotli, `-40.5%`), explicit `modulePreload` filtering.
- **`src/api/`**: `http.ts` (`359L`, sole `fetch()` SSOT with idempotent GET/HEAD jittered retries, 30s timeout signal composition & bounded ETag `304` LRU), `contentApi.ts`, `memoryApi.ts`, `vocabApi.ts`, `authAdminApi.ts`, `systemApi.ts`, `client.ts` (`18L`).
- **`src/features/editor/`**: memoized `BlockRow.tsx` (`0` sibling re-renders), `BlockCanvas.tsx` (stable ref callbacks + `content-visibility: auto` on `>60` blocks), `useAutosave.ts` (`visibilitychange` / `pagehide` keepalive flush).
- **`src/features/memory/`**: `ReviewStage.tsx` + `reviewUtils.ts` + `useReviewSession.ts` (0ms optimistic rating + FIFO undo + flow pacer) + `ReviewCardCanvas.tsx` (tiered `H` progressive hints, 0 pre-reveal telemetry) + `ReviewDialogs.tsx`; `RemNoteTopology.tsx` + `topologyLayout.ts` + `TopologyInspector.tsx`; `PlannerStudio.tsx` + `Planner{Daily,Rhythm,Subsets}Tab.tsx`; `MemoryObservatory.tsx` + `ForgettingCurveLab.tsx`.
- **`src/features/reading/`**: `ReadingAtelier.tsx` + `ReadingHeaderBar.tsx` (i+1 meter inside `.doc-info-pop`) + `MarginVocabTab.tsx` (i+1 leverage ranking) + `VocabPopover.tsx` (`1.0×`/`0.72×` shadowing + 1-click `语境例句挖空卡`) + `useVocabHighlights.ts` (`IntersectionObserver` viewport scoping on `>80` blocks) + `useReading{Vocab,Overlays,Document,Scroll,Audio,Find}.ts`; `CardReaderView.tsx` + `CardReaderEditorPane.tsx`.
- **`src/features/system/` & `src/features/studio/`**: `SystemView.tsx` + `settingsSearchIndex.ts` + `{Appearance,ReadingVocab,EngineMemory,DataWorkspace}SettingsPanel.tsx`; `AdminConsoleSection.tsx` + `AdminLicenseManager.tsx` + `AdminUserEditDialog.tsx`; `LexiconStudio.tsx` + `LexiconWordDetail.tsx`.
- **`src/app/` & `src/ui/`**: `App.tsx` (per-panel `<ErrorBoundary label>` fault isolation, pointer-intent & idle prefetch, lazy `Toast`/`CommandPalette`/`AuthModal`/`ReadingMargin`) + `useApp{Shortcuts,Commands,Viewport}.ts`; `useStore.ts` + `useAuthState.ts` + `useWorkspaceNav.ts` + `useUndoHistory.ts`; `LibraryTree.tsx` (infinite-nesting `Folder → Document → Extract → Card` taxonomy with hover mask).
