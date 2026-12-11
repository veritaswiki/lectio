import { ChevronDown, ChevronRight, LayoutDashboard, Pin } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from 'react';
import { formatTextNamespaces, parseBlockRefs } from '../../../shared/blockRefs.ts';
import type { OutlinerTreeItem } from '../../../shared/outliner.ts';
import {
  parseOutlinerHeading,
  tokenizeOutlinerInlineMarkdown,
  type OutlinerInlineToken,
} from '../../../shared/outlinerMarkdown.ts';
import { parseBlockWidgets, parseRoamAttributeLine } from '../../../shared/parser.ts';
import type { NamespaceDisplayMode, OutlinerNode } from '../../../shared/types.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import type { ReviewScope } from '../../app/workspaceTypes.ts';
import { OutlinerBlockEmbed, OutlinerRefChip } from './OutlinerBlockEmbed.tsx';
import { usePinboard } from '../pinboard/PinboardContext.tsx';
import { OutlinerBlockWidgets } from './OutlinerBlockWidgets.tsx';

export interface OutlinerRowProps {
  item: OutlinerTreeItem;
  ancestorIds: readonly string[];
  focused: boolean;
  editing: boolean;
  focusMode: boolean;
  namespaceMode: NamespaceDisplayMode;
  refCount: number;
  versionLabel: string | null;
  localBlocksById: ReadonlyMap<string, OutlinerNode>;
  allNodes?: readonly OutlinerNode[];
  onStartScopedReview?: (scope: ReviewScope) => void;
  onFocus: (nodeId: string) => void;
  onStartEdit: (nodeId: string) => void;
  onStopEdit: () => void;
  onChangeText: (nodeId: string, text: string, caretOffset?: number) => void;
  onKeyCommand: (
    e: KeyboardEvent<HTMLTextAreaElement>,
    nodeId: string,
    text: string,
  ) => void;
  onToggleCollapse: (nodeId: string) => void;
  onZoom: (nodeId: string) => void;
  onShiftPin: (nodeId: string, text: string) => void;
  onSendToWhiteboard?: (nodeId: string, text: string) => void;
  onOpenBlockRefs: (nodeId: string) => void;
  onContextMenuRow?: (e: MouseEvent<HTMLDivElement>, item: OutlinerTreeItem) => void;
  onLocalBlockUpdated?: (blockId: string, text: string) => void;
  toast?: ToastFn;
}

