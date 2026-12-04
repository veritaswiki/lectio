/**
 * contenteditable DOM -> Markdown serializer for the single-DOM block editor.
 */
import type { BlockKind } from './markdown.ts';

const LIST_TAGS = new Set(['UL', 'OL']);

function textOf(node: Node): string {
  return (node.textContent ?? '').replace(/\u00a0/g, ' ').replace(/\u200b/g, '');
}

function inner(el: Element): string {
  let out = '';
  el.childNodes.forEach((child) => {
    out += serializeInline(child);
  });
  return out;
}

function serializeInline(node: Node): string {
  if (node.nodeType === Node.TEXT_NODE) return textOf(node);
  if (node.nodeType !== Node.ELEMENT_NODE) return '';

  const el = node as HTMLElement;
  const tag = el.tagName;

  if (
    el.classList.contains('blk-gutter') ||
    el.classList.contains('blk-sec-num') ||
    el.classList.contains('todo-box') ||
    el.classList.contains('code-chrome')
  ) {
    return '';
  }

  if (el.dataset.math !== undefined) {
    return `$${el.dataset.math}$`;
  }

  if (tag === 'BR') return '\n';
  if (tag === 'STRONG' || tag === 'B') return `**${inner(el)}**`;
  if (tag === 'EM' || tag === 'I') return `*${inner(el)}*`;
  if (tag === 'CODE') return `\`${textOf(el)}\``;

  if (tag === 'IMG') {
    const src = el.getAttribute('data-src') ?? el.getAttribute('src') ?? '';
    return `![${el.getAttribute('alt') ?? ''}](${src})`;
  }

  if (el.dataset.cloze !== undefined) {
    const hint = el.dataset.hint;
    return `{{c${el.dataset.cloze}::${textOf(el)}${hint ? `::${hint}` : ''}}}`;
  }

  if (el.dataset.wiki !== undefined) {
    const target = el.dataset.wiki;
    const label = textOf(el) || el.dataset.label || target;
    return label && label !== target ? `[[${target}|${label}]]` : `[[${target}]]`;
  }

  if (tag === 'P' || tag === 'DIV') {
    const value = inner(el);
    return value.endsWith('\n') ? value : `${value}\n`;
  }

  return inner(el);
}

function serializeList(list: Element, depth: number, lines: string[]): void {
  const ordered = list.tagName === 'OL';
  const start = Number(list.getAttribute('data-start') ?? '1') || 1;
  let index = 0;

  Array.from(list.children).forEach((child) => {
    if (child.tagName !== 'LI') return;
    const marker = ordered ? `${start + index}.` : '-';
    let text = '';
    const nested: Element[] = [];

    Array.from(child.childNodes).forEach((node) => {
      if (node.nodeType === Node.ELEMENT_NODE && LIST_TAGS.has((node as Element).tagName)) {
        nested.push(node as Element);
      } else {
        text += serializeInline(node);
      }
    });

    const contentLines = text.replace(/\n$/, '').split('\n');
    lines.push(`${'  '.repeat(depth)}${marker} ${contentLines[0] ?? ''}`);
    contentLines.slice(1).forEach((line) => {
      lines.push(`${'  '.repeat(depth)}  ${line}`);
    });
    nested.forEach((n) => serializeList(n, depth + 1, lines));
    index += 1;
  });
}

function serializeTable(table: Element): string {
  const rows = Array.from(table.querySelectorAll('tr'));
  if (rows.length === 0) return '';
  const cellsOf = (tr: Element) =>
    Array.from(tr.children).filter((c) => c.tagName === 'TH' || c.tagName === 'TD');
  const headerCells = cellsOf(rows[0]!);
  const align = headerCells.map((cell) => cell.getAttribute('data-align') ?? '');
  const escape = (value: string) => value.replace(/\|/g, '\\|').replace(/\n/g, ' ').trim();

  const header = `| ${headerCells.map((c) => escape(inner(c))).join(' | ')} |`;
  const separator = `| ${align
    .map((a) => (a === 'center' ? ':---:' : a === 'right' ? '---:' : a === 'left' ? ':---' : '---'))
    .join(' | ')} |`;
  const body = rows
    .slice(1)
    .map((tr) => `| ${cellsOf(tr).map((c) => escape(inner(c))).join(' | ')} |`);
  return [header, separator, ...body].join('\n');
}

