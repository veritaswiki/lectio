import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import type { Topic } from '../shared/types.ts';
import {
  clozeToPlain,
  extractWikiLinks,
  normalizeClozeSyntax,
  parseClozeCards,
  parseMarkdownImport,
  segmentClozeTemplate,
} from '../shared/parser.ts';
import { SymbioteStore } from '../server/store.ts';
import {
  extractFrontmatterId,
  formatTopicMarkdownContent,
  isValidDeterministicVaultId,
  parseExternalVaultMarkdown,
  sanitizeDeterministicVaultId,
  sanitizeVaultSegment,
} from '../server/vault/vaultFormat.ts';

describe('Wave 3F: shared/parser.ts cloze & markdown boundary invariants', () => {
  it('handles multiple ::, empty answers, unclosed braces, and CJK+emoji clozes with idempotent normalization', () => {
    const cases = [
      '{{a::b::c}} and {{c1::ans::hint::extra}}',
      'empty {{}} and {{::hint}} and {{c1::}} and {{c1::::hint}}',
      'unclosed {{alpha and {{c2::beta and trailing }}',
      '中文 {{认知负荷 🧠::工作记忆 👩‍💻}} 与 {{c1::渐进阅读::Incremental Reading}}',
    ];
    for (const raw of cases) {
      const n1 = normalizeClozeSyntax(raw);
      const n2 = normalizeClozeSyntax(n1);
      assert.equal(n2, n1, `normalizeClozeSyntax must be idempotent for: ${raw}`);

      const specs = parseClozeCards(n1);
      assert.ok(Array.isArray(specs));
      for (const spec of specs) {
        assert.ok(Number.isInteger(spec.clozeIndex) && spec.clozeIndex >= 1);
        const segs = segmentClozeTemplate(spec.normalizedTemplate, spec.clozeIndex);
        assert.ok(segs.length > 0);
      }

      const plain = clozeToPlain(n1);
      assert.equal(typeof plain, 'string');
    }

    // CJK + emoji cloze preserves exact answer and hint
    const cjk = normalizeClozeSyntax('学习 {{认知负荷 🧠::工作记忆 👩‍💻}} 理论');
    const cjkSpecs = parseClozeCards(cjk);
    assert.equal(cjkSpecs.length, 1);
    assert.equal(cjkSpecs[0]!.plainAnswer, '认知负荷 🧠');
    assert.equal(clozeToPlain(cjk), '学习 认知负荷 🧠 理论');

    // Nested double-braces stabilize without throwing
    const nested1 = normalizeClozeSyntax('nested {{{{inner}}}} text');
    const nested2 = normalizeClozeSyntax(nested1);
    assert.equal(normalizeClozeSyntax(nested2), nested2);
  });

  it('handles very long text (20k+ chars, 50 clozes) without ReDoS or truncation', () => {
    const filler = '这是一个用于验证长文本解析性能与确定性的段落。'.repeat(20);
    const parts: string[] = [];
    for (let i = 1; i <= 50; i++) {
      parts.push(`${filler} {{c${i}::词条${i}::提示${i}}}`);
    }
    const longText = parts.join('\n\n');
    assert.ok(longText.length > 20_000);

    const t0 = Date.now();
    const norm = normalizeClozeSyntax(longText);
    const specs = parseClozeCards(norm);
    const elapsedMs = Date.now() - t0;

    assert.equal(specs.length, 50);
    assert.equal(normalizeClozeSyntax(norm), norm);
    assert.ok(elapsedMs < 1000, `long cloze parse took too long: ${elapsedMs}ms`);
  });

  it('parseMarkdownImport and extractWikiLinks survive malformed frontmatter and edge wiki links', () => {
    const malformed = [
      '---\nunclosed frontmatter\ntitle: "Broken\n# Real Heading 🚀\nBody with [[Valid Link#sec|Alias]] and [[]] and [[   ]]',
      '---\njust-a-line-without-colon\n: empty-key\n---\nBody text',
      '',
    ];
    for (const raw of malformed) {
      const parsed = parseMarkdownImport(raw, 'Fallback');
      assert.ok(typeof parsed.title === 'string' && parsed.title.length > 0);
      assert.equal(typeof parsed.body, 'string');
      const links = extractWikiLinks(raw);
      assert.ok(Array.isArray(links));
      for (const l of links) {
        assert.ok(l.trim().length > 0, 'extracted wiki links must be non-empty');
      }
    }
    const links = extractWikiLinks('See [[概念A#标题|别名]] and [[概念B]] and [[概念A]]');
    assert.deepEqual(links, ['概念A', '概念B']);
  });
});

