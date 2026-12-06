import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  computeCognitivePriorityScore,
  computeFluencyMultiplier,
  disperseReviewQueue,
  orderForCognitiveFlow,
  type CognitiveQueueCard,
} from '../shared/cognitiveScheduler.ts';
import {
  clozeToPlain,
  extractWikiLinks,
  normalizeClozeSyntax,
  parseClozeCards,
} from '../shared/parser.ts';
import { SymbioteStore } from '../server/store.ts';

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('Wave 4: deterministic multi-seed fuzzing on cognitiveScheduler & parser', () => {
  it('cognitiveScheduler preserves exact permutations and finite bounds across 50 PRNG seeds x 30 cards', () => {
    const now = 1_760_000_000_000;
    const words = ['epistemology', 'retrieval', 'memory', 'stability', 'fluency', 'spacing', 'cortex', 'synapse'];

    for (let seed = 1; seed <= 50; seed++) {
      const rand = mulberry32(seed * 7919);
      const cards: CognitiveQueueCard[] = Array.from({ length: 30 }, (_, idx) => {
        const w1 = words[Math.floor(rand() * words.length)]!;
        const w2 = words[Math.floor(rand() * words.length)]!;
        return {
          id: `fuzz-s${seed}-c${idx}`,
          topic_id: `top-${Math.floor(rand() * 6)}`,
          extract_id: `ext-${Math.floor(rand() * 10)}`,
          front: `Concept ${w1} and ${w2} #${idx}`,
          due_at: now + Math.floor((rand() - 0.5) * 60 * 86_400_000),
          rwkv_recall: rand() < 0.1 ? Number.NaN : rand(),
          lapses: Math.floor(rand() * 12),
          reps: Math.floor(rand() * 20),
          stability: rand() * 120,
        };
      });

      const expectedIds = cards.map((c) => c.id).sort();
      for (const c of cards) {
        const sc = computeCognitivePriorityScore(c, { nowMs: now });
        assert.ok(Number.isFinite(sc), `non-finite score for ${c.id}`);
      }

      const d1 = disperseReviewQueue(cards, { windowSize: 4 });
      const d2 = disperseReviewQueue(cards, { windowSize: 4 });
      assert.deepEqual(d1.map((c) => c.id), d2.map((c) => c.id));
      assert.deepEqual([...d1.map((c) => c.id)].sort(), expectedIds);

      const f1 = orderForCognitiveFlow(cards, { nowMs: now });
      const f2 = orderForCognitiveFlow(cards, { nowMs: now });
      assert.deepEqual(f1.map((c) => c.id), f2.map((c) => c.id));
      assert.deepEqual([...f1.map((c) => c.id)].sort(), expectedIds);
    }
  });

  it('computeFluencyMultiplier satisfies [0.88, 1.12] and rating invariants across 500 fuzzed inputs', () => {
    const rand = mulberry32(20261206);
    for (let i = 0; i < 500; i++) {
      const dur = rand() < 0.15 ? (rand() - 0.5) * 500_000 : 300 + rand() * 119_700;
      const med = rand() < 0.15 ? (rand() - 0.5) * 500_000 : 300 + rand() * 119_700;
      const rating = (Math.floor(rand() * 4) + 1) as 1 | 2 | 3 | 4;
      const res = computeFluencyMultiplier(dur, med, rating);
      assert.ok(Number.isFinite(res.multiplier) && res.multiplier >= 0.88 && res.multiplier <= 1.12);
      assert.ok(Number.isFinite(res.rtRatio));
      if (rating === 1) assert.equal(res.multiplier, 1.0);
      if (rating === 2) assert.ok(res.multiplier <= 1.0);
    }
  });

  it('shared/parser.ts survives 200 fuzzed delimiter-heavy CJK/emoji strings without throwing', () => {
    const rand = mulberry32(424242);
    const alphabet = ['{{', '}}', '::', 'c1::', 'c2::', '[[', ']]', '#', '|', '\n', '认知', '🧠', '👩‍💻', 'alpha', ' ', '---'];
    const t0 = Date.now();
    for (let i = 0; i < 200; i++) {
      const len = 10 + Math.floor(rand() * 45);
      let s = '';
      for (let j = 0; j < len; j++) {
        s += alphabet[Math.floor(rand() * alphabet.length)]!;
      }
      const norm = normalizeClozeSyntax(s);
      const specs = parseClozeCards(norm);
      const plain = clozeToPlain(norm);
      const links = extractWikiLinks(s);
      assert.equal(typeof norm, 'string');
      assert.ok(Array.isArray(specs));
      assert.equal(typeof plain, 'string');
      assert.ok(Array.isArray(links));
    }
    assert.ok(Date.now() - t0 < 2000, '200 fuzzed parser rounds must finish well under 2s');
  });
});

