import { memo } from 'react';
import { GOLDEN_PATH_COPY, useUiLocale } from '../lib/i18n.ts';
import { fmtCompactCount } from '../ui/Formatters.ts';
import { MIN_TOUCH_TARGET_PX } from '../ui/mobileErgonomics.ts';
import { MODULE_BY_ID } from './moduleRegistry.ts';
import type { WorkspaceMode } from './useStore.ts';

export interface FloatingLearningDockProps {
  mode: WorkspaceMode;
  onMode: (mode: WorkspaceMode) => void;
  onPrefetchMode?: (mode: WorkspaceMode) => void;
  dueCount: number;
  todayQuotaMet?: boolean;
}

const FLOW_STAGE_IDS: readonly WorkspaceMode[] = ['read', 'daily', 'whiteboard', 'memory', 'lexicon'];

export const FloatingLearningDock = memo(function FloatingLearningDock({
  mode,
  onMode,
  onPrefetchMode,
  dueCount,
  todayQuotaMet = false,
}: FloatingLearningDockProps) {
  const locale = useUiLocale();
  const stageCopy = GOLDEN_PATH_COPY[locale].stages;
  const topbarCopy = GOLDEN_PATH_COPY[locale].topbar;

  return (
    <nav
      className="floating-dock"
      data-min-touch-px={MIN_TOUCH_TARGET_PX}
      aria-label={GOLDEN_PATH_COPY[locale].topbar.navAria}
    >
      <div className="floating-dock-inner">
        <div className="floating-dock-track">
          {FLOW_STAGE_IDS.map((stageId) => {
            const spec = MODULE_BY_ID[stageId];
            const Icon = spec.Icon;
            const active = mode === stageId;
            const label = stageCopy[stageId];
            const cnt = stageId === 'memory' && dueCount > 0 ? dueCount : null;
            return (
              <button
                key={stageId}
                type="button"
                data-stage-id={stageId}
                data-touch-target="true"
                className={`floating-dock-item${active ? ' is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                aria-label={cnt !== null ? `${label} (${fmtCompactCount(cnt)})` : label}
                title={`${label} (${spec.chordLabel})`}
                onMouseEnter={() => onPrefetchMode?.(stageId)}
                onFocus={() => onPrefetchMode?.(stageId)}
                onClick={() => onMode(stageId)}
              >
                <Icon size={15} strokeWidth={1.75} />
                <span className="floating-dock-label">{label}</span>
                {cnt !== null ? (
                  <span className="floating-dock-cnt num is-due">{fmtCompactCount(cnt)}</span>
                ) : stageId === 'memory' && todayQuotaMet ? (
                  <span
                    className="floating-dock-cnt is-done"
                    title={topbarCopy.todayGoalDoneAria}
                    aria-label={topbarCopy.todayGoalDoneAria}
                  >
                    ✓
                  </span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
    </nav>
  );
});
