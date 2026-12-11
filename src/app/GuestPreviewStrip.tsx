import { Download, LogIn, Sparkles, X } from 'lucide-react';
import { useState } from 'react';
import { isGuestPreviewMode } from '../../shared/runtimeMode.ts';
import type { AuthStatusPayload } from '../../shared/types.ts';
import { GOLDEN_PATH_COPY, useUiLocale } from '../lib/i18n.ts';
import type { WorkspaceMode } from './workspaceTypes.ts';

export type GuestPreviewStep = 'read' | 'extract' | 'whiteboard' | 'memory';

export interface GuestPreviewStripProps {
  authStatus: AuthStatusPayload | null | undefined;
  activeMode: WorkspaceMode;
  marginOpen: boolean;
  onSelectStep: (step: GuestPreviewStep) => void;
  onOpenTryout?: () => void;
  onOpenAuth: () => void;
}

const DESKTOP_RELEASE_URL = 'https://github.com/veritaswiki/lectio/releases/latest';

export function GuestPreviewStrip({
  authStatus,
  activeMode,
  marginOpen,
  onSelectStep,
  onOpenTryout,
  onOpenAuth,
}: GuestPreviewStripProps) {
  const [dismissed, setDismissed] = useState(false);
  const locale = useUiLocale();

  if (dismissed || !isGuestPreviewMode(authStatus)) {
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
        {onOpenTryout && (
          <button
            type="button"
            className="guest-preview-pill"
            data-guest-tryout-trigger="true"
            onClick={onOpenTryout}
          >
            <Sparkles size={12} strokeWidth={1.8} />
            <span>{copy.ctaTryout}</span>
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
        <button
          type="button"
          className="guest-preview-cta"
          onClick={onOpenAuth}
        >
          <LogIn size={12} strokeWidth={1.8} />
          <span>{copy.ctaSignIn}</span>
        </button>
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
  );
}
