import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { StoreContext } from '../server/db/context.ts';
import { NotFoundError, ValidationError } from '../server/errors.ts';
import {
  createCardsBatch,
  forgetCard,
  scheduleCardInterval,
  snoozeCards,
  updateCard,
} from '../server/domains/cardsService.ts';
import { expandCardSpecs, resolveSyncKeys } from '../server/domains/cardsSyncService.ts';

function createStubCtx(overrides: Partial<StoreContext> = {}): StoreContext {
  return {
    targetRetention: 0.9,
    inTransaction: <T>(fn: () => T) => fn(),
    queryGet: () => undefined,
    queryAll: () => [],
    execRun: () => ({ changes: 0, lastInsertRowid: 0 }),
    stmt: () => ({
      get: () => undefined,
      all: () => [],
      run: () => ({ changes: 0, lastInsertRowid: 0 }),
    }),
    nextSeq: () => 1,
    logEvent: () => {},
    bumpPredictionEpoch: () => {},
    scheduleVaultSync: () => {},
    ...overrides,
  } as unknown as StoreContext;
}

describe('cardsService & cardsSyncService boundary and error invariants', () => {
  it('expandCardSpecs handles multi-cloze, fallback cloze, vocab explicit back, and qa trimming', () => {
    const multi = expandCardSpecs({
      kind: 'cloze',
      front: '{{c1::alpha}} and {{c2::beta}}',
    });
    assert.equal(multi.length, 2);
    assert.equal(multi[0]!.clozeIndex, 1);
    assert.equal(multi[0]!.back, 'alpha');
    assert.equal(multi[1]!.clozeIndex, 2);
    assert.equal(multi[1]!.back, 'beta');

    const fallback = expandCardSpecs({
      kind: 'cloze',
      front: 'plain phrase',
      back: '  target  ',
    });
    assert.deepEqual(fallback, [{ clozeIndex: 1, front: '{{c1::target}}', back: 'target' }]);

    const vocab = expandCardSpecs({
      kind: 'vocab',
      front: 'The {{ephemeral}} sunset',
      back: 'lasting for a very short time',
    });
    assert.equal(vocab.length, 1);
    assert.equal(vocab[0]!.back, 'lasting for a very short time');

    const qa = expandCardSpecs({
      kind: 'qa',
      front: '  Q?  ',
      back: '  A!  ',
    });
    assert.deepEqual(qa, [{ clozeIndex: 1, front: 'Q?', back: 'A!' }]);
  });

  it('resolveSyncKeys preserves null keys, single-card keys, and disambiguates duplicate indices', () => {
    const single = [{ clozeIndex: 1, front: 'f', back: 'b' }];
    assert.deepEqual(resolveSyncKeys(null, single), [null]);
    assert.deepEqual(resolveSyncKeys(undefined, single), [null]);
    assert.deepEqual(resolveSyncKeys('k1', single), ['k1']);

    const multi = [
      { clozeIndex: 1, front: 'f1', back: 'b1' },
      { clozeIndex: 2, front: 'f2', back: 'b2' },
      { clozeIndex: 1, front: 'f3', back: 'b3' },
    ];
    assert.deepEqual(resolveSyncKeys('k1', multi), ['k1::c1', 'k1::c2', 'k1::c1#1']);
  });

  it('createCardsBatch short-circuits empty input without touching DB', async () => {
    let touched = false;
    const ctx = createStubCtx({
      inTransaction: () => {
        touched = true;
        throw new Error('should not run transaction');
      },
    });
    const res = await createCardsBatch(ctx, []);
    assert.deepEqual(res, { cards: [] });
    assert.equal(touched, false);
  });

  it('propagates ValidationError and NotFoundError on invalid boundaries', async () => {
    const ctx = createStubCtx();
    await assert.rejects(() => snoozeCards(ctx, { days: 3 }), ValidationError);
    await assert.rejects(() => updateCard(ctx, 'missing', { front: 'x' }), NotFoundError);
    await assert.rejects(() => forgetCard(ctx, 'missing'), NotFoundError);
    await assert.rejects(() => scheduleCardInterval(ctx, 'missing', 5), NotFoundError);

    const ctxWithCard = createStubCtx({
      queryGet: (sql: string) => {
        if (sql.includes('FROM cards')) {
          return {
            id: 'c1',
            front: 'old',
            back: 'oldb',
            suspended: 0,
            topic_id: null,
            numeric_deck_id: null,
            context_breadcrumb: null,
          };
        }
        return undefined;
      },
    } as Partial<StoreContext>);
    await assert.rejects(
      () => updateCard(ctxWithCard, 'c1', { topic_id: 'nonexistent_topic' }),
      NotFoundError,
    );
  });
});
