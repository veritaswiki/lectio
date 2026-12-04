/**
 * 段落身份对齐核心算法（Bigram Dice + LIS 逐字锚定 + 单调/带宽 DP）
 */

/** 一对段落算「同一段」的相似度下限。低于它宁可当作删旧增新，也不硬配 */
export const PAIR_MIN_SIMILARITY = 0.34;

/** 合并判定：旧段的字有这么大比例进了新段，就算被并进去了 */
export const MERGE_MIN_CONTAINMENT = 0.6;

/** 合并判定的位置惩罚：位置相差越远越不像同一次合并 */
export const MERGE_POSITION_PENALTY = 0.02;

/**
 * 合并搜索的最大位置差。score = containment − 0.02·|oi−ni|，而 containment ≤ 1，
 * 所以要胜过初始阈值就要求 0.02·|oi−ni| < 1 − 0.6，即 |oi−ni| < 20。
 */
export const MERGE_MAX_POSITION_DIFF =
  Math.ceil((1 - MERGE_MIN_CONTAINMENT) / MERGE_POSITION_PENALTY) - 1;

/** 单个 gap 用整矩阵 DP 的格子数上限 */
export const FULL_DP_CELLS = 60_000;

/** 整篇所有 gap 共用的整矩阵格子预算；用完之后剩下的 gap 一律走带宽 DP */
export const FULL_DP_BUDGET = 400_000;

/** 带宽 DP 的半宽：段落顺序基本单调，只算 |j − i·b/a| ≤ W 的对角带 */
export const DP_BAND = 32;

const NEG = -1e18;
const NEG_HALF = -5e17;

const DIR_DIAG = 1;
const DIR_UP = 2;
const DIR_LEFT = 3;

/** 字二元组 */
export function bigrams(text: string): Set<string> {
  const t = text.replace(/\s+/g, '').toLowerCase();
  if (t.length === 0) return new Set();
  if (t.length === 1) return new Set([t]);
  const out = new Set<string>();
  for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
  return out;
}

export function dice(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  const [small, large] = a.size <= b.size ? [a, b] : [b, a];
  for (const g of small) if (large.has(g)) inter++;
  return (2 * inter) / (a.size + b.size);
}

/** 旧段的字有多大比例出现在新段里（判定「两段被合并」） */
export function containmentOf(a: Set<string>, b: Set<string>): number {
  if (a.size === 0) return 0;
  let inter = 0;
  for (const g of a) if (b.has(g)) inter++;
  return inter / a.size;
}

/**
 * 第 1 档：逐字配对。只配对在旧、新两侧都「唯一出现」的文本，然后取最长上升子序列（LIS）保证保序。
 * 返回 oldMatched[oi] = ni（-1 表示没配上）。
 */
export function matchExact(oldTexts: string[], newTexts: string[]): Int32Array {
  const oldMatched = new Int32Array(oldTexts.length).fill(-1);

  const oldCount = new Map<string, number>();
  for (let oi = 0; oi < oldTexts.length; oi++) {
    oldCount.set(oldTexts[oi], (oldCount.get(oldTexts[oi]) ?? 0) + 1);
  }
  const newCount = new Map<string, number>();
  for (let ni = 0; ni < newTexts.length; ni++) {
    newCount.set(newTexts[ni], (newCount.get(newTexts[ni]) ?? 0) + 1);
  }
  const oldUniquePos = new Map<string, number>();
  for (let oi = 0; oi < oldTexts.length; oi++) {
    if (oldCount.get(oldTexts[oi]) === 1) oldUniquePos.set(oldTexts[oi], oi);
  }

  const pairOld: number[] = [];
  const pairNew: number[] = [];
  for (let ni = 0; ni < newTexts.length; ni++) {
    const text = newTexts[ni];
    if (newCount.get(text) !== 1) continue;
    const oi = oldUniquePos.get(text);
    if (oi === undefined) continue;
    pairOld.push(oi);
    pairNew.push(ni);
  }
  if (pairOld.length === 0) return oldMatched;

  const tail: number[] = [];
  const prev = new Int32Array(pairOld.length).fill(-1);
  for (let p = 0; p < pairOld.length; p++) {
    const oi = pairOld[p];
    let lo = 0;
    let hi = tail.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pairOld[tail[mid]] < oi) lo = mid + 1;
      else hi = mid;
    }
    prev[p] = lo > 0 ? tail[lo - 1] : -1;
    tail[lo] = p;
  }
  let p = tail.length > 0 ? tail[tail.length - 1] : -1;
  while (p >= 0) {
    oldMatched[pairOld[p]] = pairNew[p];
    p = prev[p];
  }
  return oldMatched;
}

