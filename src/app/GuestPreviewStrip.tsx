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
  const activeStep: GuestPreviewStep =
    activeMode === 'whiteboard'
      ? 'whiteboard'
      : activeMode === 'memory'
        ? 'memory'
        : marginOpen
          ? 'extract'
          : 'read';

  const steps: ReadonlyArray<{ id: GuestPreviewStep; label: string }> = [
    { id: 'read', label: copy.stepRead },
    { id: 'extract', label: copy.stepExtract },
    { id: 'whiteboard', label: copy.stepWhiteboard },
    { id: 'memory', label: copy.stepReview },
  ];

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
      className="guest-preview-strip"
      data-guest-preview-strip="true"
      role="region"
      aria-label={copy.badge}
    >
      <div className="guest-preview-steps">
        <span className="guest-preview-badge">{copy.badge}</span>
        {steps.map((step) => {
          const isActive = activeStep === step.id;
          return (
            <button
              key={step.id}
              type="button"
              data-guest-step={step.id}
              className={`guest-preview-pill${isActive ? ' is-active' : ''}`}
              aria-current={isActive ? 'step' : undefined}
              onClick={() => onSelectStep(step.id)}
            >
              {step.label}
            </button>
          );
        })}
      </div>
      <div className="guest-preview-actions">
        {onPreviewTopic && (
          <button
            type="button"
            className={`guest-preview-pill${previewOpen ? ' is-active' : ''}`}
            data-guest-preview-toggle="true"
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
        >
          <Download size={12} strokeWidth={1.8} />
          <span>{copy.ctaDownload}</span>
        </a>
        {headerAuth.showStripSignIn && (
          <button
            type="button"
            className="guest-preview-cta"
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

      {previewOpen && onPreviewTopic && (
        <div className="guest-preview-drawer" data-guest-preview-drawer="true">
          <div className="guest-preview-drawer-head">
            <div className="guest-preview-steps">
              <button
                type="button"
                className={`guest-preview-pill${previewMode === 'markdown' ? ' is-active' : ''}`}
                onClick={() => setPreviewMode('markdown')}
              >
                <PenLine size={12} /> {copy.previewModeMd}
              </button>
              <button
                type="button"
                className={`guest-preview-pill${previewMode === 'url' ? ' is-active' : ''}`}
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
