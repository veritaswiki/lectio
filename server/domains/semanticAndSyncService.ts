import crypto from 'node:crypto';
import {
  buildSyncDeltaBundle,
  hlcCreate,
  hlcTick,
  isSyncEntityType,
  materializeCausalEntities,
  mergeCausalEvents,
  verifyBundleChecksum,
  type CausalSyncEvent,
  type MaterializedCausalState,
  type SyncDeltaBundle,
  type SyncEntityType,
  type SyncOp,
} from '../../shared/causalSync.ts';
import { extractWikiLinks } from '../../shared/parser.ts';
import {
  detectDuplicateCards,
  draftDistillationSuggestions,
  recommendConceptLinks,
  type DistillationDraft,
} from '../../shared/semantic.ts';
import type {
  ReviewRating,
  SemanticInsightsPayload,
  SyncStatusPayload,
} from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import {
  MAX_SAFE_TIMESTAMP_MS,
  SQL_IN_CHUNK_SIZE,
  sanitizeReviewDurationMs,
  sanitizeTimestampMs,
} from '../db/contextHelpers.ts';
import { safeParseJson, type CardRow, type ReviewLogRow } from '../db/rows.ts';
import { ValidationError } from '../errors.ts';
import { listCardsWithLiveRecall } from './cardsService.ts';
import { rebuildEngine } from './engineService.ts';

interface SyncEventRow {
  event_id: string;
  hlc_ts: number;
  device_id: string;
  entity_type: string;
  entity_id: string;
  op: string;
  payload_json: string;
}

interface SemanticDocRow {
  id: string;
  title: string;
  body: string;
}

interface ReplayReviewEntry {
  rating: ReviewRating;
  duration_ms: number;
  reviewed_at: number;
}

function sanitizeSyncRating(raw: unknown): ReviewRating {
  if (raw === undefined || raw === null || raw === '') return 3;
  const n = Number(raw);
  if (!Number.isFinite(n)) return 3;
  return Math.max(1, Math.min(4, Math.round(n))) as ReviewRating;
}

function sanitizeSyncReviewedAt(raw: unknown, fallbackHlc: number, minTs: number): number {
  const fallback =
    Number.isFinite(fallbackHlc) && fallbackHlc > 0 && fallbackHlc <= MAX_SAFE_TIMESTAMP_MS
      ? Math.round(fallbackHlc)
      : Date.now();
  const parsed = raw !== undefined && raw !== null && raw !== '' ? Number(raw) : Number.NaN;
  const ts =
    Number.isFinite(parsed) && parsed > 0 && parsed <= MAX_SAFE_TIMESTAMP_MS
      ? Math.round(parsed)
      : fallback;
  const safeMin =
    Number.isFinite(minTs) && minTs >= 0 && minTs <= MAX_SAFE_TIMESTAMP_MS ? Math.round(minTs) : 0;
  return Math.min(MAX_SAFE_TIMESTAMP_MS, Math.max(ts, safeMin));
}

function queryChunkedJsonIn<T>(ctx: StoreContext, sql: string, ids: readonly string[]): T[] {
  if (ids.length === 0) return [];
  const out: T[] = [];
  for (let i = 0; i < ids.length; i += SQL_IN_CHUNK_SIZE) {
    const slice = ids.slice(i, i + SQL_IN_CHUNK_SIZE);
    out.push(...ctx.queryAll<T>(sql, JSON.stringify(slice)));
  }
  return out;
}

function compareReplayEntries(a: ReplayReviewEntry, b: ReplayReviewEntry): number {
  if (a.reviewed_at !== b.reviewed_at) return a.reviewed_at - b.reviewed_at;
  if (a.rating !== b.rating) return a.rating - b.rating;
  return a.duration_ms - b.duration_ms;
}

