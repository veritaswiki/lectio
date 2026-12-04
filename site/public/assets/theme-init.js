// Synchronous same-origin theme & language initializer (CSP script-src 'self' compliant).
(() => {
  const THEME_KEY = 'lectio_site_theme';
  const LANG_KEY = 'lectio_site_lang';
  let savedTheme = null;
  let savedLang = null;
  try {
    savedTheme = window.localStorage.getItem(THEME_KEY);
    savedLang = window.localStorage.getItem(LANG_KEY);
  } catch {
    // Ignore storage errors in restricted browsing modes.
  }
  const prefersDark =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches;
  const theme =
    savedTheme === 'light' || savedTheme === 'dark'
      ? savedTheme
      : prefersDark
        ? 'dark'
        : 'light';

  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;

  const lang = savedLang === 'zh' || savedLang === 'en' ? savedLang : 'en';
  root.dataset.lang = lang;
  root.lang = lang === 'zh' ? 'zh-CN' : 'en';

  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) {
    meta.setAttribute('content', theme === 'dark' ? '#080E17' : '#F8F6F1');
  }
})();
