import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { AtomicNote, Topic } from '../shared/types.ts';
import {
  findTargetPinnedNote,
  formatQuotedNoteBody,
  isPinboardFeatureEnabled,
  reconcileActivePinboardState,
  resolveTagTargets,
  resolveWikiTarget,
} from '../src/features/pinboard/pinboardHelpers.ts';
import { createInitialPinboardState } from '../src/features/pinboard/pinboardMachine.ts';

function withMockLocalStorage(value: string | null, run: () => void): void {
  const origStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const origWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const storage = { getItem: () => value };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: storage });
  Object.defineProperty(globalThis, 'window', { configurable: true, writable: true, value: { localStorage: storage } });
  try {
    run();
  } finally {
    if (origStorage) Object.defineProperty(globalThis, 'localStorage', origStorage);
    else Reflect.deleteProperty(globalThis, 'localStorage');
    if (origWindow) Object.defineProperty(globalThis, 'window', origWindow);
    else Reflect.deleteProperty(globalThis, 'window');
  }
}

function makeNote(id: string, title: string, body = '', tags = ''): AtomicNote {
  return { id, title, body, tags } as AtomicNote;
}

function makeTopic(id: string, title: string, body = ''): Topic {
  return { id, title, body } as Topic;
}

describe('isPinboardFeatureEnabled', () => {
  const cases: ReadonlyArray<readonly [string | null, boolean]> = [
    [null, true],
    ['0', false],
    ['false', false],
    ['OFF', false],
    [' 1 ', true],
    ['true', true],
  ];

  for (const [stored, expected] of cases) {
    it(`returns ${String(expected)} for localStorage value ${JSON.stringify(stored)}`, () => {
      withMockLocalStorage(stored, () => {
        assert.equal(isPinboardFeatureEnabled(), expected);
      });
    });
  }
});

describe('resolveWikiTarget', () => {
  const notes = [makeNote('n1', 'Spaced Repetition'), makeNote('n2', 'Dual Coding')];
  const topics = [makeTopic('t1', 'spaced repetition'), makeTopic('t2', 'Incremental Reading')];

  it('prioritizes case-insensitive exact note match over topic match', () => {
    assert.deepEqual(resolveWikiTarget('SPACED REPETITION', notes, topics), {
      target: { kind: 'note', id: 'n1' },
      title: 'Spaced Repetition',
    });
  });

  it('falls back to case-insensitive exact topic match and rejects missing/partial', () => {
    assert.deepEqual(resolveWikiTarget('incremental reading', notes, topics), {
      target: { kind: 'topic', id: 't2' },
      title: 'Incremental Reading',
    });
    assert.equal(resolveWikiTarget('Spaced', notes, topics), null);
    assert.equal(resolveWikiTarget('Unknown Target', notes, topics), null);
  });
});

describe('resolveTagTargets', () => {
  it('matches comma-separated tags and #tag in body, prioritizes notes before topics, caps at 2', () => {
    const notes = [
      makeNote('n1', 'N1', 'No hash here', 'memory, SRS , review'),
      makeNote('n2', 'N2', 'Inline #srs marker in body', ''),
      makeNote('n3', 'N3', '#srs third note', 'srs'),
    ];
    const topics = [
      makeTopic('t1', 'T1', 'Topic discussing #SRS concepts'),
      makeTopic('t2', 'T2', 'Another #srs topic'),
    ];

    assert.deepEqual(resolveTagTargets('srs', notes, topics), [
      { kind: 'note', id: 'n1' },
      { kind: 'note', id: 'n2' },
    ]);
    assert.deepEqual(resolveTagTargets('srs', [notes[0]!], topics), [
      { kind: 'note', id: 'n1' },
      { kind: 'topic', id: 't1' },
    ]);
    assert.deepEqual(resolveTagTargets('srs', [], topics), [
      { kind: 'topic', id: 't1' },
      { kind: 'topic', id: 't2' },
    ]);
    assert.deepEqual(resolveTagTargets('srs', notes, topics, 0), []);
  });
});

