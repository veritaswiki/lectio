/**
 * findCurrentBlock 基准：线性扫描 vs 二分查找。
 *
 * 运行：
 *   node --experimental-strip-types scripts/bench-scroll.ts
 *
 * 说明：这里测的是纯函数的查询耗时，不含 DOM 读取。真实收益还要算上
 * 「原来每帧 2000 次 offsetTop 强制同步布局」这一项——那部分无法在 Node 里量，
 * 所以用这里的 CPU 侧数字代表「每帧 JS 计算」这一半的成本。
 */

import { performance } from 'node:perf_hooks';
import { splitBody } from '../shared/blocks.ts';
import { findCurrentBlock, findCurrentBlockLinear } from '../shared/scrollMath.ts';

const DEFAULT_SIZES = [2000, 5000, 20000] as const;
const DEFAULT_ITERS = 5000;
const CANVAS_PADDING_TOP = 44;
const CHARS_PER_LINE = 50;
const BLOCK_GAP_PX = 18;
const LINE_HEIGHT_PX = 30;

/**
 * 造一篇 n 段的文档（长短交替）。段数不是直接写死的，
 * 而是先生成 Markdown、再用生产同款的 splitBody 数一遍，兜住「生成的段数不对」这种低级错误。
 */
function makeBody(n: number): string {
  const sentence = '记忆的稳定性决定间隔，间隔又反过来塑造记忆。';
  const parts = new Array<string>(n);
  for (let i = 0; i < n; i++) {
    parts[i] = `第 ${i + 1} 段：${sentence.repeat(1 + (i % 3))}`;
  }
  return parts.join('\n\n');
}

/**
 * 把段落字符数估成高度，再叠成单调的 offsetTop。
 * 行宽 636px、字号 17.5px 时一行约 50 字；Node 里没有布局引擎，
 * 这是「不读 DOM 的前提下」能拿到的最接近真实的高度序列。
 */
function offsetsFromBody(body: string): number[] {
  const blocks = splitBody(body);
  const offsets = new Array<number>(blocks.length);
  let y = CANVAS_PADDING_TOP;
  blocks.forEach((block, index) => {
    const lines = Math.max(1, Math.ceil(block.length / CHARS_PER_LINE));
    y += BLOCK_GAP_PX + lines * LINE_HEIGHT_PX;
    offsets[index] = y;
  });
  return offsets;
}

let sink = 0;

/**
 * 跑 rounds 轮，每轮 iters 次，取最快一轮的「纳秒/次」。
 * 微基准的绝对值受 JIT / 缓存 / CPU 调频影响大，取最小值是为了压掉偶发噪声，
 * 两种实现用同一套规则，比较仍然公平。
 */
function timePerQuery(
  fn: (offsets: readonly number[], line: number) => number,
  offsets: readonly number[],
  line: number,
  iters: number,
  rounds = 7,
): number {
  for (let i = 0; i < Math.min(iters, 5000); i++) sink += fn(offsets, line);
  let best = Number.POSITIVE_INFINITY;
  for (let r = 0; r < rounds; r++) {
    const t0 = performance.now();
    for (let i = 0; i < iters; i++) sink += fn(offsets, line);
    const t1 = performance.now();
    best = Math.min(best, ((t1 - t0) * 1e6) / iters);
  }
  return best;
}

function main(): void {
  console.log('findCurrentBlock 基准（ns/query，越小越好）');
  console.log('规模'.padEnd(8), '线性'.padStart(14), '二分'.padStart(14), '倍数'.padStart(10));
  for (const n of DEFAULT_SIZES) {
    const body = makeBody(n);
    const offsets = offsetsFromBody(body);
    if (offsets.length !== n) {
      throw new Error(`生成的文档段数不对：期望 ${n}，实际 ${offsets.length}`);
    }
    // 取文档 70% 处作为查询线，逼线性实现跑满全程
    const line = offsets[Math.floor(n * 0.7)] + 1;
    const lin = timePerQuery(findCurrentBlockLinear, offsets, line, DEFAULT_ITERS);
    const bin = timePerQuery(findCurrentBlock, offsets, line, DEFAULT_ITERS);
    console.log(
      String(n).padEnd(8),
      `${lin.toFixed(1)} ns`.padStart(14),
      `${bin.toFixed(1)} ns`.padStart(14),
      `${(lin / bin).toFixed(1)}x`.padStart(10),
    );
  }

  // 防止 JIT 把查询优化掉
  if (sink === Number.POSITIVE_INFINITY) console.log(sink);
}

main();
