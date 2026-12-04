import fs from 'node:fs';
import path from 'node:path';
import type { AtomicNote, Extract, Topic } from '../../shared/types.ts';
import type { JoinedCardRow } from '../db/rows.ts';
import type { MirrorFileState } from '../mirror.ts';
import { walkVaultFiles } from './vaultFormat.ts';
import { summarizeOneLine, writeVaultTextIfChanged, type VaultIndexPayload } from './vaultIndexes.ts';

interface FolderOverviewNode {
  folderRel: string;
  title: string;
  treeOrder: number;
  priority: number;
  subfolders: FolderOverviewNode[];
  directDocs: Topic[];
}

function cleanInline(raw: string, maxChars: number): string {
  const s = raw.replace(/\s+/g, ' ').trim();
  return !s ? '' : s.length > maxChars ? `${s.slice(0, maxChars)}…` : s;
}

function compareTopicsForOverview(a: Topic, b: Topic): number {
  const ao = a.tree_order > 0 ? a.tree_order : Number.MAX_SAFE_INTEGER;
  const bo = b.tree_order > 0 ? b.tree_order : Number.MAX_SAFE_INTEGER;
  return ao !== bo ? ao - bo : b.priority !== a.priority ? b.priority - a.priority : a.title.localeCompare(b.title, 'zh-CN');
}

function renderExtractsSection(
  extracts: Extract[],
  totalCount: number,
  topicTitleById: Map<string, string>,
  emptyHint: string,
): string[] {
  const lines = ['## 本分支重点摘录与批注', ''];
  if (totalCount === 0 || extracts.length === 0) {
    lines.push(`- _(${emptyHint})_`, '');
    return lines;
  }
  for (const ex of extracts.slice(0, 25)) {
    const srcTitle = topicTitleById.get(ex.topic_id) ?? '阅读主题';
    const notePart = ex.note_annotation ? ` _(批注：${cleanInline(ex.note_annotation, 120)})_` : '';
    lines.push(`- **${srcTitle}**：${cleanInline(ex.text, 220)}${notePart}`);
  }
  if (totalCount > 25) {
    lines.push(`- _…另有 ${totalCount - 25} 条摘录见各篇 L2 正文_`);
  }
  lines.push('');
  return lines;
}

function renderCardsSection(cards: JoinedCardRow[], totalCount: number): string[] {
  const lines = ['## 本分支核心记忆卡提要', ''];
  if (totalCount === 0 || cards.length === 0) {
    lines.push('- _(本分支暂无记忆卡)_', '');
    return lines;
  }
  for (const c of cards.slice(0, 20)) {
    lines.push(`- [${c.kind}] ${cleanInline(String(c.front), 120)} -> ${cleanInline(String(c.back), 160)}`);
  }
  if (totalCount > 20) {
    lines.push(`- _…另有 ${totalCount - 20} 张卡片见对应文档_`);
  }
  lines.push('');
  return lines;
}

function renderTopicBranchOverview(opts: {
  folderRel: string;
  title: string;
  subfolders: Array<{ seg: string; title: string; docCount: number; extractCount: number; cardCount: number }>;
  directDocs: Array<{ fileName: string; topic: Topic }>;
  subtreeDocCount: number;
  subtreeExtractCount: number;
  subtreeCardCount: number;
  subtreeExtracts: Extract[];
  subtreeCards: JoinedCardRow[];
  topicTitleById: Map<string, string>;
}): string {
  const toIndexRel = path.posix.relative(opts.folderRel, 'index.md');
  const parentDir = path.posix.dirname(opts.folderRel);
  const navParts = [
    ...(parentDir !== '.' ? [`上级导读：[../_overview.md](../_overview.md)`] : []),
    `全局索引：[index.md](${toIndexRel})`,
    `本分支文档 **${opts.subtreeDocCount}** 篇 · 摘录 **${opts.subtreeExtractCount}** 条 · 卡片 **${opts.subtreeCardCount}** 张`,
  ];

  const lines = [
    '---',
    'type: "overview"',
    'tier: "L1"',
    `folder: ${JSON.stringify(opts.folderRel)}`,
    `doc_count: ${opts.subtreeDocCount}`,
    `extract_count: ${opts.subtreeExtractCount}`,
    `card_count: ${opts.subtreeCardCount}`,
    '---',
    '',
    `# ${opts.title} · 目录导读 (L1 Overview)`,
    '',
    `> ${navParts.join(' · ')}`,
    '',
  ];

  if (opts.subfolders.length > 0) {
    lines.push('## 子目录导读', '');
    for (const sub of opts.subfolders) {
      lines.push(
        `- [📁 ${sub.title}/](./${sub.seg}/_overview.md) · 文档 ${sub.docCount} 篇 · 摘录 ${sub.extractCount} 条 · 卡片 ${sub.cardCount} 张`,
      );
    }
    lines.push('');
  }

  lines.push('## 本层直属文档', '');
  if (opts.directDocs.length === 0) {
    lines.push(
      opts.subfolders.length > 0
        ? '- _(本层无直属文档，请查阅上方子目录导读)_'
        : '- _(暂无文档)_',
      '',
    );
  } else {
    for (const { fileName, topic } of opts.directDocs) {
      lines.push(`- [${topic.title}](./${fileName}) · P${topic.priority} — ${summarizeOneLine(topic.body, 180)}`);
    }
    lines.push('');
  }

  lines.push(
    ...renderExtractsSection(opts.subtreeExtracts, opts.subtreeExtractCount, opts.topicTitleById, '本分支暂无渐进摘录'),
    ...renderCardsSection(opts.subtreeCards, opts.subtreeCardCount),
  );
  return lines.join('\n');
}

