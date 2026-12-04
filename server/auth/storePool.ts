import type { RwkvPolicy } from '../../shared/types.ts';
import { getStorePoolIdleMs, getStorePoolMaxActive } from '../config.ts';
import { SymbioteStore } from '../store.ts';
import { isRwkvAllowedForUser, type AuthStore, type AuthUserRecord } from './authStore.ts';

interface PoolEntry {
  userId: string;
  dataDir: string;
  allowRwkv: boolean;
  store: SymbioteStore;
  lastAccessAt: number;
}

export interface StorePoolOptions {
  authStore: AuthStore;
  rwkvPolicy: RwkvPolicy;
  maxActive?: number;
  idleMs?: number;
  sweepIntervalMs?: number;
}

/**
 * 多用户物理隔离工作区连接池（每用户独立 `<rootDir>/users/<id>/` SymbioteStore + 有界 LRU 回收）。
 * 防止多用户并发下打开过多 SQLite 句柄或长驻闲置实例占用内存。
 */
export class StorePool {
  private readonly authStore: AuthStore;
  private readonly rwkvPolicy: RwkvPolicy;
  private readonly maxActive: number;
  private readonly idleMs: number;
  private readonly entries = new Map<string, PoolEntry>();
  private readonly pending = new Map<string, Promise<SymbioteStore>>();
  private sweepTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(options: StorePoolOptions) {
    this.authStore = options.authStore;
    this.rwkvPolicy = options.rwkvPolicy;
    this.maxActive = Math.max(1, options.maxActive ?? getStorePoolMaxActive());
    this.idleMs = Math.max(1_000, options.idleMs ?? getStorePoolIdleMs());

    const intervalMs = options.sweepIntervalMs ?? Math.min(60_000, Math.max(5_000, Math.floor(this.idleMs / 2)));
    this.sweepTimer = setInterval(() => {
      void this.evictIdle();
    }, intervalMs);
    this.sweepTimer.unref();
  }

  get activeCount(): number {
    return this.entries.size;
  }

  has(userId: string): boolean {
    return this.entries.has(userId);
  }

  async getForUser(user: AuthUserRecord): Promise<SymbioteStore> {
    if (this.closed) {
      throw new Error('StorePool is already closed');
    }

    const allowRwkv = isRwkvAllowedForUser(user, this.rwkvPolicy);
    const existing = this.entries.get(user.id);
    if (existing && existing.allowRwkv === allowRwkv) {
      existing.lastAccessAt = Date.now();
      // Refresh LRU insertion order
      this.entries.delete(user.id);
      this.entries.set(user.id, existing);
      return existing.store;
    }

    if (existing && existing.allowRwkv !== allowRwkv) {
      this.entries.delete(user.id);
      await existing.store.close().catch(() => {});
    }

    const inflight = this.pending.get(user.id);
    if (inflight) {
      return inflight;
    }

    const dataDir = this.authStore.resolveUserDataDir(user);
    const initPromise = (async () => {
      const store = new SymbioteStore(dataDir, { allowRwkv });
      try {
        await store.init();
      } catch (err) {
        await store.close().catch(() => {});
        throw err;
      }

      if (this.closed) {
        await store.close().catch(() => {});
        throw new Error('StorePool closed during store initialization');
      }

      this.entries.set(user.id, {
        userId: user.id,
        dataDir,
        allowRwkv,
        store,
        lastAccessAt: Date.now(),
      });
      await this.evictOverflow(user.id);
      return store;
    })().finally(() => {
      if (this.pending.get(user.id) === initPromise) {
        this.pending.delete(user.id);
      }
    });

    this.pending.set(user.id, initPromise);
    return initPromise;
  }

  async evictUser(userId: string): Promise<void> {
    const entry = this.entries.get(userId);
    if (!entry) return;
    this.entries.delete(userId);
    await entry.store.close().catch(() => {});
  }

  async evictIdle(now = Date.now()): Promise<number> {
    const stale: PoolEntry[] = [];
    for (const entry of this.entries.values()) {
      if (now - entry.lastAccessAt >= this.idleMs) {
        stale.push(entry);
      }
    }
    for (const entry of stale) {
      if (this.entries.get(entry.userId) === entry) {
        this.entries.delete(entry.userId);
        await entry.store.close().catch(() => {});
      }
    }
    return stale.length;
  }

  private async evictOverflow(protectUserId: string): Promise<void> {
    while (this.entries.size > this.maxActive) {
      let victimKey: string | null = null;
      for (const key of this.entries.keys()) {
        if (key !== protectUserId) {
          victimKey = key;
          break;
        }
      }
      if (!victimKey) break;
      const victim = this.entries.get(victimKey);
      this.entries.delete(victimKey);
      if (victim) {
        await victim.store.close().catch(() => {});
      }
    }
  }

  async closeAll(): Promise<void> {
    this.closed = true;
    if (this.sweepTimer) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = null;
    }
    const inflight = Array.from(this.pending.values());
    if (inflight.length > 0) {
      await Promise.allSettled(inflight);
    }
    const active = Array.from(this.entries.values());
    this.entries.clear();
    await Promise.allSettled(active.map((entry) => entry.store.close()));
  }
}
