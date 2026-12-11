import { segmentClozeTemplate } from '../../../shared/parser.ts';
import type { Card } from '../../../shared/types.ts';

export interface ClozeReadableSegment {
  kind: 'plain' | 'cloze';
  text: string;
  index?: number;
  hint?: string;
  isTarget?: boolean;
}

export interface CardEditorCopy {
  frontLabel: string;
  frontPlaceholder: string;
  backLabel: string;
  backPlaceholder: string;
  frontRows: number;
}

const DEFAULT_COPY: CardEditorCopy = {
  frontLabel: '问题 / 提示（正面）',
  frontPlaceholder: '输入卡片正面问题或上下文…',
  backLabel: '完整解答与补充说明（背面）',
  backPlaceholder: '输入完整答案、解释或 #标签…',
  frontRows: 4,
};

const COPY_OVERRIDES: Partial<Record<Card['kind'], Partial<CardEditorCopy>>> = {
  cloze: {
    frontLabel: '挖空卡片正文（支持快捷挖空与提示）',
    frontPlaceholder: '输入完整句子并选中关键词生成挖空…',
    backLabel: '补充说明与笔记',
    backPlaceholder: '补充记忆线索、反例、推导或 #标签…',
    frontRows: 5,
  },
  occlusion: { backLabel: '遮罩目标答案与补充说明' },
  vocab: { frontLabel: '词条与原句语境（正面）', backLabel: '释义、词源与例句（背面）' },
};

export function parseClozeReadableSegments(front: string, targetIdx: number): ClozeReadableSegment[] {
  return segmentClozeTemplate(front, targetIdx).map((seg): ClozeReadableSegment =>
    seg.type === 'text'
      ? { kind: 'plain', text: seg.text }
      : {
          kind: 'cloze',
          text: seg.answer.trim(),
          index: seg.clozeIndex,
          hint: seg.hint ?? undefined,
          isTarget: seg.isTarget,
        },
  );
}

export function extractInlineTags(text: string): string[] {
  const matches = text.match(/(?:^|\s)#([\p{L}\p{N}_/-]{1,32})/gu);
  if (!matches) return [];
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const raw of matches) {
    const cleaned = raw.trim().replace(/^#/, '');
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      tags.push(cleaned);
    }
  }
  return tags;
}

export function normalizeInlineTag(raw: string): string {
  return raw.trim().replace(/^#+/, '').trim().replace(/\s+/g, '-');
}

export function appendInlineTagToBack(
  backDraft: string,
  rawTag: string,
  detectedTags: readonly string[],
): string | null {
  const normalized = normalizeInlineTag(rawTag);
  if (!normalized || detectedTags.includes(normalized)) return null;
  const token = `#${normalized}`;
  return backDraft.trim() ? `${backDraft.trimEnd()} ${token}` : token;
}

export function isCardDraftDirty(
  card: Pick<Card, 'kind' | 'front' | 'back'>,
  frontDraft: string,
  backDraft: string,
): boolean {
  return card.kind === 'occlusion'
    ? backDraft !== card.back
    : frontDraft !== card.front || backDraft !== card.back;
}

export function resolveSaveStatusText(state: {
  saving: boolean;
  dirty: boolean;
  lastSavedAt: number | null;
}): string {
  if (state.saving) return '保存中…';
  if (state.dirty) return '未保存';
  return state.lastSavedAt !== null ? '已自动保存' : '';
}

export function resolveCardEditorCopy(kind: Card['kind']): CardEditorCopy {
  return { ...DEFAULT_COPY, ...COPY_OVERRIDES[kind] };
}
