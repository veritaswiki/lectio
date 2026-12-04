# Security Policy

## Supported Versions

| Version | Supported |
| --- | --- |
| `0.2.x` | Yes |
| `< 0.2.0` | No |

## Reporting a Vulnerability

Please **do not** open a public GitHub Issue for security vulnerabilities.

Report vulnerabilities privately through GitHub's **Private Vulnerability Reporting** feature on this repository:

- <https://github.com/veritaswiki/lectio/security/advisories/new>

You can expect an acknowledgement within 72 hours. Please include reproduction steps, affected component (`server/`, `src/`, `engine/`, `packaging/mygo/`, or `site/`), and impact assessment.

## Security Architecture

- **Local-First & Loopback-Only**: By default, `server/standalone.ts` binds strictly to `127.0.0.1:4318`. Public exposure is intended exclusively through a TLS-terminating reverse proxy or Cloudflare Tunnel.
- **Physical Multi-User Isolation**: When `LECTIO_AUTH_MODE` is set to `open`, `invite`, or `single`, each registered user's SQLite database, Markdown vault mirror, and media assets live in an isolated `<LECTIO_DATA_DIR>/users/<user_id>/` directory.
- **Origin & Session Protections**: Mutating requests verify `Origin` / `Referer` (with proxy-aware `LECTIO_TRUST_PROXY` gating). Passwords are hashed with `scrypt` (`crypto.scryptSync` + per-user random salt), and session tokens are stored as SHA-256 hashes in `auth.sqlite` (`HttpOnly`, `SameSite=Lax`, `Secure` behind HTTPS).
- **SSRF Protection**: The web clipper (`server/vault/vaultClipAndExport.ts`) blocks loopback, private RFC1918, CGNAT, link-local, and cloud metadata IP ranges before fetching remote URLs.
- **Zero-PII Repository Gate**: `npm run check` includes an AST-backed architecture and privacy audit (`scripts/arch-discipline.mjs`) that blocks personal email domains, hardcoded cloud account IDs, private host paths, and personal seed databases from entering the repository.
