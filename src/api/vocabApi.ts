import type {
  Card,
  VocabLevel,
  VocabLookup,
  VocabPayload,
  VocabStatus,
  VocabWord,
} from '../../shared/types.ts';
import { patchJson, postJson, request, withQuery } from './http.ts';

export const vocabApi = {
  getVocab: (topicId?: string | null) =>
    request<VocabPayload>(withQuery('/api/vocab', { topic_id: topicId || undefined })),

  lookupVocab: (word: string, topicId?: string | null, blockUid?: string | null) =>
    request<VocabLookup>(
      withQuery('/api/vocab/lookup', {
        word,
        topic_id: topicId || undefined,
        block_uid: blockUid || undefined,
      }),
    ),

  upsertVocab: (input: {
    word: string;
    meaning?: string;
    note?: string;
    pos?: string;
    status?: VocabStatus;
    level?: VocabLevel;
    lang?: string;
    topic_id?: string | null;
    block_uid?: string | null;
    sentence?: string;
  }) => postJson<VocabWord>('/api/vocab', input),

  updateVocab: (
    id: string,
    patch: Partial<{
      status: VocabStatus;
      level: VocabLevel;
      meaning: string;
      note: string;
      lemma: string;
      pos: string;
    }>,
  ) => patchJson<VocabWord>(`/api/vocab/${encodeURIComponent(id)}`, patch),

  batchKnownVocab: (input: { words: string[]; topic_id?: string | null; lang?: string }) =>
    postJson<{ marked_count: number; payload: VocabPayload }>('/api/vocab/batch-known', input),

  createVocabCard: (
    id: string,
    input: {
      topic_id?: string | null;
      block_uid?: string | null;
      sentence?: string;
      meaning?: string;
    } = {},
  ) => postJson<{ card: Card; word: VocabWord }>(`/api/vocab/${encodeURIComponent(id)}/card`, input),
};
