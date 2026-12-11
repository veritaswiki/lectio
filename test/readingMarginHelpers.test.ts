import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildMarginTabMeta,
  countActiveExtracts,
  findActiveOutlineBlockIndex,
  formatNoteSeedQuote,
  getDockClassName,
  getDockResizeDescriptor,
} from '../src/features/reading/readingMarginHelpers.ts';

describe('readingMarginHelpers boundary & adversarial tests', () => {
  it('findActiveOutlineBlockIndex handles empty, unsorted, duplicate, negative, and non-finite inputs', () => {
    assert.equal(findActiveOutlineBlockIndex([], 5), null);
    assert.equal(findActiveOutlineBlockIndex([{ blockIndex: 2 }], Number.NaN), null);
    assert.equal(findActiveOutlineBlockIndex([{ blockIndex: 2 }], Number.POSITIVE_INFINITY), null);
    assert.equal(findActiveOutlineBlockIndex([{ blockIndex: 5 }, { blockIndex: 10 }], 2), null);

    const unsorted = [
      { blockIndex: 20 },
      { blockIndex: 4 },
      { blockIndex: 12 },
      { blockIndex: 12 },
      { blockIndex: Number.NaN },
    ];
    assert.equal(findActiveOutlineBlockIndex(unsorted, 12), 12);
    assert.equal(findActiveOutlineBlockIndex(unsorted, 19), 12);
    assert.equal(findActiveOutlineBlockIndex(unsorted, 25), 20);
    assert.equal(findActiveOutlineBlockIndex(unsorted, -1), null);
  });

  it('formatNoteSeedQuote normalizes LF/CRLF/CR and returns empty string for blank input', () => {
    assert.equal(formatNoteSeedQuote('', 'Topic'), '');
    assert.equal(formatNoteSeedQuote('   \r\n\t  ', 'Topic'), '');
    assert.equal(
      formatNoteSeedQuote('Line 1\r\nLine 2\rLine 3', 'FSRS'),
      '> Line 1\n> Line 2\n> Line 3\n\n来源：[[FSRS]]\n\n',
    );
  });

  it('countActiveExtracts excludes other topics and dropped extracts', () => {
    const extracts = [
      { topic_id: 't1', status: 'active' },
      { topic_id: 't1', status: 'dropped' },
      { topic_id: 't2', status: 'active' },
      { topic_id: 't1', status: 'promoted' },
    ];
    assert.equal(countActiveExtracts(extracts, 't1'), 2);
    assert.equal(countActiveExtracts(extracts, 't3'), 0);
  });

  it('getDockResizeDescriptor, getDockClassName, and buildMarginTabMeta preserve exact dock/tab contracts', () => {
    assert.equal(getDockResizeDescriptor('float', 360, 280), null);
    assert.deepEqual(getDockResizeDescriptor('right', 400, 280), {
      axis: 'width',
      label: '调整右侧研读栏宽度',
      value: 400,
      min: 280,
      max: 560,
      edge: 'left',
      defaultValue: 360,
    });
    assert.deepEqual(getDockResizeDescriptor('bottom', 400, 300), {
      axis: 'height',
      label: '调整底部研读栏高度',
      value: 300,
      min: 180,
      max: 520,
      edge: 'top',
      defaultValue: 280,
    });
    assert.deepEqual(getDockResizeDescriptor('left', 320, 280), {
      axis: 'width',
      label: '调整左侧研读栏宽度',
      value: 320,
      min: 280,
      max: 560,
      edge: 'right',
      defaultValue: 360,
    });

    assert.equal(getDockClassName('left'), ' is-dock-left');
    assert.equal(getDockClassName('bottom'), ' is-dock-bottom');
    assert.equal(getDockClassName('right'), '');
    assert.equal(getDockClassName('float'), '');

    const meta = buildMarginTabMeta({ extracts: 3, vocab: 7, outline: 2 });
    assert.equal(meta.extracts.count, 3);
    assert.equal(meta.vocab.count, 7);
    assert.equal(meta.note.count, undefined);
    assert.equal(meta.outline.count, 2);
  });
});