function renderNotesOverview(
  notes: AtomicNote[],
  notePaths: Map<string, string>,
  cards: JoinedCardRow[],
  topicTitleById: Map<string, string>,
): string {
  const noteIds = new Set(notes.map((n) => n.id));
  const noteCards = cards.filter((c) => c.note_id !== null && noteIds.has(String(c.note_id)));
  const lines = [
    '---',
    'type: "overview"',
    'tier: "L1"',
    'folder: "notes"',
    `doc_count: ${notes.length}`,
    'extract_count: 0',
    `card_count: ${noteCards.length}`,
    '---',
    '',
    '# 原子笔记 (notes/) · 目录导读 (L1 Overview)',
    '',
    `> 全局索引：[index.md](../index.md) · 原子笔记 **${notes.length}** 篇 · 关联记忆卡 **${noteCards.length}** 张`,
    '',
    '## 本层直属文档',
    '',
    ...notes.map((n) => {
      const fileName = path.posix.basename(notePaths.get(n.id) ?? `${n.title}.md`);
      const tagPart = n.tags ? ` · 标签: \`${n.tags}\`` : '';
      return `- [${n.title}](./${fileName}) · P75${tagPart} · 卡片 ${n.generated_card_count} 张 — ${summarizeOneLine(n.body, 180)}`;
    }),
    '',
    ...renderExtractsSection([], 0, topicTitleById, '原子笔记已直接编译为下方记忆卡'),
    ...renderCardsSection(noteCards, noteCards.length),
  ];
  return lines.join('\n');
}

function pruneEmptyReadingSubdirs(readingDir: string, activeFolderRels: Set<string>, vaultDir: string): void {
  if (!fs.existsSync(readingDir)) return;
  const walk = (dir: string) => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!item.isDirectory()) continue;
      const abs = path.join(dir, item.name);
      walk(abs);
      const rel = path.relative(vaultDir, abs).split(path.sep).join('/');
      if (!activeFolderRels.has(rel)) {
        try {
          if (fs.readdirSync(abs).length === 0) fs.rmdirSync(abs);
        } catch { /* ignore */ }
      }
    }
  };
  walk(readingDir);
}