describe('Wave 4: 7-chapter / 21-cloze live textbook vault roundtrip & idempotency', () => {
  it('imports 7 deterministic-ID chapters (21 clozes), stays idempotent across re-syncs, and preserves progress on in-place update', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-w4-tb-'));
    const store = new SymbioteStore(tmpDir, { allowRwkv: false });
    try {
      const readingDir = path.join(store.vaultDir, 'reading', 'w4-textbook');
      fs.mkdirSync(readingDir, { recursive: true });

      for (let ch = 1; ch <= 7; ch++) {
        const id = `w4-tb-00${ch}`;
        const md = [
          '---',
          `id: "${id}"`,
          `title: "第 ${ch} 章 · 极压验证飞轮"`,
          'tags: "wave4, textbook"',
          '---',
          '',
          `# 第 ${ch} 章 · 极压验证飞轮`,
          '',
          `原则一：{{概念${ch}A::直觉提示${ch}A}} 是核心基础。`,
          '',
          `原则二：{{概念${ch}B::直觉提示${ch}B}} 防止隐式退化。`,
          '',
          `原则三：{{概念${ch}C::直觉提示${ch}C}} 保障可验证闭环。`,
          '',
        ].join('\n');
        fs.writeFileSync(path.join(readingDir, `ch0${ch}.md`), md, 'utf-8');
      }

      // First pull sync: creates 7 topics + 21 cloze cards
      store.syncVaultNow({ pullExternal: true });
      const tbTopics1 = store.listTopics().filter((t) => t.id.startsWith('w4-tb-00'));
      assert.equal(tbTopics1.length, 7, 'expected 7 deterministic textbook chapters');

      const tbTopicIds = new Set(tbTopics1.map((t) => t.id));
      const allCards1 = await store.listCardsWithLiveRecall();
      const tbCards1 = allCards1.filter((c) => c.topic_id && tbTopicIds.has(c.topic_id));
      assert.equal(tbCards1.length, 21, 'expected exactly 21 cloze cards across 7 chapters');

      // Second pull sync: strictly idempotent (still 7 topics, 21 cards, 0 duplicates)
      store.syncVaultNow({ pullExternal: true });
      const tbTopics2 = store.listTopics().filter((t) => t.id.startsWith('w4-tb-00'));
      const tbCards2 = (await store.listCardsWithLiveRecall()).filter((c) => c.topic_id && tbTopicIds.has(c.topic_id));
      assert.equal(tbTopics2.length, 7);
      assert.equal(tbCards2.length, 21);

      // Advance reading progress on chapter 3, then edit chapter 3 on disk and re-sync
      store.updateTopic('w4-tb-003', { read_offset: 2 });
      const ch3Node = store.getVaultStatus().files.find((f) => f.entity_id === 'w4-tb-003');
      assert.ok(ch3Node, 'expected canonical vault file for w4-tb-003');
      const ch3Path = path.join(store.vaultDir, ch3Node.rel_path);
      const ch3Orig = fs.readFileSync(ch3Path, 'utf-8');
      fs.writeFileSync(ch3Path, ch3Orig + '\n补充段：{{概念3D::新增提示3D}}。\n', 'utf-8');
      // Bump mtime by 2s so vault pull reliably detects external modification
      const future = new Date(Date.now() + 2000);
      fs.utimesSync(ch3Path, future, future);

      store.syncVaultNow({ pullExternal: true });
      const ch3After = store.getTopic('w4-tb-003');
      assert.ok(ch3After, 'chapter 3 topic must remain at deterministic ID');
      assert.equal(ch3After.read_offset, 2, 'in-place textbook update must preserve read_offset');
      assert.ok(ch3After.body.includes('概念3D'), 'in-place textbook update must reflect new paragraph');
    } finally {
      await store.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
