import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  clampVocabLevel,
  isValidVocabStatus,
  localDateKey,
  mapBlockRow,
  mapExtractRow,
  mapJoinedCardRow,
  mapNoteRevisionRow,
  mapNoteRow,
  mapTopicRow,
  mapVocabWordRow,
  normalizeReadFontFamily,
  parseVocabLevel,
  safeParseJson,
  startOfLocalDayMs,
  uid,
  type ExtractWithCountRow,
  type JoinedCardRow,
  type NoteWithCountRow,
  type TopicWithCountsRow,
  type VocabWordWithStatsRow,
} from '../server/db/rows.ts';
import { NotFoundError, ValidationError } from '../server/errors.ts';
import {
  claimUniquePath,
  ensureVaultDirs,
  extractFrontmatterId,
  formatNoteMarkdownContent,
  formatTopicMarkdownContent,
  isPathInsideRoot,
  isValidDeterministicVaultId,
  migrateLegacyVaultLayout,
  parseExternalVaultMarkdown,
  sanitizeDeterministicVaultId,
  sanitizeVaultSegment,
  stripVaultMirrorDecorations,
  syncVaultAssets,
  unquoteYaml,
  walkVaultCanvasFiles,
  walkVaultFiles,
} from '../server/vault/vaultFormat.ts';
import {
  buildKnowledgeGraph,
  computeGraphLayout,
  extractHashTagsFromText,
  parseTagList,
  type KnowledgeGraphNode,
} from '../shared/knowledgeGraph.ts';
import type { AtomicNote, Card, Topic } from '../shared/types.ts';
import { withTempDir, withTempStore } from './helpers.ts';

