import { ChevronDown, ChevronRight, LayoutDashboard, Pencil, Pin } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, type KeyboardEvent, type MouseEvent } from 'react';
import { parseBlockRefs } from '../../../shared/blockRefs.ts';
import type { OutlinerTreeItem } from '../../../shared/outliner.ts';
import { parseBlockWidgets, parseRoamAttributeLine } from '../../../shared/parser.ts';
import type { NamespaceDisplayMode, OutlinerNode } from '../../../shared/types.ts';
import type { ReviewScope } from '../../app/workspaceTypes.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import { OutlinerBlockEmbed } from './OutlinerBlockEmbed.tsx';
import { OutlinerBlockWidgets } from './OutlinerBlockWidgets.tsx';
import { OutlinerRowPreview } from './OutlinerRowPreview.tsx';
import {
  buildOutlinerRowClassName,
  resolveBulletClickAction,
  shouldStartEditOnKeyDown,
} from './outlinerRowHelpers.ts';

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
  onKeyCommand: (e: KeyboardEvent<HTMLTextAreaElement>, nodeId: string, text: string) => void;
  onToggleCollapse: (nodeId: string) => void;
  onZoom: (nodeId: string) => void;
  onShiftPin: (nodeId: string, text: string) => void;
  onSendToWhiteboard?: (nodeId: string, text: string) => void;
  onOpenBlockRefs: (nodeId: string) => void;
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
  onLocalBlockUpdated,
  toast,
}: OutlinerRowProps) {
  const inputRef = useRef<HTMLTextAreaElement | null>(null);
  const { node, depth, hasChildren, childrenCount } = item;

  useEffect(() => {
    if (editing && inputRef.current && document.activeElement !== inputRef.current) {
      inputRef.current.focus();
    }
  }, [editing]);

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
  }, [node.text, editing]);

  const attr = useMemo(() => parseRoamAttributeLine(node.text), [node.text]);
  const widgets = useMemo(() => parseBlockWidgets(node.text), [node.text]);
  const refTokens = useMemo(() => parseBlockRefs(node.text), [node.text]);
  const embedTokens = useMemo(() => refTokens.filter((t) => t.refType === 'embed'), [refTokens]);
  const widgetNodes = useMemo(
    () => allNodes ?? Array.from(localBlocksById.values()),
    [allNodes, localBlocksById],
  );

  const handleBulletClick = (e: MouseEvent<HTMLButtonElement>) => {
    const action = resolveBulletClickAction({ shiftKey: e.shiftKey, hasChildren });
    if (action === 'pin') {
      e.preventDefault();
      e.stopPropagation();
      onShiftPin(node.id, node.text);
      return;
    }
    if (action === 'toggle_collapse') onToggleCollapse(node.id);
    else onFocus(node.id);
  };

  return (
    <div
      className={buildOutlinerRowClassName({ focused, focusMode, collapsed: node.collapsed, hasChildren })}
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
            {node.collapsed ? <ChevronRight size={12} strokeWidth={1.8} /> : <ChevronDown size={12} strokeWidth={1.8} />}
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
              : '点击选中此节点 · Shift+Click 置顶'
          }
          aria-label={hasChildren ? '折叠或展开子节点' : '选中此节点'}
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
          {!editing ? (
            <div
              className="ol-rich-display"
              tabIndex={0}
              onClick={() => onFocus(node.id)}
              onKeyDown={(e) => {
                const sel = window.getSelection();
                const hasSelection = Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
                if (
                  shouldStartEditOnKeyDown({
                    key: e.key,
                    metaKey: e.metaKey,
                    ctrlKey: e.ctrlKey,
                    altKey: e.altKey,
                    hasSelection,
                  })
                ) {
                  e.preventDefault();
                  onStartEdit(node.id);
                }
              }}
            >
              <OutlinerRowPreview
                nodeId={node.id}
                text={node.text}
                namespaceMode={namespaceMode}
                refTokens={refTokens}
                localBlocksById={localBlocksById}
                onFocus={onFocus}
                onZoom={onZoom}
                toast={toast}
              />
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
              onChange={(e) => onChangeText(node.id, e.target.value, e.target.selectionStart ?? undefined)}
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
              allNodes={widgetNodes}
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
            title={attr.hasCloze ? `Roam 属性「${attr.key}」（含挖空闪卡）` : `Roam 结构化属性「${attr.key}」`}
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
        {!editing && (
          <button
            type="button"
            className="ol-pin-mini ol-edit-btn"
            title="编辑此块 (按 E)"
            aria-label="编辑此块"
            onClick={(e) => {
              e.stopPropagation();
              onStartEdit(node.id);
            }}
          >
            <Pencil size={11} strokeWidth={1.75} />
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
