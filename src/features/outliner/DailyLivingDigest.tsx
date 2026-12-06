import { BookOpen, ChevronDown, ChevronRight, FileText, Highlighter, Layers } from 'lucide-react';
import { useMemo, useState } from 'react';
import { aggregateLivingDailyStream } from '../../../shared/dailyStream.ts';
import type { AtomicNote, Card, Extract, Topic } from '../../../shared/types.ts';
import { truncate } from '../../ui/Formatters.ts';

export interface DailyLivingDigestProps {
  isoDate: string;
  excludeNoteId: string;
  extracts: readonly Extract[];
  notes: readonly AtomicNote[];
  cards: readonly Card[];
  topics: readonly Topic[];
  onOpenTopic?: (topicId: string) => void;
  onOpenNote?: (noteId: string) => void;
}

/**
 * Living Daily Stream read-only digest panel (Invariant I3 compliant).
 * Automatically surfaces today's real reading highlights, atomic notes, and cloze cards
 * without mutating SQLite or injecting synthetic items into FSRS queues.
 */
export function DailyLivingDigest({
  isoDate,
  excludeNoteId,
  extracts,
  notes,
  cards,
  topics,
  onOpenTopic,
  onOpenNote,
}: DailyLivingDigestProps) {
  const [expanded, setExpanded] = useState(true);
  const digest = useMemo(
    () =>
      aggregateLivingDailyStream({
        isoDate,
        extracts,
        notes,
        cards,
        topics,
        excludeNoteId,
      }),
    [cards, excludeNoteId, extracts, isoDate, notes, topics],
  );

  return (
    <section
      className="daily-living-digest"
      data-daily-digest-date={isoDate}
      aria-label="当日精读与制卡自动聚合"
    >
      <button
        type="button"
        className="daily-digest-head"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <span className="daily-digest-title">
          {expanded ? <ChevronDown size={13} strokeWidth={1.8} /> : <ChevronRight size={13} strokeWidth={1.8} />}
          <span>当日学习流（只读聚合）</span>
        </span>
        <span className="daily-digest-counts mono tabular-nums">
          {digest.extracts.length} 摘录 · {digest.notes.length} 笔记 · {digest.cards.length} 卡片
        </span>
      </button>

      {expanded && (
        <div className="daily-digest-body">
          {digest.totalCount === 0 ? (
            <p className="daily-digest-empty">
              当日暂无精读摘录、原子笔记或新制闪卡。阅读划词或蒸馏笔记后会自动汇总至此。
            </p>
          ) : (
            <div className="daily-digest-grid">
              {digest.extracts.length > 0 && (
                <div className="daily-digest-group" data-digest-group="extracts">
                  <div className="daily-digest-group-head">
                    <Highlighter size={12} strokeWidth={1.8} />
                    <span>高亮摘录</span>
                    <span className="mono tabular-nums">{digest.extracts.length}</span>
                  </div>
                  <ul className="daily-digest-list">
                    {digest.extracts.slice(0, 6).map((item) => (
                      <li key={item.id} className="daily-digest-item">
                        <button
                          type="button"
                          className="daily-digest-link"
                          onClick={() => onOpenTopic?.(item.topicId)}
                        >
                          <span className="daily-digest-text">{truncate(item.text, 96)}</span>
                          <span className="daily-digest-source">
                            <BookOpen size={11} strokeWidth={1.75} />
                            <span>{truncate(item.topicTitle, 28)}</span>
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {digest.notes.length > 0 && (
                <div className="daily-digest-group" data-digest-group="notes">
                  <div className="daily-digest-group-head">
                    <FileText size={12} strokeWidth={1.8} />
                    <span>原子笔记</span>
                    <span className="mono tabular-nums">{digest.notes.length}</span>
                  </div>
                  <ul className="daily-digest-list">
                    {digest.notes.slice(0, 6).map((item) => (
                      <li key={item.id} className="daily-digest-item">
                        <button
                          type="button"
                          className="daily-digest-link"
                          onClick={() => onOpenNote?.(item.id)}
                        >
                          <span className="daily-digest-text">{truncate(item.title, 48)}</span>
                          {item.preview.length > 0 && (
                            <span className="daily-digest-sub">{truncate(item.preview, 80)}</span>
                          )}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {digest.cards.length > 0 && (
                <div className="daily-digest-group" data-digest-group="cards">
                  <div className="daily-digest-group-head">
                    <Layers size={12} strokeWidth={1.8} />
                    <span>挖空与复习卡</span>
                    <span className="mono tabular-nums">{digest.cards.length}</span>
                  </div>
                  <ul className="daily-digest-list">
                    {digest.cards.slice(0, 6).map((item) => (
                      <li key={item.id} className="daily-digest-item">
                        <button
                          type="button"
                          className="daily-digest-link"
                          onClick={() => {
                            if (item.topicId) onOpenTopic?.(item.topicId);
                            else if (item.noteId) onOpenNote?.(item.noteId);
                          }}
                        >
                          <span className="daily-digest-text">{truncate(item.frontPreview, 96)}</span>
                          <span className="daily-digest-source">{truncate(item.deckName, 28)}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
