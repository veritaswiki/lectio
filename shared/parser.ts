/**
 * Cloze, RemNote Inline Syntax (`::`, `>>`, `{{...}}`), `[[WikiLink]]`, and Markdown Import Parser
 */

export interface ParsedClozeSpec {
  clozeIndex: number;
  normalizedTemplate: string; // Standardized {{c1::answer::hint}} template
  plainAnswer: string; // Joined answers for this cloze index
}

export const ROAM_COMPONENT_PREFIXES = [
  'TODO',
  'DONE',
  'query',
  'embed',
  'table',
  'kanban',
  'calc',
  'slider',
  'pomodoro',
  'word-count',
  'attr-table',
  'mermaid',
  'video',
  'audio',
] as const;

const ROAM_PREFIX_ALTERNATION = ROAM_COMPONENT_PREFIXES.join('|');
const ROAM_COMPONENT_INNER_RE = new RegExp(
  `^(?:\\[\\[|(?:${ROAM_PREFIX_ALTERNATION})(?:$|[:\\s(]))`,
  'i',
);

/**
 * Returns true when the inner text of `{{...}}` is a Roam Research component
 * (`{{[[...]]}}`, `{{TODO}}`, `{{DONE}}`, `{{query:...}}`, `{{embed:...}}`,
 * `{{table}}`, `{{kanban}}`, `{{calc:...}}`, `{{slider}}`, `{{pomodoro}}`,
 * `{{word-count}}`, `{{attr-table:...}}`, `{{mermaid}}`) rather than a cloze card.
 */
export function isRoamComponentToken(inner: string): boolean {
  return ROAM_COMPONENT_INNER_RE.test(inner.trim());
}

export const ANKI_CLOZE_RE = /\{\{c(\d+)::([^}:]+)(?:::([^}]+))?\}\}/g;
export const SIMPLE_CLOZE_RE = new RegExp(
  `\\{\\{(?!c\\d+::)(?!\\s*\\[\\[)(?!\\s*(?:${ROAM_PREFIX_ALTERNATION})(?:\\s*\\}\\}|\\s*:|\\s+|\\())([^}:]+)(?:::([^}]+))?\\}\\}`,
  'gi',
);
export const WIKI_LINK_RE = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g;

/**
 * Roam-style structured attribute syntax: key tightly bound to `::` followed by whitespace
 * (e.g. `Author:: Andy Clark` or `Author:: {{Andy Clark}}`), distinct from Lectio
 * concept flashcards (`概念 :: 定义`) which require spaces on both sides of `::`.
 */
export const ROAM_ATTRIBUTE_RE = /^([\w\u4e00-\u9fa5-]+)::\s+(.+)$/;

/** Edit-time `;;` template selector trigger (while saved line-end `;;` stays a list recall card). */
export const EDIT_TEMPLATE_TRIGGER_RE = /(?:^|\s);;([^\s;]*)$/;

export interface ParsedRoamAttribute {
  key: string;
  rawValue: string;
  plainValue: string;
  lineIndex: number;
  hasCloze: boolean;
}

export interface EditTemplateTriggerMatch {
  query: string;
  triggerIndex: number;
}

/**
 * Normalize shorthand `{{关键词}}` or `{{关键词::提示}}` into `{{c1::关键词::提示}}`
 * while preserving explicit `{{c1::...}}`, `{{c2::...}}` indices.
 */
export function normalizeClozeSyntax(raw: string): string {
  let maxExplicit = 0;
  ANKI_CLOZE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ANKI_CLOZE_RE.exec(raw)) !== null) {
    const idx = Number.parseInt(m[1], 10);
    if (Number.isFinite(idx) && idx > maxExplicit) maxExplicit = idx;
  }
  const hasExplicit = maxExplicit > 0;
  let autoIdx = hasExplicit ? maxExplicit + 1 : 1;
  return raw.replace(SIMPLE_CLOZE_RE, (match, ans: string, hint?: string) => {
    if (isRoamComponentToken(ans)) return match;
    const idx = hasExplicit ? autoIdx++ : 1;
    const cleanAns = ans.trim();
    const cleanHint = hint?.trim();
    return cleanHint ? `{{c${idx}::${cleanAns}::${cleanHint}}}` : `{{c${idx}::${cleanAns}}}`;
  });
}