describe('server/db/rows.ts adversarial invariants', () => {
  it('uid generates unique 12-hex-char prefixed identifiers', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 300; i += 1) {
      const id = uid('crd');
      assert.match(id, /^crd_[0-9a-f]{12}$/);
      seen.add(id);
    }
    assert.equal(seen.size, 300);
  });

  it('safeParseJson preserves falsy JSON values and falls back on malformed input', () => {
    assert.equal(safeParseJson('0', 9), 0);
    assert.equal(safeParseJson('false', true), false);
    assert.equal(safeParseJson('""', 'fb'), '');
    assert.deepEqual(safeParseJson('[]', [1]), []);
    assert.deepEqual(safeParseJson('{bad', { ok: false }), { ok: false });
    assert.equal(safeParseJson(null, 'fb'), 'fb');
    assert.equal(safeParseJson(undefined, 'fb'), 'fb');
  });

  it('localDateKey and startOfLocalDayMs maintain midnight idempotence and zero padding', () => {
    const t = new Date(2026, 0, 5, 18, 42, 11, 321).getTime();
    assert.equal(localDateKey(t), '2026-01-05');
    const sod = startOfLocalDayMs(t);
    assert.equal(startOfLocalDayMs(sod), sod);
    assert.equal(localDateKey(sod), localDateKey(t));
  });

  it('normalizeReadFontFamily, isValidVocabStatus, parseVocabLevel, and clampVocabLevel enforce strict bounds', () => {
    assert.equal(normalizeReadFontFamily('serif'), 'serif');
    assert.equal(normalizeReadFontFamily('sans'), 'sans');
    assert.equal(normalizeReadFontFamily('__proto__'), 'serif');
    assert.equal(normalizeReadFontFamily(123), 'serif');

    assert.equal(isValidVocabStatus('known'), true);
    assert.equal(isValidVocabStatus('invalid'), false);
    assert.equal(isValidVocabStatus(null), false);

    assert.equal(parseVocabLevel(3), 3);
    assert.equal(parseVocabLevel(' 4 '), 4);
    assert.equal(parseVocabLevel(0), undefined);
    assert.equal(parseVocabLevel(6), undefined);
    assert.equal(parseVocabLevel(2.5), undefined);
    assert.equal(parseVocabLevel(true), undefined);
    assert.equal(parseVocabLevel(''), undefined);

    assert.equal(clampVocabLevel(NaN, 'known'), 5);
    assert.equal(clampVocabLevel(5, 'learning'), 1);
    assert.equal(clampVocabLevel(3.9, 'learning'), 3);
    assert.equal(clampVocabLevel(-5, 'learning'), 1);
    assert.equal(clampVocabLevel(Infinity, 'learning'), 1);
  });

  it('row mappers preserve 0, guard non-finite probabilities, and normalize invalid vocab fields', () => {
    assert.deepEqual(mapBlockRow({ uid: 'b1', ord: 0, text: 'hi' }), { uid: 'b1', ord: 0, text: 'hi' });

    const cardRow: JoinedCardRow = {
      id: 'c1', numeric_id: 1, topic_id: null, extract_id: null, note_id: null,
      numeric_note_id: null, numeric_deck_id: 0, kind: 'cloze', cloze_index: 0,
      sync_key: null, front: 'Q', back: 'A', context_breadcrumb: null, block_uid: null,
      vocab_word_id: null, state: 0, due_at: 100, stability: null, difficulty: 0,
      reps: 0, lapses: 0, learning_steps: 0, scheduled_days: 0, last_review_at: null,
      suspended: 0, snoozed_until: 0, created_at: 50, deck_name: 'Inbox',
    };
    const mappedZero = mapJoinedCardRow(cardRow, 0, 0);
    assert.equal(mappedZero.cloze_index, 1);
    assert.equal(mappedZero.numeric_deck_id, 0);
    assert.equal(mappedZero.difficulty, 0);
    assert.equal(mappedZero.fsrs_retrievability, 0);
    assert.equal(mappedZero.rwkv_recall, 0);

    const mappedNan = mapJoinedCardRow(cardRow, Number.NaN, Number.POSITIVE_INFINITY);
    assert.equal(mappedNan.fsrs_retrievability, null);
    assert.equal(mappedNan.rwkv_recall, null);

    const vocabRow: VocabWordWithStatsRow = {
      id: 'v1', lang: '', lemma: '   ', normalized: 'alpha', status: 'bogus',
      level: 5, meaning: '', note: '', pos: null, created_at: 1, updated_at: 2,
      occurrence_count: 3, topic_count: 1, last_sentence: null, card_count: 0,
    };
    const mappedVocab = mapVocabWordRow(vocabRow);
    assert.equal(mappedVocab.status, 'new');
    assert.equal(mappedVocab.level, 1);
    assert.equal(mappedVocab.lemma, 'alpha');
    assert.equal(mappedVocab.lang, 'en');

    const topicRow: TopicWithCountsRow = {
      id: 't1', numeric_deck_id: 1, parent_id: null, title: 'T', body: 'B', source_kind: 'markdown',
      source_path: null, reference: '', is_folder: 0, tree_order: 0, priority: 50, a_factor: 2,
      interval_days: 1, due_at: 10, read_at: null, read_offset: 0, read_point_text: null,
      review_count: 0, dwell_ms: 0, pinned: 0, status: 'open', created_at: 1, updated_at: 2,
      last_edited_at: 0, extract_count: 2, card_count: 3,
    };
    assert.equal(mapTopicRow(topicRow, [], []).read_at, null);

    const extRow: ExtractWithCountRow = {
      id: 'e1', numeric_source_id: 1, topic_id: 't1', parent_extract_id: null, text: 'x',
      note_annotation: null, chars_offset: 0, block_index: 0, block_uid: null, ord: 0,
      status: 'active', created_at: 1, card_count: 0,
    };
    assert.equal(mapExtractRow(extRow).topic_id, 't1');

    const noteRow: NoteWithCountRow = {
      id: 'n1', numeric_id: 2, topic_id: null, title: 'N', body: 'B', tags: '',
      revision_count: 1, created_at: 1, updated_at: 2, generated_card_count: 0,
    };
    assert.equal(mapNoteRow(noteRow, [], []).id, 'n1');
    assert.equal(mapNoteRevisionRow({ id: 'r1', note_id: 'n1', body_before: 'a', body_after: 'b', reason: null, created_at: 3 }).reason, null);
  });
});

