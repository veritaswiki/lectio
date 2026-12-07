import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { aggregateLivingDailyStream, toLocalIsoDate } from '../shared/dailyStream.ts';
import {
  isSafeMarkdownUrl,
  parseOutlinerHeading,
  tokenizeOutlinerInlineMarkdown,
} from '../shared/outlinerMarkdown.ts';
import { formatClozePreviewText, formatClozeToken, formatEmbedRefToken } from '../shared/syntaxBuilders.ts';
import type { AtomicNote, Card, Extract, Topic } from '../shared/types.ts';
import { SymbioteStore } from '../server/store.ts';

describe('R2 Outliner Rich Inline Markdown Tokenizer & XSS Safety', () => {
  it('parses headings (#..######) and strips raw hash prefix for display', () => {
    const h2 = parseOutlinerHeading('## 核心记忆规律');
    assert.ok(h2 !== null);
    assert.equal(h2.level, 2);
    assert.equal(h2.content, '核心记忆规律');

    const h4 = parseOutlinerHeading('#### **加粗小节**');
    assert.ok(h4 !== null);
    assert.equal(h4.level, 4);
    assert.equal(h4.content, '**加粗小节**');

    assert.equal(parseOutlinerHeading('#tag 不是标题'), null);
    assert.equal(parseOutlinerHeading('普通段落'), null);
  });

  it('tokenizes bold, italic, inline code, links, wiki links, tags, and cloze cleanly', () => {
    const line =
      '学习 **间隔重复** 与 *主动回忆*，调用 `fsrs()` 详见 [论文](https://example.com/fsrs)、[[记忆理论]] #认知科学';
    const tokens = tokenizeOutlinerInlineMarkdown(line);
    assert.ok(tokens.length > 0, 'token list must be non-empty');

    const kinds = tokens.map((t) => t.type);
    assert.ok(kinds.includes('strong'), 'must parse **bold**');
    assert.ok(kinds.includes('em'), 'must parse *italic*');
    assert.ok(kinds.includes('code'), 'must parse `code`');
    assert.ok(kinds.includes('link'), 'must parse [label](url)');
    assert.ok(kinds.includes('wiki'), 'must parse [[wiki]]');
    assert.ok(kinds.includes('tag'), 'must parse #tag');

    const strongTok = tokens.find((t) => t.type === 'strong');
    assert.ok(strongTok && strongTok.type === 'strong');
    assert.equal(strongTok.children[0]?.type, 'text');
    assert.equal(strongTok.children[0]?.type === 'text' ? strongTok.children[0].value : '', '间隔重复');

    const codeTok = tokens.find((t) => t.type === 'code');
    assert.ok(codeTok && codeTok.type === 'code' && codeTok.value === 'fsrs()');

    const linkTok = tokens.find((t) => t.type === 'link');
    assert.ok(linkTok && linkTok.type === 'link');
    assert.equal(linkTok.label, '论文');
    assert.equal(linkTok.href, 'https://example.com/fsrs');
  });

  it('blocks XSS URL schemes while permitting safe http/https/mailto/relative URLs', () => {
    const unsafeUrls = [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'java\tscript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'vbscript:msgbox(1)',
      '//evil.example/phish',
    ];
    assert.ok(unsafeUrls.length > 0);
    for (const u of unsafeUrls) {
      assert.equal(isSafeMarkdownUrl(u), null, `unsafe URL must be rejected: ${u}`);
    }

    assert.equal(isSafeMarkdownUrl('https://lectio.wiki/docs'), 'https://lectio.wiki/docs');
    assert.equal(isSafeMarkdownUrl('http://localhost:4318'), 'http://localhost:4318');
    assert.equal(isSafeMarkdownUrl('mailto:team@example.com'), 'mailto:team@example.com');
    assert.equal(isSafeMarkdownUrl('/docs/guide'), '/docs/guide');
    assert.equal(isSafeMarkdownUrl('#section-1'), '#section-1');

    const xssTokens = tokenizeOutlinerInlineMarkdown('点击 [危险链接](javascript:alert(1))');
    assert.ok(xssTokens.length > 0);
    const badLink = xssTokens.find((t) => t.type === 'link');
    assert.ok(badLink && badLink.type === 'link');
    assert.equal(badLink.href, null, 'javascript: link must degrade to href=null');
  });

  it('formats cloze preview text cleanly without leaking raw delimiters', () => {
    const raw = `遗忘曲线由 ${formatClozeToken('稳定度 S', '记忆参数')} 决定`;
    const preview = formatClozePreviewText(raw);
    assert.ok(preview.includes('稳定度 S'));
    assert.ok(!preview.includes('{{c1::'));
    assert.ok(formatEmbedRefToken('blk_123').includes('blk_123'));
  });
});

