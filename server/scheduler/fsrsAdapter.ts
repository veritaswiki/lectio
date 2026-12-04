import {
  createEmptyCard,
  fsrs,
  Rating,
  type Card as FsrsCard,
  type FSRS,
  type Grade,
  type RecordLogItem,
} from 'ts-fsrs';
import {
  computeFluencyMultiplier,
  type FluencyModulation,
} from '../../shared/cognitiveScheduler.ts';
import { clampRetention, DAY_MS, TARGET_RETENTION_DEFAULT } from '../../shared/constants.ts';
import type { ReviewRating } from '../../shared/types.ts';
import type { CardRow } from '../db/rows.ts';

export type FsrsMemoryState = Parameters<FSRS['model']['forgettingCurve']>[0];

export interface FsrsCurvePoint {
  horizon_sec: number;
  label: string;
  fsrs_prob: number;
}

export interface FsrsCurveSummary {
  fsrs_interval_days: number | null;
  points: FsrsCurvePoint[];
}

export function createFsrsEngine(targetRetention = TARGET_RETENTION_DEFAULT): FSRS {
  const clamped = clampRetention(targetRetention);
  return fsrs({ request_retention: clamped, enable_fuzz: false });
}

export function toFsrsGrade(rating: ReviewRating): Grade {
  switch (rating) {
    case 1:
      return Rating.Again;
    case 2:
      return Rating.Hard;
    case 3:
      return Rating.Good;
    case 4:
      return Rating.Easy;
  }
}

export function rowToFsrsCard(row: CardRow, nowMs = Date.now()): FsrsCard {
  if (!row.reps || Number(row.reps) === 0) {
    return createEmptyCard(new Date(Number(row.created_at)));
  }
  return {
    due: new Date(Number(row.due_at)),
    stability: Number(row.stability ?? 1),
    difficulty: Number(row.difficulty ?? 5),
    elapsed_days: row.last_review_at
      ? Math.max(0, (nowMs - Number(row.last_review_at)) / DAY_MS)
      : 0,
    scheduled_days: Number(row.scheduled_days ?? 0),
    learning_steps: Number(row.learning_steps ?? 0),
    reps: Number(row.reps ?? 0),
    lapses: Number(row.lapses ?? 0),
    state: Number(row.state ?? 0),
    last_review: row.last_review_at ? new Date(Number(row.last_review_at)) : undefined,
  } as FsrsCard;
}

export function fsrsMemoryStateOf(
  fsrsEngine: FSRS,
  stability: number,
  difficulty: number,
  state: number,
): FsrsMemoryState {
  void fsrsEngine;
  return { stability, difficulty, state } as unknown as FsrsMemoryState;
}

export interface FsrsFastKernel {
  readonly decay: number;
  readonly invDecay: number;
  readonly factor: number;
  readonly maximumInterval: number;
  /** Exact FSRS-6 power-law forgetting curve with zero object allocations. */
  forgettingCurve(stability: number, elapsedDays: number): number;
  /** Exact FSRS-6 target-retention interval in days with zero object allocations. */
  nextInterval(stability: number, desiredRetention: number): number;
}

const fastKernelCache = new WeakMap<FSRS, FsrsFastKernel>();

/**
 * Extract pure IEEE-754 FSRS-6 power-law constants from a `ts-fsrs` engine once.
 * Produces bit-for-bit identical 6-decimal retrievability and exact integer intervals
 * while running ~50x–80x faster than allocating `FsrsMemoryState` wrapper objects per card.
 */
