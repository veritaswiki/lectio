import { KeyRound, LogOut, UserCheck } from 'lucide-react';
import { type FormEvent, useEffect, useState } from 'react';
import { USER_TIER_DEFAULTS } from '../../../shared/constants.ts';
import type {
  AdminOverviewPayload,
  AdminUserItem,
  UserTier,
} from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { Dialog } from '../../ui/Dialog.tsx';
import { errorMessage } from '../../ui/Formatters.ts';
import { UiSegmentedControl, UiSwitch } from '../../ui/Primitives.tsx';
import type { ToastFn } from '../../ui/Toast.tsx';

export interface AdminUserEditDialogProps {
  user: AdminUserItem | null;
  currentUserId: string;
  onClose: () => void;
  onOverviewChange: (next: AdminOverviewPayload) => void;
  toast: ToastFn;
}

type DurationPreset = 'keep' | 'permanent' | '30' | '90' | '365';

interface UserEditDraft {
  tier: UserTier;
  applyDefaults: boolean;
  durationPreset: DurationPreset;
  rwkv: boolean;
  quotaMb: string;
  maxTopics: string;
  maxCards: string;
  disabled: boolean;
  resetPass: string;
}

const INITIAL_EDIT_DRAFT: UserEditDraft = {
  tier: 'free',
  applyDefaults: true,
  durationPreset: 'keep',
  rwkv: false,
  quotaMb: '256',
  maxTopics: '',
  maxCards: '',
  disabled: false,
  resetPass: '',
};

function parseOptionalCap(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const num = Number.parseInt(trimmed, 10);
  return Number.isFinite(num) && num > 0 ? num : null;
}