function applyFsrsStepAndRecord(
  ctx: StoreContext,
  cardRow: CardRow,
  entry: ReplayReviewEntry,
  insertReviewLog: ReturnType<StoreContext['stmt']>,
): void {
  const fsrsOutcome = ctx.engine.evaluateFsrs(
    cardRow,
    entry.rating,
    entry.reviewed_at,
    entry.duration_ms,
    null,
  );
  const fsrsAfter = fsrsOutcome.card;
  const rawDue = fsrsAfter.due.getTime();
  const nextDueAt = sanitizeTimestampMs(rawDue, entry.reviewed_at);
  const reviewId = ctx.nextSeq('review', 100);
  insertReviewLog.run(
    reviewId,
    cardRow.id,
    cardRow.numeric_id,
    entry.rating,
    entry.duration_ms,
    cardRow.state,
    cardRow.due_at,
    cardRow.stability,
    cardRow.difficulty,
    cardRow.reps,
    cardRow.lapses,
    cardRow.learning_steps,
    cardRow.scheduled_days,
    cardRow.last_review_at,
    entry.reviewed_at,
  );
  cardRow.state = fsrsAfter.state;
  cardRow.due_at = nextDueAt;
  cardRow.stability = Number.isFinite(fsrsAfter.stability) ? fsrsAfter.stability : null;
  cardRow.difficulty = Number.isFinite(fsrsAfter.difficulty) ? fsrsAfter.difficulty : null;
  cardRow.reps = fsrsAfter.reps;
  cardRow.lapses = fsrsAfter.lapses;
  cardRow.learning_steps = fsrsAfter.learning_steps;
  cardRow.scheduled_days = Number.isFinite(fsrsAfter.scheduled_days) ? fsrsAfter.scheduled_days : 0;
  cardRow.last_review_at = entry.reviewed_at;
}

function normalizeCardRow(r: CardRow): CardRow {
  return {
    ...r,
    id: String(r.id),
    numeric_id: Number(r.numeric_id),
    state: Number(r.state),
    due_at: Number(r.due_at),
    stability: r.stability !== null && r.stability !== undefined ? Number(r.stability) : null,
    difficulty: r.difficulty !== null && r.difficulty !== undefined ? Number(r.difficulty) : null,
    reps: Number(r.reps),
    lapses: Number(r.lapses),
    learning_steps: Number(r.learning_steps),
    scheduled_days: Number(r.scheduled_days),
    last_review_at:
      r.last_review_at !== null && r.last_review_at !== undefined ? Number(r.last_review_at) : null,
    created_at: Number(r.created_at),
  };
}

export function getOrCreateDeviceId(ctx: StoreContext): string {
  const existing = ctx.getSetting('device_id').trim();
  if (existing) return existing;
  const created = `dev_${crypto.randomBytes(6).toString('hex')}`;
  ctx.setSetting('device_id', created);
  return created;
}

