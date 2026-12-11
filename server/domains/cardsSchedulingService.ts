import { DAY_MS } from '../../shared/constants.ts';
import { clampScheduleDays } from '../../shared/supermemo18.ts';
import type { Card } from '../../shared/types.ts';
import { SQL_IN_CHUNK_SIZE } from '../config.ts';
import type { StoreContext } from '../db/context.ts';
import type { CardRow, CountRow, IdRow } from '../db/rows.ts';
import { NotFoundError, ValidationError } from '../errors.ts';
import { getFsrsKernel } from '../scheduler/fsrsAdapter.ts';
import {
  effectiveRecall,
  listCardsWithLiveRecall,
  selectCompactCards,
} from './cardsQueryService.ts';
import { withCardsUndo } from './cardsSyncService.ts';
import { rebuildEngine } from './engineService.ts';
import { captureCardFullSnapshot, recordUndoAction } from './safetyService.ts';
import { topicScopeIds } from './topicsService.ts';

const SNOOZE_BATCH_LIMIT = Math.max(SQL_IN_CHUNK_SIZE, 1000);
const SQL_BATCH_UNSNOOZE = 'UPDATE cards SET snoozed_until = 0 WHERE id IN (SELECT value FROM json_each(?))';
const SQL_BATCH_SNOOZE = 'UPDATE cards SET snoozed_until = ? WHERE id IN (SELECT value FROM json_each(?))';

interface SnoozeCandidate {
  id: string;
  recall: number | null;
  created_at: number;
  snoozed_until: number;
  reps: number;
}

function batchUpdateSnooze(ctx: StoreContext, until: number, ids: ReadonlyArray<string>): void {
  if (ids.length === 0) return;
  const stmt = ctx.stmt(until === 0 ? SQL_BATCH_UNSNOOZE : SQL_BATCH_SNOOZE);
  for (let offset = 0; offset < ids.length; offset += SNOOZE_BATCH_LIMIT) {
    const chunk = ids.slice(offset, offset + SNOOZE_BATCH_LIMIT);
    if (until === 0) {
      stmt.run(JSON.stringify(chunk));
    } else {
      stmt.run(until, JSON.stringify(chunk));
    }
  }
}

function collectCompactSnoozeCandidates(
  ctx: StoreContext,
  now: number,
  wanted: ReadonlySet<string> | null,
  scopeIds: ReadonlySet<string> | null,
): SnoozeCandidate[] {
  const compact = selectCompactCards(ctx);
  const kernel = getFsrsKernel(ctx.engine.fsrsEngine);
  const invDayMs = 1 / DAY_MS;
  const out: SnoozeCandidate[] = [];

  for (let i = 0; i < compact.length; i += 1) {
    const c = compact[i]!;
    if (c.suspended) continue;
    if (wanted ? !wanted.has(c.id) : scopeIds ? c.topic_id === null || !scopeIds.has(c.topic_id) : false) {
      continue;
    }
    let recall: number | null = null;
    if (c.reps > 0 && c.stability !== null && c.stability > 0 && c.last_review_at !== null) {
      const dt = (now - c.last_review_at) * invDayMs;
      const val = kernel.forgettingCurve(c.stability, dt > 0 ? dt : 0);
      if (Number.isFinite(val)) recall = Math.round(val * 1e6) / 1e6;
    }
    out.push({
      id: c.id,
      recall,
      created_at: c.created_at,
      snoozed_until: c.snoozed_until,
      reps: c.reps,
    });
  }
  return out;
}

export async function forgetCard(
  ctx: StoreContext,
  id: string,
): Promise<{ forgotten: string; deleted_reviews: number; rebuilt_reviews: number }> {
  const row = ctx.queryGet<IdRow>('SELECT id FROM cards WHERE id = ?', id);
  if (!row) throw new NotFoundError(`Card not found: ${id}`);

  const deletedReviews = ctx.inTransaction(() => {
    const beforeSnap = captureCardFullSnapshot(ctx, [id]);
    const count = Number(ctx.queryGet<CountRow>('SELECT COUNT(*) AS c FROM review_log WHERE card_id = ?', id)?.c || 0);
    ctx.execRun('DELETE FROM review_log WHERE card_id = ?', id);
    ctx.execRun(
      `UPDATE cards
       SET state = 0, due_at = ?, stability = NULL, difficulty = NULL,
           reps = 0, lapses = 0, learning_steps = 0, scheduled_days = 0,
           last_review_at = NULL, suspended = 0, snoozed_until = 0
       WHERE id = ?`,
      Date.now(),
      id,
    );
    recordUndoAction(ctx, {
      action_type: 'card_forget',
      label: '重置卡片记忆进度',
      entity_type: 'card',
      entity_id: id,
      before: beforeSnap,
      after: captureCardFullSnapshot(ctx, [id]),
    });
    return count;
  });

  const reb = await rebuildEngine(ctx);
  ctx.scheduleVaultSync();
  return { forgotten: id, deleted_reviews: deletedReviews, rebuilt_reviews: reb.retained_review_count };
}

