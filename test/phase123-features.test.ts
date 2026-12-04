import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildDailyReadingSeries,
  computeAutoPostponePlan,
  computeCircadianProfile,
  computeExamSchedule,
  estimateAutoAFactor,
  estimateCefrLevel,
  filterCardsBySubset,
  filterTopicsBySubset,
} from '../shared/advancedScheduling.ts';
import {
  findActiveCueIndex,
  formatTimestamp,
  isSafeMediaUrl,
  parseTranscript,
  parseYoutubeVideoId,
  SAMPLE_SYNCED_SRT,
} from '../shared/mediaSync.ts';
import {
  buildOcclusionCardPayloads,
  isSafeOcclusionImageUrl,
  occlusionPreviewText,
  parseOcclusionPayload,
} from '../shared/occlusion.ts';
import {
  flattenVisibleOutliner,
  getZoomBreadcrumb,
  indentOutlinerNode,
  outdentOutlinerNode,
  parseMarkdownToOutliner,
  serializeOutlinerToMarkdown,
} from '../shared/outliner.ts';
import { extractPortalRefs, parseAliases, parseNoteInlineCards } from '../shared/parser.ts';
import { resolveMediaAssetPath, saveMediaAsset } from '../server/assets.ts';
import { makeCard, makeTopic, withTempDir, withTempStore } from './helpers.ts';

test('Phase 1: RemNote inline card syntax (<->, <<, >>>, ;;, hierarchical breadcrumb, portals & aliases)', () => {
  const md = [
    'aliases: 渐进阅读, IR',
    '- 记忆系统',
    '  - 间隔重复 <-> Spaced Repetition',
    '  - 长时程增强 << LTP',
    '  - 工作记忆三要素 ;;',
    '    - 中央执行系统',
    '    - 语音回路',
    '    - 视空间画板',
    '  - 多行概念卡 >>>',
    '    - 第一行定义',
    '    - 第二行补充',
    '  - ((rem_block_abc123))',
  ].join('\n');

  const specs = parseNoteInlineCards('nte_test', md);
  // <-> produces 2 cards (forward + reverse)
  const biCards = specs.filter((s) => s.front.includes('间隔重复') || s.front.includes('Spaced Repetition'));
  assert.equal(biCards.length, 2);
  assert.equal(biCards[0]!.contextBreadcrumb, '记忆系统');
  assert.equal(biCards[1]!.front, 'Spaced Repetition');
  assert.equal(biCards[1]!.back, '间隔重复');

  // << produces reverse card (back -> front)
  const revCard = specs.find((s) => s.front === 'LTP');
  assert.ok(revCard);
  assert.equal(revCard.back, '长时程增强');

  // ;; produces list card aggregating indented children
  const listCard = specs.find((s) => s.front.includes('工作记忆三要素'));
  assert.ok(listCard);
  assert.ok(listCard.back.includes('中央执行系统'));
  assert.ok(listCard.back.includes('视空间画板'));

  // >>> produces multiline card
  const multiCard = specs.find((s) => s.front.includes('多行概念卡'));
  assert.ok(multiCard);
  assert.ok(multiCard.back.includes('第一行定义'));
  assert.ok(multiCard.back.includes('第二行补充'));

  // Portal & alias extractors
  assert.deepEqual(extractPortalRefs(md), ['rem_block_abc123']);
  assert.deepEqual(parseAliases('渐进阅读, IR'), ['渐进阅读', 'IR']);
});

test('Phase 1: Image Occlusion payload compilation, parsing & URL safety', () => {
  assert.equal(isSafeOcclusionImageUrl('/api/assets/abc.png'), true);
  assert.equal(isSafeOcclusionImageUrl('https://example.com/diagram.png'), true);
  assert.equal(isSafeOcclusionImageUrl('javascript:alert(1)'), false);
  assert.equal(isSafeOcclusionImageUrl('file:///etc/passwd'), false);

  const cards = buildOcclusionCardPayloads({
    imageUrl: '/api/assets/anatomy.png',
    imageWidth: 1000,
    imageHeight: 600,
    mode: 'hide_all_guess_one',
    title: '海马体结构',
    masks: [
      { id: 'm1', x: 0.1, y: 0.2, w: 0.25, h: 0.15, label: 'CA1 区' },
      { id: 'm2', x: 0.5, y: 0.4, w: 0.2, h: 0.12, label: '齿状回 DG' },
    ],
  });

  assert.equal(cards.length, 2);
  const parsed0 = parseOcclusionPayload(cards[0]!.front);
  assert.ok(parsed0);
  assert.equal(parsed0.targetMaskId, 'm1');
  assert.equal(parsed0.masks.length, 2);
  assert.ok(cards[0]!.back.includes('海马体结构'));
  assert.ok(occlusionPreviewText(cards[0]!.front, cards[0]!.back).includes('CA1 区'));
});

