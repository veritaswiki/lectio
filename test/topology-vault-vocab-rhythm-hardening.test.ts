import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { StoreContext } from '../server/db/context.ts';
import { buildMemoryTopologyAnalytics } from '../server/domains/memoryAnalyticsTopology.ts';
import { NotFoundError, ValidationError } from '../server/errors.ts';
import { SymbioteStore } from '../server/store.ts';
import {
  archiveSourceFile,
  assertSafeExternalUrl,
  exportAnkiTsv,
  exportTopicMarkdown,
  isPrivateOrBlockedIp,
} from '../server/vault/vaultClipAndExport.ts';
import { DAY_MS } from '../shared/constants.ts';
import type { CircadianProfile, DailyReadingPoint, ExamScheduleProjection } from '../shared/types.ts';
import {
  buildClozeFront,
  computeCoverage,
  detectLanguage,
  findSentence,
  normalizeWord,
  segmentWords,
  selectionWord,
  sentenceAt,
  speechLangTag,
  stripMarkdownForVocab,
  tokenizeLearnableWords,
  topCandidates,
} from '../shared/vocab.ts';
import {
  activityDayScore,
  buildActivityBars,
  buildCircadianPoints,
  buildExamDateMs,
  clampCefrProgress,
  computeSleepWindowMs,
  sortExamsByRemaining,
} from '../src/features/memory/plannerRhythmModel.ts';
import { makeCard, withTempDir, withTempStore } from './helpers.ts';

function storeCtx(store: SymbioteStore): StoreContext {
  return (store as unknown as { ctx: StoreContext }).ctx;
}