export async function snoozeCards(
  ctx: StoreContext,
  input: { cardIds?: string[]; topicId?: string | null; all?: boolean; days: number; spread?: boolean; targetRetention?: number },
): Promise<{ snoozed: number; cleared: number; days: number; first_at: number | null; last_at: number | null }> {
  const days = Math.min(365, Math.max(0, Math.round(Number(input.days) || 0)));
  const now = Date.now();
  const explicit = Boolean(input.cardIds && input.cardIds.length > 0);
  if (!explicit && !input.topicId && !input.all) throw new ValidationError('需要指定卡片、分支或全库');

  const scopeIds = input.topicId ? topicScopeIds(ctx, input.topicId) : null;
  const targetRetention = input.targetRetention ?? ctx.targetRetention;
  const wanted = explicit ? new Set(input.cardIds) : null;

  let scoped: SnoozeCandidate[];
  if (days === 0 || ctx.engine.getEffectiveMode() === 'fsrs-6') {
    scoped = collectCompactSnoozeCandidates(ctx, now, wanted, scopeIds);
  } else {
    const allCards = await listCardsWithLiveRecall(ctx, now, explicit ? input.cardIds : undefined);
    scoped = allCards
      .filter(
        (card) =>
          !card.suspended &&
          (wanted ? wanted.has(card.id) : scopeIds ? card.topic_id !== null && scopeIds.has(card.topic_id) : true),
      )
      .map((card) => ({
        id: card.id,
        recall: effectiveRecall(ctx, card),
        created_at: card.created_at,
        snoozed_until: card.snoozed_until,
        reps: card.reps,
      }));
  }

  if (days === 0) {
    const clearedIds = scoped.filter((card) => card.snoozed_until > 0).map((card) => card.id);
    ctx.inTransaction(() => {
      withCardsUndo(ctx, clearedIds, 'cards_unsnooze', `取消延迟 ${clearedIds.length} 张卡片`, () => {
        batchUpdateSnooze(ctx, 0, clearedIds);
      });
    });
    ctx.bumpPredictionEpoch();
    ctx.scheduleVaultSync();
    return { snoozed: 0, cleared: clearedIds.length, days, first_at: null, last_at: null };
  }

  const candidates = scoped.filter((card) => {
    if (explicit) return true;
    if (card.snoozed_until > now) return false;
    return card.reps === 0 || card.recall === null || card.recall < targetRetention;
  });
  candidates.sort(
    (a, b) => (a.recall ?? 2) - (b.recall ?? 2) || a.created_at - b.created_at || a.id.localeCompare(b.id),
  );

  const perDay = input.spread === false ? candidates.length : Math.max(1, Math.ceil(candidates.length / days));
  const buckets = new Map<number, string[]>();
  let firstAt: number | null = null;
  let lastAt: number | null = null;

  for (let index = 0; index < candidates.length; index += 1) {
    const card = candidates[index]!;
    const day = input.spread === false ? days : Math.min(days, Math.floor(index / perDay) + 1);
    const until = now + day * DAY_MS;
    if (firstAt === null || until < firstAt) firstAt = until;
    if (lastAt === null || until > lastAt) lastAt = until;
    const list = buckets.get(until);
    if (list) list.push(card.id);
    else buckets.set(until, [card.id]);
  }

  ctx.inTransaction(() => {
    withCardsUndo(ctx, candidates.map((c) => c.id), 'cards_snooze', `延迟复习 ${candidates.length} 张卡片`, () => {
      for (const [until, ids] of buckets) {
        batchUpdateSnooze(ctx, until, ids);
      }
    });
  });

  ctx.bumpPredictionEpoch();
  ctx.scheduleVaultSync();
  return {
    snoozed: candidates.length,
    cleared: 0,
    days,
    first_at: firstAt,
    last_at: lastAt,
  };
}

export async function scheduleCardInterval(
  ctx: StoreContext,
  id: string,
  days: number,
): Promise<{ card: Card; scheduled_days: number; next_due_at: number }> {
  const existing = ctx.queryGet<CardRow>('SELECT * FROM cards WHERE id = ?', id);
  if (!existing) throw new NotFoundError(`Card not found: ${id}`);

  const safeDays = clampScheduleDays(days);
  const now = Date.now();
  const nextDueAt = now + safeDays * DAY_MS;

  ctx.inTransaction(() => {
    withCardsUndo(ctx, [id], 'card_reschedule', `调整复习间隔 (${safeDays} 天)`, () => {
      ctx.execRun(
        'UPDATE cards SET due_at = ?, scheduled_days = ?, snoozed_until = ?, suspended = 0 WHERE id = ?',
        nextDueAt, safeDays, nextDueAt, id,
      );
      ctx.logEvent('card_reschedule', id, safeDays);
    });
  });

  ctx.bumpPredictionEpoch();
  ctx.scheduleVaultSync();
  const cards = await listCardsWithLiveRecall(ctx, now, [id]);
  return { card: cards[0]!, scheduled_days: safeDays, next_due_at: nextDueAt };
}
