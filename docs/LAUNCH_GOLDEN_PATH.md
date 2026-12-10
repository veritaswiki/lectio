# Lectio Launch Golden Path

- **Live Guest Preview (Zero Signup):** https://app.lectio.wiki
- **Landing Page:** https://lectio.wiki
- **Latest Release:** https://github.com/veritaswiki/lectio/releases/latest (v0.2.0 macOS Apple Silicon `.zip` and local self-hosted Node.js + Python 3.11+ engine)
- **Scheduling Engine Architecture:** Hosted cloud preview and multi-device sync run deterministic **FSRS-6** (zero GPU required). Local-First desktop and self-hosted deployments unlock both **FSRS-6** and optional **RWKV-7** continuous-time neural scheduling (Python 3.11+).

## 90-Second Commercial Demo Storyboard

| Timestamp | Step | Exact Click-by-Click Action | What the Viewer Sees |
| :--- | :--- | :--- | :--- |
| `0:00–0:15` | **1. Read** | Open `https://app.lectio.wiki`. Click the `EN` / `中文` toggle in the topbar, then scroll through the starter topic. | Instant zero-signup starter topic loads with zero onboarding friction. The golden-path UI switches cleanly between English and Simplified Chinese with browse-first reading and zero layout shift. |
| `0:15–0:35` | **2. Extract** | Click `2. Extract` in the guest preview strip (or open the margin pane) and inspect an inline extract with its attached atomic note. | Extracts and atomic concepts stay anchored directly to their source paragraphs, preserving context and provenance instead of creating orphan snippets. |
| `0:35–0:55` | **3. Spatial Whiteboard** | Click `Whiteboard` / `白板` in the topbar or `3. Whiteboard` in the 4-step strip, then pan across the pre-seeded canvas. | A spatial memory palace canvas populated with topic/note cards, grouped sections, and directed edges, compatible with open **JSON Canvas v1.0** (`Whiteboards/*.canvas`). |
| `0:55–1:15` | **4. FSRS-6 Review** | Click `Review` / `复习` in the topbar or `4. FSRS-6 Review` in the 4-step strip. Click the preview card to flip it and rate locally. | Instant read-only client-side flashcard flip and preview progression in Guest Preview (zero server writes). Signed-in cloud workspaces and local deployments grade cards with deterministic **FSRS-6** scheduling (plus optional local **RWKV-7**). |
| `1:15–1:30` | **5. Deterministic Markdown Vault Roundtrip + Conversion** | Show the local plain-text vault directory (`topics/`, `notes/`, `Whiteboards/*.canvas`), then click `Early-Bird / Sign In` in the topbar/strip to open the conversion modal. | Zero vendor lock-in: every topic, note, and whiteboard roundtrips deterministically to plain-text Markdown and JSON Canvas files. The modal highlights Free Local-First desktop download, Early-Bird Buyout License redemption, and Hosted Multi-Device Sync. |

### Local Markdown Vault Roundtrip Layout

```text
<vault-root>/
├── topics/                 # Long-form reading sources and incremental extracts (.md)
├── notes/                  # Atomic notes, margin notes, and cloze cards (.md with deterministic frontmatter)
└── Whiteboards/
    └── *.canvas            # Spatial memory palace boards (JSON Canvas v1.0 compatible)
```

## English Launch Draft (HN / Reddit r/Anki, r/PKMS, r/SuperMemo)

**Title:** Show HN: Lectio – Local-first incremental reading, JSON Canvas whiteboards, and FSRS-6 spaced repetition over a plain Markdown vault

If you use Obsidian for notes, Anki for spaced repetition, and a separate app for reading or whiteboarding, you know the copy-paste tax. Tools that combine incremental reading and spaced repetition (like SuperMemo) are powerful, but they lock your knowledge inside proprietary binary databases.

I built **Lectio** to unify the full study loop in one local-first workspace while keeping your files 100% plain-text portable:

1. **Read:** Browse-first incremental reading with zero layout shift and instant `EN` / `中文` UI switching.
2. **Extract:** Pull inline extracts, margin notes, and atomic concepts linked directly back to their source paragraphs.
3. **Spatial Whiteboard:** Organize concepts into a spatial memory palace with cards, sections, and directed edges saved as open **JSON Canvas v1.0** (`Whiteboards/*.canvas`).
4. **FSRS-6 Review:** Turn extracts into active-recall cards scheduled with deterministic **FSRS-6**.

