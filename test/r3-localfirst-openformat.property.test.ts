import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  formatWhiteboardCanvasContent,
  parseWhiteboardCanvasContent,
  walkVaultCanvasFiles,
} from '../server/vault/vaultFormat.ts';
import {
  buildCasMediaDescriptor,
  formatCasUri,
  isCasUri,
  isValidSha256Hex,
  parseCasUri,
} from '../shared/casMedia.ts';
import {
  buildSyncDeltaBundle,
  computeBundleChecksum,
  HLC_MAX_DRIFT_MS,
  hlcCompare,
  hlcCreate,
  hlcDecode,
  hlcEncode,
  hlcReceive,
  hlcTick,
  materializeCausalEntities,
  mergeCausalEvents,
  SYNC_ENTITY_TYPES,
  type CausalSyncEvent,
  type SyncEntityType,
  type SyncOp,
} from '../shared/causalSync.ts';
import {
  jsonCanvasToWhiteboard,
  validateJsonCanvas,
  whiteboardToJsonCanvas,
} from '../shared/jsonCanvas.ts';
import { isSafeMediaUrl } from '../shared/mediaSync.ts';
import {
  WHITEBOARD_ANCHORS,
  WHITEBOARD_COLORS,
  WHITEBOARD_EDGE_STYLES,
  WHITEBOARD_ITEM_KINDS,
  type WhiteboardDetail,
  type WhiteboardEdge,
  type WhiteboardItem,
  type WhiteboardSection,
} from '../shared/types.ts';
import {
  ApiHttpError,
  DEFAULT_REQUEST_TIMEOUT_MS,
  isOfflineDegradedError,
  request,
} from '../src/api/http.ts';
import {
  ackMutation,
  clearLocalVault,
  enqueueMutation,
  exportSnapshotToOpfs,
  getLocalVaultBackend,
  listPendingMutations,
  loadWorkspaceSnapshot,
  readSnapshotFromOpfs,
  saveWorkspaceSnapshot,
} from '../src/lib/localVaultStore.ts';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randInt(rng: () => number, min: number, max: number): number {
  return min + Math.floor(rng() * (max - min + 1));
}

function pickOne<T>(rng: () => number, items: readonly T[]): T {
  return items[Math.floor(rng() * items.length)]!;
}

function shuffle<T>(rng: () => number, list: readonly T[]): T[] {
  const out = list.slice();
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

function randomHex(rng: () => number, len: number): string {
  const chars = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < len; i += 1) {
    out += chars[Math.floor(rng() * 16)]!;
  }
  return out;
}

function generateRandomEvents(
  rng: () => number,
  count: number,
  prefix: string,
): CausalSyncEvent[] {
  const devices = ['dev_alpha', 'dev_beta', 'dev_gamma'] as const;
  const ops: readonly SyncOp[] = ['upsert', 'append', 'delete'];
  const clocks = new Map(devices.map((d) => [d, hlcCreate(d, 1_700_000_000_000, 0)]));
  const events: CausalSyncEvent[] = [];

  for (let i = 0; i < count; i += 1) {
    const dev = pickOne(rng, devices);
    const cur = clocks.get(dev)!;
    const phys = cur.wallMs + randInt(rng, -50, 120);
    const next = hlcTick(cur, phys);
    clocks.set(dev, next);

    const entityType: SyncEntityType =
      i < SYNC_ENTITY_TYPES.length ? SYNC_ENTITY_TYPES[i]! : pickOne(rng, SYNC_ENTITY_TYPES);
    const entityId = `${entityType}_${randInt(rng, 1, 4)}`;
    const op: SyncOp = entityType === 'review' ? 'append' : pickOne(rng, ops);

    events.push({
      event_id: `${prefix}_${dev}_${i}_${randomHex(rng, 4)}`,
      hlc_ts: next.wallMs,
      hlc_logical: next.logical,
      device_id: dev,
      entity_type: entityType,
      entity_id: entityId,
      op,
      payload:
        op === 'delete'
          ? {}
          : {
              v: i,
              rating: randInt(rng, 1, 4),
              title: `Entity ${entityId} #${i}`,
            },
    });
  }
  return events;
}