describe('memoryAnalyticsTopology adversarial invariants', () => {
  it('handles cyclic topic parents, self-parents, and non-finite card metrics without infinite loops or cache poisoning', async () => {
    await withTempStore(async (store) => {
      const ctx = storeCtx(store);
      const tA = store.createTopic({ title: 'Cycle A', body: '[[Cycle B]]' });
      const tB = store.createTopic({ title: 'Cycle B', body: '[[Cycle A]]' });
      const tSelf = store.createTopic({ title: 'Self Loop', body: '[[Self Loop]]' });
      ctx.execRun('UPDATE topics SET parent_id = ? WHERE id = ?', tB.id, tA.id);
      ctx.execRun('UPDATE topics SET parent_id = ? WHERE id = ?', tA.id, tB.id);
      ctx.execRun('UPDATE topics SET parent_id = ? WHERE id = ?', tSelf.id, tSelf.id);

      const now = 1_760_000_000_000;
      const allCards = [
        makeCard('c1', tA.id, { reps: 3, stability: Number.NaN, snoozed_until: 0 }),
        makeCard('c2', tB.id, { reps: 2, stability: 30, snoozed_until: 0 }),
        makeCard('c3', tSelf.id, { reps: 0, stability: 0, snoozed_until: 0 }),
      ];
      const recallMap = new Map<string, number | null>([
        ['c1', Number.NaN],
        ['c2', 0.6],
        ['c3', null],
      ]);
      const result = buildMemoryTopologyAnalytics({
        ctx,
        allCards,
        scheduledDaysMap: new Map([['c2', 25]]),
        getRecall: (c) => recallMap.get(c.id) ?? null,
        now,
        targetRetention: 0.9,
      });

      const nodeA = result.remnoteTree.find((n) => n.id === tA.id);
      const nodeB = result.remnoteTree.find((n) => n.id === tB.id);
      const nodeSelf = result.remnoteTree.find((n) => n.id === tSelf.id);
      assert.ok(nodeA && nodeB && nodeSelf);
      assert.equal(nodeA.total_cards, 2);
      assert.equal(nodeB.total_cards, 2);
      assert.equal(nodeSelf.total_cards, 1);
      assert.equal(nodeSelf.unseen_cards, 1);
      assert.ok(result.knowledgeGraph.edges.every((e) => e.source !== e.target));
    });
  });

  it('gives notes precedence over topics on wiki title collisions and separates suspended/unseen/urgent/snoozed/mature', async () => {
    await withTempStore(async (store) => {
      const ctx = storeCtx(store);
      const root = store.createTopic({ title: 'Root Domain', body: 'root' });
      const child = store.createTopic({ title: 'Child Domain', parent_id: root.id, body: 'child' });
      const collidingTopic = store.createTopic({ title: 'Shared Concept', body: 'topic body' });
      const { note: collidingNote } = await store.createNote({
        title: 'Shared Concept',
        body: 'note body',
        topic_id: child.id,
      });
      const linker = store.createTopic({ title: 'Linker', body: 'See [[Shared Concept]]' });

      const now = 1_760_000_000_000;
      const allCards = [
        makeCard('s1', child.id, { reps: 4, suspended: 1 }),
        makeCard('u1', child.id, { reps: 0 }),
        makeCard('urg1', child.id, { reps: 3, snoozed_until: now }),
        makeCard('snz1', child.id, { reps: 3, snoozed_until: now + DAY_MS }),
        makeCard('mat1', null, { note_id: collidingNote.id, reps: 5, stability: 45 }),
      ];
      const recallMap = new Map<string, number>([
        ['s1', 0.2],
        ['urg1', 0.5],
        ['snz1', 0.3],
        ['mat1', 0.96],
      ]);
      const result = buildMemoryTopologyAnalytics({
        ctx,
        allCards,
        scheduledDaysMap: new Map([['mat1', 45]]),
        getRecall: (c) => recallMap.get(c.id) ?? null,
        now,
        targetRetention: 0.9,
      });

      const linkerEdges = result.knowledgeGraph.edges.filter((e) => e.source === linker.id && e.kind === 'wiki_link');
      assert.ok(linkerEdges.some((e) => e.target === collidingNote.id));
      assert.ok(!linkerEdges.some((e) => e.target === collidingTopic.id));

      const rootNode = result.remnoteTree.find((n) => n.id === root.id)!;
      const noteNode = result.remnoteTree.find((n) => n.id === collidingNote.id)!;
      assert.equal(rootNode.unseen_cards, 1);
      assert.equal(rootNode.urgent_cards, 1);
      assert.equal(noteNode.mature_cards, 1);
    });
  });

  it('enforces SM19 queue cap (250), remnoteTree cap (1200), and knowledgeGraph node cap (800) with strict edge filtering', async () => {
    await withTempStore(async (store) => {
      const ctx = storeCtx(store);
      const now = 1_760_000_000_000;
      ctx.execRun('BEGIN');
      for (let i = 0; i < 1260; i += 1) {
        const id = `bulk-topic-${String(i).padStart(4, '0')}`;
        const isFolder = i < 5 ? 1 : 0;
        const parentId = i === 0 ? null : 'bulk-topic-0000';
        const status = i >= 1250 ? 'archived' : 'open';
        const priority = (i % 10) * 10;
        const dueAt = i % 2 === 0 ? now - i * 1000 : now + (i + 1) * 1000;
        ctx.execRun(
          `INSERT INTO topics (
            id, numeric_deck_id, parent_id, title, body, source_kind, reference,
            is_folder, tree_order, priority, a_factor, interval_days, due_at,
            review_count, dwell_ms, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, '', 'manual', '', ?, ?, ?, 1.8, 1, ?, 0, 0, ?, ?, ?)`,
          id,
          1000 + i,
          parentId,
          `Bulk Topic ${i}`,
          isFolder,
          i,
          priority,
          dueAt,
          status,
          now - DAY_MS,
          now - DAY_MS,
        );
      }
      ctx.execRun('COMMIT');

      const result = buildMemoryTopologyAnalytics({
        ctx,
        allCards: [],
        scheduledDaysMap: new Map(),
        getRecall: () => null,
        now,
        targetRetention: 0.9,
      });

      assert.equal(result.sm19Queue.length, 250);
      assert.ok(result.sm19Queue.every((item) => !item.id.startsWith('bulk-topic-0000')));
      for (let i = 1; i < result.sm19Queue.length; i += 1) {
        const prev = result.sm19Queue[i - 1]!;
        const curr = result.sm19Queue[i]!;
        if (prev.is_due !== curr.is_due) assert.equal(prev.is_due, true);
        else if (prev.priority !== curr.priority) assert.ok(prev.priority > curr.priority);
        else assert.ok(prev.due_at <= curr.due_at);
      }

      assert.equal(result.remnoteTree.length, 1200);
      assert.equal(result.knowledgeGraph.nodes.length, 800);
      const keptNodeIds = new Set(result.knowledgeGraph.nodes.map((n) => n.id));
      for (const edge of result.knowledgeGraph.edges) {
        assert.ok(keptNodeIds.has(edge.source));
        assert.ok(keptNodeIds.has(edge.target));
      }
    }, { init: true });
  });
});

