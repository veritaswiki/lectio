import type { FinalDrillEntry } from '../../../shared/supermemo18.ts';
import type { Card, StreamQueuePayload } from '../../../shared/types.ts';

export function filterStreamPendingIds(
  source: StreamQueuePayload,
  pending: ReadonlySet<string>,
): StreamQueuePayload {
  if (pending.size === 0) return source;
  const keep = (c: Card) => !pending.has(c.id);
  const stream_queue = source.stream_queue.filter(keep);
  const urgent_cards = source.urgent_cards.filter(keep);
  const unseen_cards = source.unseen_cards.filter(keep);
  return {
    ...source,
    stream_queue,
    urgent_cards,
    unseen_cards,
    urgent_count: Math.max(0, (source.urgent_count ?? source.urgent_cards.length) - (source.urgent_cards.length - urgent_cards.length)),
    unseen_count: Math.max(0, (source.unseen_count ?? source.unseen_cards.length) - (source.unseen_cards.length - unseen_cards.length)),
  };
}

export function replaceCardInStream(source: StreamQueuePayload, updated: Card): StreamQueuePayload {
  const swap = (c: Card) => (c.id === updated.id ? updated : c);
  return {
    ...source,
    stream_queue: source.stream_queue.map(swap),
    urgent_cards: source.urgent_cards.map(swap),
    unseen_cards: source.unseen_cards.map(swap),
  };
}

export const buildFinalDrillEntries = (cards: readonly Card[], now = Date.now()): FinalDrillEntry[] =>
  cards.map((card) => ({ cardId: card.id, card, attempts: 1, addedAt: now }));

export const appendSkippedCardId = (prev: readonly string[], id: string): string[] => [
  ...prev.filter((item) => item !== id),
  id,
];

export const removeSkippedCardId = (prev: readonly string[], id: string): string[] =>
  prev.filter((item) => item !== id);