function generateRandomWhiteboard(rng: () => number, idx: number): WhiteboardDetail {
  const boardId = `wbd_prop_${idx}`;
  const sectionCount = randInt(rng, 1, 3);
  const itemCount = randInt(rng, 2, 6);
  const sections: WhiteboardSection[] = [];
  const items: WhiteboardItem[] = [];
  const edges: WhiteboardEdge[] = [];

  for (let s = 0; s < sectionCount; s += 1) {
    sections.push({
      id: `sec_${idx}_${s}`,
      board_id: boardId,
      title: `Group ${s}`,
      x: randInt(rng, -500, 500),
      y: randInt(rng, -500, 500),
      width: randInt(rng, 200, 800),
      height: randInt(rng, 160, 600),
      color: pickOne(rng, WHITEBOARD_COLORS),
      z_index: s,
      created_at: 1_700_000_000_000 + s,
      updated_at: 1_700_000_000_100 + s,
    });
  }

  for (let i = 0; i < itemCount; i += 1) {
    const kind = pickOne(rng, WHITEBOARD_ITEM_KINDS);
    const hex = randomHex(rng, 64);
    const content =
      kind === 'media'
        ? i % 2 === 0
          ? `https://example.com/media/${idx}/${i}`
          : formatCasUri(hex)
        : `Node content ${idx}-${i}`;
    items.push({
      id: `item_${idx}_${i}`,
      board_id: boardId,
      kind,
      ref_id: kind === 'media' ? formatCasUri(hex) : kind === 'subboard' ? `sub_${idx}_${i}` : null,
      x: randInt(rng, -1000, 1000),
      y: randInt(rng, -1000, 1000),
      width: randInt(rng, 140, 500),
      height: randInt(rng, 80, 400),
      color: pickOne(rng, WHITEBOARD_COLORS),
      content,
      z_index: i + 10,
      collapsed: rng() > 0.5,
      created_at: 1_700_000_001_000 + i,
      updated_at: 1_700_000_002_000 + i,
    });
  }

  const edgeCount = randInt(rng, 1, Math.min(4, itemCount - 1));
  for (let e = 0; e < edgeCount; e += 1) {
    const src = items[e]!;
    const dst = items[(e + 1) % items.length]!;
    edges.push({
      id: `edge_${idx}_${e}`,
      board_id: boardId,
      source_item_id: src.id,
      target_item_id: dst.id,
      source_anchor: pickOne(rng, WHITEBOARD_ANCHORS),
      target_anchor: pickOne(rng, WHITEBOARD_ANCHORS),
      label: e % 2 === 0 ? `rel-${e}` : '',
      color: pickOne(rng, WHITEBOARD_COLORS),
      style: pickOne(rng, WHITEBOARD_EDGE_STYLES),
      created_at: 1_700_000_003_000 + e,
      updated_at: 1_700_000_004_000 + e,
    });
  }

  return {
    board: {
      id: boardId,
      title: `Board ${idx}`,
      parent_id: idx % 3 === 0 ? 'wbd_root' : null,
      viewport_x: randInt(rng, -200, 200),
      viewport_y: randInt(rng, -200, 200),
      viewport_zoom: Number((0.5 + rng() * 1.5).toFixed(2)),
      item_count: items.length,
      section_count: sections.length,
      edge_count: edges.length,
      created_at: 1_700_000_000_000,
      updated_at: 1_700_000_010_000,
    },
    items,
    sections,
    edges,
    children: [],
  };
}

