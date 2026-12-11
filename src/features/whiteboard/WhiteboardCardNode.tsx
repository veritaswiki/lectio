import { ArrowUpRight, BookOpen, CalendarDays, FileText, FolderKanban, Link2, Pin, Quote, Type } from 'lucide-react';
import { type PointerEvent, useEffect, useRef, useState } from 'react';
import type { AtomicNote, Extract, Topic, WhiteboardItem } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { useBiText, useWorkspaceCopy } from '../../lib/i18n.ts';
import { usePinboard } from '../pinboard/PinboardContext.tsx';
import { formatWhiteboardPreview, type MemoryHeatSummary } from './whiteboardTypes.ts';

export interface WhiteboardCardNodeProps {
  item: WhiteboardItem;
  note?: AtomicNote;
  extract?: Extract;
  topic?: Topic;
  subboardTitle?: string;
  heat?: MemoryHeatSummary;
  selected: boolean;
  editing: boolean;
  resizing?: boolean;
  connectMode: boolean;
  connectSource: boolean;
  onPointerDownCard: (e: PointerEvent<HTMLElement>, item: WhiteboardItem) => void;
  onResizeStart?: (e: PointerEvent<HTMLButtonElement>, item: WhiteboardItem) => void;
  onResetSize?: (item: WhiteboardItem) => void;
  onStartConnect: (e: PointerEvent<HTMLButtonElement>, item: WhiteboardItem) => void;
  onCompleteConnect: (item: WhiteboardItem) => void;
  onEnterEdit: (id: string) => void;
  onExitEdit: () => void;
  onPatchContent: (id: string, content: string) => void;
  onOpenTopic: (topicId: string) => void;
  onOpenNote?: (noteId: string) => void;
  onSendToDaily?: (title: string, content: string, refId?: string | null) => void;
  onOpenSubboard: (boardId: string) => void;
  onRefreshSnapshot: () => Promise<unknown>;
}

