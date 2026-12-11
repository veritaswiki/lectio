export type ContextMenuEntry =
  | { kind: 'sep'; id: string }
  | { kind: 'group'; id: string; label: string }
  | {
      kind: 'item';
      id: string;
      label: string;
      shortcut?: string;
      danger?: boolean;
      disabled?: boolean;
      action: () => void;
    };

export interface MenuViewportBounds {
  width: number;
  height: number;
  padding?: number;
}

export interface MenuSize {
  width: number;
  height: number;
}

export interface ComputedMenuPosition {
  x: number;
  y: number;
  originX: 'left' | 'right';
  originY: 'top' | 'bottom';
  maxHeight: number;
}

export interface NativeContextMenuCheck {
  shiftKey?: boolean;
  isEditableTarget?: boolean;
  hasNonCollapsedSelection?: boolean;
  selectionInsideTarget?: boolean;
  allowOnSelection?: boolean;
}

const SHORTCUT_TOKEN_RE = /^(?:[⌥⌃⇧⌘]+[^\s)]{1,4}|F(?:[1-9]|1[0-2])|⇧?Insert|Esc|Del|Enter|Tab|Space)$/;

export function splitShortcutFromLabel(label: string): { text: string; shortcut?: string } {
  const match = label.match(/^(.*?)\s*\(([^()]+)\)$/);
  if (!match) return { text: label };
  const text = match[1]?.trim() ?? '';
  const candidate = match[2]?.trim() ?? '';
  if (!text || !SHORTCUT_TOKEN_RE.test(candidate)) return { text: label };
  return { text, shortcut: candidate };
}

export function computeContextMenuPosition(
  anchorX: number,
  anchorY: number,
  menuSize: MenuSize,
  viewport: MenuViewportBounds,
): ComputedMenuPosition {
  const pad = Number.isFinite(viewport.padding) ? Math.max(4, viewport.padding!) : 8;
  const vw = Number.isFinite(viewport.width) && viewport.width > 0 ? viewport.width : 1280;
  const vh = Number.isFinite(viewport.height) && viewport.height > 0 ? viewport.height : 800;
  const mw = Number.isFinite(menuSize.width) && menuSize.width > 0 ? menuSize.width : 220;
  const mh = Number.isFinite(menuSize.height) && menuSize.height > 0 ? menuSize.height : 280;
  const maxHeight = Math.max(120, Math.floor(vh - pad * 2));
  const effW = Math.min(mw, Math.max(120, vw - pad * 2));
  const effH = Math.min(mh, maxHeight);
  const safeX = Number.isFinite(anchorX) ? anchorX : pad;
  const safeY = Number.isFinite(anchorY) ? anchorY : pad;
  const maxX = Math.max(pad, vw - effW - pad);
  const maxY = Math.max(pad, vh - effH - pad);

  let x: number;
  let originX: 'left' | 'right' = 'left';
  if (safeX + effW <= vw - pad && safeX >= pad) {
    x = safeX;
  } else if (safeX - effW >= pad && safeX <= vw - pad) {
    x = safeX - effW;
    originX = 'right';
  } else {
    x = Math.min(Math.max(pad, safeX), maxX);
    if (x < safeX) originX = 'right';
  }

  let y: number;
  let originY: 'top' | 'bottom' = 'top';
  if (safeY + effH <= vh - pad && safeY >= pad) {
    y = safeY;
  } else if (safeY - effH >= pad && safeY <= vh - pad) {
    y = safeY - effH;
    originY = 'bottom';
  } else {
    y = Math.min(Math.max(pad, safeY), maxY);
    if (y < safeY) originY = 'bottom';
  }

  return {
    x: Math.round(x),
    y: Math.round(y),
    originX,
    originY,
    maxHeight,
  };
}

export function normalizeContextMenuEntries(
  entries: readonly ContextMenuEntry[],
): ContextMenuEntry[] {
  const withoutEmptyGroups: ContextMenuEntry[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (entry.kind === 'group') {
      let hasFollowingItem = false;
      for (let j = i + 1; j < entries.length; j += 1) {
        const next = entries[j]!;
        if (next.kind === 'item') {
          hasFollowingItem = true;
          break;
        }
        if (next.kind === 'group' || next.kind === 'sep') break;
      }
      if (!hasFollowingItem) continue;
    }
    withoutEmptyGroups.push(entry);
  }

  const result: ContextMenuEntry[] = [];
  for (const entry of withoutEmptyGroups) {
    if (entry.kind === 'sep') {
      const prev = result[result.length - 1];
      if (!prev || prev.kind === 'sep' || prev.kind === 'group') continue;
    }
    result.push(entry);
  }
  while (result.length > 0 && result[result.length - 1]?.kind !== 'item') {
    result.pop();
  }
  return result;
}

export function getNavigableMenuIndices(entries: readonly ContextMenuEntry[]): number[] {
  const indices: number[] = [];
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]!;
    if (entry.kind === 'item' && !entry.disabled) {
      indices.push(i);
    }
  }
  return indices;
}

export function stepMenuActiveIndex(
  entries: readonly ContextMenuEntry[],
  currentIndex: number,
  key: 'ArrowDown' | 'ArrowUp' | 'Home' | 'End',
): number {
  const navigable = getNavigableMenuIndices(entries);
  if (navigable.length === 0) return -1;
  if (key === 'Home') return navigable[0]!;
  if (key === 'End') return navigable[navigable.length - 1]!;
  const pos = navigable.indexOf(currentIndex);
  if (pos === -1) {
    return key === 'ArrowDown' ? navigable[0]! : navigable[navigable.length - 1]!;
  }
  const delta = key === 'ArrowDown' ? 1 : -1;
  return navigable[(pos + delta + navigable.length) % navigable.length]!;
}

export function shouldPreserveNativeContextMenu(check: NativeContextMenuCheck): boolean {
  if (check.shiftKey) return true;
  if (check.isEditableTarget) return true;
  if (
    check.hasNonCollapsedSelection &&
    check.selectionInsideTarget !== false &&
    !check.allowOnSelection
  ) {
    return true;
  }
  return false;
}

export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
}

export function shouldPreserveNativeContextMenuEvent(
  event: { shiftKey: boolean; target: EventTarget | null },
  options?: { allowOnSelection?: boolean; container?: HTMLElement | null },
): boolean {
  const isEditableTarget = isEditableEventTarget(event.target);
  let hasNonCollapsedSelection = false;
  let selectionInsideTarget = false;
  if (typeof window !== 'undefined' && typeof window.getSelection === 'function') {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.toString().trim().length > 0) {
      hasNonCollapsedSelection = true;
      const anchorNode = sel.anchorNode;
      const scope =
        options?.container ??
        (typeof HTMLElement !== 'undefined' && event.target instanceof HTMLElement
          ? event.target
          : null);
      selectionInsideTarget = Boolean(scope && anchorNode && scope.contains(anchorNode));
    }
  }
  return shouldPreserveNativeContextMenu({
    shiftKey: event.shiftKey,
    isEditableTarget,
    hasNonCollapsedSelection,
    selectionInsideTarget,
    allowOnSelection: options?.allowOnSelection,
  });
}
