import { ChevronDown, Pin } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AtomicNote, Card, Extract, OutlinerNode, Topic } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import type { ReviewScope } from '../../app/workspaceTypes.ts';
import { useWorkspaceCopy } from '../../lib/i18n.ts';
import { errorMessage, truncate } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';
import { usePinboard } from '../pinboard/PinboardContext.tsx';
import { DailyLivingDigest } from './DailyLivingDigest.tsx';
import {
  appendNextDailyStreamEntry,
  createFallbackStreamEntry,
  entryFromBundle,
  extractIsoDateFromTitle,
  formatIsoDate,
  materializeStreamEntry,
  MAX_STREAM_DAYS,
  prependUniqueRecentNote,
  selectRecentDailyNotes,
  type DailyStreamEntry,
} from './dailyOutlinerHelpers.ts';
import { DailyOutlinerRail } from './DailyOutlinerRail.tsx';
import { DocReferencesSection } from './DocReferencesSection.tsx';
import { isOutlinerFeatureEnabled } from './outlinerTypes.ts';
import { OutlinerWorkspace } from './OutlinerWorkspace.tsx';

export interface DailyOutlinerViewProps {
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

export function DailyOutlinerView({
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
  const todayIso = useMemo(() => formatIsoDate(new Date()), []);
  const [selectedDate, setSelectedDate] = useState<string>(todayIso);
  const [streamEntries, setStreamEntries] = useState<DailyStreamEntry[]>([]);
  const [bundledRecent, setBundledRecent] = useState<AtomicNote[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<OutlinerNode[]>([]);
  const [searching, setSearching] = useState(false);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const openReqIdRef = useRef(0);
  const searchReqIdRef = useRef(0);
  const initialDateRef = useRef(todayIso);

  const openDailyForDate = useCallback(
    async (isoDate: string) => {
      const reqId = ++openReqIdRef.current;
      setSelectedDate(isoDate);
      setLoading(true);
      try {
        const bundle = await api.getDailyBundle(isoDate);
        if (reqId !== openReqIdRef.current) return;
        setBundledRecent(bundle.recent_daily_notes);
        setStreamEntries([entryFromBundle(bundle, olCopy.dailyTitlePrefix)]);
      } catch (err: unknown) {
        if (reqId !== openReqIdRef.current) return;
        setStreamEntries([createFallbackStreamEntry(isoDate, olCopy.dailyTitlePrefix)]);
        toast(errorMessage(err, olCopy.loading), true);
      } finally {
        if (reqId === openReqIdRef.current) setLoading(false);
      }
    },
    [olCopy.dailyTitlePrefix, olCopy.loading, toast],
  );

  const materializeVirtualEntry = useCallback(
    async (isoDate: string): Promise<string | null> => {
      try {
        const res = await api.getOrCreateDailyNote(isoDate);
        setStreamEntries((prev) => materializeStreamEntry(prev, isoDate, res.note));
        setBundledRecent((prev) => prependUniqueRecentNote(prev, res.note));
        return res.note.id;
      } catch (err: unknown) {
        toast(errorMessage(err, '创建日记失败'), true);
        return null;
      }
    },
    [toast],
  );

  const recentDailyNotes = useMemo(() => selectRecentDailyNotes(bundledRecent, notes), [bundledRecent, notes]);

  const loadPreviousDay = useCallback(() => {
    if (loadingMore || loading || streamEntries.length === 0 || streamEntries.length >= MAX_STREAM_DAYS) return;
    setLoadingMore(true);
    setStreamEntries((prev) => appendNextDailyStreamEntry(prev, recentDailyNotes, selectedDate));
    setLoadingMore(false);
  }, [loading, loadingMore, recentDailyNotes, selectedDate, streamEntries.length]);

  useEffect(() => {
    void openDailyForDate(initialDateRef.current);
  }, [openDailyForDate]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) loadPreviousDay();
      },
      { rootMargin: '140px' },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [loadPreviousDay]);

  const handleSearchBlocks = useCallback(async (q: string) => {
    const reqId = ++searchReqIdRef.current;
    setSearchQuery(q);
    const clean = q.trim();
    if (!clean) {
      setSearchHits([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    try {
      const hits = await api.searchOutlinerBlocks(clean);
      if (reqId === searchReqIdRef.current) setSearchHits(hits.slice(0, 12));
    } catch {
      if (reqId === searchReqIdRef.current) setSearchHits([]);
    } finally {
      if (reqId === searchReqIdRef.current) setSearching(false);
    }
  }, []);

  const handleOpenSearchHit = useCallback(
    async (hit: OutlinerNode) => {
      const noteMatch = notes.find((n) => n.id === hit.doc_id);
      if (noteMatch) {
        void openDailyForDate(extractIsoDateFromTitle(noteMatch.title, selectedDate));
        return;
      }
      try {
        const block = await api.getOutlinerBlock(hit.id);
        toast(`${truncate(block.text || block.id, 36)}`);
      } catch (err: unknown) {
        toast(errorMessage(err, '读取大纲块失败'), true);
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

  const activeEntry = streamEntries[0] ?? null;
  const onPinNote = pinboard?.enabled
    ? (noteId: string, label: string) => pinboard.pinItem({ kind: 'note', id: noteId }, label)
    : undefined;

  return (
    <div className="daily-shell">
      <DailyOutlinerRail
        selectedDate={selectedDate}
        todayIso={todayIso}
        activeDocId={activeEntry?.docId ?? null}
        recentDailyNotes={recentDailyNotes}
        searchQuery={searchQuery}
        searchHits={searchHits}
        searching={searching}
        onSelectDate={(iso) => void openDailyForDate(iso)}
        onSearchChange={(q) => void handleSearchBlocks(q)}
        onOpenSearchHit={(hit) => void handleOpenSearchHit(hit)}
        onPinNote={onPinNote}
      />

      <div className="daily-main">
        {loading && streamEntries.length === 0 ? (
          <div className="daily-loading">{olCopy.loading}</div>
        ) : streamEntries.length > 0 ? (
          <div className="daily-stream">
            {streamEntries.map((entry, idx) => (
              <article key={entry.isoDate} className="daily-stream-day">
                <header className="daily-doc-head">
                  <div className="daily-doc-meta">
                    <h1 className="daily-doc-title serif">{entry.title}</h1>
                  </div>
                  {onPinNote && entry.note && (
                    <button type="button" className="btn btn-sm" onClick={() => onPinNote(entry.note!.id, entry.title)}>
                      <Pin size={13} strokeWidth={1.75} />
                      <span>{olCopy.pinToPinboard}</span>
                    </button>
                  )}
                </header>

                <DailyLivingDigest
                  isoDate={entry.isoDate}
                  excludeNoteId={entry.docId}
                  extracts={entry.dailyStream?.extracts ?? extracts}
                  notes={entry.dailyStream?.notes ?? notes}
                  cards={entry.dailyStream?.cards ?? cards}
                  topics={topics}
                  onOpenTopic={onOpenTopic}
                  onOpenNote={onOpenNote}
                />

                <OutlinerWorkspace
                  docId={entry.docId}
                  docTitle={entry.title}
                  docKind="note"
                  initialMarkdown={entry.markdown}
                  initialNodes={entry.initialNodes}
                  initialRefCounts={entry.initialRefCounts}
                  skipInitialFetch={entry.skipInitialFetch}
                  isVirtualDoc={entry.isVirtual}
                  onMaterializeDoc={entry.isVirtual ? () => materializeVirtualEntry(entry.isoDate) : undefined}
                  topics={topics}
                  notes={notes}
                  cards={entry.dailyStream?.cards ?? cards}
                  onStartScopedReview={onStartScopedReview}
                  onOpenWhiteboard={onOpenWhiteboard}
                  onRefreshSnapshot={onRefreshSnapshot}
                  toast={toast}
                />

                {idx === 0 && (
                  <DocReferencesSection
                    docId={entry.docId}
                    docTitle={entry.title}
                    initialData={entry.initialReferences ?? null}
                    skipInitialFetch={entry.skipInitialFetch}
                    onRefreshSnapshot={onRefreshSnapshot}
                    toast={toast}
                  />
                )}
              </article>
            ))}

            {streamEntries.length < MAX_STREAM_DAYS && recentDailyNotes.length > streamEntries.length && (
              <div ref={sentinelRef} className="daily-stream-more">
                <button type="button" className="btn btn-sm" disabled={loadingMore} onClick={loadPreviousDay}>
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
