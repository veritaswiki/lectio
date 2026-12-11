import { BookOpen, ChevronDown, ChevronRight, FileText, Highlighter, Layers } from 'lucide-react';
import { useMemo, useState } from 'react';
import { aggregateLivingDailyStream } from '../../../shared/dailyStream.ts';
import type { AtomicNote, Card, Extract, Topic } from '../../../shared/types.ts';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
import { truncate } from '../../ui/Formatters.ts';

export interface DailyLivingDigestProps {
  isoDate: string;
  excludeNoteId: string;
  extracts: readonly Extract[];
  notes: readonly AtomicNote[];
  cards: readonly Card[];
  topics: readonly Topic[];
  defaultOpen?: boolean;
  onOpenTopic?: (topicId: string) => void;
  onOpenNote?: (noteId: string) => void;
}

export function DailyLivingDigest({
  isoDate,
  excludeNoteId,
  extracts,
  notes,
  cards,
  topics,
  defaultOpen = false,
  onOpenTopic,
  onOpenNote,
}: DailyLivingDigestProps) {
  const olCopy = useWorkspaceCopy().outliner;
  const [expanded, setExpanded] = useState(defaultOpen);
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
      aria-label={olCopy.digestTitle}
    >
      <button
        type="button"
        className="daily-digest-head"
        title={olCopy.digestTitle}
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        <span className="daily-digest-title">
          {expanded ? <ChevronDown size={13} strokeWidth={1.8} /> : <ChevronRight size={13} strokeWidth={1.8} />}
          <span>{olCopy.digestTitle}</span>
          <span className="daily-digest-subtag">{olCopy.digestReadOnly}</span>
        </span>
        <span className="daily-digest-counts mono tabular-nums">
          {olCopy.digestCounts(digest.extracts.length, digest.notes.length, digest.cards.length)}
        </span>
      </button>

      <div className="daily-digest-body" hidden={!expanded}>
          {digest.totalCount === 0 ? (
            <p className="daily-digest-empty">{olCopy.digestEmpty}</p>
          ) : (
            <div className="daily-digest-grid">
              {digest.extracts.length > 0 && (
                <div className="daily-digest-group" data-digest-group="extracts">
                  <div className="daily-digest-group-head">
                    <Highlighter size={12} strokeWidth={1.8} />
                    <span>{olCopy.digestExtracts}</span>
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
                    <span>{olCopy.digestNotes}</span>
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
                    <span>{olCopy.digestCards}</span>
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
    </section>
  );
}
