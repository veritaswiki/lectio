/**
 * Lectio Local-First Browser Store (IndexedDB + OPFS Snapshot + In-Memory Fallback)
 *
 * Persists workspace entity snapshots (`topics`, `cards`, `notes`, `whiteboards`,
 * `outliner_blocks`) and an offline mutation outbox with deterministic fallback
 * when `indexedDB` is unavailable (Node tests or restricted private mode).
 */
import type { SyncEntityType, SyncOp } from '../../shared/causalSync.ts';
import type { AtomicNote, Card, Topic, WorkspaceSnapshot } from '../../shared/types.ts';

export interface LocalWorkspaceSnapshot {
  version: 1;
  saved_at: number;
  topics: unknown[];
  cards: unknown[];
  notes: unknown[];
  whiteboards: unknown[];
  outliner_blocks: unknown[];
}

export interface OfflineMutationEntry {
  id: string;
  entity_type: SyncEntityType;
  entity_id: string;
  op: SyncOp;
  payload: Record<string, unknown>;
  hlc_ts: number;
  hlc_logical?: number;
  created_at: number;
  attempts: number;
}

export interface EnqueueMutationInput {
  id?: string;
  entity_type: SyncEntityType;
  entity_id: string;
  op: SyncOp;
  payload: Record<string, unknown>;
  hlc_ts: number;
  hlc_logical?: number;
  created_at?: number;
}

export interface OpfsExportResult {
  ok: boolean;
  bytes: number;
  reason?: string;
}

const DB_NAME = 'lectio_local_vault_v1';
const DB_VERSION = 1;
const STORE_SNAPSHOTS = 'snapshots';
const STORE_MUTATIONS = 'mutations';
const SNAPSHOT_KEY = 'workspace_v1';
const SAFE_OPFS_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

interface VaultStorageAdapter {
  kind: 'indexeddb' | 'memory';
  putSnapshot(snapshot: LocalWorkspaceSnapshot): Promise<void>;
  getSnapshot(): Promise<LocalWorkspaceSnapshot | null>;
  putMutation(entry: OfflineMutationEntry): Promise<void>;
  listMutations(): Promise<OfflineMutationEntry[]>;
  deleteMutation(id: string): Promise<boolean>;
  clear(): Promise<void>;
}

function deepClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function sortMutations(entries: OfflineMutationEntry[]): OfflineMutationEntry[] {
  return entries.slice().sort((a, b) => {
    if (a.hlc_ts !== b.hlc_ts) return a.hlc_ts - b.hlc_ts;
    const al = a.hlc_logical ?? 0;
    const bl = b.hlc_logical ?? 0;
    if (al !== bl) return al - bl;
    if (a.created_at !== b.created_at) return a.created_at - b.created_at;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

function createMemoryAdapter(): VaultStorageAdapter {
  let snapshot: LocalWorkspaceSnapshot | null = null;
  const mutations = new Map<string, OfflineMutationEntry>();

  return {
    kind: 'memory',
    async putSnapshot(next) {
      snapshot = deepClone(next);
    },
    async getSnapshot() {
      return snapshot ? deepClone(snapshot) : null;
    },
    async putMutation(entry) {
      mutations.set(entry.id, deepClone(entry));
    },
    async listMutations() {
      return sortMutations(Array.from(mutations.values()).map((m) => deepClone(m)));
    },
    async deleteMutation(id) {
      return mutations.delete(id);
    },
    async clear() {
      snapshot = null;
      mutations.clear();
    },
  };
}

function openVaultDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_SNAPSHOTS)) {
        db.createObjectStore(STORE_SNAPSHOTS);
      }
      if (!db.objectStoreNames.contains(STORE_MUTATIONS)) {
        db.createObjectStore(STORE_MUTATIONS, { keyPath: 'id' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Failed to open IndexedDB'));
  });
}

function runIdbRequest<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('IndexedDB request failed'));
  });
}

