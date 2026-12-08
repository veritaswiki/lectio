import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { TARGET_RETENTION_DEFAULT } from '../../shared/constants.ts';
import {
  RWKV_RPC_BATCH_TIMEOUT_MS,
  RWKV_RPC_CHECKPOINT_TIMEOUT_MS,
  RWKV_RPC_DEFAULT_TIMEOUT_MS,
} from '../config.ts';
import { EngineError } from '../errors.ts';
import { logWarn } from '../logger.ts';
import {
  ENGINE_DIR,
  MODEL_CATALOG,
  PREDICT_CHUNK_SIZE,
  PROJECT_ROOT,
  resolvePythonBin,
  WORKER_SCRIPT,
  type PendingReq,
  type RwkvCardMeta,
  type RwkvLoadCheckpointResult,
  type RwkvPingResult,
  type RwkvPredictResult,
  type RwkvProcessManyResult,
  type RwkvProcessReviewResult,
  type RwkvQueryCurveResult,
  type RwkvRebuildResult,
  type RwkvReviewEvent,
  type RwkvRpcResponse,
  type RwkvSaveCheckpointResult,
  type RwkvStatusResult,
  type RwkvUndoResult,
  type SchedulerMode,
} from './types.ts';

class AsyncMutex {
  private tail: Promise<void> = Promise.resolve();

  run<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((resolve) => {
      release = resolve;
    });
    return prev.then(
      () => fn().finally(release),
      () => fn().finally(release),
    );
  }
}

const activeChildren = new Set<ChildProcessWithoutNullStreams>();
let exitHookRegistered = false;

function killActiveChildren(): void {
  for (const child of activeChildren) {
    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGKILL');
      } catch {
      }
    }
  }
  activeChildren.clear();
}

function trackChild(child: ChildProcessWithoutNullStreams): void {
  activeChildren.add(child);
  if (!exitHookRegistered) {
    exitHookRegistered = true;
    process.once('exit', killActiveChildren);
  }
}

function untrackChild(child: ChildProcessWithoutNullStreams): void {
  activeChildren.delete(child);
}

function releaseChildStreams(child: ChildProcessWithoutNullStreams): void {
  try {
    child.stdin.destroy();
  } catch {
  }
  try {
    child.stdout.destroy();
  } catch {
  }
  try {
    child.stderr.destroy();
  } catch {
  }
  child.unref();
}

export class RwkvSidecarAdapter {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private rl: readline.Interface | null = null;
  private childGen = 0;
  private nextGen = 0;
  private nextId = 1;
  private pending = new Map<number, PendingReq>();
  private currentMode: SchedulerMode = 'rwkv-v1-5k';
  private lastLatencyMs = 0;
  private _needsHydration = false;
  private rehydrationPromise: Promise<void> | null = null;
  private readonly mutex = new AsyncMutex();

  onUnexpectedRestart?: () => Promise<void>;

  get mode(): SchedulerMode {
    return this.currentMode;
  }

  get latencyMs(): number {
    return this.lastLatencyMs;
  }

  get isAlive(): boolean {
    return Boolean(this.proc && this.proc.exitCode === null && this.proc.signalCode === null && !this.proc.killed);
  }

  get needsHydration(): boolean {
    return this._needsHydration;
  }

  markHydrated(): void {
    this._needsHydration = false;
  }

  markNeedsHydration(): void {
    this._needsHydration = true;
  }

  modelPathForMode(mode: Exclude<SchedulerMode, 'fsrs-6'>): string {
    return path.join(ENGINE_DIR, MODEL_CATALOG[mode].relPath);
  }

  async start(mode: SchedulerMode = 'rwkv-v1-5k'): Promise<void> {
    await this.mutex.run(() => this.startUnlocked(mode));
  }

  async stop(): Promise<void> {
    await this.mutex.run(() => this.stopUnlocked());
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.stop();
  }

  private async ensureHydratedIfNeeded(): Promise<void> {
    if (!this._needsHydration || !this.onUnexpectedRestart) return;
    if (this.rehydrationPromise) {
      await this.rehydrationPromise;
      return;
    }
    const p = Promise.resolve()
      .then(() => this.onUnexpectedRestart?.())
      .finally(() => {
        if (this.rehydrationPromise === p) this.rehydrationPromise = null;
      });
    this.rehydrationPromise = p;
    await p;
  }

