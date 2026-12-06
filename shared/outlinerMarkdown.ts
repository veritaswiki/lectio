/**
 * Pure, XSS-safe Outliner Markdown AST Tokenizer (No HTML strings, no dangerouslySetInnerHTML).
 * Parses headings (`#`..`######`), inline code, bold, italic, strikethrough, safe links,
 * `[[WikiLinks]]`, `#tags`, and cloze spans for Browse/Focus display while keeping Edit source untouched.
 */

import { isRoamComponentToken } from './parser.ts';

export type OutlinerInlineToken =
  | { type: 'text'; value: string }
  | { type: 'code'; value: string }
  | { type: 'strong'; children: OutlinerInlineToken[] }
  | { type: 'em'; children: OutlinerInlineToken[] }
  | { type: 'del'; children: OutlinerInlineToken[] }
  | { type: 'link'; label: string; href: string | null }
  | { type: 'wiki'; target: string }
  | { type: 'tag'; name: string }
  | { type: 'cloze'; answer: string; hint?: string };

export interface ParsedOutlinerHeading {
  level: 1 | 2 | 3 | 4 | 5 | 6;
  content: string;
}

const HEADING_RE = /^(#{1,6})\s+(.+)$/;

/**
 * Strict URL allowlist for Markdown links: allows only http(s), mailto, and safe relative (# / /) URLs.
 * Rejects javascript:, data:, vbscript:, file:, and control-character obfuscated schemes.
 */
export function isSafeMarkdownUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  // Strip ASCII control characters and whitespace when checking protocol
  // eslint-disable-next-line no-control-regex
  const normalized = trimmed.replace(/[\u0000-\u0020\u007f]+/g, '');
  if (!normalized) return null;
  if (normalized.startsWith('#')) return trimmed;
  if (normalized.startsWith('/') && !normalized.startsWith('//')) return trimmed;
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(normalized);
  if (!schemeMatch) return null;
  const scheme = schemeMatch[1]!.toLowerCase();
  if (scheme === 'http' || scheme === 'https' || scheme === 'mailto') {
    return trimmed;
  }
  return null;
}

/** Detect an ATX Markdown heading (`#`..`######`) at the start of an Outliner block. */
export function parseOutlinerHeading(text: string): ParsedOutlinerHeading | null {
  const m = HEADING_RE.exec(text);
  if (!m) return null;
  const level = Math.min(6, Math.max(1, m[1]!.length)) as 1 | 2 | 3 | 4 | 5 | 6;
  return { level, content: m[2]! };
}

/**
 * Combined single-pass inline tokenizer ordered by precedence:
 * 1. Inline code `` `...` `` (atomic — no inner markdown)
 * 2. WikiLink `[[...]]`
 * 3. Markdown link `[label](url)`
 * 4. Anki/simple cloze `{{c1::ans::hint}}` / `{{ans}}` (excluding Roam components)
 * 5. Bold `**...**` or `__...__`
 * 6. Strikethrough `~~...~~`
 * 7. Italic `*...*`
 * 8. Inline `#tag`
 */
const INLINE_TOKEN_RE =
  /`([^`\n]+)`|\[\[([^\[\]\n]+)\]\]|\[([^\]\n]+)\]\(([^)\s\n]+)\)|\{\{(?:c\d+::)?([^}\n]+)\}\}|\*\*([^\n*](?:[^\n]*?[^\n*])?)\*\*|__([^\n_](?:[^\n]*?[^\n_])?)__|~~([^\n~](?:[^\n]*?[^\n~])?)~~|\*([^\s*\n](?:[^\n*]*?[^\s*\n])?)\*|(?<=^|[\s(（[【])#([a-zA-Z0-9_\u4e00-\u9fa5/-]{1,40})/g;

export function tokenizeOutlinerInlineMarkdown(text: string, depth = 0): OutlinerInlineToken[] {
  if (!text) return [];
  if (depth > 4) return [{ type: 'text', value: text }];

  const tokens: OutlinerInlineToken[] = [];
  const re = new RegExp(INLINE_TOKEN_RE.source, 'g');
  let last = 0;
  let m: RegExpExecArray | null = re.exec(text);

  while (m !== null) {
    if (m.index > last) {
      tokens.push({ type: 'text', value: text.slice(last, m.index) });
    }

    if (m[1] !== undefined) {
      tokens.push({ type: 'code', value: m[1] });
    } else if (m[2] !== undefined) {
      tokens.push({ type: 'wiki', target: m[2].trim() });
    } else if (m[3] !== undefined && m[4] !== undefined) {
      tokens.push({
        type: 'link',
        label: m[3],
        href: isSafeMarkdownUrl(m[4]),
      });
    } else if (m[5] !== undefined) {
      const inner = m[5];
      if (isRoamComponentToken(inner)) {
        tokens.push({ type: 'text', value: m[0] });
      } else {
        const [ansRaw, hintRaw] = inner.split('::');
        const answer = (ansRaw ?? '').trim();
        const hint = hintRaw?.trim() || undefined;
        if (answer) {
          tokens.push({ type: 'cloze', answer, hint });
        } else {
          tokens.push({ type: 'text', value: m[0] });
        }
      }
    } else if (m[6] !== undefined || m[7] !== undefined) {
      const inner = (m[6] ?? m[7])!;
      tokens.push({
        type: 'strong',
        children: tokenizeOutlinerInlineMarkdown(inner, depth + 1),
      });
    } else if (m[8] !== undefined) {
      tokens.push({
        type: 'del',
        children: tokenizeOutlinerInlineMarkdown(m[8], depth + 1),
      });
    } else if (m[9] !== undefined) {
      tokens.push({
        type: 'em',
        children: tokenizeOutlinerInlineMarkdown(m[9], depth + 1),
      });
    } else if (m[10] !== undefined) {
      tokens.push({ type: 'tag', name: m[10].trim() });
    }

    last = re.lastIndex;
    m = re.exec(text);
  }

  if (last < text.length) {
    tokens.push({ type: 'text', value: text.slice(last) });
  }

  return tokens;
}
