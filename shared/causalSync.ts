export const SYNC_ENTITY_TYPES = [
  'review',
  'card',
  'topic',
  'note',
  'subset',
  'block',
  'whiteboard',
  'tag',
] as const;

export const SYNC_OPS = ['append', 'upsert', 'delete'] as const;

export type SyncEntityType = (typeof SYNC_ENTITY_TYPES)[number];
export type SyncOp = (typeof SYNC_OPS)[number];

const SYNC_ENTITY_TYPE_SET = new Set<string>(SYNC_ENTITY_TYPES);
const SYNC_OP_SET = new Set<string>(SYNC_OPS);

export function isSyncEntityType(value: unknown): value is SyncEntityType {
  return typeof value === 'string' && SYNC_ENTITY_TYPE_SET.has(value);
}

export function isSyncOp(value: unknown): value is SyncOp {
  return typeof value === 'string' && SYNC_OP_SET.has(value);
}

export function isValidCausalSyncEvent(value: unknown): value is CausalSyncEvent {
  if (typeof value !== 'object' || value === null) return false;
  const ev = value as Record<string, unknown>;
  return (
    typeof ev.event_id === 'string' &&
    ev.event_id.trim().length > 0 &&
    typeof ev.hlc_ts === 'number' &&
    Number.isFinite(ev.hlc_ts) &&
    ev.hlc_ts >= 0 &&
    typeof ev.device_id === 'string' &&
    ev.device_id.trim().length > 0 &&
    isSyncEntityType(ev.entity_type) &&
    typeof ev.entity_id === 'string' &&
    ev.entity_id.trim().length > 0 &&
    isSyncOp(ev.op)
  );
}

export const HLC_MAX_DRIFT_MS = 60_000;
export const HLC_MAX_LOGICAL = 0xffff;

export interface HlcTimestamp {
  wallMs: number;
  logical: number;
  deviceId: string;
}

const HLC_ENCODED_RE = /^(\d{15}):([0-9a-f]{4}):([^\s:][^\r\n]*)$/;

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeWallMs(wallMs: number): number {
  if (!Number.isFinite(wallMs)) return 0;
  return Math.max(0, Math.floor(wallMs));
}

function normalizeLogical(logical: number): number {
  if (!Number.isFinite(logical)) return 0;
  return Math.max(0, Math.min(HLC_MAX_LOGICAL, Math.floor(logical)));
}

export function hlcCreate(deviceId: string, wallMs = Date.now(), logical = 0): HlcTimestamp {
  return {
    wallMs: normalizeWallMs(wallMs),
    logical: normalizeLogical(logical),
    deviceId: deviceId.trim() || 'unknown',
  };
}

export function hlcTick(
  current: HlcTimestamp,
  physicalNowMs = Date.now(),
  maxDriftMs = HLC_MAX_DRIFT_MS,
): HlcTimestamp {
  const now = normalizeWallMs(physicalNowMs);
  const driftBound = Math.max(0, Math.floor(Number.isFinite(maxDriftMs) ? maxDriftMs : HLC_MAX_DRIFT_MS));
  const curWall = normalizeWallMs(current.wallMs);
  const curLogical = normalizeLogical(current.logical);

  if (now > curWall) {
    return {
      wallMs: now,
      logical: 0,
      deviceId: current.deviceId,
    };
  }

  const boundedWall = curWall - now > driftBound ? curWall : curWall;
  if (curLogical >= HLC_MAX_LOGICAL) {
    return {
      wallMs: boundedWall + 1,
      logical: 0,
      deviceId: current.deviceId,
    };
  }
  return {
    wallMs: boundedWall,
    logical: curLogical + 1,
    deviceId: current.deviceId,
  };
}

