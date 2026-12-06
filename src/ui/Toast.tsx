import { Toaster, toast as sonnerToast } from 'sonner';

export interface ToastAction {
  label: string;
  onClick: () => void | Promise<void>;
}

export interface ToastOptions {
  isError?: boolean;
  duration?: number;
  action?: ToastAction;
}

export type ToastFn = (text: string, isErrorOrOpts?: boolean | ToastOptions) => void;

let lastPassiveId: string | number | null = null;

export const emitToast: ToastFn = (text, isErrorOrOpts = false) => {
  const opts: ToastOptions =
    typeof isErrorOrOpts === 'boolean' ? { isError: isErrorOrOpts } : isErrorOrOpts;
  const isError = Boolean(opts.isError);
  const hasAction = Boolean(opts.action);

  // Never kill a previous actionable (Undo) or error toast; only collapse consecutive passive info notices.
  if (!hasAction && !isError && lastPassiveId !== null) {
    sonnerToast.dismiss(lastPassiveId);
    lastPassiveId = null;
  }

  const duration = opts.duration ?? (hasAction ? 5600 : isError ? 4200 : 2800);
  const action = opts.action
    ? {
        label: opts.action.label,
        onClick: () => {
          void opts.action?.onClick();
        },
      }
    : undefined;
  const id = isError
    ? sonnerToast.error(text, { duration, action })
    : sonnerToast(text, { duration, action });

  if (!hasAction && !isError) {
    lastPassiveId = id;
  }
};

export function useToast() {
  return { toast: emitToast, dismiss: sonnerToast.dismiss };
}

export function Toast({
  theme = 'dark',
}: {
  theme?: 'light' | 'dark';
}) {
  return (
    <Toaster
      theme={theme}
      position="bottom-center"
      visibleToasts={3}
      gap={8}
      offset={{ bottom: 'calc(72px + env(safe-area-inset-bottom, 0px))' }}
      mobileOffset={{
        bottom: 'calc(64px + env(safe-area-inset-bottom, 0px))',
        left: 12,
        right: 12,
      }}
      toastOptions={{
        classNames: {
          toast: 'sym-toast',
          error: 'sym-toast-error',
        },
      }}
    />
  );
}

export function dismissAllToasts(): void {
  lastPassiveId = null;
  sonnerToast.dismiss();
}
