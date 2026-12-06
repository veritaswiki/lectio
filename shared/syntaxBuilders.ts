/**
 * Programmatic internal syntax builders & display sanitizers.
 * Keeps raw storage DSL tokens encapsulated in shared/ rather than scattered in UI copy.
 */

const CLOZE_OPEN = '{{';
const CLOZE_CLOSE = '}}';
const EMBED_PREFIX = `${CLOZE_OPEN}[[embed]]: ((`;
const EMBED_SUFFIX = `))${CLOZE_CLOSE}`;
const TODO_PREFIX = `${CLOZE_OPEN}[[TODO]]${CLOZE_CLOSE}`;

/** Build a canonical Anki-compatible cloze storage token. */
export function formatClozeToken(answer: string, hint?: string, index = 1): string {
  const cleanAns = answer.trim();
  const cleanHint = hint?.trim();
  if (cleanHint) {
    return `${CLOZE_OPEN}c${index}::${cleanAns}::${cleanHint}${CLOZE_CLOSE}`;
  }
  return `${CLOZE_OPEN}c${index}::${cleanAns}${CLOZE_CLOSE}`;
}

/** Build a canonical Roam-style block embed storage token. */
export function formatEmbedRefToken(targetBlockId: string): string {
  return `${EMBED_PREFIX}${targetBlockId}${EMBED_SUFFIX}`;
}

/** Build a canonical Outliner task item line. */
export function formatTodoLine(label: string): string {
  return `${TODO_PREFIX} ${label}`;
}

/**
 * Render cloze storage text into a clean human-readable preview without leaking raw delimiters.
 * Example: `遗忘曲线由 {{c1::稳定度 S::参数}} 决定` -> `遗忘曲线由 【稳定度 S】 决定`
 */
export function formatClozePreviewText(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(/\{\{c\d+::([^}:]+)(?:::([^}]+))?\}\}/g, (_m, ans: string, hint?: string) => {
      const a = ans.trim();
      const h = hint?.trim();
      return h ? `【${a} · ${h}】` : `【${a}】`;
    })
    .replace(/\{\{(?!\s*\[\[)([^}:]+)(?:::([^}]+))?\}\}/g, (_m, ans: string, hint?: string) => {
      const a = ans.trim();
      const h = hint?.trim();
      return h ? `【${a} · ${h}】` : `【${a}】`;
    })
    .replace(/\s+/g, ' ')
    .trim();
}
