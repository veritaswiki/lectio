/**
 * Multi-User Authentication, Quotas, Admin Overview & License Contracts
 */

import type { RWKV_POLICIES, USER_TIERS } from '../constants.ts';

export type AuthMode = 'off' | 'single' | 'invite' | 'open';
export type AuthRole = 'owner' | 'user';
export type UserTier = (typeof USER_TIERS)[number];
export type RwkvPolicy = (typeof RWKV_POLICIES)[number];

export interface AuthUser {
  id: string;
  username: string;
  display_name: string;
  email: string | null;
  email_verified: boolean;
  role: AuthRole;
  tier: UserTier;
  effective_tier: UserTier;
  tier_expires_at: number | null;
  rwkv_enabled: boolean;
  storage_quota_mb: number;
  max_topics: number | null;
  max_cards: number | null;
  created_at: number;
}

export interface AuthCapabilities {
  hosted_multi_tenant: boolean;
  quota_enforced: boolean;
  rwkv_enabled: boolean;
  rwkv_policy: RwkvPolicy;
  email_verification_enabled: boolean;
  registration_open: boolean;
  invite_required: boolean;
}

export interface AuthStatusPayload {
  auth_mode: AuthMode;
  authenticated: boolean;
  user: AuthUser | null;
  capabilities: AuthCapabilities;
}

export interface AuthDeviceTokenItem {
  id: string;
  label: string;
  created_at: number;
  last_used_at: number | null;
}

export interface UserQuotaUsage {
  topics_count: number;
  cards_count: number;
  storage_bytes: number;
  max_topics: number | null;
  max_cards: number | null;
  storage_quota_mb: number;
}

export interface AdminUserItem extends AuthUser {
  data_dir_rel: string;
  disabled: boolean;
  disabled_at: number | null;
  updated_at: number;
  active_sessions: number;
  last_seen_at: number | null;
}

export interface LicenseCodeItem {
  code: string;
  note: string;
  grant_tier: UserTier | null;
  grant_rwkv: boolean;
  grant_quota_mb: number | null;
  grant_max_topics: number | null;
  grant_max_cards: number | null;
  duration_days: number | null;
  max_uses: number;
  used_count: number;
  expires_at: number | null;
  revoked_at: number | null;
  created_at: number;
  created_by_username: string | null;
}

export interface AdminOverviewPayload {
  auth_mode: AuthMode;
  rwkv_policy: RwkvPolicy;
  stats: {
    total_users: number;
    active_users: number;
    disabled_users: number;
    tier_counts: Record<UserTier, number>;
    rwkv_authorized_users: number;
    active_licenses: number;
    total_redemptions: number;
  };
  users: AdminUserItem[];
  licenses: LicenseCodeItem[];
}

export interface RedeemLicenseResult {
  auth: AuthStatusPayload;
  applied: {
    code: string;
    grant_tier: UserTier | null;
    grant_rwkv: boolean;
    grant_quota_mb: number | null;
    tier_expires_at: number | null;
  };
}

