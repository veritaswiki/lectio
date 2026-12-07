# Lectio Repository Contract (AGENTS.md)

Lectio is a local-first Incremental Reading, Outliner, Living Daily Stream, JSON Canvas Whiteboard & Spaced Repetition Workbench (React 19 + Vite 7 + Node/SQLite + optional Python 3.11+ RWKV-7 `engine/`). Hosted Web (`app.lectio.wiki`) runs deterministic FSRS-6 with Guest-First preview; self-hosted and local desktop deployments support optional RWKV-7 neural scheduling.

## Canon 3-Lane Execution SSOT
- **Lane 1 — Static & Type Gates**: `npm run check` (`check:css` + `check:arch` + `check:l1` + `tsc --noEmit`) and `check-ui-bloat-and-zindex.mjs --strict --max-css-bytes 199680 --max-css-files 6`.
- **Lane 2 — Build & Automated Test Suites**: `npm run build` (`tsc --noEmit && vite build`), `npm test` (Node/TS server & domain tests), and `python3 -B -m unittest discover -s engine/tests -v` (keep `__pycache__` clean).
- **Lane 3 — Real Browser Dual-State Journey & 2× DPR Visual Gate**: Run `scripts/verify-interactive-journey.mjs` against isolated ephemeral ports/temp dirs (never `:4318`) with `ORPHAN_BEFORE === ORPHAN_AFTER`, `CLS < 0.10`, and 2× DPR Desktop Light/Dark + Mobile (`390×844`) captures.

## Pack 3 L1 Deterministic Rules (`npm run check:l1`)
- **JSX numeric leaked render**: Never write `{num && <El />}` (e.g. `arr.length`, timestamps, counts). Coerce explicitly (`> 0`, `!= null`, `Boolean(...)`) or use a ternary.
- **React 19 APIs**: Pass `ref` as a normal prop; `React.forwardRef` / `forwardRef(` is forbidden. Prefer `use(Context)` and `<Activity>` for preserved hidden panels.
- **View Transitions**: Never call bare `document.startViewTransition(...)`; use React `<ViewTransition>` or a progressive-enhancement helper.
- **Async loops**: Do not serialize independent requests with `await` in loops (`Promise.all` instead). Truly sequential state machines/transactions (retry backoff, FIFO causal replay, sequential SQLite batch writes) must carry `// pack3-l1-allow: await-in-loop (<reason>)`.
- **HTML safety**: `dangerouslySetInnerHTML` is forbidden outside `src/ui/RichRenderers.tsx` (KaTeX `renderToString` with `trust: false`).
- **Python `engine/` (`engine/pyproject.toml`)**: Python 3.11+ typing (`from __future__ import annotations`, `collections.abc`, `X | None`), Ruff `ALL` + `ty` baseline; `eval`/`exec`, `shell=True`, and bare `except:` are forbidden.
- **Zero prose comments**: production code must contain zero human prose comments (`//`, `/* */`, `#`); rely on self-explanatory naming, types, and structure, keeping ONLY machine-parsed compiler/L1 directives (`// pack3-l1-allow:`, `@ts-*`, `eslint-disable`, `noqa`, `type: ignore`, `SPDX`). Track `total_loc` and non-comment `code_sloc` separately during code-reduction accounting.

## Architecture, CSS & Privacy Budgets
- **CSS (`npm run check:css`)**: Total repo CSS `<= 6` files, `<= 195 KB` (`199,680` bytes), single file `<= 1,000L`, `0` `!important`, `0` bare magic `z-index`, `<= 4` `font-family` declarations, `0` `<input type="range">`, `0` duplicate top-level selectors.
- **Architecture (`npm run check:arch`)**: `0` circular deps, strict DAG layers, TS/TSX files `<= 650L` (0 allowlist exemptions), `0` raw `.db.prepare()` outside LRU caches, `0` stray `console.*`, `0` PII/private host paths, zero new npm dependencies unless explicitly approved.

## Core Product & Safety Invariants
- **Local-First Zero-Login Boundary**: Single-user local mode (`LECTIO_AUTH_MODE=off`) must run with zero login/auth wall, zero forced account UI, and zero leakage of hosted multi-tenant auth defaults (`shared/runtimeMode.ts`, `test/local-mode-isolation.test.ts`).
- **Guest-First & Fail-Closed Hosted Auth**: Hosted multi-tenant mode (`open` / `invite`) mounts the workbench immediately via strictly read-only in-memory `GET /api/guest/snapshot` (zero DB writes, zero tenant creation) with a dismissible login-default `<AuthModal />`, while ALL protected private reads and write endpoints remain strictly fail-closed `401 Unauthorized` (`test/r4-guest-first-and-truth.test.ts`).
- **Vault Deterministic ID Sync Contract**: Markdown ↔ SQLite Vault sync (`server/vault/`) must preserve deterministic frontmatter `id` bindings and cloze sync semantics across roundtrips without silently regenerating IDs (`test/vault-and-io.test.ts`).
- **Isolated Worktree & Live Safety**: Feature waves must run in dedicated `git worktree` branches; never commit experimental work directly to `main`, never restart or mutate live `symbiote.service` or production SQLite data, and guard non-empty sample counts (`items.length > 0`) against vacuous truth.
