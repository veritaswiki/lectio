import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  analyzeComprehensionCoverage,
  buildProgressiveHint,
  computeCognitivePriorityScore,
  computeFluencyMultiplier,
  computeLexicalOverlap,
  computeMedianRtMs,
  disperseReviewQueue,
  evaluateSessionFlow,
  orderForCognitiveFlow,
  RT_FLUENCY_MAX_MULTIPLIER,
  RT_FLUENCY_MIN_MULTIPLIER,
  type CognitiveQueueCard,
} from '../shared/cognitiveScheduler.ts';
import { DAY_MS } from '../shared/constants.ts';
import type { CardRow } from '../server/db/rows.ts';
import {
  createFsrsEngine,
  evaluateFsrsReview,
  predictFsrsCard,
} from '../server/scheduler/fsrsAdapter.ts';
import { SymbioteStore } from '../server/store.ts';

function makeCardRow(overrides: Partial<CardRow> = {}): CardRow {
  const createdAt = 1_700_000_000_000;
  return {
    id: 'crd_sim_1',
    numeric_id: 1,
    topic_id: 'top_1',
    extract_id: 'ext_1',
    note_id: null,
    numeric_note_id: 1001,
    numeric_deck_id: 10,
    kind: 'cloze',
    cloze_index: 1,
    sync_key: null,
    front: 'Working memory holds {{c1::active externalism}} representations.',
    back: 'active externalism',
    context_breadcrumb: null,
    block_uid: null,
    vocab_word_id: null,
    state: 2,
    due_at: createdAt + 5 * DAY_MS,
    stability: 5.0,
    difficulty: 5.0,
    reps: 3,
    lapses: 0,
    learning_steps: 0,
    scheduled_days: 5,
    last_review_at: createdAt,
    suspended: 0,
    snoozed_until: 0,
    created_at: createdAt - 10 * DAY_MS,
    ...overrides,
  };
}

