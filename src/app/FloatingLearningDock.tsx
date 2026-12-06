import { fmtCompactCount } from '../ui/Formatters.ts';
import { MODULE_BY_ID } from './moduleRegistry.ts';
import type { WorkspaceMode } from './useStore.ts';

export interface FloatingLearningDockProps {
  mode: WorkspaceMode;
  onMode: (mode: WorkspaceMode) => void;
  onPrefetchMode?: (mode: WorkspaceMode) => void;
  dueCount: number;
}

const FLOW_STAGES: readonly { id: WorkspaceMode; label: string }[] = [
  { id: 'read', label: '精读' },
  { id: 'daily', label: '日记' },
  { id: 'whiteboard', label: '白板' },
  { id: 'memory', label: '复习' },
  { id: 'lexicon', label: '词库' },
];

export function FloatingLearningDock({
  mode,
  onMode,
  onPrefetchMode,
  dueCount,
}: FloatingLearningDockProps) {
  return (
    <nav className="floating-dock" aria-label="底部主导航">
      <div className="floating-dock-inner">
        <div className="floating-dock-track">
          {FLOW_STAGES.map((stage) => {
            const spec = MODULE_BY_ID[stage.id];
            const Icon = spec.Icon;
            const active = mode === stage.id;
            const cnt = stage.id === 'memory' && dueCount > 0 ? dueCount : null;
            return (
              <button
                key={stage.id}
                type="button"
                className={`floating-dock-item${active ? ' is-active' : ''}`}
                aria-current={active ? 'page' : undefined}
                title={`${spec.label} (${spec.chordLabel})`}
                onMouseEnter={() => onPrefetchMode?.(stage.id)}
                onFocus={() => onPrefetchMode?.(stage.id)}
                onClick={() => onMode(stage.id)}
              >
                <Icon size={15} strokeWidth={1.75} />
                <span className="floating-dock-label">{stage.label}</span>
                {cnt !== null && (
                  <span className="floating-dock-cnt num is-due">{fmtCompactCount(cnt)}</span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </nav>
  );
}