describe('formatQuotedNoteBody', () => {
  it('formats multiline quotes with optional sourceTitle onto empty or existing bodies', () => {
    assert.equal(
      formatQuotedNoteBody('', '  First line\n\n\nSecond line  ', '  Cognitive Load  '),
      '> First line\n> Second line\n— [[Cognitive Load]]\n',
    );
    assert.equal(formatQuotedNoteBody('   ', 'Single quote', ''), '> Single quote\n');
    assert.equal(
      formatQuotedNoteBody('Existing paragraph  ', 'Alpha\n\nBeta', 'Book A'),
      'Existing paragraph\n\n> Alpha\n> Beta\n— [[Book A]]\n',
    );
  });
});

describe('findTargetPinnedNote', () => {
  const notes = [makeNote('n1', 'First Note'), makeNote('n2', 'Second Note')];
  const validNoteIds = new Set(['n1', 'n2']);

  it('prefers focusedKey note when valid and falls back to first valid pinned note', () => {
    const state = {
      ...createInitialPinboardState(false, [
        { key: 'note:n1', kind: 'note', id: 'n1', pinnedAt: 1, detached: false, rect: null },
        { key: 'note:n2', kind: 'note', id: 'n2', pinnedAt: 2, detached: false, rect: null },
      ]),
      focusedKey: 'note:n2',
    };
    assert.equal(findTargetPinnedNote(state, notes, validNoteIds)?.note.id, 'n2');

    const fallbackState = {
      ...createInitialPinboardState(false, [
        { key: 'topic:t1', kind: 'topic', id: 't1', pinnedAt: 1, detached: false, rect: null },
        { key: 'note:deleted', kind: 'note', id: 'deleted', pinnedAt: 2, detached: false, rect: null },
        { key: 'note:n1', kind: 'note', id: 'n1', pinnedAt: 3, detached: false, rect: null },
      ]),
      focusedKey: 'topic:t1',
    };
    assert.equal(findTargetPinnedNote(fallbackState, notes, validNoteIds)?.note.id, 'n1');
  });

  it('returns null when only non-notes or deleted notes are pinned', () => {
    const state = createInitialPinboardState(false, [
      { key: 'topic:t1', kind: 'topic', id: 't1', pinnedAt: 1, detached: false, rect: null },
      { key: 'note:gone', kind: 'note', id: 'gone', pinnedAt: 2, detached: false, rect: null },
    ]);
    assert.equal(findTargetPinnedNote(state, notes, validNoteIds), null);
  });
});

describe('reconcileActivePinboardState', () => {
  const baseState = createInitialPinboardState(false, [
    { key: 'note:n1', kind: 'note', id: 'n1', pinnedAt: 1, detached: false, rect: null },
    { key: 'extract:e1', kind: 'extract', id: 'e1', pinnedAt: 2, detached: false, rect: null },
    { key: 'topic:t1', kind: 'topic', id: 't1', pinnedAt: 3, detached: false, rect: null },
  ]);

  it('preserves state reference when catalog is empty or all items are valid', () => {
    assert.strictEqual(
      reconcileActivePinboardState(baseState, new Set(), new Set(), new Set()),
      baseState,
    );
    assert.strictEqual(
      reconcileActivePinboardState(baseState, new Set(['n1']), new Set(['e1']), new Set(['t1'])),
      baseState,
    );
  });

  it('filters out deleted note, extract, and topic IDs when catalog is loaded', () => {
    const next = reconcileActivePinboardState(
      baseState,
      new Set(['n1']),
      new Set(['other-e']),
      new Set(['other-t']),
    );
    assert.notStrictEqual(next, baseState);
    assert.deepEqual(next.items.map((it) => it.key), ['note:n1']);
  });
});
