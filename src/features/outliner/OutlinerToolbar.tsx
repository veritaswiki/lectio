import { ChevronRight, Database, Eye, EyeOff, Play, RotateCcw } from 'lucide-react';
import type { OutlinerNode } from '../../../shared/types.ts';
import { truncate } from '../../ui/Formatters.ts';
import { UiSegmentedControl } from '../../ui/Primitives.tsx';
import type { OutlinerSaveState, OutlinerViewMode } from './outlinerTypes.ts';

const VIEW_MODE_OPTIONS: ReadonlyArray<{ value: OutlinerViewMode; label: string }> = [
  { value: 'outliner', label: '大纲' },
  { value: 'prose', label: '长文' },
];

export interface OutlinerToolbarProps {
  docTitle: string;
  breadcrumb: readonly OutlinerNode[];
  zoomRootId: string | null;
  viewMode: OutlinerViewMode;
  hideViewModeToggle?: boolean;
  focusMode: boolean;
  saveState: OutlinerSaveState;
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
  return (
    <div className="ol-toolbar">
      <nav className="ol-breadcrumb" aria-label="大纲缩放路径">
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
              {truncate(crumb.text || '未命名节点', 22)}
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
            <span>复习此分支</span>
          </button>
        )}

        {attrCount > 0 && (
          <button
            type="button"
            className="btn btn-sm"
            title="将检测到的 Key:: Val 属性同步到标签库"
            onClick={onSyncAttrs}
          >
            <Database size={12} strokeWidth={1.75} />
            <span className="num">同步 {attrCount} 属性</span>
          </button>
        )}

        {!hideViewModeToggle && (
          <UiSegmentedControl<OutlinerViewMode>
            value={viewMode}
            onValueChange={onViewModeChange}
            aria-label="切换大纲或长文模式"
            size="sm"
            options={VIEW_MODE_OPTIONS}
          />
        )}

        <button
          type="button"
          className={`icon-btn${focusMode ? ' is-on' : ''}`}
          title={focusMode ? '关闭专注聚焦 (Focus Mode)' : '开启专注聚焦 (Focus Mode)'}
          aria-label="切换专注模式"
          aria-pressed={focusMode}
          onClick={onToggleFocusMode}
        >
          {focusMode ? <EyeOff size={14} strokeWidth={1.75} /> : <Eye size={14} strokeWidth={1.75} />}
        </button>

        {canUndo && (
          <button
            type="button"
            className="icon-btn"
            title="撤销大纲修改"
            aria-label="撤销大纲修改"
            onClick={onUndo}
          >
            <RotateCcw size={14} strokeWidth={1.75} />
          </button>
        )}

        <span className={`ol-save-state mono state-${saveState}`}>
          {saveState === 'saving'
            ? '保存中…'
            : saveState === 'dirty'
              ? '未保存'
              : saveState === 'error'
                ? '保存失败'
                : '已同步'}
        </span>
      </div>
    </div>
  );
}