**Deterministic Markdown Vault Roundtrip (Zero Lock-In)**
Your workspace maps cleanly to `topics/`, `notes/`, and `Whiteboards/*.canvas`. Edit files in Obsidian, VS Code, or any plain-text editor and sync deterministically back into Lectio without losing card state or canvas geometry.

**Honest Scheduling Split**
- **Hosted Cloud Preview & Sync:** Runs deterministic **FSRS-6** (fast, reproducible, zero GPU required).
- **Local-First Desktop & Self-Hosted:** Runs **FSRS-6** out of the box and unlocks optional **RWKV-7** continuous-time neural scheduling on your own machine (Node.js + Python 3.11+).

**Transparent Tiers**
- **Free Local-First:** Complete local workspace, deterministic Markdown Vault roundtrip, FSRS-6, and optional local RWKV-7.
- **Early-Bird Buyout License:** One-time purchase for permanent ownership of pro local/desktop capabilities—no forced subscription.
- **Hosted Multi-Device Sync:** Optional managed cloud sync across devices powered by deterministic FSRS-6.

**Try it right now (zero signup):** https://app.lectio.wiki
**Overview:** https://lectio.wiki
**Download v0.2.0 (macOS Apple Silicon `.zip` / self-hosted):** https://github.com/veritaswiki/lectio/releases/latest

## Chinese Launch Draft / 中文发布草稿 (V2EX / 少数派 / 即刻 / 知乎)

**标题：** Lectio：把渐进阅读、JSON Canvas 空间白板与 FSRS-6 间隔重复统一在纯文本 Markdown Vault 之上

很多深度阅读与知识管理用户都在同时维护三四套工具：阅读器里划重点，Obsidian 里写笔记，白板工具里理结构，最后再手动搬运到 Anki 里背卡片。SuperMemo 把这套渐进阅读闭环做得很强，但封闭的二进制数据库让迁移和二次利用成本极高。

**Lectio** 希望把这套学习工作流收敛到一个本地优先、无数据锁定的四步闭环中：

1. **精读（Read）：** 面向长文沉浸阅读优化，零排版抖动，顶部一键切换 `EN` / `中文`。
2. **摘录（Extract）：** 行内摘录、边注与原子概念直接锚定回原文段落，随时回溯上下文。
3. **空间白板（Whiteboard）：** 用卡片、分区与有向连线构建空间记忆宫殿，底层直接兼容开放标准 **JSON Canvas v1.0**（`Whiteboards/*.canvas`）。
4. **FSRS-6 复习（Review）：** 摘录即卡片，直接进入间隔重复复习队列。

**确定性 Markdown Vault 往返同步（零锁定）**
本地数据完全以纯文本结构存储：`topics/`、`notes/`、`Whiteboards/*.canvas`。你可以继续用 Obsidian 或任意编辑器打开同一份目录，修改后可确定性往返同步，不绑架任何数据。

**诚实的调度引擎分工**
- **云端预览与同步：** 运行确定性 **FSRS-6** 算法（零 GPU 依赖，响应稳定）。
- **本地优先桌面端与自托管部署：** 同时支持 **FSRS-6**，并可按需开启本地 **RWKV-7** 连续时间神经调度引擎（Node.js + Python 3.11+）。

**清晰透明的商业分层**
- **Free Local-First（免费本地优先）：** 完整本地工作区、Markdown Vault 确定性往返同步、FSRS-6 与本地可选 RWKV-7。
- **Early-Bird Buyout License（早鸟买断许可）：** 一次性买断，告别订阅焦虑，永久享有本地专业特性。
- **Hosted Multi-Device Sync（托管多端同步）：** 按需订阅的云端多端同步与云端 FSRS-6 调度。

**零注册在线体验（含双语引导工作区）：** https://app.lectio.wiki
**项目主页：** https://lectio.wiki
**下载最新版（v0.2.0 macOS Apple Silicon `.zip` / 本地自托管）：** https://github.com/veritaswiki/lectio/releases/latest
