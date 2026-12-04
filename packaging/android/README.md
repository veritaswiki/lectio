# Lectio Android (`wiki.lectio.app`)

Native Kotlin WebView shell for **Lectio** (Android 8.0 / API 26+).

## Features
- **Zero-flash dual theming**: Automatically synchronizes Android status bar and navigation bar colors with Lectio's Stone-Paper Light (`#F8F6F1`) and Deep-Sea Observatory Dark (`#080E17`) themes.
- **Cloud + Self-Hosted Server Switcher**: Defaults to `https://app.lectio.wiki`; long-press the Lectio launcher icon ("切换服务器") or open `lectio://server` at any time to point to your self-hosted Lectio server (`https://` or LAN `http://`).
- **Native File Import & Export**: Supports importing `.md`, `.txt`, `.epub`, `.pdf`, images, and Vault `.zip` files via Android's document picker, plus direct exports (Vault ZIP, Anki TSV, Revlog CSV) into `Downloads/Lectio/`.
- **Offline Review Queue**: Persistent cookies, DOM storage, and PWA Service Worker caching.

## Local / CI Build
```bash
cd packaging/android
gradle testReleaseUnitTest assembleRelease
```
