import { USER_TIER_DEFAULTS } from '../../../shared/constants.ts';
import type { LicenseCodeItem, UserTier } from '../../../shared/types.ts';

export type LicenseTierChoice = 'none' | UserTier;

export interface LicenseFormState {
  tier: LicenseTierChoice;
  grantRwkv: boolean;
  durationDays: string;
  quotaMb: string;
  maxUses: string;
  count: string;
  expiresInDays: string;
  note: string;
}

export const INITIAL_LICENSE_FORM: LicenseFormState = {
  tier: 'pro',
  grantRwkv: true,
  durationDays: '30',
  quotaMb: '',
  maxUses: '1',
  count: '1',
  expiresInDays: '',
  note: '',
};

const parseClampedInt = (raw: string, fallback: number, min: number, max: number): number => {
  const parsed = Number.parseInt(raw.trim(), 10);
  return Number.isFinite(parsed) ? Math.max(min, Math.min(max, parsed)) : fallback;
};

const parseOptionalPositiveInt = (raw: string, min: number, max: number): number | null => {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isFinite(parsed) && parsed > 0 ? Math.max(min, Math.min(max, parsed)) : null;
};

export const buildLicenseCreatePayload = (form: LicenseFormState) => ({
  count: parseClampedInt(form.count, 1, 1, 20),
  note: form.note.trim() || undefined,
  grant_tier: form.tier === 'none' ? null : form.tier,
  grant_rwkv: form.grantRwkv,
  grant_quota_mb: parseOptionalPositiveInt(form.quotaMb, 32, 1048576),
  duration_days: parseOptionalPositiveInt(form.durationDays, 1, 3650),
  max_uses: parseClampedInt(form.maxUses, 1, 1, 10000),
  expires_in_days: parseOptionalPositiveInt(form.expiresInDays, 1, 3650),
});

export function describeLicenseGrants(lic: LicenseCodeItem): string {
  const parts: string[] = [];
  if (lic.grant_tier) parts.push(USER_TIER_DEFAULTS[lic.grant_tier].label);
  if (lic.duration_days) parts.push(`${lic.duration_days} 天`);
  else if (lic.grant_tier) parts.push('永久');
  if (lic.grant_rwkv) parts.push('+RWKV 资格');
  if (lic.grant_quota_mb) parts.push(`${lic.grant_quota_mb} MB`);
  if (lic.grant_max_topics !== null) parts.push(lic.grant_max_topics === -1 ? '文档无上限' : `文档 ${lic.grant_max_topics}`);
  if (lic.grant_max_cards !== null) parts.push(lic.grant_max_cards === -1 ? '卡片无上限' : `卡片 ${lic.grant_max_cards}`);
  return parts.join(' · ') || '基础权益';
}

export function licenseStatusInfo(
  lic: LicenseCodeItem,
  now = Date.now(),
): { label: string; tone: 'active' | 'used' | 'expired' | 'revoked' } {
  if (lic.revoked_at !== null) return { label: '已作废', tone: 'revoked' };
  if (lic.expires_at !== null && lic.expires_at <= now) return { label: '已过期', tone: 'expired' };
  if (lic.used_count >= lic.max_uses) return { label: '已用完', tone: 'used' };
  return { label: '可用', tone: 'active' };
}
