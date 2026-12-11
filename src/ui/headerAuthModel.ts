import {
  hasHostedAccountSession,
  isGuestPreviewMode,
  isLocalSingleUserMode,
  requiresHostedSignIn,
  shouldShowHostedAccountUi,
  shouldShowHostedAdminUi,
} from '../../shared/runtimeMode.ts';
import type { AuthStatusPayload } from '../../shared/types.ts';

export type HeaderAuthMode =
  | 'local'
  | 'guest_preview'
  | 'hosted_signin_required'
  | 'hosted_authenticated';

export interface HeaderAuthState {
  mode: HeaderAuthMode;
  showAnyAuthChrome: boolean;
  showTopbarSignIn: boolean;
  showGuestStrip: boolean;
  showStripSignIn: boolean;
  totalHeaderSignInAffordances: 0 | 1;
  allowAuthModal: boolean;
  showAccountCommands: boolean;
  showAdminCommands: boolean;
}

export function resolveHeaderAuthState(
  authStatus: AuthStatusPayload | null | undefined,
  options?: { stripDismissed?: boolean },
): HeaderAuthState {
  const stripDismissed = Boolean(options?.stripDismissed);

  if (!authStatus || isLocalSingleUserMode(authStatus.auth_mode)) {
    return {
      mode: 'local',
      showAnyAuthChrome: false,
      showTopbarSignIn: false,
      showGuestStrip: false,
      showStripSignIn: false,
      totalHeaderSignInAffordances: 0,
      allowAuthModal: false,
      showAccountCommands: false,
      showAdminCommands: false,
    };
  }

  if (isGuestPreviewMode(authStatus)) {
    return {
      mode: 'guest_preview',
      showAnyAuthChrome: true,
      showTopbarSignIn: true,
      showGuestStrip: !stripDismissed,
      showStripSignIn: false,
      totalHeaderSignInAffordances: 1,
      allowAuthModal: true,
      showAccountCommands: false,
      showAdminCommands: false,
    };
  }

  if (requiresHostedSignIn(authStatus)) {
    return {
      mode: 'hosted_signin_required',
      showAnyAuthChrome: true,
      showTopbarSignIn: true,
      showGuestStrip: false,
      showStripSignIn: false,
      totalHeaderSignInAffordances: 1,
      allowAuthModal: true,
      showAccountCommands: false,
      showAdminCommands: false,
    };
  }

  if (hasHostedAccountSession(authStatus)) {
    return {
      mode: 'hosted_authenticated',
      showAnyAuthChrome: false,
      showTopbarSignIn: false,
      showGuestStrip: false,
      showStripSignIn: false,
      totalHeaderSignInAffordances: 0,
      allowAuthModal: false,
      showAccountCommands: shouldShowHostedAccountUi(authStatus),
      showAdminCommands: shouldShowHostedAdminUi(authStatus),
    };
  }

  return {
    mode: 'local',
    showAnyAuthChrome: false,
    showTopbarSignIn: false,
    showGuestStrip: false,
    showStripSignIn: false,
    totalHeaderSignInAffordances: 0,
    allowAuthModal: false,
    showAccountCommands: false,
    showAdminCommands: false,
  };
}
