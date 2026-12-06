# Lectio Repository Contract (AGENTS.md)

Lectio is a local-first Incremental Reading & RWKV Real-Time Spaced Repetition Workbench (React 19 + Vite 7 + Node/SQLite + Python 3.11 `engine/`).

## Verification Gates (Run Before Finishing)
- Full static & type gates: `npm run check` (`check:css` + `check:arch` + `check:l1` + `tsc --noEmit`)
- Production build: `npm run build` (`tsc --noEmit && vite build`)
- Frontend & server test suite: `npm test`
- Python RWKV engine suite: `python3 -B -m unittest discover -s engine/tests -v` (keep `__pycache__` clean)

## Pack 3 L1 Deterministic Rules (`npm run check:l1`)
- **JSX numeric leaked render**: Never write `{num && <El />}` (e.g. `arr.length`, timestamps, counts). Coerce explicitly (`> 0`, `!= null`, `Boolean(...)`) or use a ternary.
- **React 19 APIs**: Pass `ref` as a normal prop; `React.forwardRef` / `forwardRef(` is forbidden. Prefer `use(Context)` and `<Activity>` for preserved hidden panels.
- **View Transitions**: Never call bare `document.startViewTransition(...)`; use React `<ViewTransition>` or a progressive-enhancement helper.
- **Async loops**: Do not serialize independent requests with `await` in loops (`Promise.all` instead). Truly sequential state machines/transactions (retry backoff, FIFO causal replay, sequential SQLite batch writes) must carry `// pack3-l1-allow: await-in-loop (<reason>)`.
- **HTML safety**: `dangerouslySetInnerHTML` is forbidden outside `src/ui/RichRenderers.tsx` (KaTeX `renderToString` with `trust: false`).
- **Python `engine/` (`engine/pyproject.toml`)**: Python 3.11+ typing (`from __future__ import annotations`, `collections.abc`, `X | None`), Ruff `ALL` + `ty` baseline; `eval`/`exec`, `shell=True`, and bare `except:` are forbidden.

## Architecture, CSS & Privacy Budgets
- **CSS (`npm run check:css`)**: `src/styles/` single file `<= 1,000L`, total `<= 13,800L` (never raise ceiling; subtract dead/redundant rules first), `0` `!important`, `<= 4` `font-family` declarations, `0` `<input type="range">`, `0` duplicate top-level selectors.
- **Architecture (`npm run check:arch`)**: `0` circular deps, strict DAG layers, TS/TSX files `<= 700L` (0 allowlist exemptions), `0` raw `.db.prepare()` outside LRU caches, `0` stray `console.*`, `0` PII/private host paths.

## Engineering & Visual Craft Contracts (`know-suxi`)
- **Isolated Worktree Discipline**: Feature waves must run in dedicated `git worktree` branches; never commit experimental work directly to `main` or touch live `symbiote.service` / production SQLite.
- **Explicit State Machines & Feature Flags**: Complex multi-mode UI lifecycles must use explicit finite state machines (never boolean flag explosions), idempotent write/undo paths, and Kill-Date annotated Feature Flags for experimental capabilities.
- **Vacuous Truth Guard**: Tests and E2E assertions must explicitly guard non-empty sample counts (`items.length > 0`) so empty datasets never silently pass.
- **2× DPR Dual-Viewport Blind Review Gate**: Non-trivial UI changes must produce real Chromium 2× DPR screenshots across Desktop Light/Dark and Mobile (390px/360px) + extreme `break-ui` data for high-tier visual blind review before PR sign-off.

## Core Product Invariants
- **Local-First Zero-Login Boundary**: Single-user local mode must run with zero login/auth wall, zero forced account UI, and zero leakage of hosted multi-tenant auth defaults (`shared/runtimeMode.ts`, `test/local-mode-isolation.test.ts`).
- **Vault Deterministic ID Sync Contract**: Markdown ↔ SQLite Vault sync (`server/vault/`) must preserve deterministic frontmatter `id` bindings and cloze sync semantics across roundtrips without silently regenerating IDs (`test/vault-and-io.test.ts`).
- **Live Safety**: Never restart or mutate live `symbiote.service` or production SQLite data during offline dev/test runs.