test('Phase 2: Media sync SRT/VTT parser, cue binary search, YouTube ID & URL safety', () => {
  const cues = parseTranscript(SAMPLE_SYNCED_SRT);
  assert.equal(cues.length, 3);
  assert.equal(cues[0]!.startSec, 0);
  assert.ok(cues[0]!.translation?.includes('渐进阅读'));
  assert.equal(findActiveCueIndex(cues, 6.2), 1);
  assert.equal(findActiveCueIndex(cues, 15.0), 2);
  assert.equal(formatTimestamp(3665), '01:01:05');

  const bracketed = parseTranscript('[00:05] First line\n[00:14] Second line');
  assert.equal(bracketed.length, 2);
  assert.equal(bracketed[0]!.endSec, 14);

  assert.equal(parseYoutubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ'), 'dQw4w9WgXcQ');
  assert.equal(parseYoutubeVideoId('https://youtu.be/abcDEF12345'), 'abcDEF12345');
  assert.equal(parseYoutubeVideoId('https://evil.example.com/watch?v=abc'), null);

  assert.equal(isSafeMediaUrl('/api/media/file/abc.pdf'), true);
  assert.equal(isSafeMediaUrl('https://cdn.example.com/audio.mp3'), true);
  assert.equal(isSafeMediaUrl('javascript:alert(1)'), false);
});

test('Phase 2: Infinite nested outliner parse, indent/outdent, zoom breadcrumb & markdown roundtrip', () => {
  const md = '- Root A\n  - Child A1\n- Root B\n  - ((rem_target_1))';
  const nodes = parseMarkdownToOutliner('nte_123456', md);
  assert.equal(nodes.length, 4);
  assert.equal(nodes[1]!.parent_id, nodes[0]!.id);
  assert.equal(nodes[3]!.portal_target_id, 'rem_target_1');

  const indented = indentOutlinerNode(nodes, nodes[2]!.id);
  const movedB = indented.find((n) => n.id === nodes[2]!.id)!;
  assert.equal(movedB.parent_id, nodes[0]!.id);

  const outdented = outdentOutlinerNode(indented, movedB.id);
  const restoredB = outdented.find((n) => n.id === nodes[2]!.id)!;
  assert.equal(restoredB.parent_id, null);

  const zoomed = flattenVisibleOutliner(nodes, nodes[0]!.id);
  assert.equal(zoomed.length, 1);
  assert.equal(zoomed[0]!.node.text, 'Child A1');

  const crumb = getZoomBreadcrumb(nodes, nodes[1]!.id);
  assert.equal(crumb.length, 2);
  assert.equal(crumb[0]!.text, 'Root A');

  const serialized = serializeOutlinerToMarkdown(nodes);
  assert.ok(serialized.includes('  - Child A1'));
  assert.ok(serialized.includes('  - ((rem_target_1))'));
});

test('Phase 3: SuperMemo Auto-AF, Auto-Postpone, Subset Filters, Exam Schedule, Circadian & CEFR', () => {
  assert.ok(estimateAutoAFactor(300, 95) < estimateAutoAFactor(10000, 30));

  const now = Date.now();
  const dueTopics = [
    makeTopic('t1', 'High', { priority: 95, due_at: now - 1000 }),
    makeTopic('t2', 'Mid', { priority: 70, due_at: now - 1000 }),
    makeTopic('t3', 'Low', { priority: 30, due_at: now - 1000 }),
  ];
  const postponePlan = computeAutoPostponePlan(dueTopics, 1, now);
  assert.equal(postponePlan.length, 2);
  assert.equal(postponePlan[0]!.topicId, 't2');
  assert.ok(postponePlan[1]!.postponeDays >= postponePlan[0]!.postponeDays);

  const filteredTopics = filterTopicsBySubset(dueTopics, [{ field: 'priority', op: 'gte', value: 70 }], now);
  assert.equal(filteredTopics.length, 2);

  const cards = [
    makeCard('c1', 't1', { lapses: 3, reps: 5, rwkv_recall: 0.42 }),
    makeCard('c2', 't1', { lapses: 0, reps: 0, rwkv_recall: null }),
  ];
  const filteredCards = filterCardsBySubset(cards, [{ field: 'lapses', op: 'gte', value: 2 }]);
  assert.equal(filteredCards.length, 1);
  assert.equal(filteredCards[0]!.id, 'c1');

  const examProj = computeExamSchedule(
    {
      id: 'exm_1',
      title: '神经科学期末',
      exam_date_ms: now + 7 * 86_400_000,
      scope_topic_id: null,
      target_retention: 0.92,
      status: 'active',
      created_at: now,
      updated_at: now,
    },
    cards,
    now,
  );
  assert.equal(examProj.days_remaining, 7);
  assert.equal(examProj.unseen_cards, 1);
  assert.ok(examProj.recommended_daily_reviews >= 1);

  const sleepStart = new Date('2026-11-24T23:00:00').getTime();
  const wakeEnd = new Date('2026-11-25T07:00:00').getTime();
  const circadian = computeCircadianProfile(
    [{ id: 's1', sleep_start_ms: sleepStart, wake_end_ms: wakeEnd, quality: 5, note: '', created_at: now }],
    [{ reviewed_at: new Date('2026-11-25T10:00:00').getTime(), rating: 3, duration_ms: 4200 }],
  );
  assert.equal(circadian.avg_sleep_hours, 8);
  assert.equal(circadian.hourly.length, 24);
  assert.equal(circadian.recommended_plan.length, 4);

  assert.equal(estimateCefrLevel(100).level, 'A1');
  assert.equal(estimateCefrLevel(3000).level, 'B2');

  const series = buildDailyReadingSeries(
    [{ kind: 'topic_advance', value_ms: 600_000, created_at: now }],
    [now],
    14,
    now,
  );
  assert.equal(series.length, 14);
  assert.equal(series[series.length - 1]!.dwell_minutes, 10);
  assert.equal(series[series.length - 1]!.reviews_completed, 1);
});

test('Security: Media asset magic-byte sniffing & path traversal confinement', async () => {
  await withTempDir((dir) => {
    const pdfBuf = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');
    const saved = saveMediaAsset(dir, pdfBuf);
    assert.equal(saved.ext, 'pdf');
    assert.equal(saved.mime, 'application/pdf');
    assert.ok(resolveMediaAssetPath(dir, saved.name));

    // Reject spoofed executable / HTML payload
    assert.throws(() => saveMediaAsset(dir, Buffer.from('<script>alert(1)</script>')), /只接受/);

    // Reject path traversal filenames
    assert.equal(resolveMediaAssetPath(dir, '../../../etc/passwd'), null);
    assert.equal(resolveMediaAssetPath(dir, 'not-a-sha256.pdf'), null);
  });
});

test('Integration: SQLite v12 store end-to-end across all Phase 1-3 domain features', async () => {
  await withTempStore(async (store) => {
    // 1. Image Occlusion cards persisted to DB
    const topic = store.createTopic({ title: '脑解剖图谱', body: '海马体与前额叶皮层。', priority: 85 });
    const occ = await store.createOcclusionCards({
      topic_id: topic.id,
      image_url: '/api/assets/brain.png',
      mode: 'hide_all_guess_one',
      title: '大脑分区',
      masks: [
        { id: 'm1', x: 0.1, y: 0.1, w: 0.2, h: 0.2, label: '前额叶' },
        { id: 'm2', x: 0.4, y: 0.3, w: 0.2, h: 0.2, label: '海马体' },
      ],
    });
    assert.equal(occ.cards.length, 2);
    assert.equal(occ.cards[0]!.kind, 'occlusion');

    // 2. SuperMemo Batch Ops, Auto-Queue, Drill & Subset Filter
    const t2 = store.createTopic({ title: '辅助文献', body: 'x'.repeat(4000), priority: 40 });
    const batchRes = store.batchMutateTopics({ topic_ids: [topic.id, t2.id], action: 'auto_a_factor' });
    assert.equal(batchRes.affected, 2);

    const optRes = store.runAutoQueueOptimization();
    assert.ok(typeof optRes.a_factors_updated === 'number');

    const subsetTopics = await store.querySubset({
      target: 'topics',
      rules: [{ field: 'priority', op: 'gte', value: 80 }],
    });
    assert.ok(subsetTopics.count >= 1);

    const randomDrill = await store.getDrillCards('random_test', { limit: 10 });
    assert.ok(randomDrill.length >= 2);

    // 3. Media Workbench (Synced Audio + Clip spawning a Reading Topic)
    const media = store.createMediaItem({
      kind: 'audio',
      title: '精听测试',
      transcript_raw: SAMPLE_SYNCED_SRT,
    });
    assert.equal(media.cues.length, 3);
    const clipRes = store.addMediaClip(media.id, {
      title: '核心论点切片',
      start_sec: 5,
      end_sec: 15,
      note: '渐进阅读切片',
      create_topic: true,
    });
    assert.ok(clipRes.spawned_topic);
    assert.equal(clipRes.media.clips.length, 1);

    // 4. Daily Document + Outliner + Live Portal lookup + Inline Card sync
    const daily = await store.getOrCreateDailyNote('2026-11-25');
    assert.equal(daily.created, true);
    const dailyAgain = await store.getOrCreateDailyNote('2026-11-25');
    assert.equal(dailyAgain.created, false);
    assert.equal(dailyAgain.note.id, daily.note.id);

    const nodes = store.getOutlinerDoc(daily.note.id);
    assert.ok(nodes.length >= 3);
    const saveRes = await store.saveOutlinerDoc(daily.note.id, [
      ...nodes,
      {
        id: 'rem_custom_portal_src',
        doc_id: daily.note.id,
        parent_id: null,
        ord: nodes.length,
        text: '测试双向卡 <-> Bidirectional Card',
        collapsed: false,
        portal_target_id: null,
        aliases: ['双向'],
        updated_at: Date.now(),
      },
    ]);
    assert.ok(saveRes.synced_cards_count >= 2);
    const portalLookup = store.getOutlinerBlock('rem_custom_portal_src');
    assert.ok(portalLookup);
    assert.equal(portalLookup.text, '测试双向卡 <-> Bidirectional Card');

    // 5. RemNote Tag Property Tables + Batch Card Generation
    const schema = store.createTagSchema({
      tag_name: '心理学概念',
      description: '核心机制表',
      columns: [
        { key: 'def', label: '定义', type: 'text', is_card_back: true },
        { key: 'author', label: '提出者', type: 'text', is_card_back: false },
      ],
    });
    const row = store.upsertTagRow(schema.id, {
      title: '客体关系',
      values: { def: '早期依恋内化为内在表征', author: '梅兰妮·克莱因' },
    });
    assert.equal(row.title, '客体关系');
    const genRes = await store.generateCardsFromTagSchema(schema.id);
    assert.equal(genRes.created_count, 1);

    // 6. Exam Countdown Scheduler
    const exam = await store.createExamPlan({
      title: '认知科学资格考',
      exam_date_ms: Date.now() + 10 * 86_400_000,
      target_retention: 0.93,
    });
    assert.equal(exam.days_remaining, 10);

    // 7. SleepChart, Circadian Profile & Reading Activity Analytics
    const sleepStart = new Date('2026-11-24T23:30:00').getTime();
    const wakeEnd = new Date('2026-11-25T07:30:00').getTime();
    store.createSleepLog({ sleep_start_ms: sleepStart, wake_end_ms: wakeEnd, quality: 5, note: '深睡' });
    const circadian = store.getCircadianProfile();
    assert.equal(circadian.avg_sleep_hours, 8);

    const activity = store.getReadingActivityAnalytics(14);
    assert.equal(activity.days.length, 14);
    assert.equal(activity.cefr_level, 'A1');

    // 8. Incremental Tasklists sorted by Value / Time
    const tLow = store.createIncrementalTask({ title: '长耗时低价值', value_score: 30, time_min: 60 });
    const tHigh = store.createIncrementalTask({ title: '短耗时高价值', value_score: 90, time_min: 15 });
    const tasks = store.listIncrementalTasks();
    assert.equal(tasks[0]!.id, tHigh.id);
    assert.equal(tasks[1]!.id, tLow.id);
    assert.equal(tasks[0]!.ratio, 6);
  });
});
