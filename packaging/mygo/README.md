# Lectio 桌面打包（MyGo）

桌面版不重写后端：MyGo 壳启动随包 Node 服务，等 `/api/health` 就绪后
把随机 loopback 地址交给系统 WebView。Web 部署与桌面版共用同一套
`server/`、`engine/` 和 SQLite 结构。

## 构建

```bash
# Linux 桌面（当前机器）
packaging/mygo/build.sh

# Linux 安装包（.deb/.rpm/tar.gz）
packaging/mygo/build.sh --package

# macOS arm64（在 Linux 交叉构建）
packaging/mygo/prepare-mac.sh
packaging/mygo/build.sh --mac

# 给 macOS 包写 ad-hoc 签名（Linux 用 rcodesign，macOS 用 codesign）
packaging/mygo/sign-mac.sh
```

产物：

- Linux：`packaging/mygo/dist-packages/`
- macOS：`packaging/mygo/dist-packages/darwin-arm64/Lectio.app`

`resources/`、`build/`、`dist-packages/` 都是构建产物，已 gitignore。

## macOS 运行时

`prepare-mac.sh` 下载并校验：

- Node `v22.22.0` darwin-arm64
- CPython `3.12.16` python-build-standalone
- `rwkv_srs 0.1.1` macOS arm64 wheel

`build.sh --mac` 会生成 `runtime/python/bin/python3.sh`。桌面壳固定调用
这个 wrapper，由它设置 `PYTHONHOME` / `PYTHONPATH`，避免串到宿主 Python。

## 数据与持久化

| 平台 | 数据目录 | 备份目录 |
|---|---|---|
| Linux | `~/Documents/Symbiote`（可通过 `LECTIO_DATA_DIR` / `SYMBIOTE_DATA_DIR` 覆盖） | `~/Documents/Symbiote-backups` |
| macOS | `~/Library/Application Support/Lectio`（存在旧 `Symbiote` 目录时自动沿用） | `~/Library/Application Support/Lectio-backups` |
| Windows | `%APPDATA%/Lectio`（存在旧 `Symbiote` 目录时自动沿用） | `%APPDATA%/Lectio-backups` |

首次启动时，若存在可选的本地 `seed/` 快照且目标目录没有 `symbiote.db`，会把 `seed/` 复制进去（已有数据库时绝不覆盖）；默认公开构建不包含私有种子，首次打开将自动初始化内置的认知科学引导材料。

SQLite 使用 WAL 模式，提交即持久化；正常退出会保存 RWKV checkpoint、
停止 Python 侧车并关闭数据库。每日首次启动自动备份一次，保留 14 天。
桌面版纯本地离线运行，数据完全保留在本机；如需多设备云端同步，请使用自托管或在线版 `https://app.lectio.wiki`。

## Gatekeeper

Linux 交叉构建的 App 默认未签名。Apple Silicon 上建议先执行
`packaging/mygo/sign-mac.sh`，或使用分发压缩包里的“签名并打开.command”。
没有 Apple Developer ID 时只能 ad-hoc 签名；这不等于公证，首次打开仍可能
需要右键 → 打开。
