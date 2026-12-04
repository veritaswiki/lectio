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
      'hero.subtitle': '开源、本地优先的渐进阅读与 RWKV-7 / FSRS-6 双轨间隔重复工作台，以 SQLite 为唯一真相源。',
      'hero.cta': '启动在线版',
      'hero.note.prefix': '免费开源（MIT）· 也可下载 ',
      'hero.note.mac': 'macOS / Windows / Linux 桌面版与安卓 APK',
      'hero.note.mid': ' 或 ',
      'hero.note.selfhost': '源码自托管',
      'stage.tab.read': '精读台 · 石纸浅墨',
      'stage.tab.memory': '记忆流 · 深海观星',
      'stage.caption.read': '68ch 循证版心 · 0.00px 零跳版原地编辑 · 无限嵌套目录树',
      'stage.caption.memory': '揭示前零算法干扰 · 0ms 乐观评分 · RWKV-7 与 FSRS-6 双轨调度',
      'workflow.title': '阅读、蒸馏与主动回忆，回到同一张书桌',
      'workflow.lead': '不再在阅读器、笔记软件和闪卡工具之间反复复制粘贴。从第一遍精读到长期记忆巩固，全部在同一个克制界面完成。',
      'workflow.r1.title': '无跳版块级精读',
      'workflow.r1.body': '点击段落即可原地编辑，读写共用同一 DOM 排版，切换零位移。支持无限嵌套的文件夹、文档、摘录与卡片树，以及整书智能分章。',
      'workflow.r2.title': '划选即长的摘录与语境词库',
      'workflow.r2.body': '在原文现场划选即可生成摘录、i+1 原句挖空卡或侧写原子笔记。通过 CSS.highlights 渲染视口级多语种生词高亮与词性标注，不破坏正文结构。',
      'workflow.r3.title': '零干扰主动回忆台',
      'workflow.r3.body': '揭示答案前屏蔽所有稳定性、难度与毫秒遥测，只保留问题本身。按 Space 揭示、H 渐进提示、1 至 4 即时评分，答后按需展开双轨遗忘曲线。',
      'workflow.r4.title': '完全开放的本地数据',
      'workflow.r4.body': '全部数据存于单个 SQLite WAL 数据库，并异步投影为 AI 可直接读取的 L0/L1/L2 Markdown Vault，随时导出 Vault ZIP、Anki TSV 与复习日志 CSV。',
      'engine.title': '按实时回忆概率出卡，告别复习雪崩',
      'engine.lead': 'RWKV-7 神经序列模型跟踪五层耦合状态，结合纯 TypeScript FSRS-6 自动兜底，只在某张卡片即将跌破目标保留率时才将它浮出水面。',
      'engine.label': '目标保留率 R*',
      'engine.rwkv': 'RWKV-7 连续记忆流',
      'engine.fsrs': 'FSRS-6 兜底轨',
      'engine.p1.title': '序列感知与跨卡涟漪',
      'engine.p1.body': '与只看单卡间隔的静态公式不同，RWKV-7 在每次评分后同步更新用户、预设、牌组、笔记与卡片五层隐藏状态，并融入响应耗时流畅度校准。',
      'engine.p2.title': '零门槛 FSRS-6 自动降级',
      'engine.p2.body': '在轻量化云服务器或尚未下载权重时，系统自动无缝运行纯 TypeScript FSRS-6 调度器，零 Python 内存常驻，阅读与复习永不中断。',
      'deploy.title': '全平台覆盖，即刻开始',
      'deploy.lead': '在线注册即用、macOS / Windows / Linux 离线桌面包、原生安卓 APK，或五分钟自托管到你的 Linux 主机。',
      'deploy.tab.web': '在线版',
      'deploy.tab.mac': '桌面端',
      'deploy.tab.android': '安卓版',
      'deploy.tab.self': '源码自托管',
      'deploy.web.title': '打开 app.lectio.wiki 立即使用',
      'deploy.web.body': '开放注册，每位用户拥有物理隔离的独立 SQLite 与 Markdown Vault 目录，默认启用 FSRS-6 实时调度，支持随时整库导出带走。',
      'deploy.web.b1': '零安装，桌面与移动端 PWA 浏览器即开即用',
      'deploy.web.b2': '按用户物理隔离存储，零广告、零行为追踪',
      'deploy.web.b3': '一键导出 Vault ZIP / Anki TSV / Revlog CSV',
      'deploy.web.cta': '前往 app.lectio.wiki',
      'deploy.mac.title': 'macOS / Windows / Linux 全平台离线桌面版',
      'deploy.mac.body': '基于 MyGo 打包，随包内置 Node 22、CPython 3.12、rwkv_srs 与 3 份经过校验的 RWKV-7 权重，断网即可在各大桌面系统完整运行神经记忆引擎。',
      'deploy.mac.b1': '提供 macOS Apple Silicon (arm64) 与 Intel (x64) 独立构建及一键签名脚本',
      'deploy.mac.b2': '提供 Windows x64 便携 ZIP（WebView2）与 Linux x64（.deb / .rpm / .tar.gz）',
      'deploy.mac.b3': '每日首次启动自动做 SQLite 一致性快照备份，数据 100% 留在本机',
      'deploy.mac.cta': '下载 v0.3.0 全平台桌面版',
      'deploy.android.title': '轻量原生安卓客户端，随时精读与回忆',
      'deploy.android.body': '支持 Android 8.0+，默认直连 app.lectio.wiki，同步石纸浅墨与深海暗色状态栏，支持离线复习队列与原生文件导入导出。',
      'deploy.android.b1': '提供已签名通用 APK（wiki.lectio.app）并附完整 SHA-256 校验值',
      'deploy.android.b2': '长按桌面图标点「切换服务器」即可随时连入你自己的自托管实例',
      'deploy.android.b3': '原生系统文件选择器导入书籍/笔记，直接导出 Vault ZIP 与 CSV 至下载目录',
      'deploy.android.cta': '下载 v0.3.0 安卓 APK',
      'deploy.self.title': '在你的服务器或笔记本运行',
      'deploy.self.body': '仅需 Node 22 即可启动完整 Web 服务（内置 node:sqlite，零外部数据库依赖），可选拉取 RWKV-7 权重或开启多用户模式与 Cloudflare Tunnel。',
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
