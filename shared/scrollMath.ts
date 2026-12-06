/**
 * 阅读台滚动定位纯函数：给定单调不减的段落顶边数组与基准线，找到当前所处段落下标。
 */

/** 二分查找 O(log N)：最后一个 offsets[i] <= line 的下标（空数组或全大于 line 时返回 0）。 */
export function findCurrentBlock(offsets: readonly number[], line: number): number {
  const len = offsets.length;
  if (len === 0) return 0;
  if (!Number.isFinite(line)) {
    return line === Number.POSITIVE_INFINITY ? len - 1 : 0;
  }
  let lo = 0;
  let hi = len - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if ((offsets[mid] ?? 0) <= line) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

/** 线性扫描对照实现 O(N)，用于单测等价性验证与基准测试。 */
export function findCurrentBlockLinear(offsets: readonly number[], line: number): number {
  const len = offsets.length;
  if (len === 0) return 0;
  if (!Number.isFinite(line)) {
    return line === Number.POSITIVE_INFINITY ? len - 1 : 0;
  }
  let ans = 0;
  for (let i = 0; i < len; i++) {
    if ((offsets[i] ?? 0) <= line) {
      ans = i;
    } else {
      break;
    }
  }
  return ans;
}
