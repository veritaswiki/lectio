/**
 * 多源迁移解析器（纯函数，可在服务端与浏览器端复用）：
 * 1. Anki TSV / TXT 导出包（含 Cloze / 问答 / 标签）
 * 2. Anki / Symbiote JSON 牌组包（支持携带历史 revlog 冷启动 RWKV/FSRS）
 * 3. Kindle My Clippings.txt（兼容中英文双格式，自动去重）
 */

import type { CardKind } from './types.ts';

export interface ImportedCardItem {
  front: string;
  back: string;
  kind: CardKind;
  deck_name: string;
  tags: string[];
  revlog?: Array<{
    rating: 1 | 2 | 3 | 4;
    duration_ms: number;
    reviewed_at: number;
  }>;
}

export interface ImportedKindleBook {
  title: string;
  author: string;
  highlights: Array<{
    text: string;
    location: string;
    added_at: string;
  }>;
}

export interface ParsedImportBundle {
  format: 'anki-tsv' | 'anki-json' | 'kindle-clippings';
  cards: ImportedCardItem[];
  books: ImportedKindleBook[];
  warnings: string[];
}

function stripBasicHtml(input: string): string {
  return input
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

function detectCardKind(front: string, back: string): CardKind {
  if (/\{\{c\d+::[\s\S]+?\}\}/.test(front)) return 'cloze';
  if (!back.trim() && /\{\{.+?\}\}/.test(front)) return 'cloze';
  return 'qa';
}

/**
 * 解析 Anki 导出的制表符分隔文本（.tsv / .txt）
 * 支持 `#separator:tab`、`#html:true` 等 Anki 2.1+ 元数据头。
 */
export function parseAnkiTsv(raw: string, defaultDeck = 'Anki 导入牌组'): ParsedImportBundle {
  const warnings: string[] = [];
  const cards: ImportedCardItem[] = [];
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  let separator = '\t';
  let deckName = defaultDeck;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? '';
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed.startsWith('#')) {
      const sepMatch = /^#separator:(.+)$/i.exec(trimmed);
      if (sepMatch) {
        const s = sepMatch[1]!.trim().toLowerCase();
        if (s === 'tab') separator = '\t';
        else if (s === 'comma') separator = ',';
        else if (s === 'semicolon') separator = ';';
      }
      const deckMatch = /^#deck:(.+)$/i.exec(trimmed);
      if (deckMatch && deckMatch[1]!.trim()) {
        deckName = deckMatch[1]!.trim();
      }
      continue;
    }

    const cols = line.split(separator);
    if (cols.length < 2) {
      // Allow single-column cloze card
      const single = stripBasicHtml(cols[0] ?? '');
      if (/\{\{c\d+::/.test(single)) {
        cards.push({
          front: single,
          back: '',
          kind: 'cloze',
          deck_name: deckName,
          tags: [],
        });
      } else {
        warnings.push(`第 ${i + 1} 行列数不足，已跳过`);
      }
      continue;
    }

    const front = stripBasicHtml(cols[0] ?? '');
    const back = stripBasicHtml(cols[1] ?? '');
    if (!front) continue;
    const rawTags = (cols[2] ?? '').trim();
    const tags = rawTags ? rawTags.split(/[\s,]+/).filter(Boolean) : [];
    const rowDeck = (cols[3] ?? '').trim() || deckName;

    cards.push({
      front,
      back,
      kind: detectCardKind(front, back),
      deck_name: rowDeck,
      tags,
    });
  }

  return { format: 'anki-tsv', cards, books: [], warnings };
}

/**
 * 解析 Anki / Symbiote JSON 牌组包（支持携带 revlog 复习日志）
 */
export function parseAnkiJson(raw: string, defaultDeck = 'JSON 导入牌组'): ParsedImportBundle {
  const warnings: string[] = [];
  const cards: ImportedCardItem[] = [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { format: 'anki-json', cards: [], books: [], warnings: ['JSON 格式无效，无法解析'] };
  }

  const root = parsed as Record<string, unknown>;
  const items: unknown[] = Array.isArray(parsed)
    ? parsed
    : Array.isArray(root?.cards)
      ? root.cards
      : Array.isArray(root?.notes)
        ? root.notes
        : [];
  const rootDeck =
    typeof root?.deck_name === 'string' && root.deck_name.trim()
      ? root.deck_name.trim()
      : typeof root?.name === 'string' && root.name.trim()
        ? root.name.trim()
        : defaultDeck;

  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const fields = Array.isArray(obj.fields) ? obj.fields : null;
    const rawFront =
      typeof obj.front === 'string'
        ? obj.front
        : typeof obj.question === 'string'
          ? obj.question
          : fields && typeof fields[0] === 'string'
            ? fields[0]
            : '';
    const rawBack =
      typeof obj.back === 'string'
        ? obj.back
        : typeof obj.answer === 'string'
          ? obj.answer
          : fields && typeof fields[1] === 'string'
            ? fields[1]
            : '';

    const front = stripBasicHtml(rawFront);
    const back = stripBasicHtml(rawBack);
    if (!front) continue;

    const tags = Array.isArray(obj.tags)
      ? obj.tags.map((t) => String(t).trim()).filter(Boolean)
      : typeof obj.tags === 'string'
        ? obj.tags.split(/[\s,]+/).filter(Boolean)
        : [];

    const revlogRaw = Array.isArray(obj.revlog) ? obj.revlog : [];
    const revlog: ImportedCardItem['revlog'] = [];
    for (const r of revlogRaw) {
      if (!r || typeof r !== 'object') continue;
      const ro = r as Record<string, unknown>;
      const ratingNum = Number(ro.rating ?? ro.ease ?? 3);
      const rating = (Math.max(1, Math.min(4, Math.round(ratingNum))) || 3) as 1 | 2 | 3 | 4;
      const reviewedAt = Number(ro.reviewed_at ?? ro.id ?? ro.timestamp ?? 0);
      if (!Number.isFinite(reviewedAt) || reviewedAt <= 0) continue;
      const durationMs = Math.max(500, Math.min(300_000, Number(ro.duration_ms ?? ro.time ?? 4000)));
      revlog.push({ rating, duration_ms: durationMs, reviewed_at: Math.round(reviewedAt) });
    }
    revlog.sort((a, b) => a.reviewed_at - b.reviewed_at);

    const explicitKind = typeof obj.kind === 'string' ? obj.kind : '';
    const kind: CardKind =
      explicitKind === 'cloze' ||
      explicitKind === 'qa' ||
      explicitKind === 'concept' ||
      explicitKind === 'vocab'
        ? explicitKind
        : detectCardKind(front, back);

    cards.push({
      front,
      back,
      kind,
      deck_name:
        typeof obj.deck_name === 'string' && obj.deck_name.trim() ? obj.deck_name.trim() : rootDeck,
      tags,
      revlog: revlog.length > 0 ? revlog : undefined,
    });
  }

  if (cards.length === 0) {
    warnings.push('未在 JSON 中找到有效的卡片字段（支持 front/back、question/answer 或 fields[]）');
  }

  return { format: 'anki-json', cards, books: [], warnings };
}

