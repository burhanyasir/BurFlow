/**
 * Minimal in-memory TTL cache used to absorb repeated dashboard reads
 * (analytics overview, session lists) without stale data — entries expire
 * after `ttlMs` and are lazily evicted on read plus swept on a timer.
 */
export interface TtlCache<T> {
  get(key: string): T | undefined;
  set(key: string, value: T): void;
  /** Drop every entry whose key starts with `prefix` (e.g. one tenant). */
  deletePrefix(prefix: string): void;
  clear(): void;
}

export function createTtlCache<T>(ttlMs: number, maxEntries = 1000): TtlCache<T> {
  const store = new Map<string, { value: T; expiresAt: number }>();

  const sweep = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of store) {
      if (entry.expiresAt <= now) store.delete(key);
    }
  }, Math.max(ttlMs, 60_000));
  if (sweep.unref) sweep.unref();

  return {
    get(key: string): T | undefined {
      const entry = store.get(key);
      if (!entry) return undefined;
      if (entry.expiresAt <= Date.now()) {
        store.delete(key);
        return undefined;
      }
      return entry.value;
    },
    set(key: string, value: T): void {
      // Bounded: keys embed tenant/page params, so distinct keys are
      // caller-controlled and must not grow memory without limit.
      // Re-insert to refresh eviction order, then evict oldest first.
      store.delete(key);
      store.set(key, { value, expiresAt: Date.now() + ttlMs });
      while (store.size > maxEntries) {
        const oldest = store.keys().next().value;
        if (oldest === undefined) break;
        store.delete(oldest);
      }
    },
    deletePrefix(prefix: string): void {
      for (const key of store.keys()) {
        if (key.startsWith(prefix)) store.delete(key);
      }
    },
    clear(): void {
      store.clear();
    },
  };
}