function serializeBlockElement(el: Element, kind: BlockKind): string {
  const tag = el.tagName;

  if (tag === 'H1' || tag === 'H2' || tag === 'H3') {
    const level = Number(tag[1]);
    return `${'#'.repeat(level)} ${inner(el).replace(/\n$/, '')}`;
  }

  if (el.classList.contains('blk-callout')) {
    const tone = (el.getAttribute('data-tone') ?? 'note').toUpperCase();
    const bodyEl = el.querySelector('.blk-callout-body');
    const bodyText = bodyEl ? inner(bodyEl).replace(/\n$/, '') : inner(el).replace(/\n$/, '');
    const lines = bodyText.split('\n');
    if (lines.length <= 1) return `> [!${tone}] ${lines[0] ?? ''}`;
    return [`> [!${tone}] ${lines[0] ?? ''}`, ...lines.slice(1).map((l) => `> ${l}`)].join('\n');
  }

  if (el.classList.contains('blk-todo')) {
    const items = Array.from(el.querySelectorAll('.blk-todo-item'));
    if (items.length > 0) {
      return items
        .map((item) => {
          const depth = Math.max(0, Math.floor(Number(item.getAttribute('data-depth') ?? '0') || 0));
          const checked = item.getAttribute('data-checked') === '1' ? 'x' : ' ';
          const txtEl = item.querySelector('.blk-todo-text');
          const txt = txtEl ? inner(txtEl).replace(/\n$/, '') : '';
          return `${'  '.repeat(depth)}- [${checked}] ${txt}`;
        })
        .join('\n');
    }
  }

  if (tag === 'BLOCKQUOTE') {
    return inner(el)
      .replace(/\n$/, '')
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n');
  }

  const mathBlock = el.getAttribute('data-math-block');
  if (mathBlock !== null) {
    return `$$\n${mathBlock}\n$$`;
  }

  if (el.classList.contains('code-block-wrap') || el.classList.contains('mermaid-block-wrap')) {
    const pre = el.querySelector('pre');
    const lang = el.getAttribute('data-lang') ?? pre?.getAttribute('data-lang') ?? '';
    const codeText = pre ? textOf(pre).replace(/\n$/, '') : (el.getAttribute('data-mermaid-source') ?? '');
    return `\`\`\`${lang}\n${codeText}\n\`\`\``;
  }

  if (tag === 'PRE') {
    const lang = el.getAttribute('data-lang') ?? '';
    return `\`\`\`${lang}\n${textOf(el).replace(/\n$/, '')}\n\`\`\``;
  }

  if (tag === 'TABLE') return serializeTable(el);

  if (tag === 'FIGURE') {
    const img = el.querySelector('img');
    const cap = el.querySelector('figcaption');
    const src = el.getAttribute('data-src') ?? img?.getAttribute('data-src') ?? img?.getAttribute('src') ?? '';
    const alt = (cap?.textContent ?? img?.getAttribute('alt') ?? '').replace(/[[\]]/g, '').trim();
    return src ? `![${alt}](${src})` : '';
  }

  if (tag === 'HR') return '---';

  if (tag === 'UL' || tag === 'OL') {
    const lines: string[] = [];
    serializeList(el, 0, lines);
    return lines.join('\n');
  }

  if (kind === 'p' || kind === 'quote') {
    return inner(el).replace(/\n+$/, '');
  }

  return inner(el).replace(/\n+$/, '');
}

export function serializeBlock(root: HTMLElement, kind: BlockKind): string {
  if (kind === 'hr') return '---';
  const parts: string[] = [];
  root.childNodes.forEach((node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = textOf(node);
      if (text.trim()) parts.push(text);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const piece = serializeBlockElement(node as Element, kind);
    if (piece.trim()) parts.push(piece);
  });

  const joined = parts.join('\n').replace(/\u00a0/g, ' ');
  return joined.replace(/\n{3,}/g, '\n\n').replace(/\s+$/, '');
}
