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
import { clampNumber, clampRetention, DAY_MS, TARGET_RETENTION_DEFAULT } from '../../shared/constants.ts';
import type { ReviewRating } from '../../shared/types.ts';
import type { CardRow } from '../db/rows.ts';

export const FSRS_MIN_STABILITY = 0.01;
export const FSRS_MAX_STABILITY = 36_500;
export const FSRS_MIN_DIFFICULTY = 1;
export const FSRS_MAX_DIFFICULTY = 10;
const FSRS_RETENTION_MIN = 0.01;
const FSRS_RETENTION_MAX = 0.9999;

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

function finiteOr(value: unknown, fallback: number): number {
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function boundedInt(value: unknown, fallback: number, min = 0, max = 1_000_000): number {
  const num = finiteOr(value, fallback);
  return Math.round(clampNumber(num, min, max));
}

function clampFsrsStability(value: number, fallback = 1): number {
  if (!Number.isFinite(value) || value <= 0) return fallback;
  return clampNumber(value, FSRS_MIN_STABILITY, FSRS_MAX_STABILITY);
}

function clampFsrsDifficulty(value: number, fallback = 5): number {
  if (!Number.isFinite(value)) return fallback;
  return clampNumber(value, FSRS_MIN_DIFFICULTY, FSRS_MAX_DIFFICULTY);
}

function sanitizeFsrsOutputCard(card: FsrsCard, nowMs: number, maximumInterval: number): FsrsCard {
  const stability = Number(clampFsrsStability(card.stability, FSRS_MIN_STABILITY).toFixed(8));
  const difficulty = Number(clampFsrsDifficulty(card.difficulty, 5).toFixed(8));
  const rawScheduled = finiteOr(card.scheduled_days, 0);
  const scheduledDays = rawScheduled <= 0 ? 0 : Math.min(maximumInterval, Math.max(1, Math.round(rawScheduled)));
  const rawDueMs = card.due instanceof Date ? card.due.getTime() : Number(card.due);
  const minDueMs = nowMs;
  const maxDueMs = nowMs + maximumInterval * DAY_MS;
  const dueMs =
    Number.isFinite(rawDueMs) && rawDueMs >= minDueMs && rawDueMs <= maxDueMs
      ? rawDueMs
      : nowMs + scheduledDays * DAY_MS;
  const lastReviewMs =
    card.last_review instanceof Date && Number.isFinite(card.last_review.getTime())
      ? card.last_review.getTime()
      : nowMs;
  return {
    ...card,
    due: new Date(dueMs),
    stability,
    difficulty,
    scheduled_days: scheduledDays,
    learning_steps: boundedInt(card.learning_steps, 0, 0, 100),
    reps: boundedInt(card.reps, 1, 0),
    lapses: boundedInt(card.lapses, 0, 0),
    state: boundedInt(card.state, 0, 0, 3) as FsrsCard['state'],
    last_review: new Date(lastReviewMs),
  };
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
  const safeNow = finiteOr(nowMs, Date.now());
  const createdAt = finiteOr(row.created_at, safeNow);
  const reps = boundedInt(row.reps, 0, 0);
  if (reps === 0) {
    return createEmptyCard(new Date(createdAt));
  }
  const rawLastReviewMs = row.last_review_at != null ? finiteOr(row.last_review_at, Number.NaN) : Number.NaN;
  const hasLastReview = Number.isFinite(rawLastReviewMs);
  const lastReviewMs = hasLastReview ? Math.min(rawLastReviewMs, safeNow) : Number.NaN;
  const elapsedDays = hasLastReview ? Math.max(0, (safeNow - lastReviewMs) / DAY_MS) : 0;
  const dueAt = finiteOr(row.due_at, safeNow);
  return {
    due: new Date(dueAt),
    stability: clampFsrsStability(finiteOr(row.stability, 1), 1),
    difficulty: clampFsrsDifficulty(finiteOr(row.difficulty, 5), 5),
    elapsed_days: elapsedDays,
    scheduled_days: boundedInt(row.scheduled_days, 0, 0, FSRS_MAX_STABILITY),
    learning_steps: boundedInt(row.learning_steps, 0, 0, 100),
    reps,
    lapses: boundedInt(row.lapses, 0, 0),
    state: boundedInt(row.state, 0, 0, 3),
    last_review: hasLastReview ? new Date(lastReviewMs) : undefined,
  } as FsrsCard;
}

export function fsrsMemoryStateOf(
  fsrsEngine: FSRS,
  stability: number,
  difficulty: number,
  state: number,
): FsrsMemoryState {
  void fsrsEngine;
  return {
    stability: clampFsrsStability(stability, 1),
    difficulty: clampFsrsDifficulty(difficulty, 5),
    state: boundedInt(state, 0, 0, 3),
  } as unknown as FsrsMemoryState;
}

export interface FsrsFastKernel {
  readonly decay: number;
  readonly invDecay: number;
  readonly factor: number;
  readonly maximumInterval: number;
  forgettingCurve(stability: number, elapsedDays: number): number;
  nextInterval(stability: number, desiredRetention: number): number;
}

const fastKernelCache = new WeakMap<FSRS, FsrsFastKernel>();

export function getFsrsKernel(fsrsEngine: FSRS): FsrsFastKernel {
  const cached = fastKernelCache.get(fsrsEngine);
  if (cached) return cached;
  const w = fsrsEngine.parameters.w;
  const rawDecay = w && w.length > 20 ? Number(w[20]) : 0.1542;
  const decay = -(Number.isFinite(rawDecay) && rawDecay > 0 ? rawDecay : 0.1542);
  const invDecay = 1 / decay;
  const factor = Math.pow(0.9, invDecay) - 1;
  const maximumInterval = Math.max(
    1,
    Math.round(finiteOr(fsrsEngine.parameters.maximum_interval, FSRS_MAX_STABILITY)),
  );

  const kernel: FsrsFastKernel = {
    decay,
    invDecay,
    factor,
    maximumInterval,
    forgettingCurve(stability: number, elapsedDays: number): number {
      if (!Number.isFinite(stability) || stability <= 0) return 0;
      if (!Number.isFinite(elapsedDays) || elapsedDays <= 0) return 1;
      const r = Math.pow(1 + (factor * elapsedDays) / stability, decay);
      if (!Number.isFinite(r)) return 0;
      return clampNumber(r, 0, 1);
    },
    nextInterval(stability: number, desiredRetention: number): number {
      if (!Number.isFinite(stability) || stability <= 0) return 1;
      const safeRetention = clampNumber(
        Number.isFinite(desiredRetention) ? desiredRetention : TARGET_RETENTION_DEFAULT,
        FSRS_RETENTION_MIN,
        FSRS_RETENTION_MAX,
      );
      const raw = (stability / factor) * (Math.pow(safeRetention, invDecay) - 1);
      if (!Number.isFinite(raw) || raw <= 0) return 1;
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
  if (!row.reps || boundedInt(row.reps, 0, 0) === 0 || row.stability == null || row.last_review_at == null) {
    return null;
  }
  const stability = Number(row.stability);
  const lastReviewAt = Number(row.last_review_at);
  if (!Number.isFinite(stability) || stability <= 0 || !Number.isFinite(lastReviewAt)) return null;
  const safeQueryMs = finiteOr(queryTimestampMs, lastReviewAt);
  const elapsedDays = Math.max(0, (safeQueryMs - lastReviewAt) / DAY_MS);
  const r = getFsrsKernel(fsrsEngine).forgettingCurve(stability, elapsedDays);
  return Number.isFinite(r) ? clampNumber(Math.round(r * 1e6) / 1e6, 0, 1) : null;
}

export function evaluateFsrsReview(
  fsrsEngine: FSRS,
  row: CardRow,
  rating: ReviewRating,
  nowMs = Date.now(),
  durationMs?: number | null,
  medianRtMs?: number | null,
): RecordLogItem {
  const safeNow = finiteOr(nowMs, Date.now());
  const kernel = getFsrsKernel(fsrsEngine);
  const card = rowToFsrsCard(row, safeNow);
  const outcome = fsrsEngine.next(card, new Date(safeNow), toFsrsGrade(rating));
  const sanitizedBase = sanitizeFsrsOutputCard(outcome.card, safeNow, kernel.maximumInterval);
  if (durationMs == null || medianRtMs == null) {
    return { ...outcome, card: sanitizedBase };
  }

  const fluency: FluencyModulation = computeFluencyMultiplier(durationMs, medianRtMs, rating);
  if (!Number.isFinite(fluency.multiplier) || fluency.multiplier === 1) {
    return { ...outcome, card: sanitizedBase };
  }

  const calibratedStability = Number(
    clampFsrsStability(sanitizedBase.stability * fluency.multiplier, FSRS_MIN_STABILITY).toFixed(8),
  );
  let nextScheduledDays = sanitizedBase.scheduled_days;
  let nextDue = sanitizedBase.due;

  if (sanitizedBase.scheduled_days > 0) {
    const requestRetention = clampRetention(
      fsrsEngine.parameters.request_retention ?? TARGET_RETENTION_DEFAULT,
    );
    const memState = fsrsMemoryStateOf(
      fsrsEngine,
      calibratedStability,
      sanitizedBase.difficulty,
      sanitizedBase.state,
    );
    const rawInterval = fsrsEngine.model.nextInterval(memState, requestRetention);
    if (Number.isFinite(rawInterval) && rawInterval > 0) {
      nextScheduledDays = Math.min(kernel.maximumInterval, Math.max(1, Math.round(rawInterval)));
      nextDue = new Date(safeNow + nextScheduledDays * DAY_MS);
    }
  }

  return {
    ...outcome,
    card: sanitizeFsrsOutputCard(
      {
        ...sanitizedBase,
        stability: calibratedStability,
        scheduled_days: nextScheduledDays,
        due: nextDue,
      },
      safeNow,
      kernel.maximumInterval,
    ),
  };
}

export function buildFsrsCurve(
  fsrsEngine: FSRS,
  row: Pick<CardRow, 'reps' | 'stability' | 'difficulty' | 'state'>,
  horizons: ReadonlyArray<{ sec: number; label: string }>,
  targetRetention: number,
): FsrsCurveSummary {
  const seen = boundedInt(row.reps, 0, 0) > 0;
  const stability = clampFsrsStability(finiteOr(row.stability, 1.0), 1.0);
  const safeRetention = clampRetention(targetRetention);
  const kernel = getFsrsKernel(fsrsEngine);
  const fsrsIntervalDays = seen
    ? Number(kernel.nextInterval(stability, safeRetention).toFixed(2))
    : null;
  const points = horizons.map((h) => {
    const safeSec = Number.isFinite(h.sec) && h.sec > 0 ? h.sec : 0;
    return {
      horizon_sec: h.sec,
      label: h.label,
      fsrs_prob: seen ? Number(kernel.forgettingCurve(stability, safeSec / 86_400).toFixed(4)) : 0,
    };
  });
  return { fsrs_interval_days: fsrsIntervalDays, points };
}
