# Lectio

**Local-First 渐进阅读、蒸馏与 RWKV-7 / FSRS-6 双轨神经间隔重复工作台。**

[官网](https://lectio.wiki) · [在线版](https://app.lectio.wiki) · [全平台桌面与安卓下载](https://github.com/veritaswiki/lectio/releases/latest) · [部署文档](https://lectio.wiki/docs/) · [English](README.md)

![Lectio 精读台（石纸浅墨）](docs/assets/reading-light.png)

---

## What / Why / How

- **What（这是什么）**：Lectio 是一款开源、Local-First 的渐进阅读与记忆工作台，以 SQLite WAL 为唯一真相源，融合无跳版精读编辑器、多语种语境习词与 **RWKV-7 / FSRS-6 双轨间隔重复调度**。
- **Why（为何要做）**：传统学习流程把阅读、摘录、查词与复习割裂在多个软件中，固定到期日容易制造复习雪崩，而层层堆叠的工具栏与算法遥测又持续打断心流。
- **How（如何解决）**：在一个克制的单屏工作台内打通闭环——点击段落原地编辑（`0.00px` 零跳版），划选即刻生成摘录、语境词条或 `i+1` 原句挖空卡，按实时回忆概率 $R(t)$ 从记忆流中提取复习，并异步投影为 AI 可读的 Markdown Vault。

---

## 核心能力

### 1. 认知极简精读台（Reading Atelier）
- **循证排版与双主题**：基于 70 篇同行评审认知科学论文校准（[docs/cognitive-minimal-redesign.md](docs/cognitive-minimal-redesign.md)），默认 `68ch` 版心、`18px / 1.72` 行距，提供 **石纸浅墨（Light）** 与 **深海观星台（Dark）** 双主题。
- **零跳版块编辑器**：统一单 DOM `.blk-body` 块引擎（`120fps` 记忆化渲染），支持 `/` 块命令与 `[[双链]]` 补全，阅读与编辑切换零高度跳动。
- **无限嵌套知识树**：文件夹 → 文档 → 摘录 → 子摘录 → 卡片清晰分层，支持优先级队列、分支子集复习与整书智能分章导入。
- **无侵入语境习词**：视口级 `CSS.highlights` 词层（1–5 级熟悉度与词性下划线）、多源在线词典 + SQLite 缓存、TTS 朗读与一键原句挖空。

### 2. RWKV-7 与 FSRS-6 双轨实时记忆流
- **连续时间回忆概率 $R(t)$**：同时支持 **RWKV-7 神经序列引擎**（Rust/PyO3 + wgpu，五层耦合状态 `user / preset / deck / note / card`）与纯 TypeScript **FSRS-6（`ts-fsrs@6.0.0`）**；未安装权重时自动透明降级，永不阻断学习。
- **零干扰主动回忆台**：揭示答案前彻底隐去算法遥测，支持 `Space` 揭示、`H` 渐进提示、`1–4` 0ms 乐观评分、`⌘Z` 撤销、响应时间流畅度校准与抗干扰出卡排序。
- **按需展开记忆观测台**：答题后可展开双轨遗忘曲线、跨卡记忆涟漪、30 天负荷预测与 16 周热力图。

![Lectio 实时记忆流（深海观星台暗色）](docs/assets/memory-dark.png)

### 3. 本地优先、开放数据与多用户自托管
- **高性能本地内核**：SQLite WAL（schema v21，热查询零全表扫描、零 Temp B-Tree）+ FTS5 全文索引 + 弱 ETag `304` 快照缓存 + 原子写入 + Immutable Brotli 静态资源服务。
- **开放 Markdown Vault**：异步投影至 OpenViking L0/L1/L2 分层目录，并支持 Vault ZIP、Anki TSV 与 Revlog CSV 导出。
- **开箱即用多用户自托管**：设置 `LECTIO_AUTH_MODE=open`（或 `invite` / `single`）即可像 [app.lectio.wiki](https://app.lectio.wiki) 一样对外提供多用户在线版，每位用户拥有物理隔离的独立 SQLite 与 Vault 目录，并配备 Owner 管理员控制台。

---

## 快速开始

### 方式一：直接使用在线版
访问 **[https://app.lectio.wiki](https://app.lectio.wiki)** 注册账号即可立即使用（按用户物理隔离存储，默认启用 FSRS-6）。

### 方式二：下载全平台桌面版与安卓 APK（`v0.3.0`）
前往 **[GitHub Releases](https://github.com/veritaswiki/lectio/releases/latest)** 下载对应平台安装包：
- **macOS**：`Lectio-0.3.0-macOS-arm64.zip`（Apple Silicon）与 `Lectio-0.3.0-macOS-x64.zip`（Intel），内置 Node 22、CPython 3.12、`rwkv_srs` 与 RWKV-7 权重，纯本地离线运行。
- **Windows**：`Lectio-0.3.0-windows-amd64.zip`（x64 绿色便携版，基于原生 WebView2 并内置完整离线引擎）。
- **Linux**：`Lectio-0.3.0-linux-amd64.deb` / `.rpm` / `.tar.gz`（x64 原生 WebKitGTK 桌面版）。
- **Android（8.0+）**：`Lectio-0.3.0-android-universal.apk`，默认直连 `app.lectio.wiki`，支持明暗状态栏同步、文件导入导出与离线复习队列；长按桌面图标点击「切换服务器」可随时连接自托管实例。

### 方式三：源码自托管（Node 22+）

```bash
git clone https://github.com/veritaswiki/lectio.git
cd lectio
npm ci

# （可选）拉取 RWKV-7 预训练权重；不拉取时自动走 FSRS-6
python3 scripts/fetch-models.py

# 开发模式（http://127.0.0.1:5173）
npm run dev

# 生产构建与启动（http://127.0.0.1:4318）
npm run build
LECTIO_DATA_DIR=./data npm run server
```

Linux systemd 常驻部署与 Cloudflare Tunnel 配置详见 [deploy/systemd/README.md](deploy/systemd/README.md) 与 [https://lectio.wiki/docs/](https://lectio.wiki/docs/)。

---

## 验证门禁

```bash
npm run check                        # CSS 纪律 + AST 架构与 Zero-PII 守卫 + tsc
npm run build                        # 类型检查 + Vite 生产打包
npm test                             # Node 22 单测与集成测试
npm run test:engine                  # Python RWKV 侧车测试
(cd packaging/mygo && go test ./...) # MyGo 桌面壳测试
npm run test:browser                 # Headless Chrome 桌面与移动端端到端回归
```

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
