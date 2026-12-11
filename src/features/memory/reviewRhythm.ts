import type { MiniGradeMode } from '../../../shared/miniSystem.ts';
import type { ReviewRating } from '../../../shared/types.ts';

export const REVEAL_RATING_GUARD_MS = 140;
export const CARD_ENTER_REVEAL_GUARD_MS = 90;
export const RATING_PRESS_FEEDBACK_MS = 65;
export const REVIEW_HEADER_MIN_HEIGHT_PX = 28;
export const REVIEW_ACTIONS_MIN_HEIGHT_PX = 92;

const DISCRETE_ACTION_KEYS = new Set([
  'q',
  'r',
  'j',
  't',
  's',
  ' ',
  'Space',
  'Enter',
  '1',
  '2',
  '3',
  '4',
]);

export interface RevealShortcutGuardParams {
  repeat: boolean;
  revealed: boolean;
  submitting: boolean;
  hasActiveCard: boolean;
  nowMs: number;
  cardShownAtMs: number;
  guardMs?: number;
}

export interface RatingShortcutGuardParams {
  repeat: boolean;
  revealed: boolean;
  submitting: boolean;
  hasActiveCard: boolean;
  nowMs: number;
  revealedAtMs: number;
  guardMs?: number;
}

export function isDiscreteReviewActionKey(key: string): boolean {
  const normalized = key.length === 1 ? key.toLowerCase() : key;
  return DISCRETE_ACTION_KEYS.has(normalized);
}

export function shouldAcceptRevealShortcut(params: RevealShortcutGuardParams): boolean {
  if (params.repeat || params.revealed || params.submitting || !params.hasActiveCard) {
    return false;
  }
  if (!Number.isFinite(params.nowMs) || !Number.isFinite(params.cardShownAtMs)) {
    return false;
  }
  const rawGuard = params.guardMs ?? CARD_ENTER_REVEAL_GUARD_MS;
  const guardMs = Number.isFinite(rawGuard) && rawGuard >= 0 ? rawGuard : CARD_ENTER_REVEAL_GUARD_MS;
  return params.nowMs - params.cardShownAtMs >= guardMs;
}

export function shouldAcceptRatingShortcut(params: RatingShortcutGuardParams): boolean {
  if (params.repeat || !params.revealed || params.submitting || !params.hasActiveCard) {
    return false;
  }
  if (!Number.isFinite(params.nowMs) || !Number.isFinite(params.revealedAtMs)) {
    return false;
  }
  const rawGuard = params.guardMs ?? REVEAL_RATING_GUARD_MS;
  const guardMs = Number.isFinite(rawGuard) && rawGuard >= 0 ? rawGuard : REVEAL_RATING_GUARD_MS;
  return params.nowMs - params.revealedAtMs >= guardMs;
}

export function resolveKeyboardRating(
  key: string,
  gradeMode: MiniGradeMode,
): ReviewRating | null {
  if (gradeMode === 'binary') {
    if (key === '1' || key === '2') return 1;
    if (key === '3' || key === '4' || key === 'Enter') return 3;
    return null;
  }
  if (key === '1') return 1;
  if (key === '2') return 2;
  if (key === '3') return 3;
  if (key === '4') return 4;
  return null;
}

export function computeStableCardMinHeight(
  prevMinHeight: number,
  measuredHeight: number,
  cardChanged: boolean,
): number {
  const safePrev =
    Number.isFinite(prevMinHeight) && prevMinHeight > 0 ? Math.ceil(prevMinHeight) : 0;
  const safeMeasured =
    Number.isFinite(measuredHeight) && measuredHeight > 0 ? Math.ceil(measuredHeight) : 0;
  if (cardChanged) {
    return safeMeasured;
  }
  return Math.max(safePrev, safeMeasured);
}
