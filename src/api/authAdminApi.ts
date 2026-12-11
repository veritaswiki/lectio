import type {
  AdminOverviewPayload,
  AuthDeviceTokenItem,
  AuthRole,
  AuthStatusPayload,
  AuthUser,
  LicenseCodeItem,
  RedeemLicenseResult,
  UserQuotaUsage,
  UserTier,
  WorkspaceSnapshot,
} from '../../shared/types.ts';
import { deleteRequest, patchJson, postJson, request } from './http.ts';

export const authAdminApi = {
  // ── Multi-User Auth / Profile / Reserved Email / Device Tokens ──
  getAuthMe: () => request<AuthStatusPayload>('/api/auth/me'),

  getGuestSnapshot: () => request<WorkspaceSnapshot>('/api/guest/snapshot'),

  previewGuestContent: (input: { markdown?: string; url?: string; title?: string }) =>
    postJson<{
      topic: import('../../shared/types.ts').Topic;
      cloze_count: number;
      source_mode: 'markdown' | 'url';
      read_only: true;
      extracted_chars: number;
      site_name?: string;
    }>('/api/guest/preview', input),

  registerAuth: (input: {
    username: string;
    password: string;
    display_name?: string;
    email?: string | null;
    invite_code?: string;
  }) => postJson<AuthStatusPayload>('/api/auth/register', input),

  loginAuth: (input: { identifier: string; password: string }) =>
    postJson<AuthStatusPayload>('/api/auth/login', input),

  logoutAuth: () => postJson<AuthStatusPayload>('/api/auth/logout'),

  updateAuthProfile: (patch: { display_name?: string; email?: string | null }) =>
    patchJson<AuthStatusPayload>('/api/auth/profile', patch),

  changeAuthPassword: (input: { current_password: string; new_password: string }) =>
    postJson<{ updated: boolean }>('/api/auth/password', input),

  listDeviceTokens: () => request<{ tokens: AuthDeviceTokenItem[] }>('/api/auth/tokens'),

  createDeviceToken: (label: string) =>
    postJson<{ item: AuthDeviceTokenItem; token: string }>('/api/auth/tokens', { label }),

  revokeDeviceToken: (id: string) =>
    deleteRequest<{ deleted: string }>(`/api/auth/tokens/${encodeURIComponent(id)}`),

  getAuthUsage: () => request<UserQuotaUsage>('/api/auth/usage'),

  redeemLicenseCode: (code: string) =>
    postJson<RedeemLicenseResult>('/api/auth/redeem', { code }),

  // ── Owner Admin Console (Users / Tiers / Permissions / Licenses) ──
  getAdminOverview: () => request<AdminOverviewPayload>('/api/admin/overview'),

  adminUpdateUser: (
    userId: string,
    patch: {
      tier?: UserTier;
      apply_tier_defaults?: boolean;
      tier_expires_at?: number | null;
      tier_duration_days?: number | null;
      rwkv_enabled?: boolean;
      storage_quota_mb?: number;
      max_topics?: number | null | 'default';
      max_cards?: number | null | 'default';
      role?: AuthRole;
      disabled?: boolean;
    },
  ) =>
    patchJson<{ user: AuthUser; overview: AdminOverviewPayload }>(
      `/api/admin/users/${encodeURIComponent(userId)}`,
      patch,
    ),

  adminRevokeUserSessions: (userId: string) =>
    postJson<{ revoked: boolean; overview: AdminOverviewPayload }>(
      `/api/admin/users/${encodeURIComponent(userId)}/revoke-sessions`,
    ),

  adminResetUserPassword: (userId: string, newPassword: string) =>
    postJson<{ updated: boolean }>(
      `/api/admin/users/${encodeURIComponent(userId)}/reset-password`,
      { new_password: newPassword },
    ),

  adminCreateLicenseCodes: (input: {
    count?: number;
    prefix?: string;
    note?: string;
    grant_tier?: UserTier | null;
    grant_rwkv?: boolean;
    grant_quota_mb?: number | null;
    grant_max_topics?: number | null;
    grant_max_cards?: number | null;
    duration_days?: number | null;
    max_uses?: number;
    expires_in_days?: number | null;
  }) =>
    postJson<{ licenses: LicenseCodeItem[]; overview: AdminOverviewPayload }>(
      '/api/admin/licenses',
      input,
    ),

  adminRevokeLicenseCode: (code: string) =>
    deleteRequest<{ revoked: { code: string; revoked_at: number }; overview: AdminOverviewPayload }>(
      `/api/admin/licenses/${encodeURIComponent(code)}`,
    ),
};