describe('vaultClipAndExport adversarial SSRF, archive, and export hardening', () => {
  it('blocks extended reserved IPv4 and IPv6 ranges while permitting public IPs and test loopback toggle', () => {
    const ipv4 = (a: number, b: number, c: number, d: number) => `${a}.${b}.${c}.${d}`;
    const blocked = [
      ipv4(0, 0, 0, 0),
      ipv4(10, 0, 0, 1),
      ipv4(100, 64, 0, 1),
      ipv4(127, 0, 0, 1),
      ipv4(169, 254, 169, 254),
      ipv4(172, 16, 0, 1),
      ipv4(192, 0, 0, 1),
      ipv4(192, 0, 2, 1),
      ipv4(192, 88, 99, 1),
      ipv4(192, 168, 1, 1),
      ipv4(198, 18, 0, 1),
      ipv4(198, 51, 100, 1),
      ipv4(203, 0, 113, 1),
      ipv4(224, 0, 0, 1),
      ipv4(240, 0, 0, 1),
      '::',
      '::1',
      `::ffff:${ipv4(127, 0, 0, 1)}`,
      `::ffff:${ipv4(169, 254, 169, 254)}`,
      `::ffff:0:${ipv4(10, 0, 0, 1)}`,
      '2002:7f00:0001::1',
      `64:ff9b::${ipv4(10, 0, 0, 1)}`,
      '64:ff9b:1::1',
      '2001:0000::1',
      '100::1',
      '2001:10::1',
      '2001:20::1',
      '2001:db8::1',
      'fe80::1%eth0',
      'fc00::1',
      'fd12::1',
      'ff02::1',
    ];
    for (const ip of blocked) {
      assert.equal(isPrivateOrBlockedIp(ip, false), true, ip);
    }
    for (const pub of [ipv4(1, 1, 1, 1), ipv4(8, 8, 8, 8), ipv4(93, 184, 216, 34), `::ffff:${ipv4(8, 8, 8, 8)}`, '2606:4700:4700::1111']) {
      assert.equal(isPrivateOrBlockedIp(pub, false), false, pub);
    }
    assert.equal(isPrivateOrBlockedIp('::1', true), false);
    assert.equal(isPrivateOrBlockedIp(ipv4(127, 0, 0, 1), true), false);
    assert.equal(isPrivateOrBlockedIp(ipv4(169, 254, 169, 254), true), true);
  });

  it('rejects credentials, internal hosts, trailing dots, and encoded loopback URLs unless loopback is enabled', () => {
    const authUrl = new URL('https://example.com/path');
    authUrl.username = 'demo';
    authUrl.password = 'pw';
    const badUrls = [
      'file:///etc/passwd',
      'ftp://example.com/a',
      'javascript:alert(1)',
      authUrl.href,
      'http://localhost./',
      'http://sub.localhost/',
      'http://printer.local/',
      'http://svc.internal/',
      'http://metadata.goog/',
      'http://0x7f000001/',
      'http://2130706433/',
      'http://[::1]/',
    ];
    for (const u of badUrls) {
      assert.throws(() => assertSafeExternalUrl(u, false), ValidationError, u);
    }
    assert.equal(assertSafeExternalUrl('http://127.0.0.1:8080/ok', true).hostname, '127.0.0.1');
    assert.equal(assertSafeExternalUrl('https://example.com/article', false).hostname, 'example.com');
  });

  it('enforces archiveSourceFile extension/path containment and Anki/Markdown export invariants', async () => {
    await withTempDir(async (dir) => {
      for (const badExt of ['', 'pdf\0', 'a/b', 'a\\b', '..', 'a'.repeat(17)]) {
        assert.throws(() => archiveSourceFile(dir, 'clippings', 'test', badExt, 'data'), ValidationError);
      }
      const rel = archiveSourceFile(dir, 'clippings', 'Sample Doc', '.HTML', '<html>ok</html>');
      assert.match(rel, /^raw\/clippings\/.+--[0-9a-f]{8}\.html$/);
      assert.equal(fs.readFileSync(path.join(dir, rel), 'utf8'), '<html>ok</html>');

      const store = new SymbioteStore(dir);
      await store.init();
      try {
        const topic = store.createTopic({ title: 'Tab\tTitle\nLine', body: 'Body content' });
        store.createCard({
          kind: 'qa',
          front: 'What\tis\nSSRF?',
          back: 'Server\tside\r\nrequest',
          topic_id: topic.id,
        });
        const tsv = exportAnkiTsv(storeCtx(store));
        const lines = tsv.trim().split('\n').filter((l) => !l.startsWith('#'));
        assert.ok(lines.some((l) => l.includes('What is SSRF?\tServer side request\tTab Title Line\t')));
        assert.throws(() => exportTopicMarkdown(storeCtx(store), 'nonexistent-id'), NotFoundError);
      } finally {
        await store.close();
      }
    });
  });
});

