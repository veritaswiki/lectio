import type { AtomicNote, Topic } from '../../../shared/types.ts';
import { readStorageString, STORAGE_KEYS } from '../../lib/storage.ts';
import type { PinboardState, PinnedCardEntry, PinTarget } from './pinboardMachine.ts';

export const MOBILE_PINBOARD_MQ = '(max-width: 639px)';

export function isPinboardFeatureEnabled(): boolean {
  const flag = readStorageString(STORAGE_KEYS.ffPinboard);
  if (flag === null) return true;
  const norm = flag.trim().toLowerCase();
  return norm !== '0' && norm !== 'false' && norm !== 'off';
}

export function getViewportSize(): { vw: number; vh: number } {
  return typeof window !== 'undefined'
    ? { vw: window.innerWidth, vh: window.innerHeight }
    : { vw: 1440, vh: 900 };
}

export function isMobileViewport(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(MOBILE_PINBOARD_MQ).matches
    : false;
}

export function resolveWikiTarget(
  clean: string,
  notes: readonly AtomicNote[],
  topics: readonly Topic[],
): { target: PinTarget; title: string } | null {
  const lower = clean.toLowerCase();
  const hitNote = notes.find((n) => n.title.trim().toLowerCase() === lower);
  if (hitNote) return { target: { kind: 'note', id: hitNote.id }, title: hitNote.title };
  const hitTopic = topics.find((t) => t.title.trim().toLowerCase() === lower);
  return hitTopic ? { target: { kind: 'topic', id: hitTopic.id }, title: hitTopic.title } : null;
}

export function resolveTagTargets(
  clean: string,
  notes: readonly AtomicNote[],
  topics: readonly Topic[],
  limit = 2,
): PinTarget[] {
  if (limit <= 0) return [];
  const lower = clean.toLowerCase();
  const hash = `#${lower}`;
  const targets: PinTarget[] = [];
  for (const n of notes) {
    const inTags = String(n.tags || '').split(',').some((s) => s.trim().toLowerCase() === lower);
    if (inTags || n.body.toLowerCase().includes(hash)) {
      targets.push({ kind: 'note', id: n.id });
      if (targets.length >= limit) return targets;
    }
  }
  for (const t of topics) {
    if (t.body?.toLowerCase().includes(hash)) {
      targets.push({ kind: 'topic', id: t.id });
      if (targets.length >= limit) return targets;
    }
  }
  return targets;
}

export function findTargetPinnedNote(
  state: PinboardState,
  notes: readonly AtomicNote[],
  validNoteIds: ReadonlySet<string>,
): { entry: PinnedCardEntry; note: AtomicNote } | null {
  const isValid = (it: PinnedCardEntry) => it.kind === 'note' && validNoteIds.has(it.id);
  const entry = state.items.find((it) => it.key === state.focusedKey && isValid(it)) ?? state.items.find(isValid);
  const note = entry ? notes.find((n) => n.id === entry.id) : undefined;
  return entry && note ? { entry, note } : null;
}

export function formatQuotedNoteBody(existingBody: string, text: string, sourceTitle: string): string {
  const src = sourceTitle.trim();
  const snippet = `> ${text.trim().replace(/\n+/g, '\n> ')}${src ? `\n— [[${src}]]` : ''}`;
  return existingBody.trim() ? `${existingBody.trimEnd()}\n\n${snippet}\n` : `${snippet}\n`;
}

export function reconcileActivePinboardState(
  state: PinboardState,
  validNoteIds: ReadonlySet<string>,
  validExtractIds: ReadonlySet<string>,
  validTopicIds: ReadonlySet<string>,
): PinboardState {
  if (!validNoteIds.size && !validExtractIds.size && !validTopicIds.size) return state;
  const sets = { note: validNoteIds, extract: validExtractIds, topic: validTopicIds };
  const validItems = state.items.filter((it) => sets[it.kind].has(it.id));
  return validItems.length === state.items.length ? state : { ...state, items: validItems };
}