export function writeVaultOverviews(
  vaultDir: string,
  payload: VaultIndexPayload,
  cache?: Map<string, MirrorFileState>,
): { written: number; overviewPaths: string[] } {
  const activeExtracts = payload.extracts
    .filter((e) => e.status !== 'dropped')
    .slice()
    .sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));
  const topicTitleById = new Map(payload.topics.map((t) => [t.id, t.title]));

  const nodes = new Map<string, FolderOverviewNode>();
  const ensureNode = (folderRel: string, title?: string, folderTopic?: Topic): FolderOverviewNode => {
    let node = nodes.get(folderRel);
    if (!node) {
      node = {
        folderRel,
        title: title ?? (folderRel === 'reading' ? '阅读知识库 (reading/)' : path.posix.basename(folderRel)),
        treeOrder: folderTopic && folderTopic.tree_order > 0 ? folderTopic.tree_order : Number.MAX_SAFE_INTEGER,
        priority: folderTopic ? folderTopic.priority : 0,
        subfolders: [],
        directDocs: [],
      };
      nodes.set(folderRel, node);
      if (folderRel !== 'reading') {
        const parentRel = path.posix.dirname(folderRel);
        if (parentRel === 'reading' || parentRel.startsWith('reading/')) {
          ensureNode(parentRel).subfolders.push(node);
        }
      }
    } else if (folderTopic) {
      node.title = folderTopic.title;
      node.treeOrder = folderTopic.tree_order > 0 ? folderTopic.tree_order : Number.MAX_SAFE_INTEGER;
      node.priority = folderTopic.priority;
    }
    return node;
  };

  ensureNode('reading', '阅读知识库 (reading/)');
  for (const t of payload.topics) {
    if (!t.is_folder) continue;
    const folderRel = payload.folderPaths.get(t.id);
    if (folderRel && (folderRel === 'reading' || folderRel.startsWith('reading/'))) {
      ensureNode(folderRel, t.title, t);
    }
  }
  for (const t of payload.topics) {
    if (t.is_folder) continue;
    const rel = payload.topicPaths.get(t.id);
    if (rel && rel.startsWith('reading/')) {
      ensureNode(path.posix.dirname(rel)).directDocs.push(t);
    }
  }

  for (const node of nodes.values()) {
    node.subfolders.sort((a, b) =>
      a.treeOrder !== b.treeOrder ? a.treeOrder - b.treeOrder : b.priority !== a.priority ? b.priority - a.priority : a.title.localeCompare(b.title, 'zh-CN'),
    );
    node.directDocs.sort(compareTopicsForOverview);
  }

  // Single-pass O(E + C) bucket indexing + bounded O(Nodes) bottom-up memoized rollups
  const extractsByTopic = new Map<string, Extract[]>();
  const extractTopicById = new Map<string, string>();
  for (const ex of activeExtracts) {
    extractTopicById.set(ex.id, ex.topic_id);
    const list = extractsByTopic.get(ex.topic_id);
    if (list) list.push(ex);
    else extractsByTopic.set(ex.topic_id, [ex]);
  }

  const cardsByTopic = new Map<string, JoinedCardRow[]>();
  for (const card of payload.cards) {
    const ownerTopicId =
      card.topic_id !== null
        ? String(card.topic_id)
        : card.extract_id !== null
          ? (extractTopicById.get(String(card.extract_id)) ?? null)
          : null;
    if (!ownerTopicId) continue;
    const list = cardsByTopic.get(ownerTopicId);
    if (list) list.push(card);
    else cardsByTopic.set(ownerTopicId, [card]);
  }

  const MAX_OVERVIEW_EXTRACTS = 25;
  const MAX_OVERVIEW_CARDS = 20;

  interface BranchRollup {
    docCount: number;
    extractCount: number;
    cardCount: number;
    topExtracts: Extract[];
    topCards: JoinedCardRow[];
  }

  const mergeTopExtracts = (a: Extract[], b: readonly Extract[]): Extract[] => {
    if (a.length === 0) return b.slice(0, MAX_OVERVIEW_EXTRACTS);
    if (b.length === 0) return a;
    const merged: Extract[] = [];
    let i = 0;
    let j = 0;
    while (merged.length < MAX_OVERVIEW_EXTRACTS && (i < a.length || j < b.length)) {
      if (i >= a.length) {
        merged.push(b[j++]!);
      } else if (j >= b.length) {
        merged.push(a[i++]!);
      } else {
        const ea = a[i]!;
        const eb = b[j]!;
        const cmp = ea.created_at - eb.created_at || ea.id.localeCompare(eb.id);
        merged.push(cmp <= 0 ? a[i++]! : b[j++]!);
      }
    }
    return merged;
  };

  const mergeTopCards = (a: JoinedCardRow[], b: readonly JoinedCardRow[]): JoinedCardRow[] => {
    if (a.length === 0) return b.slice(0, MAX_OVERVIEW_CARDS);
    if (b.length === 0) return a;
    const merged: JoinedCardRow[] = [];
    let i = 0;
    let j = 0;
    while (merged.length < MAX_OVERVIEW_CARDS && (i < a.length || j < b.length)) {
      if (i >= a.length) {
        merged.push(b[j++]!);
      } else if (j >= b.length) {
        merged.push(a[i++]!);
      } else {
        const cmp = Number(a[i]!.numeric_id) - Number(b[j]!.numeric_id);
        merged.push(cmp <= 0 ? a[i++]! : b[j++]!);
      }
    }
    return merged;
  };

  const rollupCache = new Map<string, BranchRollup>();
  const getBranchRollup = (node: FolderOverviewNode): BranchRollup => {
    const cached = rollupCache.get(node.folderRel);
    if (cached) return cached;

    let docCount = node.directDocs.length;
    let extractCount = 0;
    let cardCount = 0;
    let topExtracts: Extract[] = [];
    let topCards: JoinedCardRow[] = [];

    for (const doc of node.directDocs) {
      const docExs = extractsByTopic.get(doc.id);
      if (docExs && docExs.length > 0) {
        extractCount += docExs.length;
        topExtracts = mergeTopExtracts(topExtracts, docExs);
      }
      const docCards = cardsByTopic.get(doc.id);
      if (docCards && docCards.length > 0) {
        cardCount += docCards.length;
        topCards = mergeTopCards(topCards, docCards);
      }
    }

    for (const sub of node.subfolders) {
      const subRollup = getBranchRollup(sub);
      docCount += subRollup.docCount;
      extractCount += subRollup.extractCount;
      cardCount += subRollup.cardCount;
      topExtracts = mergeTopExtracts(topExtracts, subRollup.topExtracts);
      topCards = mergeTopCards(topCards, subRollup.topCards);
    }

    const res: BranchRollup = { docCount, extractCount, cardCount, topExtracts, topCards };
    rollupCache.set(node.folderRel, res);
    return res;
  };

  const expectedFiles = new Map<string, string>();
  const activeReadingFolders = new Set<string>();

  for (const node of nodes.values()) {
    activeReadingFolders.add(node.folderRel);
    const rollup = getBranchRollup(node);
    const subfolders = node.subfolders.map((sub) => {
      const subRollup = getBranchRollup(sub);
      return {
        seg: path.posix.basename(sub.folderRel),
        title: sub.title,
        docCount: subRollup.docCount,
        extractCount: subRollup.extractCount,
        cardCount: subRollup.cardCount,
      };
    });
    const directDocs = node.directDocs.map((topic) => ({
      fileName: path.posix.basename(payload.topicPaths.get(topic.id)!),
      topic,
    }));
    expectedFiles.set(
      `${node.folderRel}/_overview.md`,
      renderTopicBranchOverview({
        folderRel: node.folderRel,
        title: node.title,
        subfolders,
        directDocs,
        subtreeDocCount: rollup.docCount,
        subtreeExtractCount: rollup.extractCount,
        subtreeCardCount: rollup.cardCount,
        subtreeExtracts: rollup.topExtracts,
        subtreeCards: rollup.topCards,
        topicTitleById,
      }),
    );
  }

  const inboxDocs = payload.topics
    .filter((t) => !t.is_folder && (payload.topicPaths.get(t.id) ?? '').startsWith('inbox/'))
    .sort(compareTopicsForOverview);
  if (inboxDocs.length >= 1) {
    let inboxExCount = 0;
    let inboxCardCount = 0;
    let inboxTopExs: Extract[] = [];
    let inboxTopCards: JoinedCardRow[] = [];
    for (const doc of inboxDocs) {
      const docExs = extractsByTopic.get(doc.id);
      if (docExs && docExs.length > 0) {
        inboxExCount += docExs.length;
        inboxTopExs = mergeTopExtracts(inboxTopExs, docExs);
      }
      const docCards = cardsByTopic.get(doc.id);
      if (docCards && docCards.length > 0) {
        inboxCardCount += docCards.length;
        inboxTopCards = mergeTopCards(inboxTopCards, docCards);
      }
    }
    expectedFiles.set(
      'inbox/_overview.md',
      renderTopicBranchOverview({
        folderRel: 'inbox',
        title: '收件箱 (inbox/)',
        subfolders: [],
        directDocs: inboxDocs.map((topic) => ({
          fileName: path.posix.basename(payload.topicPaths.get(topic.id)!),
          topic,
        })),
        subtreeDocCount: inboxDocs.length,
        subtreeExtractCount: inboxExCount,
        subtreeCardCount: inboxCardCount,
        subtreeExtracts: inboxTopExs,
        subtreeCards: inboxTopCards,
        topicTitleById,
      }),
    );
  }

  if (payload.notes.length >= 1) {
    expectedFiles.set(
      'notes/_overview.md',
      renderNotesOverview(payload.notes, payload.notePaths, payload.cards, topicTitleById),
    );
  }

  let written = 0;
  for (const [rel, content] of expectedFiles.entries()) {
    if (writeVaultTextIfChanged(path.join(vaultDir, rel), content, cache).wrote) written++;
  }

  for (const sub of ['inbox', 'reading', 'notes'] as const) {
    for (const rel of walkVaultFiles(vaultDir, sub, true)) {
      if (path.posix.basename(rel).toLowerCase() === '_overview.md' && !expectedFiles.has(rel)) {
        const full = path.join(vaultDir, rel);
        try {
          if (fs.existsSync(full)) fs.unlinkSync(full);
          cache?.delete(full);
        } catch { /* ignore */ }
      }
    }
  }
  pruneEmptyReadingSubdirs(path.join(vaultDir, 'reading'), activeReadingFolders, vaultDir);

  return {
    written,
    overviewPaths: Array.from(expectedFiles.keys()).sort((a, b) => a.localeCompare(b)),
  };
}
