import { ALL_POS_TAGS } from '../../../shared/posTagger.ts';
import type { PosTag } from '../../../shared/types.ts';
import type { SaveState } from '../editor/useAutosave.ts';

interface SaveStateCopy {
  editBarSaving: string;
  editBarDirty: string;
  editBarError: string;
  editBarSaved: string;
}

export interface ActiveReadingMode {
  id: 'tts' | 'focus' | 'zen' | 'pos';
  label: string;
  clear: () => void;
}

export interface ActiveReadingModesInput {
  isSpeaking: boolean;
  onStopTts: () => void;
  focusDimMode: boolean;
  onClearFocusDim: () => void;
  zenMode: boolean;
  onToggleZen: () => void;
  posHighlightEnabled: boolean;
  onTogglePosHighlight: () => void;
}

const SAVE_STATE_COPY_KEY: Partial<Record<SaveState, keyof SaveStateCopy>> = {
  saving: 'editBarSaving',
  dirty: 'editBarDirty',
  error: 'editBarError',
};

export function resolveSaveStateLabel(saveState: SaveState, readCopy: SaveStateCopy): string {
  const key = Object.hasOwn(SAVE_STATE_COPY_KEY, saveState) ? SAVE_STATE_COPY_KEY[saveState] : undefined;
  return readCopy[key ?? 'editBarSaved'];
}

export function buildActiveReadingModes(input: ActiveReadingModesInput): ActiveReadingMode[] {
  const modes: ActiveReadingMode[] = [];
  if (input.isSpeaking) modes.push({ id: 'tts', label: '朗读中', clear: input.onStopTts });
  if (input.focusDimMode) modes.push({ id: 'focus', label: '聚光', clear: input.onClearFocusDim });
  if (input.zenMode) modes.push({ id: 'zen', label: '专注', clear: input.onToggleZen });
  if (input.posHighlightEnabled) modes.push({ id: 'pos', label: '词性', clear: input.onTogglePosHighlight });
  return modes;
}

export function computeToggledPosTags(currentTags: readonly PosTag[], tag: PosTag): PosTag[] {
  const unique = Array.from(new Set(currentTags));
  return unique.includes(tag) ? unique.filter((item) => item !== tag) : [...unique, tag];
}

export function computeTogglePosHighlightPatch(
  enabled: boolean,
  currentTags: readonly PosTag[],
): { posHighlightEnabled: boolean; posEnabledTags?: PosTag[] } {
  const next = !enabled;
  return next && currentTags.length === 0
    ? { posHighlightEnabled: next, posEnabledTags: [...ALL_POS_TAGS] }
    : { posHighlightEnabled: next };
}

export function formatFindHitStatus(query: string, activeIdx: number, hitCount: number, totalMatches: number): string {
  if (!query.trim()) return '输入关键词';
  const safeHits = Number.isFinite(hitCount) ? Math.max(0, Math.floor(hitCount)) : 0;
  if (safeHits === 0) return '0 命中';
  const safeTotal = Number.isFinite(totalMatches) ? Math.max(0, Math.floor(totalMatches)) : 0;
  const rawIdx = Number.isFinite(activeIdx) ? Math.floor(activeIdx) : 0;
  const displayIdx = Math.min(Math.max(rawIdx + 1, 1), safeHits);
  return `${displayIdx} / ${safeHits} 段 (${safeTotal} 处)`;
}

export function normalizeTitleDraftCommit(draft: string, currentTitle: string): string | null {
  const trimmed = draft.trim();
  return trimmed && trimmed !== currentTitle ? trimmed : null;
}