/**
 * Extract all distinct cloze card specs from a text containing `{{...}}` or `{{cN::...}}`.
 */
export function parseClozeCards(raw: string): ParsedClozeSpec[] {
  const normalized = normalizeClozeSyntax(raw);
  const byIndex = new Map<number, string[]>();
  ANKI_CLOZE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ANKI_CLOZE_RE.exec(normalized)) !== null) {
    const idx = Math.max(1, Number.parseInt(match[1], 10) || 1);
    const ans = match[2].trim();
    if (!ans) continue;
    const arr = byIndex.get(idx) ?? [];
    arr.push(ans);
    byIndex.set(idx, arr);
  }
  return Array.from(byIndex.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([clozeIndex, answers]) => ({
      clozeIndex,
      normalizedTemplate: normalized,
      plainAnswer: answers.join(' / '),
    }));
}

/** Flatten `{{c1::答案::提示}}` and `{{答案}}` into plain answer text (preserves wikilinks) */
export function clozeToPlain(text: string): string {
  return text
    .replace(ANKI_CLOZE_RE, (_m, _idx: string, ans: string) => ans)
    .replace(SIMPLE_CLOZE_RE, (match, ans: string) => (isRoamComponentToken(ans) ? match : ans));
}

/** Format `{{c1::答案::提示}}` as `[答案]` for compact table/margin previews */
export function clozeBracketPreview(text: string): string {
  return normalizeClozeSyntax(text).replace(ANKI_CLOZE_RE, (_m, _idx: string, ans: string) => `[${ans}]`);
}

/** Strip both cloze markers and `[[WikiLink]]` brackets down to readable plain text */
export function plainText(text: string): string {
  return clozeToPlain(text).replace(WIKI_LINK_RE, (_m, target: string, alias?: string) => alias ?? target);
}

export type ClozeTemplateSegment =
  | { type: 'text'; text: string }
  | {
      type: 'cloze';
      clozeIndex: number;
      answer: string;
      hint: string | null;
      isTarget: boolean;
    };

/**
 * Parse a cloze template (`{{c1::answer::hint}}` or shorthand `{{answer}}`) into
 * ordered text and cloze segments for rendering in ReviewStage, CardReaderView,
 * and ClozeCardStudio without duplicating regexes.
 */
export function segmentClozeTemplate(
  raw: string,
  targetIndex?: number | null,
): ClozeTemplateSegment[] {
  const normalized = normalizeClozeSyntax(raw);
  const segments: ClozeTemplateSegment[] = [];
  let cursor = 0;
  ANKI_CLOZE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ANKI_CLOZE_RE.exec(normalized)) !== null) {
    if (match.index > cursor) {
      segments.push({ type: 'text', text: normalized.slice(cursor, match.index) });
    }
    const idx = Math.max(1, Number.parseInt(match[1], 10) || 1);
    segments.push({
      type: 'cloze',
      clozeIndex: idx,
      answer: match[2],
      hint: match[3] ? match[3].trim() || null : null,
      isTarget: targetIndex == null ? true : idx === targetIndex,
    });
    cursor = match.index + match[0].length;
  }
  if (cursor < normalized.length) {
    segments.push({ type: 'text', text: normalized.slice(cursor) });
  }
  return segments;
}

export interface ParsedInlineCard {
  syncKey: string;
  kind: 'cloze' | 'qa' | 'concept';
  clozeIndex: number;
  front: string;
  back: string;
  contextBreadcrumb?: string | null;
}

function stripBulletPrefix(line: string): string {
  return line.replace(/^\s*(?:[-*+]|\d+\.)\s+/, '').trim();
}

