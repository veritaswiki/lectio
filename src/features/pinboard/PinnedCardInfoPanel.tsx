import { ArrowUpRight, CalendarDays, LayoutGrid, Link2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { AtomicNote, Extract, Topic, WhiteboardRefSummary } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { fmtAgo } from '../../ui/Formatters.ts';
import type { PinnedCardEntry } from './pinboardTypes.ts';

export interface PinnedCardInfoPanelProps {
  entry: PinnedCardEntry;
  note?: AtomicNote;
  extract?: Extract;
  topic?: Topic;
  sourceTopic?: Topic;
  dailyBusy: boolean;
  onClose: () => void;
  onOpenTopic: (topicId: string) => void;
  onOpenNote: (noteId: string) => void;
  onOpenWhiteboard?: (boardId: string) => void;
  onPinDailyNote: () => void;
}

export function PinnedCardInfoPanel({
  entry,
  note,
  extract,
  topic,
  sourceTopic,
  dailyBusy,
  onClose,
  onOpenTopic,
  onOpenNote,
  onOpenWhiteboard,
  onPinDailyNote,
}: PinnedCardInfoPanelProps) {
  const [refBoards, setRefBoards] = useState<WhiteboardRefSummary[]>([]);
  useEffect(() => {
    let cancelled = false;
    const refKind = entry.kind === 'note' ? 'card' : entry.kind;
    api.listWhiteboardsForRef(refKind, entry.id)
      .then((res) => { if (!cancelled) setRefBoards(res.boards); })
      .catch(() => { if (!cancelled) setRefBoards([]); });
    return () => { cancelled = true; };
  }, [entry.id, entry.kind]);
  const kindLabel =
    entry.kind === 'note' ? '原子笔记' : entry.kind === 'extract' ? '摘录卡片' : '阅读文档';
  const updatedAt = note?.updated_at ?? extract?.created_at ?? topic?.updated_at ?? entry.pinnedAt;
  const linksIn = note?.links_in ?? topic?.links_in ?? [];
  const linksOut = note?.links_out ?? [];
  const rawTags = note?.tags ?? '';
  const tags = rawTags
    .split(/[,，\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  return (
    <aside className="pin-info-panel" aria-label="卡片信息与双链反链">
      <div className="pin-info-head">
        <span className="pin-info-heading">卡片信息</span>
        <button
          type="button"
          className="pin-icon-btn"
          aria-label="收起卡片信息"
          onClick={onClose}
        >
          <X size={13} strokeWidth={1.75} />
        </button>
      </div>

      <div className="pin-info-meta num">
        <span>{kindLabel}</span>
        <span>·</span>
        <span>更新于 {fmtAgo(updatedAt)}</span>
        {note && (
          <>
            <span>·</span>
            <span>{note.revision_count} 次修订</span>
            <span>·</span>
            <span>{note.generated_card_count} 卡</span>
          </>
        )}
        {topic && (
          <>
            <span>·</span>
            <span>{topic.extract_count} 摘录</span>
            <span>·</span>
            <span>{topic.card_count} 卡</span>
          </>
        )}
      </div>

      {tags.length > 0 && (
        <div className="pin-info-row">
          <span className="pin-info-label">标签</span>
          <span className="pin-info-value">{tags.join(' · ')}</span>
        </div>
      )}

      {sourceTopic && (
        <div className="pin-info-row">
          <span className="pin-info-label">来源文档</span>
          <button
            type="button"
            className="pin-link-btn"
            onClick={() => onOpenTopic(sourceTopic.id)}
          >
            <span className="pin-link-text">{sourceTopic.title}</span>
            <ArrowUpRight size={12} strokeWidth={1.75} />
          </button>
        </div>
      )}

      <div className="pin-info-section">
        <div className="pin-info-label num">
          <Link2 size={11} strokeWidth={1.75} /> 反链引用 ({linksIn.length})
        </div>
        {linksIn.length === 0 ? (
          <div className="pin-info-empty">暂无反向双链引用</div>
        ) : (
          <div className="pin-info-links">
            {linksIn.slice(0, 6).map((lnk) => (
              <button
                key={`${lnk.src_type}:${lnk.src_id}`}
                type="button"
                className="pin-link-btn"
                onClick={() =>
                  lnk.src_type === 'note' ? onOpenNote(lnk.src_id) : onOpenTopic(lnk.src_id)
                }
              >
                <span className="pin-link-text">{lnk.src_title}</span>
                <ArrowUpRight size={12} strokeWidth={1.75} />
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="pin-info-section">
        <div className="pin-info-label num">
          <Link2 size={11} strokeWidth={1.75} /> 双向出链 ({linksOut.length})
        </div>
        {linksOut.length === 0 ? (
          <div className="pin-info-empty">正文使用 [[标题]] 建立双链</div>
        ) : (
          <div className="pin-info-links">
            {linksOut.slice(0, 6).map((lnk, idx) => (
              <button
                key={`${lnk.dst_title}-${idx}`}
                type="button"
                className="pin-link-btn"
                disabled={!lnk.dst_id}
                onClick={() => {
                  if (!lnk.dst_id) return;
                  if (lnk.dst_type === 'note') onOpenNote(lnk.dst_id);
                  else onOpenTopic(lnk.dst_id);
                }}
              >
                <span className="pin-link-text">{lnk.dst_title}</span>
                {lnk.dst_id && <ArrowUpRight size={12} strokeWidth={1.75} />}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="pin-info-section">
        <div className="pin-info-label num">
          <LayoutGrid size={11} strokeWidth={1.75} />
          <span>所在白板 ({refBoards.length})</span>
        </div>
        {refBoards.length === 0 ? (
          <div className="pin-info-empty">尚未放入空间白板</div>
        ) : (
          <div className="pin-info-links">
            {refBoards.map((b) => (
              <button
                key={b.board_id}
                type="button"
                className="pin-link-btn"
                onClick={() => onOpenWhiteboard?.(b.board_id)}
              >
                <span className="pin-link-text">{b.board_title}</span>
                <ArrowUpRight size={11} strokeWidth={1.75} />
              </button>
            ))}
          </div>
        )}
      </div>

      {!note?.title.startsWith('每日日记') && (
        <div className="pin-info-foot">
          <button
            type="button"
            className="pin-quiet-btn"
            disabled={dailyBusy}
            onClick={onPinDailyNote}
          >
            <CalendarDays size={12} strokeWidth={1.75} />
            <span>{dailyBusy ? '打开中…' : '置顶今日日记'}</span>
          </button>
        </div>
      )}
    </aside>
  );
}