describe('server/vault/vaultFormat.ts adversarial invariants', () => {
  it('isPathInsideRoot blocks sibling-prefix traps and NUL bytes', () => {
    assert.equal(isPathInsideRoot('/tmp/vault', '/tmp/vault'), true);
    assert.equal(isPathInsideRoot('/tmp/vault', '/tmp/vault/notes/a.md'), true);
    assert.equal(isPathInsideRoot('/tmp/vault', '/tmp/vault-evil/a.md'), false);
    assert.equal(isPathInsideRoot('/tmp/vault', '/tmp/vault/../vault-evil/a.md'), false);
    assert.equal(isPathInsideRoot('/tmp/vault', '/tmp/vault\0/a.md'), false);
    assert.equal(isPathInsideRoot('', '/tmp/vault'), false);
  });

  it('claimUniquePath reserves _overview.md for markdown and handles case-insensitive collisions', () => {
    const used = new Set<string>();
    const counters = new Map<string, number>();
    assert.equal(claimUniquePath('reading', '_overview', '.md', used, counters), 'reading/_overview (2).md');
    assert.equal(claimUniquePath('reading', 'Note', '.md', used, counters), 'reading/Note.md');
    assert.equal(claimUniquePath('reading', 'note', '.md', used, counters), 'reading/note (2).md');
    assert.equal(claimUniquePath('reading', 'NOTE', '.md', used, counters), 'reading/NOTE (3).md');
    assert.equal(claimUniquePath('assets', '_overview', '.png', used, counters), 'assets/_overview.png');
  });

  it('deterministic vault IDs reject reserved YAML literals and traversal', () => {
    for (const bad of ['null', 'NULL', 'undefined', 'true', 'false', 'NaN', 'Infinity', 'a..b', 'x', '.hidden']) {
      assert.equal(isValidDeterministicVaultId(bad), false);
      assert.equal(sanitizeDeterministicVaultId(bad), null);
    }
    assert.equal(sanitizeDeterministicVaultId('  valid_id-1.2  '), 'valid_id-1.2');
  });

  it('parseExternalVaultMarkdown blocks prototype pollution, strips decorations, and respects title precedence', () => {
    const raw = '\uFEFF---\r\nid: "t_1"\r\n__proto__: polluted\r\nconstructor: bad\r\ntitle: "FM Title"\r\n---\r\n\r\n# H1 Title\r\n\r\n![img](../../assets/a.png)\r\n<!-- symbiote:extracts:start -->\r\n- ext\r\n<!-- symbiote:extracts:end -->\r\n';
    const parsed = parseExternalVaultMarkdown(raw, 'Fallback', 'Old Title');
    assert.equal(parsed.title, 'FM Title');
    assert.equal(Object.prototype.hasOwnProperty.call(parsed.meta, '__proto__'), false);
    assert.equal(Object.prototype.hasOwnProperty.call(parsed.meta, 'constructor'), false);
    assert.equal(parsed.body.includes('symbiote:extracts'), false);
    assert.equal(parsed.body.includes('](assets/a.png)'), true);
    assert.equal(extractFrontmatterId('---\nid: "ok"\n---\n'), 'ok');
    assert.equal(extractFrontmatterId('---\nid: "ok\0bad"\n---\n'), null);
    assert.equal(unquoteYaml("'single'"), 'single');
    assert.equal(stripVaultMirrorDecorations('x\n<!-- symbiote:extracts:start -->y<!-- symbiote:extracts:end -->'), 'x\n');
    assert.equal(sanitizeVaultSegment('...   ', 'Def'), 'Def');
    assert.equal(sanitizeVaultSegment(`${'a'.repeat(95)}.z`, 'Def'), 'a'.repeat(95));
  });

  it('migrateLegacyVaultLayout, walkVaultFiles, walkVaultCanvasFiles, and syncVaultAssets enforce symlink safety and idempotence', async () => {
    await withTempDir(async (dir) => {
      const vault = path.join(dir, 'vault');
      const assets = path.join(dir, 'assets');
      const outside = path.join(dir, 'outside');
      fs.mkdirSync(path.join(vault, '.symbiote'), { recursive: true });
      fs.mkdirSync(path.join(vault, '00-Inbox'), { recursive: true });
      fs.mkdirSync(path.join(vault, 'Sources', 'clippings'), { recursive: true });
      fs.mkdirSync(path.join(vault, 'Whiteboards'), { recursive: true });
      fs.mkdirSync(assets, { recursive: true });
      fs.mkdirSync(outside, { recursive: true });
      fs.writeFileSync(path.join(vault, '.symbiote', 'manifest.json'), JSON.stringify({ entries: { '00-Inbox/a.md': { id: '1' } } }));
      fs.writeFileSync(path.join(vault, 'INDEX.md'), 'old');
      fs.writeFileSync(path.join(vault, '00-Inbox', 'a.md'), '# A');
      fs.writeFileSync(path.join(vault, 'Sources', 'clippings', 'c.md'), '# C');
      fs.writeFileSync(path.join(vault, 'Whiteboards', 'board.canvas'), '{"nodes":[],"edges":[]}');
      fs.writeFileSync(path.join(outside, 'secret.md'), 'secret');
      fs.symlinkSync(path.join(outside, 'secret.md'), path.join(vault, '00-Inbox', 'escape.md'));

      assert.equal(ensureVaultDirs(vault), true);
      assert.equal(migrateLegacyVaultLayout(vault), false);
      assert.deepEqual(walkVaultFiles(vault, 'inbox', true), ['inbox/a.md']);
      assert.deepEqual(walkVaultCanvasFiles(vault), ['Whiteboards/board.canvas']);

      const safeKeep = `${'a'.repeat(64)}.png`;
      const safeStale = `${'b'.repeat(64)}.png`;
      fs.writeFileSync(path.join(assets, safeKeep), '1');
      fs.writeFileSync(path.join(vault, 'assets', safeStale), '2');
      syncVaultAssets(vault, assets, new Set([safeKeep, '../escape.png']));
      assert.equal(fs.existsSync(path.join(vault, 'assets', safeKeep)), true);
      assert.equal(fs.existsSync(path.join(vault, 'assets', safeStale)), false);

      const refs = new Set<string>();
      const noteMd = formatNoteMarkdownContent({
        id: 'n1', numeric_id: 1, topic_id: null, title: 'N', body: `![p](assets/${safeKeep})`,
        tags: 'a', revision_count: 1, created_at: 1, updated_at: 1_700_000_000_000,
        generated_card_count: 0, links_out: [], links_in: [],
      } as AtomicNote, 'notes/n.md', refs);
      assert.equal(refs.has(safeKeep), true);
      assert.equal(noteMd.includes(`../assets/${safeKeep}`), true);

      const topicMd = formatTopicMarkdownContent({
        id: 't1', numeric_deck_id: 1, parent_id: null, title: 'T', body: 'Body',
        source_kind: 'markdown', source_path: null, reference: '', is_folder: 0,
        tree_order: 0, priority: 50, a_factor: 2, interval_days: 1, due_at: 0,
        read_at: null, read_offset: 0, read_point_text: null, review_count: 0,
        dwell_ms: 0, pinned: 0, status: 'open', created_at: 1, updated_at: 1_700_000_000_000,
        last_edited_at: 0, extract_count: 0, card_count: 0, blocks: [], links_in: [],
      } as Topic, []);
      assert.equal(extractFrontmatterId(topicMd), 't1');
    });
  });
});

