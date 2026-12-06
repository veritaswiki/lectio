/**
 * 滚动定位纯函数的单测 + 性能回归。
 *
 * findCurrentBlock 是阅读台每帧滚动都要调用的热函数（见 shared/scrollMath.ts）。
 */

import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { describe, it } from 'node:test';
import { findCurrentBlock, findCurrentBlockLinear } from '../shared/scrollMath.ts';

/** 生成单调不减的顶边序列（每段高度 40..280） */
function makeOffsets(n: number): number[] {
  const offsets = new Array<number>(n);
  let y = 0;
  for (let i = 0; i < n; i++) {
    y += 40 + ((i * 37) % 240);
    offsets[i] = y;
  }
  return offsets;
}

describe('滚动定位 findCurrentBlock', () => {
  it('二分与线性在随机单调序列上结果一致', () => {
    let seed = 123456789;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff;
    };

    for (let round = 0; round < 50; round++) {
      const n = 1 + Math.floor(rand() * 300);
      const offsets = makeOffsets(n);
      const lo = offsets[0] - 100;
      const hi = offsets[n - 1] + 100;
      for (let k = 0; k < 60; k++) {
        const line = k % 7 === 0 ? offsets[Math.floor(rand() * n)] : lo + rand() * (hi - lo);
        assert.equal(
          findCurrentBlock(offsets, line),
          findCurrentBlockLinear(offsets, line),
          `n=${n} line=${line} 时两种实现结果不一致`,
        );
      }
    }
  });

  it('边界：空数组 / 单段 / 线在首段之上 / 末段之下 / 正好落在顶边', () => {
    assert.equal(findCurrentBlock([], 999), 0, '空数组回退 0');
    assert.equal(findCurrentBlock([100], 0), 0, '唯一一段，线在其上方');
    assert.equal(findCurrentBlock([100], 100), 0, '正好落在顶边算当前段');
    assert.equal(findCurrentBlock([100], 101), 0);

    const offsets = [10, 50, 90, 130];
    assert.equal(findCurrentBlock(offsets, 0), 0, '线在第一段之上');
    assert.equal(findCurrentBlock(offsets, 10), 0);
    assert.equal(findCurrentBlock(offsets, 49), 0);
    assert.equal(findCurrentBlock(offsets, 50), 1);
    assert.equal(findCurrentBlock(offsets, 89), 1);
    assert.equal(findCurrentBlock(offsets, 90), 2);
    assert.equal(findCurrentBlock(offsets, 1e9), 3, '线在最后一段之下 → 最后一段');
  });

  it('非有限 line (NaN / -Infinity / +Infinity) 在空数组与非空数组上二分与线性等价', () => {
    const cases: Array<{ offsets: readonly number[]; line: number; expected: number }> = [
      { offsets: [], line: Number.NaN, expected: 0 },
      { offsets: [], line: Number.NEGATIVE_INFINITY, expected: 0 },
      { offsets: [], line: Number.POSITIVE_INFINITY, expected: 0 },
      { offsets: [100], line: Number.NaN, expected: 0 },
      { offsets: [100], line: Number.NEGATIVE_INFINITY, expected: 0 },
      { offsets: [100], line: Number.POSITIVE_INFINITY, expected: 0 },
      { offsets: [10, 50, 90, 130], line: Number.NaN, expected: 0 },
      { offsets: [10, 50, 90, 130], line: Number.NEGATIVE_INFINITY, expected: 0 },
      { offsets: [10, 50, 90, 130], line: Number.POSITIVE_INFINITY, expected: 3 },
    ];

    for (const { offsets, line, expected } of cases) {
      const bin = findCurrentBlock(offsets, line);
      const lin = findCurrentBlockLinear(offsets, line);
      assert.equal(bin, expected, `binary mismatch for n=${offsets.length}, line=${line}`);
      assert.equal(lin, expected, `linear mismatch for n=${offsets.length}, line=${line}`);
      assert.equal(bin, lin, `binary !== linear for n=${offsets.length}, line=${line}`);
    }
  });

  it('20000 段规模下，二分查询应显著快于线性（性能回归）', () => {
    const n = 20000;
    const offsets = makeOffsets(n);
    const line = offsets[Math.floor(n * 0.7)] + 1;

    let sink = 0;
    const bench = (fn: (o: readonly number[], l: number) => number, iters: number): number => {
      for (let i = 0; i < Math.min(iters, 2000); i++) sink += fn(offsets, line);
      let best = Number.POSITIVE_INFINITY;
      for (let r = 0; r < 3; r++) {
        const t0 = performance.now();
        for (let i = 0; i < iters; i++) sink += fn(offsets, line);
        best = Math.min(best, performance.now() - t0);
      }
      return best / iters;
    };

    const linearPerQuery = bench(findCurrentBlockLinear, 200);
    const binaryPerQuery = bench(findCurrentBlock, 2000);

    assert.ok(
      binaryPerQuery * 20 < linearPerQuery,
      `二分应比线性至少快 20 倍：linear=${linearPerQuery.toExponential(2)} ms/次，` +
        `binary=${binaryPerQuery.toExponential(2)} ms/次`,
    );
    assert.ok(Number.isFinite(sink));
  });
});
