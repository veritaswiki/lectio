// Lectio static website progressive enhancement (zero dependencies, CSP script-src 'self').
(() => {
  const THEME_KEY = 'lectio_site_theme';
  const LANG_KEY = 'lectio_site_lang';
  const root = document.documentElement;

  const liveRegion = document.createElement('div');
  liveRegion.className = 'sr-only';
  liveRegion.setAttribute('aria-live', 'polite');
  liveRegion.setAttribute('aria-atomic', 'true');
  document.body.appendChild(liveRegion);

  function announce(message) {
    liveRegion.textContent = '';
    window.requestAnimationFrame(() => {
      liveRegion.textContent = message;
    });
  }

  // --- Header scroll separation ---
  const header = document.querySelector('.site-header');
  if (header) {
    const syncScroll = () => {
      header.classList.toggle('is-scrolled', window.scrollY > 12);
    };
    syncScroll();
    window.addEventListener('scroll', syncScroll, { passive: true });
  }

  // --- Theme toggle ---
  function getTheme() {
    return root.dataset.theme === 'dark' ? 'dark' : 'light';
  }

  function syncThemeControls(theme) {
    const isDark = theme === 'dark';
    document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
      btn.setAttribute('aria-pressed', String(isDark));
      const label = isDark ? 'Switch to light theme' : 'Switch to dark theme';
      btn.setAttribute('aria-label', label);
      btn.setAttribute('title', label);
    });
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', isDark ? '#080E17' : '#F8F6F1');
    }
  }

  function applyTheme(next) {
    root.classList.add('theme-transitioning');
    root.dataset.theme = next;
    root.style.colorScheme = next;
    try {
      window.localStorage.setItem(THEME_KEY, next);
    } catch {
      // Ignore storage errors.
    }
    syncThemeControls(next);
    announce(next === 'dark' ? 'Dark theme enabled' : 'Light theme enabled');
    window.setTimeout(() => {
      root.classList.remove('theme-transitioning');
    }, 240);
  }

  syncThemeControls(getTheme());
  document.querySelectorAll('[data-theme-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      applyTheme(getTheme() === 'dark' ? 'light' : 'dark');
    });
  });

  // --- Bilingual EN / ZH toggle ---
  const I18N = {
    zh: {
      'nav.workflow': '工作流',
      'nav.engine': '记忆引擎',
      'nav.run': '使用方式',
      'nav.docs': '文档',
      'nav.privacy': '隐私',
      'nav.launch': '打开在线版',
      'hero.title': '静心精读，自然长记。',
      'hero.subtitle': '开源、本地优先的一体化工作台（精读 · 大纲 · 活日记流 · 白板 · 复习 · 词库）：在线版运行确定性 FSRS-6，自托管与本地桌面端支持可选 Python 3.11+ RWKV-7 神经调度。',
      'hero.cta': '启动在线版',
      'hero.note.prefix': '免费开源（MIT）· 也可下载 ',
      'hero.note.mac': 'macOS Apple Silicon 桌面版 (v0.2.0 .zip)',
      'hero.note.mid': ' 或 ',
      'hero.note.selfhost': '源码自托管',
      'stage.tab.read': '精读台 · 石纸浅墨',
      'stage.tab.memory': '记忆流 · 深海观星',
      'stage.caption.read': '68ch 循证版心 · Browse-First 零劫持编辑（实测 CLS < 0.06）· 精读 · 大纲 · 活日记流 · 白板 · 复习 · 词库',
      'stage.caption.memory': '揭示前零算法干扰 · 在线版确定性 FSRS-6 · 自托管/本地桌面可选 RWKV-7 神经调度',
      'workflow.title': '阅读、蒸馏与主动回忆，回到同一张书桌',
      'workflow.lead': '不再在阅读器、笔记软件和闪卡工具之间反复复制粘贴。从第一遍精读到长期记忆巩固，全部在同一个克制界面完成。',
      'workflow.r1.title': 'Browse-First 精读、大纲与活日记流',
      'workflow.r1.body': '采用 Browse-First 零劫持编辑（实测 CLS < 0.06），单击划选不会意外跳入编辑框，按 E 显式编辑；无缝贯通精读、嵌套大纲、活日记流、空间白板、复习与词库。',
      'workflow.r2.title': '划选即长的摘录与语境词库',
      'workflow.r2.body': '在原文现场划选即可生成摘录、i+1 原句挖空卡或侧写原子笔记。通过 CSS.highlights 渲染视口级多语种生词高亮与词性标注，不破坏正文结构。',
      'workflow.r3.title': '零干扰主动回忆台',
      'workflow.r3.body': '揭示答案前屏蔽所有稳定性、难度与毫秒遥测，只保留问题本身。按 Space 揭示、H 渐进提示、1 至 4 即时评分，答后按需展开双轨遗忘曲线。',
      'workflow.r4.title': '完全开放的本地数据',
      'workflow.r4.body': '全部数据存于 SQLite WAL 数据库并投影为 Markdown Vault，支持 JSON Canvas v1.0 与本地优先 IndexedDB/OPFS 离线缓存，随时导出 Vault ZIP、Anki TSV 与复习日志 CSV。',
      'engine.title': '按实时回忆概率出卡，告别复习雪崩',
      'engine.lead': '托管在线版（app.lectio.wiki）默认运行确定性 FSRS-6 调度器；在配备 Python 3.11+ 引擎的自托管与本地桌面部署中，可选启用五层 RWKV-7 神经调度器。',
      'engine.label': '目标保留率 R*',
      'engine.rwkv': 'RWKV-7（自托管 / 本地桌面可选）',
      'engine.fsrs': 'FSRS-6（在线版默认）',
      'engine.p1.title': '序列感知与跨卡涟漪',
      'engine.p1.body': '与只看单卡间隔的静态公式不同，RWKV-7 在每次评分后同步更新用户、预设、牌组、笔记与卡片五层隐藏状态，并融入响应耗时流畅度校准。',
      'engine.p2.title': '在线版运行确定性 FSRS-6',
      'engine.p2.body': '托管在线版（app.lectio.wiki）统一运行确定性 FSRS-6，响应迅捷且无 Python 常驻开销；如需 RWKV-7 神经调度，可在本地桌面端或 Python 3.11+ 自托管实例中按需启用。',
      'deploy.title': '在线版、macOS v0.2.0 桌面端与源码自托管',
      'deploy.lead': '在线版免登录即刻体验（确定性 FSRS-6）、下载已发布的 v0.2.0 macOS Apple Silicon 桌面包、基于 Node 22 自托管，或从源码构建 Windows / Linux / Android（即将推出）。',
      'deploy.tab.web': '在线版',
      'deploy.tab.mac': '桌面端',
      'deploy.tab.android': '安卓版',
      'deploy.tab.self': '源码自托管',
      'deploy.web.title': '打开 app.lectio.wiki 免注册体验，按需登录同步',
      'deploy.web.body': '打开即可直接进入完整工作台体验，无需强制注册；登录账号后即可跨设备云端备份与同步。在线版运行确定性 FSRS-6，结合 IndexedDB/OPFS 本地缓存与一键导出。',
      'deploy.web.b1': '零安装，桌面与移动端 PWA 浏览器即开即用',
      'deploy.web.b2': '按用户物理隔离存储，零广告、零行为追踪',
      'deploy.web.b3': '一键导出 Vault ZIP / Anki TSV / Revlog CSV',
      'deploy.web.cta': '前往 app.lectio.wiki',
      'deploy.mac.title': 'macOS Apple Silicon v0.2.0 (.zip) 与桌面源码构建',
      'deploy.mac.body': 'GitHub Releases 当前已发布 v0.2.0 macOS Apple Silicon (.zip) 离线桌面包，支持本机数据存储与可选 Python 3.11+ RWKV-7 神经调度；Windows 与 Linux 桌面安装包目前为源码构建 / 即将推出。',
      'deploy.mac.b1': '现已发布：GitHub Releases 提供 v0.2.0 macOS Apple Silicon (.zip)',
      'deploy.mac.b2': 'Windows 与 Linux 桌面端：当前支持源码运行，预构建安装包即将推出',
      'deploy.mac.b3': '每日首次启动自动做 SQLite 一致性快照备份，数据 100% 留在本机',
      'deploy.mac.cta': '下载 v0.2.0 macOS Apple Silicon (.zip)',
      'deploy.android.title': '安卓端：源码构建 / 即将推出（现可使用 PWA）',
      'deploy.android.body': '预构建安卓 APK 处于源码构建 / 即将推出阶段。目前可在手机浏览器打开 app.lectio.wiki 或自托管地址并安装为 PWA，享受本地优先 IndexedDB/OPFS 离线复习队列。',
      'deploy.android.b1': '原生安卓 APK：源码构建 / 即将推出（v0.2.0 尚未发布预构建包）',
      'deploy.android.b2': '立即可用：移动端浏览器安装 PWA，同步石纸浅墨与深海暗色主题',
      'deploy.android.b3': '内置本地优先 IndexedDB/OPFS 缓存与离线复习队列',
      'deploy.android.cta': '查看安卓计划与 PWA 指南',
      'deploy.self.title': '在你的服务器或笔记本运行',
      'deploy.self.body': '仅需 Node 22（内置 node:sqlite）即可运行确定性 FSRS-6 完整服务；可选配置 Python 3.11+ 与 RWKV-7 权重启用本地神经调度，或开启多用户模式与 Cloudflare Tunnel。',
      'deploy.self.b1': '默认仅监听 127.0.0.1:4318，配合反代安全对外',
      'deploy.self.b2': '内置 systemd 模板、自动备份脚本与管理员后台',
      'deploy.self.b3': '支持 LECTIO_AUTH_MODE=open / invite / single / off',
      'deploy.self.cta': '阅读完整部署文档',
      'footer.tagline': 'MIT 开源协议 · 渐进阅读与神经间隔重复工作台',
    },
  };

  const defaultTexts = new Map();
  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (key) defaultTexts.set(el, el.textContent || '');
  });

  function getLang() {
    return root.dataset.lang === 'zh' ? 'zh' : 'en';
  }

  function applyLang(lang) {
    root.dataset.lang = lang;
    root.lang = lang === 'zh' ? 'zh-CN' : 'en';
    const dict = I18N[lang];
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (!key) return;
      if (lang === 'en') {
        const orig = defaultTexts.get(el);
        if (orig !== undefined) el.textContent = orig;
      } else if (dict && dict[key]) {
        el.textContent = dict[key];
      }
    });
    document.querySelectorAll('[data-lang-toggle]').forEach((btn) => {
      btn.textContent = lang === 'zh' ? 'EN' : '中文';
      btn.setAttribute('aria-label', lang === 'zh' ? 'Switch to English' : '切换为简体中文');
    });
    updateCurveSummary();
    try {
      window.localStorage.setItem(LANG_KEY, lang);
    } catch {
      // Ignore storage errors.
    }
  }

  document.querySelectorAll('[data-lang-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = getLang() === 'zh' ? 'en' : 'zh';
      applyLang(next);
      announce(next === 'zh' ? '已切换为简体中文' : 'Switched to English');
    });
  });

  // --- Accessible segmented tabs ---
  document.querySelectorAll('[data-tabs]').forEach((container) => {
    const tabs = Array.from(container.querySelectorAll('[role="tab"]'));
    const panels = Array.from(container.querySelectorAll('[role="tabpanel"]'));

    function activate(tab) {
      const panelId = tab.getAttribute('aria-controls');
      tabs.forEach((t) => {
        const selected = t === tab;
        t.setAttribute('aria-selected', String(selected));
        t.tabIndex = selected ? 0 : -1;
      });
      panels.forEach((p) => {
        p.hidden = p.id !== panelId;
      });
      const captionTarget = container.getAttribute('data-caption-target');
      if (captionTarget) {
        const capEl = document.getElementById(captionTarget);
        const capKey = tab.getAttribute('data-caption-key');
        const capDefault = tab.getAttribute('data-caption-default') || '';
        if (capEl && capKey) {
          capEl.setAttribute('data-i18n', capKey);
          defaultTexts.set(capEl, capDefault);
          const dict = I18N[getLang()];
          capEl.textContent = getLang() === 'zh' && dict?.[capKey] ? dict[capKey] : capDefault;
        }
      }
    }

    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => activate(tab));
      tab.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          const dir = e.key === 'ArrowRight' ? 1 : -1;
          const next = tabs[(index + dir + tabs.length) % tabs.length];
          activate(next);
          next.focus();
        }
      });
    });
  });

  // --- Interactive RWKV-7 vs FSRS-6 retention curve ---
  let currentRetention = 0.9;
  const curveSvg = document.getElementById('retention-curve-svg');
  const curveSummary = document.getElementById('retention-summary');

  function updateCurveSummary() {
    if (!curveSummary) return;
    const pct = Math.round(currentRetention * 100);
    const rwkvDays = currentRetention === 0.95 ? 5.8 : currentRetention === 0.9 ? 13.4 : 22.6;
    const fsrsDays = currentRetention === 0.95 ? 4.9 : currentRetention === 0.9 ? 11.2 : 19.1;
    if (getLang() === 'zh') {
      curveSummary.textContent = `R* = ${pct}% · RWKV 推荐 ${rwkvDays} 天 · FSRS-6 推荐 ${fsrsDays} 天`;
    } else {
      curveSummary.textContent = `R* = ${pct}% · RWKV interval ${rwkvDays}d · FSRS-6 ${fsrsDays}d`;
    }
  }

  function renderCurve(targetR) {
    if (!curveSvg) return;
    currentRetention = targetR;
    const W = 520;
    const H = 220;
    const padL = 38;
    const padR = 16;
    const padT = 18;
    const padB = 30;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const maxDays = 30;

    const xOf = (d) => padL + (d / maxDays) * plotW;
    const yOf = (r) => padT + (1 - (r - 0.5) / 0.5) * plotH;

    // FSRS-6 power decay approximation vs RWKV sequence-calibrated curve
    const fsrsR = (d) => Math.pow(1 + (19 / 81) * (d / 11.2), -0.5);
    const rwkvR = (d) => Math.pow(1 + (19 / 81) * (d / 13.4), -0.47);

    const buildPath = (fn) => {
      const pts = [];
      for (let i = 0; i <= 60; i += 1) {
        const d = (i / 60) * maxDays;
        const r = Math.max(0.5, Math.min(1, fn(d)));
        pts.push(`${i === 0 ? 'M' : 'L'}${xOf(d).toFixed(1)},${yOf(r).toFixed(1)}`);
      }
      return pts.join(' ');
    };

    const rwkvPath = curveSvg.querySelector('#path-rwkv');
    const rwkvArea = curveSvg.querySelector('#path-rwkv-area');
    const fsrsPath = curveSvg.querySelector('#path-fsrs');
    const threshLine = curveSvg.querySelector('#line-threshold');
    const threshLabel = curveSvg.querySelector('#label-threshold');
    const hitDot = curveSvg.querySelector('#dot-hit');

    const dRwkv = buildPath(rwkvR);
    const dFsrs = buildPath(fsrsR);
    if (rwkvPath) rwkvPath.setAttribute('d', dRwkv);
    if (rwkvArea) {
      rwkvArea.setAttribute(
        'd',
        `${dRwkv} L${xOf(maxDays).toFixed(1)},${yOf(0.5).toFixed(1)} L${xOf(0).toFixed(1)},${yOf(0.5).toFixed(1)} Z`,
      );
    }
    if (fsrsPath) fsrsPath.setAttribute('d', dFsrs);

    const yT = yOf(targetR);
    if (threshLine) {
      threshLine.setAttribute('y1', yT.toFixed(1));
      threshLine.setAttribute('y2', yT.toFixed(1));
    }
    if (threshLabel) {
      threshLabel.setAttribute('y', (yT - 6).toFixed(1));
      threshLabel.textContent = `R* ${Math.round(targetR * 100)}%`;
    }

    const hitDay = targetR === 0.95 ? 5.8 : targetR === 0.9 ? 13.4 : 22.6;
    if (hitDot) {
      hitDot.setAttribute('cx', xOf(hitDay).toFixed(1));
      hitDot.setAttribute('cy', yT.toFixed(1));
    }
    updateCurveSummary();
  }

  const retentionTabs = Array.from(document.querySelectorAll('[data-retention]'));
  if (retentionTabs.length > 0) {
    renderCurve(0.9);
    retentionTabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        const val = Number(tab.getAttribute('data-retention'));
        retentionTabs.forEach((t) => {
          const active = t === tab;
          t.setAttribute('aria-selected', String(active));
          t.tabIndex = active ? 0 : -1;
        });
        if (Number.isFinite(val)) renderCurve(val);
      });
    });
  }

  // --- Copy to clipboard ---
  async function copyText(text) {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fallback below
      }
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.className = 'copy-fallback';
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    document.body.removeChild(ta);
    return ok;
  }

  document.querySelectorAll('[data-copy-target]').forEach((btn) => {
    const defaultLabel = btn.textContent || 'Copy';
    let timer = null;
    btn.addEventListener('click', async () => {
      const targetId = btn.getAttribute('data-copy-target');
      const el = targetId ? document.getElementById(targetId) : null;
      const text = (el?.textContent || '').trim();
      if (!text) return;
      const ok = await copyText(text);
      if (timer) window.clearTimeout(timer);
      btn.setAttribute('data-copied', ok ? 'true' : 'error');
      btn.textContent = ok ? (getLang() === 'zh' ? '已复制' : 'Copied') : 'Error';
      announce(ok ? 'Copied to clipboard' : 'Copy failed');
      timer = window.setTimeout(() => {
        btn.removeAttribute('data-copied');
        btn.textContent = defaultLabel;
      }, 1800);
    });
  });

  // --- Mobile navigation drawer ---
  const navToggle = document.getElementById('nav-toggle');
  const mobileDrawer = document.getElementById('mobile-drawer');
  const drawerBackdrop = document.getElementById('mobile-drawer-backdrop');

  function setDrawerOpen(open) {
    if (!navToggle || !mobileDrawer) return;
    navToggle.setAttribute('aria-expanded', String(open));
    mobileDrawer.hidden = !open;
    if (drawerBackdrop) drawerBackdrop.hidden = !open;
    if (open) {
      const first = mobileDrawer.querySelector('a, button');
      if (first instanceof HTMLElement) first.focus();
    }
  }

  if (navToggle && mobileDrawer) {
    navToggle.addEventListener('click', () => {
      setDrawerOpen(navToggle.getAttribute('aria-expanded') !== 'true');
    });
    if (drawerBackdrop) drawerBackdrop.addEventListener('click', () => setDrawerOpen(false));
    mobileDrawer.querySelectorAll('a').forEach((link) => {
      link.addEventListener('click', () => setDrawerOpen(false));
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && navToggle.getAttribute('aria-expanded') === 'true') {
        setDrawerOpen(false);
        navToggle.focus();
      }
    });
  }

  // --- Docs TOC active spy ---
  const tocLinks = Array.from(document.querySelectorAll('.docs-toc a[href^="#"]'));
  if (tocLinks.length > 0 && 'IntersectionObserver' in window) {
    const sections = tocLinks
      .map((a) => {
        const id = a.getAttribute('href')?.slice(1);
        return id ? document.getElementById(id) : null;
      })
      .filter((el) => el !== null);

    const setActive = (id) => {
      tocLinks.forEach((link) => {
        const match = link.getAttribute('href') === `#${id}`;
        link.classList.toggle('is-active', match);
        if (match) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      });
    };

    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible.length > 0 && visible[0].target.id) {
          setActive(visible[0].target.id);
        }
      },
      { rootMargin: '-88px 0px -65% 0px', threshold: 0 },
    );
    sections.forEach((sec) => observer.observe(sec));
  }

  // Initialize language from stored preference
  applyLang(getLang());
})();
