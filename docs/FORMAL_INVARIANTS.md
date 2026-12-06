# Lectio Formal Invariants (R1+)

These invariants are enforced by deterministic property tests (`test/interaction-invariants.property.test.ts`) and the real headless Chrome interactive journey gate (`npm run verify:ux-journey`). Any PR violating an invariant MUST fail CI.

## I1 — Browse-First Safe Click (`Browse ↔ Focus ↔ Edit`)
- **Contract** (`shared/editorInteractionState.ts`): Every prose block (`BlockCanvas`), card preview (`CardReaderView`), and outliner row (`OutlinerRow`) begins in `browse` mode.
- **Safety**: Single-click, double-click, and triple-click on body text NEVER transition from `browse` or `focus` into `edit` mode. Double/triple clicks preserve native browser word/paragraph selection.
- **Explicit Edit Entry**: Entering `edit` mode requires an explicit user command: pressing `E` / `Enter` on a focused block (with no active text selection), clicking the `✎` edit button, or creating/inserting a new block.
- **Header Stability**: Focusing or editing a block MUST NOT fade the document header bar into ghost opacity (`< 0.85`).

## I2 — Zero Leaf-Zoom Black Hole
- **Contract** (`shared/editorInteractionState.ts#resolveSafeZoomRootId`, `shared/outliner.ts#flattenVisibleOutliner`):
  - Single-clicking an outliner bullet toggles collapse for branch nodes (`hasChildren === true`) and only focuses leaf nodes (`hasChildren === false`).
  - Zooming into a leaf node is refused; even if an arbitrary `zoomRootId` is passed to `flattenVisibleOutliner(nodes, zoomRootId)` on any non-empty `nodes` array, the returned visible list strictly satisfies `visible.length >= 1`.

## I3 — Zero Synthetic Review-Queue Pollution
- **Contract** (`server/domains/plannerService.ts#getOrCreateDailyNote`, `src/features/outliner/DailyOutlinerView.tsx`):
  - Navigating to Daily Notes or scrolling historical daily entries MUST NEVER create flashcards or inflate `cards.length` / `due_count`.
  - Default daily note templates MUST contain zero flashcard parser markers (`::`, `<->`, `>>`), yielding `generated_card_count === 0`.
  - Scroll pagination in Daily Notes is strictly read-only over already-existing notes.

## I4 — Zero Raw Internal Syntax Leak
- **Contract**: Persistent headings, sub-banners, placeholders, and footers rendered to end users MUST NOT leak internal parser syntax tokens (`((块引))`, `{{[[embed]]}}`, `属性:: 值`, `; ; 模板`, `Ctrl+C Ctrl+L`).

## I5 — Single-Source-of-Truth Document Projection (Prose ↔ Outliner)
- **Contract** (`server/domains/topicsService.ts`, `server/domains/outlinerAndTagTablesService.ts`):
  - For every `topic`, `topics.body` (and its `topic_blocks`) is the canonical content source.
  - Editing a topic invalidates stale `outliner_blocks`; reading `getOutlinerDoc(topicId)` always reflects the latest `topics.body`; saving outliner edits for a topic writes back to `topics.body` + `topic_blocks` in the same lifecycle.

## Verification Matrix
| Invariant | Unit / Property Gate | Real Browser Gate |
| --- | --- | --- |
| I1 | `test/interaction-invariants.property.test.ts` (1,000+ PRNG sequences) | `scripts/verify-interactive-journey.mjs` (1×/2×/3× click + `E`/`Esc`) |
| I2 | `test/interaction-invariants.property.test.ts` (1,000+ zoom/bullet ops) | `scripts/verify-interactive-journey.mjs` (Outliner leaf bullet click) |
| I3 | `test/interaction-invariants.property.test.ts` (14-day `SymbioteStore` test) | `scripts/verify-interactive-journey.mjs` (Review badge delta === 0) |
| I4 | `canon/l1-gates/check-ui-bloat-and-zindex.mjs` | `scripts/verify-interactive-journey.mjs` (Daily/Outliner DOM scan) |
| I5 | `test/interaction-invariants.property.test.ts` (`SymbioteStore` round-trip) | `scripts/verify-interactive-journey.mjs` (Topic Outliner >= 5 real rows) |
