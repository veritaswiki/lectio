import { Download, Eye, Globe, LogIn, PenLine, X } from 'lucide-react';
import { useState } from 'react';
import type { AuthStatusPayload, Topic } from '../../shared/types.ts';
import { api } from '../api/client.ts';
import { GOLDEN_PATH_COPY, useUiLocale } from '../lib/i18n.ts';
import { errorMessage } from '../ui/Formatters.ts';
import { resolveHeaderAuthState } from '../ui/headerAuthModel.ts';
import type { ToastFn } from '../ui/Toast.tsx';
import type { WorkspaceMode } from './workspaceTypes.ts';

export type GuestPreviewStep = 'read' | 'extract' | 'whiteboard' | 'memory';

export interface GuestPreviewStripProps {
  authStatus: AuthStatusPayload | null | undefined;
  activeMode: WorkspaceMode;
  marginOpen: boolean;
  onSelectStep: (step: GuestPreviewStep) => void;
  onPreviewTopic?: (topic: Topic) => void;
  onOpenAuth: () => void;
  toast?: ToastFn;
}

const DESKTOP_RELEASE_URL = 'https://github.com/veritaswiki/lectio/releases/latest';

export function resolveGuestPreviewStep(
  activeMode: WorkspaceMode,
  marginOpen: boolean,
): GuestPreviewStep | null {
  if (activeMode === 'read') return marginOpen ? 'extract' : 'read';
  if (activeMode === 'whiteboard') return 'whiteboard';
  if (activeMode === 'memory') return 'memory';
  return null;
}

export function GuestPreviewStrip({
  authStatus,
  activeMode,
  marginOpen,
  onSelectStep,
  onPreviewTopic,
  onOpenAuth,
  toast,
}: GuestPreviewStripProps) {
  const [dismissed, setDismissed] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [previewMode, setPreviewMode] = useState<'markdown' | 'url'>('markdown');
  const [previewInput, setPreviewInput] = useState('');
  const [previewBusy, setPreviewBusy] = useState(false);
  const locale = useUiLocale();
  const headerAuth = resolveHeaderAuthState(authStatus, { stripDismissed: dismissed });

  if (!headerAuth.showGuestStrip) {
    return null;
  }

  const copy = GOLDEN_PATH_COPY[locale].guestStrip;
  const activeStep = resolveGuestPreviewStep(activeMode, marginOpen);

  const handleRunPreview = async () => {
    const trimmed = previewInput.trim();
    if (!trimmed) return;
    setPreviewBusy(true);
    try {
      const res = await api.previewGuestContent(
        previewMode === 'url' ? { url: trimmed } : { markdown: trimmed },
      );
      onPreviewTopic?.(res.topic);
      setPreviewOpen(false);
      toast?.(
        res.cloze_count > 0
          ? `${res.topic.title} · ${res.cloze_count} clozes`
          : `${res.topic.title}`,
      );
    } catch (err: unknown) {
      toast?.(errorMessage(err, 'Preview failed'), true);
    } finally {
      setPreviewBusy(false);
    }
  };

  return (
    <div
      className={`guest-preview-strip${previewOpen ? ' is-drawer-open' : ''}`}
      data-guest-preview-strip="true"
      data-active-step={activeStep ?? 'none'}
      role="region"
      aria-label={copy.badge}
    >
      <div className="guest-preview-row">
        <div className="guest-preview-steps">
          <span className="guest-preview-badge">{copy.badge}</span>
          <nav className="sr-only" aria-label={copy.badge}>
            {(['read', 'extract', 'whiteboard', 'memory'] as const).map((stepId) => (
              <button
                key={stepId}
                type="button"
                data-guest-step={stepId}
                aria-current={activeStep === stepId ? 'page' : undefined}
                onClick={() => onSelectStep(stepId)}
              >
                {stepId}
              </button>
            ))}
          </nav>
        </div>
        <div className="guest-preview-actions">
          {onPreviewTopic && (
            <button
              type="button"
              className={`guest-preview-pill${previewOpen ? ' is-active' : ''}`}
              data-guest-preview-toggle="true"
              title={copy.ctaPreview}
              aria-label={copy.ctaPreview}
              aria-expanded={previewOpen}
              onClick={() => setPreviewOpen((v) => !v)}
            >
              <Eye size={12} strokeWidth={1.8} />
              <span>{copy.ctaPreview}</span>
            </button>
          )}
          <a
            className="guest-preview-link"
            href={DESKTOP_RELEASE_URL}
            target="_blank"
            rel="noopener noreferrer"
            title={copy.ctaDownload}
            aria-label={copy.ctaDownload}
          >
            <Download size={12} strokeWidth={1.8} />
            <span className="guest-preview-link-label">{copy.ctaDownload}</span>
          </a>
          {headerAuth.showStripSignIn && (
            <button
              type="button"
              className="guest-preview-cta"
              title={copy.ctaSignIn}
              aria-label={copy.ctaSignIn}
              onClick={onOpenAuth}
            >
              <LogIn size={12} strokeWidth={1.8} />
              <span>{copy.ctaSignIn}</span>
            </button>
          )}
          <button
            type="button"
            className="icon-btn guest-preview-dismiss"
            aria-label={copy.ctaDismiss}
            title={copy.ctaDismiss}
            onClick={() => setDismissed(true)}
          >
            <X size={13} strokeWidth={1.8} />
          </button>
        </div>
      </div>

      {previewOpen && onPreviewTopic && (
        <div className="guest-preview-drawer" data-guest-preview-drawer="true">
          <div className="guest-preview-drawer-head">
            <div className="guest-preview-steps">
              <button
                type="button"
                className={`guest-preview-pill${previewMode === 'markdown' ? ' is-active' : ''}`}
                title={copy.previewModeMd}
                onClick={() => setPreviewMode('markdown')}
              >
                <PenLine size={12} /> {copy.previewModeMd}
              </button>
              <button
                type="button"
                className={`guest-preview-pill${previewMode === 'url' ? ' is-active' : ''}`}
                title={copy.previewModeUrl}
                onClick={() => setPreviewMode('url')}
              >
                <Globe size={12} /> {copy.previewModeUrl}
              </button>
            </div>
            <span className="guest-preview-drawer-note">{copy.previewReadOnlyNote}</span>
          </div>
          {previewMode === 'markdown' ? (
            <textarea
              className="guest-preview-textarea"
              value={previewInput}
              onChange={(e) => setPreviewInput(e.target.value)}
              placeholder={copy.previewPlaceholderMd}
            />
          ) : (
            <input
              type="url"
              className="text-in"
              value={previewInput}
              onChange={(e) => setPreviewInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleRunPreview();
                }
              }}
              placeholder={copy.previewPlaceholderUrl}
            />
          )}
          <div className="guest-preview-drawer-foot">
            <button
              type="button"
              className="btn btn-sm btn-solid"
              disabled={!previewInput.trim() || previewBusy}
              onClick={() => void handleRunPreview()}
            >
              {previewBusy ? copy.previewBusy : copy.previewSubmit}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
