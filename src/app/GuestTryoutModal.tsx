import { Sparkles, X } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import type { GuestPreviewContentResult } from '../../shared/types.ts';
import { api } from '../api/client.ts';
import { useWorkspaceCopy } from '../lib/i18n.ts';
import { errorMessage } from '../ui/Formatters.ts';
import { UiSegmentedControl } from '../ui/Primitives.tsx';

export interface GuestTryoutModalProps {
  open: boolean;
  onClose: () => void;
  onPreviewReady: (result: GuestPreviewContentResult) => void;
}

type TryoutTab = 'text' | 'url';

export function GuestTryoutModal({
  open,
  onClose,
  onPreviewReady,
}: GuestTryoutModalProps) {
  const copy = useWorkspaceCopy().guestTryout;
  const [tab, setTab] = useState<TryoutTab>('text');
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onClose, open]);

  if (!open) return null;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    const payload =
      tab === 'url'
        ? { url: url.trim() }
        : { text: text.trim(), title: title.trim() || undefined };
    if (tab === 'url' && !payload.url) {
      setError(copy.urlPlaceholder);
      return;
    }
    if (tab === 'text' && !payload.text) {
      setError(copy.textPlaceholder);
      return;
    }
    setBusy(true);
    try {
      const result = await api.previewGuestContent(payload);
      onPreviewReady(result);
      onClose();
    } catch (err: unknown) {
      setError(errorMessage(err, 'Preview failed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="scrim"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
    >
      <div
        className="dialog-card guest-tryout-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="guest-tryout-title"
      >
        <div className="dialog-head">
          <h2 id="guest-tryout-title" className="dialog-title">
            {copy.title}
          </h2>
          <button
            type="button"
            className="icon-btn"
            aria-label={copy.cancel}
            disabled={busy}
            onClick={onClose}
          >
            <X size={15} strokeWidth={1.75} />
          </button>
        </div>

        <div className="guest-tryout-bar">
          <UiSegmentedControl<TryoutTab>
            value={tab}
            onValueChange={(next) => {
              setTab(next);
              setError(null);
            }}
            aria-label={copy.title}
            size="sm"
            options={[
              { value: 'text', label: copy.tabText },
              { value: 'url', label: copy.tabUrl },
            ]}
          />
          {tab === 'text' && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={busy}
              onClick={() => {
                setTitle(copy.sampleTitle);
                setText(copy.sampleBody);
                setError(null);
              }}
            >
              <Sparkles size={12} strokeWidth={1.75} />
              <span>{copy.sampleChip}</span>
            </button>
          )}
        </div>

        <form className="guest-tryout-form" onSubmit={(e) => void handleSubmit(e)}>
          {tab === 'url' ? (
            <label className="guest-tryout-field">
              <span>{copy.urlLabel}</span>
              <input
                type="url"
                className="text-in"
                value={url}
                placeholder={copy.urlPlaceholder}
                disabled={busy}
                onChange={(e) => setUrl(e.target.value)}
              />
            </label>
          ) : (
            <>
              <label className="guest-tryout-field">
                <span>{copy.titleLabel}</span>
                <input
                  type="text"
                  className="text-in"
                  value={title}
                  placeholder={copy.titlePlaceholder}
                  disabled={busy}
                  onChange={(e) => setTitle(e.target.value)}
                />
              </label>
              <label className="guest-tryout-field">
                <span>{copy.textLabel}</span>
                <textarea
                  className="text-in guest-tryout-textarea"
                  rows={6}
                  value={text}
                  placeholder={copy.textPlaceholder}
                  disabled={busy}
                  onChange={(e) => setText(e.target.value)}
                />
              </label>
            </>
          )}

          {error !== null && (
            <p className="guest-tryout-error" role="alert">
              {error}
            </p>
          )}

          <p className="guest-tryout-note">{copy.note}</p>

          <div className="dialog-foot">
            <button type="button" className="btn" disabled={busy} onClick={onClose}>
              {copy.cancel}
            </button>
            <button type="submit" className="btn btn-solid" disabled={busy}>
              {busy ? copy.submitting : copy.submit}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
