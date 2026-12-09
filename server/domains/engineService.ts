import fs from 'node:fs';
import type {
  EngineStatus,
  HealthStatus,
  SchedulerMode,
  WorkspaceSnapshot,
} from '../../shared/types.ts';
import { getAuthMode, getRuntimeMetadata } from '../config.ts';
import type { StoreContext } from '../db/context.ts';
import {
  clampFiniteInt,
  sanitizeReviewDurationMs,
  sanitizeTimestampMs,
} from '../db/contextHelpers.ts';
import type {
  CardCatalogRow,
  CountRow,
  JoinedReviewEventRow,
  UserVersionRow,
} from '../db/rows.ts';
import { assertSchedulerMode } from '../errors.ts';
import {
  MODEL_CATALOG,
  PROJECT_ROOT,
  type EngineBootResult,
  type RwkvCardMeta,
  type RwkvRebuildResult,
  type RwkvReviewEvent,
  type RwkvSaveCheckpointResult,
} from '../scheduler/types.ts';

export const DEFAULT_PRESET_ID = 1;

function uniqueCreationMs(rows: readonly CardCatalogRow[]): Map<number, number> {
  const used = new Map<string, number>();
  const out = new Map<number, number>();
  for (const r of rows) {
    const key = r.numeric_note_id === null ? `card:${r.numeric_id}` : `note:${r.numeric_note_id}`;
    const n = used.get(key) ?? 0;
    used.set(key, n + 1);
    const baseMs = sanitizeTimestampMs(r.created_at, 0);
    out.set(Number(r.numeric_id), baseMs + n);
  }
  return out;
}

export function creationMsForCardRow(
  ctx: StoreContext,
  row: { numeric_id: number; numeric_note_id: number | null; created_at: number },
): number {
  const siblings = ctx.queryGet<CountRow>(
    `SELECT COUNT(*) AS c FROM cards
     WHERE numeric_note_id IS ? AND numeric_id < ?`,
    row.numeric_note_id,
    row.numeric_id,
  );
  return sanitizeTimestampMs(row.created_at, 0) + Number(siblings?.c || 0);
}

function buildRwkvCatalogFromRows(cardRows: readonly CardCatalogRow[]): {
  cards: RwkvCardMeta[];
  creationMs: Map<number, number>;
} {
  const creationMs = uniqueCreationMs(cardRows);
  const cards: RwkvCardMeta[] = cardRows.map((c) => ({
    card_id: Number(c.numeric_id),
    note_id: c.numeric_note_id !== null ? Number(c.numeric_note_id) : null,
    deck_id: c.numeric_deck_id !== null ? Number(c.numeric_deck_id) : null,
    preset_id: DEFAULT_PRESET_ID,
    card_creation_ms: creationMs.get(Number(c.numeric_id)) ?? Number(c.created_at),
  }));
  return { cards, creationMs };
}

export function getRwkvCatalog(ctx: StoreContext): RwkvCardMeta[] {
  const cardRows = ctx.queryAll<CardCatalogRow>(
    'SELECT numeric_id, numeric_note_id, numeric_deck_id, created_at FROM cards ORDER BY numeric_id ASC',
  );
  return buildRwkvCatalogFromRows(cardRows).cards;
}

function getRwkvCatalogAndEvents(ctx: StoreContext): {
  cards: RwkvCardMeta[];
  events: RwkvReviewEvent[];
} {
  const cardRows = ctx.queryAll<CardCatalogRow>(
    'SELECT numeric_id, numeric_note_id, numeric_deck_id, created_at FROM cards ORDER BY numeric_id ASC',
  );
  const { cards, creationMs } = buildRwkvCatalogFromRows(cardRows);

  const revRows = ctx.queryAll<JoinedReviewEventRow>(
    `SELECT r.id, r.numeric_card_id, r.rating, r.duration_ms, r.state_before, r.reviewed_at,
            c.numeric_note_id, c.numeric_deck_id, c.created_at AS card_created_at
     FROM review_log r
     JOIN cards c ON c.id = r.card_id
     ORDER BY r.reviewed_at ASC, r.id ASC`,
  );

  const events: RwkvReviewEvent[] = revRows.map((r) => ({
    review_id: Number(r.id),
    card_id: Number(r.numeric_card_id),
    note_id: r.numeric_note_id !== null ? Number(r.numeric_note_id) : null,
    deck_id: r.numeric_deck_id !== null ? Number(r.numeric_deck_id) : null,
    preset_id: DEFAULT_PRESET_ID,
    card_creation_ms:
      creationMs.get(Number(r.numeric_card_id)) ?? sanitizeTimestampMs(r.card_created_at, 0),
    timestamp_ms: sanitizeTimestampMs(r.reviewed_at, 0),
    duration_ms: sanitizeReviewDurationMs(r.duration_ms),
    rating: clampFiniteInt(r.rating, 1, 4, 3) as RwkvReviewEvent['rating'],
    state: clampFiniteInt(r.state_before, 0, 3, 0),
  }));

  return { cards, events };
}

