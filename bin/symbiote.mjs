#!/usr/bin/env -S node --experimental-strip-types
/**
 * Lectio CLI — Terminal & Local Workflow Interface
 * Works seamlessly against a running Lectio server OR directly against the local SQLite + RWKV sidecar.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { isRestrictedPath } from '../server/mirror.ts';
import { SymbioteStore } from '../server/store.ts';
import { parseMarkdownImport } from '../shared/parser.ts';

/**
 * @typedef {{
 *   mode: 'http',
 *   baseUrl: string,
 *   call: (route: string, init?: RequestInit) => Promise<any>,
 *   store: null
 * }} HttpClientContext
 *
 * @typedef {{
 *   mode: 'direct',
 *   baseUrl: null,
 *   call: null,
 *   store: SymbioteStore
 * }} DirectStoreContext
 *
 * @typedef {HttpClientContext | DirectStoreContext} CliContext
 *
 * @typedef {{
 *   retention?: string | boolean,
 *   at?: string | boolean,
 *   priority?: string | boolean,
 *   label?: string | boolean,
 *   starter?: boolean | string,
 *   empty?: boolean | string,
 *   help?: boolean | string
 * }} CliOptionValues
 */

const DEFAULT_API_URLS = /** @type {string[]} */ (
  [
    process.env.LECTIO_URL,
    process.env.SYMBIOTE_URL,
    'http://127.0.0.1:4318',
    'http://127.0.0.1:5173',
  ].filter(Boolean)
);

async function probeLiveServer() {
  for (const base of DEFAULT_API_URLS) {
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 450);
      const res = await fetch(`${base}/api/health`, { signal: ctrl.signal });
      clearTimeout(t);
      if (res.ok) return base;
    } catch {
      // try next candidate
    }
  }
  return null;
}

/** @param {string | undefined} raw */
function parseHorizonArg(raw) {
  if (!raw) return 0;
  const m = /^\+?(\d+(?:\.\d+)?)(m|h|d)?$/i.exec(String(raw).trim());
  if (!m) return 0;
  const val = Number.parseFloat(m[1]);
  const unit = (m[2] || 'h').toLowerCase();
  if (unit === 'm') return Math.round(val * 60);
  if (unit === 'd') return Math.round(val * 86400);
  return Math.round(val * 3600);
}

/** @param {number | null | undefined} v */
function pct(v) {
  if (v === null || v === undefined) return 'Unseen';
  return `${(v * 100).toFixed(1)}%`;
}

function printHelp() {
  console.log(`Lectio CLI (渐进阅读 + RWKV 实时记忆流 · https://lectio.wiki)

用法:
  lectio status                              查看数据库、Markdown 镜像与 RWKV 引擎状态
  lectio queue                               查看当前渐进阅读优先级队列 (SuperMemo Priority/A-Factor)
  lectio stream [--retention 0.90] [--at +6h] 查看 RWKV 实时回忆概率流 R(t) 排序队列
  lectio import <file.md> [--priority 80]    导入本地 Markdown/TXT 文档进入渐进阅读队列
  lectio index add <dir> [--label 名称]       只读索引外部本地文件夹 (不移动/复制原文件)
  lectio index docs [关键词]                  检索已索引外部文件夹中的文档
  lectio extract <topicId> "<原文摘录>"       从阅读主题提炼一条摘录 (含 {{...}} 自动制卡)
  lectio cloze <topicId> "<含{{挖空}}句子>"   直接生成挖空间隔重复卡并注册到 RWKV 五层状态
  lectio review <cardId> <1|2|3|4>           提交复习评分 (1=重来 2=困难 3=良好 4=轻松) 并显示跨卡涟漪
  lectio undo                                位级精确回滚上一次复习 (RWKV WKV + SQLite 同步撤销)
  lectio mirror                              立即同步本地 Open Data Markdown 镜像
  lectio export-revlog [out.csv]             导出标准 FSRS/Anki 兼容 revlog CSV
  lectio reset [--empty | --starter]         重置工作区 (--empty 清空为零数据空库; --starter 恢复上手指南)
`);
}

/**
 * @template T
 * @param {(ctx: CliContext) => Promise<T>} fn
 * @returns {Promise<T>}
 */
