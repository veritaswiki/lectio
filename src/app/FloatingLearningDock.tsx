import { Check } from 'lucide-react';
import { GOLDEN_PATH_COPY, useUiLocale } from '../lib/i18n.ts';
import { fmtCompactCount } from '../ui/Formatters.ts';
import { MODULE_BY_ID } from './moduleRegistry.ts';
import type { WorkspaceMode } from './useStore.ts';

export interface FloatingLearningDockProps {
  mode: WorkspaceMode;
  onMode: (mode: WorkspaceMode) => void;
  onPrefetchMode?: (mode: WorkspaceMode) => void;
  dueCount: number;
  calmBadgeCount?: number;
  goalMet?: boolean;
}

const FLOW_STAGE_IDS: readonly WorkspaceMode[] = ['today', 'read', 'memory'];

export function FloatingLearningDock({
  mode,
  onMode,
  onPrefetchMode,
  dueCount,
  calmBadgeCount,
  goalMet = false,
}: FloatingLearningDockProps) {
  const locale = useUiLocale();
  const stageCopy = GOLDEN_PATH_COPY[locale].stages;
  const effectiveCalmCount = calmBadgeCount ?? dueCount;

  return (
    <nav className="floating-dock" aria-label={GOLDEN_PATH_COPY[locale].topbar.navAria}>
      <div className="floating-dock-inner">
        <div className="floating-dock-track">
          {FLOW_STAGE_IDS.map((stageId) => {
            const spec = MODULE_BY_ID[stageId];
            const Icon = spec.Icon;
            const active = mode === stageId;
            const label = stageCopy[stageId];
            const cnt = stageId === 'memory' && !goalMet && effectiveCalmCount > 0 ? effectiveCalmCount : null;
            return (
              <button
                key={stageId}
                type="button"
                data-stage-id={stageId}
                className={`floating-dock-item${active ? ' is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                title={`${label} (${spec.chordLabel})`}
                onMouseEnter={() => onPrefetchMode?.(stageId)}
                onFocus={() => onPrefetchMode?.(stageId)}
                onClick={() => onMode(stageId)}
              >
                <Icon size={15} strokeWidth={1.75} />
                <span className="floating-dock-label">{label}</span>
                {stageId === 'memory' && goalMet ? (
                  <span className="topbar-nav-dot is-complete" aria-hidden="true">
                    <Check size={10} strokeWidth={2.2} />
                  </span>
                ) : cnt !== null ? (
                  <span className="floating-dock-cnt num">{fmtCompactCount(cnt)}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      </div>
    </nav>
  );
}
