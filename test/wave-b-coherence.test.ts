import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { describe, it } from 'node:test';
import { StoreContext } from '../server/db/context.ts';
import { getDictLookupLruSize, lookupDictHintOnline } from '../server/domains/dictLookupService.ts';
import { createApiHandler } from '../server/router.ts';
import type { DailyBundlePayload } from '../shared/types.ts';
import { computeAuthoritativeReviewCount, computeDueCardsCount } from '../src/app/appRuntimeUtils.ts';
import { applyBlockFormatAction } from '../src/features/editor/markdown.ts';
import {
  buildVirtualStarterWhiteboard,
  VIRTUAL_PREVIEW_BOARD_ID,
} from '../src/features/whiteboard/whiteboardSeed.ts';
import { detectInitialLocale, WORKSPACE_COPY } from '../src/lib/i18n.ts';
import { withTempDir, withTempStore } from './helpers.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

describe('Wave B Coherence Regression Gates', () => {
  it('GET /api/daily/:date/bundle returns read-only virtual bundle with zero DB writes, then bundles populated daily note in 1 call', async () => {
    await withTempStore(async (store) => {
      const targetDate = '2026-12-10';
      const notesBefore = (await store.getSnapshot()).notes.length;

      const handler = createApiHandler(store);
      const server = http.createServer(handler);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const addr = server.address();
      assert.ok(addr && typeof addr !== 'string');
      const base = `http://127.0.0.1:${addr.port}`;

      try {
        const res1 = await fetch(`${base}/api/daily/${targetDate}/bundle`);
        assert.equal(res1.status, 200);
        const body1 = (await res1.json()) as { ok: boolean; data: DailyBundlePayload };
        assert.equal(body1.ok, true);
        const bundle1 = body1.data;
        assert.equal(bundle1.iso_date, targetDate);
        assert.equal(bundle1.is_virtual, true);
        assert.equal(bundle1.note, null);
        assert.ok(bundle1.outliner_nodes.length >= 1);
        assert.ok(Array.isArray(bundle1.daily_stream.extracts));
        assert.equal((await store.getSnapshot()).notes.length, notesBefore);

        const created = await store.getOrCreateDailyNote(targetDate);
        await store.saveOutlinerDoc(created.note.id, [
          {
            id: 'blk_waveb_1',
            doc_id: created.note.id,
            parent_id: null,
            ord: 0,
            text: 'Wave B bundled outliner block',
            collapsed: false,
            portal_target_id: null,
            aliases: [],
            updated_at: Date.now(),
          },
        ]);

        const res2 = await fetch(`${base}/api/daily/${targetDate}/bundle`);
        assert.equal(res2.status, 200);
        const body2 = (await res2.json()) as { ok: boolean; data: DailyBundlePayload };
        assert.equal(body2.ok, true);
        const bundle2 = body2.data;
        assert.equal(bundle2.is_virtual, false);
        assert.equal(bundle2.note?.id, created.note.id);
        assert.equal(bundle2.outliner_nodes.length, 1);
        assert.equal(bundle2.outliner_nodes[0]?.text, 'Wave B bundled outliner block');
        assert.ok(Array.isArray(bundle2.references.linked));
        assert.ok(Array.isArray(bundle2.references.unlinked));
        assert.equal(typeof bundle2.ref_counts, 'object');
        assert.ok(Array.isArray(bundle2.daily_stream.notes));
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });

  it('Vocab lookup bounded in-memory LRU serves repeat lookups in sub-millisecond with zero extra fetches', async () => {
    await withTempDir(async (dir) => {
      const ctx = new StoreContext(dir);
      try {
        let fetchCount = 0;
        const mockFetch: typeof fetch = async (input) => {
          fetchCount += 1;
          const url = String(input);
          if (url.includes('iciba.com')) {
            return jsonResponse({
              message: {
                baesInfo: {
                  word_name: 'externalism',
                  symbols: [
                    {
                      ph_am: 'ɪkˈstɜːrnəlɪzəm',
                      parts: [{ part: 'n.', means: ['外在主义'] }],
                    },
                  ],
                },
              },
            });
          }
          return new Response('', { status: 404 });
        };

        const first = await lookupDictHintOnline(ctx, 'externalism', { fetchImpl: mockFetch });
        assert.ok(first);
        assert.equal(first.headword, 'externalism');
        assert.ok(getDictLookupLruSize(ctx) >= 1);
        const callsAfterFirst = fetchCount;

        const t0 = performance.now();
        const second = await lookupDictHintOnline(ctx, 'externalism', { fetchImpl: mockFetch });
        const elapsedMs = performance.now() - t0;

        assert.ok(second);
        assert.equal(second.headword, 'externalism');
        assert.equal(fetchCount, callsAfterFirst);
        assert.ok(elapsedMs < 10, `expected <10ms LRU hit, got ${elapsedMs.toFixed(3)}ms`);
      } finally {
        await ctx.close();
      }
    }, 'symbiote-waveb-lru-');

    await withTempStore(async (store) => {
      let fetchCount = 0;
      const mockFetch: typeof fetch = async (input) => {
        fetchCount += 1;
        const url = String(input);
        if (url.includes('iciba.com')) {
          return jsonResponse({
            message: {
              baesInfo: {
                word_name: 'epistemic',
                symbols: [
                  {
                    ph_am: 'ˌepɪˈstiːmɪk',
                    parts: [{ part: 'adj.', means: ['认知的'] }],
                  },
                ],
              },
            },
          });
        }
        return new Response('', { status: 404 });
      };

      const lookup1 = await store.lookupVocabOnline('epistemic', null, null, { fetchImpl: mockFetch });
      const callsAfterFirst = fetchCount;
      const t1 = performance.now();
      const lookup2 = await store.lookupVocabOnline('epistemic', null, null, { fetchImpl: mockFetch });
      const lookupMs = performance.now() - t1;
      assert.equal(lookup1.normalized, 'epistemic');
      assert.equal(lookup2.normalized, 'epistemic');
      assert.equal(fetchCount, callsAfterFirst);
      assert.ok(lookupMs < 10, `expected <10ms lookupVocabOnline LRU hit, got ${lookupMs.toFixed(3)}ms`);
    });
  });

  it('Whiteboard read path uses virtual starter preview with wide card gap and zero silent POST seed', () => {
    const virtual = buildVirtualStarterWhiteboard([], [], 'zh-CN', false);
    assert.equal(virtual.board.id, VIRTUAL_PREVIEW_BOARD_ID);
    assert.equal(virtual.items.length, 3);
    assert.equal(virtual.edges.length, 2);

    const sorted = [...virtual.items].sort((a, b) => a.x - b.x);
    const gap01 = sorted[1]!.x - (sorted[0]!.x + sorted[0]!.width);
    const gap12 = sorted[2]!.x - (sorted[1]!.x + sorted[1]!.width);
    assert.ok(gap01 >= 120, `expected gap >= 120px to prevent edge label clipping, got ${gap01}`);
    assert.ok(gap12 >= 120, `expected gap >= 120px to prevent edge label clipping, got ${gap12}`);

    const ctrlSrc = fs.readFileSync(
      path.join(process.cwd(), 'src/features/whiteboard/useWhiteboardController.ts'),
      'utf8',
    );
    assert.equal(ctrlSrc.includes('seedStarterWhiteboard('), false);
    assert.equal(ctrlSrc.includes('buildVirtualStarterWhiteboard('), true);
  });

  it('Memory Review dueCount SSOT matches topbar count in cards mode regardless of readingQueueCount', () => {
    const stream = {
      urgent_count: 3,
      unseen_count: 2,
    };

    const topbarDue = computeDueCardsCount(stream);
    const reviewSummary = computeAuthoritativeReviewCount({
      stream,
      effectiveMixMode: 'cards',
      readingQueueCount: 10,
      isSubsetScope: false,
    });
    assert.equal(topbarDue, 5);
    assert.equal(reviewSummary.cardRemaining, 5);
    assert.equal(reviewSummary.topicRemaining, 0);
    assert.equal(reviewSummary.totalRemaining, topbarDue);

    const mixedSummary = computeAuthoritativeReviewCount({
      stream,
      effectiveMixMode: 'mixed',
      readingQueueCount: 10,
      isSubsetScope: false,
    });
    assert.equal(mixedSummary.totalRemaining, 15);
  });

  it('Block format actions and bilingual i18n locale detection stay consistent', () => {
    assert.equal(applyBlockFormatAction('Active externalism', 'heading'), '## Active externalism');
    assert.equal(applyBlockFormatAction('## Active externalism', 'heading'), 'Active externalism');
    assert.equal(
      applyBlockFormatAction('Active externalism thesis', 'bold', 'externalism'),
      'Active **externalism** thesis',
    );
    assert.equal(
      applyBlockFormatAction('Active externalism thesis', 'code', 'externalism'),
      'Active `externalism` thesis',
    );
    const clozed = applyBlockFormatAction('Active externalism thesis', 'cloze', 'externalism');
    assert.equal(clozed.includes('externalism'), true);
    assert.equal(clozed.startsWith('Active '), true);

    assert.equal(detectInitialLocale('zh-CN'), 'zh-CN');
    assert.equal(detectInitialLocale('en-US'), 'en');
    assert.equal(WORKSPACE_COPY['zh-CN'].outliner.today, '今日');
    assert.equal(WORKSPACE_COPY.en.outliner.today, 'Today');
    assert.equal(WORKSPACE_COPY.en.lexicon.addCard, 'Add to Review Card');
  });
});
