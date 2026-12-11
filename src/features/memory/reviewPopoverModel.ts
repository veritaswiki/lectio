import type { MiniGradeMode, UnifiedStreamMode } from '../../../shared/miniSystem.ts';
import type { Card } from '../../../shared/types.ts';
import type { DrillMode } from './reviewUtils.ts';

export const STREAM_MIX_OPTIONS: ReadonlyArray<{ mode: UnifiedStreamMode; label: string }> = [
  { mode: 'cards', label: '纯卡片' },
  { mode: 'mixed', label: '混合流' },
  { mode: 'topics', label: '纯阅读' },
];

export const GRADE_MODE_OPTIONS: ReadonlyArray<{ mode: MiniGradeMode; label: string }> = [
  { mode: 'binary', label: '极简二档' },
  { mode: 'classic', label: '四档精细 1–4' },
];

export const QUICK_CONSOLIDATE_PRESETS: ReadonlyArray<{ days: number; label: string }> = [
  { days: 1, label: '1天巩固' },
  { days: 2, label: '2天巩固' },
];

export function canShowStreamMixControls(drillMode: DrillMode, isCustomCardScope: boolean): boolean {
  return drillMode === 'stream' && !isCustomCardScope;
}

export function canShowMixRatioControls(
  drillMode: DrillMode,
  isCustomCardScope: boolean,
  streamMixMode: UnifiedStreamMode,
): boolean {
  return canShowStreamMixControls(drillMode, isCustomCardScope) && streamMixMode === 'mixed';
}

export function canShowTypeCheckToggle(activeCard: Pick<Card, 'kind'> | null): boolean {
  return !activeCard || activeCard.kind !== 'occlusion';
}

export function computePopoverActionGuards(input: {
  activeCard: Pick<Card, 'reps'> | null;
  submitting: boolean;
  scheduling: boolean;
}) {
  const disableIntervalPicker = !input.activeCard || input.submitting;
  const disableConsolidate = disableIntervalPicker || input.scheduling;
  return {
    disableConsolidate,
    disableIntervalPicker,
    disableResetHistory: disableConsolidate || input.activeCard!.reps === 0,
  };
}

export function formatDrillCountSuffix(sessionDrillCount: number): string {
  return sessionDrillCount > 0 ? ` (${sessionDrillCount})` : '';
}