describe('shared/vocab adversarial invariants', () => {
  it('strips markdown constructs without corrupting snake_case or arithmetic', () => {
    const md = [
      '# Heading',
      '> [!NOTE] Callout',
      '- [x] Check item',
      '![alt](https://example.com/a.png) [link text](https://example.com)',
      '[[Target|Alias]] [[Plain]] {{c1::ephemeral::hint}}',
      '**bold** _italic_ ~~strike~~ ==mark== `code` snake_case_var 2 * 3',
    ].join('\n');
    const out = stripMarkdownForVocab(md);
    assert.match(out, /Heading/);
    assert.match(out, /Callout/);
    assert.match(out, /Check item/);
    assert.match(out, /link text/);
    assert.match(out, /Alias/);
    assert.match(out, /Plain/);
    assert.match(out, /ephemeral/);
    assert.match(out, /snake_case_var/);
    assert.match(out, /2 \* 3/);
    assert.doesNotMatch(out, /https:\/\/|\[!NOTE\]|\{\{|\}\}|\*\*|~~|==/);
  });

  it('detects languages accurately and maps speech tags', () => {
    assert.equal(detectLanguage(''), 'en');
    assert.equal(detectLanguage('これはテストです'), 'ja');
    assert.equal(detectLanguage('안녕하세요 세계'), 'ko');
    assert.equal(detectLanguage('Привет мир'), 'ru');
    assert.equal(detectLanguage('中文内容占比很高 test'), 'zh');
    assert.equal(detectLanguage('Übergröße Straße'), 'de');
    assert.equal(detectLanguage('¿Dónde está el niño?'), 'es');
    assert.equal(detectLanguage('Cœur français à côté'), 'fr');
    assert.equal(detectLanguage('das ist nicht der fall und wir sind hier'), 'de');
    assert.equal(detectLanguage('el libro esta para los amigos'), 'es');
    assert.equal(detectLanguage('les amis sont dans la maison avec nous'), 'fr');
    assert.equal(detectLanguage('the quick brown fox and the lazy dog'), 'en');
    assert.equal(speechLangTag('en-GB'), 'en-GB');
    assert.equal(speechLangTag('ja'), 'ja-JP');
    assert.equal(speechLangTag('unknown'), 'en-US');
  });

  it('handles hyphenated compounds, CJK filtering, selectionWord bounds, regex metachars, and candidate limits', () => {
    const segs = segmentWords('A state-of-the-art well-being 2026');
    assert.ok(segs.some((s) => s.normalized === 'state-of-the-art'));
    assert.ok(segs.some((s) => s.normalized === 'well-being'));
    assert.ok(segs.every((s) => s.normalized !== '2026'));

    const mixed = 'Learning 语言模型 with transformers';
    assert.ok(tokenizeLearnableWords(mixed).every((t) => !/[\u3400-\u9fff]/.test(t.raw)));
    assert.ok(tokenizeLearnableWords(mixed, { includeCjk: true }).some((t) => /[\u3400-\u9fff]/.test(t.raw)));

    assert.equal(selectionWord('first. second'), null);
    assert.equal(selectionWord('a; b'), null);
    assert.equal(selectionWord('one two three four five six'), null);
    assert.equal(selectionWord('"well-being"'), 'well-being');
    assert.equal(selectionWord('(take it for granted)'), 'take it for granted');
    assert.equal(normalizeWord("  Don't! "), "don't");

    const text = 'Resilience.\nResilience helps with C++ and (test) when teams don’t quit.';
    assert.equal(findSentence(text, 'resilience'), 'Resilience helps with C++ and (test) when teams don’t quit.');
    assert.equal(findSentence(text, 'C++'), 'Resilience helps with C++ and (test) when teams don’t quit.');
    assert.equal(findSentence(text, '(test)'), 'Resilience helps with C++ and (test) when teams don’t quit.');
    assert.equal(findSentence(text, "don't"), 'Resilience helps with C++ and (test) when teams don’t quit.');
    assert.equal(buildClozeFront("They don’t agree.", "don't"), "They {{c1::don't}} agree.");
    assert.equal(buildClozeFront('我们去图书馆学习。', '图书馆'), '我们去{{c1::图书馆}}学习。');
    assert.ok(sentenceAt('a'.repeat(100), 10, 15, 20).endsWith('…'));

    const cov = computeCoverage('alpha beta gamma delta', (w) =>
      w === 'alpha' ? 'known' : w === 'beta' ? 'ignored' : w === 'gamma' ? 'learning' : null,
    );
    assert.equal(cov.known_tokens, 1);
    assert.equal(cov.learning_tokens, 1);
    assert.equal(cov.unseen_tokens, 1);
    assert.deepEqual(topCandidates('alpha beta beta alpha', new Set(), 0), []);
    assert.deepEqual(topCandidates('alpha beta beta alpha', new Set(), Number.NaN), []);
    const cands = topCandidates('zeta zeta beta beta alpha alpha the a', new Set());
    assert.deepEqual(cands.map((c) => c.word), ['alpha', 'beta', 'zeta']);
  });
});