export function hlcReceive(
  local: HlcTimestamp,
  remote: HlcTimestamp,
  physicalNowMs = Date.now(),
  maxDriftMs = HLC_MAX_DRIFT_MS,
): HlcTimestamp {
  const now = normalizeWallMs(physicalNowMs);
  const driftBound = Math.max(0, Math.floor(Number.isFinite(maxDriftMs) ? maxDriftMs : HLC_MAX_DRIFT_MS));
  const localWall = normalizeWallMs(local.wallMs);
  const localLogical = normalizeLogical(local.logical);
  const remoteWall = Math.min(normalizeWallMs(remote.wallMs), now + driftBound);
  const remoteLogical = normalizeLogical(remote.logical);

  let nextWall = Math.max(localWall, remoteWall, now);
  let nextLogical = 0;

  if (nextWall === localWall && nextWall === remoteWall) {
    nextLogical = Math.max(localLogical, remoteLogical) + 1;
  } else if (nextWall === localWall) {
    nextLogical = localLogical + 1;
  } else if (nextWall === remoteWall) {
    nextLogical = remoteLogical + 1;
  } else {
    nextLogical = 0;
  }

  if (nextLogical > HLC_MAX_LOGICAL) {
    nextWall += 1;
    nextLogical = 0;
  }

  return {
    wallMs: nextWall,
    logical: nextLogical,
    deviceId: local.deviceId,
  };
}

export function hlcCompare(a: HlcTimestamp, b: HlcTimestamp): number {
  if (a.wallMs !== b.wallMs) return a.wallMs - b.wallMs;
  if (a.logical !== b.logical) return a.logical - b.logical;
  return compareStrings(a.deviceId, b.deviceId);
}

export function hlcEncode(ts: HlcTimestamp): string {
  const wall = String(normalizeWallMs(ts.wallMs)).padStart(15, '0');
  const logical = normalizeLogical(ts.logical).toString(16).padStart(4, '0');
  const device = ts.deviceId.trim() || 'unknown';
  return `${wall}:${logical}:${device}`;
}

export function hlcDecode(encoded: string): HlcTimestamp | null {
  if (typeof encoded !== 'string') return null;
  const match = HLC_ENCODED_RE.exec(encoded);
  if (!match) return null;
  const wallMs = Number.parseInt(match[1]!, 10);
  const logical = Number.parseInt(match[2]!, 16);
  const deviceId = match[3]!.trim();
  if (!Number.isSafeInteger(wallMs) || !Number.isInteger(logical) || !deviceId) return null;
  return { wallMs, logical, deviceId };
}

