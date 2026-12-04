import fs from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import type { FSRS } from 'ts-fsrs';
import { clampRetention, TARGET_RETENTION_DEFAULT } from '../../shared/constants.ts';
import type { ReviewRating } from '../../shared/types.ts';
import type { CardRow } from '../db/rows.ts';
import { assertSchedulerMode, EngineError } from '../errors.ts';
import { logWarn } from '../logger.ts';
import {
  checkpointBinPath,
  computeCardFingerprint,
  validateCheckpointForRestore,
  writeCheckpointManifest,
} from './checkpointManifest.ts';
import {
  buildFsrsCurve,
  createFsrsEngine,
  evaluateFsrsReview,
  predictFsrsCard,
} from './fsrsAdapter.ts';
import { RwkvSidecarAdapter } from './rwkvAdapter.ts';
import type {
  EngineBootResult,
  EngineBootSource,
  RwkvCardMeta,
  RwkvEngineInfo,
  RwkvPredictResult,
  RwkvProcessReviewResult,
  RwkvQueryCurveResult,
  RwkvRebuildResult,
  RwkvReviewEvent,
  RwkvSaveCheckpointResult,
  RwkvUndoResult,
  SchedulerMode,
} from './types.ts';

export { computeCardFingerprint };

export interface EngineHydrationSnapshot {
  db: DatabaseSync;
  cards: RwkvCardMeta[];
  reviewLog: RwkvReviewEvent[];
}

export interface EngineManagerOptions {
  checkpointDir: string;
  targetRetention?: number;
  rwkv?: RwkvSidecarAdapter;
  hydrationProvider?: () => EngineHydrationSnapshot;
}

export interface EngineBootOptions {
  requestedMode: SchedulerMode;
  targetRetention?: number;
}

/**
 * 统一协调 FSRS-6（始终可用）与 RWKV 侧车（可选，按需加载并在启动缺失/故障时优雅降级）。
 */
export class EngineManager {
  readonly rwkv: RwkvSidecarAdapter;
  readonly checkpointDir: string;
  fsrsEngine: FSRS;

  private requestedMode: SchedulerMode = 'rwkv-v1-5k';
  private effectiveMode: SchedulerMode = 'fsrs-6';
  private degraded = false;
  private degradedReason: string | null = null;
  private bootSource: EngineBootSource = 'fsrs';
  private targetRetention: number;
  private workerInfoCache: RwkvEngineInfo | null = null;
  private opQueue: Promise<unknown> = Promise.resolve();
  private hydrationProvider: (() => EngineHydrationSnapshot) | null = null;
  private hydrationPromise: Promise<void> | null = null;

  constructor(opts: EngineManagerOptions) {
    this.checkpointDir = opts.checkpointDir;
    this.targetRetention = clampRetention(opts.targetRetention ?? TARGET_RETENTION_DEFAULT);
    this.fsrsEngine = createFsrsEngine(this.targetRetention);
    this.rwkv = opts.rwkv ?? new RwkvSidecarAdapter();
    this.hydrationProvider = opts.hydrationProvider ?? null;
    this.rwkv.onUnexpectedRestart = async () => {
      await this.rehydrateAfterCrash();
    };
  }

  setHydrationProvider(provider: () => EngineHydrationSnapshot): void {
    this.hydrationProvider = provider;
  }

  getRequestedMode(): SchedulerMode { return this.requestedMode; }
  getEffectiveMode(): SchedulerMode { return this.effectiveMode; }
  isDegraded(): boolean { return this.degraded; }
  getDegradedReason(): string | null { return this.degradedReason; }
  getBootSource(): EngineBootSource { return this.bootSource; }
  getLastLatencyMs(): number { return this.effectiveMode === 'fsrs-6' ? 0 : this.rwkv.latencyMs; }

  isWorkerAlive(): boolean {
    return this.effectiveMode === 'fsrs-6' ? true : this.rwkv.isAlive;
  }

  getWorkerInfo(): RwkvEngineInfo | null {
    return this.effectiveMode === 'fsrs-6' ? null : this.workerInfoCache;
  }

  async refreshWorkerInfo(): Promise<RwkvEngineInfo | null> {
    if (this.effectiveMode === 'fsrs-6' || !this.rwkv.isAlive) {
      this.workerInfoCache = null;
      return null;
    }
    try {
      const info = await this.rwkv.getStatus();
      this.workerInfoCache = info;
      return info;
    } catch {
      return this.workerInfoCache;
    }
  }

