# Lectio

Local-First 三体融合知识工作台：以 SQLite WAL 为唯一真相源，将渐进阅读、Roam 式大纲与结构化查询、Heptabase 空间白板与标签属性数据库、以及 RWKV-7 / FSRS-6 实时记忆引擎统一于同一无跳版工作区。

[架构](#架构) · [基准与不变量](#基准与不变量) · [快速开始](#快速开始) · [非目标与已知边界](#非目标与已知边界) · [文档](#文档) · [English](README.md)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/lectio-arch-dark.svg">
  <img src="docs/assets/lectio-arch-light.svg" alt="Lectio Tri-Fusion Architecture">
</picture>

## 架构

Lectio 将阅读精读、块级大纲、空间综合与间隔重复收束为单一本地优先运行时，不依赖专有云端状态：

1. **工作区视图层（`src/`）** — React 19 + TypeScript + 原生 CSS（`tokens.css` / `app.css` / `reading.css`，`0 !important`）。四类视图共享同一底层图谱：`68ch` 渐进精读台（`0.00px` 原地块编辑、摘录、语境习词与挖空）、Roam 式无限嵌套大纲（`((block-ref))` 活嵌入、反向链接与结构化查询）、Heptabase 式空间白板与多列 Pinboard，以及强类型标签属性数据库（表格 / 网格 / 看板）。
2. **统一领域与安全内核（`shared/`、`server/vault/`）** — 零外部依赖的同构 TypeScript 核心：统一 `shared/parser.ts`（挖空、`[[双链]]`、AST）、`shared/structuredQuery.ts`（AST 过滤/排序/关联）、纯递归下降安全求值器 `shared/calcEval.ts`（零 `eval` / `Function`），以及 SSRF Fail-Closed 剪藏与双向 Markdown Vault 同步。
3. **本地持久化与实时记忆引擎（`server/db/`、`engine/`）** — 单文件 SQLite WAL（Schema v23：`outliner_blocks`、`block_refs`、`tag_schemas`），配备 FTS5 全文检索与零全表扫描覆盖索引；搭配 Python 3.11 RWKV-7 五流耦合神经记忆侧车（NDJSON/stdio）与纯 TypeScript FSRS-6（`ts-fsrs@6.0.0`）自动降级。

## 基准与不变量

以下实测状态与架构不变量锚定于基线提交 `a7504c6`（`Schema v23`），由静态 AST 门禁与自动化测试持续守卫：

| 维度 | 基线状态（`a7504c6`） | 验证门禁 |
|---|---|---|
| 三体融合核心（H0–H6 / R4） | 渐进阅读、Roam 大纲与 `((block-ref))` 活嵌入、Heptabase 白板与 Pinboard、标签属性库、结构化查询与安全 `calcEval` | `npm test` |
| Chromium 端到端回归 | 桌面与移动端视口全套回归（`smoke-v2`、`h1-pinboard`、`h2-whiteboard`、`h3-trifusion`、`h35-r2`、`h4-r3`、`h5-r4`）全绿 | `npm run test:browser` |
| 双轨实时记忆引擎 | Python 3.11 RWKV-7 五流耦合 $R(t)$ 记忆流 + 纯 TS FSRS-6 自动降级；遗忘曲线单调性与 RT-Fluency `[0.88, 1.12]` | `npm run test:engine` + `npm test` |
| SQLite 存储与查询计划 | Schema v23（`outliner_blocks`、`block_refs`、`tag_schemas`），WAL + FTS5，热路径 `0` 全表扫描、`0` Temp B-Tree，弱 ETag `304` | `npm run test:perf` + `test/scale-100x.test.ts` |
| 安全与跨版本前向兼容 | Vault 剪藏与同步 SSRF Fail-Closed、零 `eval` 表达式求值、Local-First 跨版本前向兼容迁移、零侧车 L0/L1/L2 Markdown Vault | `test/wave6-ssrf-localfirst.test.ts` + `test/vault-and-io.test.ts` |
| 静态与 AST 架构纪律 | 零循环依赖、零孤立 `.ts`/`.tsx` 文件、零 PII 泄漏、`<= 700` LOC 文件上限、React 19 与 Python AST 检查 | `npm run check`（`check:css`、`check:arch`、`check:l1`、`tsc`） |

## 快速开始

**在线版** — 访问 [app.lectio.wiki](https://app.lectio.wiki) 注册即可使用（按用户物理隔离 SQLite 存储，默认启用 FSRS-6）。

**桌面端与安卓安装包** — 前往 [GitHub Releases](https://github.com/veritaswiki/lectio/releases/latest) 下载离线包（macOS arm64/x64、Windows x64、Linux `.deb`/`.rpm`/`.tar.gz`、Android APK）。

**源码自托管（Node 22+）**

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

本地执行完整验证门禁：

```bash
npm run check && npm test && npm run test:engine
```

## 非目标与已知边界

- **不做多人实时 CRDT 协同编辑**：Lectio 面向单写者 Local-First SQLite WAL 工作流设计；多用户自托管模式（`LECTIO_AUTH_MODE=open|invite`）为每位用户提供物理隔离的独立数据库与 Vault 目录。
- **不做封闭专有数据锁定**：所有主题、摘录、原子笔记、卡片总览与词表均异步投影为零侧车 Progressive L0 / L1 / L2 Markdown Vault（`AGENTS.md`、`index.md`、`_overview.md`、`reading/`、`notes/`），并支持 Vault ZIP、Anki TSV 与 Revlog CSV 导出。
- **不开放不受控的动态脚本执行**：`shared/calcEval.ts` 严格采用纯递归下降求值器（零 `eval`/`Function`），服务端网页剪藏与同步默认执行 SSRF Fail-Closed 拦截私网、回环及元数据地址。
- **RWKV-7 权重为可选项**：预训练神经权重需要 Python 3.11+ 与额外磁盘空间；未安装时自动切换为纯 TypeScript FSRS-6，界面与复习交互契约完全一致。

## 文档

- [DESIGN.md](DESIGN.md) — VeritasWiki v2.0 三主题视觉系统（Crisp White / Stone-Paper / Carbon Noir）与排版契约。
- [docs/architecture/ARCHITECTURE_MAP.md](docs/architecture/ARCHITECTURE_MAP.md) — 依赖 DAG 边界、SSOT 归属表与 100x SQLite 查询不变量。
- [docs/architecture/ADR.md](docs/architecture/ADR.md) — 架构决策记录（ADR）。
- [docs/rwkv-engine-spec.md](docs/rwkv-engine-spec.md) — RWKV-7 五流耦合神经记忆引擎技术规格。
- [docs/cognitive-minimal-redesign.md](docs/cognitive-minimal-redesign.md) — 循证阅读排版与无干扰主动回忆设计校准。
- [docs/module-architecture.md](docs/module-architecture.md) — 模块拆分与层级约束规范。
- [docs/supermemo19-migration.md](docs/supermemo19-migration.md) — 渐进阅读工作流与迁移指南。
- [deploy/systemd/README.md](deploy/systemd/README.md) — Linux systemd + Cloudflare Tunnel 多用户部署说明。

本项目基于 [MIT License](LICENSE) 开源。