/**
 * 第 2 档：a×b 的精确单调 DP（无带宽），返回配对 (oi, ni)。
 */
export function alignGapFull(
  a: number,
  b: number,
  sim: (i: number, j: number) => number,
  out: Array<[number, number]>,
): void {
  const w = b + 1;
  const dir = new Uint8Array((a + 1) * w);
  let prev = new Float64Array(w);
  let cur = new Float64Array(w);

  for (let i = 1; i <= a; i++) {
    cur[0] = 0;
    for (let j = 1; j <= b; j++) {
      const up = prev[j];
      const left = cur[j - 1];
      const s = sim(i - 1, j - 1);
      const diag = s >= PAIR_MIN_SIMILARITY ? prev[j - 1] + s : -1;
      const idx = i * w + j;
      if (diag >= up && diag >= left) {
        cur[j] = diag;
        dir[idx] = DIR_DIAG;
      } else if (up >= left) {
        cur[j] = up;
        dir[idx] = DIR_UP;
      } else {
        cur[j] = left;
        dir[idx] = DIR_LEFT;
      }
    }
    const t = prev;
    prev = cur;
    cur = t;
  }

  let i = a;
  let j = b;
  while (i > 0 && j > 0) {
    const d = dir[i * w + j];
    if (d === DIR_DIAG) {
      out.push([i - 1, j - 1]);
      i--;
      j--;
    } else if (d === DIR_UP) {
      i--;
    } else {
      j--;
    }
  }
  out.reverse();
}

/**
 * 第 2 档（大 gap 版）：带宽 DP，只算 |j − i·b/a| ≤ band 的对角带。
 */
export function alignGapBand(
  a: number,
  b: number,
  band: number,
  sim: (i: number, j: number) => number,
  out: Array<[number, number]>,
): void {
  const center = (i: number) => Math.round((i * b) / a);
  const lo = new Int32Array(a + 1);
  const hi = new Int32Array(a + 1);
  const dirs: Uint8Array[] = new Array(a + 1);

  let pbuf = new Float64Array(b + 1).fill(NEG);
  let cbuf = new Float64Array(b + 1).fill(NEG);
  let pLo = 1;
  let pHi = 0;
  let cLo = 1;
  let cHi = 0;

  for (let i = 0; i <= a; i++) {
    const c = center(i);
    const l = Math.max(0, c - band);
    const h = Math.min(b, c + band);
    lo[i] = l;
    hi[i] = h;

    for (let j = cLo; j <= cHi; j++) cbuf[j] = NEG;
    if (i === 0) {
      cbuf[0] = 0;
    } else {
      if (l === 0) cbuf[0] = 0;
      const rowDir = new Uint8Array(h - l + 1);
      for (let j = Math.max(l, 1); j <= h; j++) {
        const up = j >= pLo && j <= pHi ? pbuf[j] : NEG;
        const left = j > l ? cbuf[j - 1] : NEG;
        const s = sim(i - 1, j - 1);
        const diagBase = j - 1 >= pLo && j - 1 <= pHi ? pbuf[j - 1] : NEG;
        const diag =
          s >= PAIR_MIN_SIMILARITY && diagBase > NEG_HALF ? diagBase + s : NEG;
        const k = j - l;
        if (diag >= up && diag >= left) {
          cbuf[j] = diag;
          rowDir[k] = DIR_DIAG;
        } else if (up >= left) {
          cbuf[j] = up;
          rowDir[k] = DIR_UP;
        } else {
          cbuf[j] = left;
          rowDir[k] = DIR_LEFT;
        }
      }
      dirs[i] = rowDir;
    }
    cLo = l;
    cHi = h;
    const tb = pbuf;
    pbuf = cbuf;
    cbuf = tb;
    const tl = pLo;
    const th = pHi;
    pLo = cLo;
    pHi = cHi;
    cLo = tl;
    cHi = th;
  }

  let i = a;
  let j = b;
  while (i > 0 && j > 0) {
    const rowDir = dirs[i];
    if (!rowDir) {
      i--;
      continue;
    }
    const k = j - lo[i];
    if (k < 0 || k >= rowDir.length) {
      i--;
      continue;
    }
    const d = rowDir[k];
    if (d === DIR_DIAG) {
      out.push([i - 1, j - 1]);
      i--;
      j--;
    } else if (d === DIR_UP) {
      i--;
    } else {
      j--;
    }
  }
  out.reverse();
}
