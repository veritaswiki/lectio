import { useSyncExternalStore } from 'react';
import { WORKSPACE_COPY } from './i18nCopy.ts';
import { readStorageString, STORAGE_KEYS, writeStorageString } from './storage.ts';

export { WORKSPACE_COPY };

export type UiLocale = 'zh-CN' | 'en';

export const GOLDEN_PATH_COPY = {
  'zh-CN': {
    stages: {
      read: '精读',
      daily: '日记',
      whiteboard: '白板',
      memory: '复习',
      lexicon: '词库',
      system: '设置中心',
    },
    topbar: {
      library: '资料库',
      libraryAria: '资料库抽屉',
      libraryTitle: '展开或收起资料库 (⌘\\)',
      brandTitle: '返回精读画布 (G R)',
      navAria: '主工作区导航',
      search: '搜索',
      searchAria: '全局搜索与命令面板',
      searchTitle: '全局搜索、跳转文档与命令面板 (⌘K)',
      themeAria: '切换主题',
      themeToLight: '切换为石纸浅色主题',
      themeToDark: '切换为深海暗色主题',
      settingsAria: '设置中心',
      settingsTitle: '设置中心 (G S)',
      signInSync: '登录 / 同步',
      signInTitle: '登录账号以开启跨设备同步与云端备份',
      signInAria: '登录或同步账号',
      capture: '入库',
      captureTitle: '快速入库、剪藏与智能分章导入',
      vaultSync: '本地同步',
      localeToggleTitle: 'Switch to English',
      localeToggleLabel: 'EN',
      pinTodayTitle: '置顶今日日记',
      pinCountTitle: (n: number) => `已置顶 ${n} 项 · 点击置顶今日日记`,
      pinTodayAria: '置顶今日日记',
      pinCountAria: (n: number) => `已置顶 ${n} 张卡片，点击打开今日日记`,
      docTabTitle: '点击切换文档 · 拖拽调整标签顺序',
      todayGoalDoneAria: '今日复习目标已完成',
    },
    guestStrip: {
      badge: '访客体验模式',
      stepRead: '1. 精读',
      stepExtract: '2. 摘录',
      stepWhiteboard: '3. 白板',
      stepReview: '4. 每日复习',
      ctaDownload: '下载本地桌面版',
      ctaSignIn: '早鸟许可 / 登录同步',
      ctaDismiss: '收起访客引导栏',
      ctaPreview: '预览文稿 / 网址',
      previewPlaceholderMd: '粘贴 Markdown 内容，立即只读预览精读排版与挖空效果…',
      previewPlaceholderUrl: '输入公开网页链接（https://...），只读预览排版…',
      previewSubmit: '立即预览',
      previewBusy: '正在加载预览…',
      previewModeMd: 'Markdown',
      previewModeUrl: '公开链接',
      previewReadOnlyNote: '只读预览不会写入服务器数据；登录后可保存并同步。',
    },
    auth: {
      closeAria: '关闭登录窗口',
      loginTitle: '登录以同步你的阅读与记忆',
      registerTitle: '创建 Lectio 账号',
      loginSub: '登录账号以开启跨设备云端备份与同步，恢复你的精读、笔记与复习进度。',
      registerSub: '创建账号后可在多设备间安全同步精读进度、笔记与复习计划，并随时完整导出。',
      tabAria: '切换登录或注册',
      loginTab: '登录账号',
      registerTab: '注册新账号',
      usernameLabel: '用户名',
      usernamePlaceholder: '例如：alice_notes（3-32位小写字母/数字）',
      identifierLabel: '用户名或邮箱',
      identifierPlaceholder: '输入用户名或已绑定邮箱',
      passwordLabel: '密码',
      passwordPlaceholder: '至少 8 位字符',
      loginPasswordPlaceholder: '输入登录密码',
      confirmPasswordLabel: '确认密码',
      confirmPasswordPlaceholder: '再次输入密码',
      displayNameLabel: '显示名称',
      displayNamePlaceholder: '留空默认与用户名一致',
      emailLabel: '邮箱',
      emailPlaceholder: '用于账号找回与同步提醒',
      optionalTag: '可选',
      inviteLabel: '邀请码',
      showPassAria: '显示密码',
      hidePassAria: '隐藏密码',
      submitLogin: '登录并同步',
      submitLoginBusy: '正在登录…',
      submitRegister: '注册并开启同步',
      submitRegisterBusy: '正在创建账号…',
      continueGuest: '暂不登录，先体验',
      desktopDownloadTitle: '本地优先桌面版（免费）',
      desktopDownloadDesc: '完整离线运行，笔记以纯文本 Markdown 保存在本地目录，随时自由同步与迁移。',
      desktopDownloadBtn: '下载桌面版',
      earlyBirdTitle: '早鸟买断许可 & 云同步',
      earlyBirdDesc: '登录账号后可在「设置 → 账号」兑换早鸟许可码，或按需开启云端多端同步。',
      footerNote: '你的阅读与笔记保持私密，随时可导出到本地；登录仅用于跨设备云端备份与同步。',
      errUsername: '用户名须为 3–32 位小写字母、数字、下划线或短横线，且以字母或数字开头',
      errPasswordLen: '密码长度至少需要 8 个字符',
      errPasswordMismatch: '两次输入的密码不一致',
      errInviteRequired: '请输入邀请码',
      errRegisterFail: '注册失败，请检查输入信息',
      errMissingCredentials: '请输入账号与密码',
      errLoginFail: '登录失败，请检查账号或密码',
    },
    toasts: {
      reviewGuestPreview: '访客预览：已本地翻转预演。登录账号或下载本地桌面版即可保存你的复习进度。',
      whiteboardGuestPreview: '访客预览白板：当前为只读演示画布，登录或下载桌面版即可持久化编辑。',
    },
  },
  en: {
    stages: {
      read: 'Read',
      daily: 'Outliner',
      whiteboard: 'Whiteboard',
      memory: 'Review',
      lexicon: 'Lexicon',
      system: 'Settings',
    },
    topbar: {
      library: 'Library',
      libraryAria: 'Library drawer',
      libraryTitle: 'Toggle library drawer (⌘\\)',
      brandTitle: 'Back to Reading Canvas (G R)',
      navAria: 'Primary workspace navigation',
      search: 'Search',
      searchAria: 'Global search and command palette',
      searchTitle: 'Search, jump to topic & commands (⌘K)',
      themeAria: 'Toggle theme',
      themeToLight: 'Switch to light stone theme',
      themeToDark: 'Switch to deep sea dark theme',
      settingsAria: 'Settings',
      settingsTitle: 'Settings (G S)',
      signInSync: 'Sign In / Sync',
      signInTitle: 'Sign in for cross-device sync and cloud backup',
      signInAria: 'Sign in or sync account',
      capture: 'Capture',
      captureTitle: 'Quick capture, clip, or split-chapter import',
      vaultSync: 'Vault Sync',
      localeToggleTitle: '切换为简体中文',
      localeToggleLabel: '中文',
      pinTodayTitle: 'Pin today’s note',
      pinCountTitle: (n: number) => `${n} pinned · Click to pin today’s note`,
      pinTodayAria: 'Pin today’s note',
      pinCountAria: (n: number) => `${n} pinned cards, open today’s note`,
      docTabTitle: 'Click to switch · Drag to reorder',
      todayGoalDoneAria: 'Daily review goal complete',
    },
    guestStrip: {
      badge: 'Guest Preview',
      stepRead: '1. Read',
      stepExtract: '2. Extract',
      stepWhiteboard: '3. Whiteboard',
      stepReview: '4. Daily Review',
      ctaDownload: 'Download Desktop',
      ctaSignIn: 'Early-Bird / Sign In',
      ctaDismiss: 'Dismiss guest preview bar',
      ctaPreview: 'Preview Markdown / URL',
      previewPlaceholderMd: 'Paste Markdown to preview reading layout and clozes read-only…',
      previewPlaceholderUrl: 'Enter a public URL (https://...) to preview read-only…',
      previewSubmit: 'Preview',
      previewBusy: 'Loading preview…',
      previewModeMd: 'Markdown',
      previewModeUrl: 'Public URL',
      previewReadOnlyNote: 'Read-only preview makes no server writes; sign in to save and sync.',
    },
    auth: {
      closeAria: 'Close sign-in dialog',
      loginTitle: 'Sign in to sync your reading & memory',
      registerTitle: 'Create a Lectio account',
      loginSub: 'Sign in to enable cross-device backup and restore your extracts, notes, and daily review schedule.',
      registerSub: 'Create an account for cloud sync across devices while keeping full local export anytime.',
      tabAria: 'Switch between sign in and register',
      loginTab: 'Sign In',
      registerTab: 'Create Account',
      usernameLabel: 'Username',
      usernamePlaceholder: 'e.g. alice_notes (3-32 lowercase chars)',
      identifierLabel: 'Username or email',
      identifierPlaceholder: 'Enter username or linked email',
      passwordLabel: 'Password',
      passwordPlaceholder: 'At least 8 characters',
      loginPasswordPlaceholder: 'Enter your password',
      confirmPasswordLabel: 'Confirm password',
      confirmPasswordPlaceholder: 'Re-enter your password',
      displayNameLabel: 'Display name',
      displayNamePlaceholder: 'Defaults to username',
      emailLabel: 'Email',
      emailPlaceholder: 'For recovery and sync alerts',
      optionalTag: 'Optional',
      inviteLabel: 'Invite code',
      showPassAria: 'Show password',
      hidePassAria: 'Hide password',
      submitLogin: 'Sign In & Sync',
      submitLoginBusy: 'Signing in…',
      submitRegister: 'Create Account & Sync',
      submitRegisterBusy: 'Creating account…',
      continueGuest: 'Continue as Guest',
      desktopDownloadTitle: 'Local-First Desktop (Free)',
      desktopDownloadDesc: 'Run fully offline with your library stored locally as portable plain Markdown.',
      desktopDownloadBtn: 'Download Desktop',
      earlyBirdTitle: 'Early-Bird License & Cloud Sync',
      earlyBirdDesc: 'Redeem an Early-Bird license key in Settings -> Account after signing in, or add cloud sync.',
      footerNote: 'Your reading and notes stay private and exportable locally; sign-in is only for cloud backup and sync.',
      errUsername: 'Username must be 3–32 lowercase letters, digits, underscores, or hyphens starting with alphanumeric',
      errPasswordLen: 'Password must be at least 8 characters',
      errPasswordMismatch: 'Passwords do not match',
      errInviteRequired: 'Invite code is required',
      errRegisterFail: 'Registration failed, please check your details',
      errMissingCredentials: 'Please enter both username/email and password',
      errLoginFail: 'Sign-in failed, please check your credentials',
    },
    toasts: {
      reviewGuestPreview: 'Guest preview: flipped locally. Sign in or download the desktop app to save your review progress.',
      whiteboardGuestPreview: 'Guest preview whiteboard: read-only demo canvas. Sign in or download desktop to save edits.',
    },
  },
} as const;

