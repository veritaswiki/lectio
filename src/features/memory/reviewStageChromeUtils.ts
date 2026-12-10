export interface AdvancedOverridesInput {
  readonly drillMode: string;
  readonly isCustomCardScope: boolean;
  readonly streamMixMode: string;
  readonly formationStrategy: string;
  readonly typeCheckEnabled: boolean;
  readonly timerRemainingSec: number | null;
}

export interface MicrobarPinnedInput {
  readonly horizonMenuOpen: boolean;
  readonly advOpen: boolean;
  readonly hasInsightTab: boolean;
  readonly hasReviewScope: boolean;
  readonly hasNonDefaultModePill: boolean;
  readonly timerRemainingSec: number | null;
  readonly timerDone: boolean;
  readonly isSpeaking: boolean;
}

export interface HintKeyInput {
  readonly hasActiveCard: boolean;
  readonly activeCardKind: string | null;
  readonly revealed: boolean;
  readonly hasActiveTopicItem: boolean;
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly hasScrim: boolean;
  readonly isEditableTarget: boolean;
}

export function clampProgressRatio(pct: number): number {
  if (!Number.isFinite(pct)) return 0;
  return Math.max(0, Math.min(1, pct / 100));
}

export function computeHasAdvancedOverrides(input: AdvancedOverridesInput): boolean {
  return (
    input.drillMode !== 'stream' ||
    (!input.isCustomCardScope && input.streamMixMode !== 'cards') ||
    input.formationStrategy !== 'default' ||
    input.typeCheckEnabled ||
    input.timerRemainingSec !== null
  );
}

export function computeMicrobarPinned(input: MicrobarPinnedInput): boolean {
  return (
    input.horizonMenuOpen ||
    input.advOpen ||
    input.hasInsightTab ||
    input.hasReviewScope ||
    input.hasNonDefaultModePill ||
    input.timerRemainingSec !== null ||
    input.timerDone ||
    input.isSpeaking
  );
}

export function resolveEffectiveInspectedCardId(
  manualInspectedCardId: string | null,
  activeCardId: string | null,
): string | null {
  return manualInspectedCardId ?? activeCardId ?? null;
}

export function isFollowingActiveCard(
  manualInspectedCardId: string | null,
  activeCardId: string | null,
): boolean {
  return (
    manualInspectedCardId === null ||
    (activeCardId !== null && manualInspectedCardId === activeCardId)
  );
}

export function shouldFetchAnalyticsForTab(tab: string | null): boolean {
  return tab === 'observatory' || tab === 'topology';
}

export function shouldHandleHintKey(input: HintKeyInput): boolean {
  if (!input.hasActiveCard || input.revealed || input.hasActiveTopicItem) return false;
  if (input.activeCardKind === 'occlusion') return false;
  if (input.metaKey || input.ctrlKey || input.altKey || input.shiftKey) return false;
  if (input.key.toLowerCase() !== 'h') return false;
  if (input.hasScrim || input.isEditableTarget) return false;
  return true;
}