  async rpc<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = RWKV_RPC_DEFAULT_TIMEOUT_MS,
    opts?: { skipHydration?: boolean },
  ): Promise<T> {
    if (!opts?.skipHydration) {
      await this.ensureHydratedIfNeeded();
    }
    return this.mutex.run(() => this.rpcUnlocked<T>(method, params, timeoutMs));
  }

  async ping(): Promise<RwkvPingResult | null> {
    if (this.currentMode === 'fsrs-6' || !this.isAlive) return null;
    return this.rpc<RwkvPingResult>('ping', {});
  }

  async getStatus(opts?: { skipHydration?: boolean }): Promise<RwkvStatusResult | null> {
    if (this.currentMode === 'fsrs-6' || !this.isAlive) return null;
    return this.rpc<RwkvStatusResult>('status', {}, RWKV_RPC_DEFAULT_TIMEOUT_MS, opts);
  }

  async registerCards(
    cards: RwkvCardMeta[],
    opts?: { skipHydration?: boolean },
  ): Promise<unknown> {
    if (this.currentMode === 'fsrs-6' || cards.length === 0) return;
    return this.rpc('register_cards', { cards }, RWKV_RPC_DEFAULT_TIMEOUT_MS, opts);
  }

  async rebuild(cards: RwkvCardMeta[], events: RwkvReviewEvent[]): Promise<RwkvRebuildResult> {
    if (this.currentMode === 'fsrs-6') {
      return {
        retained_review_count: events.length,
        catalog_card_count: cards.length,
        latency_ms: 0,
      };
    }
    return this.rpc<RwkvRebuildResult>(
      'rebuild',
      { cards, events, mode: 'fast' },
      RWKV_RPC_BATCH_TIMEOUT_MS,
      { skipHydration: true },
    );
  }

  private async predictCardsChunked(
    target: number,
    cardIds: number[],
    invoke: (params: { timestamp_ms: number; card_ids: number[] }) => Promise<RwkvPredictResult>,
  ): Promise<RwkvPredictResult> {
    const predictions: Record<string, number> = {};
    const skipped: number[] = [];
    let modeUsed = 'none';
    let latencyMs = 0;
    for (let offset = 0; offset < cardIds.length; offset += PREDICT_CHUNK_SIZE) {
      const chunk = cardIds.slice(offset, offset + PREDICT_CHUNK_SIZE);
      const result = await invoke({ timestamp_ms: target, card_ids: chunk });
      Object.assign(predictions, result.predictions);
      skipped.push(...result.skipped_unseen_card_ids);
      if (result.mode_used !== 'none') modeUsed = result.mode_used;
      latencyMs += Number(result.latency_ms || 0);
    }
    return {
      timestamp_ms: target,
      predictions,
      skipped_unseen_card_ids: skipped,
      mode_used: modeUsed,
      latency_ms: Math.round(latencyMs * 1000) / 1000,
    };
  }

  async predictCards(timestampMs: number, cardIds?: number[]): Promise<RwkvPredictResult> {
    if (this.currentMode === 'fsrs-6') {
      return {
        timestamp_ms: timestampMs,
        predictions: {},
        skipped_unseen_card_ids: [],
        mode_used: 'fsrs',
        latency_ms: 0,
      };
    }
    await this.ensureHydratedIfNeeded();
    const target = Math.round(timestampMs);
    if (!cardIds || cardIds.length <= PREDICT_CHUNK_SIZE) {
      return this.rpc<RwkvPredictResult>('predict_cards', {
        timestamp_ms: target,
        card_ids: cardIds,
      });
    }

    if (this.rpc !== RwkvSidecarAdapter.prototype.rpc) {
      return this.predictCardsChunked(target, cardIds, (params) =>
        this.rpc<RwkvPredictResult>('predict_cards', params),
      );
    }

    return this.mutex.run(() =>
      this.predictCardsChunked(target, cardIds, (params) =>
        this.rpcUnlocked<RwkvPredictResult>('predict_cards', params),
      ),
    );
  }

  async processReview(
    event: RwkvReviewEvent,
    opts: { undoable?: boolean; returnCurvePoints?: number[]; targetRetention?: number } = {},
  ): Promise<RwkvProcessReviewResult | null> {
    if (this.currentMode === 'fsrs-6') return null;
    return this.rpc<RwkvProcessReviewResult>('process_review', {
      event,
      undoable: opts.undoable ?? true,
      return_curve_points: opts.returnCurvePoints,
      target_retention: opts.targetRetention ?? TARGET_RETENTION_DEFAULT,
    });
  }

  async processMany(
    events: RwkvReviewEvent[],
    opts: { returnCurves?: boolean; mode?: 'fast' | 'oracle'; skipHydration?: boolean } = {},
  ): Promise<RwkvProcessManyResult> {
    if (this.currentMode === 'fsrs-6' || events.length === 0) {
      return {
        ingested: 0,
        pre_review_probabilities: [],
        processed_review_count: 0,
        latency_ms: 0,
      };
    }
    return this.rpc<RwkvProcessManyResult>(
      'process_many',
      {
        events,
        return_curves: opts.returnCurves ?? true,
        mode: opts.mode ?? 'fast',
      },
      RWKV_RPC_BATCH_TIMEOUT_MS,
      { skipHydration: opts.skipHydration },
    );
  }

  async queryCurve(
    cardId: number,
    horizonsSec: number[],
    targetRetentions: number[],
  ): Promise<RwkvQueryCurveResult | null> {
    if (this.currentMode === 'fsrs-6') return null;
    return this.rpc<RwkvQueryCurveResult>('query_curve', {
      card_id: cardId,
      horizons_sec: horizonsSec,
      target_retentions: targetRetentions,
    });
  }

  async undo(): Promise<RwkvUndoResult> {
    if (this.currentMode === 'fsrs-6') {
      return { remaining_undo_depth: 0, processed_review_count: 0, latency_ms: 0 };
    }
    return this.rpc<RwkvUndoResult>('undo');
  }

  async saveCheckpoint(
    ckptPath: string,
    opts?: { skipHydration?: boolean },
  ): Promise<RwkvSaveCheckpointResult> {
    if (this.currentMode === 'fsrs-6') {
      return { checkpoint_path: ckptPath, checkpoint_bytes: 0, curves_bytes: 0, latency_ms: 0 };
    }
    return this.rpc<RwkvSaveCheckpointResult>(
      'save_checkpoint',
      { path: ckptPath },
      RWKV_RPC_CHECKPOINT_TIMEOUT_MS,
      opts,
    );
  }

  async loadCheckpoint(ckptPath: string): Promise<RwkvLoadCheckpointResult | null> {
    if (this.currentMode === 'fsrs-6') return null;
    return this.rpc<RwkvLoadCheckpointResult>(
      'load_checkpoint',
      { path: ckptPath },
      RWKV_RPC_CHECKPOINT_TIMEOUT_MS,
      { skipHydration: true },
    );
  }

  private async startUnlocked(mode: SchedulerMode): Promise<void> {
    if (mode === 'fsrs-6') {
      await this.stopUnlocked();
      this.currentMode = 'fsrs-6';
      this._needsHydration = false;
      return;
    }
    if (this.isAlive && this.currentMode === mode) return;

    await this.stopUnlocked();
    this.currentMode = mode;

    const modelPath = this.modelPathForMode(mode);
    if (!fs.existsSync(modelPath)) {
      throw new EngineError(`RWKV 模型权重缺失：${modelPath}`);
    }

    const gen = ++this.nextGen;
    const child = spawn(
      resolvePythonBin(),
      [WORKER_SCRIPT, '--model', modelPath, '--cpu-mode', 'fast', '--state-precision', 'fp32'],
      { cwd: PROJECT_ROOT, stdio: ['pipe', 'pipe', 'pipe'] },
    );

    trackChild(child);
    this.proc = child;
    this.childGen = gen;

    let stderrTail = '';
    child.stderr.on('data', (chunk: Buffer | string) => {
      stderrTail = `${stderrTail}${String(chunk)}`.slice(-1200);
    });

    const rl = readline.createInterface({ input: child.stdout });
    this.rl = rl;

    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg: RwkvRpcResponse;
      try {
        msg = JSON.parse(trimmed) as RwkvRpcResponse;
      } catch {
        return;
      }
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(msg.id);
      if (msg.ok) {
        const latency = msg.result?.latency_ms;
        if (typeof latency === 'number') this.lastLatencyMs = latency;
        entry.resolve(msg.result);
      } else {
        entry.reject(
          new EngineError(
            `${msg.error?.type || 'RwkvError'}: ${msg.error?.message || 'Unknown error'}`,
          ),
        );
      }
    });

    child.stdin.on('error', () => {
    });

    child.on('error', (err) => {
      untrackChild(child);
      if (this.childGen !== gen) return;
      this.proc = null;
      this.childGen = 0;
      this._needsHydration = true;
      logWarn('rwkv', 'RWKV worker error', { mode: this.currentMode, error: err.message });
      if (this.rl === rl) {
        this.rl = null;
        rl.close();
      }
      for (const [id, p] of [...this.pending]) {
        if (p.gen !== gen) continue;
        clearTimeout(p.timer);
        this.pending.delete(id);
        p.reject(new EngineError(`RWKV worker spawn failed: ${err.message}`));
      }
    });

    child.on('exit', (code, sig) => {
      untrackChild(child);
      if (this.childGen !== gen) return;
      this.proc = null;
      this.childGen = 0;
      this._needsHydration = true;
      logWarn('rwkv', 'RWKV worker exited unexpectedly', {
        mode: this.currentMode,
        code,
        signal: sig,
      });
      if (this.rl === rl) {
        this.rl = null;
        rl.close();
      }
      const tailNote = stderrTail.trim() ? ` (${stderrTail.trim().split('\n').pop()})` : '';
      for (const [id, p] of [...this.pending]) {
        if (p.gen !== gen) continue;
        clearTimeout(p.timer);
        this.pending.delete(id);
        p.reject(new EngineError(`RWKV worker exited (code=${code}, sig=${sig})${tailNote}`));
      }
    });

    try {
      await this.rpcUnlocked('ping', {});
    } catch (err) {
      await this.stopUnlocked();
      throw err;
    }
  }

  private async stopUnlocked(): Promise<void> {
    const child = this.proc;
    const gen = this.childGen;
    this._needsHydration = false;
    if (!child) return;

    this.proc = null;
    this.childGen = 0;

    for (const [id, p] of [...this.pending]) {
      if (p.gen !== gen) continue;
      clearTimeout(p.timer);
      this.pending.delete(id);
      p.reject(new EngineError('RWKV worker stopped'));
    }

    const rl = this.rl;
    this.rl = null;

    try {
      if (child.stdin.writable) {
        child.stdin.write(JSON.stringify({ id: 0, method: 'shutdown', params: {} }) + '\n');
      }
      child.stdin.end();
    } catch {
    }

    await new Promise<void>((resolve) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        resolve();
        return;
      }
      let settled = false;
      let t1: ReturnType<typeof setTimeout> | null = null;
      let t2: ReturnType<typeof setTimeout> | null = null;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (t1) clearTimeout(t1);
        if (t2) clearTimeout(t2);
        child.off('exit', finish);
        child.off('error', finish);
        resolve();
      };
      child.once('exit', finish);
      child.once('error', finish);
      t1 = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      }, 350);
      t2 = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
        finish();
      }, 1500);
      t1.unref();
      t2.unref();
    });

    untrackChild(child);
    rl?.close();
    releaseChildStreams(child);
  }

  protected async rpcUnlocked<T = unknown>(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = RWKV_RPC_DEFAULT_TIMEOUT_MS,
  ): Promise<T> {
    if (!this.isAlive) {
      if (this.currentMode === 'fsrs-6') {
        throw new EngineError('RWKV 侧车在纯 FSRS-6 模式下不启用');
      }
      if (this._needsHydration) {
        throw new EngineError('RWKV 侧车已意外退出，需重新水合后方可继续推理');
      }
      await this.startUnlocked(this.currentMode);
    }
    const proc = this.proc;
    if (!proc) throw new EngineError('RWKV 侧车未运行');

    const id = this.nextId++;
    const gen = this.childGen;
    let timedOut = false;
    try {
      return await new Promise<T>((resolve, reject) => {
        const timer = setTimeout(() => {
          timedOut = true;
          this.pending.delete(id);
          reject(new EngineError(`RWKV RPC 超时：${method} (${timeoutMs}ms)`));
        }, timeoutMs);
        this.pending.set(id, {
          resolve: (val) => resolve(val as T),
          reject,
          timer,
          gen,
        });
        proc.stdin.write(JSON.stringify({ id, method, params }) + '\n', (err) => {
          if (err) {
            clearTimeout(timer);
            this.pending.delete(id);
            reject(err);
          }
        });
      });
    } catch (err) {
      if (timedOut && this.childGen === gen) {
        logWarn('rwkv', 'RWKV RPC timed out; recycling wedged worker', {
          mode: this.currentMode,
          method,
          timeoutMs,
        });
        await this.stopUnlocked();
        if (this.currentMode !== 'fsrs-6') {
          this._needsHydration = true;
        }
      }
      throw err;
    }
  }
}

export { RwkvSidecarAdapter as RwkvSidecarBridge };
