import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { ENGINE_DIR, MODEL_CATALOG, resolvePythonBin, type SchedulerMode } from '../server/scheduler/types.ts';
import { SymbioteStore } from '../server/store.ts';
import type { Card, Topic } from '../shared/types.ts';

export type SqlParam = null | number | bigint | string | Uint8Array;

export interface CountRow {
  c: number;
}

export interface PragmaUserVersionRow {
  user_version: number;
}

export interface TableColumnRow {
  name: string;
}

export interface NameRow {
  name: string;
}

export interface IdRow {
  id: string;
}

export interface TextRow {
  text: string;
}

export interface SnoozedUntilRow {
  snoozed_until: number;
}

export interface ExplainPlanRow {
  detail: string;
}

export interface TopicBodyIdRow {
  id: string;
  body: string;
}

export interface LegacyTopicRow {
  id: string;
  title: string;
  last_edited_at: number;
  is_folder: number;
}

export function queryRow<T>(db: DatabaseSync, sql: string, ...params: SqlParam[]): T | undefined {
  return db.prepare(sql).get(...params) as unknown as T | undefined;
}

export function queryRows<T>(db: DatabaseSync, sql: string, ...params: SqlParam[]): T[] {
  return db.prepare(sql).all(...params) as unknown as T[];
}

export function countRows(db: DatabaseSync, sql: string, ...params: SqlParam[]): number {
  const row = queryRow<CountRow>(db, sql, ...params);
  return Number(row?.c ?? 0);
}

export async function withTempDir<T>(
  fn: (dir: string) => Promise<T> | T,
  prefix = 'symbiote-test-',
): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export async function withTempStore<T>(
  fn: (store: SymbioteStore, dir: string) => Promise<T> | T,
  opts?: { init?: boolean; prefix?: string },
): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), opts?.prefix ?? 'symbiote-test-'));
  const store = new SymbioteStore(dir);
  try {
    if (opts?.init !== false) {
      await store.init();
    }
    return await fn(store, dir);
  } finally {
    try {
      await store.close();
    } catch {
      // ignore secondary close error during cleanup
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export function makeTopic(id: string, title: string, patch: Partial<Topic> = {}): Topic {
  return {
    id,
    numeric_deck_id: 1,
    parent_id: null,
    title,
    body: '',
    source_kind: 'manual',
    source_path: null,
    reference: '',
    is_folder: 0,
    tree_order: 0,
    priority: 50,
    a_factor: 1.8,
    interval_days: 1,
    due_at: 1,
    read_at: null,
    read_offset: 0,
    read_point_text: null,
    review_count: 0,
    dwell_ms: 0,
    pinned: 0,
    status: 'open',
    created_at: 1,
    updated_at: 1,
    last_edited_at: 0,
    extract_count: 0,
    card_count: 0,
    ...patch,
  };
}

export function makeCard(id: string, topicId: string | null, patch: Partial<Card> = {}): Card {
  return {
    id,
    numeric_id: 1,
    topic_id: topicId,
    extract_id: null,
    note_id: null,
    numeric_note_id: null,
    numeric_deck_id: null,
    deck_name: '测试',
    kind: 'qa',
    cloze_index: 1,
    sync_key: null,
    front: id,
    back: '',
    context_breadcrumb: null,
    block_uid: null,
    vocab_word_id: null,
    reference: null,
    state: 0,
    due_at: 0,
    stability: null,
    difficulty: null,
    fsrs_retrievability: null,
    rwkv_recall: null,
    rwkv_interval_days: null,
    reps: 0,
    lapses: 0,
    last_review_at: null,
    suspended: 0,
    snoozed_until: 0,
    created_at: 0,
    ...patch,
  };
}

let tsxHooksInstalled = false;

/**
 * Node 24 `--experimental-strip-types` 默认不处理 `.tsx` 扩展名；
 * 使用已安装的 TypeScript 编译器按需转译 `.tsx` 模块，让 Node 测试可直接导入 React 组件里的纯函数。
 */
export function enableTsxStripHooks(): void {
  if (tsxHooksInstalled) return;
  tsxHooksInstalled = true;
  registerHooks({
    load(url, context, nextLoad) {
      if (url.endsWith('.tsx')) {
        const filePath = fileURLToPath(url);
        const src = fs.readFileSync(filePath, 'utf8');
        const out = ts.transpileModule(src, {
          fileName: filePath,
          compilerOptions: {
            jsx: ts.JsxEmit.ReactJSX,
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2022,
          },
        });
        return {
          format: 'module',
          shortCircuit: true,
          source: out.outputText,
        };
      }
      return nextLoad(url, context);
    },
  });
}

let cachedPythonRwkvCheck: { ok: boolean; reason?: string } | null = null;

/**
 * 动态探测本机是否同时具备原生 Python `rwkv_srs` 扩展与所需 `.safetensors` 权重。
 */
export function detectNativeRwkvRuntime(
  modes: ReadonlyArray<Exclude<SchedulerMode, 'fsrs-6'>> = ['rwkv-v1-5k'],
): { available: boolean; reason?: string } {
  if (!cachedPythonRwkvCheck) {
    const py = resolvePythonBin();
    const res = spawnSync(py, ['-c', 'import rwkv_srs'], { encoding: 'utf8', timeout: 5000 });
    if (res.status === 0) {
      cachedPythonRwkvCheck = { ok: true };
    } else {
      const detail = (res.stderr || res.stdout || res.error?.message || 'import rwkv_srs failed').trim();
      cachedPythonRwkvCheck = { ok: false, reason: `原生 rwkv_srs 模块不可用 (${detail.split('\n').pop()})` };
    }
  }
  if (!cachedPythonRwkvCheck.ok) {
    return { available: false, reason: cachedPythonRwkvCheck.reason };
  }
  for (const mode of modes) {
    const modelPath = path.join(ENGINE_DIR, MODEL_CATALOG[mode].relPath);
    if (!fs.existsSync(modelPath)) {
      return { available: false, reason: `缺少原生 RWKV 权重文件: ${modelPath}` };
    }
  }
  return { available: true };
}