function lineIndentWidth(rawLine: string): number {
  let width = 0;
  for (let i = 0; i < rawLine.length; i++) {
    const ch = rawLine[i];
    if (ch === ' ') width += 1;
    else if (ch === '\t') width += 2;
    else break;
  }
  return width;
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function cleanCardLabel(text: string): string {
  return text
    .replace(/\s*(?::::|::|>>>|;;|<->|>>|<<).*$/, '')
    .replace(/`[^`]*`/g, '')
    .trim()
    .slice(0, 48);
}

/**
 * Parse RemNote-style inline flashcards inside an Atomic Note body:
 *   1. `概念 :: 定义` -> kind='concept'
 *   2. `概念 <-> 定义` -> bidirectional forward + reverse cards
 *   3. `答案 << 问题` -> reverse qa card
 *   4. `问题 >> 答案` -> kind='qa'
 *   5. `标题 >>>` + indented children -> multiline answer card
 *   6. `列表标题 ;;` + indented children -> ordered/list recall card
 *   7. Any line with `{{...}}` -> kind='cloze' (1 card per cloze index)
 * Tracks indentation hierarchy so nested bullets inherit ancestor breadcrumb context.
 */
export function parseNoteInlineCards(noteId: string, body: string): ParsedInlineCard[] {
  const results: ParsedInlineCard[] = [];
  const lines = body.split(/\r?\n/);
  let inCodeFence = false;
  const headingStack: Array<{ indent: number; label: string }> = [];

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i]!;
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```')) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence || !trimmed) continue;

    if (trimmed.startsWith('#')) {
      const heading = trimmed.replace(/^#+\s*/, '').trim();
      if (heading) {
        headingStack.length = 0;
        headingStack.push({ indent: -1, label: heading.slice(0, 48) });
      }
      continue;
    }

    const indent = lineIndentWidth(rawLine);
    while (headingStack.length > 0 && headingStack[headingStack.length - 1]!.indent >= indent) {
      headingStack.pop();
    }
    const inheritedBreadcrumb =
      headingStack.length > 0 ? headingStack.map((h) => h.label).join(' ▸ ') : null;

    const clean = stripBulletPrefix(trimmed);
    if (!clean) continue;

    const pushParentIfUseful = () => {
      const lbl = cleanCardLabel(clean);
      if (lbl) headingStack.push({ indent, label: lbl });
    };

    // 行内代码是「示例」，不是指令：写在反引号里的语法只展示不生卡。
    const line = clean
      .replace(/`[^`]*`/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    if (!line) {
      pushParentIfUseful();
      continue;
    }

    // 1. Multiline (`>>>`) or List (`;;`) card: collect all deeper indented child lines
    if (line.endsWith('>>>') || line.endsWith(';;')) {
      const isListCard = line.endsWith(';;');
      const prompt = line.slice(0, isListCard ? -2 : -3).trim();
      const children: string[] = [];
      let j = i + 1;
      while (j < lines.length) {
        const nextRaw = lines[j]!;
        const nextTrim = nextRaw.trim();
        if (!nextTrim) {
          j++;
          continue;
        }
        const nextIndent = lineIndentWidth(nextRaw);
        if (nextIndent <= indent) break;
        const childText = stripBulletPrefix(nextTrim);
        if (childText) children.push(childText);
        j++;
      }
      if (prompt && children.length > 0) {
        const formattedBack = isListCard
          ? children.map((c, idx) => `${idx + 1}. ${c}`).join('\n')
          : children.map((c) => `• ${c}`).join('\n');
        results.push({
          syncKey: `${noteId}:${isListCard ? 'list' : 'multi'}:${fnv1aHex(prompt)}`,
          kind: isListCard ? 'concept' : 'qa',
          clozeIndex: 1,
          front: isListCard ? `${prompt}（共 ${children.length} 项）` : prompt,
          back: formattedBack,
          contextBreadcrumb: inheritedBreadcrumb,
        });
        pushParentIfUseful();
        continue;
      }
    }

    // 2. Cloze syntax
    const clozes = parseClozeCards(line);
    if (clozes.length > 0) {
      for (const c of clozes) {
        const syncKey = `${noteId}:cloze:${c.clozeIndex}:${fnv1aHex(c.normalizedTemplate)}`;
        results.push({
          syncKey,
          kind: 'cloze',
          clozeIndex: c.clozeIndex,
          front: c.normalizedTemplate,
          back: c.plainAnswer,
          contextBreadcrumb: inheritedBreadcrumb,
        });
      }
      pushParentIfUseful();
      continue;
    }

    // 3. Bidirectional card (`A <-> B`)
    const biIdx = line.indexOf(' <-> ');
    if (biIdx > 0) {
      const left = line.slice(0, biIdx).trim();
      const right = line.slice(biIdx + 5).trim();
      if (left && right) {
        const pairHash = fnv1aHex(`${left}<->${right}`);
        results.push(
          {
            syncKey: `${noteId}:bi-fwd:${pairHash}`,
            kind: 'concept',
            clozeIndex: 1,
            front: left,
            back: right,
            contextBreadcrumb: inheritedBreadcrumb,
          },
          {
            syncKey: `${noteId}:bi-rev:${pairHash}`,
            kind: 'concept',
            clozeIndex: 2,
            front: right,
            back: left,
            contextBreadcrumb: inheritedBreadcrumb,
          },
        );
        pushParentIfUseful();
        continue;
      }
    }

    // 4. Reverse card (`答案 << 问题`)
    const revIdx = line.indexOf(' << ');
    if (revIdx > 0) {
      const answer = line.slice(0, revIdx).trim();
      const question = line.slice(revIdx + 4).trim();
      if (answer && question) {
        results.push({
          syncKey: `${noteId}:rev:${fnv1aHex(question)}`,
          kind: 'qa',
          clozeIndex: 1,
          front: question,
          back: answer,
          contextBreadcrumb: inheritedBreadcrumb,
        });
        pushParentIfUseful();
        continue;
      }
    }

    // 5. Concept card (`概念 :: 定义`) — skip Roam `Key:: Val` attribute lines
    if (ROAM_ATTRIBUTE_RE.test(line)) {
      pushParentIfUseful();
      continue;
    }
    const conceptIdx = line.indexOf(' :: ');
    if (conceptIdx > 0) {
      const term = line.slice(0, conceptIdx).trim();
      const def = line.slice(conceptIdx + 4).trim();
      if (term && def) {
        results.push({
          syncKey: `${noteId}:concept:${fnv1aHex(term)}`,
          kind: 'concept',
          clozeIndex: 1,
          front: term,
          back: def,
          contextBreadcrumb: inheritedBreadcrumb,
        });
        pushParentIfUseful();
        continue;
      }
    }

    // 6. Standard Q&A card (`问题 >> 答案`)
    const qaIdx = line.indexOf(' >> ');
    if (qaIdx > 0) {
      const q = line.slice(0, qaIdx).trim();
      const a = line.slice(qaIdx + 4).trim();
      if (q && a) {
        results.push({
          syncKey: `${noteId}:qa:${fnv1aHex(q)}`,
          kind: 'qa',
          clozeIndex: 1,
          front: q,
          back: a,
          contextBreadcrumb: inheritedBreadcrumb,
        });
      }
    }

    pushParentIfUseful();
  }

  return results;
}

/**
 * Extract unique `[[WikiLink]]` target titles (supports `[[Target#Heading|Alias]]`).
 */
export function extractWikiLinks(markdown: string): string[] {
  const seen = new Set<string>();
  const re = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]+)?\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(markdown)) !== null) {
    const title = match[1].trim();
    if (title) seen.add(title);
  }
  return Array.from(seen);
}

/**
 * Extract RemNote-style block portal references `((block_id))`.
 */
export function extractPortalRefs(markdown: string): string[] {
  const seen = new Set<string>();
  const re = /\(\(([a-zA-Z0-9_-]{4,64})\)\)/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(markdown)) !== null) {
    const id = match[1]!.trim();
    if (id) seen.add(id);
  }
  return Array.from(seen);
}

