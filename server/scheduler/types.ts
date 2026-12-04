import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ReviewRating, SchedulerMode } from '../../shared/types.ts';
import { getPredictChunkSize, getPythonExecutable } from '../config.ts';

export type { ReviewRating, SchedulerMode };

const SCHEDULER_DIR = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT_ROOT = path.resolve(SCHEDULER_DIR, '../..');
export const ENGINE_DIR = path.join(PROJECT_ROOT, 'engine');
export const WORKER_SCRIPT = path.join(ENGINE_DIR, 'worker.py');

/**
 * 单次 predict_cards 的卡片上限。
 * 5 万卡一次预测会超过 20s RPC 超时；分片后每片都远低于上限，
 * 总耗时仍线性，但不会因为一次调用超时而让整个大库功能失败。
 */
export const PREDICT_CHUNK_SIZE = getPredictChunkSize();

export function resolvePythonBin(): string {
  return getPythonExecutable(PROJECT_ROOT);
}

export interface ModelCatalogEntry {
  label: string;
  version: 'v1' | 'v5o';
  params: string;
  supports_instant: boolean;
  supports_curve: boolean;
  relPath: string;
}

export const MODEL_CATALOG: Record<Exclude<SchedulerMode, 'fsrs-6'>, ModelCatalogEntry> = {
  'rwkv-v1-5k': {
    label: 'RWKV-SRS v1 (Fold 5k–10k · Instant + Curve)',
    version: 'v1',
    params: '2.76M',
    supports_instant: true,
    supports_curve: true,
    relPath: 'models/RWKV_trained_on_5000_10000.safetensors',
  },
  'rwkv-v1-100': {
    label: 'RWKV-SRS v1 (Fold 101–4999 · Instant + Curve)',
    version: 'v1',
    params: '2.76M',
    supports_instant: true,
    supports_curve: true,
    relPath: 'models/RWKV_trained_on_101_4999.safetensors',
  },
  'rwkv-v5o': {
    label: 'RWKV-SRS v5o-a (Pure Instant · Integer-ms)',
    version: 'v5o',
    params: '2.57M',
    supports_instant: true,
    supports_curve: false,
    relPath: 'models/rwkv-p-v5o/model/v5o-a.safetensors',
  },
};

export type EngineBootSource = 'checkpoint' | 'rebuild' | 'fsrs' | 'fsrs-fallback';

export interface EngineBootResult {
  requested_mode: SchedulerMode;
  effective_mode: SchedulerMode;
  degraded: boolean;
  degraded_reason: string | null;
  boot_source: EngineBootSource;
}

export interface CheckpointManifest {
  format: number;
  mode: SchedulerMode;
  model_file: string;
  model_path: string;
  model_size: number;
  model_mtime_ms: number;
  review_seq: number;
  review_count: number;
  card_count: number;
  card_max_created_at: number;
  card_fingerprint: string;
  saved_at: number;
}

export interface RwkvCardMeta {
  card_id: number;
  note_id: number | null;
  deck_id: number | null;
  preset_id: number | null;
  card_creation_ms: number | null;
}

export interface RwkvReviewEvent {
  review_id: number;
  card_id: number;
  note_id?: number | null;
  deck_id?: number | null;
  preset_id?: number | null;
  card_creation_ms?: number | null;
  timestamp_ms: number;
  duration_ms: number;
  rating: ReviewRating;
  state?: number;
}

export interface RwkvEngineInfo {
  model_path: string;
  model_version: 'v1' | 'v5o';
  parameter_count: number;
  supports_curves: boolean;
  state_precision: string;
  gpu_predict_available: boolean;
  registered_cards: number;
  processed_review_count: number;
  undo_depth: number;
  cached_curves: number;
}

export type RwkvStatusResult = RwkvEngineInfo;

export interface RwkvRebuildResult {
  retained_review_count: number;
  catalog_card_count: number;
  latency_ms: number;
}

export interface RwkvPrediction {
  timestamp_ms: number;
  predictions: Record<string, number>;
  skipped_unseen_card_ids: number[];
  mode_used: string;
  latency_ms: number;
}

export type RwkvPredictResult = RwkvPrediction;

export interface RwkvReviewResult {
  card_id: number;
  pre_review_recall_probability: number | null;
  processed_review_count: number;
  undo_depth: number;
  curve: {
    horizons_sec?: number[];
    probabilities?: number[];
    target_retention?: number;
    recommended_interval_sec?: number | null;
    recommended_interval_days?: number | null;
  } | null;
  latency_ms: number;
}

export type RwkvProcessReviewResult = RwkvReviewResult;

export interface RwkvProcessManyResult {
  ingested: number;
  pre_review_probabilities: Array<number | null>;
  processed_review_count: number;
  latency_ms: number;
}

export interface RwkvCurvePoint {
  horizon_sec: number;
  label?: string;
  prob: number;
}

export interface RwkvQueryCurveResult {
  card_id: number;
  horizons_sec: number[];
  probabilities: number[];
  intervals: Record<string, { seconds: number | null; days: number | null }>;
  latency_ms: number;
}

export interface RwkvUndoResult {
  remaining_undo_depth: number;
  processed_review_count: number;
  latency_ms: number;
}

export interface RwkvSaveCheckpointResult {
  checkpoint_path: string;
  checkpoint_bytes: number;
  curves_bytes?: number;
  latency_ms: number;
}

export interface RwkvLoadCheckpointResult {
  checkpoint_path: string;
  processed_review_count: number;
  registered_cards: number;
  cached_curves: number;
  latency_ms: number;
}

export interface RwkvPingResult {
  pong: boolean;
  gpu_predict: boolean;
}

export interface RwkvRpcResponse {
  id: number;
  ok: boolean;
  result?: Record<string, unknown>;
  error?: { type?: string; message?: string };
}

export interface PendingReq {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
  gen: number;
}
