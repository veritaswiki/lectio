import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildAppShellClassName,
  buildTopicTitleMap,
  computeDueCardsCount,
  computeIsDarkTheme,
  createToastQueue,
  hasDueCardsInSnapshot,
} from '../src/app/appRuntimeUtils.ts';

describe('appRuntimeUtils boundary and adversarial invariants', () => {
  it('computeDueCardsCount prefers finite explicit counts and clamps negatives to zero', () => {
    assert.equal(computeDueCardsCount(null), 0);
    assert.equal(computeDueCardsCount(undefined), 0);
    assert.equal(computeDueCardsCount({}), 0);
    assert.equal(
      computeDueCardsCount({
        urgent_count: 7,
        unseen_count: 3,
        urgent_cards: [1],
        unseen_cards: [1, 2],
      }),
      10,
    );
    assert.equal(
      computeDueCardsCount({
        urgent_count: 0,
        unseen_count: 0,
        urgent_cards: [1, 2, 3],
        unseen_cards: [4],
      }),
      0,
    );
    assert.equal(
      computeDueCardsCount({
        urgent_count: -5,
        unseen_count: Number.NaN,
        unseen_cards: ['a', 'b'],
      }),
      2,
    );
    assert.equal(
      computeDueCardsCount({
        urgent_count: Number.POSITIVE_INFINITY,
        urgent_cards: ['x'],
        unseen_count: 4,
      }),
      5,
    );
  });

  it('hasDueCardsInSnapshot reflects due count strictly', () => {
    assert.equal(hasDueCardsInSnapshot(null), false);
    assert.equal(hasDueCardsInSnapshot({ stream: { urgent_count: 0, unseen_count: 0 } }), false);
    assert.equal(hasDueCardsInSnapshot({ stream: { urgent_cards: ['c1'] } }), true);
  });

  it('buildTopicTitleMap handles empty, unicode, and last-write-wins duplicate IDs', () => {
    assert.equal(buildTopicTitleMap(null).size, 0);
    assert.equal(buildTopicTitleMap(undefined).size, 0);
    const map = buildTopicTitleMap([
      { id: 't1', title: '旧标题' },
      { id: 't2', title: 'Neuroscience & 认知' },
      { id: 't1', title: '新标题' },
    ]);
    assert.equal(map.size, 2);
    assert.equal(map.get('t1'), '新标题');
    assert.equal(map.get('t2'), 'Neuroscience & 认知');
  });

  it('computeIsDarkTheme resolves light, dark, auto, and unknown themes deterministically', () => {
    assert.equal(computeIsDarkTheme('dark', false), true);
    assert.equal(computeIsDarkTheme('dark', true), true);
    assert.equal(computeIsDarkTheme('light', true), false);
    assert.equal(computeIsDarkTheme('auto', true), true);
    assert.equal(computeIsDarkTheme('auto', false), false);
    assert.equal(computeIsDarkTheme('unexpected', true), false);
  });

  it('buildAppShellClassName enforces read-only zen and paletteOpen scroll suppression', () => {
    assert.equal(
      buildAppShellClassName({
        mode: 'read',
        zenMode: true,
        effectiveDrawerPinned: true,
        readingScrolled: true,
        paletteOpen: false,
      }),
      'app-shell is-sidebarless is-zen is-drawer-pinned is-reading-scrolled',
    );
    assert.equal(
      buildAppShellClassName({
        mode: 'memory',
        zenMode: true,
        effectiveDrawerPinned: false,
        readingScrolled: true,
        paletteOpen: false,
      }),
      'app-shell is-sidebarless',
    );
    assert.equal(
      buildAppShellClassName({
        mode: 'read',
        zenMode: false,
        effectiveDrawerPinned: false,
        readingScrolled: true,
        paletteOpen: true,
      }),
      'app-shell is-sidebarless',
    );
  });

  it('createToastQueue buffers pre-ready messages in order, flushes once, and emits directly after ready', () => {
    let mountRequests = 0;
    const delivered: Array<[string, unknown]> = [];
    const queue = createToastQueue(() => {
      mountRequests += 1;
    });

    queue.enqueueOrEmit('first', undefined);
    queue.enqueueOrEmit('second', { isError: true });
    assert.equal(mountRequests, 2);
    assert.equal(queue.pendingCount(), 2);

    queue.markReady((text, opts) => {
      delivered.push([text, opts]);
    });
    assert.equal(queue.pendingCount(), 0);
    assert.deepEqual(delivered, [
      ['first', undefined],
      ['second', { isError: true }],
    ]);

    queue.enqueueOrEmit('third', true);
    assert.equal(mountRequests, 2);
    assert.deepEqual(delivered[2], ['third', true]);
  });
});