/**
 * Parse inline `aliases:: a, b` or comma-separated alias string into normalized unique aliases.
 */
export function parseAliases(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[,，;；\n]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  );
}

export interface ParsedMarkdownImport {
  title: string;
  body: string;
  reference: string;
}

/**
 * Unified Markdown import helper (strips YAML frontmatter, extracts `title` / `reference`,
 * and removes leading `# H1` when promoted to topic title).
 */
export function parseMarkdownImport(raw: string, fallbackTitle: string): ParsedMarkdownImport {
  let body = raw.replace(/\r\n/g, '\n');
  let title = '';
  let reference = '';

  const fm = /^---\n([\s\S]*?)\n---\n*/.exec(body);
  if (fm) {
    const meta = fm[1];
    const titleMatch = /^title:\s*(.+)$/m.exec(meta);
    if (titleMatch) {
      title = titleMatch[1].trim().replace(/^["']|["']$/g, '');
    }
    const refMatch = /^reference:\s*(.+)$/m.exec(meta);
    if (refMatch) {
      reference = refMatch[1].trim().replace(/^["']|["']$/g, '');
    }
    body = body.slice(fm[0].length);
  }

  const h1 = /^#\s+(.+)\n+/.exec(body);
  if (h1) {
    if (!title) title = h1[1].trim();
    if (h1[1].trim() === title) {
      body = body.slice(h1[0].length);
    }
  }

  return {
    title: title || fallbackTitle,
    body: body.trim(),
    reference,
  };
}

/**
 * Parse a single line for Roam attribute syntax (`Key:: Value`).
 * Returns null for Lectio concept cards (`概念 :: 定义`) because they have whitespace before `::`.
 */
export function parseRoamAttributeLine(
  rawLine: string,
  lineIndex = 0,
): ParsedRoamAttribute | null {
  const clean = stripBulletPrefix(rawLine.trim());
  if (!clean) return null;
  const match = ROAM_ATTRIBUTE_RE.exec(clean);
  if (!match) return null;
  const key = match[1]!.trim();
  const rawValue = match[2]!.trim();
  if (!key || !rawValue) return null;
  return {
    key,
    rawValue,
    plainValue: plainText(rawValue).trim(),
    lineIndex,
    hasCloze: parseClozeCards(rawValue).length > 0,
  };
}

/**
 * Extract all Roam `Key:: Value` attributes from a Markdown/Outliner document
 * while ignoring fenced code blocks and preserving Lectio `概念 :: 定义` cards.
 */
export function parseRoamAttributes(markdown: string): ParsedRoamAttribute[] {
  const attrs: ParsedRoamAttribute[] = [];
  const lines = markdown.split(/\r?\n/);
  let inCodeFence = false;
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i]!.trim();
    if (trimmed.startsWith('```')) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence || !trimmed) continue;
    const parsed = parseRoamAttributeLine(trimmed, i);
    if (parsed) attrs.push(parsed);
  }
  return attrs;
}

/** Convert extracted Roam attributes into a plain key-value record suitable for `tag_rows`. */
export function roamAttributesToRecord(
  attrs: readonly ParsedRoamAttribute[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const attr of attrs) {
    out[attr.key] = attr.plainValue;
  }
  return out;
}

/**
 * Detect edit-time `;;` template selector trigger before the caret.
 * Saved lines ending in `;;` with indented children remain list recall cards in `parseNoteInlineCards`.
 */
export function detectEditTemplateTrigger(
  textBeforeCaret: string,
): EditTemplateTriggerMatch | null {
  const match = EDIT_TEMPLATE_TRIGGER_RE.exec(textBeforeCaret);
  if (!match) return null;
  const full = match[0]!;
  const offset = full.startsWith(';;') ? 0 : 1;
  return {
    query: match[1] ?? '',
    triggerIndex: match.index + offset,
  };
}

export { evaluateSafeCalc, type CalcResult } from './calcEval.ts';
export {
  buildKanbanColumns,
  buildTableMatrix,
  countSubtreeWords,
  parseBlockWidgets,
  toggleTodoToken,
  updateSliderTokenValue,
  type BlockWidgetDescriptor,
  type KanbanWidgetColumn,
  type TableWidgetMatrix,
} from './blockWidgets.ts';