export interface CausalSyncEvent {
  event_id: string;
  hlc_ts: number;
  hlc_logical?: number;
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

export interface MaterializedEntityRecord {
  entity_type: SyncEntityType;
  entity_id: string;
  deleted: boolean;
  payload: Record<string, unknown>;
  appended: Record<string, unknown>[];
  last_event_id: string;
  last_hlc_ts: number;
  last_hlc_logical: number;
  last_device_id: string;
  event_count: number;
}

export interface MaterializedCausalState {
  entities: Record<string, MaterializedEntityRecord>;
  by_type: Record<SyncEntityType, Record<string, MaterializedEntityRecord>>;
  latest_hlc: number;
  event_count: number;
}

export function computeBundleChecksum(events: readonly CausalSyncEvent[]): string {
  let hash = 2166136261;
  for (const ev of events) {
    const line = `${ev.event_id}|${ev.hlc_ts}|${ev.device_id}|${ev.entity_type}|${ev.entity_id}|${ev.op}`;
    for (let i = 0; i < line.length; i += 1) {
      hash ^= line.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

export function verifyBundleChecksum(
  bundle: Pick<SyncDeltaBundle, 'events' | 'checksum'>,
): boolean {
  if (!bundle || typeof bundle.checksum !== 'string' || !Array.isArray(bundle.events)) {
    return false;
  }
  const expected = bundle.checksum.trim();
  if (!expected) return false;
  for (const ev of bundle.events) {
    if (!isValidCausalSyncEvent(ev)) return false;
  }
  return expected === computeBundleChecksum(bundle.events);
}

export function compareCausalEvents(a: CausalSyncEvent, b: CausalSyncEvent): number {
  if (a.hlc_ts !== b.hlc_ts) return a.hlc_ts - b.hlc_ts;
  const aLog = normalizeLogical(a.hlc_logical ?? 0);
  const bLog = normalizeLogical(b.hlc_logical ?? 0);
  if (aLog !== bLog) return aLog - bLog;
  const devCmp = compareStrings(a.device_id, b.device_id);
  if (devCmp !== 0) return devCmp;
  return compareStrings(a.event_id, b.event_id);
}

export function buildSyncDeltaBundle(
  sourceDeviceId: string,
  events: readonly CausalSyncEvent[],
  sinceHlc = 0,
): SyncDeltaBundle {
  const filtered = events
    .filter((ev) => isValidCausalSyncEvent(ev) && ev.hlc_ts > sinceHlc)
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

export function mergeCausalEvents(
  localEvents: readonly CausalSyncEvent[],
  incomingEvents: readonly CausalSyncEvent[],
): CausalMergeResult {
  const seen = new Map<string, CausalSyncEvent>();
  for (const ev of localEvents) {
    if (!isValidCausalSyncEvent(ev)) continue;
    seen.set(ev.event_id, ev);
  }

  const newlyAdded: CausalSyncEvent[] = [];
  let duplicateCount = 0;
  let requiresReplay = false;

  for (const ev of incomingEvents) {
    if (!isValidCausalSyncEvent(ev)) continue;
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

export function materializeCausalEntities(
  events: readonly CausalSyncEvent[],
): MaterializedCausalState {
  const deduped = new Map<string, CausalSyncEvent>();
  for (const ev of events) {
    if (!isValidCausalSyncEvent(ev)) continue;
    if (!deduped.has(ev.event_id)) {
      deduped.set(ev.event_id, ev);
    }
  }

  const ordered = Array.from(deduped.values()).sort(compareCausalEvents);
  const entities: Record<string, MaterializedEntityRecord> = {};
  const byType: Record<SyncEntityType, Record<string, MaterializedEntityRecord>> = {
    review: {},
    card: {},
    topic: {},
    note: {},
    subset: {},
    block: {},
    whiteboard: {},
    tag: {},
  };

  let latestHlc = 0;
  for (const ev of ordered) {
    if (ev.hlc_ts > latestHlc) latestHlc = ev.hlc_ts;
    const key = `${ev.entity_type}:${ev.entity_id}`;
    const existing = entities[key];
    const logical = normalizeLogical(ev.hlc_logical ?? 0);
    const evPayload = ev.payload && typeof ev.payload === 'object' ? { ...ev.payload } : {};

    let next: MaterializedEntityRecord;
    if (ev.op === 'delete') {
      next = {
        entity_type: ev.entity_type,
        entity_id: ev.entity_id,
        deleted: true,
        payload: {},
        appended: existing ? [...existing.appended] : [],
        last_event_id: ev.event_id,
        last_hlc_ts: ev.hlc_ts,
        last_hlc_logical: logical,
        last_device_id: ev.device_id,
        event_count: (existing?.event_count ?? 0) + 1,
      };
    } else if (ev.op === 'append') {
      next = {
        entity_type: ev.entity_type,
        entity_id: ev.entity_id,
        deleted: false,
        payload: existing && !existing.deleted ? { ...existing.payload, ...evPayload } : evPayload,
        appended: existing ? [...existing.appended, evPayload] : [evPayload],
        last_event_id: ev.event_id,
        last_hlc_ts: ev.hlc_ts,
        last_hlc_logical: logical,
        last_device_id: ev.device_id,
        event_count: (existing?.event_count ?? 0) + 1,
      };
    } else {
      next = {
        entity_type: ev.entity_type,
        entity_id: ev.entity_id,
        deleted: false,
        payload: existing && !existing.deleted ? { ...existing.payload, ...evPayload } : evPayload,
        appended: existing ? [...existing.appended] : [],
        last_event_id: ev.event_id,
        last_hlc_ts: ev.hlc_ts,
        last_hlc_logical: logical,
        last_device_id: ev.device_id,
        event_count: (existing?.event_count ?? 0) + 1,
      };
    }

    entities[key] = next;
    byType[ev.entity_type][ev.entity_id] = next;
  }

  return {
    entities,
    by_type: byType,
    latest_hlc: latestHlc,
    event_count: ordered.length,
  };
}