/**
 * 解析 Kindle `My Clippings.txt`（兼容中英文 Kindle 标注格式并按书名聚合去重）
 */
export function parseKindleClippings(raw: string): ParsedImportBundle {
  const warnings: string[] = [];
  const entries = raw
    .replace(/\uFEFF/g, '')
    .replace(/\r\n/g, '\n')
    .split(/^={5,}\s*$/m)
    .map((block) => block.trim())
    .filter(Boolean);

  const bookMap = new Map<string, ImportedKindleBook>();
  const seenText = new Set<string>();

  for (const entry of entries) {
    const lines = entry.split('\n').map((l) => l.trim());
    if (lines.length < 3) continue;

    const header = lines[0] ?? '';
    const meta = lines[1] ?? '';
    const body = lines
      .slice(2)
      .filter((l) => l.length > 0)
      .join('\n')
      .trim();
    if (!body) continue;

    // Extract title and optional (Author)
    const authorMatch = /^(.*?)\s*\(([^()]+)\)\s*$/.exec(header);
    const title = (authorMatch ? authorMatch[1]! : header).trim() || 'Kindle 未命名书籍';
    const author = (authorMatch ? authorMatch[2]! : '').trim();

    const dedupeKey = `${title.toLowerCase()}::${body.toLowerCase()}`;
    if (seenText.has(dedupeKey)) continue;
    seenText.add(dedupeKey);

    const metaParts = meta.replace(/^-\s*/, '').split('|').map((p) => p.trim());
    const location = metaParts[0] ?? '';
    const addedAt = metaParts[metaParts.length - 1] ?? '';

    let book = bookMap.get(title);
    if (!book) {
      book = { title, author, highlights: [] };
      bookMap.set(title, book);
    }
    book.highlights.push({
      text: body,
      location,
      added_at: addedAt,
    });
  }

  const books = Array.from(bookMap.values());
  if (books.length === 0) {
    warnings.push('未检测到 Kindle 标注分隔符（==========）或有效高亮内容');
  }

  return {
    format: 'kindle-clippings',
    cards: [],
    books,
    warnings,
  };
}

/**
 * 自动探测输入格式并解析
 */
export function parseExternalKnowledgeBundle(raw: string, filename = ''): ParsedImportBundle {
  const trimmed = raw.trim();
  const lowerName = filename.toLowerCase();
  if (lowerName.endsWith('.json') || trimmed.startsWith('{') || trimmed.startsWith('[')) {
    return parseAnkiJson(trimmed);
  }
  if (/^={5,}\s*$/m.test(trimmed) || lowerName.includes('clipping')) {
    return parseKindleClippings(trimmed);
  }
  return parseAnkiTsv(trimmed);
}
