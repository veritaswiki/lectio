import { PanelBottom, PanelLeft, PanelLeftClose, PanelRight } from 'lucide-react';
import type { CSSProperties } from 'react';
import { computeDockPreviewRect, type DockZone } from './dockGeometry.ts';
import { DURATION_MS, usePresence } from './motion.ts';

export type DockTarget = DockZone;

export interface DockDropOverlayProps {
  active: boolean;
  hovered: DockTarget | null;
  allowBottom?: boolean;
  allowSidebar?: boolean;
  sidebarDock?: 'left' | 'right' | 'float';
  sidebarWidth?: number;
  railWidth?: number;
  bottomHeight?: number;
  label: string;
}

const DOCK_HINT_PREFIX: Record<Exclude<DockTarget, 'float'>, string> = {
  left: '松手停靠到左侧',
  right: '松手停靠到右侧',
  bottom: '松手停靠到底部',
  sidebar: '松手嵌回侧栏',
};

export function getViewportSize(): { vw: number; vh: number } {
  if (typeof window === 'undefined') return { vw: 1440, vh: 900 };
  return { vw: window.innerWidth, vh: window.innerHeight };
}

export function resolveDockHintText(hovered: DockTarget | null, label: string): string {
  if (hovered && hovered !== 'float') return `${DOCK_HINT_PREFIX[hovered]} · ${label}`;
  return `松手以自由浮窗打开「${label}」· Esc 取消`;
}

export function DockDropOverlay({
  active,
  hovered,
  allowBottom = false,
  allowSidebar = false,
  sidebarDock = 'left',
  sidebarWidth = 252,
  railWidth = 280,
  bottomHeight = 260,
  label,
}: DockDropOverlayProps) {
  const { mounted, state } = usePresence(active, DURATION_MS.exit);
  if (!mounted) return null;

  const { vw, vh } = getViewportSize();
  const ghostRect =
    hovered && hovered !== 'float'
      ? computeDockPreviewRect(hovered, vw, vh, { railWidth, bottomHeight, sidebarDock, sidebarWidth })
      : null;

  const zones = [
    { target: 'left' as const, cls: 'dock-zone-left', text: '左侧停靠', Icon: PanelLeft, show: true },
    { target: 'right' as const, cls: 'dock-zone-right', text: '右侧停靠', Icon: PanelRight, show: true },
    { target: 'bottom' as const, cls: 'dock-zone-bottom', text: '底部停靠', Icon: PanelBottom, show: allowBottom },
    {
      target: 'sidebar' as const,
      cls: `dock-zone-sidebar${sidebarDock === 'right' ? ' is-right' : ''}`,
      text: '嵌回侧栏',
      Icon: PanelLeftClose,
      show: allowSidebar && sidebarDock !== 'float',
    },
  ];

  return (
    <div className="dock-overlay" data-state={state} aria-hidden="true">
      {ghostRect && (
        <div
          className="dock-snap-ghost"
          style={
            {
              '--ghost-x': `${ghostRect.x}px`,
              '--ghost-y': `${ghostRect.y}px`,
              '--ghost-w': `${ghostRect.w}px`,
              '--ghost-h': `${ghostRect.h}px`,
            } as CSSProperties
          }
        />
      )}
      {zones
        .filter((z) => z.show)
        .map(({ target, cls, text, Icon }) => (
          <div key={target} className={`dock-zone ${cls}${hovered === target ? ' is-hot' : ''}`}>
            <Icon size={15} strokeWidth={1.75} />
            <span>{text}</span>
          </div>
        ))}
      <div className={`dock-zone-center${hovered === 'float' ? ' is-hot' : ''}`}>
        <span>{resolveDockHintText(hovered, label)}</span>
      </div>
    </div>
  );
}
