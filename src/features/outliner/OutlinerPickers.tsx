import { Link2, Sparkles } from 'lucide-react';
import type { OutlinerTreeItem } from '../../../shared/outliner.ts';
import type { OutlinerTemplateItem } from './outlinerTypes.ts';
import type { OutlinerNode } from '../../../shared/types.ts';
import type { ContextMenuEntry } from '../../ui/contextMenuModel.ts';
import { truncate } from '../../ui/Formatters.ts';

export interface OutlinerRowMenuActions {
  onStartEdit: (nodeId: string) => void;
  onZoom: (nodeId: string) => void;
  onToggleCollapse: (nodeId: string) => void;
  onSendToWhiteboard: (nodeId: string, text: string) => void;
  onShiftPin: (nodeId: string, text: string) => void;
  onOpenBlockRefs: (nodeId: string) => void;
}

export function buildOutlinerRowMenuEntries(
  item: OutlinerTreeItem,
  refCount: number,
  actions: OutlinerRowMenuActions,
): ContextMenuEntry[] {
  const { node } = item;
  const entries: ContextMenuEntry[] = [
    { kind: 'group', id: 'ol-edit-g', label: '编辑与聚焦' },
    { kind: 'item', id: 'ol-edit', label: '编辑此块', shortcut: 'E', action: () => actions.onStartEdit(node.id) },
    { kind: 'item', id: 'ol-zoom', label: '聚焦此分支', action: () => actions.onZoom(node.id) },
  ];
  if (item.hasChildren) {
    entries.push({
      kind: 'item',
      id: 'ol-collapse',
      label: node.collapsed ? '展开子节点' : '折叠子节点',
      action: () => actions.onToggleCollapse(node.id),
    });
  }
  entries.push(
    { kind: 'sep', id: 'ol-sep-collab' },
    { kind: 'group', id: 'ol-collab-g', label: '协作与引用' },
    { kind: 'item', id: 'ol-wb', label: '发送到空间白板', action: () => actions.onSendToWhiteboard(node.id, node.text) },
    { kind: 'item', id: 'ol-pin', label: '置顶到右侧分屏', action: () => actions.onShiftPin(node.id, node.text) },
  );
  if (refCount > 0) {
    entries.push({
      kind: 'item',
      id: 'ol-refs',
      label: `查看 ${refCount} 处块引用`,
      action: () => actions.onOpenBlockRefs(node.id),
    });
  }
  return entries;
}

export interface OutlinerPickersProps {
  blockRefPickerNodeId: string | null;
  blockRefHits: readonly OutlinerNode[];
  templatePickerNodeId: string | null;
  templateMatches: readonly OutlinerTemplateItem[];
  onInsertBlockRef: (nodeId: string, targetBlockId: string, asEmbed?: boolean) => void;
  onApplyTemplate: (nodeId: string, template: OutlinerTemplateItem) => void;
}

export function OutlinerPickers({
  blockRefPickerNodeId,
  blockRefHits,
  templatePickerNodeId,
  templateMatches,
  onInsertBlockRef,
  onApplyTemplate,
}: OutlinerPickersProps) {
  return (
    <>
      {blockRefPickerNodeId !== null && (
        <div className="ol-template-pop" role="listbox" aria-label="块引用实时补全">
          <div className="ol-template-head">
            <Link2 size={12} strokeWidth={1.75} />
            <span>块引用补全（Enter 插入引用 · ⇧Enter 插入活嵌入 · Esc 关闭）</span>
          </div>
          {blockRefHits.length === 0 ? (
            <div className="ol-refs-empty">未找到匹配块，继续输入关键词…</div>
          ) : (
            blockRefHits.map((blk) => (
              <div key={blk.id} className="ol-blockref-opt-row">
                <button
                  type="button"
                  role="option"
                  className="ol-template-opt"
                  onClick={() => onInsertBlockRef(blockRefPickerNodeId, blk.id)}
                >
                  <span>{truncate(blk.text, 56)}</span>
                  <span className="mono ol-template-meta">{blk.id.slice(-8)}</span>
                </button>
                <button
                  type="button"
                  className="ol-embed-insert-btn mono"
                  title="以活嵌入形式插入"
                  onClick={() => onInsertBlockRef(blockRefPickerNodeId, blk.id, true)}
                >
                  嵌入
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {templatePickerNodeId !== null && templateMatches.length > 0 && (
        <div className="ol-template-pop" role="listbox" aria-label="模板选择">
          <div className="ol-template-head">
            <Sparkles size={12} strokeWidth={1.75} />
            <span>模板插槽（Enter 插入 · Esc 关闭）</span>
          </div>
          {templateMatches.map((tpl) => (
            <button
              key={tpl.id}
              type="button"
              role="option"
              className="ol-template-opt"
              onClick={() => onApplyTemplate(templatePickerNodeId, tpl)}
            >
              <span>{tpl.label}</span>
              <span className="mono ol-template-meta">{tpl.lines.length} 行</span>
            </button>
          ))}
        </div>
      )}
    </>
  );
}