/** Deterministic Mulberry32 PRNG for reproducible cognitive memory benchmarks. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('Pillar 4: ACT-R x Bjork RT-Fluency Stability Calibration', () => {
  it('enforces strict [0.88, 1.12] bounds, band labels, and invalid-RT identity', () => {
    const ratings = [1, 2, 3, 4] as const;
    const durations = [
      null,
      undefined,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      -500,
      0,
      299,
      300,
      900,
      1800,
      3500,
      6200,
      14000,
      120000,
      180000,
    ];
    const medians = [null, undefined, 200, 300, 3200, 5000, 120000, 200000];

    for (const rating of ratings) {
      for (const dur of durations) {
        for (const med of medians) {
          const res = computeFluencyMultiplier(dur, med, rating);
          assert.ok(Number.isFinite(res.multiplier), 'multiplier must be finite');
          assert.ok(
            res.multiplier >= RT_FLUENCY_MIN_MULTIPLIER &&
              res.multiplier <= RT_FLUENCY_MAX_MULTIPLIER,
            `multiplier ${res.multiplier} out of [0.88, 1.12]`,
          );
          if (rating === 1) {
            assert.equal(res.multiplier, 1.0, 'Again (lapse) must never be modulated');
          }
          if (rating === 2) {
            assert.ok(res.multiplier <= 1.0 && res.multiplier >= 0.92, 'Hard must stay in [0.92, 1.0]');
          }
        }
      }
    }

    assert.equal(computeFluencyMultiplier(1200, 4000, 3).band, 'fluent');
    assert.equal(computeFluencyMultiplier(4000, 4000, 3).band, 'normal');
    assert.equal(computeFluencyMultiplier(8000, 4000, 3).band, 'effortful');
  });

  it('is monotonically non-increasing across rtRatio and hits exact calibrated endpoints', () => {
    const median = 4000;
    const sampleRts = [1000, 1400, 1800, 2400, 3100, 3200, 4000, 6200, 6400, 8000, 10000, 12000, 20000];

    for (const rating of [3, 4] as const) {
      let prev = Number.POSITIVE_INFINITY;
      for (const rt of sampleRts) {
        const cur = computeFluencyMultiplier(rt, median, rating).multiplier;
        assert.ok(cur <= prev + 1e-9, `Expected monotonic decrease at rt=${rt}: ${cur} > ${prev}`);
        prev = cur;
      }

      const ultraFast = computeFluencyMultiplier(1200, median, rating); // ratio 0.30 -> clamped 0.35
      assert.equal(ultraFast.rtRatio, 0.35);
      assert.equal(ultraFast.multiplier, 1.12);

      const normal = computeFluencyMultiplier(median, median, rating);
      assert.equal(normal.multiplier, 1.0);

      const ultraSlow = computeFluencyMultiplier(15000, median, rating); // ratio 3.75 -> clamped 3.0
      assert.equal(ultraSlow.rtRatio, 3.0);
      assert.equal(ultraSlow.multiplier, 0.88);
    }

    const hardSlow = computeFluencyMultiplier(15000, median, 2);
    assert.equal(hardSlow.multiplier, 0.92);
    const hardFast = computeFluencyMultiplier(1200, median, 2);
    assert.equal(hardFast.multiplier, 1.0);
  });

  it('computeMedianRtMs enforces cold-start minSamples and ignores invalid outliers', () => {
    assert.equal(computeMedianRtMs([1000, 2000, 3000, 4000], 5), null);
    assert.equal(computeMedianRtMs([100, 250, 999999, 1000, 2000, 3000, 4000, 5000], 5), 3000);
    assert.equal(computeMedianRtMs([1000, 2000, 4000, 6000], 4), 3000);
  });

  it('matches Python engine/model.py apply_rt_fluency_calibration bit-for-bit', () => {
    const cases: Array<[number, number | null, number | null, 1 | 2 | 3 | 4]> = [
      [10.0, 1200, 4000, 3],
      [10.0, 2200, 4000, 4],
      [10.0, 4000, 4000, 3],
      [10.0, 8200, 4000, 3],
      [10.0, 15000, 4000, 2],
      [10.0, 1200, 4000, 2],
      [10.0, 1200, 4000, 1],
      [10.0, null, 4000, 3],
      [10.0, 100, 4000, 3],
    ];

    const script = [
      'import json, math, sys',
      'from engine.model import apply_rt_fluency_calibration',
      'cases = json.loads(sys.argv[1])',
      'out = [apply_rt_fluency_calibration(s, d, m, r) for s, d, m, r in cases]',
      'assert apply_rt_fluency_calibration(0.0, 1200, 4000, 3) == 0.01',
      'assert apply_rt_fluency_calibration(5.0, True, 4000, 3) == 5.0',
      'try:',
      '    apply_rt_fluency_calibration(float("nan"), 1200, 4000, 3)',
      '    raise AssertionError("expected ValueError on NaN")',
      'except ValueError:',
      '    pass',
      'print(json.dumps(out))',
    ].join('\n');

    const raw = execFileSync('python3', ['-c', script, JSON.stringify(cases)], {
      encoding: 'utf8',
    }).trim();
    const pyResults = JSON.parse(raw) as number[];

    cases.forEach(([stability, dur, med, rating], i) => {
      const tsMult = computeFluencyMultiplier(dur, med, rating).multiplier;
      const expected = Number(Math.max(0.01, stability * tsMult).toFixed(8));
      assert.ok(
        Math.abs(pyResults[i]! - expected) < 1e-6,
        `TS/Python drift on case ${i}: py=${pyResults[i]} vs ts=${expected}`,
      );
    });
  });

  it('fsrsAdapter remains deterministic without medianRtMs and calibrates stability with medianRtMs', () => {
    const engine = createFsrsEngine(0.9);
    const row = makeCardRow({ stability: 6.0, difficulty: 5.0, reps: 3, scheduled_days: 6 });
    const now = row.last_review_at! + 6 * DAY_MS;

    const baselineA = evaluateFsrsReview(engine, row, 3, now);
    const baselineB = evaluateFsrsReview(engine, row, 3, now);
    assert.equal(baselineA.card.stability, baselineB.card.stability);
    assert.equal(baselineA.card.scheduled_days, baselineB.card.scheduled_days);

    const fluent = evaluateFsrsReview(engine, row, 3, now, 1300, 4000);
    const effortful = evaluateFsrsReview(engine, row, 3, now, 10500, 4000);
    const lapse = evaluateFsrsReview(engine, row, 1, now, 1300, 4000);
    const lapseBase = evaluateFsrsReview(engine, row, 1, now);

    assert.ok(fluent.card.stability > baselineA.card.stability, 'fluent Good must increase stability');
    assert.ok(
      fluent.card.scheduled_days >= baselineA.card.scheduled_days,
      'fluent Good must not shorten interval',
    );
    assert.ok(
      effortful.card.stability < baselineA.card.stability,
      'effortful Good must dampen stability',
    );
    assert.ok(
      effortful.card.scheduled_days <= baselineA.card.scheduled_days,
      'effortful Good must not lengthen interval',
    );
    assert.equal(lapse.card.stability, lapseBase.card.stability, 'Again must ignore fluency');
  });
});

describe('Pillar 4: Anti-Interference Dispersion & Cognitive Flow Queue', () => {
  it('eliminates back-to-back extract and topic sibling collisions while preserving all cards', () => {
    const cards: CognitiveQueueCard[] = [];
    for (let t = 0; t < 4; t++) {
      for (let s = 0; s < 4; s++) {
        cards.push({
          id: `c_t${t}_s${s}`,
          topic_id: `topic_${t}`,
          extract_id: `extract_${t}`,
          front: `Unique question for domain ${t} aspect ${s}`,
          back: `answer_${t}_${s}`,
          reps: 2,
          rwkv_recall: 0.82 - s * 0.01,
        });
      }
    }

    const dispersed = disperseReviewQueue(cards, { minGap: 3, windowSize: 24 });
    assert.equal(dispersed.length, cards.length);
    assert.deepEqual(
      new Set(dispersed.map((c) => c.id)),
      new Set(cards.map((c) => c.id)),
      'must be an exact permutation',
    );

    let extractCollisions = 0;
    let topicCollisions = 0;
    for (let i = 1; i < dispersed.length; i++) {
      if (dispersed[i]!.extract_id === dispersed[i - 1]!.extract_id) extractCollisions += 1;
      if (dispersed[i]!.topic_id === dispersed[i - 1]!.topic_id) topicCollisions += 1;
    }
    assert.equal(extractCollisions, 0, 'zero back-to-back extract sibling collisions');
    assert.equal(topicCollisions, 0, 'zero back-to-back topic collisions');
  });

  it('detects lexical/bigram confusable pairs and separates them in queue order', () => {
    const pairA: CognitiveQueueCard = {
      id: 'lex_1',
      topic_id: 't1',
      front: 'Cold weather can {{c1::affect}} your mood.',
      back: 'affect',
    };
    const pairB: CognitiveQueueCard = {
      id: 'lex_2',
      topic_id: 't2',
      front: 'The medicine produced a calming {{c1::effect}}.',
      back: 'effect',
    };
    const cjkA: CognitiveQueueCard = {
      id: 'cjk_1',
      topic_id: 't3',
      front: '工作记忆容量',
      back: '工作记忆容量有限',
    };
    const cjkB: CognitiveQueueCard = {
      id: 'cjk_2',
      topic_id: 't4',
      front: '工作记忆广度',
      back: '工作记忆广度有限',
    };
    const unrelated: CognitiveQueueCard = {
      id: 'u_1',
      topic_id: 't5',
      front: 'Photosynthesis converts photons into glucose.',
      back: 'chloroplast',
    };
    const unrelated2: CognitiveQueueCard = {
      id: 'u_2',
      topic_id: 't6',
      front: 'Constitutional separation of federal powers.',
      back: 'judiciary',
    };

    assert.ok(computeLexicalOverlap(pairA, pairB) >= 0.35, 'affect vs effect must trigger overlap');
    assert.ok(computeLexicalOverlap(cjkA, cjkB) >= 0.35, 'CJK confusable pair must trigger overlap');
    assert.ok(computeLexicalOverlap(pairA, unrelated) < 0.15, 'unrelated cards must have low overlap');

    const queue = disperseReviewQueue([pairA, pairB, cjkA, cjkB, unrelated, unrelated2]);
    const idxAffect = queue.findIndex((c) => c.id === 'lex_1');
    const idxEffect = queue.findIndex((c) => c.id === 'lex_2');
    assert.ok(Math.abs(idxAffect - idxEffect) >= 2, 'confusable affect/effect must be separated');
  });

  it('orderForCognitiveFlow opens with warm-ups in [0.85, 0.95] and prioritizes Bjork desirable difficulty', () => {
    const now = 1_700_000_000_000;
    const scoreDesirable = computeCognitivePriorityScore(
      { id: 'd', front: 'q', reps: 3, rwkv_recall: 0.85, stability: 10 },
      { targetRetention: 0.9, nowMs: now },
    );
    const scoreOverRetained = computeCognitivePriorityScore(
      { id: 's', front: 'q', reps: 3, rwkv_recall: 0.98, stability: 10 },
      { targetRetention: 0.9, nowMs: now },
    );
    assert.ok(scoreDesirable > scoreOverRetained, 'Bjork sweet spot must outrank over-retained cards');

    const mixed: CognitiveQueueCard[] = [
      { id: 'lapse_1', topic_id: 't1', front: 'Deep lapse alpha', reps: 4, rwkv_recall: 0.22 },
      { id: 'stable_1', topic_id: 't2', front: 'Saturated beta', reps: 5, rwkv_recall: 0.99 },
      { id: 'warm_1', topic_id: 't3', front: 'Warmup gamma', reps: 3, rwkv_recall: 0.9 },
      { id: 'warm_2', topic_id: 't4', front: 'Warmup delta', reps: 3, rwkv_recall: 0.88 },
      { id: 'dd_1', topic_id: 't5', front: 'Desirable epsilon', reps: 3, rwkv_recall: 0.83 },
      { id: 'dd_2', topic_id: 't6', front: 'Desirable zeta', reps: 3, rwkv_recall: 0.81 },
    ];

    const ordered = orderForCognitiveFlow(mixed, { targetRetention: 0.9, nowMs: now });
    assert.equal(ordered.length, mixed.length);
    const firstTwoIds = new Set([ordered[0]!.id, ordered[1]!.id]);
    assert.ok(
      firstTwoIds.has('warm_1') && firstTwoIds.has('warm_2'),
      'session must open with up to 2 distinct warm-up cards in [0.85, 0.95]',
    );
    assert.ok(
      ordered.findIndex((c) => c.id === 'dd_1') < ordered.findIndex((c) => c.id === 'stable_1'),
      'desirable difficulty card must appear before saturated card',
    );

    // Performance check: 500 realistic cards dispersed cleanly in O(N * W)
    const domainVocabulary = [
      'hippocampus', 'neuroplasticity', 'epistemology', 'thermodynamics', 'cryptography',
      'photosynthesis', 'jurisprudence', 'microeconomics', 'astronomy', 'linguistics',
      'immunology', 'architecture', 'topography', 'electrochemistry', 'sociology',
      'cybernetics', 'historiography', 'biochemistry', 'phonology', 'cartography',
      'oceanography', 'metaphysics', 'semiotics', 'cytology', 'acoustics',
    ];
    const largePool: CognitiveQueueCard[] = Array.from({ length: 500 }, (_, i) => {
      const d = domainVocabulary[Math.floor(i / 20)]!;
      return {
        id: `perf_${i}`,
        topic_id: `t_${Math.floor(i / 20)}`,
        extract_id: `e_${Math.floor(i / 4)}`,
        front: `${d} mechanism_${i} empirical_${i % 17}`,
        back: `${d}_${i}`,
        reps: 2,
        rwkv_recall: 0.7 + ((i % 25) / 100),
      };
    });
    const t0 = performance.now();
    const out500 = orderForCognitiveFlow(largePool, { targetRetention: 0.9, nowMs: now });
    const elapsedMs = performance.now() - t0;
    assert.equal(out500.length, 500);
    assert.ok(elapsedMs < 500, `500-card dispersion should run <500ms even under parallel test load, took ${elapsedMs.toFixed(2)}ms`);
  });
});

describe('Pillar 4: Krashen/Nation i+1 Coverage, Progressive Hints & Session Flow', () => {
  it('classifies all four i+1 coverage bands accurately and ranks topUnseen by leverage', () => {
    // 50 lexical tokens (excluding stopwords, brand words, numbers, and 1-2 char noise)
    const vocabWords = Array.from({ length: 50 }, (_, i) => `lexeme${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`);
    const text = `The Lectio symbiote 2026 api ui in of ${vocabWords.join(' ')} https://lectio.wiki/test`;

    const buildMap = (knownCount: number) => {
      const map = new Map<string, string>();
      for (let i = 0; i < knownCount; i++) map.set(vocabWords[i]!, 'known');
      return map;
    };

    const comfort = analyzeComprehensionCoverage(text, buildMap(49)); // 98%
    assert.equal(comfort.totalTokens, 50);
    assert.equal(comfort.coveragePct, 98);
    assert.equal(comfort.band, 'comfort');

    const optimal = analyzeComprehensionCoverage(text, buildMap(47)); // 94%
    assert.equal(optimal.coveragePct, 94);
    assert.equal(optimal.band, 'optimal-i1');

    const stretch = analyzeComprehensionCoverage(text, buildMap(43)); // 86%
    assert.equal(stretch.coveragePct, 86);
    assert.equal(stretch.band, 'stretch');

    const intensive = analyzeComprehensionCoverage(text, buildMap(35)); // 70%
    assert.equal(intensive.coveragePct, 70);
    assert.equal(intensive.band, 'intensive');

    // Verify topUnseen ranking formula: count * (1 + Math.min(len, 12) / 24)
    const sample = 'ephemeral ephemeral ephemeral consolidation consolidation cat';
    const cov = analyzeComprehensionCoverage(sample, { cat: 'ignored' });
    assert.equal(cov.knownCount, 1, 'ignored word counts as comprehended');
    assert.equal(cov.topUnseen.length, 2);
    assert.equal(cov.topUnseen[0]!.word, 'ephemeral');
    assert.equal(
      cov.topUnseen[0]!.score,
      Number((3 * (1 + Math.min('ephemeral'.length, 12) / 24)).toFixed(4)),
    );
    assert.equal(cov.topUnseen[1]!.word, 'consolidation');
    assert.equal(
      cov.topUnseen[1]!.score,
      Number((2 * (1 + Math.min('consolidation'.length, 12) / 24)).toFixed(4)),
    );

    const empty = analyzeComprehensionCoverage('', {});
    assert.equal(empty.totalTokens, 0);
    assert.equal(empty.topUnseen.length, 0);

    // Case-insensitive Record lookup, learning tracking, Markdown stripping, and top-20 cap
    const manyWords = Array.from({ length: 30 }, (_, i) => `unfamiliarword${String.fromCharCode(97 + (i % 26))}${i >= 26 ? 'z' : ''}`);
    const mdText = `**Ephemeral** [scaffolding](https://example.com) {{c1::plasticity}} ${manyWords.join(' ')}`;
    const mdCov = analyzeComprehensionCoverage(mdText, {
      Ephemeral: 'known',
      scaffolding: 'learning',
    });
    assert.equal(mdCov.knownCount, 1);
    assert.equal(mdCov.learningCount, 1);
    assert.equal(mdCov.unseenCount, 31);
    assert.equal(mdCov.topUnseen.length, 20, 'topUnseen must be capped at 20 items');
  });

  it('builds progressive English and CJK hints without ever leaking the full answer', () => {
    const enL1 = buildProgressiveHint('active externalism', null, 1);
    assert.equal(enL1.level, 1);
    assert.equal(enL1.text, 'a _ _ _ _ _  e _ _ _ _ _ _ _ _ _ m (2 词)');

    const enL2 = buildProgressiveHint(
      'active externalism',
      'Clark and Chalmers proposed active externalism to describe how the environment drives cognition.',
      2,
    );
    assert.equal(enL2.level, 2);
    assert.ok(enL2.text.includes('a c t _ _ _'), 'Level 2 reveals half of first word');
    assert.ok(enL2.text.includes('____'), 'Level 2 masks answer inside context sentence');
    assert.ok(
      !enL2.text.toLowerCase().includes('active externalism'),
      'Level 2 must never leak the target answer',
    );

    const zhL1 = buildProgressiveHint('工作记忆容量有限', null, 1);
    assert.equal(zhL1.level, 1);
    assert.equal(zhL1.text, '工 _ _ _ _ _ _ 限（8 字）');

    const zhL2 = buildProgressiveHint(
      '工作记忆容量有限',
      '认知心理学研究表明工作记忆容量有限，因此组块化至关重要。',
      2,
    );
    assert.equal(zhL2.level, 2);
    assert.ok(zhL2.text.includes('工 作 记 _ _ _ _ 限'), 'CJK Level 2 progressively reveals half');
    assert.ok(zhL2.text.includes('____'), 'CJK Level 2 masks answer inside context');
    assert.ok(!zhL2.text.includes('工作记忆容量有限'), 'CJK Level 2 must never leak answer');

    // Edge cases: cloze-wrapped, hyphenated, empty, short CJK, redundant context, long context truncation
    const clozeHint = buildProgressiveHint('{{c1::well-being}}', 'well-being', 2);
    assert.ok(!clozeHint.text.includes('语境'), 'redundant context equal to answer is omitted');
    assert.ok(!clozeHint.text.toLowerCase().includes('well-being'));

    const longCtx = `${'A'.repeat(70)} ephemeral ${'B'.repeat(70)}`;
    const truncHint = buildProgressiveHint('ephemeral', longCtx, 2);
    assert.ok(truncHint.text.includes('…'), 'long context must truncate with ellipsis');
    assert.ok(!truncHint.text.toLowerCase().includes('ephemeral'));

    assert.equal(buildProgressiveHint('', null, 1).level, 1);
    assert.equal(buildProgressiveHint('记忆', null, 1).text, '记 _（2 字）');
    assert.equal(buildProgressiveHint('海马体', null, 2).text, '海 _ 体');
  });

  it('evaluateSessionFlow stays quiet in healthy/short sessions and flags genuine fatigue calmly', () => {
    assert.equal(evaluateSessionFlow([]).fatigued, false);
    const shortWarmup = [
      { rating: 1, durationMs: 8000 },
      { rating: 1, durationMs: 9000 },
      { rating: 3, durationMs: 4000 },
    ];
    assert.equal(evaluateSessionFlow(shortWarmup, 3500).fatigued, false);
    assert.equal(evaluateSessionFlow(shortWarmup, 3500).suggestion, null);

    const healthy = Array.from({ length: 16 }, () => ({ rating: 3, durationMs: 3600 }));
    const healthySig = evaluateSessionFlow(healthy, 3500);
    assert.equal(healthySig.fatigued, false);
    assert.equal(healthySig.rollingAccuracy, 1);
    assert.equal(healthySig.suggestion, null);

    const fatigued = [
      { rating: 3, durationMs: 3000 },
      { rating: 3, durationMs: 3200 },
      { rating: 3, durationMs: 3100 },
      { rating: 3, durationMs: 3400 },
      { rating: 2, durationMs: 5600 },
      { rating: 1, durationMs: 6500 },
      { rating: 2, durationMs: 6200 },
      { rating: 1, durationMs: 7100 },
      { rating: 3, durationMs: 5900 },
      { rating: 1, durationMs: 6800 },
    ];
    const fatiguedSig = evaluateSessionFlow(fatigued, 3200);
    assert.equal(fatiguedSig.fatigued, true);
    assert.ok(fatiguedSig.rollingAccuracy < 0.72);
    assert.ok(fatiguedSig.rtRatio >= 1.35);
    assert.ok(fatiguedSig.suggestion && fatiguedSig.suggestion.length > 0);

    // Self-calibrating baseline when baselineRtMs is omitted
    const selfCalibrated = evaluateSessionFlow(fatigued, null);
    assert.equal(selfCalibrated.fatigued, true);
    assert.ok(selfCalibrated.rtRatio >= 1.5);

    // Acute 3-lapse streak triggers calm nudge after >= 8 reviews
    const streak = [
      ...Array.from({ length: 6 }, () => ({ rating: 3, durationMs: 3200 })),
      { rating: 1, durationMs: 4000 },
      { rating: 1, durationMs: 4200 },
      { rating: 1, durationMs: 4500 },
    ];
    assert.equal(evaluateSessionFlow(streak, 3200).fatigued, true);
  });
});

describe('Pillar 4: Live Store Integration (RT-Fluency + Dispersed Stream)', () => {
  it('applies rolling median RT calibration on live FSRS-6 reviews and disperses stream_queue siblings', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-cog-live-'));
    const store = new SymbioteStore(dir);
    try {
      await store.init();
      await store.switchEngine('fsrs-6');

      const topicA = store.createTopic({ title: '认知主题 A', body: '正文 A', priority: 80 });
      const topicB = store.createTopic({ title: '认知主题 B', body: '正文 B', priority: 80 });

      // Seed 6 baseline reviews (~4000ms) to establish personal median RT
      for (let i = 0; i < 6; i++) {
        const created = await store.createCard({
          topic_id: i % 2 === 0 ? topicA.id : topicB.id,
          kind: 'qa',
          front: `基线问题 ${i}`,
          back: `基线答案 ${i}`,
        });
        await store.submitReview({
          card_id: created.cards[0]!.id,
          rating: 3,
          duration_ms: 4000,
        });
      }

      // Create two identical cards, graduate both to Review state cleanly, then compare fast vs slow Good
      const fastCard = (
        await store.createCard({ topic_id: topicA.id, kind: 'qa', front: '流畅检索卡？', back: 'fluency' })
      ).cards[0]!;
      const slowCard = (
        await store.createCard({ topic_id: topicB.id, kind: 'qa', front: '吃力检索卡？', back: 'effort' })
      ).cards[0]!;

      const rFast = await store.submitReview({ card_id: fastCard.id, rating: 4, duration_ms: 1200 });
      const rSlow = await store.submitReview({ card_id: slowCard.id, rating: 4, duration_ms: 11000 });

      assert.ok(
        (rFast.reviewed_card.stability ?? 0) > (rSlow.reviewed_card.stability ?? 0),
        `expected fast fluent stability (${rFast.reviewed_card.stability}) > slow effortful stability (${rSlow.reviewed_card.stability})`,
      );

      // Verify undo after RT-Fluency calibrated review restores exact pre-review state
      const undone = await store.undoReview();
      assert.equal(undone.undone_card_id, slowCard.id);
      const afterUndo = (await store.listCardsWithLiveRecall()).find((c) => c.id === slowCard.id)!;
      assert.equal(afterUndo.reps, 0);
      assert.equal(afterUndo.stability, null);

      // Verify sibling dispersion in live stream_queue across multi-cloze extracts
      const topicC = store.createTopic({ title: '分散主题 C', body: '正文 C', priority: 90 });
      const topicD = store.createTopic({ title: '分散主题 D', body: '正文 D', priority: 90 });
      await store.createExtract({
        topic_id: topicC.id,
        text: '{{c1::甲概念}} 与 {{c2::乙概念}} 与 {{c3::丙概念}} 构成认知三元组',
        block_index: 0,
      });
      await store.createExtract({
        topic_id: topicD.id,
        text: '{{c1::丁概念}} 与 {{c2::戊概念}} 与 {{c3::己概念}} 构成记忆三元组',
        block_index: 0,
      });

      const stream = await store.getStreamPayload({ targetRetention: 0.95, includeUnseen: true });
      const cdCards = stream.stream_queue.filter(
        (c) => c.topic_id === topicC.id || c.topic_id === topicD.id,
      );
      assert.equal(cdCards.length, 6);
      let adjSameExtract = 0;
      for (let i = 1; i < cdCards.length; i++) {
        if (cdCards[i]!.extract_id && cdCards[i]!.extract_id === cdCards[i - 1]!.extract_id) {
          adjSameExtract += 1;
        }
      }
      assert.equal(adjSameExtract, 0, 'live stream_queue must separate same-extract siblings');
    } finally {
      await store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('Pillar 4: 500-Card x 60-Day Comparative Cognitive Memory Benchmark', () => {
  interface SimCard {
    row: CardRow;
    trueStability: number;
    trueDifficulty: number;
    /** Intrinsic learner affinity: < 1 means faster/easier than generic FSRS prior; > 1 means harder/slower. */
    affinityFactor: number;
    lastTrueReviewDay: number;
  }

  interface BenchmarkMetrics {
    totalReviews: number;
    totalReviewMinutes: number;
    lapses: number;
    lapseRatePct: number;
    siblingExtractCollisions: number;
    siblingExtractCollisionRatePct: number;
    siblingTopicCollisionRatePct: number;
    meanDay60TrueRetentionPct: number;
    retainedCardsAtDay60: number;
    retainedPerReviewMinute: number;
  }

  function trueRetrievability(elapsedDays: number, trueStability: number): number {
    if (elapsedDays <= 0) return 1;
    // FSRS power-law forgetting curve: R(t, S) = (1 + (19/81) * t / S)^(-0.5)
    return Math.pow(1 + (19 / 81) * (elapsedDays / Math.max(0.1, trueStability)), -0.5);
  }

  function runSimulation(
    mode: 'naive-fsrs6' | 'lectio-cognitive',
    profile: { seed: number; baseRtMs: number; dailyCap: number },
  ): BenchmarkMetrics {
    const rand = mulberry32(profile.seed);
    const engine = createFsrsEngine(0.9);
    const NUM_CARDS = 500;
    const NUM_DAYS = 60;
    const DAILY_REVIEW_CAP = profile.dailyCap;
    const BASE_EPOCH = 1_700_000_000_000;

    // 25 topics x 5 extracts/topic x 4 sibling cards/extract = 500 cards
    const cards: SimCard[] = [];
    for (let i = 0; i < NUM_CARDS; i++) {
      const topicIdx = Math.floor(i / 20);
      const extractIdx = Math.floor(i / 4);
      const sibIdx = i % 4;
      const affinityFactor = 0.65 + rand() * 0.75; // 0.65 (fluent) .. 1.40 (effortful)
      const trueDifficulty = 3.0 + rand() * 5.0;
      const initDayOffset = Math.floor(i / 25); // Staggered initial encoding over first 20 days

      const row = makeCardRow({
        id: `sim_${i}`,
        numeric_id: i + 1,
        topic_id: `topic_${topicIdx}`,
        extract_id: `extract_${extractIdx}`,
        numeric_note_id: 1000 + extractIdx,
        front: `Topic ${topicIdx} concept cluster ${extractIdx} facet ${sibIdx}`,
        back: `concept_${extractIdx}_${sibIdx}`,
        state: 2,
        reps: 1,
        lapses: 0,
        stability: 2.5,
        difficulty: 5.0,
        scheduled_days: 2,
        last_review_at: BASE_EPOCH + initDayOffset * DAY_MS,
        due_at: BASE_EPOCH + (initDayOffset + 2) * DAY_MS,
        created_at: BASE_EPOCH + initDayOffset * DAY_MS,
      });

      cards.push({
        row,
        // True personal stability diverges from generic FSRS prior by affinityFactor
        trueStability: 2.5 / affinityFactor,
        trueDifficulty,
        affinityFactor,
        lastTrueReviewDay: initDayOffset,
      });
    }

    const recentDurations: number[] = [];
    let totalReviews = 0;
    let totalDurationMs = 0;
    let lapses = 0;
    let extractCollisions = 0;
    let topicCollisions = 0;
    let adjacentPairs = 0;

    for (let day = 1; day <= NUM_DAYS; day++) {
      const nowMs = BASE_EPOCH + day * DAY_MS;

      // Identify cards due today (R_fsrs < 0.90 or due_at <= nowMs)
      const dueEntries: Array<{ sim: SimCard; queueCard: CognitiveQueueCard }> = [];
      for (const sim of cards) {
        if (sim.lastTrueReviewDay > day) continue;
        const rEst = predictFsrsCard(engine, sim.row, nowMs) ?? 0.5;
        if (sim.row.due_at <= nowMs || rEst < 0.9) {
          dueEntries.push({
            sim,
            queueCard: {
              id: sim.row.id,
              topic_id: sim.row.topic_id,
              extract_id: sim.row.extract_id,
              numeric_note_id: sim.row.numeric_note_id,
              front: sim.row.front,
              back: sim.row.back,
              reps: sim.row.reps,
              lapses: sim.row.lapses,
              stability: sim.row.stability,
              due_at: sim.row.due_at,
              created_at: sim.row.created_at,
              fsrs_retrievability: rEst,
            },
          });
        }
      }

      if (dueEntries.length === 0) continue;

      let ordered: SimCard[];
      if (mode === 'naive-fsrs6') {
        // Naive SRS due-date ordering preserves clustered sibling creation order on tied due dates
        dueEntries.sort(
          (a, b) => a.sim.row.due_at - b.sim.row.due_at || a.sim.row.numeric_id - b.sim.row.numeric_id,
        );
        ordered = dueEntries.slice(0, DAILY_REVIEW_CAP).map((e) => e.sim);
      } else {
        const byId = new Map(dueEntries.map((e) => [e.sim.row.id, e.sim]));
        const flowQueue = orderForCognitiveFlow(
          dueEntries.map((e) => e.queueCard),
          { targetRetention: 0.9, nowMs, minGap: 3, windowSize: 24 },
        );
        ordered = flowQueue.slice(0, DAILY_REVIEW_CAP).map((q) => byId.get(q.id)!);
      }

      const dayHistory: SimCard[] = [];
      for (const sim of ordered) {
        const prev1 = dayHistory[dayHistory.length - 1];
        const prev2 = dayHistory[dayHistory.length - 2];

        if (prev1) {
          adjacentPairs += 1;
          if (prev1.row.extract_id === sim.row.extract_id) extractCollisions += 1;
          if (prev1.row.topic_id === sim.row.topic_id) topicCollisions += 1;
        }

        const siblingSpoiled = Boolean(
          (prev1 && prev1.row.extract_id === sim.row.extract_id) ||
            (prev2 && prev2.row.extract_id === sim.row.extract_id),
        );
        const topicInterfered = Boolean(prev1 && prev1.row.topic_id === sim.row.topic_id);

        const elapsed = Math.max(0.25, day - sim.lastTrueReviewDay);
        const rTrue = trueRetrievability(elapsed, sim.trueStability);

        // Sibling priming briefly inflates immediate cueing (+0.07) while weakening storage gain
        const apparentR = Math.min(0.99, rTrue + (siblingSpoiled ? 0.07 : 0));
        const roll = rand();
        let rating: 1 | 2 | 3 | 4;
        if (roll > apparentR) {
          rating = 1;
          lapses += 1;
        } else if (rTrue < 0.72) {
          rating = 2;
        } else if (rTrue > 0.92 && sim.affinityFactor < 0.85) {
          rating = 4;
        } else {
          rating = 3;
        }

        // ACT-R latency model: faster for high activation + fluent affinity, slower on struggle/interference
        const baseLatency = profile.baseRtMs * sim.affinityFactor;
        const activationFactor = Math.exp(1.25 * (0.85 - rTrue));
        const interferenceFactor = topicInterfered ? 1.18 : 1.0;
        const jitter = 0.9 + rand() * 0.2;
        const durationMs = Math.round(
          Math.min(18_000, Math.max(900, baseLatency * activationFactor * interferenceFactor * jitter)),
        );

        const medianRtMs = mode === 'lectio-cognitive' ? computeMedianRtMs(recentDurations, 5) : null;
        const outcome =
          mode === 'lectio-cognitive'
            ? evaluateFsrsReview(engine, sim.row, rating, nowMs, durationMs, medianRtMs)
            : evaluateFsrsReview(engine, sim.row, rating, nowMs);

        // Update scheduler state
        sim.row = {
          ...sim.row,
          state: outcome.card.state,
          due_at: outcome.card.due.getTime(),
          stability: outcome.card.stability,
          difficulty: outcome.card.difficulty,
          reps: outcome.card.reps,
          lapses: outcome.card.lapses,
          learning_steps: outcome.card.learning_steps,
          scheduled_days: outcome.card.scheduled_days,
          last_review_at: nowMs,
        };

        // Update ground-truth human memory trace (Bjork desirable difficulty + sibling spoiling penalty)
        if (rating === 1) {
          sim.trueStability = Math.max(0.8, sim.trueStability * 0.42);
        } else {
          const desirableGain = 1.0 + 1.35 * Math.exp(-Math.pow((rTrue - 0.84) / 0.16, 2));
          const difficultyDamp = 1.0 - (sim.trueDifficulty - 3.0) * 0.04;
          const spoilingPenalty = siblingSpoiled ? 0.78 : topicInterfered ? 0.92 : 1.0;
          const growth = Math.max(1.12, desirableGain * difficultyDamp * spoilingPenalty / Math.sqrt(sim.affinityFactor));
          sim.trueStability = Math.min(365, sim.trueStability * growth);
        }

        sim.lastTrueReviewDay = day;
        recentDurations.push(durationMs);
        if (recentDurations.length > 80) recentDurations.shift();
        totalReviews += 1;
        totalDurationMs += durationMs;
        dayHistory.push(sim);
      }
    }

    const totalReviewMinutes = totalDurationMs / 60_000;
    let sumTrueRetention = 0;
    for (const sim of cards) {
      const elapsedAtEnd = Math.max(0, NUM_DAYS - sim.lastTrueReviewDay);
      sumTrueRetention += trueRetrievability(elapsedAtEnd, sim.trueStability);
    }

    return {
      totalReviews,
      totalReviewMinutes: Number(totalReviewMinutes.toFixed(2)),
      lapses,
      lapseRatePct: Number(((lapses / Math.max(1, totalReviews)) * 100).toFixed(2)),
      siblingExtractCollisions: extractCollisions,
      siblingExtractCollisionRatePct: Number(
        ((extractCollisions / Math.max(1, adjacentPairs)) * 100).toFixed(2),
      ),
      siblingTopicCollisionRatePct: Number(
        ((topicCollisions / Math.max(1, adjacentPairs)) * 100).toFixed(2),
      ),
      meanDay60TrueRetentionPct: Number(((sumTrueRetention / NUM_CARDS) * 100).toFixed(2)),
      retainedCardsAtDay60: Number(sumTrueRetention.toFixed(2)),
      retainedPerReviewMinute: Number((sumTrueRetention / Math.max(0.01, totalReviewMinutes)).toFixed(3)),
    };
  }

  it('Lectio Cognitive Engine beats Naive Due-Order FSRS-6 across 3 synthetic learner archetypes (500 cards x 60 days each)', () => {
    const learners = [
      { name: 'balanced', seed: 20261204, baseRtMs: 3600, dailyCap: 55 },
      { name: 'fast-fluent', seed: 20261205, baseRtMs: 2600, dailyCap: 65 },
      { name: 'deep-crammer', seed: 20261206, baseRtMs: 4800, dailyCap: 45 },
    ];

    let naiveCollSum = 0;
    let lectioCollSum = 0;
    let naiveTopicCollSum = 0;
    let lectioTopicCollSum = 0;
    let naiveEffSum = 0;
    let lectioEffSum = 0;
    let naiveRetSum = 0;
    let lectioRetSum = 0;

    for (const learner of learners) {
      const naive = runSimulation('naive-fsrs6', learner);
      const lectio = runSimulation('lectio-cognitive', learner);

      console.log(`[Benchmark ${learner.name}] Naive  :`, JSON.stringify(naive));
      console.log(`[Benchmark ${learner.name}] Lectio :`, JSON.stringify(lectio));

      naiveCollSum += naive.siblingExtractCollisionRatePct;
      lectioCollSum += lectio.siblingExtractCollisionRatePct;
      naiveTopicCollSum += naive.siblingTopicCollisionRatePct;
      lectioTopicCollSum += lectio.siblingTopicCollisionRatePct;
      naiveEffSum += naive.retainedPerReviewMinute;
      lectioEffSum += lectio.retainedPerReviewMinute;
      naiveRetSum += naive.meanDay60TrueRetentionPct;
      lectioRetSum += lectio.meanDay60TrueRetentionPct;

      assert.ok(
        lectio.siblingExtractCollisionRatePct < naive.siblingExtractCollisionRatePct * 0.25,
        `[${learner.name}] Expected >75% drop in extract sibling collisions: lectio=${lectio.siblingExtractCollisionRatePct}% vs naive=${naive.siblingExtractCollisionRatePct}%`,
      );
      assert.ok(
        lectio.siblingTopicCollisionRatePct < naive.siblingTopicCollisionRatePct * 0.4,
        `[${learner.name}] Expected >60% drop in topic collisions: lectio=${lectio.siblingTopicCollisionRatePct}% vs naive=${naive.siblingTopicCollisionRatePct}%`,
      );
      assert.ok(
        lectio.retainedPerReviewMinute > naive.retainedPerReviewMinute,
        `[${learner.name}] Expected higher retained knowledge per review minute: lectio=${lectio.retainedPerReviewMinute} vs naive=${naive.retainedPerReviewMinute}`,
      );
      assert.ok(
        lectio.meanDay60TrueRetentionPct > naive.meanDay60TrueRetentionPct,
        `[${learner.name}] Expected higher Day-60 true retention: lectio=${lectio.meanDay60TrueRetentionPct}% vs naive=${naive.meanDay60TrueRetentionPct}%`,
      );
    }

    const n = learners.length;
    console.log(
      '[Benchmark Multi-User Mean]',
      JSON.stringify({
        extractCollisionPct: {
          naive: Number((naiveCollSum / n).toFixed(2)),
          lectio: Number((lectioCollSum / n).toFixed(2)),
        },
        topicCollisionPct: {
          naive: Number((naiveTopicCollSum / n).toFixed(2)),
          lectio: Number((lectioTopicCollSum / n).toFixed(2)),
        },
        day60TrueRetentionPct: {
          naive: Number((naiveRetSum / n).toFixed(2)),
          lectio: Number((lectioRetSum / n).toFixed(2)),
        },
        retainedPerReviewMin: {
          naive: Number((naiveEffSum / n).toFixed(3)),
          lectio: Number((lectioEffSum / n).toFixed(3)),
        },
      }),
    );
  });
});


