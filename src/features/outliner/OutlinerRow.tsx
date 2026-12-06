import { ChevronDown, ChevronRight, Pin } from 'lucide-react';
import {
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
import { parseBlockWidgets, parseRoamAttributeLine } from '../../../shared/parser.ts';
import type { NamespaceDisplayMode, OutlinerNode } from '../../../shared/types.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import type { ReviewScope } from '../../app/workspaceTypes.ts';
import { OutlinerBlockEmbed, OutlinerRefChip } from './OutlinerBlockEmbed.tsx';
import { OutlinerBlockWidgets } from './OutlinerBlockWidgets.tsx';

export interface OutlinerRowProps {
  item: OutlinerTreeItem;
  ancestorIds: readonly string[];
  focused: boolean;
  focusMode: boolean;
  namespaceMode: NamespaceDisplayMode;
  refCount: number;
  versionLabel: string | null;
  localBlocksById: ReadonlyMap<string, OutlinerNode>;
  allNodes?: readonly OutlinerNode[];
  onStartScopedReview?: (scope: ReviewScope) => void;
  onFocus: (nodeId: string) => void;
  onChangeText: (nodeId: string, text: string, caretOffset?: number) => void;
  onKeyCommand: (
    e: KeyboardEvent<HTMLTextAreaElement>,
    nodeId: string,
    text: string,
  ) => void;
  onToggleCollapse: (nodeId: string) => void;
  onZoom: (nodeId: string) => void;
  onShiftPin: (nodeId: string, text: string) => void;
  onOpenBlockRefs: (nodeId: string) => void;
  onLocalBlockUpdated?: (blockId: string, text: string) => void;
  toast?: ToastFn;
}

export function OutlinerRow({
  item,
  ancestorIds,
  focused,
  focusMode,
  namespaceMode,
  refCount,
  versionLabel,
  localBlocksById,
  allNodes,
  onStartScopedReview,
  onFocus,
  onChangeText,
  onKeyCommand,
  onToggleCollapse,
  onZoom,
  onShiftPin,
  onOpenBlockRefs,
  onLocalBlockUpdated,
  toast,
}: OutlinerRowProps) {
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const { node, depth, hasChildren, childrenCount } = item;

  useEffect(() => {
    if (focused && inputRef.current && document.activeElement !== inputRef.current) {
      inputRef.current.focus();
    }
  }, [focused]);

  useLayoutEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    const fit = () => {
      el.style.height = '0px';
      el.style.height = `${Math.max(28, el.scrollHeight)}px`;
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
  }, [node.text, focused]);

  const attr = parseRoamAttributeLine(node.text);
  const widgets = useMemo(() => parseBlockWidgets(node.text), [node.text]);
  const refTokens = useMemo(() => parseBlockRefs(node.text), [node.text]);
  const embedTokens = useMemo(
    () => refTokens.filter((t) => t.refType === 'embed'),
    [refTokens],
  );
  const hasRichDisplay =
    refTokens.length > 0 || (namespaceMode !== 'full' && node.text.includes('/'));

  const renderedPreview = useMemo<ReactNode[] | null>(() => {
    if (focused || !hasRichDisplay) return null;
    const parts: ReactNode[] = [];
    let cursor = 0;
    refTokens.forEach((tok, idx) => {
      if (tok.index > cursor) {
        const plain = formatTextNamespaces(node.text.slice(cursor, tok.index), namespaceMode);
        parts.push(<span key={`t-${idx}`}>{plain}</span>);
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
      parts.push(
        <span key="t-tail">
          {formatTextNamespaces(node.text.slice(cursor), namespaceMode)}
        </span>,
      );
    }
    return parts;
  }, [focused, hasRichDisplay, localBlocksById, namespaceMode, node.text, onZoom, refTokens, toast]);

  const handleBulletClick = (e: MouseEvent<HTMLButtonElement>) => {
    if (e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      onShiftPin(node.id, node.text);
      return;
    }
    onZoom(node.id);
  };

  return (
    <div
      className={[
        'ol-row',
        focused ? 'is-focused' : '',
        focusMode && !focused ? 'is-dimmed' : '',
        node.collapsed && hasChildren ? 'is-collapsed' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-node-id={node.id}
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
            node.collapsed && hasChildren
              ? `点击聚焦此分支（已折叠 ${childrenCount} 项）· Shift+Click 置顶到 Pinboard`
              : '点击聚焦此分支 (Bullet Zoom) · Shift+Click 置顶到 Pinboard'
          }
          aria-label="缩放进入此节点或按住 Shift 置顶"
          onClick={handleBulletClick}
        >
          <span className="ol-bullet-dot" />
        </button>
      </div>

      <div className="ol-content">
        <div className="ol-main-col">
          {renderedPreview !== null ? (
            <div
              className="ol-rich-display"
              role="button"
              tabIndex={0}
              onClick={() => onFocus(node.id)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onFocus(node.id);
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
              placeholder="输入想法、(( 块引用、Key:: Val 属性，或 ;; 插入模板…"
              aria-label="大纲节点内容"
              onFocus={() => onFocus(node.id)}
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

        <button
          type="button"
          className="ol-pin-mini"
          title="Shift+Click 或点击此按钮置顶到 Pinboard"
          aria-label="置顶此节点到 Pinboard"
          onClick={() => onShiftPin(node.id, node.text)}
        >
          <Pin size={11} strokeWidth={1.75} />
        </button>
      </div>
    </div>
  );
}
