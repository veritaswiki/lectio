import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildOcclusionCardPayloads } from '../shared/occlusion.ts';
import type { Card, CardRatingPreview, Topic } from '../shared/types.ts';
import {
  buildCardMoveTitle,
  buildInsightCards,
  buildOcclusionStage,
  buildResetCardSnapshot,
  buildSessionTelemetry,
  buildTopicLookups,
  cardRecall,
  computeCardIntervalChoices,
  computeScopedTopics,
  computeTopicTopPercent,
  filterNeuralScopeCards,
  formatBinaryBadHint,
  formatBinaryGoodHint,
  formatClozeMaskText,
  formatFinalDrillToast,
  formatGradeModeToast,
  formatMixModeToast,
  formatTopicPreviewText,
  getCardBackLabel,
  getClozeRenderSegments,
  moveSkippedCardsToBack,
  moveSkippedTopicsToBack,
  RATING_LABELS,
  RATINGS,
  resolveNonDefaultModePill,
  tokenizeInlineRich,
} from '../src/features/memory/reviewUtils.ts';

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 'c1',
    numeric_id: 1,
    topic_id: 't1',
    note_id: null,
    kind: 'cloze',
    front: 'Question {{c1::Answer}}',
    back: 'Answer',
    cloze_index: 1,
    state: 2,
    reps: 4,
    lapses: 1,
    stability: 12,
    difficulty: 5,
    due_at: 1000,
    last_review_at: 500,
    snoozed_until: 0,
    suspended: 0,
    fsrs_retrievability: 0.85,
    rwkv_recall: 0.91,
    rwkv_interval_days: 14,
    created_at: 100,
    updated_at: 500,
    ...overrides,
  } as Card;
}

function makeTopic(id: string, parent_id: string | null, priority = 50, title = `Topic ${id}`): Topic {
  return { id, parent_id, priority, title } as Topic;
}

