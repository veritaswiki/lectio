import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { DAY_MS } from '../shared/constants.ts';
import { findNearestBlockForTimestamp, parseInlineTimestamps } from '../shared/mediaSync.ts';
import {
  buildKanbanColumns,
  buildTableMatrix,
  countSubtreeWords,
  evaluateSafeCalc,
  parseBlockWidgets,
  parseClozeCards,
  toggleTodoToken,
  updateSliderTokenValue,
} from '../shared/parser.ts';
import {
  buildPdfOcclusionBacklink,
  parseLitePdfBytes,
  SYNTHETIC_PDF_FIXTURE,
} from '../shared/pdfLite.ts';
import {
  evaluateStructuredQuery,
  filterItemsByStructuredQuery,
  H4_R3_KILL_DATE,
  parseStructuredQuery,
  type QueryEvaluatableItem,
} from '../shared/structuredQuery.ts';
import type { OutlinerNode } from '../shared/types.ts';
import { createApiHandler } from '../server/router.ts';
import { SymbioteStore } from '../server/store.ts';
import { withTempDir } from './helpers.ts';

function makeNode(id: string, docId: string, text: string, parentId: string | null = null, ord = 0): OutlinerNode {
  return {
    id,
    doc_id: docId,
    parent_id: parentId,
    ord,
    text,
    collapsed: false,
    portal_target_id: null,
    aliases: [],
    updated_at: Date.now(),
  };
}

