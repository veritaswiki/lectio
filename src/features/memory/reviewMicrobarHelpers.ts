export interface FocusMicrobarPinInput {
  timerRemainingSec: number | null;
  timerDone: boolean;
  isSpeaking: boolean;
  showFocusTelemetry: boolean;
}

export function getScopeKindLabel(kind: string | null | undefined): string {
  if (kind === 'random_branch') return '分支抽测';
  if (kind === 'neural') return '神经流';
  return '范围';
}

export function shouldShowTimerPill(timerRemainingSec: number | null, timerDone: boolean): boolean {
  return (timerRemainingSec !== null && Number.isFinite(timerRemainingSec)) || timerDone;
}

export function isFocusMicrobarPinned(opts: FocusMicrobarPinInput): boolean {
  return shouldShowTimerPill(opts.timerRemainingSec, opts.timerDone) || opts.isSpeaking || opts.showFocusTelemetry;
}

export function formatTimerPillLabel(
  timerRemainingSec: number | null,
  focusMode: boolean,
  formatSec?: (sec: number) => string,
): string {
  if (timerRemainingSec !== null && Number.isFinite(timerRemainingSec)) {
    if (formatSec) return formatSec(timerRemainingSec);
    const total = Math.max(0, Math.floor(timerRemainingSec));
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  }
  return focusMode ? '完成' : '已完成';
}

export function getSpeakButtonTitle(isSpeaking: boolean, desktopOnly: boolean, autoSpeak: boolean): string {
  if (isSpeaking) return '停止朗读 (R)';
  return desktopOnly && autoSpeak ? '朗读当前卡 (R) · 自动朗读已开启' : '朗读当前卡 (R)';
}

export function formatTelemetryDifficulty(difficulty: number | null | undefined): string {
  return difficulty !== null && difficulty !== undefined && Number.isFinite(difficulty) ? difficulty.toFixed(1) : '-';
}

export function formatTelemetryRecall(
  reps: number,
  currentRecall: number | null,
  pctFn: (value: number | null) => string,
): string {
  if (!Number.isFinite(reps) || reps <= 0) return '新卡';
  return pctFn(currentRecall !== null && Number.isFinite(currentRecall) ? currentRecall : null);
}

export function formatTelemetryStability(
  stability: number | null | undefined,
  fmtDaysFn: (days: number) => string,
): string {
  return stability !== null && stability !== undefined && Number.isFinite(stability) && stability > 0
    ? fmtDaysFn(stability)
    : '新卡';
}
