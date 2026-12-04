import { Eye, EyeOff, Lock, Mail, ShieldCheck, User, UserPlus } from 'lucide-react';
import { type FormEvent, useEffect, useId, useState } from 'react';
import type { AuthStatusPayload } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import { UiSegmentedControl } from '../../ui/Primitives.tsx';

export interface AuthModalProps {
  authStatus: AuthStatusPayload;
  onAuthenticated: (status: AuthStatusPayload) => void;
}

type AuthTab = 'register' | 'login';

export function AuthModal({ authStatus, onAuthenticated }: AuthModalProps) {
  const canRegister = authStatus.capabilities.registration_open;
  const inviteRequired = authStatus.capabilities.invite_required;
  const [tab, setTab] = useState<AuthTab>(() => (canRegister ? 'register' : 'login'));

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
    <div className="auth-gate-backdrop" role="presentation">
      <div
        className="auth-gate-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${idPrefix}-title`}
      >
        <div className="auth-gate-head">
          <div className="auth-gate-brand">
            <span className="auth-gate-wordmark serif">Lectio</span>
            <span className="auth-gate-pill mono">Multi-User</span>
          </div>
          <h1 id={`${idPrefix}-title`} className="auth-gate-title">
            {tab === 'register' ? '创建你的独立知识空间' : '登录 Lectio 工作台'}
          </h1>
          <p className="auth-gate-sub">
            {tab === 'register'
              ? '每位用户拥有物理隔离的独立 SQLite 与 Markdown Vault，互不干扰。'
              : '支持使用用户名或已绑定邮箱登录，恢复你的精读与记忆流进度。'}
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
              aria-label="切换注册或登录"
              options={[
                { value: 'register', label: '注册账号' },
                { value: 'login', label: '已有账号登录' },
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
                    <em className="auth-opt">可选 · 后期预留</em>
                  </label>
                  <input
                    id={`${idPrefix}-reg-email`}
                    className="text-in"
                    type="email"
                    autoComplete="email"
                    placeholder="用于后期找回密码与通知"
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
                <span>{busy ? '正在创建独立工作区…' : '注册并进入工作台'}</span>
              </>
            ) : (
              <>
                <ShieldCheck size={15} strokeWidth={1.8} />
                <span>{busy ? '正在验证身份…' : '登录工作台'}</span>
              </>
            )}
          </button>
        </form>

        <footer className="auth-gate-foot">
          <ShieldCheck size={13} strokeWidth={1.8} />
          <span>
            默认启用纯 TypeScript <strong>FSRS-6</strong> 调度引擎；RWKV 神经调度与邮箱验证通道已预留。
          </span>
        </footer>
      </div>
    </div>
  );
}
