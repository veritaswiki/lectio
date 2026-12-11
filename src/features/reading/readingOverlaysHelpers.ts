import type { VocabPayload } from '../../../shared/types.ts';

export interface ReadingDialogFlags {
  annotateTarget: unknown;
  splitTarget: unknown;
  deleteTarget: unknown;
  batchKnownTargets: unknown;
  confirmDoneOpen: boolean;
  branchStatsOpen: boolean;
  paramsOpen: boolean;
}

export function createOncePrefetch(...loaders: ReadonlyArray<() => Promise<unknown>>): () => void {
  let started = false;
  return () => {
    if (started) return;
    started = true;
    for (const load of loaders) {
      void Promise.resolve().then(() => load()).catch(() => {
        started = false;
      });
    }
  };
}

export const shouldOpenReadingMargin = (
  topic: unknown,
  marginOpen: boolean,
  activeCard: unknown,
  zenMode: boolean,
): boolean => Boolean(topic) && marginOpen && !activeCard && !zenMode;

export const hasActiveReadingDialog = (o: ReadingDialogFlags): boolean =>
  o.annotateTarget !== null ||
  o.splitTarget !== null ||
  o.deleteTarget !== null ||
  o.batchKnownTargets !== null ||
  o.confirmDoneOpen ||
  o.branchStatsOpen ||
  o.paramsOpen;

export const resolveBatchKnownTargets = (
  unseenUniqueWords: readonly string[],
  vocab: Pick<VocabPayload, 'candidates'> | null,
): string[] =>
  unseenUniqueWords.length > 0 ? [...unseenUniqueWords] : (vocab?.candidates ?? []).map((c) => c.word);