export function OutlinerRow({
  item,
  ancestorIds,
  focused,
  editing,
  focusMode,
  namespaceMode,
  refCount,
  versionLabel,
  localBlocksById,
  allNodes,
  onStartScopedReview,
  onFocus,
  onStartEdit,
  onStopEdit,
  onChangeText,
  onKeyCommand,
  onToggleCollapse,
  onZoom,
  onShiftPin,
  onSendToWhiteboard,
  onOpenBlockRefs,
  onContextMenuRow,
  onLocalBlockUpdated,
  toast,
}: OutlinerRowProps) {
  const pinboard = usePinboard();
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const displayRef = useRef<HTMLDivElement | null>(null);
  const lockedHeightRef = useRef<number>(28);
  const { node, depth, hasChildren, childrenCount } = item;

  const enterEdit = useCallback(() => {
    const measured = displayRef.current?.getBoundingClientRect().height ?? 0;
    if (measured > 0) {
      lockedHeightRef.current = Math.max(28, Math.round(measured));
    }
    onStartEdit(node.id);
  }, [node.id, onStartEdit]);

  useEffect(() => {
    if (editing && inputRef.current && document.activeElement !== inputRef.current) {
      const el = inputRef.current;
      el.focus({ preventScroll: true });
      const end = el.value.length;
      el.setSelectionRange(end, end);
    }
  }, [editing]);

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const fit = () => {
      el.style.height = '0px';
      el.style.height = `${Math.max(lockedHeightRef.current, 28, el.scrollHeight)}px`;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    if (el.parentElement) ro.observe(el.parentElement);
    window.addEventListener('resize', fit);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', fit);
    };
  }, [node.text, editing]);

  const attr = parseRoamAttributeLine(node.text);
  const widgets = useMemo(() => parseBlockWidgets(node.text), [node.text]);
  const refTokens = useMemo(() => parseBlockRefs(node.text), [node.text]);
  const embedTokens = useMemo(
    () => refTokens.filter((t) => t.refType === 'embed'),
    [refTokens],
  );
  const renderedPreview = useMemo<ReactNode[] | null>(() => {
    if (editing) return null;

    const renderInlineTokens = (tokens: readonly OutlinerInlineToken[], keyPrefix: string): ReactNode[] => {
      return tokens.map((tok, idx) => {
        const key = `${keyPrefix}-${idx}`;
        switch (tok.type) {
          case 'text':
            return <span key={key}>{tok.value}</span>;
          case 'code':
            return (
              <code key={key} className="ol-md-code mono">
                {tok.value}
              </code>
            );
          case 'strong':
            return (
              <strong key={key} className="ol-md-strong">
                {renderInlineTokens(tok.children, `${key}-b`)}
              </strong>
            );
          case 'em':
            return (
              <em key={key} className="ol-md-em">
                {renderInlineTokens(tok.children, `${key}-i`)}
              </em>
            );
          case 'del':
            return (
              <del key={key} className="ol-md-del">
                {renderInlineTokens(tok.children, `${key}-d`)}
              </del>
            );
          case 'link':
            if (tok.href) {
              return (
                <a
                  key={key}
                  className="ol-md-link"
                  href={tok.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={(e) => e.stopPropagation()}
                >
                  {tok.label}
                </a>
              );
            }
            return (
              <span key={key} className="ol-md-link-plain">
                {tok.label}
              </span>
            );
          case 'cloze':
            return (
              <mark
                key={key}
                className="ol-md-cloze"
                title={tok.hint ? `挖空提示：${tok.hint}` : '挖空卡片关键词'}
              >
                {tok.answer}
              </mark>
            );
          case 'wiki':
            return (
              <button
                key={key}
                type="button"
                className="ol-inline-link"
                title={`Shift+Click 在右侧分屏对照打开 ${tok.target}`}
                onClick={(e) => {
                  if (e.shiftKey && pinboard?.enabled) {
                    e.preventDefault();
                    e.stopPropagation();
                    void pinboard.pinByLinkTarget({ kind: 'wiki', value: tok.target });
                    return;
                  }
                  e.stopPropagation();
                  onFocus(node.id);
                }}
              >
                {tok.target}
              </button>
            );
          case 'tag':
            return (
              <button
                key={key}
                type="button"
                className="ol-inline-tag mono"
                title={`Shift+Click 在右侧分屏对照打开 #${tok.name}`}
                onClick={(e) => {
                  if (e.shiftKey && pinboard?.enabled) {
                    e.preventDefault();
                    e.stopPropagation();
                    void pinboard.pinByLinkTarget({ kind: 'tag', value: tok.name });
                    return;
                  }
                  e.stopPropagation();
                  onFocus(node.id);
                }}
              >
                #{tok.name}
              </button>
            );
        }
      });
    };

    const renderPlainSegment = (seg: string, keyPrefix: string): ReactNode[] => {
      const formatted = formatTextNamespaces(seg, namespaceMode);
      return renderInlineTokens(tokenizeOutlinerInlineMarkdown(formatted), keyPrefix);
    };

    const heading = parseOutlinerHeading(node.text);
    const contentStart = heading ? node.text.length - heading.content.length : 0;
    const parts: ReactNode[] = [];
    let cursor = contentStart;
    refTokens.forEach((tok, idx) => {
      if (tok.index < contentStart) return;
      if (tok.index > cursor) {
        parts.push(...renderPlainSegment(node.text.slice(cursor, tok.index), `s-${idx}`));
      }
      if (tok.refType === 'ref') {
        parts.push(
          <OutlinerRefChip
            key={`ref-${tok.targetId}-${idx}`}
            targetId={tok.targetId}
            localBlocksById={localBlocksById}
            onJumpToLocalBlock={onZoom}
            toast={toast}
          />,
        );
      }
      cursor = tok.index + tok.length;
    });
    if (cursor < node.text.length) {
      parts.push(...renderPlainSegment(node.text.slice(cursor), 'tail'));
    }
    if (parts.length === 0) {
      parts.push(<span key="empty-ph" className="ol-empty-placeholder">点击输入…</span>);
      return parts;
    }
    if (heading) {
      return [
        <span key="heading-wrap" className={`ol-md-heading is-h${heading.level}`}>
          {parts}
        </span>,
      ];
    }
    return parts;
  }, [editing, localBlocksById, namespaceMode, node.id, node.text, onFocus, onZoom, pinboard, refTokens, toast]);

  const handleBulletClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      onShiftPin(node.id, node.text);
      return;
    }
    if (hasChildren) {
      onToggleCollapse(node.id);
    } else {
      enterEdit();
    }
  };

  return (
    <div
      className={[
        'ol-row',
        'ol-row-fluid',
        focused ? 'is-focused' : '',
        editing ? 'is-editing' : '',
        focusMode && !focused ? 'is-dimmed' : '',
        node.collapsed && hasChildren ? 'is-collapsed' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-node-id={node.id}
      onContextMenu={onContextMenuRow ? (e) => onContextMenuRow(e, item) : undefined}
    >
      {depth > 0 && (
        <div className="ol-guides" aria-hidden="true">
          {ancestorIds.map((ancId, idx) => (
            <button
              key={`${node.id}-g-${idx}`}
              type="button"
              tabIndex={-1}
              className="ol-guide-btn"
              title="点击折叠此层级分支"
              onClick={(e) => {
                e.stopPropagation();
                onToggleCollapse(ancId);
              }}
            >
              <span className="ol-guide-line" />
            </button>
          ))}
        </div>
      )}

      <div className="ol-controls">
        {hasChildren ? (
          <button
            type="button"
            className="ol-collapse-btn"
            aria-label={node.collapsed ? '展开子节点' : '折叠子节点'}
            aria-expanded={!node.collapsed}
            onClick={() => onToggleCollapse(node.id)}
          >
            {node.collapsed ? (
              <ChevronRight size={12} strokeWidth={1.8} />
            ) : (
              <ChevronDown size={12} strokeWidth={1.8} />
            )}
          </button>
        ) : (
          <span className="ol-collapse-spacer" aria-hidden="true" />
        )}

        <button
          type="button"
          className={`ol-bullet-btn${node.collapsed && hasChildren ? ' is-halo' : ''}`}
          title={
            hasChildren
              ? `点击折叠/展开子节点（${childrenCount} 项）· 双击聚焦分支 · Shift+Click 置顶`
              : '点击原地编辑 · Shift+Click 置顶'
          }
          aria-label={hasChildren ? '折叠或展开子节点' : '点击原地编辑'}
          onClick={handleBulletClick}
          onDoubleClick={(e) => {
            if (!hasChildren) return;
            e.preventDefault();
            e.stopPropagation();
            onZoom(node.id);
          }}
        >
          <span className="ol-bullet-dot" />
        </button>
      </div>

      <div className="ol-content">
        <div className="ol-main-col">
          {renderedPreview !== null ? (
            <div
              ref={displayRef}
              className="ol-rich-display"
              tabIndex={0}
              onClick={(e) => {
                if ((e.target as HTMLElement | null)?.closest('a, button')) return;
                const sel = window.getSelection();
                if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) return;
                enterEdit();
              }}
              onDoubleClick={() => {
                enterEdit();
              }}
              onKeyDown={(e) => {
                if (e.metaKey || e.ctrlKey || e.altKey) return;
                const sel = window.getSelection();
                const hasSel = Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
                if (e.key === 'Enter' && !hasSel) {
                  e.preventDefault();
                  enterEdit();
                }
              }}
            >
              {renderedPreview}
            </div>
          ) : (
            <textarea
              ref={inputRef}
              rows={1}
              className="ol-input"
              value={node.text}
              placeholder="记一条想法，输入 / 查看快捷操作…"
              aria-label="大纲节点内容"
              onFocus={() => onFocus(node.id)}
              onBlur={() => onStopEdit()}
              onChange={(e) =>
                onChangeText(node.id, e.target.value, e.target.selectionStart ?? undefined)
              }
              onKeyDown={(e) => onKeyCommand(e, node.id, node.text)}
            />
          )}

          {embedTokens.length > 0 && (
            <div className="ol-embed-list">
              {embedTokens.map((tok, idx) => (
                <OutlinerBlockEmbed
                  key={`${node.id}-emb-${tok.targetId}-${idx}`}
                  sourceBlockId={node.id}
                  targetId={tok.targetId}
                  embedChain={[node.id]}
                  localBlocksById={localBlocksById}
                  onLocalBlockUpdated={onLocalBlockUpdated}
                  toast={toast}
                />
              ))}
            </div>
          )}

          {widgets.length > 0 && (
            <OutlinerBlockWidgets
              node={node}
              widgets={widgets}
              allNodes={allNodes ?? Array.from(localBlocksById.values())}
              onChangeText={(id, nextText) => onChangeText(id, nextText)}
              onFocusBlock={onFocus}
              onStartScopedReview={onStartScopedReview}
              onSendToWhiteboard={onSendToWhiteboard}
              toast={toast}
            />
          )}
        </div>

        {attr !== null && (
          <span
            className={`ol-attr-pill mono${attr.hasCloze ? ' is-cloze' : ''}`}
            title={
              attr.hasCloze
                ? `Roam 属性「${attr.key}」（含挖空闪卡）`
                : `Roam 结构化属性「${attr.key}」`
            }
          >
            {attr.key}
            {attr.hasCloze ? ' · 卡' : ''}
          </span>
        )}

        {versionLabel !== null && (
          <span className="ol-version-pill mono tabular-nums" title="Ctrl+, 切换块级多版本">
            {versionLabel}
          </span>
        )}

        {node.collapsed && childrenCount > 0 && (
          <button
            type="button"
            className="ol-collapsed-cnt mono tabular-nums"
            title="点击展开已折叠子节点"
            onClick={() => onToggleCollapse(node.id)}
          >
            +{childrenCount}
          </button>
        )}

        {refCount > 0 && (
          <button
            type="button"
            className="ol-ref-count-badge mono tabular-nums"
            title={`被引用 ${refCount} 次 · 点击在 Pinboard 打开全部引用处`}
            aria-label={`打开此块的 ${refCount} 处引用`}
            onClick={(e) => {
              e.stopPropagation();
              onOpenBlockRefs(node.id);
            }}
          >
            {refCount}
          </button>
        )}

        {onSendToWhiteboard && (
          <button
            type="button"
            className="ol-pin-mini ol-send-wb-btn"
            title="一键发送到空间白板生成活体同步卡片"
            aria-label="发送此块到白板"
            onClick={() => onSendToWhiteboard(node.id, node.text)}
          >
            <LayoutDashboard size={11} strokeWidth={1.75} />
          </button>
        )}

        <button
          type="button"
          className="ol-pin-mini"
          title="Shift+Click 或点击此按钮置顶到右侧分屏工作栏"
          aria-label="置顶此节点到右侧分屏工作栏"
          onClick={() => onShiftPin(node.id, node.text)}
        >
          <Pin size={11} strokeWidth={1.75} />
        </button>
      </div>
    </div>
  );
}
