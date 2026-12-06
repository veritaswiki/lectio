import { DAY_MS } from '../../shared/constants.ts';
import type {
  AtomicNote,
  Card,
  DocBlock,
  EngineStatus,
  Extract,
  ReadingTelemetry,
  StreamQueuePayload,
  Topic,
  WorkspaceSnapshot,
} from '../../shared/types.ts';
import { SYMBIOTE_TEXTBOOK } from '../textbook.ts';

function splitPreviewBlocks(topicId: string, body: string): DocBlock[] {
  if (!body.trim()) return [];
  return body
    .split(/\n{2,}/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0)
    .map((text, ord) => ({
      uid: `${topicId}_blk_${ord}`,
      ord,
      text,
    }));
}

let cachedGuestSnapshot: WorkspaceSnapshot | null = null;

/**
 * Strictly read-only, in-memory starter preview snapshot for unauthenticated hosted guests.
 * Zero SQLite writes, zero tenant creation, zero synthetic card pollution.
 */
export function buildGuestPreviewSnapshot(nowMs = Date.now()): WorkspaceSnapshot {
  const baseCreated = nowMs - 7 * DAY_MS;
  const topicByKey = new Map<string, Topic>();
  const topics: Topic[] = [];

  SYMBIOTE_TEXTBOOK.topics.forEach((seed, idx) => {
    const id = `guest_top_${seed.key}`;
    const parentId = seed.parentKey ? (topicByKey.get(seed.parentKey)?.id ?? null) : null;
    const isFolder = seed.is_folder ? 1 : 0;
    const blocks = isFolder ? [] : splitPreviewBlocks(id, seed.body);
    const topic: Topic = {
      id,
      numeric_deck_id: 10 + idx,
      parent_id: parentId,
      title: seed.title,
      body: seed.body,
      source_kind: 'starter',
      source_path: null,
      reference: seed.reference,
      is_folder: isFolder,
      is_concept: seed.is_concept ? 1 : 0,
      tree_order: seed.tree_order,
      priority: seed.priority,
      a_factor: seed.a_factor,
      interval_days: seed.interval_days,
      due_at: nowMs - 3_600_000,
      read_at: null,
      read_offset: seed.read_offset,
      read_point_text: null,
      review_count: 0,
      dwell_ms: 0,
      pinned: 0,
      status: 'open',
      created_at: baseCreated,
      updated_at: baseCreated,
      last_edited_at: 0,
      extract_count: 0,
      card_count: 0,
      blocks,
      links_in: [],
      body_loaded: true,
    };
    topicByKey.set(seed.key, topic);
    topics.push(topic);
  });

  const extractByKey = new Map<string, Extract>();
  const extracts: Extract[] = [];
  SYMBIOTE_TEXTBOOK.extracts.forEach((seed, idx) => {
    const topic = topicByKey.get(seed.topicKey);
    if (!topic) return;
    const blocks = topic.blocks ?? [];
    const anchor = blocks[seed.block_index] ?? blocks[0];
    const extract: Extract = {
      id: `guest_ext_${seed.key}`,
      topic_id: topic.id,
      parent_extract_id: null,
      text: seed.text,
      note_annotation: seed.note_annotation,
      chars_offset: 0,
      block_index: anchor ? anchor.ord : seed.block_index,
      block_uid: anchor ? anchor.uid : null,
      ord: idx + 1,
      status: 'promoted',
      created_at: baseCreated + 600_000,
      card_count: 0,
    };
    topic.extract_count += 1;
    extractByKey.set(seed.key, extract);
    extracts.push(extract);
  });

  const cards: Card[] = [];
  SYMBIOTE_TEXTBOOK.cards.forEach((seed, idx) => {
    const topic = topicByKey.get(seed.topicKey);
    if (!topic) return;
    const ex = seed.extractKey ? extractByKey.get(seed.extractKey) : undefined;
    const reviews = seed.initialReviews ?? [];
    const hasReviews = reviews.length > 0;
    const lastRev = hasReviews ? reviews[reviews.length - 1] : undefined;
    const lastReviewAt = lastRev ? Math.round(nowMs - lastRev.daysAgo * DAY_MS) : null;
    const stability = hasReviews ? 5.2 + idx * 0.9 : null;
    const difficulty = hasReviews ? 5.0 : null;
    const retrievability = hasReviews ? Math.max(0.76, Math.min(0.95, 0.84 + (idx % 3) * 0.04)) : null;

    const card: Card = {
      id: `guest_crd_${seed.key}`,
      numeric_id: 101 + idx,
      topic_id: topic.id,
      extract_id: ex?.id ?? null,
      note_id: null,
      numeric_note_id: 1000 + idx,
      numeric_deck_id: topic.numeric_deck_id,
      deck_name: topic.title,
      kind: seed.kind,
      cloze_index: 1,
      sync_key: null,
      front: seed.front,
      back: seed.back,
      context_breadcrumb: ex ? `${topic.title} ▸ 摘录` : topic.title,
      block_uid: ex?.block_uid ?? null,
      vocab_word_id: null,
      reference: topic.reference || null,
      state: hasReviews ? 2 : 0,
      due_at: hasReviews ? nowMs - 1_800_000 : baseCreated + 900_000,
      stability,
      difficulty,
      fsrs_retrievability: retrievability,
      rwkv_recall: null,
      rwkv_interval_days: null,
      reps: reviews.length,
      lapses: 0,
      last_review_at: lastReviewAt,
      suspended: 0,
      snoozed_until: 0,
      created_at: baseCreated + 900_000,
    };
    topic.card_count += 1;
    if (ex) ex.card_count += 1;
    cards.push(card);
  });

  const notes: AtomicNote[] = SYMBIOTE_TEXTBOOK.notes.map((seed, idx) => {
    const topic = topicByKey.get(seed.topicKey);
    return {
      id: `guest_not_${idx + 1}`,
      numeric_id: 2000 + idx,
      topic_id: topic?.id ?? null,
      title: seed.title,
      body: seed.body,
      tags: seed.tags,
      revision_count: 1,
      created_at: baseCreated + 1_200_000,
      updated_at: baseCreated + 1_200_000,
      generated_card_count: 0,
      links_out: [],
      links_in: [],
    };
  });

  const readingQueue = topics
    .filter((t) => !t.is_folder)
    .sort((a, b) => b.priority - a.priority || a.tree_order - b.tree_order);

  const urgentCards = cards.filter((c) => c.reps > 0 && (c.fsrs_retrievability ?? 0) < 0.9);
  const unseenCards = cards.filter((c) => c.reps === 0);
  const stableCards = cards.filter((c) => c.reps > 0 && (c.fsrs_retrievability ?? 1) >= 0.9);
  const streamQueue = [...urgentCards, ...unseenCards];

  const stream: StreamQueuePayload = {
    query_timestamp_ms: nowMs,
    horizon_offset_sec: 0,
    target_retention: 0.9,
    include_unseen: true,
    urgent_cards: urgentCards,
    unseen_cards: unseenCards,
    stable_cards: stableCards,
    stream_queue: streamQueue,
    urgent_count: urgentCards.length,
    unseen_count: unseenCards.length,
    stable_count: stableCards.length,
    engine_latency_ms: 0,
  };

  const defaultHookSeed = SYMBIOTE_TEXTBOOK.topics.find((t) => t.is_default_hook);
  const defaultHookId = defaultHookSeed
    ? (topicByKey.get(defaultHookSeed.key)?.id ?? null)
    : (topicByKey.get(SYMBIOTE_TEXTBOOK.rootKey)?.id ?? null);

  const engine: EngineStatus = {
    active_mode: 'fsrs-6',
    requested_mode: 'fsrs-6',
    effective_mode: 'fsrs-6',
    degraded: false,
    degraded_reason: null,
    worker_alive: false,
    model_name: 'FSRS-6 (Guest Preview)',
    model_version: 'fsrs',
    parameter_count: 21,
    supports_curves: false,
    gpu_predict_available: false,
    state_precision: 'fp32',
    registered_cards: cards.length,
    processed_review_count: 0,
    undo_depth: 0,
    last_latency_ms: 0,
    data_dir: '',
    db_path: '',
    mirror_dir: '',
    mirror_file_count: 0,
    available_models: [
      {
        mode: 'fsrs-6',
        label: 'FSRS-6',
        version: '6.0',
        params: '21 params',
        supports_instant: true,
        supports_curve: false,
      },
    ],
  };

  const telemetry: ReadingTelemetry = {
    today_dwell_ms: 0,
    today_topics_advanced: 0,
    today_extracts_created: 0,
    today_cards_created: 0,
    today_reviews_completed: 0,
    due_topics_count: readingQueue.length,
    total_topics_count: readingQueue.length,
    total_extracts_count: extracts.length,
    total_cards_count: cards.length,
    cards_from_reading_ratio: cards.length > 0 ? 1 : 0,
    daily_reading_budget: 20,
    target_retention: 0.9,
    read_font_size: 17,
    read_leading: 1.85,
    ui_font_scale: 1,
    read_font_family: 'serif',
    read_font_custom_family: '',
    active_hook_topic_id: defaultHookId,
    trash_count: 0,
    undo_available: 0,
    redo_available: 0,
    last_undo_label: null,
    last_redo_label: null,
  };

  return {
    engine,
    telemetry,
    topics,
    reading_queue: readingQueue,
    extracts,
    cards,
    cards_loaded: true,
    stream,
    notes,
    external_folders: [],
  };
}

export function getGuestPreviewSnapshot(): WorkspaceSnapshot {
  if (!cachedGuestSnapshot) {
    cachedGuestSnapshot = buildGuestPreviewSnapshot();
  }
  return cachedGuestSnapshot;
}