function ensureEngineHydrationProvider(ctx: StoreContext): void {
  ctx.engine.setHydrationProvider(() => {
    const { cards, events } = getRwkvCatalogAndEvents(ctx);
    return {
      db: ctx.db,
      cards,
      reviewLog: events,
    };
  });
}

export async function saveEngineCheckpoint(ctx: StoreContext): Promise<RwkvSaveCheckpointResult> {
  const cards = getRwkvCatalog(ctx);
  return ctx.engine.saveCheckpoint(ctx.db, cards);
}

export async function bootAndHydrateEngine(
  ctx: StoreContext,
  rawMode: SchedulerMode,
  opts?: { persistSetting?: boolean },
): Promise<EngineBootResult> {
  const mode = assertSchedulerMode(rawMode);
  if (opts?.persistSetting !== false) {
    ctx.setSetting('scheduler_mode', mode);
  }
  ctx.engine.setTargetRetention(ctx.targetRetention);
  ensureEngineHydrationProvider(ctx);
  const { cards, events } =
    mode === 'fsrs-6' ? { cards: [], events: [] } : getRwkvCatalogAndEvents(ctx);
  const result = await ctx.engine.boot(ctx.db, cards, events, {
    requestedMode: mode,
    targetRetention: ctx.targetRetention,
  });
  ctx.bumpPredictionEpoch();
  return result;
}

export async function switchEngine(
  ctx: StoreContext,
  mode: SchedulerMode,
  getSnapshotFn: () => Promise<WorkspaceSnapshot>,
): Promise<WorkspaceSnapshot> {
  const targetMode = assertSchedulerMode(mode);
  ensureEngineHydrationProvider(ctx);
  const { cards, events } =
    targetMode === 'fsrs-6' ? { cards: [], events: [] } : getRwkvCatalogAndEvents(ctx);
  const result = await ctx.engine.switchMode(ctx.db, targetMode, cards, events);
  ctx.setSetting('scheduler_mode', result.requested_mode);
  ctx.bumpPredictionEpoch();
  return getSnapshotFn();
}

export async function rebuildEngine(ctx: StoreContext): Promise<RwkvRebuildResult> {
  ensureEngineHydrationProvider(ctx);
  const { cards, events } = getRwkvCatalogAndEvents(ctx);
  const result = await ctx.engine.rebuild(ctx.db, cards, events);
  ctx.bumpPredictionEpoch();
  return result;
}

export function health(ctx: StoreContext): HealthStatus {
  let dbOk = false;
  let schemaVersion = 0;
  try {
    ctx.queryGet('SELECT 1 AS ok');
    const row = ctx.queryGet<UserVersionRow>('PRAGMA user_version');
    schemaVersion = Number(row?.user_version ?? 0);
    dbOk = true;
  } catch {
  }

  let checkpointCount = 0;
  try {
    checkpointCount = fs.readdirSync(ctx.checkpointDir).filter((name) => name.endsWith('.bin')).length;
  } catch {
  }

  let dataDirWritable = false;
  try {
    fs.accessSync(ctx.dataDir, fs.constants.W_OK);
    dataDirWritable = true;
  } catch {
  }

  const effectiveMode = ctx.engine.getEffectiveMode();
  const vaultFileCount = ctx.mirrorFileCount;

  return {
    alive: dbOk,
    ...getRuntimeMetadata(getAuthMode(), PROJECT_ROOT),
    mode: ctx.activeMode,
    effective_mode: effectiveMode,
    data_dir: ctx.dataDir,
    data_dir_writable: dataDirWritable,
    db_ok: dbOk,
    schema_version: schemaVersion,
    worker_alive: ctx.engine.isWorkerAlive(),
    mirror_ok: fs.existsSync(ctx.vaultDir),
    mirror_file_count: vaultFileCount,
    vault_file_count: vaultFileCount,
    checkpoint_count: checkpointCount,
    engine_boot_source: ctx.engine.getBootSource(),
    engine_degraded: ctx.engine.isDegraded(),
    engine_degraded_reason: ctx.engine.getDegradedReason(),
    uptime_ms: Math.round(process.uptime() * 1000),
  };
}

