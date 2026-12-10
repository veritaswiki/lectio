import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { AtomicNote, DailyBundlePayload } from '../shared/types.ts';
import {
  appendNextDailyStreamEntry,
  createFallbackStreamEntry,
  entryFromBundle,
  extractIsoDateFromTitle,
  formatIsoDate,
  materializeStreamEntry,
  MAX_RECENT_DAILY_NOTES,
  MAX_STREAM_DAYS,
  prependUniqueRecentNote,
  selectRecentDailyNotes,
  stepIsoDate,
} from '../src/features/outliner/dailyOutlinerHelpers.ts';

function makeNote(id: string, title: string, updated_at: number, tags: string[] = []): AtomicNote {
  return {
    id,
    title,
    body: `- body for ${id}`,
    tags,
    generated_card_count: 0,
    created_at: updated_at,
    updated_at,
  } as unknown as AtomicNote;
}

describe('dailyOutlinerHelpers adversarial boundaries', () => {
  it('stepIsoDate handles leap years, year rollovers, NaN deltas, and invalid calendar dates', () => {
    assert.equal(stepIsoDate('2024-02-28', 1), '2024-02-29');
    assert.equal(stepIsoDate('2024-02-29', 1), '2024-03-01');
    assert.equal(stepIsoDate('2025-12-31', 1), '2026-01-01');
    assert.equal(stepIsoDate('2026-01-01', -1), '2025-12-31');
    assert.equal(stepIsoDate('2026-05-10', Number.NaN), '2026-05-10');
    assert.equal(stepIsoDate('2026-05-10', Number.POSITIVE_INFINITY), '2026-05-10');
    assert.equal(stepIsoDate('2026-05-10', 2.9), '2026-05-12');

    const fallbackToday = formatIsoDate(new Date());
    assert.equal(stepIsoDate('', 0), fallbackToday);
    assert.equal(stepIsoDate('not-a-date', 0), fallbackToday);
    assert.equal(stepIsoDate('2026-02-30', 0), fallbackToday);
    assert.equal(stepIsoDate('2026-13-01', 0), fallbackToday);
    assert.equal(formatIsoDate(new Date(Number.NaN)), fallbackToday);
  });

  it('extractIsoDateFromTitle extracts embedded ISO dates or returns fallback', () => {
    assert.equal(extractIsoDateFromTitle('日记 · 2026-04-15', '2026-01-01'), '2026-04-15');
    assert.equal(extractIsoDateFromTitle('No Date Here', '2026-01-01'), '2026-01-01');
  });

  it('selectRecentDailyNotes filters, sorts descending, deduplicates IDs, and caps at 14', () => {
    const notes: AtomicNote[] = [
      makeNote('non-daily', 'Regular Note', 9999),
      makeNote('dup', '2026-05-01', 100),
      makeNote('dup', '2026-05-01', 50),
      makeNote('tagged', 'Daily Scratch', 500, ['daily']),
    ];
    for (let i = 1; i <= 20; i += 1) {
      const day = String(i).padStart(2, '0');
      notes.push(makeNote(`n-${i}`, `日记 · 2026-06-${day}`, i * 10));
    }
    const selected = selectRecentDailyNotes(null, notes);
    assert.equal(selected.length, MAX_RECENT_DAILY_NOTES);
    assert.equal(selected[0]!.id, 'n-20');
    assert.equal(new Set(selected.map((n) => n.id)).size, selected.length);
    assert.ok(!selected.some((n) => n.id === 'non-daily'));
  });

  it('appendNextDailyStreamEntry skips loaded IDs and enforces MAX_STREAM_DAYS', () => {
    const initial = [createFallbackStreamEntry('2026-06-20', '日记')];
    const recent = Array.from({ length: 10 }, (_, idx) =>
      makeNote(`d-${idx}`, `日记 · 2026-06-${String(19 - idx).padStart(2, '0')}`, idx),
    );
    let entries = initial;
    for (let i = 0; i < 12; i += 1) {
      entries = appendNextDailyStreamEntry(entries, recent, '2026-06-01');
    }
    assert.equal(entries.length, MAX_STREAM_DAYS);
    assert.equal(new Set(entries.map((e) => e.docId)).size, MAX_STREAM_DAYS);
    assert.deepEqual(appendNextDailyStreamEntry([], recent, '2026-06-01'), []);
  });

  it('materializeStreamEntry, prependUniqueRecentNote, and entryFromBundle preserve invariants', () => {
    const virtual = createFallbackStreamEntry('2026-06-20', '日记');
    assert.equal(virtual.isVirtual, true);
    assert.ok((virtual.initialNodes?.length ?? 0) > 0);

    const realNote = makeNote('note-real', '日记 · 2026-06-20', 1234, ['daily']);
    const materialized = materializeStreamEntry([virtual], '2026-06-20', realNote);
    assert.equal(materialized[0]!.isVirtual, false);
    assert.equal(materialized[0]!.docId, 'note-real');

    const recent1 = prependUniqueRecentNote(null, realNote);
    const recent2 = prependUniqueRecentNote(recent1, realNote);
    assert.equal(recent2.length, 1);

    const bundle = {
      iso_date: '2026-06-21',
      is_virtual: true,
      note: null,
      virtual_markdown: '- test',
      outliner_nodes: [],
      ref_counts: {},
      references: { doc_id: 'virtual_daily_2026-06-21', doc_title: '日记 · 2026-06-21', linked: [], unlinked: [] },
      recent_daily_notes: [],
    } as unknown as DailyBundlePayload;
    const fromBundle = entryFromBundle(bundle, '日记');
    assert.equal(fromBundle.docId, 'virtual_daily_2026-06-21');
    assert.equal(fromBundle.markdown, '- test');
  });
});
