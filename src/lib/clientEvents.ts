/**
 * Lectio Single Source of Truth — Typed Client Window Events
 *
 * Centralizes cross-component window event names and dispatch/subscribe helpers
 * so event names and payload shapes stay strictly aligned.
 */

export const CLIENT_EVENTS = {
  readingPrefsChanged: 'lectio:reading-prefs-changed',
  reviewPrefsChanged: 'lectio:review-prefs-changed',
  OFFLINE_QUEUE_CHANGED: 'lectio:offline-queue-changed',
} as const;

export type ClientEventName = (typeof CLIENT_EVENTS)[keyof typeof CLIENT_EVENTS];

export function dispatchClientEvent<T = undefined>(name: ClientEventName, detail?: T): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    detail === undefined ? new CustomEvent(name) : new CustomEvent<T>(name, { detail }),
  );
}

export function subscribeClientEvent<T = unknown>(
  name: ClientEventName,
  listener: (detail: T | undefined) => void,
  opts?: { includeStorage?: boolean },
): () => void {
  if (typeof window === 'undefined') return () => {};
  const onEvent = (event: Event) => {
    listener((event as CustomEvent<T>).detail);
  };
  const onStorage = () => {
    listener(undefined);
  };
  window.addEventListener(name, onEvent);
  if (opts?.includeStorage) {
    window.addEventListener('storage', onStorage);
  }
  return () => {
    window.removeEventListener(name, onEvent);
    if (opts?.includeStorage) {
      window.removeEventListener('storage', onStorage);
    }
  };
}