describe('Wave H4 / R3 — Structured Query, Native Block Widgets, PDF Occlusion & Media Transcript', () => {
  it('evaluates {{[[query]]}} with and/or/not/between/#tag/fsrs:due/fsrs:low', () => {
    assert.equal(H4_R3_KILL_DATE, '2027-01-10');
    const nowMs = Date.UTC(2026, 11, 5, 12, 0, 0);

    const items: QueryEvaluatableItem[] = [
      {
        id: 'b1',
        text: 'Hippocampal replay #neuro #memory',
        updatedAtMs: Date.UTC(2026, 11, 2),
        dueAtMs: nowMs - 3600_000,
        recall: 0.58,
      },
      {
        id: 'b2',
        text: 'Synaptic plasticity #neuro #archive',
        updatedAtMs: Date.UTC(2026, 10, 15),
        dueAtMs: nowMs + 3 * DAY_MS,
        recall: 0.91,
      },
      {
        id: 'b3',
        text: 'Spaced repetition curve #fsrs #memory',
        updatedAtMs: Date.UTC(2026, 11, 4),
        dueAtMs: nowMs - 60_000,
        recall: 0.62,
      },
    ];
    assert.ok(items.length > 0, 'dataset must be non-empty');

    const qAnd = filterItemsByStructuredQuery(
      items,
      '{{[[query]]: {and: #neuro fsrs:due {not: #archive}}}}',
      nowMs,
    );
    assert.equal(qAnd.ok, true);
    assert.ok(qAnd.items.length > 0);
    assert.deepEqual(qAnd.items.map((x) => x.id), ['b1']);

    const qOrLow = filterItemsByStructuredQuery(
      items,
      '{and: {or: #neuro #fsrs} fsrs:low:0.7}',
      nowMs,
    );
    assert.equal(qOrLow.ok, true);
    assert.deepEqual(qOrLow.items.map((x) => x.id), ['b1', 'b3']);

    const qBetween = filterItemsByStructuredQuery(
      items,
      '{and: #memory {between: [[2026-12-01]] [[2026-12-05]]}}',
      nowMs,
    );
    assert.equal(qBetween.ok, true);
    assert.deepEqual(qBetween.items.map((x) => x.id), ['b1', 'b3']);

    const bad = parseStructuredQuery('{unknown: #neuro}');
    assert.equal(bad.ok, false);
  });

  it('serves POST /api/subset/query for structured {{[[query]]}} with linked FSRS cards', async () => {
    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir);
      const handler = createApiHandler(store);
      const server = http.createServer((req, res) => {
        void handler(req, res);
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

      try {
        const addr = server.address();
        assert.ok(addr && typeof addr === 'object');
        const baseUrl = `http://127.0.0.1:${addr.port}`;

        const topic = store.createTopic({
          title: 'Neuroscience Notes',
          body: '- Hippocampus consolidation #neuro\n- Unrelated note #misc',
        });
        const cardRes = await store.createCard({
          topic_id: topic.id,
          kind: 'qa',
          front: 'What consolidates episodic traces? #neuro',
          back: 'Hippocampal replay',
        });
        assert.ok(cardRes.cards.length > 0);
        const cardId = cardRes.cards[0]!.id;
        // Force card due in the past so fsrs:due matches deterministically
        store.db.prepare('UPDATE cards SET due_at = ? WHERE id = ?').run(Date.now() - DAY_MS, cardId);

        await store.saveOutlinerDoc(topic.id, [
          makeNode('blk_neuro_1', topic.id, 'Hippocampal replay #neuro', null, 0),
          makeNode('blk_misc_1', topic.id, 'Grocery list #misc', null, 1),
        ]);

        const resp = await fetch(`${baseUrl}/api/subset/query`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            query: '{{[[query]]: {and: #neuro fsrs:due}}}',
          }),
        });
        assert.equal(resp.status, 200);
        const json = (await resp.json()) as {
          ok: boolean;
          data: { target: string; blocks: Array<{ block: OutlinerNode }>; cards: Array<{ id: string }>; count: number };
        };
        assert.equal(json.ok, true);
        assert.equal(json.data.target, 'query');
        assert.ok(json.data.blocks.length > 0, 'must match neuro outliner block');
        assert.ok(json.data.cards.length > 0, 'must return matched FSRS cards for review');
        assert.equal(json.data.blocks[0]!.block.id, 'blk_neuro_1');
        assert.ok(json.data.cards.some((c) => c.id === cardId));
      } finally {
        try {
          await new Promise<void>((resolve) => server.close(() => resolve()));
        } finally {
          await store.close();
          assert.equal(store.rwkv.isAlive, false);
        }
      }
    });
  });

  it('evaluates {{[[calc: ...]]}} via pure recursive descent and blocks code injection', () => {
    const ok1 = evaluateSafeCalc('2 + 3 * (4 - 1)');
    assert.equal(ok1.ok, true);
    if (ok1.ok) assert.equal(ok1.value, 11);

    const ok2 = evaluateSafeCalc('-(10 % 4) + 0.1 + 0.2');
    assert.equal(ok2.ok, true);
    if (ok2.ok) assert.equal(ok2.formatted, '-1.7');

    const divZero = evaluateSafeCalc('42 / (3 - 3)');
    assert.equal(divZero.ok, false);

    const modZero = evaluateSafeCalc('10 % 0');
    assert.equal(modZero.ok, false);

    // Security anti-injection negative cases
    const injectionCases = [
      'process.exit(1)',
      'globalThis.alert(1)',
      '1 + 2; console.log(1)',
      'constructor.constructor("return 1")()',
      '(1 + 2',
      '1 + * 2',
    ];
    assert.ok(injectionCases.length > 0);
    for (const payload of injectionCases) {
      const res = evaluateSafeCalc(payload);
      assert.equal(res.ok, false, `must reject unsafe calc expression: ${payload}`);
    }
  });

  it('parses native block widgets from shared/parser.ts without misparsing as cloze cards', () => {
    const todoLine = '{{[[TODO]]}} Finish wave H4';
    const widgets = parseBlockWidgets(todoLine);
    assert.equal(widgets.length, 1);
    assert.equal(widgets[0]!.kind, 'todo');
    assert.equal(parseClozeCards(todoLine).length, 0);

    const doneLine = toggleTodoToken(todoLine);
    assert.equal(doneLine, '{{[[DONE]]}} Finish wave H4');
    assert.equal(toggleTodoToken(doneLine), todoLine);

    const calcWidgets = parseBlockWidgets('Total: {{[[calc: (12 + 8) / 4]]}}');
    assert.equal(calcWidgets.length, 1);
    assert.equal(calcWidgets[0]!.kind, 'calc');
    if (calcWidgets[0]!.kind === 'calc') {
      assert.equal(calcWidgets[0]!.result.ok, true);
      if (calcWidgets[0]!.result.ok) assert.equal(calcWidgets[0]!.result.value, 5);
    }

    const sliderUpdated = updateSliderTokenValue('Confidence {{[[slider]]}}', 8, 0, 10, 1);
    const sliderWidgets = parseBlockWidgets(sliderUpdated);
    assert.equal(sliderWidgets.length, 1);
    assert.equal(sliderWidgets[0]!.kind, 'slider');
    if (sliderWidgets[0]!.kind === 'slider') {
      assert.equal(sliderWidgets[0]!.value, 8);
    }

    const pomoWidgets = parseBlockWidgets('{{[[pomodoro: 15]]}} {{[[word-count]]}}');
    assert.equal(pomoWidgets.length, 2);
    assert.equal(pomoWidgets[0]!.kind, 'pomodoro');
    assert.equal(pomoWidgets[1]!.kind, 'word-count');

    const nodes: OutlinerNode[] = [
      makeNode('tbl', 'd1', '{{[[table]]}}', null, 0),
      makeNode('r1', 'd1', 'Concept', 'tbl', 0),
      makeNode('r1c1', 'd1', 'Definition', 'r1', 0),
      makeNode('r2', 'd1', 'FSRS', 'tbl', 1),
      makeNode('r2c1', 'd1', 'Spaced repetition', 'r2', 0),
      makeNode('kb', 'd1', '{{[[kanban]]}}', null, 1),
      makeNode('col1', 'd1', 'Todo', 'kb', 0),
      makeNode('card1', 'd1', 'Read paper', 'col1', 0),
    ];
    const table = buildTableMatrix('tbl', nodes);
    assert.deepEqual(table.headers, ['Concept', 'Definition']);
    assert.deepEqual(table.rows, [['FSRS', 'Spaced repetition']]);

    const kanban = buildKanbanColumns('kb', nodes);
    assert.equal(kanban.length, 1);
    assert.equal(kanban[0]!.title, 'Todo');
    assert.equal(kanban[0]!.items[0]!.text, 'Read paper');

    const wc = countSubtreeWords('kb', nodes);
    assert.ok(wc.words >= 3);
  });

  it('parses lightweight PDF fixture and creates ImageOcclusion card with bidirectional ((uid)) backlink', async () => {
    const miniPdf = new TextEncoder().encode(
      '%PDF-1.4\n1 0 obj << /Type /Page >> stream\nBT (Neural Consolidation) Tj (Hippocampal replay strengthens traces.) Tj ET\nendstream endobj',
    );
    const parsed = parseLitePdfBytes(miniPdf, 'neural.pdf');
    assert.equal(parsed.source, 'parsed');
    assert.ok(parsed.pages.length > 0);
    assert.equal(parsed.pages[0]!.title, 'Neural Consolidation');

    const fallback = parseLitePdfBytes(new Uint8Array([]), 'empty.pdf');
    assert.equal(fallback.source, 'synthetic');
    assert.equal(fallback.pages.length, SYNTHETIC_PDF_FIXTURE.pages.length);

    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir);
      try {
        const topic = store.createTopic({ title: 'PDF Study', body: '' });
        const built = buildPdfOcclusionBacklink({
          pageNumber: 1,
          rect: { x: 0.1, y: 0.2, w: 0.35, h: 0.2 },
          label: 'Hippocampus',
          blockUid: 'pdf_uid_9911',
          pdfTitle: 'Neural Consolidation',
        });
        assert.ok(built.outlinerBlockText.includes('((pdf_uid_9911))'));
        assert.ok(built.mask.label.includes('((pdf_uid_9911))'));

        const res = await store.createOcclusionCards({
          topic_id: topic.id,
          image_url: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
          mode: 'hide_all_guess_one',
          masks: [built.mask],
          title: built.cardTitle,
        });
        assert.ok(res.cards.length === 1);
        assert.ok(res.cards[0]!.back.includes('((pdf_uid_9911))'));
      } finally {
        await store.close();
        assert.equal(store.rwkv.isAlive, false);
      }
    });
  });

  it('parses [MM:SS] & [HH:MM:SS] timestamps and matches active outliner block', () => {
    const blocks = [
      { id: 't1', text: '[00:05] Intro to active recall' },
      { id: 't2', text: '[01:25] Memory stability equation' },
      { id: 't3', text: '[01:02:10] Long lecture summary' },
    ];
    assert.ok(blocks.length > 0);

    const parsed1 = parseInlineTimestamps(blocks[1]!.text);
    assert.equal(parsed1.length, 1);
    assert.equal(parsed1[0]!.sec, 85);

    const parsed3 = parseInlineTimestamps(blocks[2]!.text);
    assert.equal(parsed3.length, 1);
    assert.equal(parsed3[0]!.sec, 3730);

    assert.equal(findNearestBlockForTimestamp(blocks, 10), 't1');
    assert.equal(findNearestBlockForTimestamp(blocks, 90), 't2');
    assert.equal(findNearestBlockForTimestamp(blocks, 4000), 't3');

    const mediaWidgets = parseBlockWidgets('{{[[video]]: https://example.com/lecture.mp4}}');
    assert.equal(mediaWidgets.length, 1);
    assert.equal(mediaWidgets[0]!.kind, 'video');
    assert.equal(parseClozeCards('{{[[video]]: https://example.com/lecture.mp4}}').length, 0);
  });

  it('parses balanced nested braces in {{[[query]]: {and: #fsrs}}} and deep {and: {or: ...} {not: ...}}', () => {
    const simple = parseBlockWidgets('{{[[query]]: {and: #fsrs}}}');
    assert.equal(simple.length, 1);
    assert.equal(simple[0]!.kind, 'query');
    if (simple[0]!.kind === 'query') {
      assert.equal(simple[0]!.expression, '{and: #fsrs}');
      const parsed = parseStructuredQuery(simple[0]!.expression);
      assert.equal(parsed.ok, true);
    }

    const nested = parseBlockWidgets('{{[[query]]: {and: {or: #a #b} {not: #c}}}}');
    assert.equal(nested.length, 1);
    assert.equal(nested[0]!.kind, 'query');
    if (nested[0]!.kind === 'query') {
      assert.equal(nested[0]!.expression, '{and: {or: #a #b} {not: #c}}');
      const parsed = parseStructuredQuery(nested[0]!.expression);
      assert.equal(parsed.ok, true);
      if (parsed.ok) {
        assert.equal(evaluateStructuredQuery(parsed.ast, { id: '1', text: 'item #a' }), true);
        assert.equal(evaluateStructuredQuery(parsed.ast, { id: '2', text: 'item #b #c' }), false);
      }
    }
  });

  it('splits pipe-delimited {{[[table]]}} child rows into multi-column headers and rows', () => {
    const now = Date.now();
    const nodes = [
      { id: 'tbl', doc_id: 'd1', parent_id: null, ord: 0, text: '{{[[table]]}}', collapsed: false, portal_target_id: null, aliases: [], updated_at: now },
      { id: 'r0', doc_id: 'd1', parent_id: 'tbl', ord: 0, text: '模块 | 门禁状态', collapsed: false, portal_target_id: null, aliases: [], updated_at: now },
      { id: 'r1', doc_id: 'd1', parent_id: 'tbl', ord: 1, text: 'Query + Widgets | PASS', collapsed: false, portal_target_id: null, aliases: [], updated_at: now },
      { id: 'r2', doc_id: 'd1', parent_id: 'tbl', ord: 2, text: '| PDF Occlusion | PASS |', collapsed: false, portal_target_id: null, aliases: [], updated_at: now },
    ];
    const matrix = buildTableMatrix('tbl', nodes);
    assert.deepEqual(matrix.headers, ['模块', '门禁状态']);
    assert.deepEqual(matrix.rows, [
      ['Query + Widgets', 'PASS'],
      ['PDF Occlusion', 'PASS'],
    ]);
  });
});
