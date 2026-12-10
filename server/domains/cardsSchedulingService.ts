import { DAY_MS } from '../../shared/constants.ts';
import { clampScheduleDays } from '../../shared/supermemo18.ts';
import type { Card } from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import type { CardRow, CountRow, IdRow } from '../db/rows.ts';
import { NotFoundError, ValidationError } from '../errors.ts';
import { effectiveRecall, listCardsWithLiveRecall } from './cardsQueryService.ts';
import { withCardsUndo } from './cardsSyncService.ts';
import { rebuildEngine } from './engineService.ts';
import { captureCardFullSnapshot, recordUndoAction } from './safetyService.ts';
import { topicScopeIds } from './topicsService.ts';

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
  const allCards = await listCardsWithLiveRecall(ctx, now, explicit ? input.cardIds : undefined);
  const wanted = explicit ? new Set(input.cardIds) : null;
  const inScope = (card: Card) =>
    !card.suspended &&
    (wanted ? wanted.has(card.id) : scopeIds ? card.topic_id !== null && scopeIds.has(card.topic_id) : true);

  if (days === 0) {
    const cleared = allCards.filter((card) => inScope(card) && card.snoozed_until > 0);
    ctx.inTransaction(() => {
      withCardsUndo(ctx, cleared.map((c) => c.id), 'cards_unsnooze', `取消延迟 ${cleared.length} 张卡片`, () => {
        const stmt = ctx.stmt('UPDATE cards SET snoozed_until = 0 WHERE id = ?');
        for (const card of cleared) stmt.run(card.id);
      });
    });
    ctx.bumpPredictionEpoch();
    ctx.scheduleVaultSync();
    return { snoozed: 0, cleared: cleared.length, days, first_at: null, last_at: null };
  }

  const candidates = allCards.filter((card) => {
    if (!inScope(card)) return false;
    if (explicit) return true;
    if (card.snoozed_until > now) return false;
    const recall = effectiveRecall(ctx, card);
    return card.reps === 0 || recall === null || recall < targetRetention;
  });
  candidates.sort((a, b) => (effectiveRecall(ctx, a) ?? 2) - (effectiveRecall(ctx, b) ?? 2) || a.created_at - b.created_at);

  const perDay = input.spread === false ? candidates.length : Math.max(1, Math.ceil(candidates.length / days));
  const stamps: number[] = [];
  ctx.inTransaction(() => {
    withCardsUndo(ctx, candidates.map((c) => c.id), 'cards_snooze', `延迟复习 ${candidates.length} 张卡片`, () => {
      const stmt = ctx.stmt('UPDATE cards SET snoozed_until = ? WHERE id = ?');
      candidates.forEach((card, index) => {
        const day = input.spread === false ? days : Math.min(days, Math.floor(index / perDay) + 1);
        const until = now + day * DAY_MS;
        stmt.run(until, card.id);
        stamps.push(until);
      });
    });
  });

  ctx.bumpPredictionEpoch();
  ctx.scheduleVaultSync();
  return {
    snoozed: candidates.length,
    cleared: 0,
    days,
    first_at: stamps.length > 0 ? Math.min(...stamps) : null,
    last_at: stamps.length > 0 ? Math.max(...stamps) : null,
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