describe('Wave 3C boundary invariants: extreme intervals, non-finite defense, and stable sorting', () => {
  it('computeFluencyMultiplier defends zero, negative, NaN, Infinity, and out-of-range RTs across all ratings', () => {
    const badInputs: Array<number | null | undefined> = [
      0,
      -1,
      -999999,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      null,
      undefined,
      10,
      999_999_999,
    ];
    for (const rating of [1, 2, 3, 4] as const) {
      for (const dur of badInputs) {
        const res = computeFluencyMultiplier(dur, 4000, rating);
        assert.ok(Number.isFinite(res.multiplier), `multiplier must be finite for dur=${String(dur)}`);
        assert.ok(Number.isFinite(res.rtRatio), `rtRatio must be finite for dur=${String(dur)}`);
        assert.ok(res.multiplier >= 0.88 && res.multiplier <= 1.12);
        if (rating === 1) {
          assert.equal(res.multiplier, 1.0);
        }
      }
      for (const med of badInputs) {
        const res = computeFluencyMultiplier(3000, med, rating);
        assert.ok(Number.isFinite(res.multiplier));
        assert.equal(res.multiplier, 1.0);
        assert.equal(res.band, 'normal');
      }
    }
  });

  it('computeCognitivePriorityScore stays finite under extreme intervals and non-finite card fields', () => {
    const now = 1_750_000_000_000;
    const extremeCards: CognitiveQueueCard[] = [
      {
        id: 'extreme-past',
        front: 'Ancient overdue card',
        due_at: -1e15,
        rwkv_recall: -5,
        fsrs_retrievability: -2,
        stability: -10,
        lapses: 10_000,
        reps: 0,
      },
      {
        id: 'extreme-future',
        front: 'Far future card',
        due_at: 1e16,
        rwkv_recall: 2.5,
        fsrs_retrievability: 2.5,
        stability: 1e9,
        lapses: -10,
        reps: -5,
      },
      {
        id: 'nan-fields',
        front: 'NaN card',
        due_at: Number.NaN,
        rwkv_recall: Number.NaN,
        fsrs_retrievability: Number.POSITIVE_INFINITY,
        stability: Number.NaN,
        lapses: Number.POSITIVE_INFINITY,
        reps: Number.NEGATIVE_INFINITY,
      },
    ];
    const scores = extremeCards.map((c) => computeCognitivePriorityScore(c, { nowMs: Number.NaN, targetRetention: Number.NaN, topicPriority: Number.POSITIVE_INFINITY }));
    for (const sc of scores) {
      assert.ok(Number.isFinite(sc), `expected finite score, got ${sc}`);
    }
    const overdueSeen: CognitiveQueueCard = {
      id: 'overdue-seen',
      front: 'Seen overdue card',
      due_at: now - 30 * 86_400_000,
      rwkv_recall: 0.72,
      lapses: 2,
      reps: 4,
    };
    const futureSeen: CognitiveQueueCard = {
      id: 'future-seen',
      front: 'Seen far-future card',
      due_at: now + 365 * 86_400_000,
      rwkv_recall: 0.99,
      lapses: 0,
      reps: 4,
    };
    const pastScore = computeCognitivePriorityScore(overdueSeen, { nowMs: now });
    const futureScore = computeCognitivePriorityScore(futureSeen, { nowMs: now });
    assert.ok(pastScore > futureScore, `overdue seen card (${pastScore}) should outrank far-future seen card (${futureScore})`);
  });

  it('disperseReviewQueue and orderForCognitiveFlow preserve deterministic tie order and exact permutations under degenerate options', () => {
    const tiedCards: CognitiveQueueCard[] = Array.from({ length: 12 }, (_, i) => ({
      id: `tie-${String(i).padStart(2, '0')}`,
      topic_id: `topic-${i}`,
      extract_id: `ext-${i}`,
      front: `Unique concept alpha${i} beta${i}`,
      due_at: 1_750_000_000_000,
      rwkv_recall: 0.85,
      lapses: 0,
      reps: 3,
    }));

    const badOpts = {
      windowSize: Number.NaN,
      lexicalThreshold: -5,
      maxLookahead: Number.POSITIVE_INFINITY,
      nowMs: Number.NaN,
      warmupCount: -2,
    };

    const d1 = disperseReviewQueue(tiedCards, badOpts);
    const d2 = disperseReviewQueue(tiedCards, badOpts);
    assert.deepEqual(
      d1.map((c) => c.id),
      d2.map((c) => c.id),
      'disperseReviewQueue must be deterministic across repeated calls',
    );
    assert.deepEqual(
      [...d1.map((c) => c.id)].sort(),
      [...tiedCards.map((c) => c.id)].sort(),
      'disperseReviewQueue must preserve exact card permutation',
    );

    const f1 = orderForCognitiveFlow(tiedCards, badOpts);
    const f2 = orderForCognitiveFlow(tiedCards, badOpts);
    assert.deepEqual(
      f1.map((c) => c.id),
      f2.map((c) => c.id),
      'orderForCognitiveFlow must be deterministic across repeated calls',
    );
    assert.deepEqual(
      [...f1.map((c) => c.id)].sort(),
      [...tiedCards.map((c) => c.id)].sort(),
      'orderForCognitiveFlow must preserve exact card permutation',
    );

    assert.deepEqual(disperseReviewQueue([]), []);
    assert.deepEqual(orderForCognitiveFlow([tiedCards[0]!]), [tiedCards[0]!]);
  });

  it('analyzeComprehensionCoverage handles empty/URL-only text and maintains Map vs Record parity', () => {
    const emptyRes = analyzeComprehensionCoverage('   https://lectio.wiki/docs   ---   ', {});
    assert.equal(emptyRes.totalTokens, 0);
    assert.equal(emptyRes.coveragePct, 0);
    assert.equal(emptyRes.band, 'intensive');
    assert.deepEqual(emptyRes.topUnseen, []);

    const sample = 'Epistemology and metacognition strengthen retrieval fluency during deliberate practice.';
    const asRecord = analyzeComprehensionCoverage(sample, {
      Epistemology: 'known',
      METACOGNITION: 'learning',
    });
    const asMap = analyzeComprehensionCoverage(
      sample,
      new Map([
        ['epistemology', 'known'],
        ['metacognition', 'learning'],
      ]),
    );
    assert.deepEqual(asRecord, asMap);
    assert.ok(asRecord.coveragePct >= 0 && asRecord.coveragePct <= 100);
  });
});
