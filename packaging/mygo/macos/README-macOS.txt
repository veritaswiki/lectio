Lectio 0.3.0 · macOS Desktop (https://lectio.wiki)
==================================================

安装
----
1. 解压本压缩包。
2. 双击“签名并打开.command”。
   - 它会在本机移除下载隔离标记、做 ad-hoc 签名并打开 App，不需要 Apple 开发者账号。
   - 首次运行若被 Gatekeeper 拦住，右键 Lectio.app → 打开 → 仍要打开。
3. 把 Lectio.app 拖进“应用程序”文件夹即可长期使用。

数据保存在哪里
--------------
~/Library/Application Support/Lectio/ （如已有旧目录 Symbiote 将自动兼容沿用）
  symbiote.db      SQLite 主库（WAL 模式，保持文件名向后兼容）
  mirror/          每篇主题的 Markdown 镜像
  assets/          图片等资产
  checkpoints/     RWKV 推理状态快照

~/Library/Application Support/Lectio-backups/ （如已有旧目录 Symbiote-backups 将自动兼容沿用）
  每日首次启动自动备份，保留 14 天。

删除 App 不会删除数据；要彻底卸载，需手动删除上面两个目录。

首次启动数据
------------
首次启动且数据目录为空时，Lectio 会自动写入内置的渐进阅读与间隔重复引导材料；
已有本地数据库时绝不覆盖。

注意
----
- 本安装包提供 Apple Silicon（arm64）与 Intel（x64）独立架构版本，要求 macOS 12+。
- 桌面版完全本地离线运行，数据仅保存在你的 Mac 本机；在线版请访问 https://app.lectio.wiki 。
- 未使用 Apple Developer ID 公证；ad-hoc 签名只解决本机启动，不改变分发信任级别。
