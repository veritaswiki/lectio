export interface FocusableElementLike {
  focus: (options?: { preventScroll?: boolean }) => void;
  isConnected?: boolean;
  offsetParent?: unknown;
  hasAttribute?: (name: string) => boolean;
  closest?: (selector: string) => unknown;
}

export interface FocusContainerLike {
  contains?(node: never): boolean;
}

export interface FocusDocumentLike extends FocusContainerLike {
  activeElement: unknown;
  body?: unknown;
  documentElement?: unknown;
  querySelector?: (selector: string) => unknown;
}

const WORKSPACE_FALLBACK_SELECTORS: readonly string[] = [
  '[data-workspace-focus-target]',
  'main [tabindex]:not([tabindex="-1"])',
  'main[tabindex]',
  'main button:not([disabled])',
];

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function resolveDocument(doc?: FocusDocumentLike | null): FocusDocumentLike | null {
  if (doc !== undefined) return doc;
  return (globalThis as { document?: FocusDocumentLike }).document ?? null;
}

function isFocusableCandidate(el: unknown): el is FocusableElementLike {
  return typeof el === 'object' && el !== null && typeof (el as { focus?: unknown }).focus === 'function';
}

function isContainedIn(
  container: FocusContainerLike | null | undefined,
  node: unknown,
): boolean {
  if (!container || typeof container.contains !== 'function') return false;
  try {
    return (container.contains as (target: unknown) => boolean)(node);
  } catch {
    return false;
  }
}

function focusSafely(target: FocusableElementLike, preventScroll: boolean): boolean {
  try {
    if (preventScroll) {
      target.focus({ preventScroll: true });
    } else {
      target.focus();
    }
    return true;
  } catch {
    return false;
  }
}

function isVisibleFocusable(el: unknown): el is FocusableElementLike {
  if (!isFocusableCandidate(el) || el.isConnected === false) return false;
  if ('offsetParent' in el && el.offsetParent === null) return false;
  if (
    typeof el.hasAttribute === 'function' &&
    (el.hasAttribute('disabled') || el.hasAttribute('hidden') || el.hasAttribute('inert'))
  ) {
    return false;
  }
  if (typeof el.closest === 'function' && Boolean(el.closest('[hidden], [inert]'))) {
    return false;
  }
  return true;
}

export function isRestorableElement(
  el: unknown,
  doc?: FocusDocumentLike | null,
): el is FocusableElementLike {
  if (!isFocusableCandidate(el) || el.isConnected === false) return false;
  if (typeof el.hasAttribute === 'function' && el.hasAttribute('disabled')) return false;
  const resolvedDoc = resolveDocument(doc);
  if (resolvedDoc) {
    if (el === resolvedDoc.body || el === resolvedDoc.documentElement) return false;
    if (typeof resolvedDoc.contains === 'function' && !isContainedIn(resolvedDoc, el)) {
      return false;
    }
  }
  return true;
}

export function captureFocusTarget(doc?: FocusDocumentLike | null): FocusableElementLike | null {
  const resolvedDoc = resolveDocument(doc);
  if (!resolvedDoc) return null;
  return isRestorableElement(resolvedDoc.activeElement, resolvedDoc)
    ? resolvedDoc.activeElement
    : null;
}

export function findWorkspaceFallbackTarget(
  doc?: FocusDocumentLike | null,
): FocusableElementLike | null {
  const resolvedDoc = resolveDocument(doc);
  if (!resolvedDoc || typeof resolvedDoc.querySelector !== 'function') return null;
  for (const selector of WORKSPACE_FALLBACK_SELECTORS) {
    const candidate = resolvedDoc.querySelector(selector);
    if (isRestorableElement(candidate, resolvedDoc)) return candidate;
  }
  return null;
}

export function restoreFocusTarget(
  saved: FocusableElementLike | null,
  options?: {
    doc?: FocusDocumentLike | null;
    container?: FocusContainerLike | null;
    force?: boolean;
  },
): boolean {
  const resolvedDoc = resolveDocument(options?.doc);
  if (!options?.force && resolvedDoc) {
    const active = resolvedDoc.activeElement;
    if (isRestorableElement(active, resolvedDoc) && !isContainedIn(options?.container, active)) {
      return false;
    }
  }
  if (isRestorableElement(saved, resolvedDoc)) {
    return focusSafely(saved, true);
  }
  const fallback = findWorkspaceFallbackTarget(resolvedDoc);
  return fallback ? focusSafely(fallback, true) : false;
}

export function cycleFocusInContainer(
  container: { querySelectorAll: (sel: string) => Iterable<unknown> },
  activeElement: unknown,
  shiftKey: boolean,
): boolean {
  const focusables: FocusableElementLike[] = [];
  for (const node of container.querySelectorAll(FOCUSABLE_SELECTOR)) {
    if (isVisibleFocusable(node)) focusables.push(node);
  }
  if (focusables.length === 0) return false;
  const currentIndex = focusables.indexOf(activeElement as FocusableElementLike);
  const nextIndex =
    currentIndex === -1
      ? shiftKey
        ? focusables.length - 1
        : 0
      : (currentIndex + (shiftKey ? -1 : 1) + focusables.length) % focusables.length;
  const target = focusables[nextIndex];
  return target ? focusSafely(target, false) : false;
}

export function enforceFocusWithinContainer(
  container:
    | (FocusContainerLike & { querySelectorAll?: (sel: string) => Iterable<unknown> })
    | null
    | undefined,
  activeElement: unknown,
  preferredTarget?: FocusableElementLike | null,
): boolean {
  if (!container) return false;
  if (isContainedIn(container, activeElement)) return false;
  if (preferredTarget && isVisibleFocusable(preferredTarget) && isContainedIn(container, preferredTarget)) {
    return focusSafely(preferredTarget, true);
  }
  if (typeof container.querySelectorAll === 'function') {
    for (const node of container.querySelectorAll(FOCUSABLE_SELECTOR)) {
      if (isVisibleFocusable(node)) {
        return focusSafely(node, true);
      }
    }
  }
  return false;
}