export function AdminUserEditDialog({
  user: editingUser,
  currentUserId,
  onClose,
  onOverviewChange,
  toast,
}: AdminUserEditDialogProps) {
  const [draft, setDraft] = useState<UserEditDraft>(INITIAL_EDIT_DRAFT);
  const [editBusy, setEditBusy] = useState(false);

  useEffect(() => {
    if (!editingUser) return;
    setDraft({
      tier: editingUser.tier,
      applyDefaults: false,
      durationPreset: 'keep',
      rwkv: editingUser.rwkv_enabled,
      quotaMb: String(editingUser.storage_quota_mb),
      maxTopics: editingUser.max_topics === null ? '' : String(editingUser.max_topics),
      maxCards: editingUser.max_cards === null ? '' : String(editingUser.max_cards),
      disabled: editingUser.disabled,
      resetPass: '',
    });
  }, [editingUser]);

  const patchDraft = (patch: Partial<UserEditDraft>) =>
    setDraft((prev) => ({ ...prev, ...patch }));

  const handleTierSelect = (nextTier: UserTier) => {
    const defaults = USER_TIER_DEFAULTS[nextTier];
    patchDraft({
      tier: nextTier,
      applyDefaults: true,
      quotaMb: String(defaults.storage_quota_mb),
      maxTopics: defaults.max_topics === null ? '' : String(defaults.max_topics),
      maxCards: defaults.max_cards === null ? '' : String(defaults.max_cards),
      rwkv: defaults.default_rwkv,
    });
  };

  const handleSave = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingUser || editBusy) return;

    const parsedQuota = Number.parseInt(draft.quotaMb.trim(), 10);
    if (!Number.isFinite(parsedQuota) || parsedQuota < 32) {
      toast('存储配额须为 >= 32 MB 的整数', true);
      return;
    }

    const durationPatch =
      draft.durationPreset === 'keep'
        ? undefined
        : draft.durationPreset === 'permanent'
          ? null
          : Number.parseInt(draft.durationPreset, 10);

    setEditBusy(true);
    try {
      const res = await api.adminUpdateUser(editingUser.id, {
        tier: draft.tier,
        apply_tier_defaults: draft.applyDefaults,
        ...(durationPatch !== undefined ? { tier_duration_days: durationPatch } : {}),
        rwkv_enabled: draft.rwkv,
        storage_quota_mb: parsedQuota,
        max_topics: editingUser.role === 'owner' ? undefined : parseOptionalCap(draft.maxTopics),
        max_cards: editingUser.role === 'owner' ? undefined : parseOptionalCap(draft.maxCards),
        disabled: editingUser.id === currentUserId ? undefined : draft.disabled,
      });
      onOverviewChange(res.overview);
      onClose();
      toast(`已更新 @${editingUser.username} 的等级与权限`);
    } catch (err: unknown) {
      toast(errorMessage(err, '保存用户权限失败'), true);
    } finally {
      setEditBusy(false);
    }
  };

  const handleKickSessions = async (target: AdminUserItem) => {
    setEditBusy(true);
    try {
      const res = await api.adminRevokeUserSessions(target.id);
      onOverviewChange(res.overview);
      toast(`已让 @${target.username} 退出全部在线设备`);
    } catch (err: unknown) {
      toast(errorMessage(err, '退出登录操作失败'), true);
    } finally {
      setEditBusy(false);
    }
  };

  const handleAdminResetPass = async () => {
    if (!editingUser) return;
    if (draft.resetPass.length < 8) {
      toast('临时密码长度至少需要 8 个字符', true);
      return;
    }
    setEditBusy(true);
    try {
      await api.adminResetUserPassword(editingUser.id, draft.resetPass);
      patchDraft({ resetPass: '' });
      toast(`已重置 @${editingUser.username} 的登录密码，旧设备已自动退出`);
    } catch (err: unknown) {
      toast(errorMessage(err, '重置密码失败'), true);
    } finally {
      setEditBusy(false);
    }
  };

  return (
    <Dialog
      open={editingUser !== null}
      title={editingUser ? `管理用户权限 · @${editingUser.username}` : '管理用户权限'}
      subtitle={
        editingUser
          ? `${editingUser.display_name} · 数据目录 ${editingUser.data_dir_rel}`
          : undefined
      }
      size="md"
      onClose={() => {
        if (!editBusy) onClose();
      }}
    >
      {editingUser && (
        <form className="auth-settings-form" onSubmit={(e) => void handleSave(e)}>
          <div className="auth-field">
            <label>会员等级（切换后自动填充默认配额，可继续微调）</label>
            <UiSegmentedControl<UserTier>
              value={draft.tier}
              onValueChange={handleTierSelect}
              aria-label="调整用户等级"
              options={[
                { value: 'free', label: '标准版 Free' },
                { value: 'pro', label: '专业版 Pro' },
                { value: 'vip', label: '尊享版 VIP' },
              ]}
            />
          </div>

          {editingUser.role !== 'owner' && (
            <div className="auth-field">
              <label>等级有效期调整</label>
              <UiSegmentedControl<DurationPreset>
                value={draft.durationPreset}
                onValueChange={(durationPreset) => patchDraft({ durationPreset })}
                aria-label="等级有效期"
                options={[
                  { value: 'keep', label: '保持不变' },
                  { value: 'permanent', label: '永久' },
                  { value: '30', label: '30 天' },
                  { value: '90', label: '90 天' },
                  { value: '365', label: '365 天' },
                ]}
              />
            </div>
          )}

          <div className="admin-switch-row">
            <UiSwitch
              checked={draft.rwkv}
              onCheckedChange={(rwkv) => patchDraft({ rwkv })}
              aria-label="授予 RWKV 算法权限"
            />
            <div>
              <strong>授予 RWKV 记忆算法资格</strong>
              <div className="settings-inline-meta">
                开启后，当站点按用户开放 RWKV 时该用户即可使用
              </div>
            </div>
          </div>

          <div className="admin-form-grid-3">
            <div className="auth-field">
              <label htmlFor="admin-edit-quota">存储配额 (MB)</label>
              <input
                id="admin-edit-quota"
                className="text-in mono"
                type="number"
                min={32}
                max={1048576}
                required
                value={draft.quotaMb}
                onChange={(e) => patchDraft({ quotaMb: e.target.value })}
              />
            </div>
            <div className="auth-field">
              <label htmlFor="admin-edit-topics">文档上限（留空无上限）</label>
              <input
                id="admin-edit-topics"
                className="text-in mono"
                type="number"
                min={1}
                max={1000000}
                disabled={editingUser.role === 'owner'}
                placeholder="无上限"
                value={draft.maxTopics}
                onChange={(e) => patchDraft({ maxTopics: e.target.value })}
              />
            </div>
            <div className="auth-field">
              <label htmlFor="admin-edit-cards">卡片上限（留空无上限）</label>
              <input
                id="admin-edit-cards"
                className="text-in mono"
                type="number"
                min={1}
                max={5000000}
                disabled={editingUser.role === 'owner'}
                placeholder="无上限"
                value={draft.maxCards}
                onChange={(e) => patchDraft({ maxCards: e.target.value })}
              />
            </div>
          </div>

          {editingUser.id !== currentUserId && (
            <div className="admin-switch-row">
              <UiSwitch
                checked={draft.disabled}
                onCheckedChange={(disabled) => patchDraft({ disabled })}
                aria-label="停用此账号"
              />
              <div>
                <strong>停用此账号</strong>
                <div className="settings-inline-meta">
                  停用后该用户会立即退出登录，已有数据仍会保留在本地目录中
                </div>
              </div>
            </div>
          )}

          <div className="admin-danger-box">
            <div className="auth-field">
              <label htmlFor="admin-reset-pass">
                <KeyRound size={12} strokeWidth={1.75} /> 管理员重置临时密码（可选，至少 8 位）
              </label>
              <div className="auth-token-create">
                <input
                  id="admin-reset-pass"
                  className="text-in"
                  type="password"
                  minLength={8}
                  placeholder="留空则不修改密码"
                  value={draft.resetPass}
                  onChange={(e) => patchDraft({ resetPass: e.target.value })}
                />
                <button
                  type="button"
                  className="btn"
                  disabled={editBusy || draft.resetPass.length < 8}
                  onClick={() => void handleAdminResetPass()}
                >
                  重置密码
                </button>
              </div>
            </div>
          </div>

          <div className="admin-modal-foot">
            <button
              type="button"
              className="btn"
              disabled={editBusy}
              onClick={() => void handleKickSessions(editingUser)}
            >
              <LogOut size={13} strokeWidth={1.75} /> 强制退出登录
            </button>
            <div className="admin-modal-foot-right">
              <button
                type="button"
                className="btn"
                disabled={editBusy}
                onClick={onClose}
              >
                取消
              </button>
              <button type="submit" className="btn btn-solid" disabled={editBusy}>
                <UserCheck size={14} strokeWidth={1.75} /> {editBusy ? '保存中…' : '保存变更'}
              </button>
            </div>
          </div>
        </form>
      )}
    </Dialog>
  );
}