export async function buildEngineStatus(ctx: StoreContext, cardCount: number): Promise<EngineStatus> {
  const requestedMode = ctx.engine.getRequestedMode();
  const effectiveMode = ctx.engine.getEffectiveMode();
  const degraded = ctx.engine.isDegraded();
  const degradedReason = ctx.engine.getDegradedReason();
  const rwkvStatus = await ctx.engine.refreshWorkerInfo();
  const revCountRow = ctx.queryGet<CountRow>('SELECT COUNT(*) AS c FROM review_log');
  const revCount = Number(revCountRow?.c || 0);

  const availableModels: EngineStatus['available_models'] = [
    {
      mode: 'rwkv-v1-5k',
      label: MODEL_CATALOG['rwkv-v1-5k'].label,
      version: 'v1',
      params: MODEL_CATALOG['rwkv-v1-5k'].params,
      supports_instant: true,
      supports_curve: true,
    },
    {
      mode: 'rwkv-v1-100',
      label: MODEL_CATALOG['rwkv-v1-100'].label,
      version: 'v1',
      params: MODEL_CATALOG['rwkv-v1-100'].params,
      supports_instant: true,
      supports_curve: true,
    },
    {
      mode: 'rwkv-v5o',
      label: MODEL_CATALOG['rwkv-v5o'].label,
      version: 'v5o',
      params: MODEL_CATALOG['rwkv-v5o'].params,
      supports_instant: true,
      supports_curve: false,
    },
    {
      mode: 'fsrs-6',
      label: 'FSRS-6 (ts-fsrs 单卡独立公式对照)',
      version: 'fsrs',
      params: '21w',
      supports_instant: true,
      supports_curve: true,
    },
  ];

  const isFsrs = effectiveMode === 'fsrs-6';

  return {
    active_mode: effectiveMode,
    requested_mode: requestedMode,
    effective_mode: effectiveMode,
    degraded,
    degraded_reason: degradedReason,
    worker_alive: ctx.engine.isWorkerAlive(),
    model_name: isFsrs ? 'FSRS-6 (ts-fsrs@6.0.0)' : MODEL_CATALOG[effectiveMode].label,
    model_version: isFsrs ? 'fsrs' : (rwkvStatus?.model_version ?? MODEL_CATALOG[effectiveMode].version),
    parameter_count: isFsrs ? 21 : (rwkvStatus?.parameter_count ?? 0),
    supports_curves: isFsrs
      ? true
      : Boolean(rwkvStatus?.supports_curves ?? MODEL_CATALOG[effectiveMode].supports_curve),
    gpu_predict_available: isFsrs ? false : Boolean(rwkvStatus?.gpu_predict_available),
    state_precision: isFsrs ? 'fp64' : (rwkvStatus?.state_precision ?? 'fp32'),
    registered_cards: rwkvStatus?.registered_cards ?? cardCount,
    processed_review_count: rwkvStatus?.processed_review_count ?? revCount,
    undo_depth: rwkvStatus?.undo_depth ?? revCount,
    last_latency_ms: ctx.engine.getLastLatencyMs(),
    data_dir: ctx.dataDir,
    db_path: ctx.dbPath,
    mirror_dir: ctx.vaultDir,
    mirror_file_count: ctx.mirrorFileCount,
    available_models: availableModels,
  };
}
