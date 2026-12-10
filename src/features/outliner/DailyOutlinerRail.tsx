import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Search } from 'lucide-react';
import { useState } from 'react';
import type { AtomicNote, OutlinerNode } from '../../../shared/types.ts';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
import { truncate } from '../../ui/Formatters.ts';
import { extractIsoDateFromTitle, stepIsoDate } from './dailyOutlinerHelpers.ts';

export interface DailyOutlinerRailProps {
  selectedDate: string;
  todayIso: string;
  activeDocId: string | null;
  recentDailyNotes: readonly AtomicNote[];
  searchQuery: string;
  searchHits: readonly OutlinerNode[];
  searching: boolean;
  onSelectDate: (isoDate: string) => void;
  onSearchChange: (query: string) => void;
  onOpenSearchHit: (hit: OutlinerNode) => void;
  onPinNote?: (noteId: string, label: string) => void;
}

export function DailyOutlinerRail({
  selectedDate,
  todayIso,
  activeDocId,
  recentDailyNotes,
  searchQuery,
  searchHits,
  searching,
  onSelectDate,
  onSearchChange,
  onOpenSearchHit,
  onPinNote,
}: DailyOutlinerRailProps) {
  const olCopy = useWorkspaceCopy().outliner;
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const isViewingToday = selectedDate === todayIso;

  const selectAndCloseMobile = (iso: string) => {
    setMobileRailOpen(false);
    onSelectDate(iso);
  };

  return (
    <>
      <div className="daily-mobile-rail-bar">
        <button
          type="button"
          className="daily-mobile-rail-toggle"
          aria-expanded={mobileRailOpen}
          onClick={() => setMobileRailOpen((v) => !v)}
        >
          <CalendarDays size={14} strokeWidth={1.8} />
          <span className="mono tabular-nums">{selectedDate}</span>
          <span className="daily-mobile-rail-hint">
            {mobileRailOpen ? olCopy.mobileTimelineHide : olCopy.mobileTimeline}
          </span>
          {mobileRailOpen ? <ChevronUp size={14} strokeWidth={1.8} /> : <ChevronDown size={14} strokeWidth={1.8} />}
        </button>
        <button type="button" className="btn btn-sm" onClick={() => selectAndCloseMobile(todayIso)}>
          <span>{olCopy.today}</span>
        </button>
      </div>

      <aside className={`daily-rail${mobileRailOpen ? ' is-mobile-open' : ''}`} aria-label={olCopy.title}>
        <div className="daily-rail-head">
          <div className="daily-rail-title">
            <CalendarDays size={15} strokeWidth={1.75} />
            <h2>{olCopy.title}</h2>
          </div>
          {!isViewingToday && (
            <button type="button" className="btn btn-sm" onClick={() => onSelectDate(todayIso)}>
              <span>{olCopy.today}</span>
            </button>
          )}
        </div>

        <div className="daily-date-nav" role="group" aria-label={olCopy.title}>
          <button
            type="button"
            className="daily-date-step"
            aria-label={olCopy.prevDayAria}
            title={olCopy.prevDayAria}
            onClick={() => onSelectDate(stepIsoDate(selectedDate, -1))}
          >
            <ChevronLeft size={14} strokeWidth={1.8} />
          </button>
          <button
            type="button"
            className="daily-date-label mono tabular-nums"
            title={olCopy.jumpTodayTitle}
            onClick={() => onSelectDate(todayIso)}
          >
            {isViewingToday ? `${olCopy.today} · ${selectedDate}` : selectedDate}
          </button>
          <button
            type="button"
            className="daily-date-step"
            aria-label={olCopy.nextDayAria}
            title={olCopy.nextDayAria}
            onClick={() => onSelectDate(stepIsoDate(selectedDate, 1))}
          >
            <ChevronRight size={14} strokeWidth={1.8} />
          </button>
        </div>

        <div className="daily-search-box">
          <Search size={13} strokeWidth={1.75} aria-hidden="true" />
          <input
            type="search"
            className="daily-search-in"
            value={searchQuery}
            placeholder={olCopy.searchPlaceholder}
            aria-label={olCopy.searchAria}
            onChange={(e) => onSearchChange(e.target.value)}
          />
        </div>

        {searchQuery.trim().length > 0 ? (
          <div className="daily-list" role="list" aria-label={olCopy.searchAria}>
            {searching ? (
              <div className="daily-empty">{olCopy.searching}</div>
            ) : searchHits.length === 0 ? (
              <div className="daily-empty">{olCopy.noHits}</div>
            ) : (
              searchHits.map((hit) => (
                <button
                  key={hit.id}
                  type="button"
                  className="daily-item"
                  onClick={(e) => {
                    if (e.shiftKey && onPinNote) {
                      onPinNote(hit.doc_id, truncate(hit.text, 24));
                      return;
                    }
                    onOpenSearchHit(hit);
                  }}
                >
                  <span className="daily-item-title">{truncate(hit.text || '…', 48)}</span>
                  <span className="daily-item-meta mono">{hit.doc_id.slice(-6)}</span>
                </button>
              ))
            )}
          </div>
        ) : (
          <div className="daily-list" role="list" aria-label={olCopy.title}>
            {recentDailyNotes.length === 0 ? (
              <div className="daily-empty">{olCopy.noHistory}</div>
            ) : (
              recentDailyNotes.map((note) => (
                <button
                  key={note.id}
                  type="button"
                  className={`daily-item${activeDocId === note.id ? ' is-active' : ''}`}
                  onClick={(e) => {
                    if (e.shiftKey && onPinNote) {
                      onPinNote(note.id, note.title);
                      return;
                    }
                    selectAndCloseMobile(extractIsoDateFromTitle(note.title, selectedDate));
                  }}
                >
                  <span className="daily-item-title">{note.title}</span>
                  {note.generated_card_count > 0 && (
                    <span className="daily-item-meta mono tabular-nums">{note.generated_card_count}</span>
                  )}
                </button>
              ))
            )}
          </div>
        )}
      </aside>
    </>
  );
}
