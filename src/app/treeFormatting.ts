import { ANKI_CLOZE_RE, normalizeClozeSyntax } from '../../shared/parser.ts';
import type { Card, Extract, Topic } from '../../shared/types.ts';

export type LibraryNodeKind = 'folder' | 'document' | 'extract' | 'card';
export type LibraryCardKind = 'cloze' | 'qa' | 'occlusion';

export interface LibraryNode {
  kind: LibraryNodeKind;
  id: string;
  title: string;
  topic: Topic;
  extract?: Extract;
  card?: Card;
  cardKind?: LibraryCardKind;
  parentTopicId?: string;
  cardTag?: string;
  cardAnswerPreview?: string;
  children: LibraryNode[];
  docCount: number;
  cardCount: number;
  extractCount: number;
}

type TopicWithOptionalExtractMeta = Topic & {
  kind?: string;
  source_extract_id?: string | null;
};

function stripInlineMarkup(raw: string): string {
  return raw
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '[图]')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`~#>]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripClozeMarkup(raw: string): string {
  ANKI_CLOZE_RE.lastIndex = 0;
  return stripInlineMarkup(
    normalizeClozeSyntax(raw).replace(ANKI_CLOZE_RE, (_full, _idx, ans: string) =>
      (ans ?? '').trim(),
    ),
  );
}

export function resolveLibraryCardKind(kind: Card['kind']): LibraryCardKind {
  if (kind === 'cloze') return 'cloze';
  if (kind === 'occlusion') return 'occlusion';
  return 'qa';
}

export function classifyTopicTreeKind(
  topic: Topic,
  parentKind: 'folder' | 'document' | 'extract' | null,
): 'folder' | 'document' | 'extract' {
  if (topic.is_folder) return 'folder';
  const meta = topic as TopicWithOptionalExtractMeta;
  if (meta.kind === 'extract' || Boolean(meta.source_extract_id)) return 'extract';
  if (parentKind === 'document' || parentKind === 'extract') return 'extract';
  if (topic.reference.trim().startsWith('摘自：')) return 'extract';
  return 'document';
}

export function formatExtractTreeTitle(extract: Extract): string {
  const clean = stripClozeMarkup(extract.text || '');
  if (clean) return clean.slice(0, 88);
  const note = stripInlineMarkup(extract.note_annotation || '');
  return note ? note.slice(0, 88) : '摘录片段';
}

export function formatCardTreeLabel(card: Card): {
  tag: string;
  title: string;
  answerPreview: string;
} {
  if (card.kind === 'cloze') {
    const normalized = normalizeClozeSyntax(card.front || '');
    const targetIdx = Math.max(1, Number(card.cloze_index) || 1);
    let targetAnswer = '';
    ANKI_CLOZE_RE.lastIndex = 0;
    const masked = normalized.replace(
      ANKI_CLOZE_RE,
      (_full, idxStr: string, ans: string, hint?: string) => {
        const idx = Number.parseInt(idxStr, 10) || 1;
        const cleanAns = (ans ?? '').trim();
        if (idx === targetIdx) {
          if (!targetAnswer) targetAnswer = cleanAns;
          return hint?.trim() ? `[${hint.trim()}]` : '[…]';
        }
        return cleanAns;
      },
    );
    const answer = stripInlineMarkup(targetAnswer || card.back || '');
    const cleanMasked = stripInlineMarkup(masked);
    const title = answer
      ? `${answer} · ${cleanMasked}`.slice(0, 88)
      : cleanMasked.slice(0, 88) || `挖空卡 #${card.numeric_id}`;
    return {
      tag: `c${targetIdx}`,
      title,
      answerPreview: answer,
    };
  }

  if (card.kind === 'occlusion') {
    const cleanBack = stripInlineMarkup(card.back || '');
    return {
      tag: '图',
      title: (cleanBack || `图像遮挡卡 #${card.numeric_id}`).slice(0, 88),
      answerPreview: cleanBack,
    };
  }

  if (card.kind === 'vocab') {
    const frontClean = stripClozeMarkup(card.front || '');
    const backClean = stripInlineMarkup(card.back || '');
    const title = (backClean || frontClean || `词卡 #${card.numeric_id}`).slice(0, 88);
    return {
      tag: '词',
      title,
      answerPreview: backClean,
    };
  }

  const qClean = stripClozeMarkup(card.front || '');
  const aClean = stripInlineMarkup(card.back || '');
  return {
    tag: '问',
    title: (qClean || aClean || `问答卡 #${card.numeric_id}`).slice(0, 88),
    answerPreview: aClean,
  };
}

export function treeNodeKindTooltip(node: LibraryNode): string {
  if (node.kind === 'folder') return '文件夹';
  if (node.kind === 'document') return '文档';
  if (node.kind === 'extract') return '摘录';
  if (node.cardKind === 'cloze') return '完形卡片';
  if (node.cardKind === 'occlusion') return '图像遮挡卡片';
  return '问答卡片';
}

export function treeNodeTitleTooltip(node: LibraryNode): string {
  if (node.kind === 'card') {
    if (node.cardAnswerPreview && !node.title.includes(node.cardAnswerPreview)) {
      return `${node.title}\n答案：${node.cardAnswerPreview}`;
    }
    return node.title;
  }
  if (node.extract) {
    return node.extract.note_annotation
      ? `${node.extract.text}\n批注：${node.extract.note_annotation}`
      : node.extract.text;
  }
  return node.title;
}

const ZH_COLLATOR = new Intl.Collator('zh-CN');

export const byTitle = (a: LibraryNode, b: LibraryNode) =>
  ZH_COLLATOR.compare(a.title, b.title) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

