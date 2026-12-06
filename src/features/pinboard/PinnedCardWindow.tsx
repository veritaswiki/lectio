import {
  ArrowUpRight,
  GripHorizontal,
  Info,
  Minimize2,
  MoveUpRight,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import type { AtomicNote, Extract, Topic } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { clampFloatRect, type FloatRect } from '../../ui/dockGeometry.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import { PinnedCardInfoPanel } from './PinnedCardInfoPanel.tsx';
import { PINBOARD_FLOAT_BOUNDS, type PinnedCardEntry } from './pinboardTypes.ts';

export interface PinnedCardWindowProps {
  entry: PinnedCardEntry;
  note?: AtomicNote;
  extract?: Extract;
  topic?: Topic;
  sourceTopic?: Topic;
  focused: boolean;
  infoOpen: boolean;
  isMobile: boolean;
  zIndex?: number;
  dailyBusy: boolean;
  onFocus: () => void;
  onUnpin: () => void;
  onDetach: () => void;
  onDock: () => void;
  onMoveDetached: (rect: FloatRect) => void;
  onToggleInfo: () => void;
  onCloseInfo: () => void;
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  onOpenWhiteboard?: (boardId: string) => void;
  onPinDailyNote: () => void;
  onRefreshSnapshot: () => Promise<unknown>;
  toast: ToastFn;
}

export function PinnedCardWindow({
  entry,
  note,
  extract,
  topic,
  sourceTopic,
  focused,
  infoOpen,
  isMobile,
  zIndex,
  dailyBusy,
  onFocus,
  onUnpin,
  onDetach,
  onDock,
  onMoveDetached,
  onToggleInfo,
  onCloseInfo,
  onOpenTopic,
  onOpenNote,
  onOpenWhiteboard,
  onPinDailyNote,
  onRefreshSnapshot,
  toast,
}: PinnedCardWindowProps) {
  const initialTitle =
    note?.title ??
    (extract ? sourceTopic?.title ?? '摘录批注' : topic?.title ?? '已删除条目');
  const initialBody =
    entry.kind === 'note'
      ? (note?.body ?? '')
      : entry.kind === 'extract'
        ? (extract?.note_annotation ?? '')
        : (topic?.body ?? '');

  const [titleDraft, setTitleDraft] = useState(initialTitle);
  const [bodyDraft, setBodyDraft] = useState(initialBody);
  const [saveStatus, setSaveStatus] = useState<'idle' | 'dirty' | 'saving' | 'saved'>('idle');
  const [dragging, setDragging] = useState(false);

  const dirtyRef = useRef(false);
  const draftRef = useRef({ title: initialTitle, body: initialBody });
  draftRef.current = { title: titleDraft, body: bodyDraft };
  const timerRef = useRef<number | null>(null);
  const dragStartRef = useRef<{ x: number; y: number; rect: FloatRect } | null>(null);

  // Sync external updates only when user is not actively dirty
  useEffect(() => {
    if (!dirtyRef.current) {
      setTitleDraft(initialTitle);
      setBodyDraft(initialBody);
    }
  }, [initialBody, initialTitle]);

  const flushSave = useCallback(
    async (keepalive = false) => {
      if (!dirtyRef.current) return;
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      dirtyRef.current = false;
      setSaveStatus('saving');
      const { title, body } = draftRef.current;
      try {
        if (entry.kind === 'note' && note) {
          await api.updateNote(
            note.id,
            { title: title.trim() || note.title, body, reason: 'pinboard-edit' },
            { keepalive },
          );
        } else if (entry.kind === 'extract' && extract) {
          await api.updateExtract(extract.id, { note_annotation: body.trim() || null });
        } else if (entry.kind === 'topic' && topic) {
          await api.updateTopic(topic.id, { body }, { keepalive });
        }
        setSaveStatus('saved');
        if (!keepalive) void onRefreshSnapshot();
      } catch (err: unknown) {
        setSaveStatus('idle');
        if (!keepalive) toast(errorMessage(err, '保存置顶卡片失败'), true);
      }
    },
    [entry.kind, extract, note, onRefreshSnapshot, toast, topic],
  );

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      if (dirtyRef.current) void flushSave(true);
    };
  }, [flushSave]);

  const scheduleSave = useCallback(() => {
    dirtyRef.current = true;
    setSaveStatus('dirty');
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      void flushSave(false);
    }, 600);
  }, [flushSave]);

  const startDrag = (e: React.PointerEvent<HTMLDivElement>) => {
    if (isMobile || !entry.detached || !entry.rect || e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, input, textarea')) return;
    e.preventDefault();
    onFocus();
    setDragging(true);
    dragStartRef.current = { x: e.clientX, y: e.clientY, rect: { ...entry.rect } };

    const onMove = (ev: PointerEvent) => {
      if (!dragStartRef.current) return;
      const dx = ev.clientX - dragStartRef.current.x;
      const dy = ev.clientY - dragStartRef.current.y;
      const next = clampFloatRect(
        {
          ...dragStartRef.current.rect,
          x: dragStartRef.current.rect.x + dx,
          y: dragStartRef.current.rect.y + dy,
        },
        window.innerWidth,
        window.innerHeight,
        PINBOARD_FLOAT_BOUNDS,
      );
      onMoveDetached(next);
    };

    const onUp = () => {
      setDragging(false);
      dragStartRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const kindTag = entry.kind === 'note' ? '笔记' : entry.kind === 'extract' ? '摘录' : '文档';
  const detachedStyle: CSSProperties | undefined =
    !isMobile && entry.detached && entry.rect
      ? {
          left: `${entry.rect.x}px`,
          top: `${entry.rect.y}px`,
          width: `${entry.rect.w}px`,
          height: `${entry.rect.h}px`,
          zIndex: zIndex ?? 72,
        }
      : undefined;

  const jumpTargetId =
    entry.kind === 'topic' ? topic?.id : entry.kind === 'extract' ? extract?.topic_id : note?.topic_id;

  return (
    <article
      className={[
        'pin-card',
        entry.detached && !isMobile ? 'is-detached' : 'is-docked',
        focused ? 'is-focused' : '',
        dragging ? 'is-dragging' : '',
        infoOpen ? 'has-info' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={detachedStyle}
      data-pin-key={entry.key}
      onPointerDown={onFocus}
    >
      <header className="pin-card-head" onPointerDown={startDrag}>
        <div className="pin-card-title-wrap">
          {!isMobile && entry.detached && (
            <GripHorizontal size={13} strokeWidth={1.75} className="pin-drag-ico" aria-hidden="true" />
          )}
          <span className="pin-kind-dot" data-kind={entry.kind} aria-hidden="true" />
          <span className="pin-kind-meta">{kindTag}</span>
          {entry.kind === 'note' && note ? (
            <input
              type="text"
              className="pin-title-input"
              value={titleDraft}
              aria-label="置顶笔记标题"
              onChange={(e) => {
                setTitleDraft(e.target.value);
                scheduleSave();
              }}
              onBlur={() => void flushSave(false)}
            />
          ) : (
            <span className="pin-title-text" title={initialTitle}>
              {initialTitle}
            </span>
          )}
        </div>

        <div className="pin-card-actions">
          {saveStatus === 'saving' && <span className="pin-save-hint num">保存中</span>}
          {saveStatus === 'saved' && <span className="pin-save-hint num">已保存</span>}
          <button
            type="button"
            className={`pin-icon-btn${infoOpen ? ' is-on' : ''}`}
            title="卡片信息与反链"
            aria-label="卡片信息"
            aria-pressed={infoOpen}
            onClick={onToggleInfo}
          >
            <Info size={13} strokeWidth={1.75} />
          </button>
          {!isMobile && (
            <button
              type="button"
              className="pin-icon-btn"
              title={entry.detached ? '归队到右侧堆叠' : '拆出为自由浮窗'}
              aria-label={entry.detached ? '归队堆叠' : '拆出浮窗'}
              onClick={entry.detached ? onDock : onDetach}
            >
              {entry.detached ? (
                <Minimize2 size={13} strokeWidth={1.75} />
              ) : (
                <MoveUpRight size={13} strokeWidth={1.75} />
              )}
            </button>
          )}
          {jumpTargetId && (
            <button
              type="button"
              className="pin-icon-btn"
              title="打开来源文档"
              aria-label="打开来源文档"
              onClick={() => onOpenTopic(jumpTargetId)}
            >
              <ArrowUpRight size={13} strokeWidth={1.75} />
            </button>
          )}
          <button
            type="button"
            className="pin-icon-btn"
            title="取消置顶"
            aria-label="取消置顶"
            onClick={() => {
              if (dirtyRef.current) void flushSave(true);
              onUnpin();
            }}
          >
            <X size={13} strokeWidth={1.75} />
          </button>
        </div>
      </header>

      <div className="pin-card-body">
        {entry.kind === 'extract' && extract && (
          <blockquote className="pin-extract-quote">{extract.text}</blockquote>
        )}
        <textarea
          className="pin-editor"
          value={bodyDraft}
          placeholder={
            entry.kind === 'extract'
              ? '写下你的理解、关联或 [[双链]]（自动保存）…'
              : '边读边写：支持 {{挖空}} 与 [[双链]]（自动保存）…'
          }
          aria-label="置顶卡片正文编辑"
          onChange={(e) => {
            setBodyDraft(e.target.value);
            scheduleSave();
          }}
          onBlur={() => void flushSave(false)}
        />
      </div>

      {infoOpen && (
        <PinnedCardInfoPanel
          entry={entry}
          note={note}
          extract={extract}
          topic={topic}
          sourceTopic={sourceTopic}
          dailyBusy={dailyBusy}
          onClose={onCloseInfo}
          onOpenTopic={onOpenTopic}
          onOpenNote={onOpenNote}
          onOpenWhiteboard={onOpenWhiteboard}
          onPinDailyNote={onPinDailyNote}
        />
      )}
    </article>
  );
}
