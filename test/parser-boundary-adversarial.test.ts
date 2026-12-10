import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ANKI_CLOZE_RE,
  clozeBracketPreview,
  clozeToPlain,
  detectEditTemplateTrigger,
  extractPortalRefs,
  extractWikiLinks,
  isRoamComponentToken,
  normalizeClozeSyntax,
  parseAliases,
  parseClozeCards,
  parseMarkdownImport,
  parseNoteInlineCards,
  parseRoamAttributeLine,
  parseRoamAttributes,
  plainText,
  roamAttributesToRecord,
  segmentClozeTemplate,
} from '../shared/parser.ts';

describe('shared/parser adversarial and boundary invariants', () => {
  it('handles malformed, unclosed, empty-answer, and Roam component tokens safely', () => {
    assert.equal(parseClozeCards('unclosed {{hello').length, 0);
    assert.equal(parseClozeCards('empty {{c1::   }}').length, 0);
    assert.equal(parseClozeCards('{{TODO}} {{DONE}} {{[[Page]]}} {{query: foo}} {{calc: 1+2}}').length, 0);
    assert.equal(isRoamComponentToken('  TODO  '), true);
    assert.equal(isRoamComponentToken('[[Page]]'), true);
    assert.equal(isRoamComponentToken('calc: 2+2'), true);
    assert.equal(isRoamComponentToken('mitochondria'), false);

    const zeroIdx = parseClozeCards('{{c0::zero}}');
    assert.equal(zeroIdx.length, 1);
    assert.equal(zeroIdx[0]!.clozeIndex, 1);
    assert.equal(zeroIdx[0]!.plainAnswer, 'zero');
  });

  it('normalizes mixed explicit and shorthand clozes and preserves segmentClozeTemplate round-trip', () => {
    const raw = 'Lead {{c2::beta::hint}} mid {{alpha}} tail {{TODO}}';
    const normalized = normalizeClozeSyntax(raw);
    assert.equal(normalized, 'Lead {{c2::beta::hint}} mid {{c3::alpha}} tail {{TODO}}');

    const segs = segmentClozeTemplate(raw, 2);
    const reconstructed = segs
      .map((s) => (s.type === 'text' ? s.text : s.answer))
      .join('');
    assert.equal(reconstructed, clozeToPlain(raw));
    const clozeSegs = segs.filter((s) => s.type === 'cloze');
    assert.equal(clozeSegs.length, 2);
    assert.equal(clozeSegs[0]!.isTarget, true);
    assert.equal(clozeSegs[1]!.isTarget, false);

    assert.equal(clozeBracketPreview('A {{x}} B'), 'A [x] B');
    assert.equal(plainText('See [[Target#Sec|Alias]] and {{c1::ans::h}}'), 'See Alias and ans');
  });

  it('resets global regex lastIndex cleanly across repeated calls', () => {
    ANKI_CLOZE_RE.lastIndex = 999;
    const specs = parseClozeCards('{{c1::first}} and {{c2::second}}');
    assert.equal(specs.length, 2);
    assert.equal(specs[0]!.plainAnswer, 'first');
    assert.equal(specs[1]!.plainAnswer, 'second');
  });

  it('parseNoteInlineCards respects code fences, inline backticks, Roam attributes, and breadcrumb stack', () => {
    const body = [
      '# Chapter 1',
      '- Parent Topic',
      '  - `code :: ignored`',
      '  - Author:: Andy Clark',
      '  - Term :: Definition',
      '  - Left <-> Right',
      '  - Ans << Question',
      '  - Q >> A',
      '  - Steps ;;',
      '    - Step A',
      '    - Step B',
      '```',
      '- InsideFence :: MustNotParse',
      '```',
      '- Unindented >> AfterFence',
    ].join('\r\n');

    const cards = parseNoteInlineCards('note_1', body);
    assert.equal(cards.length, 7);
    assert.equal(cards[0]!.kind, 'concept');
    assert.equal(cards[0]!.front, 'Term');
    assert.equal(cards[0]!.contextBreadcrumb, 'Chapter 1 ▸ Parent Topic');
    assert.equal(cards[1]!.syncKey.includes(':bi-fwd:'), true);
    assert.equal(cards[2]!.syncKey.includes(':bi-rev:'), true);
    assert.equal(cards[3]!.front, 'Question');
    assert.equal(cards[3]!.back, 'Ans');
    assert.equal(cards[4]!.front, 'Q');
    assert.equal(cards[4]!.back, 'A');
    assert.equal(cards[5]!.front, 'Steps（共 2 项）');
    assert.equal(cards[5]!.back, '1. Step A\n2. Step B');
    assert.equal(cards[6]!.front, 'Unindented');
    assert.equal(cards[6]!.contextBreadcrumb, 'Chapter 1');

    const cardsAgain = parseNoteInlineCards('note_1', body);
    assert.deepEqual(
      cards.map((c) => c.syncKey),
      cardsAgain.map((c) => c.syncKey),
    );
  });

  it('parseMarkdownImport handles CRLF, frontmatter quotes, duplicate H1, and fallback title', () => {
    const imported = parseMarkdownImport(
      '---\r\ntitle: "My Title"\r\nreference: \'https://example.com\'\r\n---\r\n# My Title\r\n\r\nBody text',
      'Fallback',
    );
    assert.deepEqual(imported, {
      title: 'My Title',
      body: 'Body text',
      reference: 'https://example.com',
    });

    const keepDiffH1 = parseMarkdownImport(
      '---\ntitle: Front Title\n---\n# Section H1\n\nContent',
      'Fallback',
    );
    assert.equal(keepDiffH1.title, 'Front Title');
    assert.equal(keepDiffH1.body, '# Section H1\n\nContent');

    const fallback = parseMarkdownImport('   \n  ', 'Untitled');
    assert.deepEqual(fallback, { title: 'Untitled', body: '', reference: '' });
  });

  it('extracts wikilinks, portal refs within bounds, aliases, Roam attributes, and edit triggers', () => {
    assert.deepEqual(
      extractWikiLinks('[[Alpha]] [[Alpha#H1|A]] [[Beta|B]] [[  ]]'),
      ['Alpha', 'Beta'],
    );
    assert.deepEqual(
      extractPortalRefs('((abc)) ((abcd)) ((valid_ref-1)) ((bad char)) ((' + 'a'.repeat(65) + '))'),
      ['abcd', 'valid_ref-1'],
    );
    assert.deepEqual(parseAliases('a, b，c; d；a\n e '), ['a', 'b', 'c', 'd', 'e']);

    assert.equal(parseRoamAttributeLine('Concept :: Definition'), null);
    const attrs = parseRoamAttributes('Author:: [[Andy Clark]]\n```\nSkip:: Yes\n```\n- Year:: {{2024}}');
    assert.equal(attrs.length, 2);
    assert.equal(attrs[0]!.plainValue, 'Andy Clark');
    assert.equal(attrs[0]!.hasCloze, false);
    assert.equal(attrs[1]!.hasCloze, true);
    assert.deepEqual(roamAttributesToRecord(attrs), { Author: 'Andy Clark', Year: '2024' });

    assert.deepEqual(detectEditTemplateTrigger(';;'), { query: '', triggerIndex: 0 });
    assert.deepEqual(detectEditTemplateTrigger('hello ;;card'), { query: 'card', triggerIndex: 6 });
    assert.equal(detectEditTemplateTrigger('word;;card'), null);
  });
});
