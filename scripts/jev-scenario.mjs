#!/usr/bin/env node
/**
 * 用 JEV 做“下一步动作”决策，再用真实 Chrome/CDP 执行。
 *
 *   - state 来自当前页面、API 快照和已完成动作；
 *   - JEV 在允许的动作里选一个，返回 choice / probabilities / confidence；
 *   - 代码只执行通过阈值、且在当前模式允许的动作；
 *   - 必做动作未覆盖时，连续重复或过早 finish 会被代码纠偏并记录。
 *
 * 生产模式（tour）只读；写操作（mutate）必须显式指向隔离实验台。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createJevActions } from './jev/actions.mjs';
import {
  availableActions,
  buildQuestion,
  buildStateText,
  createAssertionTracker,
  createScenarioReport,
  resolveJevAction,
  verifyInitialDocument,
  verifyStepInvariants,
} from './jev/assertions.mjs';
import { createJevDomState } from './jev/dom-state.mjs';
import { closeChrome, launchChrome, openPage } from './lib/cdp.mjs';
import { ensureLoopbackNoProxy } from './lib/ephemeral-server.mjs';
import { askJev, jevHealth } from './lib/jev.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const POLICY = JSON.parse(fs.readFileSync(path.join(HERE, 'jev-policy.json'), 'utf8'));

const { values: cli } = parseArgs({
  args: process.argv.slice(2),
  strict: false,
  options: {
    mode: { type: 'string', default: 'tour' },
    'base-url': { type: 'string' },
    out: { type: 'string' },
    steps: { type: 'string' },
    width: { type: 'string', default: '1440' },
    height: { type: 'string', default: '1000' },
    'allow-write': { type: 'boolean', default: false },
  },
});

const MODE = String(cli.mode || 'tour');
const BASE_URL = String(cli['base-url'] || process.env.SYMBIOTE_BASE_URL || 'http://127.0.0.1:4318').replace(
  /\/+$/,
  '',
);
const OUT = String(cli.out || path.join('/tmp', `symbiote-jev-${Date.now()}.json`));
const MAX_STEPS = Number(cli.steps ?? POLICY.max_steps);
const WIDTH = Number(cli.width ?? 1440);
const HEIGHT = Number(cli.height ?? 1000);

if (!['tour', 'mutate'].includes(MODE)) throw new Error(`未知模式：${MODE}`);
if (MODE === 'mutate' && process.env.SYMBIOTE_JEV_LAB !== '1' && !cli['allow-write']) {
  throw new Error('mutate 模式必须由 scripts/jev-lab.mjs 启动（或显式 --allow-write）');
}
if (MODE === 'mutate' && /:4318$/.test(BASE_URL)) {
  throw new Error('拒绝在生产端口 4318 上执行写操作；请用隔离实验台');
}

ensureLoopbackNoProxy(process.env);

const startedAt = Date.now();
const report = createScenarioReport({ baseUrl: BASE_URL, mode: MODE });
const tracker = createAssertionTracker(report);
const consoleErrors = /** @type {string[]} */ ([]);
const done = new Set();
const lastActions = /** @type {string[]} */ ([]);
const required = new Set(POLICY.required_actions[MODE] || []);

/** @type {Awaited<ReturnType<typeof launchChrome>> | null} */
let chrome = null;
/** @type {import('./lib/cdp.mjs').CdpClient | null} */
let browser = null;

async function fetchHealth() {
  const res = await fetch(`${BASE_URL}/api/health?_=${Date.now()}`);
  const payload = await res.json().catch(() => ({}));
  if (!res.ok || payload?.ok === false) {
    throw new Error(`HTTP ${res.status} /api/health: ${payload?.error || 'invalid JSON'}`);
  }
  return payload?.data !== undefined ? payload.data : payload;
}

