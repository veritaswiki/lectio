import { Download, Eye, EyeOff, KeyRound, Lock, Mail, ShieldCheck, User, UserPlus, X } from 'lucide-react';
import { type FormEvent, useEffect, useId, useState } from 'react';
import type { AuthStatusPayload } from '../../../shared/types.ts';
import { api } from '../../api/client.ts';
import { GOLDEN_PATH_COPY, useUiLocale } from '../../lib/i18n.ts';
import { errorMessage } from '../../ui/Formatters.ts';
import { UiSegmentedControl } from '../../ui/Primitives.tsx';

export interface AuthModalProps {
  authStatus: AuthStatusPayload;
  onAuthenticated: (status: AuthStatusPayload) => void;
  onClose?: () => void;
}

type AuthTab = 'login' | 'register';

const DESKTOP_RELEASE_URL = 'https://github.com/veritaswiki/lectio/releases/latest';

export function AuthModal({ authStatus, onAuthenticated, onClose }: AuthModalProps) {
  const locale = useUiLocale();
  const copy = GOLDEN_PATH_COPY[locale].auth;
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
        setErrorMsg(copy.errUsername);
        return;
      }
      if (password.length < 8) {
        setErrorMsg(copy.errPasswordLen);
        return;
      }
      if (password !== confirmPassword) {
        setErrorMsg(copy.errPasswordMismatch);
        return;
      }
      if (inviteRequired && !inviteCode.trim()) {
        setErrorMsg(copy.errInviteRequired);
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
        setErrorMsg(errorMessage(err, copy.errRegisterFail));
      } finally {
        setBusy(false);
      }
      return;
    }

    if (!identifier.trim() || !password) {
      setErrorMsg(copy.errMissingCredentials);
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
      setErrorMsg(errorMessage(err, copy.errLoginFail));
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
                aria-label={copy.closeAria}
                disabled={busy}
                onClick={onClose}
              >
                <X size={16} strokeWidth={1.75} />
              </button>
            )}
          </div>
          <h1 id={`${idPrefix}-title`} className="auth-gate-title">
            {tab === 'register' ? copy.registerTitle : copy.loginTitle}
          </h1>
          <p className="auth-gate-sub">
            {tab === 'register' ? copy.registerSub : copy.loginSub}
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
              aria-label={copy.tabAria}
              options={[
                { value: 'login', label: copy.loginTab },
                { value: 'register', label: copy.registerTab },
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
                  <span>{copy.usernameLabel}</span>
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
                  placeholder={copy.usernamePlaceholder}
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                />
              </div>

              <div className="auth-field-row">
                <div className="auth-field">
                  <label htmlFor={`${idPrefix}-reg-pass`}>
                    <Lock size={13} strokeWidth={1.8} />
                    <span>{copy.passwordLabel}</span>
                  </label>
                  <div className="auth-pass-wrap">
                    <input
                      id={`${idPrefix}-reg-pass`}
                      className="text-in"
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      required
                      minLength={8}
                      placeholder={copy.passwordPlaceholder}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                    <button
                      type="button"
                      className="auth-pass-toggle"
                      aria-label={showPassword ? copy.hidePassAria : copy.showPassAria}
                      onClick={() => setShowPassword((v) => !v)}
                    >
                      {showPassword ? <EyeOff size={14} /> : <Eye size={14} />}
                    </button>
                  </div>
                </div>

                <div className="auth-field">
                  <label htmlFor={`${idPrefix}-reg-confirm`}>
                    <Lock size={13} strokeWidth={1.8} />
                    <span>{copy.confirmPasswordLabel}</span>
                  </label>
                  <input
                    id={`${idPrefix}-reg-confirm`}
                    className="text-in"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    required
                    minLength={8}
                    placeholder={copy.confirmPasswordPlaceholder}
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                  />
                </div>
              </div>

              <div className="auth-field-row">
                <div className="auth-field">
                  <label htmlFor={`${idPrefix}-reg-name`}>
                    <span>{copy.displayNameLabel}</span>
                    <em className="auth-opt">{copy.optionalTag}</em>
                  </label>
                  <input
                    id={`${idPrefix}-reg-name`}
                    className="text-in"
                    type="text"
                    maxLength={64}
                    placeholder={copy.displayNamePlaceholder}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                  />
                </div>

                <div className="auth-field">
                  <label htmlFor={`${idPrefix}-reg-email`}>
                    <Mail size={13} strokeWidth={1.8} />
                    <span>{copy.emailLabel}</span>
                    <em className="auth-opt">{copy.optionalTag}</em>
                  </label>
                  <input
                    id={`${idPrefix}-reg-email`}
                    className="text-in"
                    type="email"
                    autoComplete="email"
                    placeholder={copy.emailPlaceholder}
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                  />
                </div>
              </div>

              {inviteRequired && (
                <div className="auth-field">
                  <label htmlFor={`${idPrefix}-reg-invite`}>
                    <span>{copy.inviteLabel}</span>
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
                  <span>{copy.identifierLabel}</span>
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
                  placeholder={copy.identifierPlaceholder}
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                />
              </div>

              <div className="auth-field">
                <label htmlFor={`${idPrefix}-login-pass`}>
                  <Lock size={13} strokeWidth={1.8} />
                  <span>{copy.passwordLabel}</span>
                </label>
                <div className="auth-pass-wrap">
                  <input
                    id={`${idPrefix}-login-pass`}
                    className="text-in"
                    type={showPassword ? 'text' : 'password'}
                    autoComplete="current-password"
                    required
                    placeholder={copy.loginPasswordPlaceholder}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
                  <button
                    type="button"
                    className="auth-pass-toggle"
                    aria-label={showPassword ? copy.hidePassAria : copy.showPassAria}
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
                <span>{busy ? copy.submitRegisterBusy : copy.submitRegister}</span>
              </>
            ) : (
              <>
                <ShieldCheck size={15} strokeWidth={1.8} />
                <span>{busy ? copy.submitLoginBusy : copy.submitLogin}</span>
              </>
            )}
          </button>

          {onClose && (
            <button
              type="button"
              className="btn auth-submit-btn"
              data-guest-dismiss-auth="true"
              disabled={busy}
              onClick={onClose}
            >
              {locale === 'zh-CN' ? '暂不登录，先体验' : copy.continueGuest}
            </button>
          )}
        </form>

        <div className="auth-commercial-card">
          <div className="auth-commercial-row">
            <strong>{copy.desktopDownloadTitle}</strong>
            <a
              className="btn btn-sm"
              href={DESKTOP_RELEASE_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Download size={12} strokeWidth={1.8} />
              <span>{copy.desktopDownloadBtn}</span>
            </a>
          </div>
          <p>{copy.desktopDownloadDesc}</p>
          <p className="auth-commercial-license">
            <KeyRound size={12} strokeWidth={1.8} />
            <span>
              <strong>{copy.earlyBirdTitle}:</strong> {copy.earlyBirdDesc}
            </span>
          </p>
        </div>

        <footer className="auth-gate-foot">
          <ShieldCheck size={13} strokeWidth={1.8} />
          <span>{copy.footerNote}</span>
        </footer>
      </div>
    </div>
  );
}
