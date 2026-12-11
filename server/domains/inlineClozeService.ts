import { applyInlineClozeToText } from '../../shared/inlineCloze.ts';
import type { Card, Topic } from '../../shared/types.ts';
import type { StoreContext } from '../db/context.ts';
import { NotFoundError, ValidationError } from '../errors.ts';
import { parseTopicVaultClozeCards, syncTopicVaultClozeCards } from '../vault/vaultSync.ts';
import { listCardsWithLiveRecall } from './cardsService.ts';
import { getTopic, updateTopic } from './topicsService.ts';

export interface CreateInlineClozeInput {
  selected_text: string;
  block_index?: number;
  block_uid?: string | null;
  hint?: string;
}

export interface CreateInlineClozeResult {
  topic: Topic;
  cards: Card[];
  created_count: number;
  deduplicated: boolean;
  cloze_token: string;
  sync_key: string;
}

const MAX_INLINE_CLOZE_CHARS = 2000;
const MAX_HINT_CHARS = 240;

function splitBodyBlocks(body: string): string[] {
  if (!body.trim()) return [];
  return body
    .split(/\n{2,}/)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0);
}

function resolveTargetBlockIndex(
  topic: Topic,
  blocks: readonly string[],
  selectedText: string,
  blockIndex?: number,
  blockUid?: string | null,
): number {
  if (blockUid && topic.blocks) {
    const matched = topic.blocks.find((b) => b.uid === blockUid);
    if (matched && matched.ord >= 0 && matched.ord < blocks.length) {
      return matched.ord;
    }
  }
  if (
    typeof blockIndex === 'number' &&
    Number.isInteger(blockIndex) &&
    blockIndex >= 0 &&
    blockIndex < blocks.length
  ) {
    return blockIndex;
  }
  const byContent = blocks.findIndex((b) => b.includes(selectedText));
  return byContent >= 0 ? byContent : 0;
}

function isCodeFenceBlock(block: string): boolean {
  const trimmed = block.trim();
  return trimmed.startsWith('```') || trimmed.startsWith('~~~');
}

export async function createInlineCloze(
  ctx: StoreContext,
  topicId: string,
  input: CreateInlineClozeInput,
): Promise<CreateInlineClozeResult> {
  const selectedText = String(input.selected_text ?? '').trim();
  if (!selectedText) {
    throw new ValidationError('selected_text cannot be empty');
  }
  if (selectedText.length > MAX_INLINE_CLOZE_CHARS) {
    throw new ValidationError(`selected_text exceeds max length (${MAX_INLINE_CLOZE_CHARS})`);
  }
  const hint = input.hint !== undefined ? String(input.hint).trim() : undefined;
  if (hint && hint.length > MAX_HINT_CHARS) {
    throw new ValidationError(`hint exceeds max length (${MAX_HINT_CHARS})`);
  }

  const topic = getTopic(ctx, topicId);
  if (!topic) {
    throw new NotFoundError(`Topic not found: ${topicId}`);
  }
  if (topic.is_folder) {
    throw new ValidationError('Cannot create inline cloze on a folder topic');
  }

  const blocks = splitBodyBlocks(topic.body);
  let nextBody = topic.body;
  let clozeToken = '';
  let alreadyClozed = false;

  if (blocks.length === 0) {
    const applied = applyInlineClozeToText('', selectedText, hint);
    nextBody = applied.updatedText;
    clozeToken = applied.clozeToken;
    alreadyClozed = applied.alreadyClozed;
  } else {
    const targetIdx = resolveTargetBlockIndex(
      topic,
      blocks,
      selectedText,
      input.block_index,
      input.block_uid,
    );
    const targetBlock = blocks[targetIdx]!;
    if (isCodeFenceBlock(targetBlock)) {
      throw new ValidationError('Cannot create inline cloze inside a code fence block');
    }
    const applied = applyInlineClozeToText(targetBlock, selectedText, hint);
    clozeToken = applied.clozeToken;
    alreadyClozed = applied.alreadyClozed;
    if (!alreadyClozed) {
      const updatedBlocks = blocks.slice();
      updatedBlocks[targetIdx] = applied.updatedText;
      nextBody = updatedBlocks.join('\n\n');
    }
  }

  const updatedTopic = alreadyClozed
    ? topic
    : updateTopic(ctx, topic.id, { body: nextBody });

  const newRegs = syncTopicVaultClozeCards(ctx, updatedTopic);
  if (newRegs.length > 0) {
    await ctx.engine.registerCards(newRegs);
    ctx.bumpPredictionEpoch();
    ctx.scheduleVaultSync();
  }

  const parsedSpecs = parseTopicVaultClozeCards(updatedTopic.id, updatedTopic.body);
  const normSelected = selectedText.replace(/\s+/g, ' ').toLowerCase();
  const matchedSpec =
    parsedSpecs.find((s) => s.back.replace(/\s+/g, ' ').trim().toLowerCase() === normSelected) ??
    parsedSpecs[parsedSpecs.length - 1] ??
    null;

  const syncKey = matchedSpec?.syncKey ?? `vault-cloze:${updatedTopic.id}:inline`;
  const allCards = await listCardsWithLiveRecall(ctx, Date.now());
  const topicClozeCards = allCards.filter(
    (c) => c.topic_id === updatedTopic.id && c.sync_key === syncKey,
  );

  return {
    topic: getTopic(ctx, updatedTopic.id) ?? updatedTopic,
    cards: topicClozeCards,
    created_count: newRegs.length,
    deduplicated: alreadyClozed || newRegs.length === 0,
    cloze_token: clozeToken,
    sync_key: syncKey,
  };
}
