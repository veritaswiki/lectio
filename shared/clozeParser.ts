export interface ParsedClozeSpec {
  clozeIndex: number;
  normalizedTemplate: string;
  plainAnswer: string;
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

export function isRoamComponentToken(inner: string): boolean {
  return ROAM_COMPONENT_INNER_RE.test(inner.trim());
}

export const ANKI_CLOZE_RE = /\{\{c(\d+)::([^}:]+)(?:::([^}]+))?\}\}/g;
export const SIMPLE_CLOZE_RE = new RegExp(
  `\\{\\{(?!c\\d+::)(?!\\s*\\[\\[)(?!\\s*(?:${ROAM_PREFIX_ALTERNATION})(?:\\s*\\}\\}|\\s*:|\\s+|\\())([^}:]+)(?:::([^}]+))?\\}\\}`,
  'gi',
);
export const WIKI_LINK_RE = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g;
export const ROAM_ATTRIBUTE_RE = /^([\w\u4e00-\u9fa5-]+)::\s+(.+)$/;
export const EDIT_TEMPLATE_TRIGGER_RE = /(?:^|\s);;([^\s;]*)$/;

export type ClozeTemplateSegment =
  | { type: 'text'; text: string }
  | {
      type: 'cloze';
      clozeIndex: number;
      answer: string;
      hint: string | null;
      isTarget: boolean;
    };

export function normalizeClozeSyntax(raw: string): string {
  let maxExplicit = 0;
  ANKI_CLOZE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ANKI_CLOZE_RE.exec(raw)) !== null) {
    const idx = Number.parseInt(m[1]!, 10);
    if (Number.isFinite(idx) && idx > maxExplicit) maxExplicit = idx;
  }
  const hasExplicit = maxExplicit > 0;
  let autoIdx = hasExplicit ? maxExplicit + 1 : 1;
  SIMPLE_CLOZE_RE.lastIndex = 0;
  return raw.replace(SIMPLE_CLOZE_RE, (match, ans: string, hint?: string) => {
    if (isRoamComponentToken(ans)) return match;
    const idx = hasExplicit ? autoIdx++ : 1;
    const cleanAns = ans.trim();
    const cleanHint = hint?.trim();
    return cleanHint ? `{{c${idx}::${cleanAns}::${cleanHint}}}` : `{{c${idx}::${cleanAns}}}`;
  });
}

export function parseClozeCards(raw: string): ParsedClozeSpec[] {
  const normalized = normalizeClozeSyntax(raw);
  const byIndex = new Map<number, string[]>();
  ANKI_CLOZE_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ANKI_CLOZE_RE.exec(normalized)) !== null) {
    const idx = Math.max(1, Number.parseInt(match[1]!, 10) || 1);
    const ans = match[2]!.trim();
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

export function clozeToPlain(text: string): string {
  ANKI_CLOZE_RE.lastIndex = 0;
  SIMPLE_CLOZE_RE.lastIndex = 0;
  return text
    .replace(ANKI_CLOZE_RE, (_m, _idx: string, ans: string) => ans)
    .replace(SIMPLE_CLOZE_RE, (match, ans: string) => (isRoamComponentToken(ans) ? match : ans));
}

export function clozeBracketPreview(text: string): string {
  const normalized = normalizeClozeSyntax(text);
  ANKI_CLOZE_RE.lastIndex = 0;
  return normalized.replace(ANKI_CLOZE_RE, (_m, _idx: string, ans: string) => `[${ans}]`);
}

export function plainText(text: string): string {
  WIKI_LINK_RE.lastIndex = 0;
  return clozeToPlain(text).replace(
    WIKI_LINK_RE,
    (_m, target: string, alias?: string) => alias ?? target,
  );
}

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
    const idx = Math.max(1, Number.parseInt(match[1]!, 10) || 1);
    segments.push({
      type: 'cloze',
      clozeIndex: idx,
      answer: match[2]!,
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
