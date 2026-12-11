import type { parseBlockRefs } from '../../../shared/blockRefs.ts';

export type ParsedBlockRef = ReturnType<typeof parseBlockRefs>[number];
export type BulletClickAction = 'pin' | 'toggle_collapse' | 'focus';
export type OutlinerPreviewSlice =
  | { kind: 'plain'; text: string; key: string }
  | { kind: 'ref'; targetId: string; key: string };

export function resolveBulletClickAction(input: { shiftKey: boolean; hasChildren: boolean }): BulletClickAction {
  if (input.shiftKey) return 'pin';
  return input.hasChildren ? 'toggle_collapse' : 'focus';
}

export function shouldStartEditOnKeyDown(input: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  hasSelection: boolean;
}): boolean {
  if (input.metaKey || input.ctrlKey || input.altKey || input.hasSelection) return false;
  return input.key === 'e' || input.key === 'E' || input.key === 'Enter';
}

export function buildOutlinerRowClassName(input: {
  focused: boolean;
  focusMode: boolean;
  collapsed: boolean;
  hasChildren: boolean;
}): string {
  return [
    'ol-row',
    input.focused ? 'is-focused' : '',
    input.focusMode && !input.focused ? 'is-dimmed' : '',
    input.collapsed && input.hasChildren ? 'is-collapsed' : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export function sliceOutlinerPreviewSegments(
  text: string,
  refTokens: readonly Pick<ParsedBlockRef, 'index' | 'length' | 'refType' | 'targetId'>[],
  contentStart: number,
): OutlinerPreviewSlice[] {
  const slices: OutlinerPreviewSlice[] = [];
  let cursor = contentStart;
  refTokens.forEach((tok, idx) => {
    if (tok.index < contentStart) return;
    if (tok.index > cursor) slices.push({ kind: 'plain', text: text.slice(cursor, tok.index), key: `s-${idx}` });
    if (tok.refType === 'ref') slices.push({ kind: 'ref', targetId: tok.targetId, key: `ref-${tok.targetId}-${idx}` });
    cursor = tok.index + tok.length;
  });
  if (cursor < text.length) slices.push({ kind: 'plain', text: text.slice(cursor), key: 'tail' });
  return slices;
}