function createIndexedDbAdapter(): VaultStorageAdapter {
  let dbPromise: Promise<IDBDatabase> | null = null;
  const getDb = () => {
    if (!dbPromise) {
      const pending: Promise<IDBDatabase> = openVaultDb().then(
        (db) => {
          db.onclose = () => {
            if (dbPromise === pending) dbPromise = null;
          };
          db.onversionchange = () => {
            if (dbPromise === pending) dbPromise = null;
            db.close();
          };
          return db;
        },
        (err: unknown) => {
          if (dbPromise === pending) dbPromise = null;
          throw err;
        },
      );
      dbPromise = pending;
    }
    return dbPromise;
  };

  return {
    kind: 'indexeddb',
    async putSnapshot(next) {
      const db = await getDb();
      const tx = db.transaction(STORE_SNAPSHOTS, 'readwrite');
      await runIdbRequest(tx.objectStore(STORE_SNAPSHOTS).put(next, SNAPSHOT_KEY));
    },
    async getSnapshot() {
      const db = await getDb();
      const tx = db.transaction(STORE_SNAPSHOTS, 'readonly');
      const result = await runIdbRequest(tx.objectStore(STORE_SNAPSHOTS).get(SNAPSHOT_KEY));
      return (result as LocalWorkspaceSnapshot | undefined) ?? null;
    },
    async putMutation(entry) {
      const db = await getDb();
      const tx = db.transaction(STORE_MUTATIONS, 'readwrite');
      await runIdbRequest(tx.objectStore(STORE_MUTATIONS).put(entry));
    },
    async listMutations() {
      const db = await getDb();
      const tx = db.transaction(STORE_MUTATIONS, 'readonly');
      const rows = (await runIdbRequest(tx.objectStore(STORE_MUTATIONS).getAll())) as OfflineMutationEntry[];
      return sortMutations(rows);
    },
    async deleteMutation(id) {
      const db = await getDb();
      const tx = db.transaction(STORE_MUTATIONS, 'readwrite');
      const store = tx.objectStore(STORE_MUTATIONS);
      const existing = await runIdbRequest(store.get(id));
      if (!existing) return false;
      await runIdbRequest(store.delete(id));
      return true;
    },
    async clear() {
      const db = await getDb();
      const tx = db.transaction([STORE_SNAPSHOTS, STORE_MUTATIONS], 'readwrite');
      await Promise.all([
        runIdbRequest(tx.objectStore(STORE_SNAPSHOTS).clear()),
        runIdbRequest(tx.objectStore(STORE_MUTATIONS).clear()),
      ]);
    },
  };
}

const memoryFallback = createMemoryAdapter();
let activeAdapter: VaultStorageAdapter | null = null;
let mutationSeq = 0;

function hasIndexedDb(): boolean {
  return typeof indexedDB !== 'undefined' && indexedDB !== null && typeof indexedDB.open === 'function';
}

function getAdapter(): VaultStorageAdapter {
  if (activeAdapter) return activeAdapter;
  activeAdapter = hasIndexedDb() ? createIndexedDbAdapter() : memoryFallback;
  return activeAdapter;
}

async function withFallback<T>(op: (adapter: VaultStorageAdapter) => Promise<T>): Promise<T> {
  const adapter = getAdapter();
  try {
    return await op(adapter);
  } catch {
    if (adapter.kind === 'indexeddb') {
      activeAdapter = memoryFallback;
      return op(memoryFallback);
    }
    throw new Error('Local vault storage operation failed');
  }
}

export function getLocalVaultBackend(): 'indexeddb' | 'memory' {
  return getAdapter().kind;
}

export async function saveWorkspaceSnapshot(
  input: Omit<LocalWorkspaceSnapshot, 'version' | 'saved_at'> & { saved_at?: number },
): Promise<LocalWorkspaceSnapshot> {
  const snapshot: LocalWorkspaceSnapshot = {
    version: 1,
    saved_at: typeof input.saved_at === 'number' && Number.isFinite(input.saved_at) ? input.saved_at : Date.now(),
    topics: Array.isArray(input.topics) ? input.topics : [],
    cards: Array.isArray(input.cards) ? input.cards : [],
    notes: Array.isArray(input.notes) ? input.notes : [],
    whiteboards: Array.isArray(input.whiteboards) ? input.whiteboards : [],
    outliner_blocks: Array.isArray(input.outliner_blocks) ? input.outliner_blocks : [],
  };
  await withFallback((adapter) => adapter.putSnapshot(snapshot));
  return snapshot;
}

