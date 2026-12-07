import assert from 'node:assert/strict';
import http from 'node:http';
import { describe, it } from 'node:test';
import { buildKnowledgeGraph, parseTagList } from '../shared/knowledgeGraph.ts';
import type { OutlinerNode } from '../shared/types.ts';
import { createApiHandler } from '../server/router.ts';
import { SymbioteStore } from '../server/store.ts';
import type { RoamJsonExportPayload } from '../server/vault/roamAndBundleExport.ts';
import { extractZipArchive } from '../server/vault/zipArchive.ts';
import { createInitialPinboardState, pinboardReducer } from '../src/features/pinboard/pinboardMachine.ts';
import { withTempDir } from './helpers.ts';

function makeBlock(id: string, docId: string, text: string, parentId: string | null = null, ord = 0): OutlinerNode {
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

describe('Wave H5–H6 / R4 — Trifusion Finale (Roam/MD Export, Knowledge Graph, Outliner-Whiteboard Sync, Right Split Sidebar)', () => {
  it('GET /api/export/roam-json & /api/export/markdown-bundle losslessly preserve [[links]], ((uid)), #tags, and whiteboard coordinates', async () => {
    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir);
      const handler = createApiHandler(store);
      const server = http.createServer((req, res) => {
        void handler(req, res);
      });
      try {
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const addr = server.address();
        assert.ok(addr && typeof addr === 'object');
        const baseUrl = `http://127.0.0.1:${addr.port}`;

        const topic = store.createTopic({
          title: 'Memory Consolidation',
          body: 'See [[Sleep Replay]] and #neuroscience for details.',
          priority: 80,
        });
        const { note } = await store.createNote({
          title: 'Sleep Replay',
          body: '- Core claim #neuroscience\n  - Linked to [[Memory Consolidation]]',
          tags: 'neuroscience, fsrs',
        });

        const blkA = makeBlock('blk_h5_root', note.id, 'Hippocampal sharp-wave ripples #neuroscience', null, 0);
        const blkB = makeBlock('blk_h5_child', note.id, 'Cites [[Memory Consolidation]] via ((blk_h5_root))', blkA.id, 1);
        await store.saveOutlinerDoc(note.id, [blkA, blkB]);

        const board = store.createWhiteboard({ title: 'Trifusion Board' });
        store.applyWhiteboardBatch(board.board.id, {
          upsert_items: [
            {
              id: 'wbi_sync_1',
              kind: 'card',
              ref_id: note.id,
              x: 320,
              y: 480,
              width: 288,
              height: 184,
              color: 'yellow',
              content: 'Synced ((blk_h5_root)) #neuroscience',
              z_index: 3,
              collapsed: false,
            },
          ],
          viewport: { x: 45, y: -20, zoom: 1.15 },
        });

        // 1. Verify GET /api/export/roam-json
        const roamRes = await fetch(`${baseUrl}/api/export/roam-json`);
        assert.equal(roamRes.status, 200);
        const roamPayload = (await roamRes.json()) as RoamJsonExportPayload;
        assert.equal(roamPayload.format, 'lectio-roam-json');
        assert.ok(roamPayload.pages.length > 0, 'Roam export pages must be non-empty');
        assert.ok(roamPayload.whiteboards.length > 0, 'Roam export whiteboards must be non-empty');

        const notePage = roamPayload.pages.find((pg) => pg.uid === note.id);
        assert.ok(notePage, 'Note page must exist in Roam JSON');
        assert.ok(notePage.children.length > 0, 'Note page must have outliner children');
        const rootBlock = notePage.children.find((c) => c.uid === 'blk_h5_root');
        assert.ok(rootBlock, 'Root block uid must be preserved');
        assert.ok(rootBlock.string.includes('#neuroscience'));
        assert.ok((rootBlock.children?.length ?? 0) > 0, 'Nested child block must be preserved');
        const childBlock = rootBlock.children![0]!;
        assert.equal(childBlock.uid, 'blk_h5_child');
        assert.ok(childBlock.string.includes('[[Memory Consolidation]]'));
        assert.ok(childBlock.string.includes('((blk_h5_root))'));

        const wbExport = roamPayload.whiteboards.find((w) => w.id === board.board.id);
        assert.ok(wbExport, 'Whiteboard must be present in Roam JSON');
        assert.equal(wbExport.viewport.x, 45);
        assert.equal(wbExport.viewport.zoom, 1.15);
        assert.ok(wbExport.items.length > 0, 'Whiteboard items must be non-empty');
        const wbItem = wbExport.items.find((it) => it.id === 'wbi_sync_1');
        assert.ok(wbItem);
        assert.equal(wbItem.x, 320);
        assert.equal(wbItem.y, 480);
        assert.equal(wbItem.ref_id, note.id);

        // 2. Verify GET /api/export/markdown-bundle
        const mdRes = await fetch(`${baseUrl}/api/export/markdown-bundle`);
        assert.equal(mdRes.status, 200);
        const zipBuf = Buffer.from(await mdRes.arrayBuffer());
        assert.ok(zipBuf.length > 0, 'Markdown bundle ZIP must be non-empty');
        const entries = extractZipArchive(zipBuf);
        assert.ok(entries.length >= 4, 'ZIP must contain README, topic, note, and whiteboard files');

        const noteEntry = entries.find((e) => e.path.startsWith('notes/') && e.path.includes(note.id));
        assert.ok(noteEntry, 'Note markdown file must exist in bundle');
        const noteMd = noteEntry.data.toString('utf8');
        assert.ok(noteMd.includes('[[Memory Consolidation]]'));
        assert.ok(noteMd.includes('((blk_h5_root))'));
        assert.ok(noteMd.includes('#neuroscience'));

        const wbJsonEntry = entries.find((e) => e.path === 'whiteboards/whiteboards.json');
        assert.ok(wbJsonEntry, 'whiteboards/whiteboards.json must exist in bundle');
        const parsedBoards = JSON.parse(wbJsonEntry.data.toString('utf8')) as RoamJsonExportPayload['whiteboards'];
        assert.ok(parsedBoards.length > 0);
        const bundledBoard = parsedBoards.find((w) => w.id === board.board.id);
        assert.ok(bundledBoard);
        assert.equal(bundledBoard.items[0]?.x, 320);
        assert.equal(bundledBoard.items[0]?.y, 480);

        // 3. Verify Outliner <-> Whiteboard bidirectional reference consistency
        const refBoards = store.listWhiteboardsForRef('card', note.id);
        assert.ok(refBoards.boards.length > 0, 'Whiteboard back-reference for note must be non-empty');
        assert.equal(refBoards.boards[0]?.board_id, board.board.id);
        const fetchedBlk = store.getOutlinerBlock('blk_h5_root');
        assert.ok(fetchedBlk);
        assert.equal(fetchedBlk.doc_id, note.id);
        assert.ok(topic.id.length > 0);
      } finally {
        server.close();
        await store.close();
      }
      assert.equal(store.rwkv.isAlive, false);
      if (store.engine.getEffectiveMode() !== 'fsrs-6') {
        assert.equal(store.engine.isWorkerAlive(), false);
      }
    });
  });

  it('builds non-empty Knowledge Graph across topics, notes, [[links]], ((block_refs)), #tags, whiteboards, and FSRS mastery', async () => {
    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir);
      try {
      const topic = store.createTopic({
        title: 'Spaced Repetition',
        body: 'Connects to [[Active Recall]] #learning',
        priority: 85,
      });
      const { note } = await store.createNote({
        title: 'Active Recall',
        body: 'Testing effect #learning [[Spaced Repetition]]',
        tags: 'learning',
      });
      await store.createCard({
        topic_id: topic.id,
        note_id: note.id,
        front: 'What boosts retention?',
        back: 'Active recall',
        kind: 'qa',
      });

      const blk1 = makeBlock('blk_g_1', note.id, 'Source block #memory', null, 0);
      const blk2 = makeBlock('blk_g_2', topic.id, 'References ((blk_g_1))', null, 0);
      const wb = store.createWhiteboard({ title: 'Learning Map' });
      const detail = store.applyWhiteboardBatch(wb.board.id, {
        upsert_items: [
          {
            id: 'wbi_g_1',
            kind: 'topic',
            ref_id: topic.id,
            x: 100,
            y: 120,
            width: 280,
            height: 180,
            color: 'blue',
            content: '',
            z_index: 1,
            collapsed: false,
          },
        ],
      });

      const snap = await store.getSnapshot({ includeCards: true, includeBodies: true });
      const graph = buildKnowledgeGraph({
        topics: snap.topics,
        notes: snap.notes,
        cards: snap.cards,
        outlinerBlocks: [blk1, blk2],
        whiteboards: [wb.board],
        whiteboardItems: detail.items,
      });

      assert.ok(graph.nodes.length >= 4, 'Graph must contain topic, note, tag, and whiteboard nodes');
      assert.ok(graph.edges.length >= 4, 'Graph must contain wiki, block_ref, tag, and whiteboard edges');
      assert.ok(graph.stats.topicCount > 0);
      assert.ok(graph.stats.noteCount > 0);
      assert.ok(graph.stats.tagCount > 0);
      assert.ok(graph.stats.whiteboardCount > 0);

      const edgeKinds = new Set(graph.edges.map((e) => e.kind));
      assert.equal(edgeKinds.has('wiki'), true);
      assert.equal(edgeKinds.has('block_ref'), true);
      assert.equal(edgeKinds.has('tag'), true);
      assert.equal(edgeKinds.has('whiteboard'), true);

      const topicNode = graph.nodes.find((nd) => nd.id === `topic:${topic.id}`);
      assert.ok(topicNode);
      assert.ok(topicNode.cardCount > 0, 'Topic node should aggregate linked FSRS cards');
      assert.ok(topicNode.mastery !== null && Number.isFinite(topicNode.mastery));
      assert.ok(Number.isFinite(topicNode.x) && Number.isFinite(topicNode.y));

      // Filter query test
      const filtered = buildKnowledgeGraph({
        topics: snap.topics,
        notes: snap.notes,
        cards: snap.cards,
        outlinerBlocks: [blk1, blk2],
        whiteboards: [wb.board],
        whiteboardItems: detail.items,
        filterQuery: 'Learning Map',
      });
      assert.ok(filtered.nodes.length > 0);
      assert.ok(filtered.nodes.some((nd) => nd.kind === 'whiteboard'));
      } finally {
        await store.close();
      }
      assert.equal(store.rwkv.isAlive, false);
      if (store.engine.getEffectiveMode() !== 'fsrs-6') {
        assert.equal(store.engine.isWorkerAlive(), false);
      }
    });
  });

  it('supports collapsible Right Split Sidebar state transitions in Pinboard FSM', () => {
    let st = createInitialPinboardState(false, []);
    assert.equal(st.sidebarCollapsed, false);

    st = pinboardReducer(st, { type: 'PIN_ITEM', target: { kind: 'note', id: 'note_1' }, now: 1000 });
    assert.equal(st.items.length, 1);
    assert.equal(st.sidebarCollapsed, false);

    st = pinboardReducer(st, { type: 'TOGGLE_SIDEBAR_COLLAPSE' });
    assert.equal(st.sidebarCollapsed, true);

    // Pinning another item auto-expands the right split sidebar
    st = pinboardReducer(st, { type: 'PIN_ITEM', target: { kind: 'topic', id: 'topic_1' }, now: 2000 });
    assert.equal(st.items.length, 2);
    assert.equal(st.sidebarCollapsed, false);
  });

  it('parses comma/JSON/array tags intact without character shattering and enforces hub separation', () => {
    assert.deepEqual(parseTagList('哲学,认知科学,fsrs'), ['哲学', '认知科学', 'fsrs']);
    assert.deepEqual(parseTagList('["#NYU", "延展心灵", ",,", ""]'), ['NYU', '延展心灵']);
    assert.deepEqual(parseTagList(['fsrs', 'FSRS', 'neuro,memory']), ['fsrs', 'neuro', 'memory']);

    const now = Date.now();
    const graph = buildKnowledgeGraph({
      topics: [
        { id: 't1', title: 'NYU 心灵哲学双雄', body: '[[延展心灵假说]] #fsrs', folder_id: null, is_folder: false, ord: 0, created_at: now, updated_at: now } as never,
        { id: 't2', title: '延展心灵假说', body: '[[NYU 心灵哲学双雄]] #fsrs', folder_id: null, is_folder: false, ord: 1, created_at: now, updated_at: now } as never,
      ],
      notes: [
        { id: 'n1', title: '间隔重复原理', body: '核心机制', tags: '哲学,认知科学,fsrs' as unknown as string[], created_at: now, updated_at: now } as never,
      ],
      cards: [],
    });

    const tagLabels = graph.nodes.filter((nd) => nd.kind === 'tag').map((nd) => nd.label).sort();
    assert.deepEqual(tagLabels, ['#fsrs', '#哲学', '#认知科学']);
    assert.equal(tagLabels.some((l) => l === '#,' || l.length <= 2), false);

    const nT1 = graph.nodes.find((nd) => nd.id === 'topic:t1')!;
    const nT2 = graph.nodes.find((nd) => nd.id === 'topic:t2')!;
    const dist = Math.hypot(nT1.x - nT2.x, nT1.y - nT2.y);
    assert.ok(dist >= 100, `Expected hub separation >= 100px, got ${dist.toFixed(1)}`);
  });
});