  setTargetRetention(targetRetention: number): void {
    this.targetRetention = clampRetention(targetRetention);
    this.fsrsEngine = createFsrsEngine(this.targetRetention);
  }

  /**
   * 启动并恢复调度器；若请求的 RWKV 模型或运行时不可用，则自动优雅降级为 `fsrs-6`。
   */
  async boot(
    db: DatabaseSync,
    cards: RwkvCardMeta[],
    reviewLog: RwkvReviewEvent[],
    opts: EngineBootOptions,
  ): Promise<EngineBootResult> {
    return this.enqueue(async () => {
      const mode = assertSchedulerMode(opts.requestedMode);
      if (opts.targetRetention !== undefined) this.setTargetRetention(opts.targetRetention);
      this.requestedMode = mode;

      if (mode === 'fsrs-6') {
        await this.rwkv.stop().catch(() => {});
        this.applyFsrsState('fsrs', null);
        return this.currentBootResult();
      }

      try {
        await this.startAndHydrateRwkv(db, mode, cards, reviewLog);
        this.effectiveMode = mode;
        this.degraded = false;
        this.degradedReason = null;
        return this.currentBootResult();
      } catch (err: unknown) {
        await this.rwkv.stop().catch(() => {});
        this.applyFsrsState('fsrs-fallback', err instanceof Error ? err.message : String(err));
        return this.currentBootResult();
      }
    });
  }

  /**
   * 显式切换调度模式：切 `fsrs-6` 总是成功；切不可用的 RWKV 模式抛 EngineError(503) 并保活原引擎。
   */
  async switchMode(
    db: DatabaseSync,
    mode: SchedulerMode,
    cards: RwkvCardMeta[],
    reviewLog: RwkvReviewEvent[],
  ): Promise<EngineBootResult> {
    return this.enqueue(async () => {
      const targetMode = assertSchedulerMode(mode);
      if (targetMode === 'fsrs-6') {
        await this.rwkv.stop().catch(() => {});
        this.requestedMode = 'fsrs-6';
        this.applyFsrsState('fsrs', null);
        return this.currentBootResult();
      }

      const snapshot = {
        requestedMode: this.requestedMode,
        effectiveMode: this.effectiveMode,
        degraded: this.degraded,
        degradedReason: this.degradedReason,
        bootSource: this.bootSource,
        workerInfoCache: this.workerInfoCache,
      };

      const modelPath = this.rwkv.modelPathForMode(targetMode);
      if (!fs.existsSync(modelPath)) {
        throw new EngineError(`RWKV 模型权重缺失：${modelPath}`);
      }

      try {
        await this.startAndHydrateRwkv(db, targetMode, cards, reviewLog);
        this.requestedMode = targetMode;
        this.effectiveMode = targetMode;
        this.degraded = false;
        this.degradedReason = null;
        return this.currentBootResult();
      } catch (err: unknown) {
        await this.rwkv.stop().catch(() => {});
        if (snapshot.effectiveMode !== 'fsrs-6') {
          try {
            await this.startAndHydrateRwkv(db, snapshot.effectiveMode, cards, reviewLog);
            Object.assign(this, snapshot);
          } catch {
            this.applyFsrsState('fsrs-fallback', err instanceof Error ? err.message : String(err));
          }
        } else {
          Object.assign(this, snapshot);
        }
        if (err instanceof EngineError) throw err;
        throw new EngineError(err instanceof Error ? err.message : String(err));
      }
    });
  }

  async predictAll(timestampMs: number, cardIds?: number[]): Promise<RwkvPredictResult> {
    if (this.effectiveMode === 'fsrs-6') {
      return {
        timestamp_ms: Math.round(timestampMs),
        predictions: {},
        skipped_unseen_card_ids: [],
        mode_used: 'fsrs',
        latency_ms: 0,
      };
    }
    await this.ensureHydrated();
    return this.rwkv.predictCards(timestampMs, cardIds);
  }

  predictFsrs(row: CardRow, queryTimestampMs: number): number | null {
    return predictFsrsCard(this.fsrsEngine, row, queryTimestampMs);
  }

  evaluateFsrs(
    row: CardRow,
    rating: ReviewRating,
    nowMs = Date.now(),
    durationMs?: number | null,
    medianRtMs?: number | null,
  ) {
    return evaluateFsrsReview(this.fsrsEngine, row, rating, nowMs, durationMs, medianRtMs);
  }

