/**
 * 跨端离线优先因果事件日志同步协议（Causal Event Log + HLC）
 * 专门针对有状态神经记忆引擎（RWKV-SRS）设计：
 * - 不直接覆盖 SQLite 二进制文件，而是交换不可变追加的因果事件包
 * - 按 (hlc_ts, device_id, event_id) 全序归并并幂等去重
 * - 合并新增复习事件后，支持触发确定性状态重放以保证多端隐状态完全一致
 */

export type SyncEntityType = 'review' | 'card' | 'topic' | 'note' | 'subset';
export type SyncOp = 'append' | 'upsert' | 'delete';

export interface CausalSyncEvent {
  event_id: string;
  hlc_ts: number;
  device_id: string;
  entity_type: SyncEntityType;
  entity_id: string;
  op: SyncOp;
  payload: Record<string, unknown>;
}

export interface SyncDeltaBundle {
  protocol_version: 1;
  exported_at: number;
  source_device_id: string;
  since_hlc: number;
  latest_hlc: number;
  event_count: number;
  checksum: string;
  events: CausalSyncEvent[];
}

export interface CausalMergeResult {
  merged: CausalSyncEvent[];
  newly_added: CausalSyncEvent[];
  duplicate_count: number;
  requires_engine_replay: boolean;
  latest_hlc: number;
}

/**
 * 确定性 32-bit FNV-1a 校验和（用于验证跨端同步包完整性）
 */
export function computeBundleChecksum(events: readonly CausalSyncEvent[]): string {
  let hash = 2166136261;
  for (const ev of events) {
    const line = `${ev.event_id}|${ev.hlc_ts}|${ev.device_id}|${ev.entity_type}|${ev.entity_id}|${ev.op}`;
    for (let i = 0; i < line.length; i++) {
      hash ^= line.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function compareCausalEvents(a: CausalSyncEvent, b: CausalSyncEvent): number {
  if (a.hlc_ts !== b.hlc_ts) return a.hlc_ts - b.hlc_ts;
  if (a.device_id !== b.device_id) return a.device_id.localeCompare(b.device_id);
  return a.event_id.localeCompare(b.event_id);
}

export function buildSyncDeltaBundle(
  sourceDeviceId: string,
  events: readonly CausalSyncEvent[],
  sinceHlc = 0,
): SyncDeltaBundle {
  const filtered = events
    .filter((ev) => ev.hlc_ts > sinceHlc)
    .slice()
    .sort(compareCausalEvents);
  const latestHlc = filtered.length > 0 ? filtered[filtered.length - 1]!.hlc_ts : sinceHlc;

  return {
    protocol_version: 1,
    exported_at: Date.now(),
    source_device_id: sourceDeviceId,
    since_hlc: sinceHlc,
    latest_hlc: latestHlc,
    event_count: filtered.length,
    checksum: computeBundleChecksum(filtered),
    events: filtered,
  };
}

/**
 * 幂等归并本地与远端因果事件流，检测是否需要重放 RWKV 记忆状态。
 */
export function mergeCausalEvents(
  localEvents: readonly CausalSyncEvent[],
  incomingEvents: readonly CausalSyncEvent[],
): CausalMergeResult {
  const seen = new Map<string, CausalSyncEvent>();
  for (const ev of localEvents) {
    seen.set(ev.event_id, ev);
  }

  const newlyAdded: CausalSyncEvent[] = [];
  let duplicateCount = 0;
  let requiresReplay = false;

  for (const ev of incomingEvents) {
    if (!ev.event_id || !Number.isFinite(ev.hlc_ts)) continue;
    if (seen.has(ev.event_id)) {
      duplicateCount += 1;
      continue;
    }
    seen.set(ev.event_id, ev);
    newlyAdded.push(ev);
    if (ev.entity_type === 'review' || (ev.entity_type === 'card' && ev.op === 'delete')) {
      requiresReplay = true;
    }
  }

  const merged = Array.from(seen.values()).sort(compareCausalEvents);
  const latestHlc = merged.length > 0 ? merged[merged.length - 1]!.hlc_ts : 0;

  return {
    merged,
    newly_added: newlyAdded.sort(compareCausalEvents),
    duplicate_count: duplicateCount,
    requires_engine_replay: requiresReplay,
    latest_hlc: latestHlc,
  };
}
