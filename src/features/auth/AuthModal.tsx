import { Eye, EyeOff, Lock, Mail, ShieldCheck, User, UserPlus, X } from 'lucide-react';
import { type FormEvent, useEffect, useId, useState } from 'react';
import type { AuthStatusPayload } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import { UiSegmentedControl } from '../../ui/Primitives.tsx';

export interface AuthModalProps {
  authStatus: AuthStatusPayload;
  onAuthenticated: (status: AuthStatusPayload) => void;
  onClose?: () => void;
}

type AuthTab = 'login' | 'register';

export function AuthModal({ authStatus, onAuthenticated, onClose }: AuthModalProps) {
  const canRegister = authStatus.capabilities.registration_open;
  const inviteRequired = authStatus.capabilities.invite_required;
  const [tab, setTab] = useState<AuthTab>('login');

  const [identifier, setIdentifier] = useState('');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const idPrefix = useId();

  useEffect(() => {
    if (!canRegister && tab === 'register') {
      setTab('login');
    }
  }, [canRegister, tab]);

  useEffect(() => {
    if (!onClose) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [busy, onClose]);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setErrorMsg(null);

    if (tab === 'register') {
      const trimmedUser = username.trim().toLowerCase();
      if (!/^[a-z0-9][a-z0-9_-]{2,31}$/.test(trimmedUser)) {
        setErrorMsg('用户名须为 3–32 位小写字母、数字、下划线或短横线，且以字母或数字开头');
        return;
      }
      if (password.length < 8) {
        setErrorMsg('密码长度至少需要 8 个字符');
        return;
      }
      if (password !== confirmPassword) {
        setErrorMsg('两次输入的密码不一致');
        return;
      }
      if (inviteRequired && !inviteCode.trim()) {
        setErrorMsg('请输入邀请码');
        return;
      }

      setBusy(true);
      try {
        const nextStatus = await api.registerAuth({
          username: trimmedUser,
          password,
          display_name: displayName.trim() || undefined,
          email: email.trim() || null,
          invite_code: inviteRequired ? inviteCode.trim() : undefined,
        });
        onAuthenticated(nextStatus);
      } catch (err: unknown) {
        setErrorMsg(errorMessage(err, '注册失败，请检查输入信息'));
      } finally {
        setBusy(false);
      }
      return;
    }

    if (!identifier.trim() || !password) {
      setErrorMsg('请输入账号与密码');
      return;
    }
    setBusy(true);
    try {
      const nextStatus = await api.loginAuth({
        identifier: identifier.trim(),
        password,
      });
      onAuthenticated(nextStatus);
    } catch (err: unknown) {
      setErrorMsg(errorMessage(err, '登录失败，请检查账号或密码'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="auth-gate-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget && onClose && !busy) {
          onClose();
        }
      }}
    >
      <div
        className="auth-gate-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${idPrefix}-title`}
      >
        <div className="auth-gate-head">
          <div className="auth-gate-brand">
            <span className="auth-gate-wordmark serif">Lectio</span>
            {onClose && (
              <button
                type="button"
                className="icon-btn"
                aria-label="关闭登录窗口"
                disabled={busy}
                onClick={onClose}
              >
                <X size={16} strokeWidth={1.75} />
              </button>
            )}
          </div>
          <h1 id={`${idPrefix}-title`} className="auth-gate-title">
            {tab === 'register' ? '创建 Lectio 账号' : '登录以同步你的阅读与记忆'}
          </h1>
          <p className="auth-gate-sub">
            {tab === 'register'
              ? '创建账号后可在多设备间安全同步精读进度、笔记与复习计划，并随时完整导出。'
              : '登录账号以开启跨设备云端备份与同步，恢复你的精读、笔记与复习进度。'}
          </p>
        </div>

        {canRegister && (
          <div className="auth-gate-tabs">
            <UiSegmentedControl<AuthTab>
              value={tab}
              onValueChange={(next) => {
                setTab(next);
                setErrorMsg(null);
              }}
              aria-label="切换登录或注册"
              options={[
                { value: 'login', label: '登录账号' },
                { value: 'register', label: '注册新账号' },
              ]}
            />
          </div>
        )}

        <form className="auth-gate-form" onSubmit={(e) => void handleSubmit(e)}>
          {tab === 'register' ? (
            <>
              <div className="auth-field">
                <label htmlFor={`${idPrefix}-reg-user`}>
                  <User size={13} strokeWidth={1.8} />
                  <span>用户名</span>
                </label>
                <input
                  id={`${idPrefix}-reg-user`}
                  className="text-in"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  autoFocus
                  required
                  placeholder="例如：alice_notes（3-32位小写字母/数字）"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                />
              </div>

              <div className="auth-field-row">
                <div className="auth-field">
                  <label htmlFor={`${idPrefix}-reg-pass`}>
                    <Lock size={13} strokeWidth={1.8} />
                    <span>密码</span>
                  </label>
                  <div className="auth-pass-wrap">
                    <input
                      id={`${idPrefix}-reg-pass`}
                      className="text-in"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      minLength={8}
                      placeholder="至少 8 位字符"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      className="auth-pass-toggle"
                      aria-label={showPassword ? '隐藏密码' : '显示密码'}
                      onClick={() => setShowPassword((v) => !v)}
                    >
                      {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                </div>

                <div className="auth-field">
                  <label htmlFor={`${idPrefix}-reg-confirm`}>
                    <Lock size={13} strokeWidth={1.8} />
                    <span>确认密码</span>
                  </label>
                  <input
                    id={`${idPrefix}-reg-confirm`}
                    className="text-in"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    minLength={8}
                    placeholder="再次输入密码"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                  />
                </div>
              </div>

              <div className="auth-field-row">
                <div className="auth-field">
                  <label htmlFor={`${idPrefix}-reg-name`}>
                    <span>显示名称</span>
                    <em className="auth-opt">可选</em>
                  </label>
                  <input
                    id={`${idPrefix}-reg-name`}
                    className="text-in"
                    type="text"
                    maxLength={64}
                    placeholder="留空默认与用户名一致"
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                  />
                </div>

                <div className="auth-field">
                  <label htmlFor={`${idPrefix}-reg-email`}>
                    <Mail size={13} strokeWidth={1.8} />
                    <span>邮箱</span>
                    <em className="auth-opt">可选</em>
                  </label>
                  <input
                    id={`${idPrefix}-reg-email`}
                    className="text-in"
                    type="email"
                    autoComplete="email"
                    placeholder="用于账号找回与同步提醒"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
              </div>

              {inviteRequired && (
                <div className="auth-field">
                  <label htmlFor={`${idPrefix}-reg-invite`}>
                    <span>邀请码</span>
                  </label>
                  <input
                    id={`${idPrefix}-reg-invite`}
                    className="text-in mono"
                    type="text"
                    required
                    placeholder="SYM-XXXXXXXXXXXX"
                    value={inviteCode}
                    onChange={(e) => setInviteCode(e.target.value)}
                  />
                </div>
              )}
            </>
          ) : (
            <>
              <div className="auth-field">
                <label htmlFor={`${idPrefix}-login-id`}>
                  <User size={13} strokeWidth={1.8} />
                  <span>用户名或邮箱</span>
                </label>
                <input
                  id={`${idPrefix}-login-id`}
                  className="text-in"
                  type="text"
                  autoComplete="username"
                  autoCapitalize="none"
                  autoCorrect="off"
                  spellCheck={false}
                  autoFocus
                  required
                  placeholder="输入用户名或已绑定邮箱"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                />
              </div>

              <div className="auth-field">
                <label htmlFor={`${idPrefix}-login-pass`}>
                  <Lock size={13} strokeWidth={1.8} />
                  <span>密码</span>
                </label>
                <div className="auth-pass-wrap">
                  <input
                    id={`${idPrefix}-login-pass`}
                    className="text-in"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    placeholder="输入登录密码"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  <button
                    type="button"
                    className="auth-pass-toggle"
                    aria-label={showPassword ? '隐藏密码' : '显示密码'}
                    onClick={() => setShowPassword((v) => !v)}
                  >
                    {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                  </button>
                </div>
              </div>
            </>
          )}

          {errorMsg && (
            <div className="auth-error-banner" role="alert">
              {errorMsg}
            </div>
          )}

          <button type="submit" className="btn btn-solid auth-submit-btn" disabled={busy}>
            {tab === 'register' ? (
              <>
                <UserPlus size={15} strokeWidth={1.8} />
                <span>{busy ? '正在创建账号…' : '注册并开启同步'}</span>
              </>
            ) : (
              <>
                <ShieldCheck size={15} strokeWidth={1.8} />
                <span>{busy ? '正在登录…' : '登录并同步'}</span>
              </>
            )}
          </button>

          {onClose && (
            <button
              type="button"
              className="btn auth-submit-btn"
              disabled={busy}
              onClick={onClose}
            >
              暂不登录，先体验
            </button>
          )}
        </form>

        <footer className="auth-gate-foot">
          <ShieldCheck size={13} strokeWidth={1.8} />
          <span>
            你的阅读与笔记保持私密，随时可导出到本地；登录仅用于跨设备云端备份与同步。
          </span>
        </footer>
      </div>
    </div>
  );
}
