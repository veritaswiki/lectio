import type { DistillationDraft } from '../../shared/semantic.ts';
import type { StructuredQueryAst } from '../../shared/structuredQuery.ts';
import type {
  Card,
  CardKind,
  CardRatingPreview,
  CircadianProfile,
  CurveComparison,
  ExamScheduleProjection,
  IncrementalTask,
  MemoryAnalyticsPayload,
  OcclusionMask,
  OcclusionMode,
  OutlinerNode,
  ReviewRating,
  ReviewSubmissionResult,
  SavedSubset,
  SemanticInsightsPayload,
  SleepLog,
  StreamQueuePayload,
  SubsetRule,
  SubsetTarget,
  Topic,
} from '../../shared/types.ts';
import { deleteRequest, patchJson, postJson, request, withQuery } from './http.ts';

export const memoryApi = {
  // ── Stream, Cards, Reviews & Analytics ──────────────────────────
  getStream: (params: {
    horizon_sec?: number;
    target_retention?: number;
    include_unseen?: boolean;
    topic_id?: string | null;
    stream_limit?: number;
  }) =>
    request<StreamQueuePayload>(
      withQuery('/api/stream', {
        horizon_sec: params.horizon_sec,
        target_retention: params.target_retention,
        include_unseen: params.include_unseen,
        topic_id: params.topic_id || undefined,
        stream_limit: params.stream_limit,
      }),
    ),

  getCards: () => request<Card[]>('/api/cards'),

  createCard: (input: {
    topic_id?: string | null;
    extract_id?: string | null;
    note_id?: string | null;
    kind: CardKind;
    front: string;
    back?: string;
    sync_key?: string | null;
    block_uid?: string | null;
    vocab_word_id?: string | null;
  }) => postJson<{ cards: Card[] }>('/api/cards', input),

  updateCard: (
    id: string,
    patch: Partial<{ front: string; back: string; suspended: number; topic_id: string | null }>,
  ) => patchJson<Card>(`/api/cards/${encodeURIComponent(id)}`, patch),

  deleteCard: (id: string) =>
    deleteRequest<{ deleted: string; rebuilt_reviews: number }>(
      `/api/cards/${encodeURIComponent(id)}`,
    ),

  forgetCard: (id: string) =>
    postJson<{ forgotten: string; deleted_reviews: number; rebuilt_reviews: number }>(
      `/api/cards/${encodeURIComponent(id)}/forget`,
    ),

  snoozeCards: (input: {
    card_ids?: string[];
    topic_id?: string | null;
    all?: boolean;
    days: number;
    spread?: boolean;
    target_retention?: number;
  }) =>
    postJson<{
      snoozed: number;
      cleared: number;
      days: number;
      first_at: number | null;
      last_at: number | null;
    }>('/api/cards/snooze', input),

  scheduleCard: (id: string, days: number) =>
    postJson<{ card: Card; scheduled_days: number; next_due_at: number }>(
      `/api/cards/${encodeURIComponent(id)}/schedule`,
      { days },
    ),

  getCardCurve: (cardId: string) =>
    request<CurveComparison>(`/api/cards/${encodeURIComponent(cardId)}/curve`),

  getCardRatingPreview: (cardId: string, targetRetention?: number) =>
    request<CardRatingPreview>(
      withQuery(`/api/cards/${encodeURIComponent(cardId)}/preview`, {
        target_retention: targetRetention,
      }),
    ),

  getMemoryAnalytics: (params?: {
    target_retention?: number;
    days?: number;
    forecast_days?: number;
  }) =>
    request<MemoryAnalyticsPayload>(
      withQuery('/api/memory/analytics', {
        target_retention: params?.target_retention,
        days: params?.days,
        forecast_days: params?.forecast_days,
      }),
    ),

  submitReview: (input: {
    card_id: string;
    rating: ReviewRating;
    duration_ms: number;
    target_retention?: number;
    include_unseen?: boolean;
    stream_limit?: number;
  }) => postJson<ReviewSubmissionResult>('/api/reviews', input),

  undoReview: (input?: { stream_limit?: number }) =>
    postJson<{ undone_card_id: string; remaining_undo_depth: number; stream: StreamQueuePayload }>(
      '/api/reviews/undo',
      input ?? {},
    ),

  createOcclusionCards: (input: {
    topic_id?: string | null;
    note_id?: string | null;
    image_url: string;
    image_width?: number;
    image_height?: number;
    mode: OcclusionMode;
    masks: OcclusionMask[];
    title?: string;
  }) => postJson<{ cards: Card[] }>('/api/cards/occlusion', input),

  advanceCards: (input: { count?: number; topic_id?: string | null }) =>
    postJson<{ advanced_count: number; card_ids: string[] }>('/api/cards/advance', input),

  getDrillCards: (mode: 'final_drill' | 'random_test', topicId?: string | null, limit = 25) =>
    request<Card[]>(
      withQuery('/api/stream/drill', {
        mode,
        limit,
        topic_id: topicId || undefined,
      }),
    ),

  triageLeechCard: (
    id: string,
    input: {
      action: 'split' | 'rewrite' | 'suspend';
      split_cards?: Array<{ front: string; back: string }>;
      front?: string;
      back?: string;
      mnemonic?: string;
      reset_history?: boolean;
    },
  ) =>
    postJson<{ action: string; updated_card: Card | null; created_cards: Card[] }>(
      `/api/cards/${encodeURIComponent(id)}/triage`,
      input,
    ),

  // ── Subsets & Saved Subsets ─────────────────────────────────────
  querySubset: (input: { target: SubsetTarget; rules: SubsetRule[] }) =>
    postJson<{ target: SubsetTarget; topics?: Topic[]; cards?: Card[]; count: number }>(
      '/api/subset/query',
      input,
    ),

  queryStructuredSubset: (input: { query: string; limit?: number }) =>
    postJson<{
      target: 'query';
      query: string;
      ast: StructuredQueryAst;
      blocks: Array<{
        block: OutlinerNode;
        linked_card_ids: string[];
        has_due_card: boolean;
        min_recall: number | null;
      }>;
      cards: Card[];
      count: number;
    }>('/api/subset/query', input),

  listSavedSubsets: () => request<SavedSubset[]>('/api/subsets'),

  createSavedSubset: (input: {
    name: string;
    target: SubsetTarget;
    rules: SubsetRule[];
    pinned?: boolean;
  }) => postJson<SavedSubset>('/api/subsets', input),

  deleteSavedSubset: (id: string) =>
    deleteRequest<{ deleted: string }>(`/api/subsets/${encodeURIComponent(id)}`),

  getSavedSubsetCards: (id: string) =>
    request<{ subset: SavedSubset; cards: Card[] }>(`/api/subsets/${encodeURIComponent(id)}/cards`),

  // ── Exam Scheduler, SleepChart & Incremental Tasks ──────────────
  listExams: () => request<ExamScheduleProjection[]>('/api/exams'),

  createExam: (input: {
    title: string;
    exam_date_ms: number;
    scope_topic_id?: string | null;
    target_retention?: number;
  }) => postJson<ExamScheduleProjection>('/api/exams', input),

  deleteExam: (id: string) =>
    deleteRequest<{ deleted: string }>(`/api/exams/${encodeURIComponent(id)}`),

  listSleepLogs: () => request<SleepLog[]>('/api/sleep/logs'),

  createSleepLog: (input: {
    sleep_start_ms: number;
    wake_end_ms: number;
    quality?: number;
    note?: string;
  }) => postJson<SleepLog>('/api/sleep/logs', input),

  getCircadianProfile: () => request<CircadianProfile>('/api/sleep/circadian'),

  listTasks: () => request<IncrementalTask[]>('/api/tasks'),

  createTask: (input: {
    title: string;
    value_score?: number;
    time_min?: number;
    priority?: number;
    topic_id?: string | null;
  }) => postJson<IncrementalTask>('/api/tasks', input),

  updateTask: (
    id: string,
    patch: Partial<{
      title: string;
      value_score: number;
      time_min: number;
      priority: number;
      status: 'open' | 'done';
    }>,
  ) => patchJson<IncrementalTask>(`/api/tasks/${encodeURIComponent(id)}`, patch),

  deleteTask: (id: string) =>
    deleteRequest<{ deleted: string }>(`/api/tasks/${encodeURIComponent(id)}`),

  // ── Semantic Insights & Distillation ────────────────────────────
  getSemanticInsights: () => request<SemanticInsightsPayload>('/api/semantic/insights'),

  distillText: (input: { text: string; title?: string; max_drafts?: number }) =>
    postJson<{ drafts: DistillationDraft[] }>('/api/semantic/distill', input),
};
