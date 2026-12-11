import { Pencil } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { Extract } from '../../shared/types.ts';
import { useScrollPreservingTransition } from './useScrollPreservingTransition.ts';

export interface InlineExcerptEditorProps {
  extract: Extract;
  canEdit: boolean;
  locale?: 'zh-CN' | 'en';
  onSave: (extractId: string, noteAnnotation: string) => Promise<void>;
  onRequireAuth?: () => void;
}

const COPY = {
  'zh-CN': {
    placeholder: '添加批注…',
    edit: '就地编辑批注',
    save: '保存',
    saving: '保存中…',
    cancel: '取消',
    shortcutHint: '⌘/Ctrl + Enter 保存 · Esc 取消',
    noteLabel: '摘录批注',
    saveFailed: '保存批注失败，请重试。',
  },
  en: {
    placeholder: 'Add a note…',
    edit: 'Edit note inline',
    save: 'Save',
    saving: 'Saving…',
    cancel: 'Cancel',
    shortcutHint: '⌘/Ctrl + Enter to save · Esc to cancel',
    noteLabel: 'Excerpt note',
    saveFailed: 'Failed to save note. Please try again.',
  },
} as const;

export function InlineExcerptEditor({
  extract,
  canEdit,
  locale = 'zh-CN',
  onSave,
  onRequireAuth,
}: InlineExcerptEditorProps) {
  const savedNote = extract.note_annotation ?? '';
  const copy = COPY[locale];

  const cardRef = useRef<HTMLElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const mountedRef = useRef(true);

  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(savedNote);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { captureAnchor } = useScrollPreservingTransition(cardRef, editing);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (!editing) {
      setDraft(savedNote);
      setError(null);
    }
  }, [extract.id, savedNote, editing]);

  useEffect(() => {
    if (!editing) {
      return;
    }

    const textarea = textareaRef.current;
    if (textarea === null) {
      return;
    }

    textarea.focus({ preventScroll: true });
    const caret = textarea.value.length;
    textarea.setSelectionRange(caret, caret);
  }, [editing]);

  const handleStartEdit = useCallback(() => {
    if (!canEdit) {
      onRequireAuth?.();
      return;
    }

    setDraft(savedNote);
    setError(null);
    captureAnchor();
    setEditing(true);
  }, [canEdit, captureAnchor, onRequireAuth, savedNote]);

  const handleCancel = useCallback(() => {
    if (saving) {
      return;
    }

    setDraft(savedNote);
    setError(null);
    captureAnchor();
    setEditing(false);
  }, [captureAnchor, savedNote, saving]);

  const handleSave = useCallback(async () => {
    if (saving) {
      return;
    }

    setSaving(true);
    setError(null);

    try {
      await onSave(extract.id, draft);
      if (!mountedRef.current) {
        return;
      }
      captureAnchor();
      setEditing(false);
    } catch (err: unknown) {
      if (!mountedRef.current) {
        return;
      }
      const message =
        err instanceof Error && err.message.trim().length > 0 ? err.message : copy.saveFailed;
      setError(message);
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  }, [captureAnchor, copy.saveFailed, draft, extract.id, onSave, saving]);

  const handleKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>) => {
      if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
        event.preventDefault();
        void handleSave();
        return;
      }

      if (event.key === 'Escape') {
        event.preventDefault();
        handleCancel();
      }
    },
    [handleCancel, handleSave],
  );

  const hasSavedNote = savedNote.trim().length > 0;
  const mirrorText = draft.length > 0 ? `${draft}\u200b` : copy.placeholder;

  return (
    <article
      ref={cardRef}
      className={`inline-excerpt-card${editing ? ' is-editing' : ''}`}
      data-editing={editing ? 'true' : 'false'}
    >
      <blockquote className="inline-excerpt-quote">{extract.text}</blockquote>

      {editing ? (
        <div className="inline-excerpt-editor">
          <div className="inline-excerpt-stack">
            <div className="inline-excerpt-mirror" aria-hidden="true">
              {mirrorText}
            </div>
            <textarea
              ref={textareaRef}
              className="inline-excerpt-input"
              aria-label={copy.noteLabel}
              placeholder={copy.placeholder}
              value={draft}
              disabled={saving}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={handleKeyDown}
            />
          </div>

          {error !== null ? (
            <p className="inline-excerpt-error" role="alert">
              {error}
            </p>
          ) : null}

          <div className="inline-excerpt-actions">
            <span className="inline-excerpt-hint">{copy.shortcutHint}</span>
            <div className="inline-excerpt-buttons">
              <button
                type="button"
                className="inline-excerpt-btn"
                disabled={saving}
                onClick={handleCancel}
              >
                {copy.cancel}
              </button>
              <button
                type="button"
                className="inline-excerpt-btn is-primary"
                disabled={saving}
                onClick={() => void handleSave()}
              >
                {saving ? copy.saving : copy.save}
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="inline-excerpt-note-row">
          <p
            className={
              hasSavedNote
                ? 'inline-excerpt-note'
                : 'inline-excerpt-note is-empty'
            }
          >
            {hasSavedNote ? savedNote : copy.placeholder}
          </p>
          <button
            type="button"
            className="inline-excerpt-edit-btn"
            aria-label={copy.edit}
            title={copy.edit}
            data-inline-excerpt-edit={extract.id}
            onClick={handleStartEdit}
          >
            <Pencil size={13} strokeWidth={1.75} aria-hidden="true" />
          </button>
        </div>
      )}
    </article>
  );
}
