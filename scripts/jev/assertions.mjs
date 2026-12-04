/**
 * JEV 场景的报告结构、策略问题构造、置信度纠偏与页面不变量断言。
 */

/**
 * @param {{ baseUrl: string; mode: string }} params
 */
export function createScenarioReport({ baseUrl, mode }) {
  return {
    ok: false,
    base_url: baseUrl,
    mode,
    started_at: new Date().toISOString(),
    finished_at: /** @type {string | null} */ (null),
    duration_ms: 0,
    jev: {
      health: /** @type {Record<string, unknown> | null} */ (null),
      decisions: /** @type {Array<Record<string, unknown>>} */ ([]),
    },
    checks: /** @type {Array<{ name: string; ok: boolean; details?: unknown }>} */ ([]),
    steps: /** @type {Array<Record<string, unknown>>} */ ([]),
    findings: /** @type {Array<{ severity: string; title: string; details?: unknown; at: string }>} */ ([]),
    console_errors: /** @type {string[]} */ ([]),
    screenshots: /** @type {string[]} */ ([]),
    final_state: /** @type {Record<string, unknown> | null} */ (null),
  };
}

/**
 * @param {ReturnType<typeof createScenarioReport>} report
 */
export function createAssertionTracker(report) {
  function finding(severity, title, details) {
    report.findings.push({ severity, title, details, at: new Date().toISOString() });
    const mark = severity === 'error' ? '✗' : '!';
    console.error(`  ${mark} ${title}${details ? ` — ${JSON.stringify(details).slice(0, 600)}` : ''}`);
  }

  function recordCheck(name, ok, details) {
    report.checks.push({ name, ok: Boolean(ok), details });
    if (!ok) finding('error', name, details);
    return Boolean(ok);
  }

  return { finding, recordCheck };
}

/**
 * 打开首屏「工具一」并校验 Markdown 渲染基本面。
 * @param {ReturnType<import('./dom-state.mjs').createJevDomState>} dom
 * @param {ReturnType<typeof createAssertionTracker>} tracker
 */
export async function verifyInitialDocument(dom, tracker) {
  await dom.navigate('#read');
  const openedDoc = await dom.openToolOne();
  tracker.recordCheck('打开真实文档「工具一」', openedDoc === true);

  const standaloneBold = await dom.evaluate(`(() => {
    const block = [...document.querySelectorAll('.block')].find((el) =>
      (el.textContent || '').trim() === '攻击性流向',
    ) || [...document.querySelectorAll('.block')].find((el) =>
      (el.textContent || '').includes('攻击性流向'),
    );
    if (!block) return { found: false };
    const text = (block.textContent || '').trim();
    return {
      found: true,
      text,
      strong: Boolean(block.querySelector('strong')),
      literal: text.includes('**'),
      html: block.innerHTML.slice(0, 500),
    };
  })()`);
  tracker.recordCheck(
    '独立粗体段落按 Markdown 渲染',
    standaloneBold?.found === true && standaloneBold.strong === true && standaloneBold.literal === false,
    standaloneBold,
  );
  await dom.screenshot('start.png');
}

/**
 * 每一步前校验横向溢出、错误横幅和必做动作可达性。
 */
export function verifyStepInvariants({ state, step, available, required, done, tracker }) {
  if (state.overflow > 1) {
    tracker.finding('error', '页面出现横向溢出', { step, overflow: state.overflow, view: state.view });
  }
  if (state.error_banner > 0) {
    tracker.finding('error', '页面出现错误横幅', { step, error_banner: state.error_banner });
  }
  const missingRequired = [...required].filter((key) => !done.has(key) && !available.includes(key));
  for (const key of missingRequired) {
    tracker.finding('error', `必做动作当前不可用：${key}`, { step, state });
  }
}

export function availableActions(policy, mode, state) {
  const configured = policy.modes[mode].filter((key) => key !== 'finish');
  const available = configured.filter((key) => {
    if (key === 'read_more') return state.counts.topics > 0;
    if (key === 'open_outline' || key === 'jump_section') return state.counts.topics > 0;
    if (key === 'edit_and_save' || key === 'extract' || key === 'cloze') return state.counts.topics > 0;
    if (key === 'review') return state.counts.urgent + state.counts.unseen > 0 || state.view === 'review';
    return true;
  });
  available.push('finish');
  return available;
}