  buildFsrsCurveForCard(
    row: Pick<CardRow, 'reps' | 'stability' | 'difficulty' | 'state'>,
    horizons: ReadonlyArray<{ sec: number; label: string }>,
    targetRetention = this.targetRetention,
  ) {
    return buildFsrsCurve(this.fsrsEngine, row, horizons, targetRetention);
  }

  async registerCards(cards: RwkvCardMeta[]): Promise<void> {
    if (this.effectiveMode === 'fsrs-6' || cards.length === 0) return;
    await this.ensureHydrated();
    await this.rwkv.registerCards(cards);
  }

  async processReview(
    event: RwkvReviewEvent,
    opts: { undoable?: boolean; returnCurvePoints?: number[]; targetRetention?: number } = {},
  ): Promise<RwkvProcessReviewResult | null> {
    if (this.effectiveMode === 'fsrs-6') return null;
    await this.ensureHydrated();
    return this.rwkv.processReview(event, opts);
  }

  async undo(): Promise<RwkvUndoResult> {
    if (this.effectiveMode === 'fsrs-6') {
      return { remaining_undo_depth: 0, processed_review_count: 0, latency_ms: 0 };
    }
    await this.ensureHydrated();
    return this.rwkv.undo();
  }

  async queryCurve(
    cardId: number,
    horizonsSec: number[],
    targetRetentions: number[],
  ): Promise<RwkvQueryCurveResult | null> {
    if (this.effectiveMode === 'fsrs-6') return null;
    await this.ensureHydrated();
    return this.rwkv.queryCurve(cardId, horizonsSec, targetRetentions);
  }

  async saveCheckpoint(db: DatabaseSync, cards: RwkvCardMeta[]): Promise<RwkvSaveCheckpointResult> {
    return this.enqueue(async () => {
      if (this.effectiveMode === 'fsrs-6') {
        return { checkpoint_path: '', checkpoint_bytes: 0, curves_bytes: 0, latency_ms: 0 };
      }
      if (!this.rwkv.isAlive || this.rwkv.needsHydration) {
        await this.rehydrateUnlocked();
      }
      const mode = this.effectiveMode;
      const ckptPath = checkpointBinPath(this.checkpointDir, mode);
      const result = await this.rwkv.saveCheckpoint(ckptPath);
      writeCheckpointManifest(
        this.checkpointDir,
        db,
        mode,
        cards,
        (m) => this.rwkv.modelPathForMode(m),
      );
      return result;
    });
  }

  async saveCheckpointQuietly(db: DatabaseSync, cards: RwkvCardMeta[]): Promise<void> {
    try {
      await this.saveCheckpoint(db, cards);
    } catch {
      // checkpoint 只是启动加速，失败不影响主流程
    }
  }

  async rebuild(
    db: DatabaseSync,
    cards: RwkvCardMeta[],
    reviewLog: RwkvReviewEvent[],
  ): Promise<RwkvRebuildResult> {
    return this.enqueue(async () => {
      if (this.effectiveMode === 'fsrs-6') {
        return { retained_review_count: reviewLog.length, catalog_card_count: cards.length, latency_ms: 0 };
      }
      const mode = this.effectiveMode;
      if (!this.rwkv.isAlive) {
        await this.rwkv.start(mode);
      }
      const res = await this.rwkv.rebuild(cards, reviewLog);
      this.rwkv.markHydrated();
      this.bootSource = 'rebuild';
      this.workerInfoCache = await this.rwkv.getStatus({ skipHydration: true }).catch(() => null);
      await this.saveCheckpointUnlockedQuietly(db, mode, cards);
      return res;
    });
  }

  async close(): Promise<void> {
    await this.enqueue(async () => {
      await this.rwkv.stop().catch(() => {});
      this.workerInfoCache = null;
    });
  }

  private async ensureHydrated(): Promise<void> {
    if (this.effectiveMode === 'fsrs-6') return;
    if (this.hydrationPromise) {
      await this.hydrationPromise;
      return;
    }
    if (this.rwkv.isAlive && !this.rwkv.needsHydration) return;
    await this.rehydrateAfterCrash();
  }

