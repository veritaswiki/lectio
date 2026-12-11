import { type CSSProperties, useEffect, useRef } from 'react';
import { DURATION_MS, usePresence } from '../ui/motion.ts';
import {
  buildLibraryTreeMenuEntries,
  computeMenuPosition,
  type LibraryTreeMenuHandlers,
  type LibraryTreeMenuState,
} from './libraryTreeMenuModel.ts';

export type { LibraryTreeMenuState } from './libraryTreeMenuModel.ts';

export interface LibraryTreeMenuProps extends LibraryTreeMenuHandlers {
  menu: LibraryTreeMenuState | null;
  onClose: () => void;
}

export function LibraryTreeMenu(props: LibraryTreeMenuProps) {
  const { menu, onClose, activeHookTopicId = null, isHoisted = false, ...rest } = props;
  const ref = useRef<HTMLDivElement | null>(null);
  const { mounted, state } = usePresence(Boolean(menu), DURATION_MS.exit);
  const lastMenuRef = useRef<{ menu: LibraryTreeMenuState; isHoisted: boolean } | null>(null);

  if (menu) {
    lastMenuRef.current = { menu, isHoisted };
  }

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu, onClose]);

  if (!mounted || !lastMenuRef.current) return null;

  const activeMenu = menu ?? lastMenuRef.current.menu;
  const effectiveHoisted = menu ? isHoisted : lastMenuRef.current.isHoisted;
  const { popX, popY } = computeMenuPosition(activeMenu.x, activeMenu.y, window.innerWidth, window.innerHeight);
  const entries = buildLibraryTreeMenuEntries(activeMenu.node, {
    ...rest,
    activeHookTopicId,
    isHoisted: effectiveHoisted,
  });

  return (
    <div
      ref={ref}
      className="ctx-menu"
      data-state={state}
      role="menu"
      style={{ '--pop-x': `${popX}px`, '--pop-y': `${popY}px` } as CSSProperties}
    >
      {entries.map((entry) =>
        entry.kind === 'sep' ? (
          <div key={entry.id} className="ctx-sep" />
        ) : (
          <button
            key={entry.id}
            type="button"
            role="menuitem"
            className={entry.danger ? 'is-danger' : undefined}
            onClick={() => {
              entry.action();
              onClose();
            }}
          >
            {entry.label}
          </button>
        ),
      )}
    </div>
  );
}
