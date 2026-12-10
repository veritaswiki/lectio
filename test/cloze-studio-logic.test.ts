import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  addHintToClozeSelection,
  buildCardSubmitPayload,
  buildClozePreviewSegments,
  buildOverlappingClozeText,
  canSubmitCard,
  extractOverlapCandidateItems,
  wrapClozeSelection,
} from '../src/features/reading/clozeStudioLogic.ts';

describe('src/features/reading/clozeStudioLogic boundary & adversarial tests', () => {
  it('builds preview segments with blank, hint, answer, and other cloze kinds', () => {
    const tpl = 'The {{c1::mitochondria::organelle}} produces {{c2::ATP}}.';
    const front = buildClozePreviewSegments(tpl, 1, false);
    assert.deepEqual(
      front.map((s) => [s.kind, s.text]),
      [
        ['plain', 'The '],
        ['blank', '[organelle]'],
        ['plain', ' produces '],
        ['other', 'ATP'],
        ['plain', '.'],
      ],
    );

    const back = buildClozePreviewSegments(tpl, 1, true);
    assert.equal(back.find((s) => s.kind === 'answer')?.text, 'mitochondria');

    const noHint = buildClozePreviewSegments('Value is {{c1::42}}', 1, false);
    assert.equal(noHint.find((s) => s.kind === 'blank')?.text, '[…]');
  });

  it('extracts overlap candidates from multi-line lists and punctuation-delimited enumerations', () => {
    assert.deepEqual(extractOverlapCandidateItems('   '), []);
    assert.deepEqual(
      extractOverlapCandidateItems('1. {{c1::Alpha}}\n2. Beta\n- Gamma'),
      ['Alpha', 'Beta', 'Gamma'],
    );
    assert.deepEqual(extractOverlapCandidateItems('感知、记忆，思考；决策'), [
      '感知',
      '记忆',
      '思考',
      '决策',
    ]);
    assert.deepEqual(extractOverlapCandidateItems('a, b'), []);
  });

  it('clamps reversed, negative, NaN, and out-of-bounds selection ranges in wrapClozeSelection', () => {
    assert.equal(wrapClozeSelection('Hello world', 5, 5, 0, false), null);
    assert.equal(wrapClozeSelection('Hello   world', 5, 8, 0, false), null);

    const reversed = wrapClozeSelection('Hello world', 11, 6, 0, false);
    assert.ok(reversed);
    assert.equal(reversed.nextText, 'Hello {{c1::world}}');
    assert.equal(reversed.clozeIndex, 1);
    assert.equal(reversed.selectionStart, 'Hello {{c1::world}}'.length);

    const sameIdx = wrapClozeSelection('Alpha Beta', 0, 5, 2, true);
    assert.ok(sameIdx);
    assert.equal(sameIdx.nextText, '{{c2::Alpha}} Beta');
    assert.equal(sameIdx.clozeIndex, 2);

    const clamped = wrapClozeSelection('Hi', -10, 999, Number.NaN, false);
    assert.ok(clamped);
    assert.equal(clamped.nextText, '{{c1::Hi}}');
  });

  it('adds hints to selection or latest hintless cloze and preserves XSS/emoji text literally', () => {
    const withSel = addHintToClozeSelection('A <script>alert(1)</script> 🚀', 2, 27, 0);
    assert.ok(withSel);
    assert.equal(withSel.nextText, 'A {{c1::<script>alert(1)</script>::提示}} 🚀');

    const appendLatest = addHintToClozeSelection('{{c1::foo}} and {{c2::bar}}', 0, 0, 2);
    assert.ok(appendLatest);
    assert.equal(appendLatest.nextText, '{{c1::foo}} and {{c2::bar::提示}}');

    const alreadyHinted = addHintToClozeSelection('{{c1::foo::h}}', 0, 0, 1);
    assert.equal(alreadyHinted, null);
  });

  it('caps overlapping cloze generation at 6 items and validates submit payloads', () => {
    assert.equal(buildOverlappingClozeText(['only-one']), null);
    const overlapped = buildOverlappingClozeText(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
    assert.ok(overlapped);
    assert.equal(overlapped.split('\n').length, 6);
    assert.ok(overlapped.includes('6. {{c6::f}}'));
    assert.ok(!overlapped.includes('c7'));

    assert.equal(
      canSubmitCard({ mode: 'cloze', clozeText: '  ', clozeCount: 1, qaFront: '', qaBack: '' }),
      false,
    );
    assert.equal(
      canSubmitCard({ mode: 'qa', clozeText: '', clozeCount: 0, qaFront: 'Q', qaBack: '  ' }),
      false,
    );
    assert.deepEqual(
      buildCardSubmitPayload({
        mode: 'qa',
        clozeText: '',
        clozeCount: 0,
        qaFront: '  What is FSRS?  ',
        qaBack: '  Memory model  ',
      }),
      { kind: 'qa', front: 'What is FSRS?', back: 'Memory model' },
    );
  });
});
