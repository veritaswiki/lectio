/**
 * 分章（Chapter Planning）——「导入一本书 → 拆成多篇主题」的纯决策层
 *
 * 策略优先级（前面的命中就用前面的；切不出 ≥ MIN_CHAPTERS 章时会降级到下一档）：
 *   1. Markdown 一级标题 `#`
 *   2. Markdown 二级标题 `##`（只有一个 `#` 但有很多 `##` 时用这个，`#` 那行当作书名）
 *   3. 章节标记：第X章 / 第X节 / 第一部分 / Chapter N / 独占一行的纯数字或罗马数字
 *   4. 兜底：按体量切（每约 N 段或 M 字一块），并在 plan 里如实标明「是兜底」
 */

import { splitBody } from '../shared/blocks.ts';
import {
  cleanTitle,
  HEADING_RE,
  markdownBoundaries,
  maskCodeFences,
  numberingBoundaries,
  paragraphSpans,
  sliceBody,
  stripFrontmatter,
  type Boundary,
  type ParagraphSpan,
} from './chaptersLex.ts';

export { paragraphSpans, stripFrontmatter, type ParagraphSpan };

const MIN_CHAPTERS = 2;
const TARGET_PARAGRAPHS = 40;
const TARGET_CHARS = 3000;
const MAX_TITLE_CHARS = 60;

/** 导言（第一个标题之前的正文）的标题 */
export const PREAMBLE_TITLE = '导言';

/** 这次识别用了什么策略 */
export type ChapterStrategy = 'markdown-h1' | 'markdown-h2' | 'numbering' | 'volume' | 'empty';

/** 某一章是怎么被切出来的 */
export type ChapterKind = 'heading' | 'numbering' | 'volume' | 'preamble';

export interface Chapter {
  /** 0 起的章序号 */
  index: number;
  /** 章节标题（已清洗：去掉 `#`、首尾空白） */
  title: string;
  /** 正文：不含标题行本身，保留原始换行与格式 */
  body: string;
  /** 标题行在原文中的行号（1 起，含 frontmatter 行）；导言取第一段正文的行号 */
  startLine: number;
  /** 正文最后一行在原文中的行号（1 起）；章末空行不计入 */
  endLine: number;
  /** Markdown 标题级别（1/2）；numbering / volume / 导言为 0 */
  level: number;
  /** 这章的来源 */
  kind: ChapterKind;
  /** 原始标题行文本 */
  rawTitle: string;
  /** 是否为导言（第一个标题之前的正文） */
  isPreamble: boolean;
  /** 非空白字符数 */
  chars: number;
  /** 段落数，与 shared/blocks.ts 的 splitBody 同一套规则 */
  paragraphs: number;
}

export interface ChapterPlanStats {
  lines: number;
  frontmatterLines: number;
  h1Count: number;
  h2Count: number;
  numberingCount: number;
  skippedEmptyChapters: number;
  degradedFrom: ChapterStrategy | null;
}

export interface ChapterPlan {
  chapters: Chapter[];
  strategy: ChapterStrategy;
  strategyNote: string;
  bookTitle: string | null;
  stats: ChapterPlanStats;
}

interface RawChapter {
  title: string;
  body: string;
  startLine: number;
  endLine: number;
  level: number;
  kind: ChapterKind;
  rawTitle: string;
  isPreamble: boolean;
}

/** 按给定边界切章：边界行本身变成标题，不进正文 */
function cutByBoundaries(
  lines: string[],
  boundaries: Boundary[],
  kind: ChapterKind,
  offset: number,
): { chapters: RawChapter[]; skipped: number } {
  const chapters: RawChapter[] = [];
  let skipped = 0;

  for (let i = 0; i < boundaries.length; i++) {
    const head = boundaries[i];
    const bodyFrom = head.line;
    const bodyTo = i + 1 < boundaries.length ? boundaries[i + 1].line - 1 : lines.length;
    const { body, end } = sliceBody(lines, bodyFrom, bodyTo);

    if (body.trim().length === 0) {
      skipped++;
      continue;
    }
    chapters.push({
      title: head.title,
      body,
      startLine: head.line + offset,
      endLine: end + 1 + offset,
      level: head.level,
      kind,
      rawTitle: head.rawTitle,
      isPreamble: false,
    });
  }
  return { chapters, skipped };
}

