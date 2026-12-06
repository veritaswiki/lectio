import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createInitialPinboardState,
  pinboardReducer,
} from '../src/features/pinboard/pinboardMachine.ts';
import {
  computeDetachedZIndex,
  PINBOARD_KILL_DATE,
  PINBOARD_MAX_ITEMS,
  PINBOARD_Z_MAX,
  PINBOARD_Z_MIN,
  pinKeyOf,
  sanitizePersistedPinboard,
} from '../src/features/pinboard/pinboardTypes.ts';

describe('Wave H1 Pinboard FSM & invariants', () => {
  it('enforces idempotent PIN_ITEM and hard cap max=4 FIFO eviction while protecting focused card', () => {
    let s = createInitialPinboardState(false);
    s = pinboardReducer(s, { type: 'PIN_ITEM', target: { kind: 'note', id: 'n1' }, now: 1 });
    s = pinboardReducer(s, { type: 'PIN_ITEM', target: { kind: 'note', id: 'n2' }, now: 2 });
    s = pinboardReducer(s, { type: 'PIN_ITEM', target: { kind: 'extract', id: 'e1' }, now: 3 });
    s = pinboardReducer(s, { type: 'PIN_ITEM', target: { kind: 'topic', id: 't1' }, now: 4 });

    assert.equal(s.items.length, PINBOARD_MAX_ITEMS);
    assert.ok(s.items.length > 0, 'vacuous-truth guard: items must be non-empty');

    // Re-pinning existing item is idempotent and focuses it without polluting undoStack
    const undoBefore = s.undoStack.length;
    s = pinboardReducer(s, { type: 'PIN_ITEM', target: { kind: 'note', id: 'n1' }, now: 5 });
    assert.equal(s.items.length, PINBOARD_MAX_ITEMS);
    assert.equal(s.focusedKey, pinKeyOf({ kind: 'note', id: 'n1' }));
    assert.equal(s.undoStack.length, undoBefore);

    // Pinning 5th item must evict oldest NON-focused card (n2), keeping focused n1
    s = pinboardReducer(s, { type: 'PIN_ITEM', target: { kind: 'note', id: 'n5' }, now: 6 });
    assert.equal(s.items.length, PINBOARD_MAX_ITEMS);
    const keys = s.items.map((it) => it.key);
    assert.ok(keys.includes('note:n1'), 'focused n1 should survive FIFO eviction');
    assert.ok(!keys.includes('note:n2'), 'oldest non-focused n2 should be evicted');
    assert.ok(keys.includes('note:n5'), 'newly pinned n5 should be present');
  });

  it('transitions cleanly across docked -> detached -> docked and bounds detached z-index in [70, 78]', () => {
    let s = createInitialPinboardState(false);
    s = pinboardReducer(s, { type: 'PIN_ITEM', target: { kind: 'note', id: 'n1' }, now: 1 });
    s = pinboardReducer(s, { type: 'PIN_ITEM', target: { kind: 'topic', id: 't1' }, now: 2 });
    assert.equal(s.mode, 'docked');

    s = pinboardReducer(s, { type: 'DETACH_ITEM', key: 'note:n1', vw: 1440, vh: 900 });
    assert.equal(s.mode, 'detached');
    const detachedItem = s.items.find((it) => it.key === 'note:n1');
    assert.ok(detachedItem?.detached && detachedItem.rect, 'detached rect created');

    s = pinboardReducer(s, {
      type: 'MOVE_DETACHED',
      key: 'note:n1',
      rect: { x: 240, y: 120, w: 340, h: 360 },
      vw: 1440,
      vh: 900,
    });
    assert.equal(s.items.find((it) => it.key === 'note:n1')?.rect?.x, 240);

    for (let total = 1; total <= 12; total += 1) {
      for (let i = 0; i < total; i += 1) {
        const z = computeDetachedZIndex(i, total);
        assert.ok(z >= PINBOARD_Z_MIN && z <= PINBOARD_Z_MAX, `z=${z} must remain in [70, 78]`);
      }
    }

    s = pinboardReducer(s, { type: 'DOCK_ITEM', key: 'note:n1' });
    assert.equal(s.mode, 'docked');
    assert.equal(s.items.find((it) => it.key === 'note:n1')?.detached, false);
  });

  it('supports proactive plurality PIN_BATCH atomically and restores full state via CLEAR_ALL + UNDO', () => {
    let s = createInitialPinboardState(false);
    s = pinboardReducer(s, {
      type: 'PIN_BATCH',
      targets: [
        { kind: 'note', id: 'n1' },
        { kind: 'topic', id: 't1' },
        { kind: 'note', id: 'n1' }, // duplicate ignored
        { kind: 'extract', id: 'e1' },
        { kind: 'topic', id: 't2' },
        { kind: 'topic', id: 't3' }, // triggers FIFO cap at 4
      ],
      now: 10,
    });
    assert.equal(s.items.length, PINBOARD_MAX_ITEMS);
    s = pinboardReducer(s, { type: 'DETACH_ITEM', key: 'topic:t2', vw: 1440, vh: 900 });
    const beforeClearKeys = s.items.map((it) => it.key);

    s = pinboardReducer(s, { type: 'CLEAR_ALL' });
    assert.equal(s.items.length, 0);
    assert.equal(s.mode, 'docked');
    assert.equal(s.infoKey, null);
    assert.equal(s.mobileSheetOpen, false);

    s = pinboardReducer(s, { type: 'UNDO' });
    assert.deepEqual(
      s.items.map((it) => it.key),
      beforeClearKeys,
    );
    assert.equal(s.mode, 'detached');
    assert.equal(s.items.find((it) => it.key === 'topic:t2')?.detached, true);
  });

  it('enforces mobile collapsed_mobile invariants and Card Info toggling', () => {
    let s = createInitialPinboardState(false);
    s = pinboardReducer(s, { type: 'PIN_ITEM', target: { kind: 'note', id: 'n1' }, now: 1 });
    s = pinboardReducer(s, { type: 'TOGGLE_INFO', key: 'note:n1' });
    assert.equal(s.infoKey, 'note:n1');
    s = pinboardReducer(s, { type: 'TOGGLE_INFO', key: 'note:n1' });
    assert.equal(s.infoKey, null);

    s = pinboardReducer(s, { type: 'SET_VIEWPORT_MOBILE', isMobile: true });
    assert.equal(s.mode, 'collapsed_mobile');
    s = pinboardReducer(s, { type: 'SET_MOBILE_SHEET_OPEN', open: true });
    assert.equal(s.mobileSheetOpen, true);

    // Unpinning last item must force mobileSheetOpen=false
    s = pinboardReducer(s, { type: 'UNPIN_ITEM', key: 'note:n1' });
    assert.equal(s.items.length, 0);
    assert.equal(s.mobileSheetOpen, false);

    // Opening mobile sheet with 0 items is ignored
    s = pinboardReducer(s, { type: 'SET_MOBILE_SHEET_OPEN', open: true });
    assert.equal(s.mobileSheetOpen, false);
  });

  it('sanitizes malformed persisted entries and tracks explicit Kill Date', () => {
    assert.match(PINBOARD_KILL_DATE, /^\d{4}-\d{2}-\d{2}$/);
    const clean = sanitizePersistedPinboard([
      { kind: 'note', id: 'n1', pinnedAt: 10, detached: true, rect: { x: 100, y: 120, w: 320, h: 340 } },
      { kind: 'note', id: 'n1', pinnedAt: 11 }, // duplicate
      { kind: 'bogus', id: 'x1' }, // invalid kind
      { kind: 'topic', id: '   ' }, // empty id
      { kind: 'extract', id: 'e1', pinnedAt: 20, detached: true, rect: { x: Number.NaN, y: 0, w: 300, h: 300 } },
      { kind: 'topic', id: 't1', pinnedAt: 30 },
      { kind: 'topic', id: 't2', pinnedAt: 40 },
      { kind: 'topic', id: 't3', pinnedAt: 50 }, // exceeds cap 4
    ]);

    assert.equal(clean.length, PINBOARD_MAX_ITEMS);
    assert.equal(clean[0]?.detached, true);
    assert.ok(clean[0]?.rect);
    assert.equal(clean[1]?.key, 'extract:e1');
    assert.equal(clean[1]?.detached, false, 'NaN rect forces detached=false');
    assert.equal(clean[1]?.rect, null);
  });
});
