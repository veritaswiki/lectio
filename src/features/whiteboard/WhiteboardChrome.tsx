import {
  AlignCenterHorizontal,
  AlignHorizontalDistributeCenter,
  AlignStartHorizontal,
  AlignStartVertical,
  BrainCircuit,
  ChevronRight,
  FolderKanban,
  Group,
  Link2,
  Maximize2,
  Minus,
  MousePointer2,
  Plus,
  Redo2,
  Sparkles,
  StickyNote,
  Trash2,
  Type,
  Undo2,
} from 'lucide-react';
import { type Dispatch, useState } from 'react';
import type { AtomicNote, Topic, WhiteboardSummary } from '../../../shared/types.ts';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
import type { WhiteboardAction, WhiteboardState } from './whiteboardStateTypes.ts';
import { clampZoom, WHITEBOARD_SWATCHES } from './whiteboardTypes.ts';

export interface WhiteboardChromeProps {
  boards: readonly WhiteboardSummary[];
  breadcrumbs: readonly WhiteboardSummary[];
  activeBoard: WhiteboardSummary | null;
  isVirtualPreview?: boolean;
  saving: boolean;
  state: WhiteboardState;
  dispatch: Dispatch<WhiteboardAction>;
  topics: readonly Topic[];
  notes: readonly AtomicNote[];
  onSwitchBoard: (boardId: string) => void;
  onCreateBoard: () => void;
  onAddCard: () => void;
  onAddText: () => void;
  onGroupSection: () => void;
  onCreateSubboard: () => void;
  onPlaceExisting: (kind: 'card' | 'topic', refId: string, label: string) => void;
  onReviewBoard: () => void;
  onOpenGraph?: () => void;
  onFitAll: () => void;
  onStepZoom?: (delta: number) => void;
}