export async function loadWorkspaceSnapshot(): Promise<LocalWorkspaceSnapshot | null> {
  return withFallback((adapter) => adapter.getSnapshot());
}

function isEntityRecord(value: unknown): value is Record<string, unknown> & { id: string } {
  return Boolean(
    value &&
      typeof value === 'object' &&
      typeof (value as { id?: unknown }).id === 'string' &&
      (value as { id: string }).id.length > 0,
  );
}

export async function persistWorkspaceSnapshotFromLive(snap: WorkspaceSnapshot): Promise<void> {
  const existing = snap.cards_loaded === false ? await loadWorkspaceSnapshot().catch(() => null) : null;
  await saveWorkspaceSnapshot({
    topics: snap.topics,
    cards: snap.cards_loaded === false && existing ? existing.cards : snap.cards,
    notes: snap.notes,
    whiteboards: existing?.whiteboards ?? [],
    outliner_blocks: existing?.outliner_blocks ?? [],
  });
}

export function buildFallbackWorkspaceSnapshot(
  cached: LocalWorkspaceSnapshot | null | undefined,
): WorkspaceSnapshot | null {
  if (!cached || typeof cached !== 'object' || cached.version !== 1) return null;
  if (!Array.isArray(cached.topics) || !Array.isArray(cached.cards) || !Array.isArray(cached.notes)) {
    return null;
  }
  const topics = cached.topics.filter(isEntityRecord) as unknown as Topic[];
  const cards = cached.cards.filter(isEntityRecord) as unknown as Card[];
  const notes = cached.notes.filter(isEntityRecord) as unknown as AtomicNote[];
  if (topics.length === 0 && cards.length === 0 && notes.length === 0) return null;

  const savedAt = typeof cached.saved_at === 'number' && Number.isFinite(cached.saved_at)
    ? cached.saved_at
    : Date.now();
  const readingQueue = topics.filter(
    (t) => !t.is_folder && t.status !== 'archived' && t.status !== 'done',
  );

  return {
    engine: {
      active_mode: 'fsrs-6',
      requested_mode: 'fsrs-6',
      effective_mode: 'fsrs-6',
      degraded: true,
      degraded_reason: 'offline-local-vault',
      worker_alive: false,
      model_name: 'FSRS-6 (Offline Cache)',
      model_version: 'fsrs',
      parameter_count: 0,
      supports_curves: false,
      gpu_predict_available: false,
      state_precision: 'fp32',
      registered_cards: cards.length,
      processed_review_count: 0,
      undo_depth: 0,
      last_latency_ms: 0,
      data_dir: '',
      db_path: '',
      mirror_dir: '',
      mirror_file_count: 0,
      available_models: [],
    },
    telemetry: {
      today_dwell_ms: 0,
      today_topics_advanced: 0,
      today_extracts_created: 0,
      today_cards_created: 0,
      today_reviews_completed: 0,
      due_topics_count: readingQueue.length,
      total_topics_count: topics.length,
      total_extracts_count: 0,
      total_cards_count: cards.length,
      cards_from_reading_ratio: 0,
      daily_reading_budget: 20,
      target_retention: 0.9,
      read_font_size: 17,
      read_leading: 1.85,
      ui_font_scale: 1,
      read_font_family: 'serif',
      read_font_custom_family: '',
      active_hook_topic_id: null,
      trash_count: 0,
      undo_available: 0,
      redo_available: 0,
      last_undo_label: null,
      last_redo_label: null,
    },
    topics,
    reading_queue: readingQueue,
    extracts: [],
    cards,
    cards_loaded: cards.length > 0,
    stream: {
      query_timestamp_ms: savedAt,
      horizon_offset_sec: 0,
      target_retention: 0.9,
      include_unseen: true,
      urgent_cards: [],
      unseen_cards: [],
      stable_cards: [],
      stream_queue: [],
      urgent_count: 0,
      unseen_count: 0,
      stable_count: 0,
      engine_latency_ms: 0,
    },
    notes,
    external_folders: [],
  };
}

