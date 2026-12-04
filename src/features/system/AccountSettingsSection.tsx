import {
  ChevronRight,
  Copy,
  KeyRound,
  LogOut,
  Mail,
  ShieldCheck,
  Ticket,
  Trash2,
  User,
} from 'lucide-react';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { USER_TIER_DEFAULTS } from '../../../shared/constants.ts';
import type {
  AuthDeviceTokenItem,
  AuthStatusPayload,
  UserQuotaUsage,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { ConfirmDialog } from '../../ui/Dialog.tsx';
import { errorMessage, fmtDateOnly, fmtDateTime, fmtMb } from '../../ui/Formatters.ts';
import type { ToastFn } from '../../ui/Toast.tsx';

export type AccountSectionKey = 'quota' | 'profile' | 'password' | 'tokens';

export interface AccountSettingsSectionProps {
  authStatus: AuthStatusPayload;
  onAuthStatusChange: (status: AuthStatusPayload) => void;
  onLogout: () => Promise<void>;
  searchQuery?: string;
  /** Optional explicit filter from parent exact row-level search. */
  visibleSections?: readonly AccountSectionKey[];
  toast: ToastFn;
}

function clampPct(used: number, max: number | null): number {
  if (!max || max <= 0) return 0;
  return Math.min(100, Math.max(0, Math.round((used / max) * 100)));
}

function matchesSearch(query: string, keywords: string): boolean {
  if (!query) return true;
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return true;
  const hay = keywords.toLowerCase();
  return tokens.every((tok) => hay.includes(tok));
}

export function AccountSettingsSection({
  authStatus,
  onAuthStatusChange,
  onLogout,
  searchQuery = '',
  visibleSections,
  toast,
}: AccountSettingsSectionProps) {
  const user = authStatus.user;
  const [displayName, setDisplayName] = useState(user?.display_name ?? '');
  const [email, setEmail] = useState(user?.email ?? '');
  const [profileBusy, setProfileBusy] = useState(false);

  const [usage, setUsage] = useState<UserQuotaUsage | null>(null);
  const [licenseCode, setLicenseCode] = useState('');
  const [redeemBusy, setRedeemBusy] = useState(false);

  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [passwordBusy, setPasswordBusy] = useState(false);

  const [tokens, setTokens] = useState<AuthDeviceTokenItem[]>([]);
  const [tokensLoading, setTokensLoading] = useState(false);
  const [newTokenLabel, setNewTokenLabel] = useState('');
  const [createdToken, setCreatedToken] = useState<{ label: string; token: string } | null>(null);
  const [tokenBusy, setTokenBusy] = useState(false);
  const [revokeTarget, setRevokeTarget] = useState<AuthDeviceTokenItem | null>(null);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const [tokensOpen, setTokensOpen] = useState(false);

  useEffect(() => {
    setDisplayName(user?.display_name ?? '');
    setEmail(user?.email ?? '');
  }, [user?.display_name, user?.email]);

  const loadTokens = useCallback(async () => {
    setTokensLoading(true);
    try {
      const res = await api.listDeviceTokens();
      setTokens(res.tokens);
    } catch (err: unknown) {
      toast(errorMessage(err, '读取设备密钥列表失败'), true);
    } finally {
      setTokensLoading(false);
    }
  }, [toast]);

  const loadUsage = useCallback(async () => {
    try {
      const res = await api.getAuthUsage();
      setUsage(res);
    } catch {
      // Usage fetch failure should not block account settings
    }
  }, []);

  useEffect(() => {
    void loadTokens();
    void loadUsage();
  }, [loadTokens, loadUsage]);

  if (!user) return null;

  const tierMeta = USER_TIER_DEFAULTS[user.effective_tier];
  const tierExpired =
    user.role !== 'owner' &&
    user.tier_expires_at !== null &&
    user.tier_expires_at <= Date.now();
  const rwkvActive = authStatus.capabilities.rwkv_enabled;

  const trimmedQuery = searchQuery.trim();
  const isFilteredByParent = visibleSections !== undefined;
  const showQuota = isFilteredByParent
    ? visibleSections.includes('quota')
    : matchesSearch(
        trimmedQuery,
        '账号 安全 等级 权益 会员 配额 用量 存储 文档 卡片 授权码 兑换 升级 tier quota license redeem rwkv account',
      );
  const showProfile = isFilteredByParent
    ? visibleSections.includes('profile')
    : matchesSearch(
        trimmedQuery,
        '账号 安全 资料 个人 显示名 用户名 邮箱 绑定 退出 登录 profile email username logout account',
      );
  const showPassword = isFilteredByParent
    ? visibleSections.includes('password')
    : matchesSearch(
        trimmedQuery,
        '账号 安全 密码 修改 更新 登录 会话 password security account',
      );
  const showTokens = isFilteredByParent
    ? visibleSections.includes('tokens')
    : matchesSearch(
        trimmedQuery,
        '账号 安全 设备 同步 令牌 密钥 device token bearer cli macbook api 吊销 撤销 account',
      );

  const handleRedeem = async (e: FormEvent) => {
    e.preventDefault();
    const cleaned = licenseCode.trim();
    if (!cleaned || redeemBusy) return;
    setRedeemBusy(true);
    try {
      const res = await api.redeemLicenseCode(cleaned);
      onAuthStatusChange(res.auth);
      setLicenseCode('');
      await loadUsage();
      const parts: string[] = [];
      if (res.applied.grant_tier) {
        parts.push(`等级升级为 ${USER_TIER_DEFAULTS[res.applied.grant_tier].label}`);
      }
      if (res.applied.grant_rwkv) {
        parts.push('已开通 RWKV 算法使用资格');
      }
      if (res.applied.grant_quota_mb) {
        parts.push(`存储空间提升至 ${res.applied.grant_quota_mb} MB`);
      }
      toast(parts.length > 0 ? `授权码兑换成功：${parts.join(' · ')}` : '授权码兑换成功');
    } catch (err: unknown) {
      toast(errorMessage(err, '授权码兑换失败'), true);
    } finally {
      setRedeemBusy(false);
    }
  };

  const handleSaveProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (profileBusy) return;
    setProfileBusy(true);
    try {
      const next = await api.updateAuthProfile({
        display_name: displayName.trim(),
        email: email.trim() ? email.trim() : null,
      });
      onAuthStatusChange(next);
      toast('账号资料已更新');
    } catch (err: unknown) {
      toast(errorMessage(err, '更新账号资料失败'), true);
    } finally {
      setProfileBusy(false);
    }
  };

  const handleChangePassword = async (e: FormEvent) => {
    e.preventDefault();
    if (passwordBusy) return;
    if (newPassword.length < 8) {
      toast('新密码长度至少需要 8 个字符', true);
      return;
    }
    if (newPassword !== confirmPassword) {
      toast('两次输入的新密码不一致', true);
      return;
    }
    setPasswordBusy(true);
    try {
      await api.changeAuthPassword({
        current_password: currentPassword,
        new_password: newPassword,
      });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      toast('密码已修改，其他设备将自动退出登录');
    } catch (err: unknown) {
      toast(errorMessage(err, '修改密码失败'), true);
    } finally {
      setPasswordBusy(false);
    }
  };

  const handleCreateToken = async (e: FormEvent) => {
    e.preventDefault();
    const label = newTokenLabel.trim();
    if (!label || tokenBusy) return;
    setTokenBusy(true);
    try {
      const res = await api.createDeviceToken(label);
      setCreatedToken({ label: res.item.label, token: res.token });
      setNewTokenLabel('');
      setTokens((prev) => [res.item, ...prev]);
      toast(`已创建设备密钥「${res.item.label}」，请立即复制保存`);
    } catch (err: unknown) {
      toast(errorMessage(err, '创建设备密钥失败'), true);
    } finally {
      setTokenBusy(false);
    }
  };

  const handleCopyCreatedToken = async () => {
    if (!createdToken) return;
    try {
      await navigator.clipboard.writeText(createdToken.token);
      toast('已复制设备密钥到剪贴板');
    } catch {
      toast('浏览器禁止自动复制，请手动选中复制', true);
    }
  };

  const handleLogoutClick = async () => {
    if (logoutBusy) return;
    setLogoutBusy(true);
    try {
      await onLogout();
    } finally {
      setLogoutBusy(false);
    }
  };

  const topicsPct = usage ? clampPct(usage.topics_count, usage.max_topics) : 0;
  const cardsPct = usage ? clampPct(usage.cards_count, usage.max_cards) : 0;
  const storageUsedMb = usage ? usage.storage_bytes / (1024 * 1024) : 0;
  const storagePct = usage ? clampPct(storageUsedMb, usage.storage_quota_mb) : 0;

  const tierSummaryParts = [
    user.role === 'owner' ? '站点管理员 · 不限用量' : tierMeta.label,
    user.role !== 'owner'
      ? tierExpired
        ? '原等级已到期（已自动切回标准版）'
        : user.tier_expires_at
          ? `有效期至 ${fmtDateOnly(user.tier_expires_at)}`
          : '永久有效'
      : null,
    rwkvActive
      ? 'RWKV 算法已启用'
      : user.rwkv_enabled
        ? '已获 RWKV 资格（等待站点开启）'
        : '使用 FSRS-6 标准算法',
  ].filter(Boolean);

  return (
    <div className="settings-stack">
      {showQuota && (
        <section className="settings-group" aria-label="会员等级、用量与授权码">
          <div className="settings-group-head">
            <h3>会员等级、用量与授权码</h3>
            <span className="settings-inline-meta mono">{tierSummaryParts.join(' · ')}</span>
          </div>

          <div className="quota-grid">
            <div className="quota-meter">
              <div className="quota-meter-head">
                <span>文档数量</span>
                <strong className="mono">
                  {usage ? usage.topics_count : '-'} / {user.max_topics ?? '无上限'}
                </strong>
              </div>
              <div className="quota-track">
                <span
                  className="quota-fill"
                  style={{ width: `${user.max_topics ? topicsPct : 0}%` }}
                />
              </div>
            </div>

            <div className="quota-meter">
              <div className="quota-meter-head">
                <span>记忆卡片</span>
                <strong className="mono">
                  {usage ? usage.cards_count : '-'} / {user.max_cards ?? '无上限'}
                </strong>
              </div>
              <div className="quota-track">
                <span
                  className="quota-fill"
                  style={{ width: `${user.max_cards ? cardsPct : 0}%` }}
                />
              </div>
            </div>

            <div className="quota-meter">
              <div className="quota-meter-head">
                <span>存储空间</span>
                <strong className="mono">
                  {usage ? fmtMb(usage.storage_bytes) : '-'} / {user.storage_quota_mb} MB
                </strong>
              </div>
              <div className="quota-track">
                <span className="quota-fill" style={{ width: `${storagePct}%` }} />
              </div>
            </div>
          </div>

          <form className="auth-token-create" onSubmit={(e) => void handleRedeem(e)}>
            <input
              className="text-in mono"
              type="text"
              maxLength={64}
              placeholder="输入授权码升级等级或解锁功能，例如：SYM-XXXX-XXXX-XXXX"
              value={licenseCode}
              onChange={(e) => setLicenseCode(e.target.value)}
            />
            <button
              type="submit"
              className="btn btn-solid"
              disabled={redeemBusy || !licenseCode.trim()}
            >
              <Ticket size={14} strokeWidth={1.75} />
              <span>{redeemBusy ? '兑换中…' : '立即兑换'}</span>
            </button>
          </form>
        </section>
      )}

      {showProfile && (
        <section className="settings-group" aria-label="个人资料与绑定邮箱">
          <div className="settings-group-head">
            <h3>个人资料与绑定邮箱</h3>
            <span className="settings-inline-meta mono">
              @{user.username} · {user.role === 'owner' ? '管理员' : '普通成员'}
            </span>
          </div>

          <form className="auth-settings-form" onSubmit={(e) => void handleSaveProfile(e)}>
            <div className="auth-field-row">
              <div className="auth-field">
                <label htmlFor="sys-acc-display">
                  <User size={13} strokeWidth={1.75} />
                  <span>显示名称</span>
                </label>
                <input
                  id="sys-acc-display"
                  className="text-in"
                  type="text"
                  maxLength={64}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                />
              </div>

              <div className="auth-field">
                <label htmlFor="sys-acc-email">
                  <Mail size={13} strokeWidth={1.75} />
                  <span>绑定邮箱</span>
                  <em className="auth-opt">
                    {user.email
                      ? user.email_verified
                        ? '已验证'
                        : '已填写 · 暂未开启验证'
                      : '选填 · 用于后续找回密码'}
                  </em>
                </label>
                <input
                  id="sys-acc-email"
                  className="text-in"
                  type="email"
                  placeholder="name@example.com（可留空）"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </div>
            </div>

            <div className="sys-action-bar">
              <button type="submit" className="btn btn-solid" disabled={profileBusy}>
                <ShieldCheck size={14} strokeWidth={1.75} />
                <span>{profileBusy ? '保存中…' : '保存资料'}</span>
              </button>
              <button
                type="button"
                className="btn"
                disabled={logoutBusy}
                onClick={() => void handleLogoutClick()}
              >
                <LogOut size={14} strokeWidth={1.75} />
                <span>{logoutBusy ? '正在退出…' : '退出当前登录'}</span>
              </button>
            </div>
          </form>
        </section>
      )}

      {showPassword && (
        <section className="settings-group" aria-label="修改登录密码">
          <div className="settings-group-head">
            <h3>修改登录密码</h3>
            <span className="settings-inline-meta">修改后，其他设备需要重新登录</span>
          </div>

          <form className="auth-settings-form" onSubmit={(e) => void handleChangePassword(e)}>
            <div className="auth-field">
              <label htmlFor="sys-pass-cur">当前密码</label>
              <input
                id="sys-pass-cur"
                className="text-in"
                type="password"
                autoComplete="current-password"
                required
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
              />
            </div>
            <div className="auth-field-row">
              <div className="auth-field">
                <label htmlFor="sys-pass-new">新密码（至少 8 位）</label>
                <input
                  id="sys-pass-new"
                  className="text-in"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  required
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                />
              </div>
              <div className="auth-field">
                <label htmlFor="sys-pass-confirm">确认新密码</label>
                <input
                  id="sys-pass-confirm"
                  className="text-in"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  required
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                />
              </div>
            </div>
            <div className="sys-action-bar">
              <button type="submit" className="btn" disabled={passwordBusy}>
                <KeyRound size={14} strokeWidth={1.75} />
                <span>{passwordBusy ? '更新中…' : '更新密码'}</span>
              </button>
            </div>
          </form>
        </section>
      )}

      {showTokens && (
        <details
          className="settings-advanced"
          open={trimmedQuery.length > 0 || isFilteredByParent || tokensOpen}
          onToggle={(e) => {
            if (!trimmedQuery && !isFilteredByParent) setTokensOpen(e.currentTarget.open);
          }}
        >
          <summary className="settings-advanced-summary">
            <ChevronRight size={15} strokeWidth={1.75} className="settings-advanced-chevron" />
            <span className="settings-advanced-title">高级选项 · 设备访问密钥</span>
            <span className="settings-advanced-caption mono">
              {tokens.length > 0 ? `${tokens.length} 个有效密钥` : '用于桌面端或命令行同步'}
            </span>
          </summary>

          <div className="settings-advanced-body">
            <p className="settings-muted-note">
              创建独立密钥后，桌面端或脚本可通过 <code className="mono">Authorization: Bearer sym_...</code> 访问你的数据；撤销后立即失效，不影响登录密码。
            </p>

            <form className="auth-token-create" onSubmit={(e) => void handleCreateToken(e)}>
              <input
                className="text-in"
                type="text"
                maxLength={64}
                placeholder="给设备起个名字，例如：我的 MacBook"
                value={newTokenLabel}
                onChange={(e) => setNewTokenLabel(e.target.value)}
              />
              <button
                type="submit"
                className="btn btn-solid"
                disabled={tokenBusy || !newTokenLabel.trim()}
              >
                <KeyRound size={14} strokeWidth={1.75} />
                <span>{tokenBusy ? '创建中…' : '创建新密钥'}</span>
              </button>
            </form>

            {createdToken && (
              <div className="auth-token-reveal" role="status">
                <div className="auth-token-reveal-head">
                  <strong>新密钥「{createdToken.label}」（仅显示这一次，请立即保存）</strong>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => void handleCopyCreatedToken()}
                  >
                    <Copy size={13} strokeWidth={1.75} /> 复制
                  </button>
                </div>
                <code className="mono auth-token-secret">{createdToken.token}</code>
              </div>
            )}

            <div className="settings-flat-list">
              {tokensLoading && tokens.length === 0 ? (
                <p className="settings-muted-note">正在加载密钥列表…</p>
              ) : tokens.length === 0 ? (
                <p className="settings-muted-note">还没有创建设备访问密钥。</p>
              ) : (
                tokens.map((item) => (
                  <div key={item.id} className="settings-flat-item">
                    <div className="settings-flat-item-main">
                      <strong>{item.label}</strong>
                      <small className="mono settings-inline-meta">
                        创建于 {fmtDateTime(item.created_at, '尚未使用')} · 最近使用：
                        {fmtDateTime(item.last_used_at, '尚未使用')}
                      </small>
                    </div>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setRevokeTarget(item)}
                    >
                      <Trash2 size={13} strokeWidth={1.75} /> 撤销
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>
        </details>
      )}

      <ConfirmDialog
        open={revokeTarget !== null}
        title="撤销设备密钥"
        message={
          revokeTarget
            ? `确定撤销「${revokeTarget.label}」吗？撤销后，使用该密钥的桌面端或脚本将无法再访问你的数据。`
            : ''
        }
        confirmLabel="确认撤销"
        danger
        onClose={() => setRevokeTarget(null)}
        onConfirm={async () => {
          if (!revokeTarget) return;
          const targetId = revokeTarget.id;
          await api.revokeDeviceToken(targetId);
          setTokens((prev) => prev.filter((t) => t.id !== targetId));
          toast('已撤销该设备密钥');
        }}
      />
    </div>
  );
}