describe('R2 Living Daily Stream Read-Only Aggregation & Zero-Pollution Invariant (I3)', () => {
  it('aggregates only today extracts, non-daily notes, and cloze cards without raw syntax leaks', () => {
    const todayDate = new Date(2026, 11, 6, 10, 30, 0);
    const yesterdayDate = new Date(2026, 11, 5, 10, 30, 0);
    const todayIso = toLocalIsoDate(todayDate);
    const todayMs = todayDate.getTime();
    const yesterdayMs = yesterdayDate.getTime();

    const topics = [
      { id: 't1', title: '渐进阅读实战指南' } as Topic,
    ];
    const extracts = [
      {
        id: 'ex_today',
        topic_id: 't1',
        parent_extract_id: null,
        text: '主动提取比重复划重点有效三倍。',
        note_annotation: '核心结论',
        chars_offset: 0,
        block_index: 1,
        block_uid: 'b1',
        ord: 0,
        status: 'active',
        created_at: todayMs,
        card_count: 1,
      },
      {
        id: 'ex_old',
        topic_id: 't1',
        parent_extract_id: null,
        text: '昨天的摘录',
        note_annotation: null,
        chars_offset: 0,
        block_index: 2,
        block_uid: 'b2',
        ord: 1,
        status: 'active',
        created_at: yesterdayMs,
        card_count: 0,
      },
    ] as Extract[];

    const notes = [
      {
        id: 'n_daily',
        numeric_id: 1,
        topic_id: null,
        title: `每日日记 · ${todayIso}`,
        body: '- 今日笔记',
        tags: 'daily',
        revision_count: 1,
        created_at: todayMs,
        updated_at: todayMs,
        generated_card_count: 0,
        links_out: [],
        links_in: [],
      },
      {
        id: 'n_today_atomic',
        numeric_id: 2,
        topic_id: 't1',
        title: '提取练习效应',
        body: `核心机制：${formatClozeToken('检索强化记忆通路')}`,
        tags: 'memory',
        revision_count: 1,
        created_at: todayMs,
        updated_at: todayMs,
        generated_card_count: 1,
        links_out: [],
        links_in: [],
      },
    ] as AtomicNote[];

    const cards = [
      {
        id: 'c_today',
        numeric_id: 10,
        topic_id: 't1',
        extract_id: 'ex_today',
        note_id: null,
        numeric_note_id: null,
        numeric_deck_id: 1,
        deck_name: '渐进阅读实战指南',
        kind: 'cloze',
        cloze_index: 1,
        sync_key: null,
        front: `间隔重复优化 ${formatClozeToken('稳定度 S', 'FSRS')}`,
        back: '稳定度 S',
        context_breadcrumb: null,
        block_uid: null,
        vocab_word_id: null,
        reference: null,
        state: 0,
        due_at: todayMs,
        stability: null,
        difficulty: null,
        fsrs_retrievability: null,
        rwkv_recall: null,
        rwkv_interval_days: null,
        reps: 0,
        lapses: 0,
        last_review_at: null,
        suspended: 0,
        snoozed_until: 0,
        created_at: todayMs,
      },
      {
        id: 'c_old',
        numeric_id: 11,
        topic_id: 't1',
        extract_id: null,
        note_id: null,
        numeric_note_id: null,
        numeric_deck_id: 1,
        deck_name: '旧卡组',
        kind: 'qa',
        cloze_index: 1,
        sync_key: null,
        front: '昨日问题',
        back: '昨日答案',
        context_breadcrumb: null,
        block_uid: null,
        vocab_word_id: null,
        reference: null,
        state: 0,
        due_at: yesterdayMs,
        stability: null,
        difficulty: null,
        fsrs_retrievability: null,
        rwkv_recall: null,
        rwkv_interval_days: null,
        reps: 0,
        lapses: 0,
        last_review_at: null,
        suspended: 0,
        snoozed_until: 0,
        created_at: yesterdayMs,
      },
    ] as Card[];

    const digest = aggregateLivingDailyStream({
      isoDate: todayIso,
      extracts,
      notes,
      cards,
      topics,
      excludeNoteId: 'n_daily',
    });

    assert.equal(digest.extracts.length, 1);
    assert.equal(digest.extracts[0]!.id, 'ex_today');
    assert.equal(digest.notes.length, 1);
    assert.equal(digest.notes[0]!.id, 'n_today_atomic');
    assert.equal(digest.cards.length, 1);
    assert.equal(digest.cards[0]!.id, 'c_today');
    assert.equal(digest.totalCount, 3);
    assert.ok(!digest.cards[0]!.frontPreview.includes('{{c1::'), 'card preview must not leak raw cloze syntax');
    assert.ok(!digest.notes[0]!.preview.includes('{{c1::'), 'note preview must not leak raw cloze syntax');
  });

  it('I3 regression: opening Daily Stream + Living Digest on real SymbioteStore creates 0 synthetic cards', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-r2-daily-i3-'));
    const store = new SymbioteStore(tmpDir);
    try {
      await store.init();
      const beforeSnap = await store.getSnapshot({ includeCards: true });
      const beforeCards = beforeSnap.cards.length;
      const beforeExtracts = beforeSnap.extracts.length;
      assert.ok(beforeCards > 0, 'fresh store should have seeded real cards (anti-vacuous guard)');

      const todayIso = toLocalIsoDate(new Date());
      const daily = await store.getOrCreateDailyNote(todayIso);
      const snap = await store.getSnapshot({ includeCards: true });
      const digest = aggregateLivingDailyStream({
        isoDate: todayIso,
        extracts: snap.extracts,
        notes: snap.notes,
        cards: snap.cards,
        topics: snap.topics,
        excludeNoteId: daily.note.id,
      });

      assert.equal(snap.cards.length, beforeCards, 'Daily Stream MUST NOT inflate card count');
      assert.equal(snap.extracts.length, beforeExtracts, 'Daily Stream MUST NOT create synthetic extracts');
      assert.ok(digest.totalCount > 0, 'fresh seeded store has real today activity in Living Daily Digest');
    } finally {
      try {
        await store.close();
        assert.equal(store.rwkv.isAlive, false);
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }
  });
});
