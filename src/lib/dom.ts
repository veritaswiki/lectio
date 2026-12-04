import { escapeRegExp } from '../../shared/constants.ts';

/**
 * Symbiote Single Source of Truth — DOM & Browser Utility Helpers
 */

export { escapeRegExp };

/**
 * Check whether an event target or focused element is an editable form control
 * or lives inside a `contenteditable` region (so global keyboard shortcuts yield).
 */
export function isEditableElement(el: EventTarget | null): boolean {
  if (!el) return false;
  const elem =
    el instanceof HTMLElement
      ? el
      : typeof Node !== 'undefined' && el instanceof Node
        ? el.parentElement
        : null;
  if (!elem) return false;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(elem.tagName)) return true;
  if (elem.isContentEditable) return true;
  return Boolean(elem.closest('[contenteditable="true"], [contenteditable=""]'));
}

/** Trigger a client-side file download from an in-memory BlobPart. */
export function downloadBlob(content: BlobPart, filename: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
