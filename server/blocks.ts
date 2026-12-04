/**
 * 段落身份（Block Identity）
 *
 * 给每个段落一个稳定 uid，存进 topic_blocks；摘录记 uid 不记下标。
 * 每次写 body 时用三档序列对齐（逐字锚定 -> 间隙单调/带宽 DP -> 包含度合并）
 * 把「旧段 → 新段」重新配对，uid 跟着文字走。
 */

import { joinBlocks, splitBody, type DocBlock } from '../shared/blocks.ts';
import {
  alignGapBand,
  alignGapFull,
  bigrams,
  containmentOf,
  dice,
  DP_BAND,
  FULL_DP_BUDGET,
  FULL_DP_CELLS,
  matchExact,
  MERGE_MAX_POSITION_DIFF,
  MERGE_MIN_CONTAINMENT,
  MERGE_POSITION_PENALTY,
} from './blocksDp.ts';

export { joinBlocks, splitBody, type DocBlock };

export interface ReconcileResult {
  /** 对齐后的新段落表，uid 尽量沿用旧的 */
  blocks: DocBlock[];
  /** 旧 uid → 新 uid；映射到 null 表示这段确实被删了 */
  remap: Map<string, string | null>;
  /** 这次新分配的 uid */
  created: string[];
  /** 这次消失的 uid（值也是 null，方便按数组遍历） */
  removed: string[];
}

/**
 * 把新正文对齐到旧段落表上。
 * makeUid 由调用方注入（store 里用 uid('blk')），本模块保持纯函数、可单测。
 */
