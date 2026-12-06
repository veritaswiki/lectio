import { ChevronDown, ChevronRight, Pin } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type MouseEvent } from 'react';
import type { OutlinerTreeItem } from '../../../shared/outliner.ts';
import { parseRoamAttributeLine } from '../../../shared/parser.ts';

export interface OutlinerRowProps {
  item: OutlinerTreeItem;
  ancestorIds: readonly string[];
  focused: boolean;
  focusMode: boolean;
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
}

export function OutlinerRow({
  item,
  ancestorIds,
  focused,
  focusMode,
  onFocus,
  onChangeText,
  onKeyCommand,
  onToggleCollapse,
  onZoom,
  onShiftPin,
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
      el.style.height = `${Math.max(26, el.scrollHeight)}px`;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [node.text]);

  const attr = parseRoamAttributeLine(node.text);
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
      {/* 1px clickable vertical indent guide lines — clicking collapses that ancestor branch */}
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
        <textarea
          ref={inputRef}
          rows={1}
          className="ol-input"
          value={node.text}
          placeholder="输入想法、Key:: Val 属性，或键入 ;; 插入模板…"
          aria-label="大纲节点内容"
          onFocus={() => onFocus(node.id)}
          onChange={(e) =>
            onChangeText(node.id, e.target.value, e.target.selectionStart ?? undefined)
          }
          onKeyDown={(e) => onKeyCommand(e, node.id, node.text)}
        />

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