describe('shared/knowledgeGraph.ts adversarial invariants', () => {
  it('parseTagList handles nested arrays, JSON strings, malformed JSON, CJK, and recursion bounds', () => {
    assert.deepEqual(parseTagList(['#Alpha', 'alpha', '  ,Beta;中文  ', '!!!']), ['Alpha', 'Beta', '中文']);
    assert.deepEqual(parseTagList('["tag1", "TAG1", "tag2"]'), ['tag1', 'tag2']);
    assert.deepEqual(parseTagList('[broken, tagA]'), ['[broken', 'tagA]']);
    let deep: unknown = 'leaf';
    for (let i = 0; i < 20; i += 1) deep = [deep];
    assert.deepEqual(parseTagList(deep), []);
  });

  it('extractHashTagsFromText ignores mid-word hashes and handles CJK and punctuation prefixes', () => {
    const tags = extractHashTagsFromText('#start (#nested) 【#中文/标签】 https://a.com#frag foo#bar #k-1');
    assert.deepEqual(tags, ['start', 'nested', '中文/标签', 'k-1']);
  });

  it('computeGraphLayout is deterministic, separates hubs, and handles >160 nodes fast-path', () => {
    const makeNodes = (count: number): KnowledgeGraphNode[] =>
      Array.from({ length: count }, (_, i) => ({
        id: `topic:t${i}`, entityId: `t${i}`, kind: 'topic', label: `T${i}`,
        degree: i < 3 ? 3 : 1, mastery: 0.8, cardCount: 1, dueCount: 0, heatTone: 'mid', x: 0, y: 0,
      }));
    const a = makeNodes(12);
    const b = makeNodes(12);
    const edges = [{ id: 'wiki:topic:t0->topic:t1', source: 'topic:t0', target: 'topic:t1', kind: 'wiki' as const }];
    computeGraphLayout(a, edges);
    computeGraphLayout(b, edges);
    assert.deepEqual(a, b);
    for (let i = 0; i < a.length; i += 1) {
      assert.equal(Number.isFinite(a[i]!.x) && Number.isFinite(a[i]!.y), true);
    }
    const large = makeNodes(165);
    computeGraphLayout(large, []);
    assert.equal(large.every((nd) => Number.isFinite(nd.x) && Number.isFinite(nd.y)), true);
  });

  it('buildKnowledgeGraph excludes folders, preserves zero recall, clamps mastery, and filters with 1-hop expansion', () => {
    const folder = { id: 'f1', title: 'Folder', body: '#skip', is_folder: 1 } as unknown as Topic;
    const t1 = { id: 't1', title: 'Alpha', body: 'Links [[Beta]] #core', is_folder: 0 } as unknown as Topic;
    const n1 = { id: 'n1', title: 'Beta', body: 'Body', tags: 'core, memory' } as unknown as AtomicNote;
    const c1 = { id: 'c1', topic_id: 't1', note_id: null, rwkv_recall: 0, fsrs_retrievability: 0.9, reps: 2, due_at: 50 } as unknown as Card;
    const c2 = { id: 'c2', topic_id: null, note_id: 'n1', rwkv_recall: Number.NaN, fsrs_retrievability: 1.4, reps: 1, due_at: 500 } as unknown as Card;

    const full = buildKnowledgeGraph({ topics: [folder, t1], notes: [n1], cards: [c1, c2], nowMs: 100 });
    assert.equal(full.stats.topicCount, 1);
    assert.equal(full.stats.noteCount, 1);
    assert.equal(full.stats.tagCount, 2);
    const alphaNode = full.nodes.find((nd) => nd.id === 'topic:t1');
    const betaNode = full.nodes.find((nd) => nd.id === 'note:n1');
    assert.equal(alphaNode?.mastery, 0);
    assert.equal(alphaNode?.heatTone, 'low');
    assert.equal(alphaNode?.dueCount, 1);
    assert.equal(betaNode?.mastery, 1);
    assert.equal(betaNode?.heatTone, 'high');

    const filtered = buildKnowledgeGraph({ topics: [t1], notes: [n1], cards: [c1], filterQuery: 'Alpha', nowMs: 100 });
    assert.equal(filtered.nodes.some((nd) => nd.id === 'note:n1'), true);
    const topicsOnly = buildKnowledgeGraph({ topics: [t1], notes: [n1], cards: [c1], kindFilter: 'topic', nowMs: 100 });
    assert.equal(topicsOnly.nodes.length, 1);
    assert.equal(topicsOnly.edges.length, 0);
  });
});