export function appendCausalEvent(
  ctx: StoreContext,
  input: {
    entity_type: SyncEntityType;
    entity_id: string;
    op: SyncOp;
    payload: Record<string, unknown>;
    hlc_ts?: number;
  },
): CausalSyncEvent {
  if (!isSyncEntityType(input.entity_type)) {
    throw new ValidationError(`不支持的同步实体类型：${String(input.entity_type)}`);
  }
  if (
    input.hlc_ts !== undefined &&
    (typeof input.hlc_ts !== 'number' ||
      !Number.isFinite(input.hlc_ts) ||
      input.hlc_ts < 0 ||
      input.hlc_ts > MAX_SAFE_TIMESTAMP_MS)
  ) {
    throw new ValidationError(`无效的 HLC 时间戳：${String(input.hlc_ts)}`);
  }
  const deviceId = getOrCreateDeviceId(ctx);
  const now = input.hlc_ts !== undefined ? Math.round(input.hlc_ts) : Date.now();
  const prevRow = ctx.queryGet<{ max_hlc: number }>('SELECT COALESCE(MAX(hlc_ts), 0) AS max_hlc FROM sync_events');
  const prevWall = Number(prevRow?.max_hlc ?? 0);
  const ticked = hlcTick(hlcCreate(deviceId, prevWall, 0), now);
  const hlc = Math.max(ticked.wallMs, prevWall + 1);
  const eventId = `ev_${hlc}_${crypto.randomBytes(4).toString('hex')}`;

  ctx.execRun(
    `INSERT OR IGNORE INTO sync_events (event_id, hlc_ts, device_id, entity_type, entity_id, op, payload_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    eventId,
    hlc,
    deviceId,
    input.entity_type,
    input.entity_id,
    input.op,
    JSON.stringify(input.payload),
  );

  return {
    event_id: eventId,
    hlc_ts: hlc,
    device_id: deviceId,
    entity_type: input.entity_type,
    entity_id: input.entity_id,
    op: input.op,
    payload: input.payload,
  };
}

export async function getSemanticInsights(
  ctx: StoreContext,
  opts?: { sourceTopicId?: string; threshold?: number },
): Promise<SemanticInsightsPayload> {
  const cards = await listCardsWithLiveRecall(ctx);
  const duplicateCards = detectDuplicateCards(cards, {
    threshold: opts?.threshold ?? 0.48,
    limit: 20,
  });

  const topicRows = ctx.queryAll<SemanticDocRow>(
    `SELECT id, title, body
     FROM topics
     WHERE is_folder = 0
     ORDER BY pinned DESC, priority DESC, created_at DESC`,
  );
  const noteRows = ctx.queryAll<SemanticDocRow>(
    `SELECT id, title, body
     FROM notes
     ORDER BY updated_at DESC`,
  );

  const docs = [
    ...topicRows.map((t) => {
      const body = String(t.body ?? '');
      return {
        id: String(t.id),
        title: String(t.title ?? ''),
        body,
        kind: 'topic' as const,
        existingLinks: extractWikiLinks(body),
      };
    }),
    ...noteRows.map((n) => {
      const body = String(n.body ?? '');
      return {
        id: String(n.id),
        title: String(n.title ?? ''),
        body,
        kind: 'note' as const,
        existingLinks: extractWikiLinks(body),
      };
    }),
  ];

  const conceptLinks = recommendConceptLinks(docs, {
    sourceId: opts?.sourceTopicId,
    threshold: 0.22,
    limit: 16,
  });

  return {
    scanned_cards: cards.length,
    duplicate_cards: duplicateCards,
    concept_links: conceptLinks,
  };
}

export function getDistillationDrafts(text: string): DistillationDraft[] {
  return draftDistillationSuggestions(text);
}

export function getSyncStatus(ctx: StoreContext): SyncStatusPayload {
  const deviceId = getOrCreateDeviceId(ctx);
  const stats = ctx.queryGet<{ total: number; reviews: number; latest_hlc: number }>(
    `SELECT
       COUNT(*) AS total,
       SUM(CASE WHEN entity_type = 'review' THEN 1 ELSE 0 END) AS reviews,
       COALESCE(MAX(hlc_ts), 0) AS latest_hlc
     FROM sync_events`,
  );
  const lastMergedRaw = ctx.getSetting('sync_last_merged_at');
  const precision = ctx.getSetting('rwkv_state_precision') === 'fp32' ? 'fp32' : 'fp16';
  const activeWindow = Math.max(
    500,
    Math.min(50_000, Number.parseInt(ctx.getSetting('rwkv_active_window') || '2500', 10) || 2500),
  );

  return {
    device_id: deviceId,
    total_events: Number(stats?.total ?? 0),
    review_events: Number(stats?.reviews ?? 0),
    latest_hlc: Number(stats?.latest_hlc ?? 0),
    last_merged_at: lastMergedRaw ? Number(lastMergedRaw) : null,
    state_precision: precision,
    active_window_limit: activeWindow,
  };
}

export function updateEngineScaleConfig(
  ctx: StoreContext,
  input: { state_precision?: 'fp16' | 'fp32'; active_window_limit?: number },
): SyncStatusPayload {
  if (input.state_precision === 'fp16' || input.state_precision === 'fp32') {
    ctx.setSetting('rwkv_state_precision', input.state_precision);
  }
  if (typeof input.active_window_limit === 'number' && Number.isFinite(input.active_window_limit)) {
    const clamped = Math.max(500, Math.min(50_000, Math.round(input.active_window_limit)));
    ctx.setSetting('rwkv_active_window', String(clamped));
  }
  return getSyncStatus(ctx);
}

export function exportCausalDelta(ctx: StoreContext, sinceHlc = 0): SyncDeltaBundle {
  if (typeof sinceHlc !== 'number' || !Number.isFinite(sinceHlc) || sinceHlc < 0) {
    throw new ValidationError(`无效的同步起始水位 since_hlc：${String(sinceHlc)}`);
  }
  const deviceId = getOrCreateDeviceId(ctx);
  const rows = ctx.queryAll<SyncEventRow>(
    'SELECT * FROM sync_events WHERE hlc_ts > ? ORDER BY hlc_ts ASC, event_id ASC',
    sinceHlc,
  );
  const events: CausalSyncEvent[] = rows
    .filter((r) => isSyncEntityType(r.entity_type))
    .map((r) => ({
      event_id: String(r.event_id),
      hlc_ts: Number(r.hlc_ts),
      device_id: String(r.device_id),
      entity_type: r.entity_type as SyncEntityType,
      entity_id: String(r.entity_id),
      op: r.op as SyncOp,
      payload: safeParseJson<Record<string, unknown>>(r.payload_json, {}),
    }));
  return buildSyncDeltaBundle(deviceId, events, sinceHlc);
}

export async function mergeCausalDelta(
  ctx: StoreContext,
  bundle: SyncDeltaBundle,
): Promise<{
  applied_count: number;
  duplicate_count: number;
  replayed_engine: boolean;
  latest_hlc: number;
}> {
  if (!bundle || !Array.isArray(bundle.events)) {
    throw new ValidationError('同步数据包格式无效：缺少 events 数组');
  }
  if (
    bundle.since_hlc !== undefined &&
    (typeof bundle.since_hlc !== 'number' ||
      !Number.isFinite(bundle.since_hlc) ||
      bundle.since_hlc < 0)
  ) {
    throw new ValidationError('同步数据包格式无效：since_hlc 必须为非负有限数值');
  }
  if (typeof bundle.checksum === 'string' && bundle.checksum.trim().length > 0) {
    if (!verifyBundleChecksum(bundle)) {
      throw new ValidationError('同步数据包校验和验证失败');
    }
  }

  const incomingIds = Array.from(
    new Set(
      bundle.events
        .map((e) => (e && typeof e.event_id === 'string' ? e.event_id : ''))
        .filter((id) => id.length > 0),
    ),
  );
  const matchedRows = queryChunkedJsonIn<SyncEventRow>(
    ctx,
    `SELECT event_id, hlc_ts, device_id, entity_type, entity_id, op, payload_json
     FROM sync_events WHERE event_id IN (SELECT value FROM json_each(?))`,
    incomingIds,
  );
  const existingLocalEvents: CausalSyncEvent[] = matchedRows.map((r) => ({
    event_id: String(r.event_id),
    hlc_ts: Number(r.hlc_ts),
    device_id: String(r.device_id),
    entity_type: r.entity_type as SyncEntityType,
    entity_id: String(r.entity_id),
    op: r.op as SyncOp,
    payload: safeParseJson<Record<string, unknown>>(r.payload_json, {}),
  }));

  const merged = mergeCausalEvents(existingLocalEvents, bundle.events);

  if (merged.newly_added.length > 0) {
    ctx.inTransaction(() => {
      const insertEv = ctx.stmt(
        `INSERT OR IGNORE INTO sync_events (event_id, hlc_ts, device_id, entity_type, entity_id, op, payload_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      const insertReviewLog = ctx.stmt(
        `INSERT INTO review_log (
          id, card_id, numeric_card_id, rating, duration_ms,
          state_before, due_before, stability_before, difficulty_before,
          reps_before, lapses_before, learning_steps_before, scheduled_days_before,
          last_review_before, pre_rwkv_recall, reviewed_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)`,
      );
      const updateCardFsrs = ctx.stmt(
        `UPDATE cards SET
          state = ?, due_at = ?, stability = ?, difficulty = ?,
          reps = ?, lapses = ?, learning_steps = ?, scheduled_days = ?, last_review_at = ?
         WHERE id = ?`,
      );
      const selectCardLogs = ctx.stmt(
        'SELECT * FROM review_log WHERE card_id = ? ORDER BY reviewed_at ASC, id ASC',
      );
      const deleteCardLogs = ctx.stmt('DELETE FROM review_log WHERE card_id = ?');

      const reviewCardIds = Array.from(
        new Set(
          merged.newly_added
            .filter((ev) => ev.entity_type === 'review' && ev.op === 'append')
            .map((ev) => ev.entity_id),
        ),
      );
      const cardRows = queryChunkedJsonIn<CardRow>(
        ctx,
        'SELECT * FROM cards WHERE id IN (SELECT value FROM json_each(?))',
        reviewCardIds,
      );
      const cardMap = new Map<string, CardRow>();
      for (const r of cardRows) {
        cardMap.set(String(r.id), normalizeCardRow(r));
      }

      const outOfOrderByCard = new Map<string, ReplayReviewEntry[]>();

      for (const ev of merged.newly_added) {
        insertEv.run(
          ev.event_id,
          ev.hlc_ts,
          ev.device_id,
          ev.entity_type,
          ev.entity_id,
          ev.op,
          JSON.stringify(ev.payload ?? {}),
        );

        if (ev.entity_type === 'review' && ev.op === 'append') {
          const cardRow = cardMap.get(ev.entity_id);
          if (cardRow) {
            const payload = ev.payload && typeof ev.payload === 'object' ? ev.payload : {};
            const rating = sanitizeSyncRating(payload.rating);
            const durationMs = sanitizeReviewDurationMs(payload.duration_ms);
            const reviewedAt = sanitizeSyncReviewedAt(payload.reviewed_at, ev.hlc_ts, 0);
            const queued = outOfOrderByCard.get(cardRow.id);
            if (queued) {
              queued.push({ rating, duration_ms: durationMs, reviewed_at: reviewedAt });
            } else if (cardRow.last_review_at !== null && reviewedAt < cardRow.last_review_at) {
              outOfOrderByCard.set(cardRow.id, [
                { rating, duration_ms: durationMs, reviewed_at: reviewedAt },
              ]);
            } else {
              applyFsrsStepAndRecord(
                ctx,
                cardRow,
                { rating, duration_ms: durationMs, reviewed_at: reviewedAt },
                insertReviewLog,
              );
              updateCardFsrs.run(
                cardRow.state,
                cardRow.due_at,
                cardRow.stability,
                cardRow.difficulty,
                cardRow.reps,
                cardRow.lapses,
                cardRow.learning_steps,
                cardRow.scheduled_days,
                cardRow.last_review_at,
                cardRow.id,
              );
            }
          }
        }
      }

      for (const [cardId, addedEntries] of outOfOrderByCard) {
        const cardRow = cardMap.get(cardId);
        if (!cardRow) continue;
        const existingLogs = selectCardLogs.all(cardId) as unknown as ReviewLogRow[];
        const firstLog = existingLogs[0];
        if (firstLog) {
          cardRow.state = Number(firstLog.state_before);
          cardRow.due_at = Number(firstLog.due_before);
          cardRow.stability =
            firstLog.stability_before !== null && firstLog.stability_before !== undefined
              ? Number(firstLog.stability_before)
              : null;
          cardRow.difficulty =
            firstLog.difficulty_before !== null && firstLog.difficulty_before !== undefined
              ? Number(firstLog.difficulty_before)
              : null;
          cardRow.reps = Number(firstLog.reps_before);
          cardRow.lapses = Number(firstLog.lapses_before);
          cardRow.learning_steps = Number(firstLog.learning_steps_before);
          cardRow.scheduled_days = Number(firstLog.scheduled_days_before);
          cardRow.last_review_at =
            firstLog.last_review_before !== null && firstLog.last_review_before !== undefined
              ? Number(firstLog.last_review_before)
              : null;
        }
        const combined: ReplayReviewEntry[] = [
          ...existingLogs.map((l) => ({
            rating: sanitizeSyncRating(l.rating),
            duration_ms: sanitizeReviewDurationMs(l.duration_ms),
            reviewed_at: sanitizeTimestampMs(l.reviewed_at, 0),
          })),
          ...addedEntries,
        ].sort(compareReplayEntries);

        deleteCardLogs.run(cardId);
        for (const entry of combined) {
          applyFsrsStepAndRecord(ctx, cardRow, entry, insertReviewLog);
        }
        updateCardFsrs.run(
          cardRow.state,
          cardRow.due_at,
          cardRow.stability,
          cardRow.difficulty,
          cardRow.reps,
          cardRow.lapses,
          cardRow.learning_steps,
          cardRow.scheduled_days,
          cardRow.last_review_at,
          cardRow.id,
        );
      }

      ctx.setSetting('sync_last_merged_at', String(Date.now()));
    });
  } else {
    ctx.setSetting('sync_last_merged_at', String(Date.now()));
  }
  let replayed = false;
  if (merged.requires_engine_replay && merged.newly_added.length > 0) {
    try {
      await rebuildEngine(ctx);
      replayed = true;
    } catch {
      replayed = false;
    }
  }
  ctx.bumpPredictionEpoch();

  return {
    applied_count: merged.newly_added.length,
    duplicate_count: merged.duplicate_count,
    replayed_engine: replayed,
    latest_hlc: merged.latest_hlc,
  };
}

export function materializeSyncState(ctx: StoreContext, sinceHlc = 0): MaterializedCausalState {
  const bundle = exportCausalDelta(ctx, sinceHlc);
  return materializeCausalEntities(bundle.events);
}