/** 切导言：第一个边界之前、没挂在任何标题下的正文 */
function cutPreamble(
  lines: string[],
  firstBoundaryLine: number,
  stripLeadingH1: boolean,
  offset: number,
): { chapter: RawChapter | null; bookTitle: string | null } {
  const raw = lines.slice(0, firstBoundaryLine - 1);
  let bookTitle: string | null = null;
  let from = 0;

  if (stripLeadingH1) {
    while (from < raw.length && raw[from].trim() === '') from++;
    while (from < raw.length) {
      const m = HEADING_RE.exec(raw[from]);
      if (!m || m[1].length !== 1) break;
      const title = cleanTitle(m[2]);
      if (!title) break;
      if (!bookTitle) bookTitle = title;
      from++;
    }
  }

  const { body, start, end } = sliceBody(lines, from, firstBoundaryLine - 1);
  if (body.trim().length === 0) return { chapter: null, bookTitle };

  return {
    chapter: {
      title: PREAMBLE_TITLE,
      body,
      startLine: start + 1 + offset,
      endLine: end + 1 + offset,
      level: 0,
      kind: 'preamble',
      rawTitle: '',
      isPreamble: true,
    },
    bookTitle,
  };
}

/** 体量兜底：每约 TARGET_PARAGRAPHS 段或 TARGET_CHARS 字切一块 */
function cutByVolume(lines: string[], offset: number): RawChapter[] {
  const spans = paragraphSpans(lines);
  const chunks: RawChapter[] = [];

  let chunkStart = -1;
  let chunkEnd = -1;
  let paras = 0;
  let chars = 0;

  const close = () => {
    const { body, start, end } = sliceBody(lines, chunkStart, chunkEnd + 1);
    const firstLine = body.split('\n').find((l) => l.trim().length > 0) ?? '';
    const cleaned = cleanTitle(firstLine.replace(/^ {0,3}#{1,6}\s*/, ''));
    const title =
      cleaned.length > 0 && cleaned.length <= MAX_TITLE_CHARS
        ? cleaned
        : `片段 ${chunks.length + 1}`;
    chunks.push({
      title,
      body,
      startLine: start + 1 + offset,
      endLine: end + 1 + offset,
      level: 0,
      kind: 'volume',
      rawTitle: firstLine.trim(),
      isPreamble: false,
    });
  };

  for (const span of spans) {
    if (chunkStart < 0) chunkStart = span.start;
    chunkEnd = span.end;
    paras++;
    chars += lines
      .slice(span.start, span.end + 1)
      .join('\n')
      .replace(/\s/g, '').length;
    if (paras >= TARGET_PARAGRAPHS || chars >= TARGET_CHARS) {
      close();
      chunkStart = -1;
      chunkEnd = -1;
      paras = 0;
      chars = 0;
    }
  }
  if (chunkStart >= 0) close();

  return chunks;
}

function emptyPlan(strategyNote: string, frontmatterLines: number, lines: number): ChapterPlan {
  return {
    chapters: [],
    strategy: 'empty',
    strategyNote,
    bookTitle: null,
    stats: {
      lines,
      frontmatterLines,
      h1Count: 0,
      h2Count: 0,
      numberingCount: 0,
      skippedEmptyChapters: 0,
      degradedFrom: null,
    },
  };
}

function toChapters(raw: RawChapter[]): Chapter[] {
  return raw.map((c, i) => ({
    index: i,
    title: c.title,
    body: c.body,
    startLine: c.startLine,
    endLine: c.endLine,
    level: c.level,
    kind: c.kind,
    rawTitle: c.rawTitle,
    isPreamble: c.isPreamble,
    chars: c.body.replace(/\s/g, '').length,
    paragraphs: splitBody(c.body).length,
  }));
}

/** 把一篇 Markdown 切成章节计划（纯函数，无副作用）。 */
export function planChapters(markdown: string): ChapterPlan {
  const { text, frontmatterLines } = stripFrontmatter(markdown);
  const lines = text.split(/\r?\n/);

  if (lines.every((l) => l.trim().length === 0)) {
    return emptyPlan(
      frontmatterLines > 0
        ? '文档只有 frontmatter，没有正文'
        : '文档为空或只有空白字符，没有可切的内容',
      frontmatterLines,
      lines.length,
    );
  }

  const masks = maskCodeFences(lines);
  const h1 = markdownBoundaries(lines, masks, 1);
  const h2 = markdownBoundaries(lines, masks, 2);
  const numbering = numberingBoundaries(lines, masks);

  interface Candidate {
    strategy: Exclude<ChapterStrategy, 'empty'>;
    boundaries: Boundary[];
    kind: ChapterKind;
  }

  const candidates: Candidate[] = [];
  if (h1.length > 0) candidates.push({ strategy: 'markdown-h1', boundaries: h1, kind: 'heading' });
  if (h2.length > 0) candidates.push({ strategy: 'markdown-h2', boundaries: h2, kind: 'heading' });
  if (numbering.length > 0) {
    candidates.push({ strategy: 'numbering', boundaries: numbering, kind: 'numbering' });
  }

  const built = candidates.map((c) => {
    const { chapters, skipped } = cutByBoundaries(lines, c.boundaries, c.kind, frontmatterLines);
    const { chapter: preamble, bookTitle } = cutPreamble(
      lines,
      c.boundaries[0].line,
      c.strategy !== 'markdown-h1',
      frontmatterLines,
    );
    return {
      strategy: c.strategy,
      chapters: preamble ? [preamble, ...chapters] : chapters,
      skipped,
      bookTitle,
    };
  });

  const volume = {
    strategy: 'volume' as const,
    chapters: cutByVolume(lines, frontmatterLines),
    skipped: 0,
    bookTitle: null as string | null,
  };
  const allBuilt = [...built, volume];

  const chosen =
    allBuilt.find((b) => b.chapters.length >= MIN_CHAPTERS) ?? allBuilt[allBuilt.length - 1];
  const degradedFrom = chosen === allBuilt[0] ? null : allBuilt[0].strategy;

  let strategyNote: string;
  if (chosen.strategy === 'markdown-h1') {
    strategyNote = `用 ${h1.length} 个一级标题（#）切成 ${chosen.chapters.length} 章`;
  } else if (chosen.strategy === 'markdown-h2') {
    strategyNote =
      h1.length <= 1
        ? `只有 ${h1.length} 个一级标题但有 ${h2.length} 个二级标题（##），改用 ## 切分`
        : `用 ${h2.length} 个二级标题（##）切成 ${chosen.chapters.length} 章`;
  } else if (chosen.strategy === 'numbering') {
    strategyNote = `没有可用的 Markdown 标题，按「第X章 / Chapter N / 独占一行的序号」切成 ${chosen.chapters.length} 章`;
  } else {
    strategyNote = `既没有标题也没有章节标记，按体量兜底切分（目标每块 ${TARGET_PARAGRAPHS} 段 / ${TARGET_CHARS} 字），实际 ${chosen.chapters.length} 块`;
  }
  if (degradedFrom) {
    strategyNote += `；上一档「${degradedFrom}」只切出 ${allBuilt[0].chapters.length} 块，已降级`;
  }

  return {
    chapters: toChapters(chosen.chapters),
    strategy: chosen.strategy,
    strategyNote,
    bookTitle: chosen.bookTitle,
    stats: {
      lines: lines.length,
      frontmatterLines,
      h1Count: h1.length,
      h2Count: h2.length,
      numberingCount: numbering.length,
      skippedEmptyChapters: chosen.skipped,
      degradedFrom,
    },
  };
}
