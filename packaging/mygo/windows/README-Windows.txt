Lectio 0.3.0 · Windows x64 Portable (https://lectio.wiki)
=========================================================

Quick Start
-----------
1. Extract this archive to a permanent folder (for example `C:\Users\<you>\Apps\Lectio`).
2. Double-click `Lectio.exe`.
   - Built on native Windows WebView2 (bundled in Windows 10/11).
   - Bundles Node.js 22, CPython 3.12, `rwkv_srs`, and RWKV-7 weights for fully offline neural spaced repetition.
   - If Windows SmartScreen warns on first launch (unsigned open-source build), click "More info" -> "Run anyway".

Local Data Location
-------------------
%APPDATA%\Lectio\          SQLite WAL database, Markdown mirror, assets, RWKV checkpoints
%APPDATA%\Lectio-backups\  Automatic daily SQLite backups (14-day retention)

For multi-device cloud sync or zero-install access, visit https://app.lectio.wiki .
