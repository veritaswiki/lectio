import type { Card, StreamQueuePayload } from './types.ts';

/**
 * 把全库实时流裁剪成「某个分支」的范围（SuperMemo subset learning）。
 */
export function scopeStream(
  stream: StreamQueuePayload | null,
  topicIds: Set<string> | null,
): StreamQueuePayload | null {
  if (!stream || topicIds === null) return stream;
  const keep = (card: Card) => card.topic_id !== null && topicIds.has(card.topic_id);
  const urgent = stream.urgent_cards.filter(keep);
  const unseen = stream.unseen_cards.filter(keep);
  const stable = stream.stable_cards.filter(keep);
  const queue = stream.stream_queue.filter(keep);
  return {
    ...stream,
    urgent_cards: urgent,
    unseen_cards: unseen,
    stable_cards: stable,
    stream_queue: queue,
    urgent_count: urgent.length,
    unseen_count: unseen.length,
    stable_count: stable.length,
  };
}

/** 收集一个主题及其全部后代（含自身），防父链成环死循环。 */
export function branchTopicIds(
  topics: ReadonlyArray<{ id: string; parent_id: string | null }>,
  rootId: string,
): Set<string> {
  const children = new Map<string, string[]>();
  for (const topic of topics) {
    if (!topic.parent_id) continue;
    const list = children.get(topic.parent_id) ?? [];
    list.push(topic.id);
    children.set(topic.parent_id, list);
  }
  const ids = new Set<string>();
  const walk = (id: string) => {
    if (ids.has(id)) return;
    ids.add(id);
    for (const childId of children.get(id) ?? []) walk(childId);
  };
  walk(rootId);
  return ids;
}
