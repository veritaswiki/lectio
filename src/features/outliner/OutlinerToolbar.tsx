import { ChevronRight, Database, Eye, EyeOff, FileText, ListTree, MoreHorizontal, Play, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import type { OutlinerNode } from '../../../shared/types.ts';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
import { truncate } from '../../ui/Formatters.ts';
import { UiPopover, UiPopoverContent, UiPopoverTrigger } from '../../ui/Primitives.tsx';
import type { OutlinerSaveState, OutlinerViewMode } from './outlinerTypes.ts';

export interface OutlinerToolbarProps {
  docTitle: string;
  breadcrumb: readonly OutlinerNode[];
  zoomRootId: string | null;
  viewMode: OutlinerViewMode;
  hideViewModeToggle?: boolean;
  focusMode: boolean;
  saveState: OutlinerSaveState;
  isVirtualDoc?: boolean;
  attrCount: number;
  blockCount?: number;
  canUndo: boolean;
  canReviewBranch: boolean;
  onZoomTo: (nodeId: string | null) => void;
  onReviewBranch: () => void;
  onSyncAttrs: () => void;
  onViewModeChange: (mode: OutlinerViewMode) => void;
  onToggleFocusMode: () => void;
  onUndo: () => void;
}

export function OutlinerToolbar({
  docTitle,
  breadcrumb,
  zoomRootId,
  viewMode,
  hideViewModeToggle = false,
  focusMode,
  saveState,
  isVirtualDoc = false,
  attrCount,
  blockCount,
  canUndo,
  canReviewBranch,
  onZoomTo,
  onReviewBranch,
  onSyncAttrs,
  onViewModeChange,
  onToggleFocusMode,
  onUndo,
}: OutlinerToolbarProps) {
  const olCopy = useWorkspaceCopy().outliner;
  const [menuOpen, setMenuOpen] = useState(false);
  const showTransientSave = saveState === 'saving' || saveState === 'error';
  const statusLabel =
    saveState === 'saving'
      ? olCopy.stateSaving
      : saveState === 'dirty'
        ? olCopy.stateDirty
        : saveState === 'error'
          ? olCopy.stateError
          : isVirtualDoc
            ? olCopy.stateDraft
            : olCopy.stateSynced;

  return (
    <div className={`ol-toolbar${zoomRootId !== null ? ' is-zoomed' : ''}`}>
      {zoomRootId !== null && (
        <nav className="ol-breadcrumb" aria-label={olCopy.title}>
          <button
            type="button"
            className="ol-crumb-btn"
            onClick={() => onZoomTo(null)}
          >
            {truncate(docTitle, 28)}
          </button>
          {breadcrumb.map((crumb) => (
            <span key={crumb.id} className="ol-crumb-seg">
              <ChevronRight size={12} strokeWidth={1.75} aria-hidden="true" />
              <button
                type="button"
                className={`ol-crumb-btn${crumb.id === zoomRootId ? ' is-current' : ''}`}
                onClick={() => onZoomTo(crumb.id)}
              >
                {truncate(crumb.text || '…', 22)}
              </button>
            </span>
          ))}
        </nav>
      )}

      <div className="ol-toolbar-actions">
        {zoomRootId !== null && canReviewBranch && (
          <button
            type="button"
            className="btn btn-sm btn-accent-solid"
            onClick={onReviewBranch}
          >
            <Play size={12} strokeWidth={1.9} />
            <span>{olCopy.reviewBranch}</span>
          </button>
        )}

        {showTransientSave && (
          <span className={`ol-save-state mono state-${saveState}`}>
            {statusLabel}
          </span>
        )}

        <UiPopover open={menuOpen} onOpenChange={setMenuOpen}>
          <UiPopoverTrigger
            className="icon-btn ol-overflow-btn"
            title={olCopy.title}
            aria-label={olCopy.title}
          >
            <MoreHorizontal size={15} strokeWidth={1.75} />
          </UiPopoverTrigger>
          <UiPopoverContent align="end" sideOffset={6} className="ol-overflow-menu">
            <div className="ol-overflow-meta mono">
              <span className={`state-${saveState}`}>{statusLabel}</span>
              {typeof blockCount === 'number' && (
                <span className="tabular-nums">{olCopy.footerBlocks(blockCount)}</span>
              )}
            </div>

            {!hideViewModeToggle && (
              <button
                type="button"
                className="ol-overflow-item"
                onClick={() => {
                  onViewModeChange(viewMode === 'outliner' ? 'prose' : 'outliner');
                  setMenuOpen(false);
                }}
              >
                {viewMode === 'outliner' ? (
                  <FileText size={13} strokeWidth={1.75} />
                ) : (
                  <ListTree size={13} strokeWidth={1.75} />
                )}
                <span>{viewMode === 'outliner' ? olCopy.modeProse : olCopy.modeOutliner}</span>
                <kbd className="mono ol-overflow-kbd">⌘K</kbd>
              </button>
            )}

            <button
              type="button"
              className={`ol-overflow-item${focusMode ? ' is-active' : ''}`}
              aria-pressed={focusMode}
              onClick={() => {
                onToggleFocusMode();
                setMenuOpen(false);
              }}
            >
              {focusMode ? <EyeOff size={13} strokeWidth={1.75} /> : <Eye size={13} strokeWidth={1.75} />}
              <span>Focus Mode</span>
            </button>

            {canUndo && (
              <button
                type="button"
                className="ol-overflow-item"
                onClick={() => {
                  onUndo();
                  setMenuOpen(false);
                }}
              >
                <RotateCcw size={13} strokeWidth={1.75} />
                <span>Undo</span>
              </button>
            )}

            {attrCount > 0 && (
              <button
                type="button"
                className="ol-overflow-item"
                onClick={() => {
                  onSyncAttrs();
                  setMenuOpen(false);
                }}
              >
                <Database size={13} strokeWidth={1.75} />
                <span className="num">{olCopy.syncAttrs(attrCount)}</span>
              </button>
            )}
          </UiPopoverContent>
        </UiPopover>
      </div>
    </div>
  );
}
