import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { branchTopicIds, scopeStream } from '../shared/stream.ts';
import type { StreamQueuePayload } from '../shared/types.ts';
import { makeCard } from './helpers.ts';

function sampleStream(): StreamQueuePayload {
  const a = makeCard('a', 'root');
  const b = makeCard('b', 'other');
  const c = makeCard('c', 'child');
  const d = makeCard('d', 'grand');
  const e = makeCard('e', 'other');
  return {
    query_timestamp_ms: 123,
    horizon_offset_sec: 0,
    target_retention: 0.9,
    include_unseen: true,
    urgent_cards: [a, b],
    unseen_cards: [c],
    stable_cards: [d, e],
    stream_queue: [a, c, d, b, e],
    urgent_count: 2,
    unseen_count: 1,
    stable_count: 2,
    engine_latency_ms: 1,
  };
}

describe('分支复习范围', () => {
  it('branchTopicIds 收全后代，且父链成环时不死循环', () => {
    const topics = [
      { id: 'root', parent_id: null },
      { id: 'child', parent_id: 'root' },
      { id: 'grand', parent_id: 'child' },
      { id: 'other', parent_id: null },
      { id: 'cycle-a', parent_id: 'cycle-b' },
      { id: 'cycle-b', parent_id: 'cycle-a' },
    ];
    assert.deepEqual([...branchTopicIds(topics, 'root')].sort(), ['child', 'grand', 'root']);
    assert.deepEqual([...branchTopicIds(topics, 'cycle-a')].sort(), ['cycle-a', 'cycle-b']);
    assert.deepEqual([...branchTopicIds(topics, 'missing')], ['missing']);
  });

  it('scopeStream 只裁卡片与计数，保持原队列顺序', () => {
    const ids = branchTopicIds(
      [
        { id: 'root', parent_id: null },
        { id: 'child', parent_id: 'root' },
        { id: 'grand', parent_id: 'child' },
      ],
      'root',
    );
    const scoped = scopeStream(sampleStream(), ids)!;
    assert.deepEqual(
      [scoped.urgent_cards, scoped.unseen_cards, scoped.stable_cards, scoped.stream_queue].map((list) =>
        list.map((c) => c.id),
      ),
      [['a'], ['c'], ['d'], ['a', 'c', 'd']],
    );
    assert.deepEqual(
      [scoped.urgent_count, scoped.unseen_count, scoped.stable_count],
      [1, 1, 1],
    );
    assert.equal(scoped.query_timestamp_ms, 123, '查询元数据原样保留');
  });

  it('null 表示全库，空集合表示空分支（不能退化成全库）', () => {
    const source = sampleStream();
    assert.equal(scopeStream(source, null), source);
    const empty = scopeStream(source, new Set<string>())!;
    assert.equal(empty.stream_queue.length, 0);
    assert.equal(empty.urgent_count, 0);
    assert.equal(empty.unseen_count, 0);
    assert.equal(empty.stable_count, 0);
  });
});