async function runWithClient(fn) {
  const liveBase = await probeLiveServer();
  if (liveBase) {
    /** @param {string} route @param {RequestInit} [init] */
    const httpCall = async (route, init) => {
      const res = await fetch(`${liveBase}${route}`, {
        headers: { 'Content-Type': 'application/json' },
        ...init,
      });
      if (route.endsWith('.csv')) return res.text();
      const json = await res.json();
      if (!res.ok || json.ok === false) throw new Error(json.error || `HTTP ${res.status}`);
      return json.data;
    };
    return fn({ mode: 'http', baseUrl: liveBase, call: httpCall, store: null });
  }

  const store = new SymbioteStore();
  await store.init();
  try {
    return await fn({ mode: 'direct', baseUrl: null, call: null, store });
  } finally {
    await store.close();
  }
}

/**
 * @type {Record<string, (ctx: CliContext, pos: string[], opts: CliOptionValues) => Promise<void>>}
 */
const COMMAND_TABLE = {
  async status(ctx) {
    const snap = ctx.store ? await ctx.store.getSnapshot() : await ctx.call('/api/snapshot');
    const effectiveMode = snap.engine.effective_mode ?? snap.engine.active_mode;
    const requestedMode = snap.engine.requested_mode ?? snap.engine.active_mode;
    const isDegraded = Boolean(snap.engine.degraded);
    const engineSummary = isDegraded
      ? `${snap.engine.model_name} (有效=${effectiveMode}, 请求=${requestedMode}) [已优雅降级: ${snap.engine.degraded_reason || 'RWKV 引擎不可用'}]`
      : `${snap.engine.model_name} (${effectiveMode}) [${effectiveMode === 'fsrs-6' ? '纯 TypeScript 本地引擎' : `GPU=${snap.engine.gpu_predict_available ? 'Metal 就绪' : 'CPU'}`}]`;

    console.log(
      `运行通道 : ${ctx.mode === 'http' ? `在线服务 (${ctx.baseUrl})` : '本地直连 SQLite + EngineManager'}`,
    );
    console.log(`数据目录 : ${snap.engine.data_dir}`);
    console.log(`Markdown : ${snap.engine.mirror_dir} (${snap.engine.mirror_file_count} 个 Vault 文件)`);
    console.log(`调度内核 : ${engineSummary}`);
    console.log(
      `渐进阅读 : ${snap.telemetry.total_topics_count} 篇主题 (当前待读 ${snap.telemetry.due_topics_count} 篇) · ${snap.telemetry.total_extracts_count} 条摘录`,
    );
    console.log(
      `卡片总库 : ${snap.telemetry.total_cards_count} 张 (阅读衍生占比 ${(snap.telemetry.cards_from_reading_ratio * 100).toFixed(0)}%)`,
    );
    console.log(
      `实时记忆流: 衰减急需复习 ${snap.stream.urgent_cards.length} 张 (R < ${(snap.stream.target_retention * 100).toFixed(0)}%) · 待首轮编码新卡 ${snap.stream.unseen_cards.length} 张 · 稳态 ${snap.stream.stable_cards.length} 张`,
    );
  },

  async queue(ctx) {
    const snap = ctx.store ? await ctx.store.getSnapshot() : await ctx.call('/api/snapshot');
    if (snap.reading_queue.length === 0) {
      console.log('渐进阅读队列为空。可用 `lectio import <file.md>` 导入材料。');
      return;
    }
    console.log(`当前渐进阅读队列 (${snap.reading_queue.length} 篇):`);
    for (const t of snap.reading_queue) {
      const dueLabel =
        t.due_at <= Date.now() ? '待读' : `+${((t.due_at - Date.now()) / 86400000).toFixed(1)}d`;
      console.log(
        `  [${t.id}] P${String(t.priority).padStart(2, '0')} | ${dueLabel.padEnd(6)} | ×${t.a_factor} | 摘录:${t.extract_count} 卡:${t.card_count} | ${t.title}`,
      );
    }
  },

  async stream(ctx, _pos, opts) {
    const retention =
      typeof opts.retention === 'string' ? Number.parseFloat(opts.retention) : undefined;
    const horizonSec = typeof opts.at === 'string' ? parseHorizonArg(opts.at) : 0;
    const stream = ctx.store
      ? await ctx.store.getStreamPayload({ horizonSec, targetRetention: retention, includeUnseen: true })
      : await ctx.call(
          `/api/stream?horizon_sec=${horizonSec}${retention ? `&target_retention=${retention}` : ''}&include_unseen=1`,
        );
    console.log(
      `RWKV 实时记忆流 (目标保留率 ${(stream.target_retention * 100).toFixed(0)}% · 时间偏移 +${(
        stream.horizon_offset_sec / 3600
      ).toFixed(1)}h · 推理 ${stream.engine_latency_ms}ms):`,
    );
    if (stream.stream_queue.length === 0) {
      console.log('  当前没有跌破目标保留率的卡片，记忆状态稳固。');
      return;
    }
    for (const c of stream.stream_queue) {
      console.log(
        `  [${c.id}] R(t)=${pct(c.rwkv_recall ?? c.fsrs_retrievability).padEnd(7)} | FSRS=${pct(
          c.fsrs_retrievability,
        ).padEnd(7)} | 复习:${c.reps} | ${c.deck_name} :: ${c.front.slice(0, 62)}`,
      );
    }
  },

  async import(ctx, pos, opts) {
    const fileArg = pos[0];
    if (!fileArg) throw new Error('请指定要导入的文件路径: lectio import <file.md>');
    const abs = path.resolve(fileArg.replace(/^~(?=$|\/)/, os.homedir()));
    if (isRestrictedPath(abs)) {
      throw new Error('该文件受隐私保护规则限制，禁止读取');
    }
    if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
      throw new Error(`文件不存在: ${abs}`);
    }
    const priority =
      typeof opts.priority === 'string' ? Number.parseInt(opts.priority, 10) : 78;
    const raw = fs.readFileSync(abs, 'utf8');
    const fallbackTitle = path.basename(abs).replace(/\.(md|markdown|txt)$/i, '');
    const parsed = parseMarkdownImport(raw, fallbackTitle);
    const payload = {
      title: parsed.title,
      body: parsed.body || raw,
      reference: parsed.reference,
      source_kind: /** @type {const} */ ('markdown'),
      source_path: abs,
      priority: Number.isFinite(priority) ? priority : 78,
    };
    const topic = ctx.store
      ? ctx.store.createTopic(payload)
      : await ctx.call('/api/topics', { method: 'POST', body: JSON.stringify(payload) });
    console.log(`已导入渐进阅读主题: [${topic.id}] ${topic.title} (P${topic.priority})`);
  },

  async index(ctx, pos, opts) {
    const sub = pos[0];
    if (sub === 'add') {
      const folderPath = pos[1];
      if (!folderPath) throw new Error('请提供目录路径: lectio index add <dir>');
      const label = typeof opts.label === 'string' ? opts.label : undefined;
      const res = ctx.store
        ? ctx.store.addExternalFolder({ folder_path: folderPath, label })
        : await ctx.call('/api/folders', {
            method: 'POST',
            body: JSON.stringify({ folder_path: folderPath, label }),
          });
      console.log(
        `已只读索引外部文件夹: ${res.folder.label} (${res.folder.folder_path}) · 发现 ${res.docs.length} 篇文档`,
      );
      return;
    }
    const q = sub === 'docs' ? pos[1] : pos[0];
    const docs = ctx.store
      ? ctx.store.listExternalDocs(q)
      : await ctx.call(`/api/folders/docs${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    console.log(`已索引外部文档 (${docs.length} 篇):`);
    for (const d of docs.slice(0, 30)) {
      console.log(
        `  [${d.folder_label}] ${d.rel_path} ${d.already_imported_topic_id ? '(已在读)' : ''}`,
      );
    }
  },

  async extract(ctx, pos) {
    const [topicId, text] = pos;
    if (!topicId || !text) throw new Error('用法: lectio extract <topicId> "<摘录原文>"');
    const res = ctx.store
      ? await ctx.store.createExtract({ topic_id: topicId, text })
      : await ctx.call('/api/extracts', {
          method: 'POST',
          body: JSON.stringify({ topic_id: topicId, text }),
        });
    console.log(`已创建摘录 [${res.extract.id}]，自动衍生卡片 ${res.auto_cards.length} 张`);
  },

  async cloze(ctx, pos) {
    const [topicId, front] = pos;
    if (!topicId || !front) throw new Error('用法: lectio cloze <topicId> "<含{{挖空}}句子>"');
    const res = ctx.store
      ? await ctx.store.createCard({ topic_id: topicId, kind: 'cloze', front })
      : await ctx.call('/api/cards', {
          method: 'POST',
          body: JSON.stringify({ topic_id: topicId, kind: 'cloze', front }),
        });
    for (const c of res.cards) {
      console.log(`已生成挖空卡 [${c.id}] (${c.deck_name}) -> 答案: ${c.back}`);
    }
  },

  async review(ctx, pos) {
    const [cardId, ratingStr] = pos;
    const rating = /** @type {1 | 2 | 3 | 4} */ (Number.parseInt(ratingStr ?? '', 10));
    if (!cardId || ![1, 2, 3, 4].includes(rating)) {
      throw new Error('用法: lectio review <cardId> <1|2|3|4>');
    }
    const payload = { card_id: cardId, rating, duration_ms: 3800 };
    const res = ctx.store
      ? await ctx.store.submitReview(payload)
      : await ctx.call('/api/reviews', { method: 'POST', body: JSON.stringify(payload) });
    console.log(
      `已完成评分 [${res.reviewed_card.id}] rating=${rating} | R(t): ${pct(res.pre_review_recall)} -> ${pct(
        res.post_review_recall,
      )} (${res.engine_latency_ms}ms)`,
    );
    if (res.ripples.length > 1) {
      console.log('五层 WKV 跨卡状态涟漪:');
      for (const rp of res.ripples) {
        const sign = rp.delta >= 0 ? '+' : '';
        console.log(
          `  [${rp.relation.padEnd(14)}] #${rp.numeric_id} ${pct(rp.before_recall)} -> ${pct(rp.after_recall)} (${sign}${(
            rp.delta * 100
          ).toFixed(2)}%) | ${rp.front_preview}`,
        );
      }
    }
  },

  async undo(ctx) {
    const res = ctx.store
      ? await ctx.store.undoReview()
      : await ctx.call('/api/reviews/undo', { method: 'POST' });
    console.log(
      `已位级回滚卡片 [${res.undone_card_id}] 的上次复习 (剩余可撤销步数: ${res.remaining_undo_depth})`,
    );
  },

  async mirror(ctx) {
    const res = ctx.store
      ? ctx.store.syncMirrorNow()
      : await ctx.call('/api/mirror/sync', { method: 'POST' });
    const totalCount = res.file_count ?? res.files?.length ?? res.files_written ?? 0;
    const writtenCount = res.files_written ?? totalCount;
    console.log(`已同步 Markdown Vault 至 ${res.mirror_dir} (共 ${totalCount} 个文件，本次写入 ${writtenCount} 个)`);
  },

  async 'export-revlog'(ctx, pos) {
    const outPath = pos[0];
    const csv = ctx.store ? ctx.store.exportRevlogCsv() : await ctx.call('/api/export/revlog.csv');
    if (outPath) {
      const resolved = path.resolve(outPath);
      fs.writeFileSync(resolved, csv, 'utf8');
      console.log(`已导出 revlog CSV 至 ${resolved}`);
    } else {
      process.stdout.write(csv);
    }
  },

  async reset(ctx, _pos, opts) {
    const includeStarter = Boolean(opts.starter) && !Boolean(opts.empty);
    const snap = ctx.store
      ? await ctx.store.resetWorkspace(includeStarter)
      : await ctx.call('/api/workspace/reset', {
          method: 'POST',
          body: JSON.stringify({ include_starter: includeStarter }),
        });
    console.log(
      includeStarter
        ? `已重置并恢复示例导览 (${snap.topics.length} 篇主题, ${snap.cards.length} 张卡片)`
        : '已彻底清空为空白工作区 (0 主题, 0 卡片)',
    );
  },
};

async function main() {
  const { values, positionals } = parseArgs({
    args: process.argv.slice(2),
    strict: false,
    allowPositionals: true,
    options: {
      retention: { type: 'string' },
      at: { type: 'string' },
      priority: { type: 'string' },
      label: { type: 'string' },
      starter: { type: 'boolean' },
      empty: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });

  const [cmd, ...rest] = positionals;
  if (!cmd || cmd === 'help' || values.help) {
    printHelp();
    return;
  }

  const handler = COMMAND_TABLE[cmd];
  if (!handler) {
    throw new Error(`未知命令: ${cmd} (运行 lectio --help 查看帮助)`);
  }

  await runWithClient((ctx) => handler(ctx, rest, /** @type {CliOptionValues} */ (values)));
}

main().catch((err) => {
  console.error(`[lectio] 错误: ${err.message || err}`);
  process.exit(1);
});
