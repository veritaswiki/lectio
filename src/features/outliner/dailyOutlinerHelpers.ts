import { parseMarkdownToOutliner } from '../../../shared/outliner.ts';
import type { AtomicNote, DailyBundlePayload, DocReferencesResult, OutlinerNode } from '../../../shared/types.ts';

export const MAX_STREAM_DAYS = 7;
export const MAX_RECENT_DAILY_NOTES = 14;

const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATE_IN_TEXT_RE = /(\d{4}-\d{2}-\d{2})/;
const FALLBACK_DAILY_MD = '- 今日重点\n- 阅读与摘录\n- 随手记';

export interface DailyStreamEntry {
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

export function formatIsoDate(date: Date): string {
  const d = Number.isNaN(date.getTime()) ? new Date() : date;
  return `${String(d.getFullYear()).padStart(4, '0')}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function stepIsoDate(isoDate: string, deltaDays: number): string {
  const m = ISO_DATE_RE.exec(isoDate.trim());
  let d = new Date();
  if (m) {
    const y = Number(m[1]);
    const mo = Number(m[2]) - 1;
    const day = Number(m[3]);
    const parsed = new Date(y, mo, day);
    if (parsed.getFullYear() === y && parsed.getMonth() === mo && parsed.getDate() === day) d = parsed;
  }
  d.setDate(d.getDate() + (Number.isFinite(deltaDays) ? Math.trunc(deltaDays) : 0));
  return formatIsoDate(d);
}

export function extractIsoDateFromTitle(title: string, fallback: string): string {
  const m = ISO_DATE_IN_TEXT_RE.exec(title);
  return m ? m[1]! : fallback;
}

export function entryFromBundle(bundle: DailyBundlePayload, titlePrefix: string): DailyStreamEntry {
  return {
    isoDate: bundle.iso_date,
    docId: bundle.note ? bundle.note.id : `virtual_daily_${bundle.iso_date}`,
    title: bundle.note ? bundle.note.title : `${titlePrefix} · ${bundle.iso_date}`,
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

export function createFallbackStreamEntry(isoDate: string, titlePrefix: string): DailyStreamEntry {
  const docId = `virtual_daily_${isoDate}`;
  const title = `${titlePrefix} · ${isoDate}`;
  return {
    isoDate,
    docId,
    title,
    markdown: FALLBACK_DAILY_MD,
    isVirtual: true,
    note: null,
    initialNodes: parseMarkdownToOutliner(docId, FALLBACK_DAILY_MD),
    initialRefCounts: {},
    initialReferences: { doc_id: docId, doc_title: title, linked: [], unlinked: [] },
    skipInitialFetch: true,
  };
}

export function materializeStreamEntry(entries: DailyStreamEntry[], isoDate: string, note: AtomicNote): DailyStreamEntry[] {
  return entries.map((e) => (e.isoDate === isoDate ? { ...e, docId: note.id, title: note.title, note, isVirtual: false } : e));
}

export function prependUniqueRecentNote(prev: AtomicNote[] | null, note: AtomicNote): AtomicNote[] {
  const base = prev ?? [];
  return base.some((n) => n.id === note.id) ? base : [note, ...base].slice(0, MAX_RECENT_DAILY_NOTES);
}

export function selectRecentDailyNotes(bundledRecent: AtomicNote[] | null, notes: readonly AtomicNote[]): AtomicNote[] {
  const source = bundledRecent && bundledRecent.length > 0 ? bundledRecent : notes;
  const seen = new Set<string>();
  return [...source]
    .filter((n) => ISO_DATE_IN_TEXT_RE.test(n.title) || n.tags.includes('daily'))
    .sort((a, b) => {
      const da = extractIsoDateFromTitle(a.title, '');
      const db = extractIsoDateFromTitle(b.title, '');
      return da !== db ? db.localeCompare(da) : b.updated_at - a.updated_at;
    })
    .filter((n) => (seen.has(n.id) ? false : (seen.add(n.id), true)))
    .slice(0, MAX_RECENT_DAILY_NOTES);
}

export function appendNextDailyStreamEntry(
  entries: DailyStreamEntry[],
  recentDailyNotes: readonly AtomicNote[],
  fallbackIso: string,
): DailyStreamEntry[] {
  if (entries.length === 0 || entries.length >= MAX_STREAM_DAYS) return entries;
  const loaded = new Set(entries.map((e) => e.docId));
  const next = recentDailyNotes.find((n) => !loaded.has(n.id));
  if (!next) return entries;
  return [
    ...entries,
    {
      isoDate: extractIsoDateFromTitle(next.title, fallbackIso),
      docId: next.id,
      title: next.title,
      markdown: next.body,
      isVirtual: false,
      note: next,
      skipInitialFetch: false,
    },
  ];
}
