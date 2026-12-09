import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { plainText } from '../../shared/parser.ts';
import type { AtomicNote, Extract, Topic, VocabWord } from '../../shared/types.ts';
import type { JoinedCardRow } from '../db/rows.ts';
import { writeFileAtomic } from '../db/contextHelpers.ts';
import type { MirrorFileState } from '../mirror.ts';

export type VaultLogAction = 'bootstrap' | 'ingest' | 'clip' | 'capture' | 'sync';

export interface VaultIndexPayload {
  topics: Topic[];
  topicPaths: Map<string, string>;
  folderPaths: Map<string, string>;
  notes: AtomicNote[];
  notePaths: Map<string, string>;
  extracts: Extract[];
  cards: JoinedCardRow[];
  vocab: VocabWord[];
}

const LOG_HEADER = [
  '# Lectio Knowledge Vault Log',
  '',
  '> Append-only chronological record of ingests, clippings, captures, and external syncs.',
  '',
].join('\n');

export function sha1Hex(content: string): string {
  return crypto.createHash('sha1').update(content).digest('hex');
}

function assertNotSymlinkTarget(fullPath: string): void {
  try {
    if (fs.lstatSync(fullPath).isSymbolicLink()) {
      throw new Error(`Refusing to write through symbolic link: ${path.basename(fullPath)}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
  }
}

export function writeVaultTextIfChanged(
  fullPath: string,
  content: string,
  cache?: Map<string, MirrorFileState>,
): { sha1: string; size: number; mtime_ms: number; wrote: boolean } {
  assertNotSymlinkTarget(fullPath);
  const hash = sha1Hex(content);
  const cached = cache?.get(fullPath);
  if (cached && cached.hash === hash) {
    try {
      const st = fs.lstatSync(fullPath);
      if (!st.isSymbolicLink() && st.size === cached.size && Math.round(st.mtimeMs) === cached.mtime_ms) {
        return { sha1: hash, size: cached.size, mtime_ms: cached.mtime_ms, wrote: false };
      }
    } catch {
    }
  }
  writeFileAtomic(fullPath, content, { fsync: false });
  const st = fs.statSync(fullPath);
  const state: MirrorFileState = { hash, size: st.size, mtime_ms: Math.round(st.mtimeMs) };
  cache?.set(fullPath, state);
  return { sha1: hash, size: state.size, mtime_ms: state.mtime_ms, wrote: true };
}

export function summarizeOneLine(rawBody: string, maxChars = 90): string {
  const cleaned = plainText(rawBody.slice(0, Math.max(600, maxChars * 4)))
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[#>`*_~|-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return '(空正文)';
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}…` : cleaned;
}

function formatLogTimestamp(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function appendVaultLog(
  vaultDir: string,
  action: VaultLogAction,
  title: string,
  detailLines: string[],
): void {
  fs.mkdirSync(vaultDir, { recursive: true });
  const logPath = path.join(vaultDir, 'log.md');
  const cleanTitle = title.replace(/[\r\n]+/g, ' ').trim() || action;
  const bullets = detailLines
    .map((line) => line.replace(/^\s*-\s*/, '').replace(/[\r\n]+/g, ' ').trim())
    .filter(Boolean)
    .slice(0, 3)
    .map((line) => `- ${line}`);
  const entry = [
    `## [${formatLogTimestamp()}] ${action} | ${cleanTitle}`,
    ...(bullets.length > 0 ? bullets : [`- 已记录 ${action} 事件`]),
    '',
  ].join('\n');

  if (!fs.existsSync(logPath)) {
    fs.writeFileSync(logPath, `${LOG_HEADER}\n${entry}`, 'utf8');
    return;
  }
  const existing = fs.readFileSync(logPath, 'utf8');
  const sep = existing.endsWith('\n\n') ? '' : existing.endsWith('\n') ? '\n' : '\n\n';
  fs.appendFileSync(logPath, `${sep}${entry}`, 'utf8');
}

function buildAgentsMarkdown(): string {
  return [
    '# Lectio Knowledge Vault · AI Agent Guide (SCHEMA)',
    '',
    '> Pure Markdown knowledge base combining **Progressive L0 / L1 / L2 context**, **Karpathy LLM Wiki** (`AGENTS.md` / `index.md` / `log.md` / `raw/`), and **zero-sidecar Markdown-first storage**.',
    '',
    '## 1. Progressive Context Protocol (L0 → L1 → L2)',
    '',
    'When answering questions, researching, or synthesizing notes for the user, load context progressively instead of reading every file upfront:',
    '',
    '1. **L0 Global Abstract (`index.md`)**: Start here first. Scans every folder and document with its priority and a ~1-sentence abstract.',
    '2. **L1 Branch Overviews (`_overview.md`)**: Inspect `reading/_overview.md`, `reading/<folder>/_overview.md`, `inbox/_overview.md`, or `notes/_overview.md` to view branch structure, ~180-char digests, up to 25 distilled extracts, and up to 20 spaced-repetition card summaries.',
    '3. **L2 Full Documents (`reading/**`, `inbox/*`, `notes/*`)**: Open full `.md` files only when deep paragraph-level detail or direct editing is required.',
    '4. **Spaced Repetition & Vocabulary Tables (`cards-overview.md`, `vocabulary.md`)**: Inspect full flashcard inventory and contextual vocabulary lexicon in one pass.',
    '5. **Chronological Log (`log.md`)**: Check recent ingests, web clippings, text captures, and external syncs in chronological order.',
    '6. **Immutable Raw Sources (`raw/clippings/`, `raw/uploads/`) & Media (`assets/`)**: Inspect original HTML/CSV/JSON snapshots in `raw/` when verifying exact source material.',
    '',
    '## 2. Editing & Bidirectional Sync Rules',
    '',
    '- **Direct Disk Authoring**: Any `.md` file inside `reading/`, `inbox/`, or `notes/` can be edited in place or newly created on disk (including new nested folders under `reading/`).',
    '- **Frontmatter & Auto-Generated Files**: Preserve the YAML `id` field when editing an existing document so Lectio updates the same topic/note in place. Do **not** edit `_overview.md` files (auto-generated L1 views) or `<!-- symbiote:extracts:start --> ... <!-- symbiote:extracts:end -->` read-only extract blocks.',
    '- **Inline Flashcards & Wiki Links**: Use RemNote-style inline card syntax inside notes (`概念 :: 定义`, `问题 >> 答案`, `{{c1::挖空}}`) and `[[双链]]` wiki links across topics and notes.',
    '- **Triggering Sync**: Run Sync in the Lectio UI or call `POST /api/vault/sync` (`{"pull_external": true}`) to compile disk edits and inline flashcards directly into the RWKV / FSRS scheduling database.',
    '',
  ].join('\n');
}

function renderReadingTreeLines(
  topics: Topic[],
  topicPaths: Map<string, string>,
  folderPaths: Map<string, string>,
): string[] {
  const topicIds = new Set(topics.map((t) => t.id));
  const byParent = new Map<string | null, Topic[]>();
  const readingTopicIds = new Set<string>();
  for (const t of topics) {
    const rel = topicPaths.get(t.id);
    if (!t.is_folder && (!rel || !rel.startsWith('reading/'))) continue;
    readingTopicIds.add(t.id);
    const parentKey = t.parent_id && topicIds.has(t.parent_id) ? t.parent_id : null;
    const arr = byParent.get(parentKey) ?? [];
    arr.push(t);
    byParent.set(parentKey, arr);
  }
  for (const list of byParent.values()) {
    list.sort((a, b) => {
      if (a.is_folder !== b.is_folder) return b.is_folder - a.is_folder;
      const ao = a.tree_order > 0 ? a.tree_order : Number.MAX_SAFE_INTEGER;
      const bo = b.tree_order > 0 ? b.tree_order : Number.MAX_SAFE_INTEGER;
      return ao !== bo ? ao - bo : b.priority !== a.priority ? b.priority - a.priority : a.title.localeCompare(b.title, 'zh-CN');
    });
  }

  const lines: string[] = [];
  const visited = new Set<string>();
  const walk = (parentId: string | null, depth: number) => {
    const indent = '  '.repeat(depth);
    for (const node of byParent.get(parentId) ?? []) {
      if (visited.has(node.id)) continue;
      visited.add(node.id);
      if (node.is_folder) {
        const folderRel = folderPaths.get(node.id) ?? `reading/${node.title}`;
        const folderSeg = folderRel.split('/').pop() || node.title;
        lines.push(`${indent}- [📁 ${folderSeg}/](${folderRel}/_overview.md)`);
      } else {
        const rel = topicPaths.get(node.id);
        if (rel) {
          lines.push(`${indent}- [${node.title}](${rel}) · P${node.priority} — ${summarizeOneLine(node.body, 90)}`);
        }
      }
      walk(node.id, depth + 1);
    }
  };
  walk(null, 0);
  for (const t of topics) {
    if (!visited.has(t.id) && !t.is_folder && readingTopicIds.has(t.id)) {
      lines.push(`- [${t.title}](${topicPaths.get(t.id)!}) · P${t.priority} — ${summarizeOneLine(t.body, 90)}`);
    }
  }
  return lines.length > 0 ? lines : ['- _(暂无阅读主题)_'];
}

function cleanTableCell(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
}

function buildCardsOverviewMarkdown(cards: VaultIndexPayload['cards']): string {
  return [
    '# Lectio 间隔重复卡片总览 (Open Data Vault)',
    '',
    `> 共 **${cards.length}** 张卡片`,
    '',
    '| ID | 类型 | 来源主题 | 正面 / 挖空 | 背面 / 答案 | 复习次数 |',
    '|---|---|---|---|---|---:|',
    ...cards.map(
      (c) =>
        `| ${c.numeric_id} | ${c.kind} | ${String(c.deck_name).replace(/\|/g, '·')} | ${cleanTableCell(
          String(c.front),
        ).slice(0, 80)} | ${cleanTableCell(String(c.back)).slice(0, 60)} | ${c.reps} |`,
    ),
    '',
  ].join('\n');
}

function buildVocabularyMarkdown(vocab: VaultIndexPayload['vocab']): string {
  return [
    '# Lectio 语境词表 (Open Data Vault)',
    '',
    `> 共 **${vocab.length}** 个词条`,
    '',
    '| 词 | 语种 | 状态 | 等级 | 释义 | 出现次数 | 卡片 | 最近语境 |',
    '|---|---|---|---:|---|---:|---:|---|',
    ...vocab.map(
      (w) =>
        `| ${cleanTableCell(w.lemma)} | ${cleanTableCell(w.lang)} | ${w.status} | ${w.level} | ${cleanTableCell(
          w.meaning,
        )} | ${w.occurrence_count} | ${w.card_count} | ${cleanTableCell(w.last_sentence ?? '').slice(0, 100)} |`,
    ),
    '',
  ].join('\n');
}

export function writeVaultContextFiles(
  vaultDir: string,
  payload: VaultIndexPayload,
  overviewPaths: string[],
  cache?: Map<string, MirrorFileState>,
): { written: number; contextPaths: string[] } {
  const activeExtracts = payload.extracts.filter((e) => e.status !== 'dropped');
  const inboxTopics = payload.topics.filter((t) => !t.is_folder && (payload.topicPaths.get(t.id) ?? '').startsWith('inbox/'));
  const readingTopics = payload.topics.filter((t) => !t.is_folder && (payload.topicPaths.get(t.id) ?? '').startsWith('reading/'));

  const topOverviewLinks = [
    '- [AGENTS.md](AGENTS.md) · AI Agent 渐进上下文与双向同步规范 (`SCHEMA`)',
    '- [reading/_overview.md](reading/_overview.md) · 阅读知识库总览导读 (`L1`)',
    ...(overviewPaths.includes('inbox/_overview.md')
      ? ['- [inbox/_overview.md](inbox/_overview.md) · 收件箱导读 (`L1`)']
      : []),
    ...(overviewPaths.includes('notes/_overview.md')
      ? ['- [notes/_overview.md](notes/_overview.md) · 原子笔记导读 (`L1`)']
      : []),
    `- [cards-overview.md](cards-overview.md) · 间隔重复卡片总览（${payload.cards.length} 张）`,
    `- [vocabulary.md](vocabulary.md) · 语境习词全局词表（${payload.vocab.length} 词）`,
    '- [log.md](log.md) · 知识库时间线活动日志 (`LOG`)',
  ];

  const indexMd = [
    '# Lectio 本地知识库全局摘要索引 (L0 Abstract Catalog)',
    '',
    `> 阅读主题 **${readingTopics.length}** 篇 · L1 目录导读 **${overviewPaths.length}** 份 · 收件箱 **${inboxTopics.length}** 篇 · 原子笔记 **${payload.notes.length}** 篇 · 渐进摘录 **${activeExtracts.length}** 条 · 间隔重复卡 **${payload.cards.length}** 张 · 语境词条 **${payload.vocab.length}** 个`,
    '',
    '## 导航入口 (`SCHEMA` / `L1` / `LOG`)',
    '',
    ...topOverviewLinks,
    '',
    '## 阅读知识树 (`reading/`)',
    '',
    ...renderReadingTreeLines(payload.topics, payload.topicPaths, payload.folderPaths),
    '',
    '## 收件箱 (`inbox/`)',
    '',
    ...(inboxTopics.length > 0
      ? inboxTopics.map(
          (t) => `- [${t.title}](${payload.topicPaths.get(t.id)!}) · P${t.priority} (\`${t.source_kind}\`) — ${summarizeOneLine(t.body, 90)}`,
        )
      : ['- _(收件箱为空)_']),
    '',
    '## 原子笔记 (`notes/`)',
    '',
    ...(payload.notes.length > 0
      ? payload.notes.map(
          (n) => `- [${n.title}](${payload.notePaths.get(n.id)!})${n.tags ? ` · 标签: \`${n.tags}\`` : ''} — ${summarizeOneLine(n.body, 90)}`,
        )
      : ['- _(暂无原子笔记)_']),
    '',
  ].join('\n');

  let written = 0;
  if (writeVaultTextIfChanged(path.join(vaultDir, 'AGENTS.md'), buildAgentsMarkdown(), cache).wrote) written++;
  if (writeVaultTextIfChanged(path.join(vaultDir, 'index.md'), indexMd, cache).wrote) written++;
  if (writeVaultTextIfChanged(path.join(vaultDir, 'cards-overview.md'), buildCardsOverviewMarkdown(payload.cards), cache).wrote) {
    written++;
  }
  if (writeVaultTextIfChanged(path.join(vaultDir, 'vocabulary.md'), buildVocabularyMarkdown(payload.vocab), cache).wrote) {
    written++;
  }
  if (!fs.existsSync(path.join(vaultDir, 'log.md'))) {
    appendVaultLog(vaultDir, 'bootstrap', '初始化本地 Markdown 知识库', [
      `阅读主题 ${readingTopics.length} 篇 · 收件箱 ${inboxTopics.length} 篇 · 原子笔记 ${payload.notes.length} 篇`,
      `渐进摘录 ${activeExtracts.length} 条 · 间隔重复卡 ${payload.cards.length} 张`,
    ]);
    written++;
  }
  return {
    written,
    contextPaths: ['AGENTS.md', 'index.md', 'cards-overview.md', 'vocabulary.md', 'log.md'],
  };
}