describe('plannerRhythmModel adversarial invariants', () => {
  it('builds safe SVG activity bars for empty, zero, and high-score days', () => {
    assert.deepEqual(buildActivityBars([]), []);
    const days: DailyReadingPoint[] = [
      { date: '2026-12-08', label: '12/8', dwell_minutes: 0, topics_advanced: 0, extracts_created: 0, reviews_completed: 0 },
      { date: '2026-12-09', label: '12/9', dwell_minutes: 20, topics_advanced: 1, extracts_created: 2, reviews_completed: 5 },
      { date: '2026-12-10', label: '12/10', dwell_minutes: 100, topics_advanced: 3, extracts_created: 10, reviews_completed: 50 },
    ];
    assert.equal(activityDayScore(days[0]!), 0);
    assert.equal(activityDayScore(days[1]!), 38);
    const bars = buildActivityBars(days);
    assert.equal(bars[0]!.active, false);
    assert.equal(bars[0]!.height, 4);
    assert.equal(bars[2]!.active, true);
    assert.equal(bars[2]!.height, 84);
    assert.equal(bars[2]!.y, 10);
    assert.match(bars[2]!.tooltip, /2026-12-10/);
  });

  it('builds 24-hour circadian polyline with clamped alertness, peak markers, and 3-hour labels', () => {
    const profile: CircadianProfile = {
      avg_sleep_hours: 7.5,
      avg_wake_hour: 7,
      peak_window_label: '09:00-11:00',
      peak_hours: [9, 10],
      hourly: Array.from({ length: 24 }, (_, hour) => ({
        hour,
        alertness: hour === 9 ? 1.5 : hour === 3 ? -0.2 : hour === 4 ? Number.NaN : 0.5,
        review_count: hour === 9 ? 12 : 0,
        retention_rate: null,
        avg_duration_ms: null,
      })),
      recommended_plan: [],
    };
    const chart = buildCircadianPoints(profile);
    assert.equal(chart.points.length, 24);
    assert.equal(chart.polylinePoints.split(' ').length, 24);
    assert.equal(chart.points[9]!.isPeak, true);
    assert.equal(chart.points[9]!.cy, 16);
    assert.equal(chart.points[3]!.cy, 94);
    assert.equal(chart.points[4]!.cy, 94);
    assert.equal(chart.points[6]!.showLabel, true);
    assert.equal(chart.points[7]!.showLabel, false);
    assert.match(chart.points[9]!.tooltip, /历史复习 12 次/);
    assert.doesNotMatch(chart.points[8]!.tooltip, /历史复习/);
  });

  it('computes deterministic sleep windows, exam dates, immutable exam sorting, and CEFR clamping', () => {
    const now = new Date(2026, 11, 10, 14, 0, 0);
    const win = computeSleepWindowMs(7, 7.5, now);
    assert.equal(win.wakeEndMs - win.sleepStartMs, 7.5 * 3_600_000);
    assert.equal(new Date(win.sleepStartMs).getHours(), 23);
    assert.equal(new Date(win.sleepStartMs).getMinutes(), 30);

    assert.equal(buildExamDateMs(10, 1_000_000), 1_000_000 + 10 * DAY_MS);
    assert.equal(buildExamDateMs(0, 1_000_000), 1_000_000 + DAY_MS);

    const makeExam = (id: string, days_remaining: number): ExamScheduleProjection => ({
      plan: {
        id,
        title: id,
        exam_date_ms: 0,
        scope_topic_id: null,
        target_retention: 0.93,
        status: 'active',
        created_at: 0,
        updated_at: 0,
      },
      days_remaining,
      scoped_cards: 0,
      unseen_cards: 0,
      recommended_daily_reviews: 0,
      recommended_daily_new: 0,
      readiness_score: 0,
      cram_factor: 1,
    });
    const raw = [makeExam('later', 20), makeExam('overdue', -2), makeExam('soon', 3)];
    const sorted = sortExamsByRemaining(raw);
    assert.deepEqual(sorted.map((e) => e.plan.id), ['overdue', 'soon', 'later']);
    assert.deepEqual(raw.map((e) => e.plan.id), ['later', 'overdue', 'soon']);

    assert.equal(clampCefrProgress(0), 0.04);
    assert.equal(clampCefrProgress(Number.NaN), 0.04);
    assert.equal(clampCefrProgress(0.65), 0.65);
    assert.equal(clampCefrProgress(2), 1);
  });
});
