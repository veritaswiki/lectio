import { BookOpen } from 'lucide-react';
import type { CSSProperties, RefObject } from 'react';
import type { Topic } from '../../../shared/types.ts';
import { EmptyState } from '../../ui/Skeleton.tsx';
import type { ScrollProgressState } from './useReadingScroll.ts';

export interface ReadingEmptyStateProps {
  onOpenLibrary?: () => void;
  onOpenQuickCapture?: () => void;
}

export function ReadingEmptyState({
  onOpenLibrary,
  onOpenQuickCapture,
}: ReadingEmptyStateProps) {
  return (
    <div className="read-empty">
      <div className="read-empty-card">
        <EmptyState
          icon={<BookOpen size={20} strokeWidth={1.75} />}
          title="还没有选中的阅读文档"
          description="点击左上角「资料库 (⌘\)」挑选一篇文档，或直接快速入库导入 Markdown、网页文章与书籍。"
          actions={
            onOpenLibrary || onOpenQuickCapture ? (
              <div className="read-empty-actions">
                {onOpenLibrary && (
                  <button type="button" className="btn btn-accent-solid" onClick={onOpenLibrary}>
                    打开资料库 (⌘\)
                  </button>
                )}
                {onOpenQuickCapture && (
                  <button type="button" className="btn" onClick={onOpenQuickCapture}>
                    + 快速入库
                  </button>
                )}
              </div>
            ) : undefined
          }
        />
      </div>
    </div>
  );
}

export interface ReadingProgressTrackProps {
  topic: Topic;
  blockCount: number;
  scrollState: ScrollProgressState;
  progressFillRef: RefObject<HTMLDivElement | null>;
  onScrubProgress: (clientX: number, rect: DOMRect) => void;
  onJumpToBlock: (blockIndex: number) => void;
}

export function ReadingProgressTrack({
  topic,
  blockCount,
  scrollState,
  progressFillRef,
  onScrubProgress,
  onJumpToBlock,
}: ReadingProgressTrackProps) {
  const readOffsetRatio =
    blockCount > 0 ? Math.min(1, ((topic.read_offset ?? 0) + 1) / blockCount) : 0;

  return (
    <div
      className={`progress-track${scrollState.scrollable ? ' is-scrollable' : ''}`}
      role="progressbar"
      aria-label="文档阅读进度"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={scrollState.scrollable ? scrollState.percent : 100}
      title={
        scrollState.scrollable
          ? `当前阅读进度 ${scrollState.percent}% · 点击进度条平滑跳转`
          : '当前文档完整可见'
      }
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('.progress-bookmark')) return;
        if (!scrollState.scrollable) return;
        onScrubProgress(e.clientX, e.currentTarget.getBoundingClientRect());
      }}
    >
      <div
        ref={progressFillRef}
        className="progress-fill"
        style={
          {
            '--progress': String(scrollState.scrollable ? scrollState.ratio : 0),
          } as CSSProperties
        }
      />
      {(topic.read_offset ?? 0) > 0 && (
        <button
          type="button"
          className="progress-bookmark"
          style={{ '--pct': `${(readOffsetRatio * 100).toFixed(1)}%` } as CSSProperties}
          title={`阅读断点：第 ${(topic.read_offset ?? 0) + 1} 段`}
          aria-label={`跳回阅读断点：第 ${(topic.read_offset ?? 0) + 1} 段`}
          onClick={() => onJumpToBlock(topic.read_offset ?? 0)}
        />
      )}
    </div>
  );
}
