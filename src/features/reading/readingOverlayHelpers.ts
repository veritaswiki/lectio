import { deriveChildExtractTitle } from '../../../shared/knowledgeTree.ts';
import { formatClozeToken } from '../../../shared/syntaxBuilders.ts';
import type { Extract, Topic } from '../../../shared/types.ts';
import type { CardComposerState } from './ReadingMargin.tsx';
import type { SelectionState } from './SelectionBar.tsx';

export function normalizeExcerptText(text: string): string {
  return text.replace(/[#>*`[\]]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function parseSafeBlockIndex(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return 0;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : 0;
}

export function buildClozeDraft(blockText: string | undefined, selectedText: string): string {
  const raw = blockText ?? selectedText;
  const clozeToken = formatClozeToken(selectedText);
  return raw.includes(selectedText) ? raw.replace(selectedText, clozeToken) : clozeToken;
}

export function buildComposerFromSelection(
  mode: 'cloze' | 'qa',
  selection: SelectionState,
  blocks: readonly string[],
): CardComposerState {
  return {
    mode,
    blockIndex: selection.blockIndex,
    blockUid: selection.blockUid,
    extractId: null,
    clozeText: mode === 'cloze' ? buildClozeDraft(blocks[selection.blockIndex], selection.text) : selection.text,
    qaFront: '',
    qaBack: selection.text,
  };
}

export function buildComposerFromExtract(ex: Extract): CardComposerState {
  return {
    mode: 'cloze',
    blockIndex: Math.max(0, ex.block_index),
    blockUid: ex.block_uid,
    extractId: ex.id,
    clozeText: ex.text,
    qaFront: '',
    qaBack: ex.text,
  };
}

export function findMatchingChildTopic(
  ex: Extract,
  topic: Topic,
  topics: readonly Topic[],
): Topic | undefined {
  const expectedTitle = deriveChildExtractTitle(ex.text, topic.title);
  const expectedNorm = normalizeExcerptText(expectedTitle).replace(/…$/, '');
  const excerptNorm = normalizeExcerptText(ex.text);
  const childCandidates = topics.filter((item) => item.parent_id === topic.id && !item.is_folder);
  const exact = childCandidates.find((item) => item.title.trim() === expectedTitle.trim());
  if (exact) return exact;
  return childCandidates.find((item) => {
    const itemTitleNorm = normalizeExcerptText(item.title).replace(/…$/, '');
    if (itemTitleNorm && expectedNorm && itemTitleNorm === expectedNorm) return true;
    if (item.body && excerptNorm.length >= 8 && normalizeExcerptText(item.body).startsWith(excerptNorm.slice(0, 48))) {
      return true;
    }
    return itemTitleNorm.length >= 8 && excerptNorm.startsWith(itemTitleNorm);
  });
}
