import type { CSSProperties } from 'react';

export const OUTLINE_SECTION_GAP_PX = 24;
export const OUTLINE_SECTION_PADDING_TOP_PX = 20;
export const OUTLINE_ROW_PADDING_Y_PX = 10;
export const OUTLINE_ROW_MIN_HEIGHT_PX = 40;

export interface HairlineRowOptions {
  indentPx?: number;
  isRunning?: boolean;
  isSelected?: boolean;
}

export function computeTreeRowIndentPx(depth: number): number {
  if (!Number.isFinite(depth) || depth <= 0) {
    return 0;
  }
  const normalized = Math.floor(depth);
  if (normalized <= 5) {
    return normalized * 18;
  }
  return Math.min(130, 90 + (normalized - 5) * 8);
}

export function buildSectionStackStyle(): CSSProperties {
  return {
    display: 'flex',
    flexDirection: 'column',
    gap: OUTLINE_SECTION_GAP_PX,
  };
}

export function buildFlatSectionStyle(sectionIndex: number): CSSProperties {
  const hasTopDivider = Number.isFinite(sectionIndex) && sectionIndex > 0;
  return {
    borderTop: hasTopDivider ? '1px solid var(--border-subtle)' : 'none',
    borderRight: 'none',
    borderBottom: 'none',
    borderLeft: 'none',
    borderRadius: 0,
    boxShadow: 'none',
    background: 'transparent',
    paddingTop: hasTopDivider ? OUTLINE_SECTION_PADDING_TOP_PX : 0,
    paddingRight: 0,
    paddingBottom: 0,
    paddingLeft: 0,
  };
}

export function buildFlatHeadStyle(): CSSProperties {
  return {
    display: 'flex',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 12,
    marginBottom: 12,
    paddingTop: 0,
    paddingRight: 0,
    paddingBottom: 0,
    paddingLeft: 0,
    borderBottom: 'none',
  };
}

export function buildHairlineListStyle(): CSSProperties {
  return {
    display: 'flex',
    flexDirection: 'column',
    gap: 0,
    borderTop: 'none',
    borderRight: 'none',
    borderBottom: 'none',
    borderLeft: 'none',
    borderRadius: 0,
    background: 'transparent',
    boxShadow: 'none',
    paddingTop: 0,
    paddingRight: 0,
    paddingBottom: 0,
    paddingLeft: 0,
  };
}

export function buildHairlineRowStyle(
  index: number,
  total: number,
  opts?: HairlineRowOptions,
): CSSProperties {
  const isLast =
    !Number.isFinite(index) ||
    !Number.isFinite(total) ||
    total <= 0 ||
    index >= total - 1;
  const rawIndent = opts?.indentPx;
  const indentPx =
    rawIndent !== undefined && Number.isFinite(rawIndent) && rawIndent > 0
      ? Math.round(rawIndent)
      : 0;
  const isHighlighted = Boolean(opts?.isRunning || opts?.isSelected);

  return {
    minHeight: OUTLINE_ROW_MIN_HEIGHT_PX,
    paddingTop: OUTLINE_ROW_PADDING_Y_PX,
    paddingRight: 0,
    paddingBottom: OUTLINE_ROW_PADDING_Y_PX,
    paddingLeft: indentPx,
    borderTop: 'none',
    borderRight: 'none',
    borderBottom: isLast ? 'none' : '1px solid var(--border-subtle)',
    borderLeft: 'none',
    borderRadius: 0,
    background: isHighlighted ? 'var(--accent-soft)' : 'transparent',
    boxShadow: isHighlighted ? 'inset 2px 0 0 var(--accent)' : 'none',
  };
}

export function buildFlushTableCellStyle(
  colIndex: number,
  colCount: number,
  isLastRow: boolean,
): CSSProperties {
  const isFirstCol = Number.isFinite(colIndex) && colIndex <= 0;
  const isLastCol =
    Number.isFinite(colIndex) &&
    Number.isFinite(colCount) &&
    colCount > 0 &&
    colIndex >= colCount - 1;

  return {
    paddingTop: OUTLINE_ROW_PADDING_Y_PX,
    paddingRight: isLastCol ? 0 : 10,
    paddingBottom: OUTLINE_ROW_PADDING_Y_PX,
    paddingLeft: isFirstCol ? 0 : 10,
    borderTop: 'none',
    borderBottom: isLastRow ? 'none' : '1px solid var(--border-subtle)',
  };
}
