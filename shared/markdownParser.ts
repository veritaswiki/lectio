import {
  EDIT_TEMPLATE_TRIGGER_RE,
  parseClozeCards,
  plainText,
  ROAM_ATTRIBUTE_RE,
} from './clozeParser.ts';
import { stripBulletPrefix } from './inlineCardParser.ts';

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

export interface ParsedMarkdownImport {
  title: string;
  body: string;
  reference: string;
}

export function extractWikiLinks(markdown: string): string[] {
  const seen = new Set<string>();
  const re = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]+)?\]\]/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(markdown)) !== null) {
    const title = match[1]!.trim();
    if (title) seen.add(title);
  }
  return Array.from(seen);
}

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

export function parseMarkdownImport(raw: string, fallbackTitle: string): ParsedMarkdownImport {
  let body = raw.replace(/\r\n/g, '\n');
  let title = '';
  let reference = '';

  const fm = /^---\n([\s\S]*?)\n---\n*/.exec(body);
  if (fm) {
    const meta = fm[1]!;
    const titleMatch = /^title:\s*(.+)$/m.exec(meta);
    if (titleMatch) {
      title = titleMatch[1]!.trim().replace(/^["']|["']$/g, '');
    }
    const refMatch = /^reference:\s*(.+)$/m.exec(meta);
    if (refMatch) {
      reference = refMatch[1]!.trim().replace(/^["']|["']$/g, '');
    }
    body = body.slice(fm[0].length);
  }

  const h1 = /^#\s+(.+)\n+/.exec(body);
  if (h1) {
    if (!title) title = h1[1]!.trim();
    if (h1[1]!.trim() === title) {
      body = body.slice(h1[0].length);
    }
  }

  return {
    title: title || fallbackTitle,
    body: body.trim(),
    reference,
  };
}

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

export function roamAttributesToRecord(
  attrs: readonly ParsedRoamAttribute[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const attr of attrs) {
    out[attr.key] = attr.plainValue;
  }
  return out;
}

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
