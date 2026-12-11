import { type Dispatch, type MutableRefObject, type SetStateAction, useCallback } from 'react';
import type { Card, DocBlock, GuestPreviewContentResult, Topic, WorkspaceSnapshot } from '../../shared/types.ts';

function splitBlocks(topicId: string, body: string): DocBlock[] {
  if (!body.trim()) return [];
  return body
    .split(/\n{2,}/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0)
    .map((text, ord) => ({ uid: `${topicId}_blk_${ord}`, ord, text }));
}

export function injectGuestTopicIntoSnapshot(
  prev: WorkspaceSnapshot,
  preview: GuestPreviewContentResult,
  nowMs = Date.now(),
): { snapshot: WorkspaceSnapshot; topic: Topic; newCards: Card[] } {
  const topic: Topic = {
    ...preview.topic,
    blocks: preview.topic.blocks && preview.topic.blocks.length > 0
      ? preview.topic.blocks
      : splitBlocks(preview.topic.id, preview.topic.body),
    body_loaded: true,
    card_count: preview.suggested_clozes.length,
  };
  const blocks = topic.blocks ?? [];
  const newCards: Card[] = preview.suggested_clozes.map((item, idx) => ({
    id: `guest_try_crd_${nowMs}_${idx}`,
    numeric_id: 9000 + prev.cards.length + idx + 1,
    topic_id: topic.id,
    extract_id: null,
    note_id: null,
    numeric_note_id: 9500 + prev.cards.length + idx + 1,
    numeric_deck_id: topic.numeric_deck_id,
    deck_name: topic.title,
    kind: 'cloze',
    cloze_index: 1,
    sync_key: null,
    front: item.front,
    back: item.back,
    context_breadcrumb: topic.title,
    block_uid: blocks[0]?.uid ?? null,
    vocab_word_id: null,
    reference: topic.reference,
    state: 0,
    due_at: nowMs,
    stability: null,
    difficulty: null,
    fsrs_retrievability: null,
    rwkv_recall: null,
    rwkv_interval_days: null,
    reps: 0,
    lapses: 0,
    last_review_at: null,
    suspended: 0,
    snoozed_until: 0,
    created_at: nowMs,
  }));

  const nextTopics = [topic, ...prev.topics.filter((t) => t.id !== topic.id)];
  const nextQueue = [topic, ...prev.reading_queue.filter((t) => t.id !== topic.id)];
  const nextCards = [...newCards, ...prev.cards];
  const nextUnseen = [...newCards, ...prev.stream.unseen_cards];
  const nextStreamQueue = [...prev.stream.urgent_cards, ...nextUnseen];

  return {
    topic,
    newCards,
    snapshot: {
      ...prev,
      topics: nextTopics,
      reading_queue: nextQueue,
      cards: nextCards,
      stream: {
        ...prev.stream,
        unseen_cards: nextUnseen,
        stream_queue: nextStreamQueue,
        unseen_count: nextUnseen.length,
      },
      telemetry: {
        ...prev.telemetry,
        due_topics_count: nextQueue.length,
        total_topics_count: nextQueue.length,
      },
    },
  };
}

export function appendGuestCardToState(
  prevSnapshot: WorkspaceSnapshot | null,
  prevCards: Card[],
  input: { topicId: string; front: string; back: string; kind: 'cloze' | 'qa'; blockUid?: string | null },
  nowMs = Date.now(),
): { snapshot: WorkspaceSnapshot | null; cards: Card[]; card: Card } {
  const topic = prevSnapshot?.topics.find((t) => t.id === input.topicId) ?? null;
  const card: Card = {
    id: `guest_crd_sel_${nowMs}`,
    numeric_id: 9800 + prevCards.length + 1,
    topic_id: input.topicId,
    extract_id: null,
    note_id: null,
    numeric_note_id: 9900 + prevCards.length + 1,
    numeric_deck_id: topic?.numeric_deck_id ?? 10,
    deck_name: topic?.title ?? 'Guest Preview',
    kind: input.kind,
    cloze_index: 1,
    sync_key: null,
    front: input.front,
    back: input.back,
    context_breadcrumb: topic?.title ?? 'Guest Preview',
    block_uid: input.blockUid ?? null,
    vocab_word_id: null,
    reference: topic?.reference ?? null,
    state: 0,
    due_at: nowMs,
    stability: null,
    difficulty: null,
    fsrs_retrievability: null,
    rwkv_recall: null,
    rwkv_interval_days: null,
    reps: 0,
    lapses: 0,
    last_review_at: null,
    suspended: 0,
    snoozed_until: 0,
    created_at: nowMs,
  };
  const nextCards = [card, ...prevCards];
  if (!prevSnapshot) return { snapshot: null, cards: nextCards, card };
  const nextUnseen = [card, ...prevSnapshot.stream.unseen_cards];
  const nextStreamQueue = [...prevSnapshot.stream.urgent_cards, ...nextUnseen];
  const nextTopics = prevSnapshot.topics.map((t) =>
    t.id === input.topicId ? { ...t, card_count: t.card_count + 1 } : t,
  );
  return {
    card,
    cards: nextCards,
    snapshot: {
      ...prevSnapshot,
      topics: nextTopics,
      cards: nextCards,
      stream: {
        ...prevSnapshot.stream,
        unseen_cards: nextUnseen,
        stream_queue: nextStreamQueue,
        unseen_count: nextUnseen.length,
      },
    },
  };
}

export function useGuestPreviewActions(opts: {
  guestModeRef: MutableRefObject<boolean>;
  setSnapshot: Dispatch<SetStateAction<WorkspaceSnapshot | null>>;
  setCards: Dispatch<SetStateAction<Card[]>>;
  cacheTopicBody: (topic: Topic) => void;
  focusTopicInReader: (topicId: string, title: string) => void;
}) {
  const { guestModeRef, setSnapshot, setCards, cacheTopicBody, focusTopicInReader } = opts;

  const injectGuestPreviewTopic = useCallback(
    (preview: GuestPreviewContentResult) => {
      if (!guestModeRef.current) return null;
      let createdTopic: Topic | null = null;
      let createdCards: Card[] = [];
      setSnapshot((prev) => {
        if (!prev) return prev;
        const next = injectGuestTopicIntoSnapshot(prev, preview);
        createdTopic = next.topic;
        createdCards = next.newCards;
        return next.snapshot;
      });
      if (createdTopic) {
        const topicObj: Topic = createdTopic;
        cacheTopicBody(topicObj);
        if (createdCards.length > 0) setCards((prev) => [...createdCards, ...prev]);
        focusTopicInReader(topicObj.id, topicObj.title);
      }
      return createdTopic;
    },
    [cacheTopicBody, focusTopicInReader, guestModeRef, setCards, setSnapshot],
  );

  const addGuestPreviewCard = useCallback(
    (input: { topicId: string; front: string; back: string; kind: 'cloze' | 'qa'; blockUid?: string | null }) => {
      if (!guestModeRef.current) return null;
      let created: Card | null = null;
      setSnapshot((prevSnap) => {
        let nextSnap = prevSnap;
        setCards((prevCards) => {
          const res = appendGuestCardToState(prevSnap, prevCards, input);
          created = res.card;
          nextSnap = res.snapshot;
          return res.cards;
        });
        return nextSnap;
      });
      return created;
    },
    [guestModeRef, setCards, setSnapshot],
  );

  return { injectGuestPreviewTopic, addGuestPreviewCard };
}