export function WhiteboardCardNode({
  item, note, extract, topic, subboardTitle, heat, selected, editing, resizing = false, connectMode, connectSource,
  onPointerDownCard, onResizeStart, onResetSize, onStartConnect, onCompleteConnect, onEnterEdit, onExitEdit, onPatchContent,
  onOpenTopic, onOpenNote, onSendToDaily, onOpenSubboard, onRefreshSnapshot,
}: WhiteboardCardNodeProps) {
  const pinboard = usePinboard();
  const wbCopy = useWorkspaceCopy().whiteboard;
  const L = useBiText();
  const resolvedTitle =
    item.kind === 'card' ? note?.title ?? L('未命名原子卡', 'Untitled Note')
      : item.kind === 'topic' ? topic?.title ?? L('关联文档', 'Linked Topic')
        : item.kind === 'extract' ? L('精读摘录', 'Extract')
          : item.kind === 'subboard' ? subboardTitle || item.content || L('嵌套子白板', 'Nested Sub-board')
            : L('自由文本', 'Text');
  const resolvedBody =
    item.kind === 'card' ? note?.body ?? item.content
      : item.kind === 'extract' ? extract?.text ?? item.content
        : item.kind === 'topic'
          ? (topic?.body?.trim() || [topic?.reference, topic?.read_point_text, heat && heat.cardCount > 0 ? L(`已关联 ${heat.cardCount} 张记忆卡 · 双击打开源文档精读`, `${heat.cardCount} linked cards · Double-click to open`) : L('双击打开源文档精读', 'Double-click to open source topic')].filter(Boolean).join('\n\n'))
          : item.content;
  const previewBody = formatWhiteboardPreview(resolvedBody);

  const [titleDraft, setTitleDraft] = useState(resolvedTitle);
  const [bodyDraft, setBodyDraft] = useState(resolvedBody);
  const [isOverflowing, setIsOverflowing] = useState(false);
  const previewRef = useRef<HTMLParagraphElement | null>(null);

  useEffect(() => {
    if (!editing) { setTitleDraft(resolvedTitle); setBodyDraft(resolvedBody); }
  }, [editing, resolvedBody, resolvedTitle]);

  useEffect(() => {
    if (editing) {
      setIsOverflowing(false);
      return;
    }
    const el = previewRef.current;
    if (!el) return;
    const measure = () => {
      const next = el.scrollHeight > el.clientHeight + 2;
      setIsOverflowing((prev) => (prev === next ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [editing, item.height, item.width, previewBody]);

  const commitInlineEdit = async () => {
    if (item.kind === 'card' && item.ref_id && note) {
      const nextTitle = titleDraft.trim() || note.title;
      if (nextTitle !== note.title || bodyDraft !== note.body) {
        await api.updateNote(item.ref_id, { title: nextTitle, body: bodyDraft, reason: 'whiteboard-inline' });
        void onRefreshSnapshot();
      }
    } else if (item.kind === 'text' || item.kind === 'subboard') {
      if (bodyDraft !== item.content) onPatchContent(item.id, bodyDraft);
    }
    onExitEdit();
  };

  const renderKindIcon = () => {
    if (item.kind === 'topic') return <BookOpen size={12} strokeWidth={1.75} />;
    if (item.kind === 'extract') return <Quote size={12} strokeWidth={1.75} />;
    if (item.kind === 'subboard') return <FolderKanban size={12} strokeWidth={1.75} />;
    if (item.kind === 'text') return <Type size={12} strokeWidth={1.75} />;
    return <FileText size={12} strokeWidth={1.75} />;
  };

  const recallRatio = heat?.avgRecall ?? 0;
  const ringR = 5.5;
  const ringC = 2 * Math.PI * ringR;
  const dash = heat && heat.cardCount > 0 ? Math.max(2, recallRatio * ringC) : 0;

  return (
    <article
      className={['wb-card', `is-color-${item.color}`, `is-kind-${item.kind}`, selected ? 'is-selected' : '', editing ? 'is-editing' : '', resizing ? 'is-resizing' : '', connectSource ? 'is-connect-src' : ''].filter(Boolean).join(' ')}
      data-wb-item-id={item.id}
      style={{ left: `${item.x}px`, top: `${item.y}px`, width: `${item.width}px`, height: `${item.height}px`, zIndex: selected ? 40 : Math.max(2, item.z_index + 2) }}
      onPointerDown={(e) => {
        if (connectMode) { e.stopPropagation(); onCompleteConnect(item); return; }
        onPointerDownCard(e, item);
      }}
      onDoubleClick={(e) => {
        e.stopPropagation();
        if (item.kind === 'subboard' && item.ref_id) onOpenSubboard(item.ref_id);
        else if (item.kind === 'topic' && item.ref_id) onOpenTopic(item.ref_id);
        else onEnterEdit(item.id);
      }}
    >
      <header className="wb-card-head">
        <div className="wb-card-meta">
          <span className="wb-card-ico" aria-hidden="true">{renderKindIcon()}</span>
          <span className="wb-card-kind">{wbCopy.kinds[item.kind]}</span>
          {heat && heat.cardCount > 0 && (
            <span className={`wb-heat-badge is-${heat.tone} num`} title={`关联 ${heat.cardCount} 张记忆卡 · 待复 ${heat.dueCount} · 平均回忆率 ${Math.round(recallRatio * 100)}%`}>
              <svg width="14" height="14" viewBox="0 0 14 14" className="wb-heat-ring" aria-hidden="true">
                <circle cx="7" cy="7" r={ringR} className="wb-heat-track" />
                <circle cx="7" cy="7" r={ringR} className="wb-heat-fill" strokeDasharray={`${dash} ${ringC}`} transform="rotate(-90 7 7)" />
              </svg>
              <span>{Math.round(recallRatio * 100)}%</span>
            </span>
          )}
        </div>
        <div className="wb-card-actions" onPointerDown={(e) => e.stopPropagation()}>
          {pinboard?.enabled && item.ref_id && (item.kind === 'card' || item.kind === 'extract' || item.kind === 'topic') && (
            <button type="button" className="wb-card-btn" title="置顶到 Quick-Look 浮窗" aria-label="置顶到 Quick-Look 浮窗" onClick={() => {
              const pinKind = item.kind === 'card' ? 'note' : item.kind === 'extract' ? 'extract' : 'topic';
              pinboard.pinItem({ kind: pinKind, id: item.ref_id! }, resolvedTitle);
            }}>
              <Pin size={12} strokeWidth={1.75} />
            </button>
          )}
          <button type="button" className="wb-card-btn" title="从此卡片拉出连线" aria-label="拉出连线" onPointerDown={(e) => onStartConnect(e, item)}>
            <Link2 size={12} strokeWidth={1.75} />
          </button>
          {onSendToDaily && (
            <button
              type="button"
              className="wb-card-btn"
              title="加入今日日记大纲"
              aria-label="加入今日日记"
              onClick={() => onSendToDaily(resolvedTitle, resolvedBody, item.ref_id)}
            >
              <CalendarDays size={12} strokeWidth={1.75} />
            </button>
          )}
          {((item.kind === 'topic' || item.kind === 'subboard') && item.ref_id) ||
          (item.kind === 'card' && item.ref_id && onOpenNote) ||
          (item.kind === 'extract' && extract?.topic_id) ? (
            <button
              type="button"
              className="wb-card-btn"
              title={
                item.kind === 'subboard'
                  ? '进入嵌套子白板'
                  : item.kind === 'card'
                    ? '回跳大纲/笔记'
                    : '回跳源文档精读'
              }
              aria-label={
                item.kind === 'subboard'
                  ? '进入子白板'
                  : item.kind === 'card'
                    ? '回跳大纲笔记'
                    : '回跳源文档'
              }
              onClick={() => {
                if (item.kind === 'subboard' && item.ref_id) onOpenSubboard(item.ref_id);
                else if (item.kind === 'topic' && item.ref_id) onOpenTopic(item.ref_id);
                else if (item.kind === 'extract' && extract?.topic_id) onOpenTopic(extract.topic_id);
                else if (item.kind === 'card' && item.ref_id) onOpenNote?.(item.ref_id);
              }}
            >
              <ArrowUpRight size={12} strokeWidth={1.75} />
            </button>
          ) : null}
        </div>
      </header>
      <div className={`wb-card-body${isOverflowing ? ' is-overflowing' : ''}`}>
        {editing ? (
          <div className="wb-inline-editor" onPointerDown={(e) => e.stopPropagation()}>
            {item.kind === 'card' && (
              <input className="wb-inline-title" value={titleDraft} onChange={(e) => setTitleDraft(e.target.value)} placeholder="卡片标题…" aria-label="白板卡片标题" />
            )}
            <textarea
              className="wb-inline-textarea"
              value={bodyDraft}
              autoFocus
              onChange={(e) => setBodyDraft(e.target.value)}
              onBlur={() => void commitInlineEdit()}
              onKeyDown={(e) => {
                if (e.key === 'Escape' || ((e.metaKey || e.ctrlKey) && e.key === 'Enter')) {
                  e.preventDefault();
                  void commitInlineEdit();
                }
              }}
              placeholder="输入想法、概念定义或双链 [[标题]]…"
              aria-label="白板卡片正文"
            />
          </div>
        ) : (
          <>
            <h4 className="wb-card-title" title={resolvedTitle}>{resolvedTitle}</h4>
            <p ref={previewRef} className="wb-card-preview">{previewBody || (item.kind === 'subboard' ? L('双击进入下级嵌套空间白板…', 'Double-click to open sub-board…') : L('双击卡片就地编辑内容…', 'Double-click to edit inline…'))}</p>
            <div className="wb-card-fade" aria-hidden="true" />
          </>
        )}
      </div>
      {!editing && onResizeStart && (
        <button
          type="button"
          className="wb-card-resize"
          data-wb-resize-handle="se"
          aria-label="调整卡片尺寸"
          title="拖拽调整卡片尺寸（双击还原）"
          onPointerDown={(e) => {
            e.stopPropagation();
            onResizeStart(e, item);
          }}
          onDoubleClick={(e) => {
            e.stopPropagation();
            onResetSize?.(item);
          }}
        />
      )}
    </article>
  );
}
