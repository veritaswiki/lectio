import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SYMBIOTE_SHORTCUT_GROUPS,
  computeScrollProgress,
  filterShortcutGroups,
} from '../src/app/shortcuts.ts';

test('filterShortcutGroups returns all groups on blank query', () => {
  const all = filterShortcutGroups('   ');
  assert.equal(all.length, SYMBIOTE_SHORTCUT_GROUPS.length);
  assert.ok(all.every((g) => g.items.length > 0));
});

test('filterShortcutGroups matches Chinese labels, descriptions, and key tokens', () => {
  const byLabel = filterShortcutGroups('摘录');
  const readingGroup = byLabel.find((g) => g.id === 'reading');
  assert.ok(readingGroup);
  assert.ok(readingGroup.items.some((item) => item.id === 'extract-selection'));

  const byKey = filterShortcutGroups('space');
  assert.equal(byKey.length, 1);
  assert.equal(byKey[0]?.id, 'memory');
  assert.equal(byKey[0]?.items[0]?.id, 'reveal-answer');

  const none = filterShortcutGroups('zzzz-nonexistent-shortcut');
  assert.equal(none.length, 0);
});

test('computeScrollProgress handles short non-scrollable documents and clamps long scrolls', () => {
  const shortDoc = computeScrollProgress(0, 620, 620);
  assert.deepEqual(shortDoc, { ratio: 1, scrollable: false, percent: 100 });

  const barelyTall = computeScrollProgress(0, 628, 620);
  assert.deepEqual(barelyTall, { ratio: 1, scrollable: false, percent: 100 });

  const top = computeScrollProgress(0, 2600, 600);
  assert.deepEqual(top, { ratio: 0, scrollable: true, percent: 0 });

  const mid = computeScrollProgress(1000, 2600, 600);
  assert.deepEqual(mid, { ratio: 0.5, scrollable: true, percent: 50 });

  const overshoot = computeScrollProgress(9999, 2600, 600);
  assert.deepEqual(overshoot, { ratio: 1, scrollable: true, percent: 100 });

  const negative = computeScrollProgress(-40, 2600, 600);
  assert.deepEqual(negative, { ratio: 0, scrollable: true, percent: 0 });
});