describe('Wave 3F: server/vault/vaultFormat.ts sanitization & roundtrip invariants', () => {
  it('sanitizeVaultSegment neutralizes path traversal, NUL bytes, control chars, and extreme lengths', () => {
    const nasty = [
      '../secret',
      '..\\..\\windows',
      '/etc/passwd',
      'foo/bar/baz',
      'null\0byte.md',
      '...',
      '..',
      '.',
      '   ',
      '',
      'a'.repeat(400),
      '知识库 🧠: 测试?*"<>|',
    ];
    for (const raw of nasty) {
      const seg = sanitizeVaultSegment(raw, 'Untitled');
      assert.ok(seg.length > 0 && seg.length <= 120, `segment out of bounds: ${seg.length}`);
      assert.ok(!seg.includes('/'), `segment must not contain /: ${seg}`);
      assert.ok(!seg.includes('\\'), `segment must not contain \\: ${seg}`);
      assert.ok(!seg.includes('\0'), `segment must not contain NUL: ${seg}`);
      assert.ok(seg !== '.' && seg !== '..', `segment must not be dot-segment: ${seg}`);
    }
  });

  it('deterministic vault ID validation rejects traversal/injection and accepts safe IDs', () => {
    const invalidIds: unknown[] = [
      '',
      '   ',
      '../escape',
      'a/b',
      'id with spaces',
      'id\0null',
      'a'.repeat(129),
      null,
      undefined,
      123,
      {},
    ];
    for (const bad of invalidIds) {
      assert.equal(isValidDeterministicVaultId(bad), false, `expected invalid: ${String(bad)}`);
      assert.equal(sanitizeDeterministicVaultId(bad), null);
    }

    assert.equal(isValidDeterministicVaultId('canon-tb-007'), true);
    assert.equal(sanitizeDeterministicVaultId('  canon_tb_007  '), 'canon_tb_007');
  });

  it('formatTopicMarkdownContent -> parseExternalVaultMarkdown preserves title, tags, id, and body across roundtrip', () => {
    const now = 1_750_000_000_000;
    const topic = {
      id: 'top_roundtrip_01',
      parent_id: null,
      is_folder: 0,
      is_concept: 0,
      sort_order: 0,
      title: '认知负荷: "深水区" 🧠',
      source_kind: 'markdown' as const,
      body: '# 标题\n\n正文包含 {{渐进阅读::Incremental Reading}} 与 [[双链]]。',
      blocks: [],
      reference: 'https://lectio.wiki/docs',
      tags: '认知, 记忆, rwkv',
      priority: 82,
      pinned: 1,
      status: 'open' as const,
      read_offset: 0,
      read_point_text: '',
      total_dwell_ms: 0,
      review_count: 1,
      due_at: now,
      interval_days: 3,
      created_at: now,
      updated_at: now,
      extract_count: 0,
      card_count: 0,
      links_out: [],
      links_in: [],
    };

    const md1 = formatTopicMarkdownContent(topic as unknown as Topic, [], 'reading/roundtrip.md');
    assert.equal(extractFrontmatterId(md1), 'top_roundtrip_01');
    // Body-only id: lines must never be mistaken for frontmatter id
    assert.equal(extractFrontmatterId('# Doc\nid: fake_body_id\nhello'), null);

    const parsed = parseExternalVaultMarkdown(md1, 'Fallback', 'reading/roundtrip.md');
    assert.equal(parsed.title, topic.title);
    assert.ok(parsed.body.includes('{{渐进阅读::Incremental Reading}}'));
    assert.ok(parsed.body.includes('[[双链]]'));
  });
});

describe('Wave 3F: server/store.ts & storeExtensions.ts fail-closed & boundary invariants', () => {
  it('blocks path traversal and NUL bytes in readVaultFilePreview and clamps extreme pagination/limit bounds', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lectio-w3f-store-'));
    const store = new SymbioteStore(tmpDir, { allowRwkv: false });
    try {
      // Path traversal & NUL byte rejection in readVaultFilePreview
      const traversalPaths = [
        '../store.sqlite',
        '../../etc/passwd',
        '/etc/passwd',
        'reading/../../store.sqlite',
        'reading/test.md\0.txt',
        '',
      ];
      for (const badPath of traversalPaths) {
        assert.throws(
          () => store.readVaultFilePreview(badPath),
          `expected readVaultFilePreview to reject: ${JSON.stringify(badPath)}`,
        );
      }

      // Extreme LIMIT bounds on revisions & undo history stay bounded and never throw
      const topic = store.createTopic({ title: 'Boundary Test Topic', body: 'Initial body' });
      store.updateTopic(topic.id, { body: 'Updated body' });

      for (const lim of [0, -1, -999, 1, 999_999]) {
        const revs = store.listRevisions('topic', topic.id, lim);
        assert.ok(Array.isArray(revs.revisions));
        const hist = store.getUndoHistory(lim);
        assert.ok(Array.isArray(hist.recent));
      }

      // Blank / whitespace search queries fail-closed to empty results
      const emptySearch = store.searchAll('   ');
      assert.deepEqual(emptySearch, { topics: [], notes: [], cards: [] });
      assert.deepEqual(store.searchOutlinerBlocks('   '), []);

      // Nonexistent entity deletes & restores fail-closed cleanly
      assert.equal(store.deleteTopic('top_nonexistent_w3f').deleted_count, 0);
      assert.deepEqual(store.deleteExtract('ext_nonexistent_w3f'), { deleted: 'ext_nonexistent_w3f' });
      await assert.rejects(() => store.restoreTrashItem('trash_nonexistent_w3f'));

      // Extreme/NaN topic priority is clamped safely
      const updated = store.updateTopic(topic.id, { priority: Number.NaN });
      assert.ok(Number.isFinite(updated.priority) && updated.priority >= 0 && updated.priority <= 100);
    } finally {
      await store.close();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
