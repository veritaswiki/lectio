/**
 * Offline-first review queue cache.
 * When the browser loses network connectivity, review ratings are durably
 * stored in browser storage and replayed automatically once connectivity returns.
 */
import type { ReviewRating } from '../../shared/types.ts';
import { CLIENT_EVENTS, dispatchClientEvent } from './clientEvents.ts';
import { readStorageJson, STORAGE_KEYS, writeStorageJson } from './storage.ts';

export interface QueuedOfflineReview {
  id: string;
  card_id: string;
  rating: ReviewRating;
  duration_ms: number;
  queued_at: number;
}

export interface DroppedOfflineReview {
  item: QueuedOfflineReview;
  status: number;
  reason: string;
}

export interface FlushOfflineReviewResult {
  synced: number;
  dropped: number;
  remaining: number;
  droppedItems: DroppedOfflineReview[];
}

function extractHttpStatus(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const status = (err as { status?: unknown }).status;
  if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) {
    return status;
  }
  return null;
}

/**
 * 判断离线复习提交失败是否属于永久性 4xx 客户端错误（如卡片已删除 404 或参数非法 400）。
 * 401/403（会话过期或未授权）、408（超时）、429（限流）以及网络异常/5xx 均属于可重试错误，保留在队列中等待重新登录或下次同步。
 */
export function isPermanentClientError(err: unknown): boolean {
  const status = extractHttpStatus(err);
  if (status === null) return false;
  return (
    status >= 400 &&
    status < 500 &&
    status !== 401 &&
    status !== 403 &&
    status !== 408 &&
    status !== 429
  );
}

function isValidQueuedReview(item: unknown): item is QueuedOfflineReview {
  if (!item || typeof item !== 'object') return false;
  const rec = item as Record<string, unknown>;
  const rating = rec.rating;
  return (
    typeof rec.id === 'string' &&
    rec.id.length > 0 &&
    typeof rec.card_id === 'string' &&
    rec.card_id.length > 0 &&
    typeof rating === 'number' &&
    Number.isInteger(rating) &&
    rating >= 1 &&
    rating <= 4 &&
    typeof rec.duration_ms === 'number' &&
    Number.isFinite(rec.duration_ms) &&
    rec.duration_ms >= 0 &&
    typeof rec.queued_at === 'number' &&
    Number.isFinite(rec.queued_at)
  );
}

export function readOfflineReviewQueue(): QueuedOfflineReview[] {
  const parsed = readStorageJson<unknown>(STORAGE_KEYS.offlineReviewQueue);
  if (!Array.isArray(parsed)) return [];
  return parsed.filter(isValidQueuedReview);
}

function writeOfflineReviewQueue(items: QueuedOfflineReview[]): void {
  if (writeStorageJson(STORAGE_KEYS.offlineReviewQueue, items)) {
    dispatchClientEvent(CLIENT_EVENTS.OFFLINE_QUEUE_CHANGED, items.length);
  }
}

export function enqueueOfflineReview(item: Omit<QueuedOfflineReview, 'id' | 'queued_at'>): QueuedOfflineReview {
  const entry: QueuedOfflineReview = {
    id: `off_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
    card_id: item.card_id,
    rating: item.rating,
    duration_ms: item.duration_ms,
    queued_at: Date.now(),
  };
  const next = [...readOfflineReviewQueue(), entry];
  writeOfflineReviewQueue(next);
  return entry;
}

export async function flushOfflineReviewQueue(
  submitFn: (item: QueuedOfflineReview) => Promise<void>,
): Promise<FlushOfflineReviewResult> {
  const queue = readOfflineReviewQueue();
  if (queue.length === 0) {
    return { synced: 0, dropped: 0, remaining: 0, droppedItems: [] };
  }

  const remaining: QueuedOfflineReview[] = [];
  const droppedItems: DroppedOfflineReview[] = [];
  let synced = 0;

  // pack3-l1-allow: await-in-loop (sequential FIFO causal review replay)
  for (let i = 0; i < queue.length; i++) {
    const item = queue[i]!;
    try {
      await submitFn(item);
      synced += 1;
    } catch (err: unknown) {
      if (isPermanentClientError(err)) {
        droppedItems.push({
          item,
          status: extractHttpStatus(err) ?? 400,
          reason: err instanceof Error ? err.message : String(err),
        });
        continue;
      }
      remaining.push(...queue.slice(i));
      break;
    }
  }

  writeOfflineReviewQueue(remaining);
  return {
    synced,
    dropped: droppedItems.length,
    remaining: remaining.length,
    droppedItems,
  };
}
