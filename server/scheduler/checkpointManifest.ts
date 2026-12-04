import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { CheckpointDbStateRow } from '../db/rows.ts';
import { MODEL_CATALOG, type CheckpointManifest, type RwkvCardMeta, type SchedulerMode } from './types.ts';

const CHECKPOINT_FORMAT = 2;

export interface CheckpointDbMeta extends CheckpointDbStateRow {
  card_fingerprint: string;
}

/**
 * 计算已排序数字 card_id 目录的确定性指纹，防止同数量换卡时误用过期 checkpoint。
 */
export function computeCardFingerprint(cards: readonly RwkvCardMeta[]): string {
  const sortedIds = cards.map((c) => c.card_id).sort((a, b) => a - b);
  const hash = crypto.createHash('sha256');
  for (const id of sortedIds) {
    hash.update(`${id},`);
  }
  return hash.digest('hex').slice(0, 16);
}

export function checkpointBinPath(checkpointDir: string, mode: SchedulerMode): string {
  return path.join(checkpointDir, `state-${mode}.bin`);
}

export function checkpointManifestPath(checkpointDir: string, mode: SchedulerMode): string {
  return path.join(checkpointDir, `state-${mode}.manifest.json`);
}

export function readCheckpointDbMeta(
  db: DatabaseSync,
  cards: readonly RwkvCardMeta[],
): CheckpointDbMeta {
  const row = db
    .prepare(
      `SELECT
         (SELECT COALESCE(MAX(id), 0) FROM review_log) AS review_seq,
         (SELECT COUNT(*) FROM review_log) AS review_count,
         (SELECT COUNT(*) FROM cards) AS card_count,
         (SELECT COALESCE(MAX(created_at), 0) FROM cards) AS card_max_created_at`,
    )
    .get() as CheckpointDbStateRow | undefined;
  return {
    review_seq: Number(row?.review_seq || 0),
    review_count: Number(row?.review_count || 0),
    card_count: Number(row?.card_count || 0),
    card_max_created_at: Number(row?.card_max_created_at || 0),
    card_fingerprint: computeCardFingerprint(cards),
  };
}

export function checkpointModelFingerprint(
  modelPathForMode: (mode: Exclude<SchedulerMode, 'fsrs-6'>) => string,
  mode: Exclude<SchedulerMode, 'fsrs-6'>,
): { file: string; path: string; size: number; mtime_ms: number } | null {
  try {
    const modelPath = modelPathForMode(mode);
    const st = fs.statSync(modelPath);
    return {
      file: MODEL_CATALOG[mode].relPath,
      path: modelPath,
      size: st.size,
      mtime_ms: Math.round(st.mtimeMs),
    };
  } catch {
    return null;
  }
}

export function writeCheckpointManifest(
  checkpointDir: string,
  db: DatabaseSync,
  mode: Exclude<SchedulerMode, 'fsrs-6'>,
  cards: readonly RwkvCardMeta[],
  modelPathForMode: (mode: Exclude<SchedulerMode, 'fsrs-6'>) => string,
): void {
  const fp = checkpointModelFingerprint(modelPathForMode, mode);
  if (!fp) return;
  const meta = readCheckpointDbMeta(db, cards);
  const manifest: CheckpointManifest = {
    format: CHECKPOINT_FORMAT,
    mode,
    model_file: fp.file,
    model_path: fp.path,
    model_size: fp.size,
    model_mtime_ms: fp.mtime_ms,
    ...meta,
    saved_at: Date.now(),
  };
  fs.mkdirSync(checkpointDir, { recursive: true });
  const target = checkpointManifestPath(checkpointDir, mode);
  const tmp = `${target}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(manifest), 'utf8');
  fs.renameSync(tmp, target);
}

export function readCheckpointManifest(
  checkpointDir: string,
  mode: Exclude<SchedulerMode, 'fsrs-6'>,
): CheckpointManifest | null {
  try {
    const raw = fs.readFileSync(checkpointManifestPath(checkpointDir, mode), 'utf8');
    const parsed = JSON.parse(raw) as CheckpointManifest;
    if (parsed.format !== CHECKPOINT_FORMAT || parsed.mode !== mode) return null;
    if (typeof parsed.card_fingerprint !== 'string' || !parsed.card_fingerprint) return null;
    return parsed;
  } catch {
    return null;
  }
}

export function validateCheckpointForRestore(
  checkpointDir: string,
  db: DatabaseSync,
  mode: Exclude<SchedulerMode, 'fsrs-6'>,
  cards: readonly RwkvCardMeta[],
  modelPathForMode: (mode: Exclude<SchedulerMode, 'fsrs-6'>) => string,
): { manifest: CheckpointManifest; ckptPath: string } | null {
  const manifest = readCheckpointManifest(checkpointDir, mode);
  if (!manifest) return null;

  const current = readCheckpointDbMeta(db, cards);
  if (
    manifest.review_seq > current.review_seq ||
    manifest.review_count > current.review_count ||
    manifest.card_count !== current.card_count ||
    manifest.card_max_created_at !== current.card_max_created_at ||
    manifest.card_fingerprint !== current.card_fingerprint
  ) {
    return null;
  }

  const fp = checkpointModelFingerprint(modelPathForMode, mode);
  if (
    !fp ||
    manifest.model_file !== fp.file ||
    manifest.model_size !== fp.size ||
    manifest.model_mtime_ms !== fp.mtime_ms
  ) {
    return null;
  }

  const ckptPath = checkpointBinPath(checkpointDir, mode);
  if (!fs.existsSync(ckptPath) || !fs.existsSync(`${ckptPath}.sidecar.json`)) {
    return null;
  }

  return { manifest, ckptPath };
}
