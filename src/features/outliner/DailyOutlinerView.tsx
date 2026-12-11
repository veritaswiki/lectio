import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Pin, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { parseMarkdownToOutliner } from '../../../shared/outliner.ts';
import type {
  AtomicNote,
  Card,
  DailyBundlePayload,
  DocReferencesResult,
  Extract,
  OutlinerNode,
  Topic,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import type { ReviewScope } from '../../app/workspaceTypes.ts';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
import { errorMessage, truncate } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import { usePinboard } from '../pinboard/PinboardContext.tsx';
import { DailyLivingDigest } from './DailyLivingDigest.tsx';
import { DocReferencesSection } from './DocReferencesSection.tsx';
import { isOutlinerAuthError, isOutlinerFeatureEnabled } from './outlinerTypes.ts';
import { OutlinerWorkspace } from './OutlinerWorkspace.tsx';

export interface DailyOutlinerViewProps {
  guestPreview?: boolean;
  notes: readonly AtomicNote[];
  extracts?: readonly Extract[];
  topics: readonly Topic[];
  cards: readonly Card[];
  onOpenTopic?: (topicId: string) => void;
  onOpenNote?: (noteId: string) => void;
  onStartScopedReview: (scope: ReviewScope) => void;
  onOpenWhiteboard?: (boardId: string) => void;
  onRefreshSnapshot: () => Promise<unknown>;
  toast: ToastFn;
}

const MAX_STREAM_DAYS = 7;

function formatIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function stepIsoDate(isoDate: string, deltaDays: number): string {
  const parts = isoDate.split('-').map(Number);
  const d = new Date(parts[0] ?? 2026, (parts[1] ?? 1) - 1, parts[2] ?? 1);
  d.setDate(d.getDate() + deltaDays);
  return formatIsoDate(d);
}

function extractIsoDateFromTitle(title: string, fallback: string): string {
  const m = /(\d{4}-\d{2}-\d{2})/.exec(title);
  return m ? m[1]! : fallback;
}

interface DailyStreamEntry {
  isoDate: string;
  docId: string;
  title: string;
  markdown: string;
  isVirtual: boolean;
  note: AtomicNote | null;
  initialNodes?: OutlinerNode[];
  initialRefCounts?: Record<string, number>;
  initialReferences?: DocReferencesResult;
  dailyStream?: DailyBundlePayload['daily_stream'];
  skipInitialFetch: boolean;
}

function entryFromBundle(bundle: DailyBundlePayload, titlePrefix: string): DailyStreamEntry {
  const title = bundle.note ? bundle.note.title : `${titlePrefix} · ${bundle.iso_date}`;
  const docId = bundle.note ? bundle.note.id : `virtual_daily_${bundle.iso_date}`;
  return {
    isoDate: bundle.iso_date,
    docId,
    title,
    markdown: bundle.note ? bundle.note.body : bundle.virtual_markdown,
    isVirtual: bundle.is_virtual,
    note: bundle.note,
    initialNodes: bundle.outliner_nodes,
    initialRefCounts: bundle.ref_counts,
    initialReferences: bundle.references,
    dailyStream: bundle.daily_stream,
    skipInitialFetch: true,
  };
}

function buildVirtualDailyEntry(isoDate: string, titlePrefix: string): DailyStreamEntry {
  const fallbackTitle = `${titlePrefix} · ${isoDate}`;
  const fallbackId = `virtual_daily_${isoDate}`;
  const fallbackMd = '- 今日重点\n- 阅读与摘录\n- 随手记';
  return {
    isoDate,
    docId: fallbackId,
    title: fallbackTitle,
    markdown: fallbackMd,
    isVirtual: true,
    note: null,
    initialNodes: parseMarkdownToOutliner(fallbackId, fallbackMd),
    initialRefCounts: {},
    initialReferences: { doc_id: fallbackId, doc_title: fallbackTitle, linked: [], unlinked: [] },
    skipInitialFetch: true,
  };
}

export function DailyOutlinerView({
  guestPreview = false,
  notes,
  extracts = [],
  topics,
  cards,
  onOpenTopic,
  onOpenNote,
  onStartScopedReview,
  onOpenWhiteboard,
  onRefreshSnapshot,
  toast,
}: DailyOutlinerViewProps) {
  const olCopy = useWorkspaceCopy().outliner;
  const pinboard = usePinboard();
  const enabled = isOutlinerFeatureEnabled();
  const isGuestMode =
    guestPreview ||
    topics.some((t) => t.id.startsWith('guest_')) ||
    notes.some((n) => n.id.startsWith('guest_'));
  const todayIso = useMemo(() => formatIsoDate(new Date()), []);
  const [selectedDate, setSelectedDate] = useState<string>(todayIso);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [streamEntries, setStreamEntries] = useState<DailyStreamEntry[]>([]);
  const [bundledRecent, setBundledRecent] = useState<AtomicNote[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<OutlinerNode[]>([]);
  const [searching, setSearching] = useState(false);
  const sentinelRef = useRef<HTMLDivElement | null>(null);

  const openDailyForDate = useCallback(
    async (isoDate: string) => {
      setSelectedDate(isoDate);
      if (isGuestMode) {
        const matchedNote = notes.find((n) => extractIsoDateFromTitle(n.title, '') === isoDate);
        if (matchedNote) {
          setStreamEntries([
            {
              isoDate,
              docId: matchedNote.id,
              title: matchedNote.title,
              markdown: matchedNote.body,
              isVirtual: false,
              note: matchedNote,
              initialNodes: parseMarkdownToOutliner(matchedNote.id, matchedNote.body),
              initialRefCounts: {},
              initialReferences: { doc_id: matchedNote.id, doc_title: matchedNote.title, linked: [], unlinked: [] },
              skipInitialFetch: true,
            },
          ]);
        } else {
          setStreamEntries([buildVirtualDailyEntry(isoDate, olCopy.dailyTitlePrefix)]);
        }
        setLoading(false);
        return;
      }
      setLoading(true);
      try {
        const bundle = await api.getDailyBundle(isoDate);
        setBundledRecent(bundle.recent_daily_notes);
        setStreamEntries([entryFromBundle(bundle, olCopy.dailyTitlePrefix)]);
      } catch (err: unknown) {
        setStreamEntries([buildVirtualDailyEntry(isoDate, olCopy.dailyTitlePrefix)]);
        if (!isOutlinerAuthError(err)) {
          toast(errorMessage(err, olCopy.loading), true);
        }
      } finally {
        setLoading(false);
      }
    },
    [isGuestMode, notes, olCopy.dailyTitlePrefix, olCopy.loading, toast],
  );

  const materializeVirtualEntry = useCallback(
    async (isoDate: string): Promise<string | null> => {
      if (isGuestMode) return null;
      try {
        const res = await api.getOrCreateDailyNote(isoDate);
        setStreamEntries((prev) =>
          prev.map((entry) =>
            entry.isoDate === isoDate
              ? {
                  ...entry,
                  docId: res.note.id,
                  title: res.note.title,
                  note: res.note,
                  isVirtual: false,
                }
              : entry,
          ),
        );
        setBundledRecent((prev) => {
          const base = prev ?? [];
          if (base.some((n) => n.id === res.note.id)) return base;
          return [res.note, ...base].slice(0, 14);
        });
        return res.note.id;
      } catch (err: unknown) {
        if (!isOutlinerAuthError(err)) {
          toast(errorMessage(err, '创建日记失败'), true);
        }
        return null;
      }
    },
    [isGuestMode, toast],
  );

  const recentDailyNotes = useMemo(() => {
    const source = bundledRecent && bundledRecent.length > 0 ? bundledRecent : notes;
    return [...source]
      .filter((n) => /\d{4}-\d{2}-\d{2}/.test(n.title) || n.tags.includes('daily'))
      .sort((a, b) => {
        const da = extractIsoDateFromTitle(a.title, '');
        const db = extractIsoDateFromTitle(b.title, '');
        if (da !== db) return db.localeCompare(da);
        return b.updated_at - a.updated_at;
      })
      .slice(0, 14);
  }, [bundledRecent, notes]);

  const loadPreviousDay = useCallback(() => {
    if (loadingMore || loading || streamEntries.length === 0 || streamEntries.length >= MAX_STREAM_DAYS) {
      return;
    }
    const loadedIds = new Set(streamEntries.map((e) => e.docId));
    const nextExisting = recentDailyNotes.find((n) => !loadedIds.has(n.id));
    if (!nextExisting) return;
    setLoadingMore(true);
    const iso = extractIsoDateFromTitle(nextExisting.title, selectedDate);
    setStreamEntries((prev) => {
      if (prev.some((e) => e.docId === nextExisting.id)) return prev;
      return [
        ...prev,
        {
          isoDate: iso,
          docId: nextExisting.id,
          title: nextExisting.title,
          markdown: nextExisting.body,
          isVirtual: false,
          note: nextExisting,
          skipInitialFetch: false,
        },
      ];
    });
    setLoadingMore(false);
  }, [loading, loadingMore, recentDailyNotes, selectedDate, streamEntries]);

  useEffect(() => {
    void openDailyForDate(selectedDate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          void loadPreviousDay();
        }
      },
      { rootMargin: '140px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [loadPreviousDay]);

  const activeEntry = streamEntries[0] ?? null;

  const handleSearchBlocks = useCallback(
    async (q: string) => {
      setSearchQuery(q);
      const clean = q.trim();
      if (!clean) {
        setSearchHits([]);
        return;
      }
      if (isGuestMode) {
        const needle = clean.toLowerCase();
        const localHits: OutlinerNode[] = [];
        for (const entry of streamEntries) {
          const nodes = entry.initialNodes ?? parseMarkdownToOutliner(entry.docId, entry.markdown);
          for (const node of nodes) {
            if (node.text.toLowerCase().includes(needle)) {
              localHits.push(node);
              if (localHits.length >= 12) break;
            }
          }
          if (localHits.length >= 12) break;
        }
        setSearchHits(localHits);
        return;
      }
      setSearching(true);
      try {
        const hits = await api.searchOutlinerBlocks(clean);
        setSearchHits(hits.slice(0, 12));
      } catch {
        setSearchHits([]);
      } finally {
        setSearching(false);
      }
    },
    [isGuestMode, streamEntries],
  );

  const handleOpenSearchHit = useCallback(
    async (hit: OutlinerNode) => {
      const noteMatch = notes.find((n) => n.id === hit.doc_id);
      if (noteMatch) {
        const iso = extractIsoDateFromTitle(noteMatch.title, selectedDate);
        setSearchQuery('');
        setSearchHits([]);
        setHistoryOpen(false);
        void openDailyForDate(iso);
        return;
      }
      try {
        const block = await api.getOutlinerBlock(hit.id);
        toast(`${truncate(block.text || block.id, 36)}`);
      } catch (err: unknown) {
        if (!isOutlinerAuthError(err)) {
          toast(errorMessage(err, '读取大纲块失败'), true);
        }
      }
    },
    [notes, openDailyForDate, selectedDate, toast],
  );

  if (!enabled) {
    return (
      <div className="ol-disabled-box">
        <p>Outliner feature flag (`lectio:ff:outliner`) is disabled.</p>
      </div>
    );
  }

  const isViewingToday = selectedDate === todayIso;
  const showDrawer = historyOpen || searchQuery.trim().length > 0;

  return (
    <div className="daily-flow-shell">
      <div className="daily-flow-bar">
        <div className="daily-flow-bar-left">
          <div className="daily-date-nav" role="group" aria-label={olCopy.title}>
            <button
              type="button"
              className="daily-date-step"
              aria-label={olCopy.prevDayAria}
              title={olCopy.prevDayAria}
              onClick={() => void openDailyForDate(stepIsoDate(selectedDate, -1))}
            >
              <ChevronLeft size={14} strokeWidth={1.8} />
            </button>
            <button
              type="button"
              className="daily-date-label mono tabular-nums"
              title={olCopy.jumpTodayTitle}
              onClick={() => void openDailyForDate(todayIso)}
            >
              {isViewingToday ? `${olCopy.today} · ${selectedDate}` : selectedDate}
            </button>
            <button
              type="button"
              className="daily-date-step"
              aria-label={olCopy.nextDayAria}
              title={olCopy.nextDayAria}
              onClick={() => void openDailyForDate(stepIsoDate(selectedDate, 1))}
            >
              <ChevronRight size={14} strokeWidth={1.8} />
            </button>
          </div>
          {!isViewingToday && (
            <button
              type="button"
              className="btn btn-sm"
              title={olCopy.jumpTodayTitle}
              onClick={() => void openDailyForDate(todayIso)}
            >
              <span>{olCopy.today}</span>
            </button>
          )}
        </div>

        <div className="daily-flow-bar-right">
          <div className="daily-search-box daily-flow-search">
            <Search size={13} strokeWidth={1.75} aria-hidden="true" />
            <input
              type="search"
              className="daily-search-in"
              value={searchQuery}
              placeholder={olCopy.searchPlaceholder}
              aria-label={olCopy.searchAria}
              onChange={(e) => void handleSearchBlocks(e.target.value)}
            />
          </div>
          <button
            type="button"
            className={`daily-flow-history-btn${historyOpen ? ' is-on' : ''}`}
            aria-expanded={historyOpen}
            title={olCopy.title}
            aria-label={olCopy.title}
            onClick={() => setHistoryOpen((v) => !v)}
          >
            <CalendarDays size={13} strokeWidth={1.75} />
            <span>{historyOpen ? olCopy.mobileTimelineHide : olCopy.mobileTimeline}</span>
            {historyOpen ? <ChevronUp size={13} strokeWidth={1.8} /> : <ChevronDown size={13} strokeWidth={1.8} />}
          </button>
        </div>
      </div>

      {showDrawer && (
        <div className="daily-flow-drawer" role="region" aria-label={searchQuery.trim() ? olCopy.searchAria : olCopy.title}>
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
                      if (e.shiftKey && pinboard?.enabled) {
                        pinboard.pinItem({ kind: 'note', id: hit.doc_id }, truncate(hit.text, 24));
                        return;
                      }
                      void handleOpenSearchHit(hit);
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
                recentDailyNotes.map((note) => {
                  const isActive = activeEntry?.docId === note.id;
                  return (
                    <button
                      key={note.id}
                      type="button"
                      className={`daily-item${isActive ? ' is-active' : ''}`}
                      onClick={(e) => {
                        if (e.shiftKey && pinboard?.enabled) {
                          pinboard.pinItem({ kind: 'note', id: note.id }, note.title);
                          return;
                        }
                        const iso = extractIsoDateFromTitle(note.title, selectedDate);
                        setHistoryOpen(false);
                        void openDailyForDate(iso);
                      }}
                    >
                      <span className="daily-item-title">{note.title}</span>
                      {note.generated_card_count > 0 && (
                        <span className="daily-item-meta mono tabular-nums">
                          {note.generated_card_count}
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>
      )}

      <div className="daily-main daily-flow-main">
        {loading && streamEntries.length === 0 ? (
          <div className="daily-loading">{olCopy.loading}</div>
        ) : streamEntries.length > 0 ? (
          <div className="daily-stream">
            {streamEntries.map((entry, idx) => (
              <article key={entry.isoDate} className="daily-stream-day daily-flow-day">
                <header className="daily-doc-head daily-flow-day-head">
                  <div className="daily-doc-meta">
                    {idx === 0 ? (
                      <h1 className="daily-doc-title serif">{entry.title}</h1>
                    ) : (
                      <h2 className="daily-doc-title serif">{entry.title}</h2>
                    )}
                  </div>
                  {pinboard?.enabled && entry.note && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      title={olCopy.pinToPinboard}
                      aria-label={olCopy.pinToPinboard}
                      onClick={() =>
                        pinboard.pinItem({ kind: 'note', id: entry.note!.id }, entry.title)
                      }
                    >
                      <Pin size={13} strokeWidth={1.75} />
                      <span>{olCopy.pinToPinboard}</span>
                    </button>
                  )}
                </header>

                <OutlinerWorkspace
                  docId={entry.docId}
                  docTitle={entry.title}
                  docKind="note"
                  guestPreview={isGuestMode}
                  initialMarkdown={entry.markdown}
                  initialNodes={entry.initialNodes}
                  initialRefCounts={entry.initialRefCounts}
                  skipInitialFetch={entry.skipInitialFetch || isGuestMode}
                  isVirtualDoc={entry.isVirtual}
                  onMaterializeDoc={
                    entry.isVirtual ? () => materializeVirtualEntry(entry.isoDate) : undefined
                  }
                  topics={topics}
                  notes={notes}
                  cards={entry.dailyStream?.cards ?? cards}
                  onStartScopedReview={onStartScopedReview}
                  onOpenWhiteboard={onOpenWhiteboard}
                  onRefreshSnapshot={onRefreshSnapshot}
                  toast={toast}
                />

                <footer className="daily-day-footer">
                  <DailyLivingDigest
                    isoDate={entry.isoDate}
                    excludeNoteId={entry.docId}
                    extracts={entry.dailyStream?.extracts ?? extracts}
                    notes={entry.dailyStream?.notes ?? notes}
                    cards={entry.dailyStream?.cards ?? cards}
                    topics={topics}
                    defaultOpen={false}
                    onOpenTopic={onOpenTopic}
                    onOpenNote={onOpenNote}
                  />

                  {idx === 0 && (
                    <DocReferencesSection
                      docId={entry.docId}
                      docTitle={entry.title}
                      guestPreview={isGuestMode}
                      defaultOpen={false}
                      initialData={entry.initialReferences ?? null}
                      skipInitialFetch={entry.skipInitialFetch || isGuestMode}
                      onRefreshSnapshot={onRefreshSnapshot}
                      toast={toast}
                    />
                  )}
                </footer>
              </article>
            ))}

            {streamEntries.length < MAX_STREAM_DAYS && recentDailyNotes.length > streamEntries.length && (
              <div ref={sentinelRef} className="daily-stream-more">
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={loadingMore}
                  onClick={() => void loadPreviousDay()}
                >
                  <ChevronDown size={13} strokeWidth={1.75} />
                  <span>{loadingMore ? olCopy.loadingMore : olCopy.loadMore}</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          <div className="daily-loading">{olCopy.loading}</div>
        )}
      </div>
    </div>
  );
}
