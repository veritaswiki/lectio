import { RefreshCw, Search, SlidersHorizontal, Users } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { USER_TIER_DEFAULTS } from '../../../shared/constants.ts';
import type {
  AdminOverviewPayload,
  AdminUserItem,
  AuthMode,
  AuthStatusPayload,
  RwkvPolicy,
  UserTier,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { errorMessage, fmtDateShort, fmtDateTime } from '../../ui/Formatters.ts';
import { UiSegmentedControl } from '../../ui/Primitives.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';
import { AdminLicenseManager } from './AdminLicenseManager.tsx';
import { AdminUserEditDialog } from './AdminUserEditDialog.tsx';

export interface AdminConsoleSectionProps {
  authStatus: AuthStatusPayload;
  toast: ToastFn;
}

type AdminSubTab = 'users' | 'licenses';
type UserFilter = 'all' | UserTier | 'disabled';

const AUTH_MODE_LABELS: Record<AuthMode, string> = {
  off: '本地单人',
  single: '单用户登录',
  invite: '邀请注册',
  open: '开放注册',
};

const RWKV_POLICY_LABELS: Record<RwkvPolicy, string> = {
  disabled: '暂未开放',
  'owner-only': '仅管理员可用',
  'per-user': '按用户开放',
  all: '全部用户开放',
};

export function AdminConsoleSection({ authStatus, toast }: AdminConsoleSectionProps) {
  const currentUserId = authStatus.user?.id ?? '';
  const [overview, setOverview] = useState<AdminOverviewPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [subTab, setSubTab] = useState<AdminSubTab>('users');
  const [searchQuery, setSearchQuery] = useState('');
  const [userFilter, setUserFilter] = useState<UserFilter>('all');
  const [editingUser, setEditingUser] = useState<AdminUserItem | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.getAdminOverview();
      setOverview(data);
    } catch (err: unknown) {
      toast(errorMessage(err, '加载管理员控制台数据失败'), true);
    } finally {
      setLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const filteredUsers = useMemo(() => {
    const list = overview?.users ?? [];
    const q = searchQuery.trim().toLowerCase();
    return list.filter((u) => {
      if (userFilter === 'disabled' && !u.disabled) return false;
      if (
        (userFilter === 'free' || userFilter === 'pro' || userFilter === 'vip') &&
        (u.disabled || u.effective_tier !== userFilter)
      ) {
        return false;
      }
      if (!q) return true;
      return (
        u.username.toLowerCase().includes(q) ||
        u.display_name.toLowerCase().includes(q) ||
        (u.email ?? '').toLowerCase().includes(q)
      );
    });
  }, [overview?.users, searchQuery, userFilter]);

  return (
    <div className="settings-stack">
      <section className="settings-group" aria-label="站点用户总览">
        <div className="settings-group-head">
          <h3>站点用户总览</h3>
          <div className="admin-head-actions">
            {overview && (
              <span className="settings-inline-meta">
                注册方式：{AUTH_MODE_LABELS[overview.auth_mode]} · RWKV 策略：
                {RWKV_POLICY_LABELS[overview.rwkv_policy]}
              </span>
            )}
            <button
              type="button"
              className="btn btn-sm"
              disabled={loading}
              onClick={() => void loadOverview()}
            >
              <RefreshCw size={13} strokeWidth={1.75} className={loading ? 'spin' : ''} /> 刷新
            </button>
          </div>
        </div>

        <div className="settings-stat-strip num">
          {[
            { label: '总注册用户', value: overview?.stats.total_users ?? '-' },
            {
              label: '正常 / 停用',
              value: overview
                ? `${overview.stats.active_users} / ${overview.stats.disabled_users}`
                : '-',
            },
            {
              label: 'Free · Pro · VIP',
              value: overview
                ? `${overview.stats.tier_counts.free} · ${overview.stats.tier_counts.pro} · ${overview.stats.tier_counts.vip}`
                : '-',
            },
            { label: '已授 RWKV 资格', value: overview?.stats.rwkv_authorized_users ?? '-' },
            {
              label: '有效授权码 / 兑换',
              value: overview
                ? `${overview.stats.active_licenses} / ${overview.stats.total_redemptions}`
                : '-',
            },
          ].map((stat) => (
            <div key={stat.label} className="settings-stat-cell">
              <small>{stat.label}</small>
              <strong>{stat.value}</strong>
            </div>
          ))}
        </div>

        {overview?.rwkv_policy === 'disabled' && (
          <p className="settings-muted-note">
            当前站点尚未对普通用户开放 RWKV 算法。你仍可提前为指定用户开启资格或发放授权码，待服务端切换为按用户开放后即可自动生效。
          </p>
        )}

        <div className="admin-subtabs">
          <UiSegmentedControl<AdminSubTab>
            value={subTab}
            onValueChange={setSubTab}
            aria-label="切换管理板块"
            options={[
              { value: 'users', label: `用户管理 (${overview?.stats.total_users ?? 0})` },
              { value: 'licenses', label: `授权码管理 (${overview?.licenses.length ?? 0})` },
            ]}
          />
        </div>
      </section>

      {subTab === 'users' && (
        <section className="settings-group" aria-label="用户列表与权限管理">
          <div className="settings-group-head">
            <h3 className="settings-head-with-ico">
              <Users size={15} strokeWidth={1.75} /> 注册用户与等级权限
            </h3>
            <span className="settings-inline-meta mono">显示 {filteredUsers.length} 位用户</span>
          </div>

          <div className="admin-filter-bar">
            <div className="admin-search-wrap">
              <Search size={13} strokeWidth={1.75} />
              <input
                className="text-in"
                type="search"
                placeholder="搜索用户名、显示名或预留邮箱…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
            <UiSegmentedControl<UserFilter>
              size="sm"
              value={userFilter}
              onValueChange={setUserFilter}
              aria-label="按等级或状态筛选用户"
              options={[
                { value: 'all', label: '全部' },
                { value: 'free', label: 'Free' },
                { value: 'pro', label: 'Pro' },
                { value: 'vip', label: 'VIP' },
                { value: 'disabled', label: '已停用' },
              ]}
            />
          </div>

          <div className="settings-flat-list">
            {loading && !overview ? (
              <p className="settings-muted-note">正在加载用户列表…</p>
            ) : filteredUsers.length === 0 ? (
              <p className="settings-muted-note">没有匹配当前筛选条件的用户。</p>
            ) : (
              filteredUsers.map((u) => {
                const roleTags = [
                  u.role === 'owner' ? '管理员' : null,
                  USER_TIER_DEFAULTS[u.effective_tier].label,
                  u.rwkv_enabled ? 'RWKV 资格' : null,
                  u.disabled ? '已停用' : null,
                ].filter(Boolean);
                return (
                  <div
                    key={u.id}
                    className={`settings-flat-item${u.disabled ? ' is-muted' : ''}`}
                  >
                    <div className="settings-flat-item-main">
                      <div className="settings-flat-title-line">
                        <strong>{u.display_name}</strong>
                        <span className="settings-inline-meta mono">@{u.username}</span>
                        <span className="settings-inline-meta">· {roleTags.join(' · ')}</span>
                      </div>
                      <div className="settings-inline-meta mono">
                        邮箱：{u.email ?? '未绑定'} · 空间 {u.storage_quota_mb} MB · 文档{' '}
                        {u.max_topics ?? '∞'} · 卡片 {u.max_cards ?? '∞'}
                        {u.tier_expires_at && u.role !== 'owner'
                          ? ` · 到期 ${fmtDateShort(u.tier_expires_at)}`
                          : ''}
                        {' · '}在线设备 {u.active_sessions} · 最近活跃{' '}
                        {fmtDateTime(u.last_seen_at, '从未登录')}
                      </div>
                    </div>
                    <div className="settings-flat-item-actions">
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setEditingUser(u)}
                      >
                        <SlidersHorizontal size={13} strokeWidth={1.75} /> 管理权限
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      )}

      {subTab === 'licenses' && (
        <AdminLicenseManager
          licenses={overview?.licenses ?? []}
          onOverviewChange={setOverview}
          toast={toast}
        />
      )}

      <AdminUserEditDialog
        user={editingUser}
        currentUserId={currentUserId}
        onClose={() => setEditingUser(null)}
        onOverviewChange={setOverview}
        toast={toast}
      />
    </div>
  );
}
