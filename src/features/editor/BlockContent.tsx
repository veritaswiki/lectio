import type { CSSProperties, KeyboardEvent, MouseEvent, ReactNode } from 'react';
import { memo } from 'react';
import { resolveAssetUrl } from '../../../shared/assets.ts';
import { SIMPLE_CLOZE_RE } from '../../../shared/parser.ts';
import { formatClozeToken } from '../../../shared/syntaxBuilders.ts';
import { maskLearningWordsInSegment, segmentTextForBionic } from '../../lib/tingyue.ts';
import { calloutIcon, type ListItem, type ParsedBlock, type TableAlign } from './markdown.ts';
import { CodeBlockView, MathBlock, MathInline, MermaidDiagramView } from '../../ui/RichRenderers.tsx';

export interface InlineRenderOptions {
  onWikiClick?: (title: string) => void;
  extractHighlights?: string[];
  revealedCloze?: boolean;
  bionicMode?: boolean;
  clozeMaskWords?: ReadonlySet<string>;
  revealedMaskWords?: ReadonlySet<string>;
  onRevealMaskWord?: (normalized: string) => void;
}

const INLINE_RE =
  /\*\*([^*\n]+)\*\*|\*([^*\n]+)\*|`([^`\n]+)`|\$([^\s$\n](?:[^$\n]*?[^\s$\n])?)\$|!\[([^\]\n]*)\]\(([^)\n]+)\)|\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}|\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|([^\]]+))?\]\]/g;
const LIST_LINE_RE = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;

function normalizeInlineCloze(text: string): string {
  return text.replace(SIMPLE_CLOZE_RE, (_m, ans: string, hint?: string) =>
    formatClozeToken(ans, hint),
  );
}

function renderBionicOrPlain(
  segment: string,
  bionicMode: boolean | undefined,
  keyPrefix: string,
): ReactNode {
  if (!bionicMode || !segment) return segment;
  const parts = segmentTextForBionic(segment);
  if (parts.length === 1 && parts[0]!.kind === 'plain') return segment;
  return (
    <>
      {parts.map((part, idx) =>
        part.kind === 'word' && part.prefix ? (
          <span key={`${keyPrefix}-bio-${idx}`} className="bionic-word">
            <b className="bionic-fix">{part.prefix}</b>
            {part.rest}
          </span>
        ) : (
          <span key={`${keyPrefix}-bio-${idx}`}>{part.prefix}</span>
        ),
      )}
    </>
  );
}

function renderReadingEffects(
  segment: string,
  options: InlineRenderOptions | undefined,
  keyPrefix: string,
): ReactNode {
  if (!segment) return segment;
  const clozeWords = options?.clozeMaskWords;
  if (clozeWords && clozeWords.size > 0) {
    const pieces = maskLearningWordsInSegment(segment, clozeWords);
    const hasMasked = pieces.some((p) => p.kind === 'masked');
    if (hasMasked) {
      return (
        <>
          {pieces.map((piece, idx) => {
            if (piece.kind !== 'masked') {
              return (
                <span key={`${keyPrefix}-cm-${idx}`}>
                  {renderBionicOrPlain(piece.text, options?.bionicMode, `${keyPrefix}-cm-${idx}`)}
                </span>
              );
            }
            const normKey = piece.normalized ?? piece.text.toLowerCase();
            const revealed = Boolean(options?.revealedMaskWords?.has(normKey));
            return (
              <button
                key={`${keyPrefix}-cm-${idx}`}
                type="button"
                className={`tingyue-cloze-blank${revealed ? ' is-revealed' : ''}`}
                title={revealed ? `${piece.text}（点击重新遮罩）` : '完形填空：点击揭晓学习词'}
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  e.stopPropagation();
                  options?.onRevealMaskWord?.(normKey);
                }}
              >
                {revealed ? piece.text : '·'.repeat(Math.min(10, Math.max(4, piece.text.length)))}
              </button>
            );
          })}
        </>
      );
    }
  }
  return renderBionicOrPlain(segment, options?.bionicMode, keyPrefix);
}

function renderHighlightedSegment(
  segment: string,
  options: InlineRenderOptions | undefined,
  keyPrefix: string,
): ReactNode {
  const highlights = options?.extractHighlights;
  if (!highlights || highlights.length === 0 || !segment) {
    return renderReadingEffects(segment, options, keyPrefix);
  }
  const needles = highlights
    .map((h) => h.trim())
    .filter((h) => h.length >= 2)
    .sort((a, b) => b.length - a.length);
  if (needles.length === 0) return renderReadingEffects(segment, options, keyPrefix);

  const ranges: Array<{ start: number; end: number }> = [];
  for (const needle of needles) {
    let from = 0;
    while (from < segment.length) {
      const idx = segment.indexOf(needle, from);
      if (idx < 0) break;
      const end = idx + needle.length;
      if (!ranges.some((r) => idx < r.end && end > r.start)) {
        ranges.push({ start: idx, end });
      }
      from = end;
    }
  }
  if (ranges.length === 0) return renderReadingEffects(segment, options, keyPrefix);
  ranges.sort((a, b) => a.start - b.start);

  const nodes: ReactNode[] = [];
  let cursor = 0;
  ranges.forEach((r, idx) => {
    if (r.start > cursor) {
      nodes.push(
        <span key={`${keyPrefix}-pre-${idx}`}>
          {renderReadingEffects(segment.slice(cursor, r.start), options, `${keyPrefix}-pre-${idx}`)}
        </span>,
      );
    }
    nodes.push(
      <mark key={`${keyPrefix}-hl-${idx}`} className="extract-hl">
        {renderReadingEffects(segment.slice(r.start, r.end), options, `${keyPrefix}-hl-${idx}`)}
      </mark>,
    );
    cursor = r.end;
  });
  if (cursor < segment.length) {
    nodes.push(
      <span key={`${keyPrefix}-tail`}>
        {renderReadingEffects(segment.slice(cursor), options, `${keyPrefix}-tail`)}
      </span>,
    );
  }
  return <>{nodes}</>;
}

function textWithBreaks(
  text: string,
  key: string,
  options?: InlineRenderOptions,
): ReactNode {
  if (!text.includes('\n')) return renderHighlightedSegment(text, options, key);
  const parts = text.split('\n');
  const out: ReactNode[] = [];
  parts.forEach((part, i) => {
    if (i > 0) out.push(<br key={`${key}-br-${i}`} />);
    if (part) out.push(renderHighlightedSegment(part, options, `${key}-p${i}`));
  });
  return <>{out}</>;
}

export function InlineContent({
  text,
  options,
}: {
  text: string;
  options?: InlineRenderOptions;
}) {
  const normalized = normalizeInlineCloze(text);
  const out: ReactNode[] = [];
  let last = 0;
  let key = 0;
  INLINE_RE.lastIndex = 0;
  let m: RegExpExecArray | null;

  const pushText = (seg: string) => {
    if (!seg) return;
    out.push(
      <span key={`t${key++}`}>{textWithBreaks(seg, `t${key}`, options)}</span>,
    );
  };

  while ((m = INLINE_RE.exec(normalized)) !== null) {
    if (m.index > last) pushText(normalized.slice(last, m.index));

    if (m[1] !== undefined) {
      const k = `b${key++}`;
      out.push(<strong key={k}>{renderHighlightedSegment(m[1], options, k)}</strong>);
    } else if (m[2] !== undefined) {
      const k = `i${key++}`;
      out.push(<em key={k}>{renderHighlightedSegment(m[2], options, k)}</em>);
    } else if (m[3] !== undefined) {
      out.push(<code key={`c${key++}`}>{m[3]}</code>);
    } else if (m[4] !== undefined) {
      out.push(<MathInline key={`m${key++}`} tex={m[4]} />);
    } else if (m[5] !== undefined || m[6] !== undefined) {
      const alt = m[5] ?? '';
      const src = m[6] ?? '';
      const url = resolveAssetUrl(src);
      out.push(
        url ? (
          <img
            key={`img${key++}`}
            className="inline-img"
            src={url}
            alt={alt}
            data-src={src}
            loading="lazy"
          />
        ) : (
          <span key={`img${key++}`} className="inline-img-missing" data-src={src}>
            [{alt || '图片'}]
          </span>
        ),
      );
    } else if (m[7] !== undefined) {
      const hint = m[9] ?? '';
      out.push(
        <span
          key={`cz${key++}`}
          className="cloze-mark"
          data-cloze={m[7]}
          data-hint={hint || undefined}
          title={hint ? `提示: ${hint}` : '记忆挖空'}
        >
          {m[8] ?? ''}
        </span>,
      );
    } else if (m[10] !== undefined) {
      const target = m[10];
      const label = m[11] ?? target;
      out.push(
        <span
          key={`wl${key++}`}
          className="wiki-mark"
          data-wiki={target}
          data-label={label}
          role="link"
          tabIndex={0}
          onClick={(e: MouseEvent) => {
            const host = (e.currentTarget as HTMLElement).closest('.blk-body');
            if (host?.getAttribute('contenteditable') === 'true') return;
            if (e.shiftKey) {
              e.preventDefault();
              e.stopPropagation();
              window.dispatchEvent(
                new CustomEvent('lectio:shift-pin-link', { detail: { kind: 'wiki', value: target } }),
              );
              return;
            }
            if (!options?.onWikiClick) return;
            e.stopPropagation();
            options.onWikiClick(target);
          }}
          onKeyDown={(e: KeyboardEvent) => {
            if ((e.key === 'Enter' || e.key === ' ') && options?.onWikiClick) {
              e.preventDefault();
              options.onWikiClick(target);
            }
          }}
        >
          {label}
        </span>,
      );
    }
    last = INLINE_RE.lastIndex;
  }

  if (last < normalized.length) pushText(normalized.slice(last));
  return <>{out}</>;
}

interface LineGroup {
  type: 'text' | 'list';
  lines: string[];
  ordered?: boolean;
}

function groupLines(text: string): LineGroup[] {
  const groups: LineGroup[] = [];
  let textGroup: LineGroup | null = null;
  let listGroup: LineGroup | null = null;

  text.split('\n').forEach((line) => {
    if (!line.trim()) return;
    const m = LIST_LINE_RE.exec(line);
    if (m) {
      if (!listGroup) {
        listGroup = { type: 'list', lines: [line], ordered: /^\d/.test(m[2]) };
        groups.push(listGroup);
      } else {
        listGroup.lines.push(line);
      }
      textGroup = null;
      return;
    }
    if (listGroup && /^\s{2,}/.test(line)) {
      listGroup.lines.push(line);
      return;
    }
    if (!textGroup) {
      textGroup = { type: 'text', lines: [line] };
      groups.push(textGroup);
    } else {
      textGroup.lines.push(line);
    }
    listGroup = null;
  });

  return groups;
}

interface ListNode {
  item: ListItem;
  children: ListNode[];
}

function buildListTree(items: ListItem[]): ListNode[] {
  const roots: ListNode[] = [];
  const stack: ListNode[] = [];
  items.forEach((item) => {
    const node: ListNode = { item, children: [] };
    while (stack.length > 0 && stack[stack.length - 1]!.item.depth >= item.depth) stack.pop();
    if (stack.length === 0) roots.push(node);
    else stack[stack.length - 1]!.children.push(node);
    stack.push(node);
  });
  return roots;
}

function renderListNodes(
  nodes: ListNode[],
  ordered: boolean,
  start: number | null,
  key: string,
  options?: InlineRenderOptions,
): ReactNode {
  const ListTag = ordered ? 'ol' : 'ul';
  const firstStart = start ?? 1;
  return (
    <ListTag key={key} data-start={ordered ? firstStart : undefined}>
      {nodes.map((node, i) => {
        const nestedOrdered =
          node.children.length > 0 ? node.children[0]!.item.start !== null : false;
        return (
          <li key={`${key}-${i}`}>
            <InlineContent text={node.item.text} options={options} />
            {node.children.length > 0
              ? renderListNodes(
                  node.children,
                  nestedOrdered,
                  node.children[0]!.item.start,
                  `${key}-${i}-sub`,
                  options,
                )
              : null}
          </li>
        );
      })}
    </ListTag>
  );
}

function renderTextGroups(text: string, key: string, options?: InlineRenderOptions): ReactNode {
  const groups = groupLines(text);
  if (groups.length === 0) {
    return (
      <p key={`${key}-empty`}>
        <br />
      </p>
    );
  }
  return groups.map((group, i) => {
    if (group.type === 'text') {
      return (
        <p key={`${key}-p${i}`}>
          <InlineContent text={group.lines.join('\n')} options={options} />
        </p>
      );
    }
    const items: ListItem[] = [];
    group.lines.forEach((line) => {
      const m = LIST_LINE_RE.exec(line);
      if (!m) {
        if (items.length > 0) items[items.length - 1]!.text += `\n${line.trim()}`;
        return;
      }
      const indent = m[1].replace(/\t/g, '  ').length;
      items.push({
        text: m[3],
        depth: Math.max(0, Math.floor(indent / 2)),
        marker: /^\d/.test(m[2]) ? m[2] : '•',
        start: /^\d/.test(m[2]) ? Number.parseInt(m[2], 10) : null,
      });
    });
    const tree = buildListTree(items);
    const start = items[0]?.start ?? null;
    return renderListNodes(tree, Boolean(group.ordered), start, `${key}-l${i}`, options);
  });
}

function alignClass(align: TableAlign): string {
  return align ? `align-${align}` : '';
}

export interface BlockContentProps {
  parsed: ParsedBlock;
  options?: InlineRenderOptions;
  onToggleTodoItem?: (itemIndex: number) => void;
}

/**
 * 唯一渲染树：阅读态与编辑态共用同一份 DOM 节点。
 */
export const BlockContent = memo(function BlockContent({
  parsed,
  options,
  onToggleTodoItem,
}: BlockContentProps) {
  const { kind } = parsed;

  if (kind === 'h1' || kind === 'h2' || kind === 'h3') {
    const Tag = kind;
    return (
      <Tag>
        <InlineContent text={parsed.text} options={options} />
      </Tag>
    );
  }

  if (kind === 'ul' || kind === 'ol') {
    const tree = buildListTree(parsed.listItems ?? []);
    return <>{renderListNodes(tree, kind === 'ol', parsed.start, 'list', options)}</>;
  }

  if (kind === 'todo') {
    const items = parsed.todoItems ?? [{ text: parsed.text, depth: 0, checked: false }];
    return (
      <div className="blk-todo">
        {items.map((item, idx) => (
          <div
            key={idx}
            className={`blk-todo-item${item.checked ? ' is-checked' : ''}`}
            data-depth={item.depth}
            data-checked={item.checked ? '1' : '0'}
            style={{ '--todo-depth': item.depth } as CSSProperties}
          >
            <button
              type="button"
              className={`todo-box${item.checked ? ' is-on' : ''}`}
              contentEditable={false}
              aria-label={item.checked ? '标为未完成' : '标为已完成'}
              onMouseDown={(e) => e.preventDefault()}
              onClick={(e) => {
                e.stopPropagation();
                onToggleTodoItem?.(idx);
              }}
            >
              {item.checked ? '✓' : ''}
            </button>
            <span className="blk-todo-text">
              <InlineContent text={item.text} options={options} />
            </span>
          </div>
        ))}
      </div>
    );
  }

  if (kind === 'callout') {
    const tone = parsed.calloutTone ?? 'note';
    return (
      <div className={`blk-callout tone-${tone}`} data-tone={tone}>
        <span className="blk-callout-icon" contentEditable={false} aria-hidden="true">
          {calloutIcon(tone)}
        </span>
        <div className="blk-callout-body">
          <InlineContent text={parsed.text} options={options} />
        </div>
      </div>
    );
  }

  if (kind === 'quote') {
    return <blockquote>{renderTextGroups(parsed.text, 'quote', options)}</blockquote>;
  }

  if (kind === 'math') {
    return <MathBlock tex={parsed.text} />;
  }

  if (kind === 'code') {
    if (parsed.lang?.toLowerCase() === 'mermaid') {
      return <MermaidDiagramView source={parsed.text} />;
    }
    return <CodeBlockView code={parsed.text} lang={parsed.lang} />;
  }

  if (kind === 'hr') {
    return <hr />;
  }

  if (kind === 'image') {
    const { alt, src } = parsed.image ?? { alt: '', src: '' };
    const url = resolveAssetUrl(src);
    return (
      <figure data-src={src}>
        {url ? (
          <img src={url} alt={alt} data-src={src} loading="lazy" />
        ) : (
          <span className="img-missing" data-src={src}>
            [{alt || '无法显示图片'}]
          </span>
        )}
        {alt ? <figcaption>{alt}</figcaption> : null}
      </figure>
    );
  }

  if (kind === 'table' && parsed.table) {
    const table = parsed.table;
    return (
      <table>
        <thead>
          <tr>
            {table.headers.map((header, i) => (
              <th key={`h${i}`} data-align={table.align[i] ?? ''} className={alignClass(table.align[i] ?? null)}>
                <InlineContent text={header} options={options} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {table.rows.map((row, r) => (
            <tr key={`r${r}`}>
              {row.map((cell, c) => (
                <td key={`c${r}-${c}`} data-align={table.align[c] ?? ''} className={alignClass(table.align[c] ?? null)}>
                  <InlineContent text={cell} options={options} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    );
  }

  return <>{renderTextGroups(parsed.text, 'body', options)}</>;
});
