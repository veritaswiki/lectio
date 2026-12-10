import { ChevronRight, Database, Eye, EyeOff, Play, RotateCcw } from 'lucide-react';
import type { OutlinerNode } from '../../../shared/types.ts';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
import { truncate } from '../../ui/Formatters.ts';
import { UiSegmentedControl } from '../../ui/Primitives.tsx';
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
  const viewModeOptions: ReadonlyArray<{ value: OutlinerViewMode; label: string }> = [
    { value: 'outliner', label: olCopy.modeOutliner },
    { value: 'prose', label: olCopy.modeProse },
  ];
  return (
    <div className="ol-toolbar">
      <nav className="ol-breadcrumb" aria-label={olCopy.title}>
        <button
          type="button"
          className={`ol-crumb-btn${zoomRootId === null ? ' is-current' : ''}`}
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

        {attrCount > 0 && (
          <button
            type="button"
            className="btn btn-sm"
            onClick={onSyncAttrs}
          >
            <Database size={12} strokeWidth={1.75} />
            <span className="num">{olCopy.syncAttrs(attrCount)}</span>
          </button>
        )}

        {!hideViewModeToggle && (
          <UiSegmentedControl<OutlinerViewMode>
            value={viewMode}
            onValueChange={onViewModeChange}
            aria-label={olCopy.modeOutliner}
            size="sm"
            options={viewModeOptions}
          />
        )}

        <button
          type="button"
          className={`icon-btn${focusMode ? ' is-on' : ''}`}
          title="Focus Mode"
          aria-label="Focus Mode"
          aria-pressed={focusMode}
          onClick={onToggleFocusMode}
        >
          {focusMode ? <EyeOff size={14} strokeWidth={1.75} /> : <Eye size={14} strokeWidth={1.75} />}
        </button>

        {canUndo && (
          <button
            type="button"
            className="icon-btn"
            title="Undo"
            aria-label="Undo"
            onClick={onUndo}
          >
            <RotateCcw size={14} strokeWidth={1.75} />
          </button>
        )}

        <span className={`ol-save-state mono state-${saveState}`}>
          {saveState === 'saving'
            ? olCopy.stateSaving
            : saveState === 'dirty'
              ? olCopy.stateDirty
              : saveState === 'error'
                ? olCopy.stateError
                : isVirtualDoc
                  ? olCopy.stateDraft
                  : olCopy.stateSynced}
        </span>
      </div>
    </div>
  );
}