describe('R3 Property & Contract Suite (1,000+ seeded iterations)', () => {
  it('Layer 3 HLC primitives: monotonicity, causality, bounded drift, and canonical codec (400 iterations)', () => {
    const rng = mulberry32(0x51a7_c0de);
    let iterations = 0;
    let clockA = hlcCreate('dev_a', 1_700_000_000_000, 0);
    let clockB = hlcCreate('dev_b', 1_700_000_000_000, 0);

    for (let i = 0; i < 400; i += 1) {
      iterations += 1;
      const physA = clockA.wallMs + randInt(rng, -5_000, 500);
      const nextA = hlcTick(clockA, physA);
      assert.ok(hlcCompare(nextA, clockA) > 0, 'hlcTick must be strictly monotonic');

      const encoded = hlcEncode(nextA);
      const decoded = hlcDecode(encoded);
      assert.deepEqual(decoded, nextA, 'hlcEncode/hlcDecode must roundtrip losslessly');
      assert.ok(hlcEncode(clockA) < encoded, 'canonical HLC string order must match hlcCompare');

      // Normal causal receive within drift bound
      const physB = nextA.wallMs + randInt(rng, -1_000, 500);
      const recvB = hlcReceive(clockB, nextA, physB);
      assert.ok(hlcCompare(recvB, clockB) > 0, 'hlcReceive must strictly advance local clock');
      assert.ok(hlcCompare(recvB, nextA) > 0, 'hlcReceive must satisfy causality (> remote)');

      // Adversarial future-skewed remote clock must be clamped by maxDriftMs
      const rogueRemote = hlcCreate('dev_rogue', physB + HLC_MAX_DRIFT_MS + 9_999_999, 5);
      const bounded = hlcReceive(recvB, rogueRemote, physB, HLC_MAX_DRIFT_MS);
      assert.ok(
        bounded.wallMs <= Math.max(recvB.wallMs, physB + HLC_MAX_DRIFT_MS),
        'hlcReceive must clamp rogue future clock drift',
      );
      assert.ok(hlcCompare(bounded, recvB) > 0, 'bounded receive remains strictly monotonic');

      clockA = nextA;
      clockB = recvB;
    }

    assert.equal(hlcDecode('not-an-hlc'), null);
    assert.equal(iterations, 400);
  });

  it('Layer 3 8-entity causal merge & materialization: commutativity, associativity, idempotency (300 iterations)', () => {
    const rng = mulberry32(0xbeef_1337);
    const seenEntityTypes = new Set<SyncEntityType>();
    let iterations = 0;

    for (let i = 0; i < 300; i += 1) {
      iterations += 1;
      const setA = generateRandomEvents(rng, 10, `a${i}`);
      const setB = generateRandomEvents(rng, 10, `b${i}`);
      const setC = generateRandomEvents(rng, 8, `c${i}`);

      for (const ev of [...setA, ...setB, ...setC]) {
        seenEntityTypes.add(ev.entity_type);
      }

      // Commutativity: merge(A, B) === merge(B, A)
      const ab = mergeCausalEvents(setA, setB);
      const ba = mergeCausalEvents(setB, setA);
      assert.deepEqual(ab.merged, ba.merged);
      assert.deepEqual(materializeCausalEntities(ab.merged), materializeCausalEntities(ba.merged));

      // Associativity: merge(merge(A, B), C) === merge(A, merge(B, C))
      const ab_c = mergeCausalEvents(ab.merged, setC);
      const bc = mergeCausalEvents(setB, setC);
      const a_bc = mergeCausalEvents(setA, bc.merged);
      assert.deepEqual(ab_c.merged, a_bc.merged);
      assert.deepEqual(
        materializeCausalEntities(ab_c.merged),
        materializeCausalEntities(a_bc.merged),
      );

      // Idempotency + shuffled duplicate delivery
      const dupShuffled = shuffle(rng, [...ab_c.merged, ...setA, ...setB]);
      const idem = mergeCausalEvents(ab_c.merged, dupShuffled);
      assert.equal(idem.newly_added.length, 0);
      assert.equal(idem.duplicate_count, dupShuffled.length);
      assert.deepEqual(materializeCausalEntities(dupShuffled), materializeCausalEntities(ab_c.merged));

      // Bundle checksum determinism
      const bundle = buildSyncDeltaBundle('dev_alpha', ab_c.merged, 0);
      assert.equal(bundle.checksum, computeBundleChecksum(bundle.events));
    }

    assert.equal(iterations, 300);
    assert.equal(seenEntityTypes.size, 8, 'All 8 SyncEntityType variants must be exercised');
    for (const t of SYNC_ENTITY_TYPES) {
      assert.ok(seenEntityTypes.has(t), `Missing entity type coverage: ${t}`);
    }
  });

  it('Layer 2 JSON Canvas v1.0: lossless whiteboard roundtrip, vault canvas I/O, and malformed rejection (250 iterations)', () => {
    const rng = mulberry32(0xca05_2026);
    let iterations = 0;

    for (let i = 0; i < 250; i += 1) {
      iterations += 1;
      const board = generateRandomWhiteboard(rng, i);
      const canvas = whiteboardToJsonCanvas(board);
      const check = validateJsonCanvas(canvas);
      assert.equal(check.ok, true, `Generated canvas must be valid: ${check.errors.join('; ')}`);

      const restored = jsonCanvasToWhiteboard(canvas, board.board.id);
      assert.deepEqual(restored, board, 'WhiteboardDetail -> JSON Canvas -> WhiteboardDetail must be lossless');
    }
    assert.equal(iterations, 250);

    // External Obsidian-style JSON Canvas v1.0 import (no lectio extension metadata)
    const externalCanvas = {
      nodes: [
        { id: 'grp_1', type: 'group', x: 0, y: 0, width: 600, height: 400, label: 'Cluster', color: '5' },
        { id: 'txt_1', type: 'text', x: 20, y: 20, width: 220, height: 120, text: 'Hello Canvas' },
        { id: 'lnk_1', type: 'link', x: 280, y: 20, width: 220, height: 120, url: 'https://example.com/spec' },
        { id: 'fil_1', type: 'file', x: 20, y: 180, width: 220, height: 120, file: 'notes/atomic.md' },
      ],
      edges: [
        { id: 'e_1', fromNode: 'txt_1', toNode: 'lnk_1', fromSide: 'right', toSide: 'left', label: 'cites', color: '4' },
      ],
    };
    assert.equal(validateJsonCanvas(externalCanvas).ok, true);
    const imported = jsonCanvasToWhiteboard(externalCanvas, 'wbd_ext');
    assert.equal(imported.board.id, 'wbd_ext');
    assert.equal(imported.sections.length, 1);
    assert.equal(imported.items.length, 3);
    assert.equal(imported.edges.length, 1);

    // Vault Whiteboards/*.canvas file roundtrip
    const tmpVault = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-canvas-'));
    try {
      const sampleBoard = generateRandomWhiteboard(rng, 999);
      const wbDir = path.join(tmpVault, 'Whiteboards');
      fs.mkdirSync(wbDir, { recursive: true });
      const canvasFile = path.join(wbDir, 'Architecture.canvas');
      fs.writeFileSync(canvasFile, formatWhiteboardCanvasContent(sampleBoard), 'utf8');
      const found = walkVaultCanvasFiles(tmpVault);
      assert.deepEqual(found, ['Whiteboards/Architecture.canvas']);
      const parsed = parseWhiteboardCanvasContent(fs.readFileSync(canvasFile, 'utf8'));
      assert.deepEqual(parsed, sampleBoard);
    } finally {
      fs.rmSync(tmpVault, { recursive: true, force: true });
    }

    // Malformed canvas inputs must be rejected
    const malformedCases: unknown[] = [
      null,
      [],
      {},
      { nodes: 'not-an-array' },
      { nodes: [{ id: 'a', type: 'unknown', x: 0, y: 0, width: 10, height: 10 }], edges: [] },
      { nodes: [{ id: 'a', type: 'text', x: 0, y: 0, width: -10, height: 10, text: 'x' }], edges: [] },
      { nodes: [{ id: 'a', type: 'link', x: 0, y: 0, width: 10, height: 10, url: 'javascript:alert(1)' }], edges: [] },
      { nodes: [{ id: 'a', type: 'file', x: 0, y: 0, width: 10, height: 10, file: '../secret.db' }], edges: [] },
      {
        nodes: [{ id: 'a', type: 'text', x: 0, y: 0, width: 10, height: 10, text: 'x' }],
        edges: [{ id: 'e1', fromNode: 'a', toNode: 'missing' }],
      },
    ];
    assert.ok(malformedCases.length > 0);
    for (const bad of malformedCases) {
      assert.equal(validateJsonCanvas(bad).ok, false);
      assert.throws(() => jsonCanvasToWhiteboard(bad));
    }
  });

  it('Layer 4 CAS media pointers & descriptors: security boundary verification (150 iterations)', () => {
    const rng = mulberry32(0xc450_9999);
    let iterations = 0;

    for (let i = 0; i < 150; i += 1) {
      iterations += 1;
      const hash = randomHex(rng, 64);
      assert.equal(isValidSha256Hex(hash), true);
      const uri = formatCasUri(hash);
      assert.equal(isCasUri(uri), true);
      const parsed = parseCasUri(uri);
      assert.deepEqual(parsed, { algorithm: 'sha256', hash, uri });

      const desc = buildCasMediaDescriptor({
        sha256: hash,
        mime_type: i % 2 === 0 ? 'image/webp' : 'application/pdf',
        byte_size: randInt(rng, 1, 10_000_000),
        external_url: `https://r2.example.com/objects/${hash}`,
        filename: `asset_${i}.webp`,
      });
      assert.equal(desc.pointer, uri);
      assert.equal(desc.sha256, hash);
    }
    assert.equal(iterations, 150);

    const validHash = 'a'.repeat(64);
    const badUris = [
      '',
      `cas://sha256/${'A'.repeat(64)}`, // uppercase hex rejected
      `cas://sha256/${'a'.repeat(63)}`, // short hex rejected
      `cas://sha256/${'a'.repeat(65)}`, // long hex rejected
      `cas://sha256/${validHash}/../etc/passwd`, // path traversal rejected
      'cas://sha256/../../secret',
      'javascript:alert(1)',
      'file:///etc/passwd',
      'data:image/png;base64,AAAA',
      `cas://sha256/${validHash}\0`,
      ` https://example.com/${validHash}`,
    ];
    assert.ok(badUris.length > 0);
    for (const bad of badUris) {
      assert.equal(parseCasUri(bad), null, `Bad CAS URI must be rejected: ${bad}`);
      assert.equal(isCasUri(bad), false);
    }

    assert.throws(() =>
      buildCasMediaDescriptor({ sha256: validHash, mime_type: 'text/html', byte_size: 12 }),
    );
    assert.throws(() =>
      buildCasMediaDescriptor({
        sha256: validHash,
        mime_type: 'image/png',
        byte_size: 12,
        external_url: 'javascript:alert(1)',
      }),
    );
    assert.throws(() =>
      buildCasMediaDescriptor({
        sha256: validHash,
        mime_type: 'image/png',
        byte_size: -1,
      }),
    );
    assert.throws(() =>
      buildCasMediaDescriptor({
        sha256: validHash,
        mime_type: 'image/png',
        byte_size: 12,
        filename: '../escape.png',
      }),
    );
  });

  it('Local-first browser store (snapshot + outbox + OPFS guard) and bounded offline HTTP timeout', async () => {
    await clearLocalVault();
    assert.equal(getLocalVaultBackend(), 'memory');
    assert.equal(await loadWorkspaceSnapshot(), null);

    const saved = await saveWorkspaceSnapshot({
      saved_at: 1_700_000_000_000,
      topics: [{ id: 'top_1', title: 'Local-First' }],
      cards: [{ id: 'crd_1', front: 'Q', back: 'A' }],
      notes: [{ id: 'not_1', title: 'Atomic' }],
      whiteboards: [{ id: 'wbd_1', title: 'Map' }],
      outliner_blocks: [{ id: 'blk_1', text: 'Node' }],
    });
    const loaded = await loadWorkspaceSnapshot();
    assert.deepEqual(loaded, saved);

    // Outbox ordering + ack
    const m2 = await enqueueMutation({
      entity_type: 'whiteboard',
      entity_id: 'wbd_1',
      op: 'upsert',
      payload: { title: 'Updated' },
      hlc_ts: 2000,
      hlc_logical: 1,
    });
    const m1 = await enqueueMutation({
      entity_type: 'block',
      entity_id: 'blk_1',
      op: 'upsert',
      payload: { text: 'Edited' },
      hlc_ts: 1000,
      hlc_logical: 0,
    });
    const pending = await listPendingMutations();
    assert.equal(pending.length, 2);
    assert.equal(pending[0]!.id, m1.id);
    assert.equal(pending[1]!.id, m2.id);

    assert.equal(await ackMutation(m1.id), true);
    assert.equal(await ackMutation('nonexistent'), false);
    const remaining = await listPendingMutations();
    assert.equal(remaining.length, 1);
    assert.equal(remaining[0]!.id, m2.id);

    // OPFS graceful degradation when navigator.storage.getDirectory is unavailable
    const opfsRes = await exportSnapshotToOpfs(saved);
    assert.equal(opfsRes.ok, false);
    assert.equal(await readSnapshotFromOpfs(), null);
    assert.equal((await exportSnapshotToOpfs(saved, '../escape.json')).ok, false);

    await clearLocalVault();
    assert.equal(await loadWorkspaceSnapshot(), null);
    assert.equal((await listPendingMutations()).length, 0);

    // Bounded AbortController timeout & offline-degraded error normalization in src/api/http.ts
    assert.equal(DEFAULT_REQUEST_TIMEOUT_MS, 12_000);
    const originalFetch = globalThis.fetch;
    try {
      // 1. Hanging request must abort within custom bounded timeoutMs
      globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason ?? new Error('aborted'));
          });
        })) as typeof fetch;

      let timeoutErr: unknown = null;
      const t0 = Date.now();
      try {
        await request('/api/test-hang', { method: 'POST', timeoutMs: 35 });
      } catch (err) {
        timeoutErr = err;
      }
      const elapsed = Date.now() - t0;
      assert.ok(elapsed < 1000, `Bounded timeout must not hang (elapsed=${elapsed}ms)`);
      assert.ok(timeoutErr instanceof ApiHttpError);
      assert.equal(isOfflineDegradedError(timeoutErr), true);
      assert.equal(timeoutErr.code, 'OFFLINE_TIMEOUT');
      assert.equal(timeoutErr.status, 408);

      // 2. Network error must normalize to OFFLINE_NETWORK
      globalThis.fetch = (() => Promise.reject(new TypeError('Failed to fetch'))) as typeof fetch;
      let netErr: unknown = null;
      try {
        await request('/api/test-offline', { method: 'POST', timeoutMs: 100 });
      } catch (err) {
        netErr = err;
      }
      assert.ok(netErr instanceof ApiHttpError);
      assert.equal(isOfflineDegradedError(netErr), true);
      assert.equal(netErr.code, 'OFFLINE_NETWORK');
      assert.equal(netErr.status, 0);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it('Layer 2 & Media URL security hardening: traversal, schemes, untrusted lectio metadata, credentials', () => {
    const unsafeFilePaths = [
      '/etc/passwd', '//evil.example/x', 'C:/Windows/win.ini', 'c:secret.txt',
      'javascript:alert(1)', 'data:text/html,<script>alert(1)</script>', 'file:///etc/passwd', 'vbscript:msgbox(1)',
      '%2e%2e/secret', '%2E%2E/secret', '%252e%252e/secret', 'notes/a%2fb.md', 'notes/a%5cb.md',
      './secret.md', 'notes/./secret.md', 'notes//secret.md', 'notes/a.md\r\n', 'notes/\ta.md', 'notes/a\0b.md',
    ];
    assert.ok(unsafeFilePaths.length > 0);
    for (const badPath of unsafeFilePaths) {
      const fileDoc = { nodes: [{ id: 'f_bad', type: 'file', x: 0, y: 0, width: 100, height: 100, file: badPath }], edges: [] };
      assert.equal(validateJsonCanvas(fileDoc).ok, false, `Unsafe file path must be rejected: ${badPath}`);
      assert.throws(() => jsonCanvasToWhiteboard(fileDoc));
      const groupDoc = { nodes: [{ id: 'g_bad', type: 'group', x: 0, y: 0, width: 100, height: 100, background: badPath }], edges: [] };
      assert.equal(validateJsonCanvas(groupDoc).ok, false, `Unsafe group background must be rejected: ${badPath}`);
      assert.throws(() => jsonCanvasToWhiteboard(groupDoc));
    }

    const unsafeHttpUrls = [
      'https://user:pass@example.com/resource', 'http://admin@example.com/resource', 'https://:secret@example.com/resource',
      'https://example.com/path\r\nInjected: 1', 'https://example.com/\tpath',
      'javascript:alert(1)', 'data:text/html,<script>', 'file:///etc/passwd',
    ];
    assert.ok(unsafeHttpUrls.length > 0);
    for (const badUrl of unsafeHttpUrls) {
      const linkDoc = { nodes: [{ id: 'l_bad', type: 'link', x: 0, y: 0, width: 100, height: 100, url: badUrl }], edges: [] };
      assert.equal(validateJsonCanvas(linkDoc).ok, false, `Unsafe link URL must be rejected: ${badUrl}`);
      assert.throws(() => jsonCanvasToWhiteboard(linkDoc));
    }

    const smuggledDoc = {
      nodes: [
        { id: 'lnk_smuggle', type: 'link', x: 0, y: 0, width: 200, height: 120, url: 'https://example.com/safe-page', lectio: { kind: 'media', content: 'javascript:alert(1)', ref_id: '/etc/passwd' } },
        { id: 'fil_smuggle', type: 'file', x: 240, y: 0, width: 200, height: 120, file: 'assets/safe.png', lectio: { kind: 'media', content: 'data:text/html,<script>alert(1)</script>', ref_id: '../../etc/passwd' } },
        { id: 'sub_smuggle', type: 'file', x: 480, y: 0, width: 200, height: 120, file: 'Whiteboards/child.canvas', lectio: { kind: 'subboard', content: 'javascript:alert(2)', ref_id: '/etc/shadow' } },
      ],
      edges: [],
      lectio: {
        version: 1,
        board: { id: 'wbd_sec', title: 'Security Board', parent_id: null, viewport_x: 0, viewport_y: 0, viewport_zoom: 1, created_at: 1, updated_at: 2 },
        children: [null, 'malformed', { id: '', title: 'Missing ID' }, { id: 'wbd_no_title' }, { id: 'wbd_valid_child', title: 'Valid Child' }],
      },
    };
    assert.equal(validateJsonCanvas(smuggledDoc).ok, true);
    const sanitized = jsonCanvasToWhiteboard(smuggledDoc, 'wbd_sec');
    const byId = new Map(sanitized.items.map((item) => [item.id, item]));
    assert.equal(byId.get('lnk_smuggle')?.content, 'https://example.com/safe-page');
    assert.equal(byId.get('lnk_smuggle')?.ref_id, null);
    assert.equal(byId.get('fil_smuggle')?.content, 'assets/safe.png');
    assert.equal(byId.get('fil_smuggle')?.ref_id, 'assets/safe.png');
    assert.equal(byId.get('sub_smuggle')?.content, 'Whiteboards/child.canvas');
    assert.equal(byId.get('sub_smuggle')?.ref_id, 'Whiteboards/child.canvas');
    assert.equal(sanitized.children.length, 1);
    assert.equal(sanitized.children[0]?.id, 'wbd_valid_child');
    assert.equal(sanitized.children[0]?.title, 'Valid Child');

    const safeMediaUrls = ['/api/media/file/abc.pdf', `/api/assets/${'a'.repeat(64)}.png`, 'https://cdn.example.com/a.mp3', 'http://localhost:4318/audio/track.ogg'];
    assert.ok(safeMediaUrls.length > 0);
    for (const okUrl of safeMediaUrls) {
      assert.equal(isSafeMediaUrl(okUrl), true, `Safe media URL must be allowed: ${okUrl}`);
    }

    const unsafeMediaUrls = [
      '', '   ', '/api/assets/', '/api/media/file/', '/api/assets/../../etc/passwd', '/api/media/file/a/b',
      '/api/media/file/a%2fb', '/api/media/file/..%2fadmin', '/api/media/file/%2e%2e', '/api/media/file/%252fsecret',
      '/api/media/file/a%5cb', '/api/media/file/abc.pdf?download=1', '/api/media/file/abc.pdf#frag',
      '/api/assets/foo\\bar.png', '/api/assets/foo\nbar.png', '/api/media/file/abc\0.pdf',
      'https://user:pass@cdn.example.com/a.mp3', 'https://admin@cdn.example.com/a.mp3', 'https://cdn.example.com/a.mp3\r\n',
      'javascript:alert(1)', 'data:audio/mp3;base64,AAAA', 'file:///etc/passwd',
    ];
    assert.ok(unsafeMediaUrls.length > 0);
    for (const badMediaUrl of unsafeMediaUrls) {
      assert.equal(isSafeMediaUrl(badMediaUrl), false, `Unsafe media URL must be rejected: ${badMediaUrl}`);
    }
  });
});
