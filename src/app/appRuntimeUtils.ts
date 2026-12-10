import type { ToastFn, ToastOptions } from '../ui/Toast.tsx';

export interface DueCardsStreamLike {
  readonly urgent_count?: number | null;
  readonly unseen_count?: number | null;
  readonly urgent_cards?: readonly unknown[] | null;
  readonly unseen_cards?: readonly unknown[] | null;
}

export interface TopicTitleEntry {
  readonly id: string;
  readonly title: string;
}

export interface AppShellClassOptions {
  readonly mode: string;
  readonly zenMode: boolean;
  readonly effectiveDrawerPinned: boolean;
  readonly readingScrolled: boolean;
  readonly paletteOpen: boolean;
}

export function computeDueCardsCount(stream: DueCardsStreamLike | null | undefined): number {
  if (!stream) return 0;
  const urgent =
    typeof stream.urgent_count === 'number' && Number.isFinite(stream.urgent_count)
      ? Math.max(0, stream.urgent_count)
      : (stream.urgent_cards?.length ?? 0);
  const unseen =
    typeof stream.unseen_count === 'number' && Number.isFinite(stream.unseen_count)
      ? Math.max(0, stream.unseen_count)
      : (stream.unseen_cards?.length ?? 0);
  return urgent + unseen;
}

export function computeAuthoritativeReviewCount(opts: {
  stream: DueCardsStreamLike | null | undefined;
  effectiveMixMode: 'cards' | 'topics' | 'mixed';
  isSubsetScope?: boolean;
  subsetCount?: number;
  readingQueueCount?: number;
}): { cardRemaining: number; topicRemaining: number; totalRemaining: number } {
  const cardRemaining = opts.isSubsetScope
    ? Math.max(0, opts.subsetCount ?? 0)
    : computeDueCardsCount(opts.stream);
  const topicRemaining =
    opts.effectiveMixMode === 'cards' || opts.isSubsetScope
      ? 0
      : Math.max(0, opts.readingQueueCount ?? 0);
  const totalRemaining =
    opts.effectiveMixMode === 'topics' ? topicRemaining : cardRemaining + topicRemaining;
  return { cardRemaining, topicRemaining, totalRemaining };
}

export function hasDueCardsInSnapshot(
  snapshot: { readonly stream?: DueCardsStreamLike | null } | null | undefined,
): boolean {
  return computeDueCardsCount(snapshot?.stream) > 0;
}

export function buildTopicTitleMap(
  topics: readonly TopicTitleEntry[] | null | undefined,
): Map<string, string> {
  const map = new Map<string, string>();
  if (!topics) return map;
  for (const topic of topics) {
    map.set(topic.id, topic.title);
  }
  return map;
}

export function computeIsDarkTheme(
  theme: 'light' | 'dark' | 'auto' | string,
  prefersDarkSystem: boolean,
): boolean {
  if (theme === 'dark') return true;
  if (theme === 'auto') return prefersDarkSystem;
  return false;
}

export function buildAppShellClassName(opts: AppShellClassOptions): string {
  return [
    'app-shell',
    'is-sidebarless',
    opts.zenMode && opts.mode === 'read' ? 'is-zen' : '',
    opts.effectiveDrawerPinned ? 'is-drawer-pinned' : '',
    opts.mode === 'read' && opts.readingScrolled && !opts.paletteOpen ? 'is-reading-scrolled' : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export interface ToastQueueController {
  enqueueOrEmit: ToastFn;
  markReady: (emit: ToastFn) => void;
  pendingCount: () => number;
}

export function createToastQueue(onNeedMount: () => void): ToastQueueController {
  let emitFn: ToastFn | null = null;
  const pending: Array<[string, boolean | ToastOptions | undefined]> = [];

  return {
    enqueueOrEmit(text, isErrorOrOpts) {
      if (emitFn) {
        emitFn(text, isErrorOrOpts);
        return;
      }
      pending.push([text, isErrorOrOpts]);
      onNeedMount();
    },
    markReady(emit) {
      emitFn = emit;
      if (pending.length > 0) {
        const queued = pending.splice(0, pending.length);
        for (const [text, opts] of queued) {
          emit(text, opts);
        }
      }
    },
    pendingCount() {
      return pending.length;
    },
  };
}
