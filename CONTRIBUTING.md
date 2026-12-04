# Contributing to Lectio

Thank you for your interest in contributing to Lectio.

## Guiding Principles

Lectio follows a cognitive-minimal engineering philosophy:

1. **Solve a real problem**: Every UI control, setting, and module should justify its existence through user need or cognitive-science evidence (see [docs/cognitive-minimal-redesign.md](docs/cognitive-minimal-redesign.md)).
2. **Enforce architecture mechanically**: Architectural invariants are verified automatically rather than left to prose alone.
3. **Zero PII in Git**: Never commit personal reading libraries, machine paths, private domains, tokens, or credentials.

## Development Workflow

```bash
# 1. Install dependencies (Node 22+)
npm ci

# 2. Optional: fetch RWKV-7 weights (FSRS-6 fallback works out of the box without them)
python3 scripts/fetch-models.py

# 3. Run the development server
npm run dev
```

## Required Verification Gates

Before opening a Pull Request, ensure every gate passes locally:

```bash
npm run check          # CSS discipline (3 files, 0 !important, <=14,500 LOC) + AST arch & Zero-PII gate + tsc
npm run build          # TypeScript check + Vite production build
npm test               # Node 22 unit and integration tests
npm run test:engine    # Python RWKV sidecar tests
```

If you modify the desktop shell under `packaging/mygo/`, also run:

```bash
(cd packaging/mygo && go test -v ./...)
```

## Pull Requests

- Keep PRs focused and atomic.
- Update living docs under `docs/architecture/` if you change module boundaries or add an architectural rule.
- Contributions are licensed under the repository's [MIT License](LICENSE).