export function WhiteboardChrome({
  boards, breadcrumbs, activeBoard, isVirtualPreview = false, saving, state, dispatch, topics, notes,
  onSwitchBoard, onCreateBoard, onAddCard, onAddText, onGroupSection, onCreateSubboard,
  onPlaceExisting, onReviewBoard, onOpenGraph, onFitAll, onStepZoom,
}: WhiteboardChromeProps) {
  const wbCopy = useWorkspaceCopy().whiteboard;
  const [pickerOpen, setPickerOpen] = useState(false);
  const [boardMenuOpen, setBoardMenuOpen] = useState(false);
  const hasSelection = state.selectedItemIds.length > 0 || Boolean(state.selectedSectionId) || Boolean(state.selectedEdgeId);

  const zoomPct = Math.round(state.viewport.zoom * 100);
  const stepZoom = (delta: number) => {
    if (onStepZoom) {
      onStepZoom(delta);
      return;
    }
    dispatch({
      type: 'SET_VIEWPORT',
      viewport: { ...state.viewport, zoom: clampZoom(state.viewport.zoom + delta) },
      markDirty: true,
    });
  };

  return (
    <>
      <div className="wb-topbar" role="toolbar" aria-label="空间白板顶栏">
        <div className="wb-crumbs">
          <button
            type="button"
            className="wb-crumb-trigger"
            onClick={() => setBoardMenuOpen((v) => !v)}
            aria-expanded={boardMenuOpen}
          >
            <FolderKanban size={13} strokeWidth={1.75} />
            <span>{wbCopy.boardsBtn(boards.length)}</span>
          </button>
          {breadcrumbs.map((b, idx) => (
            <span key={b.id} className="wb-crumb-node">
              <ChevronRight size={12} strokeWidth={1.75} aria-hidden="true" />
              <button
                type="button"
                className={`wb-crumb-btn${idx === breadcrumbs.length - 1 ? ' is-current' : ''}`}
                title={b.title}
                onClick={() => idx < breadcrumbs.length - 1 && onSwitchBoard(b.id)}
              >
                {b.title}
              </button>
            </span>
          ))}
          <span className="wb-meta-dot num">
            {isVirtualPreview ? `· ${wbCopy.previewTag} ` : ''}
            {wbCopy.metaSummary(state.items.length, state.sections.length, saving)}
          </span>
        </div>

        <div className="wb-top-actions">
          {onOpenGraph && (
            <button type="button" className="btn btn-sm" onClick={onOpenGraph} title={wbCopy.knowledgeGraph}>
              <Sparkles size={12} strokeWidth={1.75} />
              <span>{wbCopy.knowledgeGraph}</span>
            </button>
          )}
          <button type="button" className="btn btn-sm" onClick={() => setPickerOpen((v) => !v)}>
            <Plus size={12} strokeWidth={1.75} />
            <span>{wbCopy.placeExisting}</span>
          </button>
          <button type="button" className="btn btn-sm btn-accent-solid" onClick={onReviewBoard}>
            <BrainCircuit size={12} strokeWidth={1.75} />
            <span>{wbCopy.reviewBoard}</span>
          </button>
        </div>
      </div>

      {boardMenuOpen && (
        <div className="wb-popover is-left" role="menu" aria-label={wbCopy.boardsHeading(boards.length)}>
          <div className="wb-popover-head">
            <span>{wbCopy.boardsHeading(boards.length)}</span>
            <button type="button" className="btn btn-sm" onClick={() => { setBoardMenuOpen(false); onCreateBoard(); }}>
              <Plus size={12} strokeWidth={1.75} /> {wbCopy.newBoard}
            </button>
          </div>
          <div className="wb-popover-list">
            {boards.length === 0 ? (
              <div className="wb-popover-empty">{wbCopy.emptyBoardsHint}</div>
            ) : (
              boards.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  className={`wb-popover-item${b.id === activeBoard?.id ? ' is-active' : ''}`}
                  onClick={() => { setBoardMenuOpen(false); onSwitchBoard(b.id); }}
                >
                  <span className="wb-popover-title">{b.title}</span>
                  <span className="wb-popover-meta num">{b.item_count}</span>
                </button>
              ))
            )}
          </div>
        </div>
      )}

      {pickerOpen && (
        <div className="wb-popover is-right" role="dialog" aria-label={wbCopy.reuseHeading}>
          <div className="wb-popover-head">
            <span>{wbCopy.reuseHeading}</span>
            <button type="button" className="wb-mini-close" onClick={() => setPickerOpen(false)}>{wbCopy.close}</button>
          </div>
          <div className="wb-popover-list">
            {notes.slice(0, 8).map((n) => (
              <button key={n.id} type="button" className="wb-popover-item" onClick={() => { onPlaceExisting('card', n.id, n.title); setPickerOpen(false); }}>
                <span className="wb-popover-title">{wbCopy.notePrefix} · {n.title}</span>
              </button>
            ))}
            {topics.filter((t) => !t.is_folder).slice(0, 8).map((t) => (
              <button key={t.id} type="button" className="wb-popover-item" onClick={() => { onPlaceExisting('topic', t.id, t.title); setPickerOpen(false); }}>
                <span className="wb-popover-title">{wbCopy.topicPrefix} · {t.title}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      {hasSelection && (
        <div className="wb-selection-bar" role="toolbar" aria-label="选中元素操作">
          <div className="wb-swatches" aria-label="7 色粉彩分类">
            {WHITEBOARD_SWATCHES.map((sw) => (
              <button
                key={sw.id}
                type="button"
                className={`wb-swatch is-color-${sw.id}`}
                title={sw.label}
                aria-label={`设为${sw.label}`}
                onClick={() => dispatch({ type: 'SET_SELECTED_COLOR', color: sw.id })}
              />
            ))}
          </div>
          {state.selectedItemIds.length >= 2 && (
            <div className="wb-align-group">
              <button type="button" className="wb-tool-btn" title="左对齐" aria-label="左对齐" onClick={() => dispatch({ type: 'ALIGN_SELECTED', op: 'left' })}><AlignStartVertical size={13} strokeWidth={1.75} /></button>
              <button type="button" className="wb-tool-btn" title="水平居中" aria-label="水平居中" onClick={() => dispatch({ type: 'ALIGN_SELECTED', op: 'center_x' })}><AlignCenterHorizontal size={13} strokeWidth={1.75} /></button>
              <button type="button" className="wb-tool-btn" title="顶对齐" aria-label="顶对齐" onClick={() => dispatch({ type: 'ALIGN_SELECTED', op: 'top' })}><AlignStartHorizontal size={13} strokeWidth={1.75} /></button>
              <button type="button" className="wb-tool-btn" title="水平均分" aria-label="水平均分" onClick={() => dispatch({ type: 'ALIGN_SELECTED', op: 'distribute_x' })}><AlignHorizontalDistributeCenter size={13} strokeWidth={1.75} /></button>
              <button type="button" className="wb-tool-btn" title="编为分组 (G)" aria-label="编为分组" onClick={onGroupSection}><Group size={13} strokeWidth={1.75} /></button>
            </div>
          )}
          <button type="button" className="wb-tool-btn is-danger" title="删除选中项 (Delete)" aria-label="删除选中项" onClick={() => dispatch({ type: 'DELETE_SELECTED' })}>
            <Trash2 size={13} strokeWidth={1.75} />
          </button>
        </div>
      )}

      <div className="wb-dock" role="toolbar" aria-label="白板创作工具栏">
        <button type="button" className={`wb-tool-btn${state.mode === 'idle' ? ' is-on' : ''}`} title="选择 / 平移 (V)" aria-label="选择工具" onClick={() => dispatch({ type: 'SET_MODE', mode: 'idle' })}><MousePointer2 size={14} strokeWidth={1.75} /></button>
        <button type="button" className="wb-tool-btn" title="新建原子卡 (N)" aria-label="新建原子卡" onClick={onAddCard}><StickyNote size={14} strokeWidth={1.75} /></button>
        <button type="button" className="wb-tool-btn" title="自由文本 (T)" aria-label="新建文本" onClick={onAddText}><Type size={14} strokeWidth={1.75} /></button>
        <button type="button" className={`wb-tool-btn${state.mode === 'connecting' ? ' is-on' : ''}`} title="连线模式 (C)" aria-label="连线工具" onClick={() => dispatch({ type: 'SET_MODE', mode: state.mode === 'connecting' ? 'idle' : 'connecting' })}><Link2 size={14} strokeWidth={1.75} /></button>
        <button type="button" className="wb-tool-btn" title="新建分组框 (G)" aria-label="新建分组" onClick={onGroupSection}><Group size={14} strokeWidth={1.75} /></button>
        <button type="button" className="wb-tool-btn" title="新建嵌套子白板 (W)" aria-label="新建子白板" onClick={onCreateSubboard}><FolderKanban size={14} strokeWidth={1.75} /></button>
        <span className="wb-dock-sep" aria-hidden="true" />
        <button type="button" className="wb-tool-btn" title="撤销 (⌘Z)" aria-label="撤销" disabled={state.undoStack.length === 0} onClick={() => dispatch({ type: 'UNDO' })}><Undo2 size={14} strokeWidth={1.75} /></button>
        <button type="button" className="wb-tool-btn" title="重做 (⇧⌘Z)" aria-label="重做" disabled={state.redoStack.length === 0} onClick={() => dispatch({ type: 'REDO' })}><Redo2 size={14} strokeWidth={1.75} /></button>
      </div>

      <div className="wb-minimap-wrap" aria-label="缩放与缩略图控制">
        <div className="wb-minimap" aria-hidden="true">
          {state.sections.map((s) => (
            <span key={s.id} className={`wb-mini-sec is-color-${s.color}`} style={{ left: `${Math.max(2, Math.min(82, (s.x + 200) / 22))}%`, top: `${Math.max(2, Math.min(76, (s.y + 200) / 14))}%` }} />
          ))}
          {state.items.slice(0, 60).map((it) => (
            <span key={it.id} className={`wb-mini-dot is-color-${it.color}`} style={{ left: `${Math.max(3, Math.min(92, (it.x + 200) / 22))}%`, top: `${Math.max(3, Math.min(88, (it.y + 200) / 14))}%` }} />
          ))}
        </div>
        <div className="wb-zoom-bar">
          <button type="button" className="wb-zoom-btn" aria-label="缩小白板" onClick={() => stepZoom(-0.15)}><Minus size={12} strokeWidth={1.75} /></button>
          <span className="wb-zoom-pct num">{zoomPct}%</span>
          <button type="button" className="wb-zoom-btn" aria-label="放大白板" onClick={() => stepZoom(0.15)}><Plus size={12} strokeWidth={1.75} /></button>
          <button type="button" className="wb-zoom-btn" title="适配全图 (⇧1)" aria-label="适配全图" onClick={onFitAll}><Maximize2 size={12} strokeWidth={1.75} /></button>
        </div>
      </div>
    </>
  );
}
