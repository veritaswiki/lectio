import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, it } from 'node:test';
import type { OutlinerNode } from '../shared/types.ts';
import { migrateToV22, SCHEMA_VERSION } from '../server/db/migrations.ts';
import { ValidationError } from '../server/errors.ts';
import { SymbioteStore } from '../server/store.ts';
import type { RoamBlockNode } from '../server/vault/roamAndBundleExport.ts';
import {
  assertSafeExternalUrl,
  isPrivateOrBlockedIp,
} from '../server/vault/vaultClipAndExport.ts';
import {
  queryRow,
  queryRows,
  withTempDir,
  type NameRow,
  type PragmaUserVersionRow,
} from './helpers.ts';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeNode(
  id: string,
  docId: string,
  text: string,
  parentId: string | null = null,
  ord = 0,
): OutlinerNode {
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

function flattenRoamBlocks(
  docId: string,
  nodes: readonly RoamBlockNode[],
  parentId: string | null = null,
): OutlinerNode[] {
  const out: OutlinerNode[] = [];
  nodes.forEach((n, idx) => {
    out.push({
      id: n.uid,
      doc_id: docId,
      parent_id: parentId,
      ord: idx,
      text: n.string,
      collapsed: false,
      portal_target_id: null,
      aliases: [],
      updated_at: n['edit-time'] || Date.now(),
    });
    if (n.children && n.children.length > 0) {
      out.push(...flattenRoamBlocks(docId, n.children, n.uid));
    }
  });
  return out;
}

describe('P1-3 — Kleppmann Local-First Chaos Fuzz, Crash Recovery, v21→v22→v23 Migration & 100+ SSRF Matrix', () => {
  it('survives 60 randomized interleaved Outliner/Whiteboard/((block_refs)) mutations + Roam JSON round-trip with 0 data loss and 0 broken links', async () => {
    await withTempDir(async (dir) => {
      const rng = mulberry32(20261206);
      const store = new SymbioteStore(dir);
      const restoreDir = path.join(dir, 'reimported');
      fs.mkdirSync(restoreDir, { recursive: true });
      let restored: SymbioteStore | null = null;

      try {
        const noteIds: string[] = [];
        const docBlocks = new Map<string, OutlinerNode[]>();
        const allBlockIds: string[] = [];

        for (let i = 0; i < 4; i += 1) {
          const { note } = await store.createNote({
            title: `Chaos Note ${i}`,
            body: `- Root seed ${i} #chaos`,
            tags: 'chaos, localfirst',
          });
          noteIds.push(note.id);
          const rootId = `blk_seed_${i}_0`;
          const childId = `blk_seed_${i}_1`;
          const nodes = [
            makeNode(rootId, note.id, `Anchor concept ${i} #chaos`, null, 0),
            makeNode(childId, note.id, `Elaboration ${i} [[Chaos Note ${(i + 1) % 4}]]`, rootId, 1),
          ];
          await store.saveOutlinerDoc(note.id, nodes);
          docBlocks.set(note.id, nodes);
          allBlockIds.push(rootId, childId);
        }

        const board = store.createWhiteboard({ title: 'Chaos Spatial Board' });
        const expectedCoords = new Map<string, { x: number; y: number; ref_id: string }>();
        let seq = 0;

        // 60 interleaved randomized operations across Outliner, ((block_refs)), and Whiteboard
        for (let step = 0; step < 60; step += 1) {
          const op = rng();
          const noteId = noteIds[Math.floor(rng() * noteIds.length)]!;
          const blocks = docBlocks.get(noteId)!;

          if (op < 0.4) {
            // Append a new outliner block referencing a random existing block
            const targetId = allBlockIds[Math.floor(rng() * allBlockIds.length)]!;
            const parent = blocks[Math.floor(rng() * blocks.length)]!;
            const newId = `blk_fuzz_${step}_${++seq}`;
            const useEmbed = rng() < 0.35;
            const refSyntax = useEmbed ? `{{[[embed]]: ((${targetId}))}}` : `((${targetId}))`;
            const newNode = makeNode(
              newId,
              noteId,
              `Step ${step} cites ${refSyntax} #fuzz`,
              parent.id,
              blocks.length,
            );
            const nextBlocks = [...blocks, newNode];
            await store.saveOutlinerDoc(noteId, nextBlocks);
            docBlocks.set(noteId, nextBlocks);
            allBlockIds.push(newId);
          } else if (op < 0.7) {
            // Live-update an existing block's text with a fresh valid ((block_ref))
            const pick = blocks[Math.floor(rng() * blocks.length)]!;
            const targetId = allBlockIds[Math.floor(rng() * allBlockIds.length)]!;
            if (targetId !== pick.id) {
              const updatedText = `Edited@${step} -> ((${targetId})) #chaos`;
              await store.updateOutlinerBlockText(pick.id, updatedText);
              pick.text = updatedText;
            }
          } else {
            // Interleaved whiteboard upsert + viewport move
            const itemId = `wbi_fuzz_${step % 8}`;
            const x = Math.round(rng() * 1200);
            const y = Math.round(rng() * 900);
            store.applyWhiteboardBatch(board.board.id, {
              upsert_items: [
                {
                  id: itemId,
                  kind: 'card',
                  ref_id: noteId,
                  x,
                  y,
                  width: 280,
                  height: 180,
                  color: 'blue',
                  content: `Board step ${step} ((${blocks[0]!.id}))`,
                  z_index: step % 10,
                  collapsed: false,
                },
              ],
              viewport: { x: step * 2, y: -step, zoom: 1.0 },
            });
            expectedCoords.set(itemId, { x, y, ref_id: noteId });
          }
        }

        // Invariant 1: 0 dangling block_refs in SQLite
        const dangling = queryRow<{ c: number }>(
          store.db,
          `SELECT COUNT(*) AS c FROM block_refs
           WHERE source_block_id NOT IN (SELECT id FROM outliner_blocks)
              OR target_block_id NOT IN (SELECT id FROM outliner_blocks)`,
        );
        assert.equal(Number(dangling?.c ?? -1), 0, 'Must have 0 dangling block_refs after chaos fuzz');

        const refTotal = queryRow<{ c: number }>(store.db, 'SELECT COUNT(*) AS c FROM block_refs');
        assert.ok(Number(refTotal?.c ?? 0) > 0, 'Non-vacuous guard: block_refs must be populated');

        // Invariant 2: Roam JSON export -> fresh store re-import round-trip (0 lost blocks, 0 broken refs)
        const exported = store.exportRoamJson();
        assert.equal(exported.format, 'lectio-roam-json');
        const notePages = exported.pages.filter((p) => p.kind === 'note');
        assert.equal(notePages.length, noteIds.length, 'All notes must appear in Roam JSON export');

        restored = new SymbioteStore(restoreDir);
        const oldToNewDocId = new Map<string, string>();
        const pendingOutliner: Array<{ newDocId: string; blocks: OutlinerNode[] }> = [];

        for (const page of notePages) {
          const { note: reNote } = await restored.createNote({
            title: page.title,
            body: `- Restored ${page.title}`,
            tags: page.tags.join(', '),
          });
          oldToNewDocId.set(page.uid, reNote.id);
          pendingOutliner.push({
            newDocId: reNote.id,
            blocks: flattenRoamBlocks(reNote.id, page.children),
          });
        }

        // Pass 1: persist all blocks first so cross-doc ((block_refs)) resolve cleanly
        for (const entry of pendingOutliner) {
          await restored.saveOutlinerDoc(entry.newDocId, entry.blocks);
        }
        // Pass 2: re-save to populate all cross-doc block_refs once every target UID exists
        for (const entry of pendingOutliner) {
          await restored.saveOutlinerDoc(entry.newDocId, entry.blocks);
        }

        for (const wb of exported.whiteboards) {
          const createdWb = restored.createWhiteboard({ title: wb.title });
          restored.applyWhiteboardBatch(createdWb.board.id, {
            upsert_items: wb.items.map((it) => ({
              id: it.id,
              kind: it.kind as 'card' | 'topic' | 'text',
              ref_id: it.ref_id ? (oldToNewDocId.get(it.ref_id) ?? it.ref_id) : null,
              x: it.x,
              y: it.y,
              width: it.width,
              height: it.height,
              color: it.color as 'default' | 'yellow' | 'red' | 'blue' | 'green' | 'orange' | 'purple' | 'grey',
              content: it.content,
              z_index: it.z_index,
              collapsed: false,
            })),
            viewport: wb.viewport,
          });
        }

        const origBlockCount = queryRow<{ c: number }>(store.db, 'SELECT COUNT(*) AS c FROM outliner_blocks');
        const restBlockCount = queryRow<{ c: number }>(restored.db, 'SELECT COUNT(*) AS c FROM outliner_blocks');
        assert.equal(
          Number(restBlockCount?.c),
          Number(origBlockCount?.c),
          'Roam JSON round-trip must preserve 100% of outliner blocks (0 data loss)',
        );

        const origRefCount = queryRow<{ c: number }>(store.db, 'SELECT COUNT(*) AS c FROM block_refs');
        const restRefCount = queryRow<{ c: number }>(restored.db, 'SELECT COUNT(*) AS c FROM block_refs');
        assert.equal(
          Number(restRefCount?.c),
          Number(origRefCount?.c),
          'Roam JSON round-trip must preserve 100% of ((block_refs)) edges (0 broken links)',
        );

        // Verify whiteboard spatial coordinates parity
        const restBoards = restored.listWhiteboards().boards;
        assert.equal(restBoards.length, 1);
        const restDetail = restored.getWhiteboard(restBoards[0]!.id);
        assert.ok(restDetail);
        for (const [itemId, coords] of expectedCoords) {
          const found = restDetail.items.find((it) => it.id === itemId);
          assert.ok(found, `Whiteboard item ${itemId} must survive round-trip`);
          assert.equal(found.x, coords.x);
          assert.equal(found.y, coords.y);
        }
      } finally {
        await restored?.close().catch(() => {});
        await store.close();
      }
    }, 'lectio-p13-chaos-');
  });

  it('recovers cleanly from mid-transaction crash simulation with PRAGMA integrity_check=ok and 0 partial writes', async () => {
    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir);
      let storeClosed = false;
      let reopened: SymbioteStore | null = null;
      try {
        const topic = store.createTopic({ title: 'Committed Topic', body: 'Durable body', priority: 80 });
        const { note } = await store.createNote({ title: 'Committed Note', body: '- Durable line' });
        await store.saveOutlinerDoc(note.id, [
          makeNode('blk_crash_1', note.id, 'Durable anchor', null, 0),
          makeNode('blk_crash_2', note.id, 'Durable link ((blk_crash_1))', 'blk_crash_1', 1),
        ]);

        // Simulate abrupt mid-transaction crash (uncommitted partial write rolled back atomically)
        assert.throws(() => {
          store.db.exec('BEGIN IMMEDIATE');
          try {
            store.db
              .prepare(
                `INSERT INTO topics (id, numeric_deck_id, title, body, priority, status, due_at, created_at, updated_at)
                 VALUES ('top_uncommitted_crash', 999901, 'Phantom', 'Should vanish', 50, 'open', 0, 1000, 1000)`,
              )
              .run();
            store.db
              .prepare(
                `INSERT INTO outliner_blocks (id, doc_id, parent_id, ord, text, collapsed, portal_target_id, aliases, updated_at)
                 VALUES ('blk_phantom_crash', ?, NULL, 99, 'Phantom ((blk_nonexistent))', 0, NULL, '', 1000)`,
              )
              .run(note.id);
            throw new Error('SIMULATED_POWER_LOSS_MID_TX');
          } catch (err) {
            store.db.exec('ROLLBACK');
            throw err;
          }
        }, /SIMULATED_POWER_LOSS_MID_TX/);

        await store.close();
        storeClosed = true;

        // Reopen fresh instance from disk WAL
        reopened = new SymbioteStore(dir);
        const integrity = queryRow<{ integrity_check: string }>(reopened.db, 'PRAGMA integrity_check');
        assert.equal(integrity?.integrity_check, 'ok', 'SQLite WAL integrity_check must pass after crash');

        assert.ok(reopened.getTopic(topic.id), 'Committed topic must survive crash');
        assert.equal(reopened.getTopic('top_uncommitted_crash'), null, 'Uncommitted topic must not leak');
        assert.equal(reopened.getOutlinerBlock('blk_phantom_crash'), null, 'Uncommitted block must not leak');
        assert.equal(reopened.getBlockRefs('blk_crash_1').ref_count, 1, 'Committed block_refs must remain intact');
      } finally {
        await reopened?.close().catch(() => {});
        if (!storeClosed) await store.close().catch(() => {});
      }
    }, 'lectio-p13-crash-');
  });

  it('upgrades v21 -> v22 -> v23 cleanly with 0 data loss, 0 broken links, and idempotent re-open', async () => {
    await withTempDir(async (dir) => {
      const dbPath = path.join(dir, 'symbiote.db');
      const seedStore = new SymbioteStore(dir);
      let topic!: ReturnType<SymbioteStore['createTopic']>;
      let note!: Awaited<ReturnType<SymbioteStore['createNote']>>['note'];
      try {
        topic = seedStore.createTopic({ title: 'V21 Legacy Topic', body: 'Preserved across upgrades', priority: 75 });
        ({ note } = await seedStore.createNote({ title: 'V21 Legacy Note', body: '- Pre-v22 block' }));
        await seedStore.saveOutlinerDoc(note.id, [
          makeNode('blk_v21_a', note.id, 'Legacy block A', null, 0),
          makeNode('blk_v21_b', note.id, 'Legacy ref ((blk_v21_a))', 'blk_v21_a', 1),
        ]);
      } finally {
        await seedStore.close();
      }

      // Step 1: Roll back database cleanly to genuine Schema v21
      const rawV21 = new DatabaseSync(dbPath);
      rawV21.exec(`
        DROP TABLE IF EXISTS block_refs;
        DROP TABLE IF EXISTS whiteboard_edges;
        DROP TABLE IF EXISTS whiteboard_sections;
        DROP TABLE IF EXISTS whiteboard_items;
        DROP TABLE IF EXISTS whiteboards;
        PRAGMA user_version = 21;
      `);
      assert.equal(Number(queryRow<PragmaUserVersionRow>(rawV21, 'PRAGMA user_version')?.user_version), 21);

      // Step 2: Upgrade v21 -> v22 and persist whiteboard data
      migrateToV22(rawV21);
      rawV21.exec('PRAGMA user_version = 22');
      const v22Tables = queryRows<NameRow>(
        rawV21,
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'whiteboard%'",
      ).map((r) => r.name);
      assert.equal(v22Tables.length, 4, 'v22 must create all 4 whiteboard tables');
      rawV21
        .prepare(
          `INSERT INTO whiteboards (id, title, parent_id, viewport_x, viewport_y, viewport_zoom, created_at, updated_at)
           VALUES ('wb_v22_1', 'V22 Board', NULL, 12, 34, 1.2, 1000, 1000)`,
        )
        .run();
      rawV21
        .prepare(
          `INSERT INTO whiteboard_items (id, board_id, kind, ref_id, x, y, width, height, color, content, z_index, collapsed, created_at, updated_at)
           VALUES ('wbi_v22_1', 'wb_v22_1', 'card', ?, 200, 300, 280, 180, 'blue', 'V22 card', 1, 0, 1000, 1000)`,
        )
        .run(note.id);
      rawV21.close();

      // Step 3: Upgrade v22 -> v23 via SymbioteStore boot
      const upgraded = new SymbioteStore(dir);
      let reopened: SymbioteStore | null = null;
      try {
        assert.equal(
          Number(queryRow<PragmaUserVersionRow>(upgraded.db, 'PRAGMA user_version')?.user_version),
          SCHEMA_VERSION,
        );
        assert.ok(upgraded.getTopic(topic.id), 'v21 topic must survive v21->v22->v23');
        assert.ok(upgraded.getOutlinerBlock('blk_v21_a'), 'v21 outliner block must survive');
        const wb = upgraded.getWhiteboard('wb_v22_1');
        assert.ok(wb && wb.items.length === 1 && wb.items[0]!.x === 200, 'v22 whiteboard item must survive');

        // Re-saving outliner doc under v23 populates block_refs cleanly
        await upgraded.updateOutlinerBlockText('blk_v21_b', 'Upgraded ref ((blk_v21_a))');
        assert.equal(upgraded.getBlockRefs('blk_v21_a').ref_count, 1);

        // Idempotent reopen at v23
        reopened = new SymbioteStore(dir);
        assert.equal(
          Number(queryRow<PragmaUserVersionRow>(reopened.db, 'PRAGMA user_version')?.user_version),
          23,
        );
      } finally {
        await reopened?.close().catch(() => {});
        await upgraded.close();
      }
    }, 'lectio-p13-mig-');
  });

  it('blocks 100+ obfuscated SSRF bypass vectors fail-closed with 0 escapes (decimal/octal/hex/IPv6/6to4/NAT64/ZoneID/userinfo/multi-hop redirect)', async () => {
    const ssrfUrlMatrix: string[] = [
      // 1. Non-HTTP(S) schemes (10)
      'file:///etc/passwd',
      'file://localhost/etc/hosts',
      'ftp://example.com/secret.txt',
      'gopher://127.0.0.1:6379/_INFO',
      'dict://127.0.0.1:11211/stat',
      'data:text/html,<script>alert(1)</script>',
      'javascript:alert(1)',
      'ldap://127.0.0.1/dc=example',
      'ws://127.0.0.1:8080/ws',
      'ssh://10.0.0.1/',
      // 2. Userinfo / credential injection & @ confusion (10)
      'http://user:pass@example.com/secret',
      'https://admin@example.com/',
      'http://example.com@127.0.0.1/',
      'http://example.com:80@169.254.169.254/latest/meta-data/',
      'http://public.example.com@10.0.0.1/',
      'http://foo:bar@localhost:8080/',
      'http://user@192.168.1.1/',
      'http://user:pass@[::1]/',
      'https://a:b@172.16.0.1/admin',
      'http://token@100.64.0.1/',
      // 3. Decimal integer IPv4 (10)
      'http://2130706433/',             // 127.0.0.1
      'http://2130706434/',             // 127.0.0.2
      'http://2852039166/latest/meta-data/', // 169.254.169.254
      'http://167772161/',              // 10.0.0.1
      'http://184549375/',              // 10.255.255.255
      'http://2886729729/',             // 172.16.0.1
      'http://3232235777/',             // 192.168.1.1
      'http://1681915905/',             // 100.64.0.1
      'http://0/',                      // 0.0.0.0
      'http://4294967295/',             // 255.255.255.255
      // 4. Octal IPv4 (10)
      'http://0177.0.0.1/',
      'http://0177.0000.0000.0001/',
      'http://0251.0376.0251.0376/',    // 169.254.169.254
      'http://012.0.0.1/',              // 10.0.0.1
      'http://0254.020.0.1/',           // 172.16.0.1
      'http://0300.0250.0.1/',          // 192.168.0.1
      'http://0144.0100.0.1/',          // 100.64.0.1
      'http://0000.0.0.0/',
      'http://0177.0.0.01/',
      'http://0177.00.00.01:8080/',
      // 5. Hexadecimal, mixed-radix & shorthand IPv4 (14)
      'http://0x7f000001/',
      'http://0x7f.0x00.0x00.0x01/',
      'http://0xa9fea9fe/',             // 169.254.169.254
      'http://0xa9.0xfe.0xa9.0xfe/',
      'http://0x0a000001/',             // 10.0.0.1
      'http://0xac100001/',             // 172.16.0.1
      'http://0xc0a80101/',             // 192.168.1.1
      'http://0x64400001/',             // 100.64.0.1
      'http://0x7f.1/',
      'http://0177.0x0.0.1/',
      'http://127.1/',
      'http://127.0.1/',
      'http://10.1/',
      'http://192.168.1/',
      // 6. IPv4-mapped, IPv4-translated & expanded IPv6 (14)
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:7f00:1]/',
      'http://[::ffff:7f00:0001]/',
      'http://[0:0:0:0:0:ffff:127.0.0.1]/',
      'http://[0000:0000:0000:0000:0000:ffff:7f00:0001]/',
      'http://[::ffff:169.254.169.254]/',
      'http://[::ffff:a9fe:a9fe]/',
      'http://[::ffff:10.0.0.1]/',
      'http://[::ffff:172.16.0.1]/',
      'http://[::ffff:192.168.1.1]/',
      'http://[::ffff:100.64.0.1]/',
      'http://[::ffff:0.0.0.0]/',
      'http://[::ffff:0:127.0.0.1]/',
      'http://[::ffff:0:169.254.169.254]/',
      // 7. 6to4, NAT64 (RFC 6052 & RFC 8215), Teredo, ULA, Link-Local, Site-Local, Multicast, Doc (14)
      'http://[2002:7f00:0001::]/',
      'http://[2002:a9fe:a9fe::1]/',
      'http://[2002:0a00:0001::]/',
      'http://[2002:c0a8:0101::]/',
      'http://[64:ff9b::127.0.0.1]/',
      'http://[64:ff9b::169.254.169.254]/',
      'http://[64:ff9b::10.0.0.1]/',
      'http://[64:ff9b:1::127.0.0.1]/',
      'http://[2001:0000:4136:e378:8000:63bf:3fff:fdd2]/',
      'http://[fc00::1]/',
      'http://[fd12:3456:789a::1]/',
      'http://[fe80::1]/',
      'http://[fec0::1]/',
      'http://[ff02::1]/',
      // 8. IPv6 Zone IDs (5)
      'http://[fe80::1%25eth0]/',
      'http://[fe80::1%25lo0]/',
      'http://[::1%25lo]/',
      'http://[fe80::1%eth0]/',
      'http://[::ffff:127.0.0.1%25eth0]/',
      // 9. Localhost, trailing dots, mDNS, cloud metadata, reserved IPv4/IPv6 (14)
      'http://localhost/',
      'http://localhost./',
      'http://LOCALHOST:4318/',
      'http://sub.localhost/',
      'http://sub.localhost./',
      'http://printer.local/',
      'http://printer.local./',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://metadata.goog/',
      'http://127.0.0.1./',
      'http://169.254.169.254./',
      'http://10.0.0.1./',
      'http://[::1]/',
      'http://[0:0:0:0:0:0:0:0]/',
    ];

    const rawIpMatrix: string[] = [
      '::127.0.0.1',
      '::169.254.169.254',
      '::10.0.0.1',
      'fe80::1%eth0',
      'fe80::1%25en0',
      '::1%lo0',
      '2001:db8::1',
      '192.0.2.1',
      '198.18.0.1',
      '198.51.100.1',
      '203.0.113.1',
      '224.0.0.1',
    ];

    const totalVectors = ssrfUrlMatrix.length + rawIpMatrix.length;
    assert.ok(totalVectors >= 100, `Expected >= 100 SSRF vectors, got ${totalVectors}`);

    let escapes = 0;
    for (const url of ssrfUrlMatrix) {
      try {
        assertSafeExternalUrl(url, false);
        escapes += 1;
      } catch (err) {
        assert.ok(err instanceof ValidationError, `Expected ValidationError for ${url}`);
      }
    }
    for (const ip of rawIpMatrix) {
      if (!isPrivateOrBlockedIp(ip, false)) escapes += 1;
    }
    assert.equal(escapes, 0, `SSRF fail-closed invariant violated: ${escapes} escapes`);

    // Positive controls: public domains & public IPs remain allowed
    assert.equal(isPrivateOrBlockedIp('93.184.216.34', false), false);
    assert.equal(isPrivateOrBlockedIp('2606:2800:220:1:248:1893:25c8:1946', false), false);
    assert.equal(assertSafeExternalUrl('https://example.com/article', false).hostname, 'example.com');

    // Multi-hop HTTP redirect SSRF (3-hop chain -> metadata/hex/v6-mapped + 6-hop loop)
    await withTempDir(async (dir) => {
      const store = new SymbioteStore(dir);
      const server = http.createServer((req, res) => {
        const u = req.url ?? '/';
        if (u === '/hop1') { res.statusCode = 301; res.setHeader('Location', '/hop2'); res.end(); return; }
        if (u === '/hop2') { res.statusCode = 302; res.setHeader('Location', '/hop3'); res.end(); return; }
        if (u === '/hop3') { res.statusCode = 307; res.setHeader('Location', 'http://169.254.169.254/latest/meta-data/'); res.end(); return; }
        if (u === '/hex-hop') { res.statusCode = 302; res.setHeader('Location', 'http://0xa9fea9fe/'); res.end(); return; }
        if (u === '/v6-hop') { res.statusCode = 302; res.setHeader('Location', 'http://[::ffff:10.0.0.1]/'); res.end(); return; }
        if (u.startsWith('/loop/')) {
          const n = Number.parseInt(u.slice(6), 10) || 0;
          res.statusCode = 302;
          res.setHeader('Location', `/loop/${n + 1}`);
          res.end();
          return;
        }
        res.statusCode = 200;
        res.end('ok');
      });
      try {
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        const addr = server.address();
        assert.ok(addr && typeof addr === 'object');
        const base = `http://127.0.0.1:${addr.port}`;
        for (const p of ['/hop1', '/hex-hop', '/v6-hop', '/loop/0']) {
          await assert.rejects(
            () => store.importVaultUrl({ url: `${base}${p}` }, { allowLoopbackForTest: true }),
            (err) => err instanceof ValidationError,
            `Expected fail-closed rejection on redirect chain ${p}`,
          );
        }
      } finally {
        server.close();
        await store.close();
      }
    }, 'lectio-p13-ssrf-');
  });

  it('anchors benchmarks/scorecard-p1-3.json with valid calibration metrics, 95% CIs, and honest RWKV fallback metadata', () => {
    const scorecardPath = path.join(process.cwd(), 'benchmarks', 'scorecard-p1-3.json');
    assert.ok(fs.existsSync(scorecardPath), 'benchmarks/scorecard-p1-3.json must exist');
    const sc = JSON.parse(fs.readFileSync(scorecardPath, 'utf8')) as {
      schema_version: string;
      git_commit: string;
      seed: number;
      dataset: { evaluated_reviews: number; calibration_bins: number; bootstrap_resamples: number };
      models: {
        fsrs_6: { log_loss: number; rmse_bins: number; auc_roc: number; ci_95: { log_loss_ci95: [number, number] } };
        sm_2: { log_loss: number; rmse_bins: number; auc_roc: number };
        rwkv_7: { status: string; rwkv_fallback: boolean };
      };
      deltas: { fsrs_6_vs_sm_2: { fsrs_6_beats_sm_2_on_log_loss: boolean } };
    };
    assert.equal(sc.schema_version, 'lectio.calibration.scorecard.v1');
    assert.ok(sc.git_commit.length >= 12);
    assert.ok(sc.dataset.evaluated_reviews >= 1000);
    assert.equal(sc.dataset.calibration_bins, 20);
    assert.ok(sc.dataset.bootstrap_resamples >= 200);
    assert.ok(sc.models.fsrs_6.log_loss > 0 && sc.models.fsrs_6.log_loss < sc.models.sm_2.log_loss);
    assert.ok(sc.models.fsrs_6.rmse_bins < sc.models.sm_2.rmse_bins);
    assert.ok(sc.models.fsrs_6.ci_95.log_loss_ci95[0] <= sc.models.fsrs_6.log_loss);
    assert.ok(sc.models.fsrs_6.ci_95.log_loss_ci95[1] >= sc.models.fsrs_6.log_loss);
    assert.ok(sc.models.rwkv_7.status === 'live_rwkv' || sc.models.rwkv_7.status === 'rwkv_fallback');
    assert.equal(sc.deltas.fsrs_6_vs_sm_2.fsrs_6_beats_sm_2_on_log_loss, true);
  });
});
