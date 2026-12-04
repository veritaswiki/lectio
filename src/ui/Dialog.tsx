import { X } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { DURATION_MS, usePresence } from './motion.ts';

export interface DialogProps {
  open: boolean;
  title: string;
  subtitle?: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  size?: 'sm' | 'md' | 'lg' | 'xl';
  hideHeader?: boolean;
  contentClassName?: string;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export function Dialog({
  open,
  title,
  subtitle,
  children,
  footer,
  onClose,
  size = 'md',
  hideHeader = false,
  contentClassName = '',
}: DialogProps) {
  const { mounted, state } = usePresence(open, DURATION_MS.exit);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);
  const titleId = useId();
  const descId = useId();

  useEffect(() => {
    if (!open) return;
    prevFocusRef.current = document.activeElement as HTMLElement | null;
    const panel = panelRef.current;
    if (panel) {
      const autoEl = panel.querySelector<HTMLElement>('[autofocus], [data-autofocus]');
      const firstFocusable = autoEl ?? panel.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
      if (firstFocusable) {
        firstFocusable.focus();
      } else {
        panel.focus();
      }
    }
    return () => {
      const prev = prevFocusRef.current;
      if (prev && typeof prev.focus === 'function' && document.contains(prev)) {
        prev.focus();
      }
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
        return;
      }
      if (e.key === 'Tab' && panelRef.current) {
        const focusables = Array.from(
          panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0]!;
        const last = focusables[focusables.length - 1]!;
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  if (!mounted || typeof document === 'undefined') return null;

  return createPortal(
    <>
      <div
        className="scrim"
        data-state={state}
        aria-hidden="true"
        onClick={onClose}
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={subtitle ? descId : undefined}
        tabIndex={-1}
        data-state={state}
        className={`dialog dialog-${size}${contentClassName ? ` ${contentClassName}` : ''}`}
      >
        <div className="dialog-motion-frame" data-state={state}>
          {hideHeader ? (
            <h2 id={titleId} className="sr-only">
              {title}
            </h2>
          ) : (
            <div className="dialog-head">
              <div className="dialog-head-text">
                <h2 id={titleId} className="dialog-title">
                  {title}
                </h2>
                {subtitle && (
                  <p id={descId} className="dialog-sub">
                    {subtitle}
                  </p>
                )}
              </div>
              <button
                type="button"
                className="icon-btn"
                aria-label="关闭弹窗"
                onClick={onClose}
              >
                <X size={16} strokeWidth={1.75} />
              </button>
            </div>
          )}
          <div className="dialog-body">{children}</div>
          {footer && <div className="dialog-foot">{footer}</div>}
        </div>
      </div>
    </>,
    document.body,
  );
}

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = '确认',
  danger,
  onConfirm,
  onClose,
}: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) setBusy(false);
  }, [open]);

  const handleConfirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm();
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      title={title}
      size="sm"
      onClose={busy ? () => {} : onClose}
      footer={
        <>
          <button type="button" className="btn" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className={danger ? 'btn btn-danger-solid' : 'btn btn-solid'}
            disabled={busy}
            onClick={() => void handleConfirm()}
          >
            {busy ? '处理中…' : confirmLabel}
          </button>
        </>
      }
    >
      <div className="confirm-text">{message}</div>
    </Dialog>
  );
}

export interface PromptDialogProps {
  open: boolean;
  title: string;
  subtitle?: string;
  label: string;
  initial?: string;
  placeholder?: string;
  multiline?: boolean;
  confirmLabel?: string;
  onSubmit: (value: string) => void;
  onClose: () => void;
}

export function PromptDialog({
  open,
  title,
  subtitle,
  label,
  initial = '',
  placeholder,
  multiline,
  confirmLabel = '确定',
  onSubmit,
  onClose,
}: PromptDialogProps) {
  const inputId = useId();
  const [value, setValue] = useState(initial);
  const [shaking, setShaking] = useState(false);

  useEffect(() => {
    if (open) {
      setValue(initial);
      setShaking(false);
    }
  }, [open, initial]);

  const triggerShake = () => {
    setShaking(false);
    requestAnimationFrame(() => setShaking(true));
  };

  const submit = useCallback(() => {
    const v = value.trim();
    if (!v) {
      triggerShake();
      return;
    }
    onSubmit(v);
    onClose();
  }, [value, onSubmit, onClose]);

  const isEmpty = value.trim().length === 0;

  return (
    <Dialog
      open={open}
      title={title}
      subtitle={subtitle}
      size="sm"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="btn btn-solid"
            disabled={isEmpty}
            onClick={submit}
          >
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className="field-stack">
        <label htmlFor={inputId}>{label}</label>
        {multiline ? (
          <textarea
            id={inputId}
            className={`textarea-in${shaking ? ' is-shake-error' : ''}`}
            placeholder={placeholder}
            value={value}
            autoFocus
            onAnimationEnd={() => setShaking(false)}
            onChange={(e) => {
              setValue(e.target.value);
              if (shaking) setShaking(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                submit();
              }
            }}
          />
        ) : (
          <input
            id={inputId}
            className={`text-in${shaking ? ' is-shake-error' : ''}`}
            placeholder={placeholder}
            value={value}
            autoFocus
            onAnimationEnd={() => setShaking(false)}
            onChange={(e) => {
              setValue(e.target.value);
              if (shaking) setShaking(false);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                submit();
              }
            }}
          />
        )}
      </div>
    </Dialog>
  );
}