async function main() {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const health = await fetchHealth();
  tracker.recordCheck('服务健康', health?.alive === true && health?.db_ok === true, health);

  report.jev.health = await jevHealth();
  tracker.recordCheck('JEV 通道可用', Boolean(report.jev.health.model), report.jev.health);

  chrome = await launchChrome({ width: WIDTH, height: HEIGHT });
  const opened = await openPage(chrome.browserWs, { width: WIDTH, height: HEIGHT, consoleErrors });
  browser = opened.browser;

  const dom = createJevDomState({
    baseUrl: BASE_URL,
    outPath: OUT,
    page: opened.page,
    evaluate: opened.evaluate,
    waitUntil: opened.waitUntil,
    mouseClick: opened.mouseClick,
    pressKey: opened.pressKey,
    cdpScreenshot: opened.screenshot,
    report,
  });
  const { executeAction } = createJevActions(dom);

  await verifyInitialDocument(dom, tracker);

  for (let step = 1; step <= MAX_STEPS; step++) {
    const state = await dom.collectState();
    const available = availableActions(POLICY, MODE, state);
    verifyStepInvariants({ state, step, available, required, done, tracker });

    const question = buildQuestion(POLICY, available);
    const stateText = buildStateText({ mode: MODE, state, step, available, required, done });
    let decision;
    try {
      decision = await askJev(stateText, question, { model: POLICY.model });
    } catch (error) {
      tracker.finding('error', 'JEV 决策失败', {
        step,
        error: error instanceof Error ? error.message : String(error),
      });
      break;
    }

    const { action, confidence, override, answer } = resolveJevAction({
      policy: POLICY,
      decision,
      available,
      required,
      done,
      lastActions,
    });

    const stepReport = {
      step,
      state,
      jev: {
        model: decision.model,
        latency_ms: decision.latency_ms,
        choice: answer?.choice ?? null,
        confidence: answer?.confidence ?? null,
        probabilities: answer?.probabilities ?? null,
      },
      action,
      override,
      result: /** @type {any} */ (null),
      ok: false,
    };
    console.log(
      `  ${String(step).padStart(2)}. JEV → ${answer?.choice || '?'} (${confidence.toFixed(2)})` +
        `${override ? ` ⇒ ${action}` : ''}`,
    );

    let result;
    try {
      result = await executeAction(action, state);
    } catch (error) {
      result = { ok: false, reason: error instanceof Error ? error.message : String(error) };
    }
    stepReport.result = result;
    stepReport.ok = Boolean(result?.ok);
    report.steps.push(stepReport);
    report.jev.decisions.push(stepReport.jev);
    lastActions.push(action);
    if (lastActions.length > 4) lastActions.shift();

    if (stepReport.ok) {
      done.add(action);
    } else {
      tracker.finding('error', `动作失败：${action}`, { step, result });
      await dom.screenshot(`failed-step-${step}-${action}.png`).catch(() => {});
      if (action === 'finish') break;
    }
    if (action === 'finish' && stepReport.ok) break;
  }

  const missingAtEnd = [...required].filter((key) => !done.has(key));
  if (missingAtEnd.length > 0) {
    tracker.finding('error', '步骤用尽，必做动作未覆盖', {
      missing: missingAtEnd,
      steps: report.steps.length,
    });
  }

  report.ok = report.findings.filter((item) => item.severity === 'error').length === 0;
  report.final_state = await dom.collectState().catch(() => null);
  report.console_errors = consoleErrors;
  report.finished_at = new Date().toISOString();
  report.duration_ms = Date.now() - startedAt;
  fs.writeFileSync(OUT, JSON.stringify(report, null, 2));

  console.log(`\nJEV 场景完成：${report.steps.length} 步 · ${done.size} 个动作 · ${report.findings.length} 个问题`);
  for (const action of required) {
    console.log(`  ${done.has(action) ? '✓' : '✗'} ${action}`);
  }
  if (report.findings.length > 0) {
    console.log('\n问题：');
    for (const item of report.findings) console.log(`  - [${item.severity}] ${item.title}`);
  }
  console.log(`报告：${OUT}`);
  if (consoleErrors.length > 0) {
    console.log(`\n浏览器 console error：${consoleErrors.length} 条（详见报告）`);
  }
  process.exitCode = report.ok ? 0 : 2;
}

main()
  .catch((error) => {
    report.ok = false;
    report.finished_at = new Date().toISOString();
    report.duration_ms = Date.now() - startedAt;
    report.findings.push({
      severity: 'fatal',
      title: '场景执行崩溃',
      details: {
        message: error instanceof Error ? error.message : String(error),
        stack: error instanceof Error ? error.stack : undefined,
      },
      at: new Date().toISOString(),
    });
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    fs.writeFileSync(OUT, JSON.stringify(report, null, 2));
    console.error(`JEV 场景崩溃：${error instanceof Error ? error.message : String(error)}`);
    console.error(`报告：${OUT}`);
    process.exitCode = 1;
  })
  .finally(async () => {
    await closeChrome(chrome, browser);
  });