  private async rehydrateAfterCrash(): Promise<void> {
    if (this.effectiveMode === 'fsrs-6') return;
    if (this.hydrationPromise) {
      await this.hydrationPromise;
      return;
    }
    const p = this.enqueue(async () => {
      await this.rehydrateUnlocked();
    }).finally(() => {
      if (this.hydrationPromise === p) this.hydrationPromise = null;
    });
    this.hydrationPromise = p;
    await p;
  }

  private async rehydrateUnlocked(): Promise<void> {
    if (this.effectiveMode === 'fsrs-6') return;
    if (this.rwkv.isAlive && !this.rwkv.needsHydration) return;
    const mode = this.effectiveMode;
    if (!this.hydrationProvider) {
      throw new EngineError('RWKV 侧车意外退出且缺少重水合数据源，无法恢复模型状态');
    }
    logWarn('engine', 'RWKV worker needs re-hydration after unexpected exit', { mode });
    const { db, cards, reviewLog } = this.hydrationProvider();
    await this.startAndHydrateRwkv(db, mode, cards, reviewLog);
  }

  private applyFsrsState(source: 'fsrs' | 'fsrs-fallback', reason: string | null): void {
    this.effectiveMode = 'fsrs-6';
    this.degraded = source === 'fsrs-fallback';
    this.degradedReason = reason;
    this.bootSource = source;
    this.workerInfoCache = null;
  }

  private currentBootResult(): EngineBootResult {
    return {
      requested_mode: this.requestedMode,
      effective_mode: this.effectiveMode,
      degraded: this.degraded,
      degraded_reason: this.degradedReason,
      boot_source: this.bootSource,
    };
  }

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.opQueue.then(fn, fn);
    this.opQueue = next.then(() => undefined, () => undefined);
    return next;
  }

  private async startAndHydrateRwkv(
    db: DatabaseSync,
    mode: Exclude<SchedulerMode, 'fsrs-6'>,
    cards: RwkvCardMeta[],
    reviewLog: RwkvReviewEvent[],
  ): Promise<void> {
    await this.rwkv.start(mode);
    const restored = await this.tryRestoreCheckpoint(db, mode, cards, reviewLog);
    if (!restored) {
      await this.rwkv.rebuild(cards, reviewLog);
      this.bootSource = 'rebuild';
      await this.saveCheckpointUnlockedQuietly(db, mode, cards);
    }
    this.rwkv.markHydrated();
    this.workerInfoCache = await this.rwkv.getStatus({ skipHydration: true }).catch(() => null);
  }

  private async tryRestoreCheckpoint(
    db: DatabaseSync,
    mode: Exclude<SchedulerMode, 'fsrs-6'>,
    cards: RwkvCardMeta[],
    reviewLog: RwkvReviewEvent[],
  ): Promise<boolean> {
    const validated = validateCheckpointForRestore(
      this.checkpointDir,
      db,
      mode,
      cards,
      (m) => this.rwkv.modelPathForMode(m),
    );
    if (!validated) return false;

    try {
      const loaded = await this.rwkv.loadCheckpoint(validated.ckptPath);
      if (!loaded || Number(loaded.processed_review_count) !== validated.manifest.review_count) {
        return false;
      }

      await this.rwkv.registerCards(cards, { skipHydration: true });
      const missing = reviewLog.filter((ev) => ev.review_id > validated.manifest.review_seq);
      if (missing.length > 0) {
        await this.rwkv.processMany(missing, {
          returnCurves: true,
          mode: 'fast',
          skipHydration: true,
        });
      }

      const status = await this.rwkv.getStatus({ skipHydration: true });
      if (status && Number(status.processed_review_count) !== reviewLog.length) {
        return false;
      }

      this.bootSource = 'checkpoint';
      await this.saveCheckpointUnlockedQuietly(db, mode, cards);
      return true;
    } catch {
      return false;
    }
  }

  private async saveCheckpointUnlockedQuietly(
    db: DatabaseSync,
    mode: Exclude<SchedulerMode, 'fsrs-6'>,
    cards: RwkvCardMeta[],
  ): Promise<void> {
    try {
      await this.rwkv.saveCheckpoint(checkpointBinPath(this.checkpointDir, mode), {
        skipHydration: true,
      });
      writeCheckpointManifest(
        this.checkpointDir,
        db,
        mode,
        cards,
        (m) => this.rwkv.modelPathForMode(m),
      );
    } catch {
      // checkpoint 只是启动加速，失败不影响主流程
    }
  }
}
