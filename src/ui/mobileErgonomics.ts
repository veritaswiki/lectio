export const MOBILE_VIEWPORT_WIDTH = 390;
export const MOBILE_VIEWPORT_HEIGHT = 844;
export const MIN_TOUCH_TARGET_PX = 44;

export interface TouchTargetBox {
  width: number;
  height: number;
}

export interface MobileDrawerGeometry {
  width: number;
  maxWidth: number;
  actionHitSize: number;
  overflowsHorizontally: boolean;
}

export interface BottomDockGeometry {
  itemWidth: number;
  itemHeight: number;
  totalWidth: number;
  overflowsHorizontally: boolean;
  meetsTouchTarget: boolean;
}

export function clampTouchTargetSize(width: number, height: number): TouchTargetBox {
  const safeW = Number.isFinite(width) ? width : MIN_TOUCH_TARGET_PX;
  const safeH = Number.isFinite(height) ? height : MIN_TOUCH_TARGET_PX;
  return {
    width: Math.max(MIN_TOUCH_TARGET_PX, Math.round(safeW)),
    height: Math.max(MIN_TOUCH_TARGET_PX, Math.round(safeH)),
  };
}

export function computeMobileDrawerGeometry(
  viewportWidth: number,
  preferredWidth: number,
  safeInsetLeft = 0,
  safeInsetRight = 0,
): MobileDrawerGeometry {
  const safeVw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : MOBILE_VIEWPORT_WIDTH;
  const insets =
    (Number.isFinite(safeInsetLeft) ? Math.max(0, safeInsetLeft) : 0) +
    (Number.isFinite(safeInsetRight) ? Math.max(0, safeInsetRight) : 0);
  const maxWidth = Math.max(MIN_TOUCH_TARGET_PX, Math.floor(safeVw - insets));
  const rawPreferred = Number.isFinite(preferredWidth) ? preferredWidth : 288;
  const width = Math.min(maxWidth, Math.max(240, Math.round(rawPreferred)));
  return {
    width,
    maxWidth,
    actionHitSize: MIN_TOUCH_TARGET_PX,
    overflowsHorizontally: width + insets > safeVw,
  };
}

export function computeBottomDockGeometry(
  viewportWidth: number,
  itemCount: number,
  gapPx = 2,
  paddingX = 12,
): BottomDockGeometry {
  const safeVw = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : MOBILE_VIEWPORT_WIDTH;
  const count = Math.max(1, Math.floor(Number.isFinite(itemCount) ? itemCount : 1));
  const gap = Math.max(0, Number.isFinite(gapPx) ? gapPx : 0);
  const pad = Math.max(0, Number.isFinite(paddingX) ? paddingX : 0);
  const available = Math.max(0, safeVw - pad - gap * Math.max(0, count - 1));
  const itemWidth = Math.floor(available / count);
  const totalWidth = itemWidth * count + gap * Math.max(0, count - 1) + pad;
  return {
    itemWidth,
    itemHeight: MIN_TOUCH_TARGET_PX,
    totalWidth,
    overflowsHorizontally: totalWidth > safeVw,
    meetsTouchTarget: itemWidth >= MIN_TOUCH_TARGET_PX && MIN_TOUCH_TARGET_PX >= 44,
  };
}

export function hasHorizontalOverflow(contentWidth: number, viewportWidth: number): boolean {
  if (!Number.isFinite(contentWidth) || !Number.isFinite(viewportWidth)) return false;
  return contentWidth > viewportWidth + 0.5;
}

export function isZeroClsTransition(
  before: { top: number; left: number; width: number; height: number },
  after: { top: number; left: number; width: number; height: number },
  epsilon = 0.5,
): boolean {
  return (
    Math.abs(before.top - after.top) <= epsilon &&
    Math.abs(before.left - after.left) <= epsilon &&
    Math.abs(before.width - after.width) <= epsilon &&
    Math.abs(before.height - after.height) <= epsilon
  );
}