export type CopyCatalog = (typeof GOLDEN_PATH_COPY)[UiLocale];
export type CopySection = keyof CopyCatalog;

const listeners = new Set<() => void>();
let cachedLocale: UiLocale | null = null;

function isUiLocale(value: string | null | undefined): value is UiLocale {
  return value === 'zh-CN' || value === 'en';
}

export function detectInitialLocale(navLang?: string): UiLocale {
  const stored = readStorageString(STORAGE_KEYS.uiLocale);
  if (isUiLocale(stored)) {
    return stored;
  }
  const candidate = navLang ?? (typeof navigator !== 'undefined' ? navigator.language : 'zh-CN');
  if (!candidate || /^zh/i.test(candidate)) {
    return 'zh-CN';
  }
  return 'en';
}

export function getUiLocale(): UiLocale {
  if (cachedLocale === null) {
    cachedLocale = detectInitialLocale();
    if (typeof document !== 'undefined' && document.documentElement.lang !== cachedLocale) {
      document.documentElement.lang = cachedLocale;
    }
  }
  return cachedLocale;
}

export function setUiLocale(next: UiLocale): void {
  cachedLocale = next;
  writeStorageString(STORAGE_KEYS.uiLocale, next);
  if (typeof document !== 'undefined') {
    document.documentElement.lang = next;
  }
  listeners.forEach((listener) => listener());
}

export function toggleUiLocale(): UiLocale {
  const next: UiLocale = getUiLocale() === 'zh-CN' ? 'en' : 'zh-CN';
  setUiLocale(next);
  return next;
}

export function resetUiLocaleCacheForTest(): void {
  cachedLocale = null;
}

function subscribeUiLocale(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useUiLocale(): UiLocale {
  return useSyncExternalStore(subscribeUiLocale, getUiLocale, () => 'zh-CN');
}

export function useBiText(): (zh: string, en: string) => string {
  const locale = useUiLocale();
  return locale === 'en' ? (_zh, en) => en : (zh) => zh;
}

export function useWorkspaceCopy() {
  const locale = useUiLocale();
  return WORKSPACE_COPY[locale];
}

export function t<S extends CopySection, K extends keyof CopyCatalog[S]>(
  locale: UiLocale,
  section: S,
  key: K,
): CopyCatalog[S][K] {
  return GOLDEN_PATH_COPY[locale][section][key];
}