export function buildStateText({ mode, state, step, available, required, done }) {
  const remaining = [...required].filter((key) => !done.has(key));
  return JSON.stringify(
    {
      persona: mode === 'mutate' ? 'active_learner' : 'careful_reader',
      goal:
        mode === 'mutate'
          ? '像真实用户一样读、改、摘录、制卡、复习；优先覆盖必做动作，但不要为了覆盖而破坏阅读节奏。'
          : '像真实用户一样浏览和阅读，检查页面是否可用；不要修改数据。',
      mode,
      step,
      page: {
        view: state.view,
        title: state.title,
        blocks: state.blocks,
        scroll_pct: state.scroll_pct,
        outline: {
          open: state.outline_open,
          items: state.outline_items,
          active: state.active_outline,
        },
        editing: state.editing,
        selection: state.selected || null,
        margin_open: state.margin_open,
        error_banners: state.error_banner,
      },
      library: state.counts,
      done_actions: [...done],
      required_remaining: remaining,
      available_actions: available,
      note:
        remaining.length > 0
          ? '必做动作还没覆盖；除非页面明显不适合继续，不要选 finish。read_more 不要连续超过两次。'
          : '必做动作已覆盖，可以根据阅读收益决定继续或结束。',
    },
    null,
    2,
  );
}

export function buildQuestion(policy, available) {
  /** @type {Record<string, string>} */
  const criteria = {};
  for (const key of available) {
    const action = policy.actions[key];
    criteria[key] = `${action.label}：${action.description}${action.mutates ? '（会写数据）' : '（只读）'}`;
  }
  return {
    next_action: {
      type: /** @type {const} */ ('choice'),
      instructions:
        '根据页面状态、剩余必做动作和真实用户的下一个合理动作，选择最合适的一项。优先完成 remaining_required 中尚未完成的动作；不要重复刚刚做过的动作。',
      criteria,
    },
  };
}

/**
 * 结合策略阈值、必做集合与重复防护对 JEV 返回动作进行纠偏。
 */
export function resolveJevAction({ policy, decision, available, required, done, lastActions }) {
  const answer = decision.answers?.next_action;
  let action = answer?.choice;
  const confidence = Number(answer?.confidence ?? 0);
  /** @type {string | null} */
  let override = null;
  const remaining = [...required].filter((key) => !done.has(key));
  const probabilities = answer?.probabilities || {};
  const remainingAvailable = remaining.filter((key) => available.includes(key));

  const preferRequired = (reason) => {
    if (remainingAvailable.length === 0) return null;
    const best = remainingAvailable.reduce((winner, key) => {
      const current = Number(probabilities[key] ?? 0);
      const bestValue = Number(probabilities[winner] ?? 0);
      return current > bestValue ? key : winner;
    }, remainingAvailable[0]);
    override = `${reason}；按策略优先未覆盖动作 ${best}`;
    return best;
  };

  if (!action || !available.includes(action)) {
    action =
      preferRequired(`JEV 返回了不可用动作 ${action || '(空)'}`) ||
      (available.includes('read_more') ? 'read_more' : 'finish');
  } else if (confidence < Number(policy.actions[action]?.threshold ?? policy.confidence_threshold)) {
    action =
      preferRequired(`置信度 ${confidence.toFixed(2)} 低于阈值`) ||
      (available.includes('read_more') ? 'read_more' : 'finish');
  } else if (action === 'finish' && remaining.length > 0) {
    override = `必做动作未覆盖，拒绝提前 finish；改为 ${remaining[0]}`;
    action = available.includes(remaining[0]) ? remaining[0] : 'read_more';
  } else if (
    lastActions.length >= 2 &&
    lastActions.at(-1) === action &&
    lastActions.at(-2) === action &&
    remaining.length > 0 &&
    remainingAvailable.length > 0
  ) {
    const forced = remainingAvailable[0];
    override = `连续重复 ${action} 两次；为覆盖必做动作改为 ${forced}`;
    action = forced;
  }

  return { action, confidence, override, answer };
}