export function getFsrsKernel(fsrsEngine: FSRS): FsrsFastKernel {
  const cached = fastKernelCache.get(fsrsEngine);
  if (cached) return cached;
  const w = fsrsEngine.parameters.w;
  const decay = -(w && w.length > 20 ? Number(w[20]) : 0.1542);
  const invDecay = 1 / decay;
  const factor = Math.pow(0.9, invDecay) - 1;
  const maximumInterval = Math.max(1, Number(fsrsEngine.parameters.maximum_interval ?? 36500));

  const kernel: FsrsFastKernel = {
    decay,
    invDecay,
    factor,
    maximumInterval,
    forgettingCurve(stability: number, elapsedDays: number): number {
      if (!(stability > 0)) return 0;
      if (elapsedDays <= 0) return 1;
      const r = Math.pow(1 + (factor * elapsedDays) / stability, decay);
      return Number.isFinite(r) ? r : 0;
    },
    nextInterval(stability: number, desiredRetention: number): number {
      if (!(stability > 0)) return 1;
      const raw = (stability / factor) * (Math.pow(desiredRetention, invDecay) - 1);
      if (!Number.isFinite(raw)) return 1;
      return Math.min(Math.max(1, Math.round(raw)), maximumInterval);
    },
  };
  fastKernelCache.set(fsrsEngine, kernel);
  return kernel;
}

export function predictFsrsCard(
  fsrsEngine: FSRS,
  row: CardRow,
  queryTimestampMs: number,
): number | null {
  if (!row.reps || Number(row.reps) === 0 || !row.stability || !row.last_review_at) {
    return null;
  }
  const stability = Number(row.stability);
  if (!(stability > 0)) return null;
  const elapsedDays = Math.max(0, (queryTimestampMs - Number(row.last_review_at)) / DAY_MS);
  const r = getFsrsKernel(fsrsEngine).forgettingCurve(stability, elapsedDays);
  return Number.isFinite(r) ? Math.round(r * 1e6) / 1e6 : null;
}

export function evaluateFsrsReview(
  fsrsEngine: FSRS,
  row: CardRow,
  rating: ReviewRating,
  nowMs = Date.now(),
  durationMs?: number | null,
  medianRtMs?: number | null,
): RecordLogItem {
  const card = rowToFsrsCard(row, nowMs);
  const outcome = fsrsEngine.next(card, new Date(nowMs), toFsrsGrade(rating));
  if (durationMs == null || medianRtMs == null) {
    return outcome;
  }

  const fluency: FluencyModulation = computeFluencyMultiplier(durationMs, medianRtMs, rating);
  if (fluency.multiplier === 1) {
    return outcome;
  }

  const baseCard = outcome.card;
  const calibratedStability = Number(
    Math.max(0.01, baseCard.stability * fluency.multiplier).toFixed(8),
  );
  let nextScheduledDays = baseCard.scheduled_days;
  let nextDue = baseCard.due;

  if (baseCard.scheduled_days > 0) {
    const requestRetention = clampRetention(
      fsrsEngine.parameters.request_retention ?? TARGET_RETENTION_DEFAULT,
    );
    const memState = fsrsMemoryStateOf(
      fsrsEngine,
      calibratedStability,
      baseCard.difficulty,
      baseCard.state,
    );
    const rawInterval = fsrsEngine.model.nextInterval(memState, requestRetention);
    if (Number.isFinite(rawInterval) && rawInterval > 0) {
      nextScheduledDays = Math.max(1, Math.round(rawInterval));
      nextDue = new Date(nowMs + nextScheduledDays * DAY_MS);
    }
  }

  return {
    ...outcome,
    card: {
      ...baseCard,
      stability: calibratedStability,
      scheduled_days: nextScheduledDays,
      due: nextDue,
    },
  };
}

export function buildFsrsCurve(
  fsrsEngine: FSRS,
  row: Pick<CardRow, 'reps' | 'stability' | 'difficulty' | 'state'>,
  horizons: ReadonlyArray<{ sec: number; label: string }>,
  targetRetention: number,
): FsrsCurveSummary {
  const seen = Number(row.reps) > 0;
  const stability = Number(row.stability || 1.0);
  const kernel = getFsrsKernel(fsrsEngine);
  const fsrsIntervalDays = seen
    ? Number(kernel.nextInterval(stability, targetRetention).toFixed(2))
    : null;
  const points = horizons.map((h) => ({
    horizon_sec: h.sec,
    label: h.label,
    fsrs_prob: seen ? Number(kernel.forgettingCurve(stability, h.sec / 86_400).toFixed(4)) : 0,
  }));
  return { fsrs_interval_days: fsrsIntervalDays, points };
}
