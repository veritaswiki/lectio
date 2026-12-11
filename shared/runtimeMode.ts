import type { AuthMode, AuthStatusPayload } from './types.ts';

export type RuntimeDeploymentMode = 'local' | 'hosted';
export type RuntimeChannel = 'release' | 'dev';

export function isLocalSingleUserMode(authMode: AuthMode): authMode is 'off' {
  return authMode === 'off';
}

export function isHostedMultiTenantMode(authMode: AuthMode): authMode is Exclude<AuthMode, 'off'> {
  return authMode !== 'off';
}

export function resolveRuntimeDeploymentMode(authMode: AuthMode): RuntimeDeploymentMode {
  return isHostedMultiTenantMode(authMode) ? 'hosted' : 'local';
}

export function hasHostedAccountSession(
  authStatus: AuthStatusPayload | null | undefined,
): boolean {
  return Boolean(
    authStatus &&
      isHostedMultiTenantMode(authStatus.auth_mode) &&
      authStatus.authenticated &&
      authStatus.user !== null,
  );
}

export function isHostedOwnerAdmin(authStatus: AuthStatusPayload | null | undefined): boolean {
  return hasHostedAccountSession(authStatus) && authStatus?.user?.role === 'owner';
}

export function requiresHostedSignIn(
  authStatus: AuthStatusPayload | null | undefined,
): authStatus is AuthStatusPayload {
  return Boolean(
    authStatus && isHostedMultiTenantMode(authStatus.auth_mode) && !authStatus.authenticated,
  );
}

export function isGuestPreviewMode(
  authStatus: AuthStatusPayload | null | undefined,
): authStatus is AuthStatusPayload {
  return Boolean(
    authStatus &&
      (authStatus.auth_mode === 'open' || authStatus.auth_mode === 'invite') &&
      !authStatus.authenticated,
  );
}

export function shouldShowHostedAccountUi(
  authStatus: AuthStatusPayload | null | undefined,
): boolean {
  return hasHostedAccountSession(authStatus);
}

export function shouldShowHostedAdminUi(
  authStatus: AuthStatusPayload | null | undefined,
): boolean {
  return isHostedOwnerAdmin(authStatus);
}

export type TodayFlowCapability = 'local' | 'hosted-authed' | 'guest-preview';

export function canPersistWorkspaceMutations(
  authStatus: AuthStatusPayload | null | undefined,
): boolean {
  if (!authStatus) {
    return true;
  }
  return isLocalSingleUserMode(authStatus.auth_mode) || hasHostedAccountSession(authStatus);
}

export function resolveTodayFlowCapability(
  authStatus: AuthStatusPayload | null | undefined,
): TodayFlowCapability {
  if (requiresHostedSignIn(authStatus)) {
    return 'guest-preview';
  }
  if (hasHostedAccountSession(authStatus)) {
    return 'hosted-authed';
  }
  return 'local';
}
