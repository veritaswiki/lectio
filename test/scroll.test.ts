import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { describe, it } from 'node:test';
import { findCurrentBlock, findCurrentBlockLinear } from '../shared/scrollMath.ts';
import {
  AutosaveController,
  shouldChainAutosaveFollowUp,
  type SaveState,
} from '../src/features/editor/useAutosave.ts';

function makeOffsets(n: number): number[] {
  const offsets = new Array<number>(n);
  let y = 0;
  for (let i = 0; i < n; i++) {
    y += 40 + ((i * 37) % 240);
    offsets[i] = y;
  }
  return offsets;
}

function createDeferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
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

describe('AutosaveController state machine', () => {
  it('shouldChainAutosaveFollowUp prevents retry storms while allowing newer superseded edits', () => {
    assert.equal(
      shouldChainAutosaveFollowUp({
        failed: true,
        supersededWhileInFlight: false,
        sameEntity: true,
        hasPending: true,
        keepalive: false,
      }),
      false,
    );
    assert.equal(
      shouldChainAutosaveFollowUp({
        failed: true,
        supersededWhileInFlight: true,
        sameEntity: true,
        hasPending: true,
        keepalive: false,
      }),
      true,
    );
    assert.equal(
      shouldChainAutosaveFollowUp({
        failed: false,
        supersededWhileInFlight: false,
        sameEntity: true,
        hasPending: true,
        keepalive: false,
      }),
      true,
    );
    assert.equal(
      shouldChainAutosaveFollowUp({
        failed: false,
        supersededWhileInFlight: false,
        sameEntity: false,
        hasPending: true,
        keepalive: false,
      }),
      false,
    );
    assert.equal(
      shouldChainAutosaveFollowUp({
        failed: false,
        supersededWhileInFlight: false,
        sameEntity: true,
        hasPending: true,
        keepalive: true,
      }),
      false,
    );
  });

  it('settles to error on save failure without 0ms retry loop and allows explicit retry()', async () => {
    const calls: string[] = [];
    const states: SaveState[] = [];
    let shouldFail = true;

    const controller = new AutosaveController<string>({
      delay: 10,
      entityKey: 'topic-a',
      now: () => 1700000000000,
      onStateChange: (state) => {
        states.push(state);
      },
      onSave: async (payload) => {
        calls.push(payload);
        if (shouldFail) {
          throw new Error('500 internal error');
        }
      },
    });

    controller.schedule('draft-1');
    await controller.flush();
    await flushMicrotasks();

    assert.deepEqual(calls, ['draft-1']);
    assert.equal(controller.getState(), 'error');
    assert.equal(controller.hasPending(), true);
    assert.deepEqual(states, ['dirty', 'saving', 'error']);

    shouldFail = false;
    await controller.retry();
    await flushMicrotasks();

    assert.deepEqual(calls, ['draft-1', 'draft-1']);
    assert.equal(controller.getState(), 'saved');
    assert.equal(controller.getLastSavedAt(), 1700000000000);
    assert.equal(controller.hasPending(), false);
  });

  it('chains a follow-up save when a newer edit arrives while a failing save is in flight', async () => {
    const first = createDeferred<void>();
    const second = createDeferred<void>();
    const calls: string[] = [];

    const controller = new AutosaveController<string>({
      delay: 500,
      entityKey: 'topic-a',
      onSave: async (payload) => {
        calls.push(payload);
        if (calls.length === 1) return first.promise;
        return second.promise;
      },
    });

    controller.schedule('v1');
    const firstFlush = controller.flush();
    await flushMicrotasks();

    assert.deepEqual(calls, ['v1']);
    assert.equal(controller.getState(), 'saving');

    controller.schedule('v2');
    first.reject(new Error('network blip'));
    await firstFlush;
    await flushMicrotasks();

    assert.deepEqual(calls, ['v1', 'v2']);
    assert.equal(controller.getState(), 'saving');

    second.resolve();
    await flushMicrotasks();

    assert.equal(controller.getState(), 'saved');
    assert.equal(controller.hasPending(), false);
  });

  it('serializes old entity pending keepalive flush after in-flight save on entityKey switch', async () => {
    const first = createDeferred<void>();
    const events: string[] = [];

    const saveA = async (payload: string, opts?: { keepalive?: boolean }) => {
      const tag = opts?.keepalive ? `${payload}:keepalive` : payload;
      events.push(`start:${tag}`);
      if (payload === 'a-v1') {
        await first.promise;
      }
      events.push(`end:${tag}`);
    };

    const saveB = async (payload: string) => {
      events.push(`start-b:${payload}`);
    };

    const controller = new AutosaveController<string>({
      delay: 500,
      entityKey: 'topic-a',
      onSave: saveA,
    });

    controller.schedule('a-v1');
    const inFlightFlush = controller.flush();
    await flushMicrotasks();
    assert.deepEqual(events, ['start:a-v1']);

    controller.schedule('a-v2');
    const switchPromise = controller.switchEntity('topic-b', saveB);
    await flushMicrotasks();

    assert.equal(controller.getState(), 'idle');
    assert.equal(controller.hasPending(), false);
    assert.deepEqual(events, ['start:a-v1']);

    first.resolve();
    await inFlightFlush;
    await switchPromise;

    assert.deepEqual(events, [
      'start:a-v1',
      'end:a-v1',
      'start:a-v2:keepalive',
      'end:a-v2:keepalive',
    ]);
  });

  it('still flushes old entity pending payload sequentially when in-flight save rejects during entityKey switch', async () => {
    const first = createDeferred<void>();
    const events: string[] = [];

    const saveA = async (payload: string, opts?: { keepalive?: boolean }) => {
      const tag = opts?.keepalive ? `${payload}:keepalive` : payload;
      events.push(`start:${tag}`);
      if (payload === 'a-v1') {
        try {
          await first.promise;
        } finally {
          events.push(`settled:${tag}`);
        }
        return;
      }
      events.push(`end:${tag}`);
    };

    const controller = new AutosaveController<string>({
      delay: 500,
      entityKey: 'topic-a',
      onSave: saveA,
    });

    controller.schedule('a-v1');
    const inFlightFlush = controller.flush();
    await flushMicrotasks();

    controller.schedule('a-v2');
    const switchPromise = controller.switchEntity('topic-b', async () => {});
    await flushMicrotasks();

    assert.deepEqual(events, ['start:a-v1']);

    first.reject(new Error('offline'));
    await inFlightFlush;
    await switchPromise;

    assert.deepEqual(events, [
      'start:a-v1',
      'settled:a-v1',
      'start:a-v2:keepalive',
      'end:a-v2:keepalive',
    ]);
  });
});