describe('reviewUtils hardening', () => {
  it('derives RATING_LABELS consistently from RATINGS', () => {
    for (const r of RATINGS) assert.equal(RATING_LABELS[r.rating], r.label);
  });

  it('tokenizes inline rich syntax including audio, math, wikilinks, code, and bold', () => {
    const tokens = tokenizeInlineRich(
      'See `code`, **bold**, $x^2 + 1$, [audio:clip.mp3#t=12.5,10], [[Note#Sec|Alias]], and [[Plain]].',
    );
    assert.deepEqual(tokens, [
      { kind: 'text', value: 'See ' },
      { kind: 'code', value: 'code' },
      { kind: 'text', value: ', ' },
      { kind: 'bold', value: 'bold' },
      { kind: 'text', value: ', ' },
      { kind: 'math', tex: 'x^2 + 1' },
      { kind: 'text', value: ', ' },
      { kind: 'audio', url: 'clip.mp3', startSec: 12.5, endSec: 12.5 },
      { kind: 'text', value: ', ' },
      { kind: 'wikilink', label: 'Alias' },
      { kind: 'text', value: ', and ' },
      { kind: 'wikilink', label: 'Plain' },
      { kind: 'text', value: '.' },
    ]);
    assert.deepEqual(tokenizeInlineRich(''), []);
  });

  it('builds occlusion stage for hidden and revealed modes using compiled payload', () => {
    assert.equal(buildOcclusionStage('not occlusion', false), null);
    const compiled = buildOcclusionCardPayloads({
      imageUrl: '/api/assets/diagram.png',
      mode: 'hide_all_guess_one',
      masks: [
        { id: 'm1', x: 0.1, y: 0.25, w: 0.3, h: 0.2, label: 'Target' },
        { id: 'm2', x: 0.5, y: 0.5, w: 0.2, h: 0.2, label: 'Other' },
      ],
    });
    const front = compiled[0]!.front;
    const hidden = buildOcclusionStage(front, false);
    assert.ok(hidden);
    assert.equal(hidden.masks[0]?.leftPct, '10%');
    assert.equal(hidden.masks[0]?.displayText, '?');
    assert.equal(hidden.masks[1]?.hidden, true);
    assert.equal(hidden.masks[1]?.displayText, '');

    const revealed = buildOcclusionStage(front, true);
    assert.ok(revealed);
    assert.equal(revealed.masks[0]?.hidden, false);
    assert.equal(revealed.masks[0]?.displayText, 'Target');
    assert.equal(revealed.masks[1]?.displayText, 'Other');
  });

  it('handles cyclic topic graphs in computeScopedTopics without infinite loops', () => {
    const topics = [makeTopic('a', 'b'), makeTopic('b', 'a'), makeTopic('c', 'a'), makeTopic('d', null)];
    assert.deepEqual(computeScopedTopics(topics, 'a').map((t) => t.id).sort(), ['a', 'b', 'c']);
    assert.equal(computeScopedTopics(topics, '').length, 4);
  });

  it('clamps computeTopicTopPercent across extreme and non-finite priorities', () => {
    assert.equal(computeTopicTopPercent(0), 100);
    assert.equal(computeTopicTopPercent(100), 0);
    assert.equal(computeTopicTopPercent(-50), 100);
    assert.equal(computeTopicTopPercent(250), 0);
    assert.equal(computeTopicTopPercent(Number.NaN), 0);
    assert.equal(computeTopicTopPercent(Number.POSITIVE_INFINITY), 0);
  });

  it('partitions skipped cards and topics stably without mutating input', () => {
    const cards = [makeCard({ id: 'c1' }), makeCard({ id: 'c2' }), makeCard({ id: 'c3' })];
    assert.deepEqual(moveSkippedCardsToBack(cards, ['c1']).map((c) => c.id), ['c2', 'c3', 'c1']);
    assert.strictEqual(moveSkippedCardsToBack(cards, []), cards);

    const stream = [{ kind: 'topic', id: 't1' }, { kind: 'card', id: 't1' }, { kind: 'topic', id: 't2' }];
    assert.deepEqual(moveSkippedTopicsToBack(stream, ['t1']), [
      { kind: 'card', id: 't1' },
      { kind: 'topic', id: 't2' },
      { kind: 'topic', id: 't1' },
    ]);
  });

  it('strips markdown formatting cleanly in formatTopicPreviewText', () => {
    const raw = '# Title\n\n> Quote with **bold** and `code`\n\n![img](x.png)[link](https://example.com) [[Wiki|Shown]] [[Bare]]\n\n\n\nTail';
    const out = formatTopicPreviewText(raw);
    assert.ok(!out.includes('![img]') && !out.includes('**') && !out.includes('`') && !out.includes('\n\n\n'));
    assert.ok(out.includes('link') && out.includes('Shown') && out.includes('Bare'));
  });

  it('guards telemetry, binary hints, mode pills, and card utilities', () => {
    const emptyTel = buildSessionTelemetry({
      totalRemaining: 5, urgentCount: 2, unseenCount: 1, stableCount: 2,
      sessionReviewed: 0, sessionPassed: 0, sessionTotalMs: 0, todayReviewsCompleted: 3,
      engineMode: 'rwkv', liveLatencyMs: 4, drillRemaining: 0,
    });
    assert.equal(emptyTel.sessionPassRatePct, null);
    assert.equal(emptyTel.sessionAvgSec, null);
    assert.equal(emptyTel.todayTotalCount, 3);

    const activeTel = buildSessionTelemetry({
      totalRemaining: 1, urgentCount: 0, unseenCount: 0, stableCount: 1,
      sessionReviewed: 4, sessionPassed: 10, sessionTotalMs: 10000, todayReviewsCompleted: 2,
      engineMode: 'fsrs-6', liveLatencyMs: 2, drillRemaining: 0,
    });
    assert.equal(activeTel.sessionPassRatePct, 100);
    assert.equal(activeTel.sessionAvgSec, '2.5');
    assert.equal(activeTel.todayTotalCount, 4);

    assert.equal(cardRecall(makeCard(), 'fsrs-6'), 0.85);
    assert.equal(cardRecall(makeCard(), 'rwkv'), 0.91);
    assert.equal(formatClozeMaskText('hint'), '[… hint]');
    assert.equal(formatClozeMaskText(), '[…]');
    assert.ok(getClozeRenderSegments('A {{c1::B}}', 1).length > 0);
    assert.equal(getCardBackLabel('vocab'), '语境释义');
    assert.equal(getCardBackLabel('qa'), '参考答案');

    const preview = { options: { 1: { scheduled_days: 1 }, 3: { scheduled_days: 7 } } } as unknown as CardRatingPreview;
    assert.equal(formatBinaryBadHint('final_drill', preview), '留在错题重练');
    assert.ok(formatBinaryBadHint('stream', preview).includes('进巩固'));
    assert.equal(formatBinaryGoodHint('final_drill', preview), '达标出列');
    assert.equal(formatBinaryGoodHint('stream', null), '推进间隔');

    const noop = () => {};
    assert.equal(resolveNonDefaultModePill({ drillMode: 'final_drill', drillCount: 3, isCustomCardScope: false, streamMixMode: 'cards', cardsPerTopic: 3, onClearDrill: noop, onClearMix: noop })?.tone, 'is-drill');
    assert.equal(resolveNonDefaultModePill({ drillMode: 'random_test', drillCount: 0, reviewScopeKind: 'random_branch', isCustomCardScope: false, streamMixMode: 'cards', cardsPerTopic: 3, onClearDrill: noop, onClearMix: noop }), null);
    assert.equal(resolveNonDefaultModePill({ drillMode: 'stream', drillCount: 0, isCustomCardScope: false, streamMixMode: 'mixed', cardsPerTopic: 5, onClearDrill: noop, onClearMix: noop })?.label, '混合流 5:1');
    assert.equal(resolveNonDefaultModePill({ drillMode: 'stream', drillCount: 0, isCustomCardScope: false, streamMixMode: 'topics', cardsPerTopic: 5, onClearDrill: noop, onClearMix: noop })?.label, '纯阅读');

    const card = makeCard({ front: '', numeric_id: 42 });
    assert.equal(buildCardMoveTitle(card), '卡片 #42');
    assert.equal(buildResetCardSnapshot(card).state, 0);
    assert.equal(buildTopicLookups([makeTopic('t1', null, 80, 'Alpha')]).priorityById.get('t1'), 80);
    assert.equal(buildInsightCards(undefined, [makeCard({ id: 'c2' })], makeCard({ id: 'c1' })).length, 2);
    assert.deepEqual(
      filterNeuralScopeCards([makeCard({ id: 'late', due_at: 300 }), makeCard({ id: 'early', due_at: 100 }), makeCard({ id: 'susp', suspended: 1, due_at: 50 })], 't1').map((c) => c.id),
      ['early', 'late'],
    );
    assert.ok(computeCardIntervalChoices(makeCard(), null, preview, 0.9).length > 0);
    assert.deepEqual(computeCardIntervalChoices(null, null, null, 0.9), []);
    assert.ok(formatFinalDrillToast({ graduated: true, nextQueue: [], shouldCheck20Rules: false, attempts: 1 }).includes('全部通关'));
    assert.ok(formatFinalDrillToast({ graduated: false, nextQueue: [], shouldCheck20Rules: true, attempts: 3 }).includes('20 条原则'));
    assert.ok(formatGradeModeToast('binary').includes('二档'));
    assert.ok(formatMixModeToast('mixed', 3).includes('3:1'));
  });
});
