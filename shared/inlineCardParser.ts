import { parseClozeCards, ROAM_ATTRIBUTE_RE } from './clozeParser.ts';

export interface ParsedInlineCard {
  syncKey: string;
  kind: 'cloze' | 'qa' | 'concept';
  clozeIndex: number;
  front: string;
  back: string;
  contextBreadcrumb?: string | null;
}

export function stripBulletPrefix(line: string): string {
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

    const line = clean
      .replace(/`[^`]*`/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    if (!line) {
      pushParentIfUseful();
      continue;
    }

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