export async function enqueueMutation(input: EnqueueMutationInput): Promise<OfflineMutationEntry> {
  mutationSeq += 1;
  const createdAt =
    typeof input.created_at === 'number' && Number.isFinite(input.created_at) ? input.created_at : Date.now();
  const entry: OfflineMutationEntry = {
    id: input.id && input.id.trim() ? input.id.trim() : `mut_${createdAt}_${mutationSeq}`,
    entity_type: input.entity_type,
    entity_id: input.entity_id,
    op: input.op,
    payload: deepClone(input.payload ?? {}),
    hlc_ts: input.hlc_ts,
    ...(input.hlc_logical !== undefined ? { hlc_logical: input.hlc_logical } : {}),
    created_at: createdAt,
    attempts: 0,
  };
  await withFallback((adapter) => adapter.putMutation(entry));
  return entry;
}

export async function listPendingMutations(): Promise<OfflineMutationEntry[]> {
  return withFallback((adapter) => adapter.listMutations());
}

export async function ackMutation(id: string): Promise<boolean> {
  if (!id || !id.trim()) return false;
  return withFallback((adapter) => adapter.deleteMutation(id.trim()));
}

export async function clearLocalVault(): Promise<void> {
  mutationSeq = 0;
  await withFallback((adapter) => adapter.clear());
}

interface OpfsWritableStream {
  write(data: string): Promise<void>;
  close(): Promise<void>;
}

interface OpfsFileHandle {
  createWritable(): Promise<OpfsWritableStream>;
  getFile(): Promise<{ text(): Promise<string> }>;
}

interface OpfsDirectoryHandle {
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandle>;
}

function getOpfsDirectoryFn(): (() => Promise<OpfsDirectoryHandle>) | null {
  if (typeof navigator === 'undefined') return null;
  const storage = navigator.storage as { getDirectory?: () => Promise<OpfsDirectoryHandle> } | undefined;
  return typeof storage?.getDirectory === 'function' ? () => storage.getDirectory!() : null;
}

function isSafeOpfsFilename(filename: string): boolean {
  return SAFE_OPFS_NAME_RE.test(filename) && !filename.includes('..');
}

export async function exportSnapshotToOpfs(
  snapshot: LocalWorkspaceSnapshot,
  filename = 'lectio-snapshot.json',
): Promise<OpfsExportResult> {
  if (!isSafeOpfsFilename(filename)) {
    return { ok: false, bytes: 0, reason: 'Invalid OPFS snapshot filename' };
  }
  const getDir = getOpfsDirectoryFn();
  if (!getDir) {
    return { ok: false, bytes: 0, reason: 'OPFS unavailable in current runtime' };
  }
  try {
    const root = await getDir();
    const handle = await root.getFileHandle(filename, { create: true });
    const writable = await handle.createWritable();
    const encoded = JSON.stringify(snapshot);
    await writable.write(encoded);
    await writable.close();
    return { ok: true, bytes: encoded.length };
  } catch (err: unknown) {
    return { ok: false, bytes: 0, reason: err instanceof Error ? err.message : 'OPFS write failed' };
  }
}

export async function readSnapshotFromOpfs(
  filename = 'lectio-snapshot.json',
): Promise<LocalWorkspaceSnapshot | null> {
  if (!isSafeOpfsFilename(filename)) return null;
  const getDir = getOpfsDirectoryFn();
  if (!getDir) return null;
  try {
    const root = await getDir();
    const handle = await root.getFileHandle(filename, { create: false });
    const file = await handle.getFile();
    const parsed = JSON.parse(await file.text()) as Partial<LocalWorkspaceSnapshot>;
    if (parsed.version !== 1 || !Array.isArray(parsed.topics)) return null;
    return parsed as LocalWorkspaceSnapshot;
  } catch {
    return null;
  }
}
