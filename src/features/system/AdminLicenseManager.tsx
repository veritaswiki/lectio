import { Ban, Copy, Plus, Ticket } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { USER_TIER_DEFAULTS } from '../../../shared/constants.ts';
import type {
  AdminOverviewPayload,
  LicenseCodeItem,
  UserTier,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { errorMessage, fmtDateShort } from '../../ui/Formatters.ts';
import { UiSegmentedControl, UiSwitch } from '../../ui/Primitives.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';

export interface AdminLicenseManagerProps {
  licenses: LicenseCodeItem[];
  onOverviewChange: (next: AdminOverviewPayload) => void;
  toast: ToastFn;
}

type LicenseTierChoice = 'none' | UserTier;

function describeLicenseGrants(lic: LicenseCodeItem): string {
  const parts: string[] = [];
  if (lic.grant_tier) {
    parts.push(USER_TIER_DEFAULTS[lic.grant_tier].label);
  }
  if (lic.duration_days) {
    parts.push(`${lic.duration_days} 天`);
  } else if (lic.grant_tier) {
    parts.push('永久');
  }
  if (lic.grant_rwkv) {
    parts.push('+RWKV 资格');
  }
  if (lic.grant_quota_mb) {
    parts.push(`${lic.grant_quota_mb} MB`);
  }
  if (lic.grant_max_topics !== null) {
    parts.push(lic.grant_max_topics === -1 ? '文档无上限' : `文档 ${lic.grant_max_topics}`);
  }
  if (lic.grant_max_cards !== null) {
    parts.push(lic.grant_max_cards === -1 ? '卡片无上限' : `卡片 ${lic.grant_max_cards}`);
  }
  return parts.join(' · ') || '基础权益';
}

function licenseStatusInfo(
  lic: LicenseCodeItem,
  now = Date.now(),
): {
  label: string;
  tone: 'active' | 'used' | 'expired' | 'revoked';
} {
  if (lic.revoked_at !== null) return { label: '已作废', tone: 'revoked' };
  if (lic.expires_at !== null && lic.expires_at <= now) return { label: '已过期', tone: 'expired' };
  if (lic.used_count >= lic.max_uses) return { label: '已用完', tone: 'used' };
  return { label: '可用', tone: 'active' };
}

export function AdminLicenseManager({
  licenses,
  onOverviewChange,
  toast,
}: AdminLicenseManagerProps) {
  const [licTier, setLicTier] = useState<LicenseTierChoice>('pro');
  const [licGrantRwkv, setLicGrantRwkv] = useState(true);
  const [licDurationDays, setLicDurationDays] = useState('30');
  const [licQuotaMb, setLicQuotaMb] = useState('');
  const [licMaxUses, setLicMaxUses] = useState('1');
  const [licCount, setLicCount] = useState('1');
  const [licExpiresInDays, setLicExpiresInDays] = useState('');
  const [licNote, setLicNote] = useState('');
  const [licBusy, setLicBusy] = useState(false);
  const [freshLicenses, setFreshLicenses] = useState<LicenseCodeItem[]>([]);
  const [revokeLicenseTarget, setRevokeLicenseTarget] = useState<LicenseCodeItem | null>(null);

  const handleCreateLicenses = async (e: FormEvent) => {
    e.preventDefault();
    if (licBusy) return;

    const count = Math.max(1, Math.min(20, Number.parseInt(licCount, 10) || 1));
    const maxUses = Math.max(1, Number.parseInt(licMaxUses, 10) || 1);
    const durationDays = licDurationDays.trim() ? Number.parseInt(licDurationDays.trim(), 10) : null;
    const quotaMb = licQuotaMb.trim() ? Number.parseInt(licQuotaMb.trim(), 10) : null;
    const expiresInDays = licExpiresInDays.trim()
      ? Number.parseInt(licExpiresInDays.trim(), 10)
      : null;

    setLicBusy(true);
    try {
      const res = await api.adminCreateLicenseCodes({
        count,
        note: licNote.trim() || undefined,
        grant_tier: licTier === 'none' ? null : licTier,
        grant_rwkv: licGrantRwkv,
        grant_quota_mb: quotaMb,
        duration_days: durationDays,
        max_uses: maxUses,
        expires_in_days: expiresInDays,
      });
      onOverviewChange(res.overview);
      setFreshLicenses(res.licenses);
      setLicNote('');
      toast(`已生成 ${res.licenses.length} 个授权码`);
    } catch (err: unknown) {
      toast(errorMessage(err, '生成授权码失败'), true);
    } finally {
      setLicBusy(false);
    }
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`已复制${label}`);
    } catch {
      toast('浏览器禁止自动复制，请手动选中复制', true);
    }
  };

  return (
    <>
      <section className="settings-group" aria-label="生成授权码">
        <div className="settings-group-head">
          <h3 className="settings-head-with-ico">
            <Ticket size={15} strokeWidth={1.75} /> 生成新授权码
          </h3>
          <span className="settings-inline-meta">用户在「账号与安全」输入即可立即生效</span>
        </div>

        <form className="auth-settings-form" onSubmit={(e) => void handleCreateLicenses(e)}>
          <div className="admin-form-grid">
            <div className="auth-field">
              <label>授予会员等级</label>
              <UiSegmentedControl<LicenseTierChoice>
                value={licTier}
                onValueChange={(next) => {
                  setLicTier(next);
                  if (next === 'pro' || next === 'vip') {
                    setLicGrantRwkv(true);
                  }
                }}
                aria-label="授予等级"
                options={[
                  { value: 'none', label: '不改等级' },
                  { value: 'free', label: 'Free' },
                  { value: 'pro', label: 'Pro' },
                  { value: 'vip', label: 'VIP' },
                ]}
              />
            </div>

            <div className="auth-field">
              <label>同时授予 RWKV 算法权限</label>
              <div className="admin-switch-row">
                <UiSwitch
                  checked={licGrantRwkv}
                  onCheckedChange={setLicGrantRwkv}
                  aria-label="授予 RWKV 算法权限"
                />
                <span className="settings-inline-meta">
                  {licGrantRwkv ? '兑换后自动获得 RWKV 使用资格' : '仅调整等级或存储空间'}
                </span>
              </div>
            </div>
          </div>

          <div className="admin-form-grid-4">
            <div className="auth-field">
              <label htmlFor="admin-lic-days">等级有效天数（留空永久）</label>
              <input
                id="admin-lic-days"
                className="text-in mono"
                type="number"
                min={1}
                max={3650}
                placeholder="永久"
                value={licDurationDays}
                onChange={(e) => setLicDurationDays(e.target.value)}
              />
            </div>
            <div className="auth-field">
              <label htmlFor="admin-lic-quota">额外存储配额 MB（可选）</label>
              <input
                id="admin-lic-quota"
                className="text-in mono"
                type="number"
                min={32}
                max={1048576}
                placeholder="默认跟等级"
                value={licQuotaMb}
                onChange={(e) => setLicQuotaMb(e.target.value)}
              />
            </div>
            <div className="auth-field">
              <label htmlFor="admin-lic-uses">单码可用次数</label>
              <input
                id="admin-lic-uses"
                className="text-in mono"
                type="number"
                min={1}
                max={10000}
                value={licMaxUses}
                onChange={(e) => setLicMaxUses(e.target.value)}
              />
            </div>
            <div className="auth-field">
              <label htmlFor="admin-lic-count">批量生成数量 (1-20)</label>
              <input
                id="admin-lic-count"
                className="text-in mono"
                type="number"
                min={1}
                max={20}
                value={licCount}
                onChange={(e) => setLicCount(e.target.value)}
              />
            </div>
          </div>

          <div className="auth-field-row">
            <div className="auth-field">
              <label htmlFor="admin-lic-note">备注标签（可选）</label>
              <input
                id="admin-lic-note"
                className="text-in"
                type="text"
                maxLength={120}
                placeholder="例如：首批内测 Pro 月卡"
                value={licNote}
                onChange={(e) => setLicNote(e.target.value)}
              />
            </div>
            <div className="auth-field">
              <label htmlFor="admin-lic-exp">授权码有效期天数（留空不过期）</label>
              <input
                id="admin-lic-exp"
                className="text-in mono"
                type="number"
                min={1}
                max={3650}
                placeholder="长期可兑换"
                value={licExpiresInDays}
                onChange={(e) => setLicExpiresInDays(e.target.value)}
              />
            </div>
          </div>

          <div className="sys-action-bar">
            <button type="submit" className="btn btn-solid" disabled={licBusy}>
              <Plus size={14} strokeWidth={1.75} />
              <span>{licBusy ? '生成中…' : '生成授权码'}</span>
            </button>
          </div>
        </form>

        {freshLicenses.length > 0 && (
          <div className="auth-token-reveal" role="status">
            <div className="auth-token-reveal-head">
              <strong>刚刚生成的 {freshLicenses.length} 个授权码</strong>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  void copyText(
                    freshLicenses.map((l) => l.code).join('\n'),
                    `全部 ${freshLicenses.length} 个授权码`,
                  )
                }
              >
                <Copy size={13} strokeWidth={1.75} /> 复制全部
              </button>
            </div>
            <code className="mono auth-token-secret">
              {freshLicenses.map((l) => l.code).join('\n')}
            </code>
          </div>
        )}
      </section>

      <section className="settings-group" aria-label="授权码历史清单">
        <div className="settings-group-head">
          <h3>授权码清单与状态</h3>
          <span className="settings-inline-meta mono">共 {licenses.length} 条</span>
        </div>

        <div className="settings-flat-list">
          {licenses.length === 0 ? (
            <p className="settings-muted-note">暂未生成过授权码。</p>
          ) : (
            licenses.map((lic) => {
              const st = licenseStatusInfo(lic);
              return (
                <div
                  key={lic.code}
                  className={`settings-flat-item${st.tone !== 'active' ? ' is-muted' : ''}`}
                >
                  <div className="settings-flat-item-main">
                    <div className="settings-flat-title-line">
                      <code className="mono admin-license-code">{lic.code}</code>
                      <span className="settings-inline-meta mono">
                        · {st.label} · {lic.used_count}/{lic.max_uses} 次
                      </span>
                    </div>
                    <div className="settings-inline-meta">
                      权益：{describeLicenseGrants(lic)}
                      {lic.note ? ` · 备注：${lic.note}` : ''}
                      {lic.expires_at ? ` · 截止 ${fmtDateShort(lic.expires_at)}` : ''}
                      {' · '}创建于 {fmtDateShort(lic.created_at)}
                    </div>
                  </div>
                  <div className="settings-flat-item-actions">
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void copyText(lic.code, `授权码 ${lic.code}`)}
                    >
                      <Copy size={13} strokeWidth={1.75} /> 复制
                    </button>
                    {st.tone === 'active' && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setRevokeLicenseTarget(lic)}
                      >
                        <Ban size={13} strokeWidth={1.75} /> 作废
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>

      <ConfirmDialog
        open={revokeLicenseTarget !== null}
        title="作废授权码"
        message={
          revokeLicenseTarget
            ? `确定作废授权码「${revokeLicenseTarget.code}」吗？作废后无法再被新用户兑换（已兑换用户的权益不受影响）。`
            : ''
        }
        confirmLabel="确认作废"
        danger
        onClose={() => setRevokeLicenseTarget(null)}
        onConfirm={async () => {
          if (!revokeLicenseTarget) return;
          const res = await api.adminRevokeLicenseCode(revokeLicenseTarget.code);
          onOverviewChange(res.overview);
          toast(`已作废授权码 ${revokeLicenseTarget.code}`);
        }}
      />
    </>
  );
}