export function reconcileBlocks(
  oldBlocks: DocBlock[],
  newTexts: string[],
  makeUid: () => string,
): ReconcileResult {
  const remap = new Map<string, string | null>();
  const created: string[] = [];

  if (oldBlocks.length === 0) {
    const blocks = newTexts.map((text, ord) => ({ uid: makeUid(), ord, text }));
    for (const b of blocks) created.push(b.uid);
    return { blocks, remap, created, removed: [] };
  }

  const n = oldBlocks.length;
  const m = newTexts.length;

  const oldTexts = oldBlocks.map((b) => b.text);
  const oldGramCache: Array<Set<string> | undefined> = new Array(n);
  const newGramCache: Array<Set<string> | undefined> = new Array(m);
  const oldGram = (i: number): Set<string> => {
    let g = oldGramCache[i];
    if (!g) {
      g = bigrams(oldTexts[i]);
      oldGramCache[i] = g;
    }
    return g;
  };
  const newGram = (j: number): Set<string> => {
    let g = newGramCache[j];
    if (!g) {
      g = bigrams(newTexts[j]);
      newGramCache[j] = g;
    }
    return g;
  };

  const normLenCache = new Int32Array(m).fill(-1);
  const newNormLen = (j: number): number => {
    let l = normLenCache[j];
    if (l < 0) {
      l = newTexts[j].replace(/\s+/g, '').length;
      normLenCache[j] = l;
    }
    return l;
  };

  // 第 1 档：逐字配对
  const oldToNew = matchExact(oldTexts, newTexts);

  // 第 2 档：只对「逐字锚点之间」的残余子序列跑 DP
  const pairs: Array<{ oi: number; ni: number }> = [];
  for (let oi = 0; oi < n; oi++) if (oldToNew[oi] >= 0) pairs.push({ oi, ni: oldToNew[oi] });
  pairs.sort((x, y) => x.ni - y.ni);

  const gapPairs: Array<[number, number]> = [];
  let fullDpBudget = FULL_DP_BUDGET;
  const runGap = (i0: number, i1: number, j0: number, j1: number) => {
    const a = i1 - i0;
    const b = j1 - j0;
    if (a <= 0 || b <= 0) return;
    const local: Array<[number, number]> = [];
    const sim = (i: number, j: number) => {
      const oi = i0 + i;
      const ni = j0 + j;
      return oldTexts[oi] === newTexts[ni] ? 1 : dice(oldGram(oi), newGram(ni));
    };
    const cells = a * b;
    if (cells <= FULL_DP_CELLS && cells <= fullDpBudget) {
      fullDpBudget -= cells;
      alignGapFull(a, b, sim, local);
    } else {
      alignGapBand(a, b, DP_BAND, sim, local);
    }
    for (const [i, j] of local) gapPairs.push([i0 + i, j0 + j]);
  };

  let prevOi = 0;
  let prevNi = 0;
  for (const p of pairs) {
    runGap(prevOi, p.oi, prevNi, p.ni);
    prevOi = p.oi + 1;
    prevNi = p.ni + 1;
  }
  runGap(prevOi, n, prevNi, m);

  for (const [oi, ni] of gapPairs) oldToNew[oi] = ni;
  const pairedOld = new Uint8Array(n);
  for (let oi = 0; oi < n; oi++) if (oldToNew[oi] >= 0) pairedOld[oi] = 1;

  // 第 3 档：合并。没配上的旧段，字大多落在某个新段里 → 迁过去
  const mergedInto = new Map<number, number>();
  const unmatchedOld: number[] = [];
  for (let oi = 0; oi < n; oi++) if (!pairedOld[oi]) unmatchedOld.push(oi);

  if (unmatchedOld.length > 0 && m > 0) {
    const sizeOk = (aSize: number, bIdx: number): boolean =>
      newNormLen(bIdx) >= MERGE_MIN_CONTAINMENT * aSize &&
      newGram(bIdx).size >= MERGE_MIN_CONTAINMENT * aSize;

    const winLo = (oi: number) => Math.max(0, oi - MERGE_MAX_POSITION_DIFF);
    const winHi = (oi: number) => Math.min(m - 1, oi + MERGE_MAX_POSITION_DIFF);

    const bruteCells = unmatchedOld.length * (2 * MERGE_MAX_POSITION_DIFF + 1);
    if (bruteCells <= 300_000) {
      for (const oi of unmatchedOld) {
        const a = oldGram(oi);
        const aSize = a.size;
        let bestNew = -1;
        let bestScore = MERGE_MIN_CONTAINMENT;
        for (let ni = winLo(oi); ni <= winHi(oi); ni++) {
          if (!sizeOk(aSize, ni)) continue;
          const score =
            containmentOf(a, newGram(ni)) - Math.abs(oi - ni) * MERGE_POSITION_PENALTY;
          if (score > bestScore) {
            bestScore = score;
            bestNew = ni;
          }
        }
        if (bestNew >= 0) mergedInto.set(oi, bestNew);
      }
    } else {
      const post = new Map<string, number[]>();
      for (let ni = 0; ni < m; ni++) {
        for (const g of newGram(ni)) {
          const list = post.get(g);
          if (list) list.push(ni);
          else post.set(g, [ni]);
        }
      }
      for (const oi of unmatchedOld) {
        const a = oldGram(oi);
        const aSize = a.size;
        if (aSize === 0) continue;
        const hits = new Map<number, number>();
        const lo = winLo(oi);
        const hi = winHi(oi);
        for (const g of a) {
          const list = post.get(g);
          if (!list) continue;
          for (const ni of list) {
            if (ni < lo || ni > hi) continue;
            hits.set(ni, (hits.get(ni) ?? 0) + 1);
          }
        }
        let bestNew = -1;
        let bestScore = MERGE_MIN_CONTAINMENT;
        for (const [ni, inter] of hits) {
          if (!sizeOk(aSize, ni)) continue;
          const score = inter / aSize - Math.abs(oi - ni) * MERGE_POSITION_PENALTY;
          if (score > bestScore) {
            bestScore = score;
            bestNew = ni;
          }
        }
        if (bestNew >= 0) mergedInto.set(oi, bestNew);
      }
    }
  }

  // 定 uid：每个新段收齐认领者，位置靠前的旧段优先继承
  const claimants: number[][] = newTexts.map(() => []);
  for (let oi = 0; oi < n; oi++) {
    const ni = oldToNew[oi];
    if (ni >= 0) claimants[ni].push(oi);
  }
  for (const [oi, ni] of mergedInto) claimants[ni].push(oi);
  for (const list of claimants) list.sort((a, b) => a - b);

  const blocks: DocBlock[] = newTexts.map((text, ord) => {
    const owners = claimants[ord];
    if (owners.length === 0) {
      const fresh = makeUid();
      created.push(fresh);
      return { uid: fresh, ord, text };
    }
    return { uid: oldBlocks[owners[0]].uid, ord, text };
  });

  const kept = new Set(blocks.map((b) => b.uid));
  for (let oi = 0; oi < n; oi++) {
    const oldUid = oldBlocks[oi].uid;
    const ni = oldToNew[oi] >= 0 ? oldToNew[oi] : mergedInto.get(oi);
    remap.set(oldUid, ni !== undefined ? blocks[ni].uid : null);
  }
  const removed = oldBlocks.filter((b) => !kept.has(b.uid)).map((b) => b.uid);

  return { blocks, remap, created, removed };
}