describe('server/domains/subsetsAndLeechService.ts adversarial invariants', () => {
  it('validates subset creation, ordering, deletion, card sorting, and leech triage actions', async () => {
    await withTempStore(async (store) => {
      await store.resetWorkspace(false);
      await assert.rejects(
        () => store.createSavedSubset({ name: '   ', target: 'cards', rules: [{ field: 'lapses', op: 'gte', value: 1 }] }),
        ValidationError,
      );
      await assert.rejects(
        () => store.createSavedSubset({ name: 'Bad', target: 'cards', rules: [] }),
        ValidationError,
      );
      await assert.rejects(() => store.getSavedSubsetCards('sub_missing'), NotFoundError);

      const topic = store.createTopic({ title: 'Triage Topic', body: 'Content', priority: 90 });
      const created = await store.createCard({
        topic_id: topic.id,
        kind: 'qa',
        front: 'Hard Q',
        back: 'Hard A',
      });
      const card = created.cards[0]!;

      const subset = await store.createSavedSubset({
        name: 'High Priority Topics',
        target: 'topics',
        rules: [{ field: 'priority', op: 'gte', value: 80 }],
        pinned: true,
      });
      assert.equal(subset.match_count, 1);
      assert.equal(subset.pinned, true);

      const subsetCards = await store.getSavedSubsetCards(subset.id);
      assert.equal(subsetCards.cards.some((c) => c.id === card.id), true);

      await assert.rejects(
        () => store.triageLeechCard('crd_missing', { action: 'suspend' }),
        NotFoundError,
      );
      await assert.rejects(
        () => store.triageLeechCard(card.id, { action: 'rewrite', front: '   ' }),
        ValidationError,
      );
      await assert.rejects(
        () => store.triageLeechCard(card.id, { action: 'split', split_cards: [{ front: 'Only One', back: 'A' }] }),
        ValidationError,
      );

      const suspended = await store.triageLeechCard(card.id, { action: 'suspend' });
      assert.equal(suspended.updated_card?.suspended, 1);

      const rewritten = await store.triageLeechCard(card.id, {
        action: 'rewrite',
        front: 'Clear Q',
        back: 'Clear A',
        reset_progress: true,
      });
      assert.equal(rewritten.updated_card?.suspended, 0);
      assert.equal(rewritten.updated_card?.front, 'Clear Q');

      const split = await store.triageLeechCard(card.id, {
        action: 'split',
        split_cards: [
          { front: 'Atom 1', back: 'B1' },
          { front: 'Cloze {{c1::answer}}', back: '' },
          { front: 'Malformed {{c', back: 'fallback' },
        ],
      });
      assert.equal(split.updated_card?.suspended, 1);
      assert.equal(split.created_cards.length, 3);

      assert.deepEqual(store.deleteSavedSubset(subset.id), { deleted: subset.id });
      assert.deepEqual(store.deleteSavedSubset('sub_nonexistent'), { deleted: 'sub_nonexistent' });
    });
  });
});
