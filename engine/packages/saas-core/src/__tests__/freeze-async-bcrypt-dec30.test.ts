// Freeze/latency fast-track 2026-12-30: bcryptjs sync hash/compare
// (cost 12) froze the whole event loop ~0.65s per op on this VM —
// owner login paid it twice, every API-key request paid it once.
// Async twins must exist, keep exact sync semantics (malformed hash
// -> false, never throw), yield the loop while running, and bound
// concurrency (bcryptjs async still runs ~100ms CPU slices, so
// unbounded concurrent compares re-freeze the loop by queueing).
import { describe, it, expect } from 'vitest';
import {
  hashPassword, comparePassword,
  hashPasswordAsync, comparePasswordAsync,
  generateApiKeyAsync, verifyApiKeyAsync,
  asyncBcryptStats, ASYNC_BCRYPT_MAX_CONCURRENT,
} from '../auth';

describe('async bcrypt twins (freeze-dec30)', () => {
  it('hash/compare roundtrip matches sync semantics', async () => {
    const hash = await hashPasswordAsync('correct horse battery');
    expect(hash).toMatch(/^\$2[aby]\$12\$/);
    expect(await comparePasswordAsync('correct horse battery', hash)).toBe(true);
    expect(await comparePasswordAsync('wrong', hash)).toBe(false);
    // Cross-compat: sync hash verifies async and vice versa.
    expect(await comparePasswordAsync('pw-sync', hashPassword('pw-sync'))).toBe(true);
    expect(comparePassword('pw-async', await hashPasswordAsync('pw-async'))).toBe(true);
  }, 30_000);

  it('malformed/sentinel hash returns false, never throws', async () => {
    expect(await comparePasswordAsync('x', '!no-password!abc')).toBe(false);
    expect(await comparePasswordAsync('x', '$2b$99$short')).toBe(false);
    expect(await verifyApiKeyAsync('sk_x', 'not-a-hash')).toBe(false);
  });

  it('api key async generate/verify roundtrip', async () => {
    const key = await generateApiKeyAsync();
    expect(key.raw.startsWith('sk_')).toBe(true);
    expect(await verifyApiKeyAsync(key.raw, key.hash)).toBe(true);
    expect(await verifyApiKeyAsync('sk_wrong', key.hash)).toBe(false);
  }, 30_000);

  it('event loop keeps ticking during an async compare (no full freeze)', async () => {
    const hash = hashPassword('loop-probe');
    let ticks = 0;
    const iv = setInterval(() => { ticks++; }, 20);
    try {
      expect(await comparePasswordAsync('loop-probe', hash)).toBe(true);
    } finally {
      clearInterval(iv);
    }
    // Sync compare would starve the interval for the whole ~0.65s
    // (0-1 ticks). Async slices yield between ~100ms chunks.
    expect(ticks).toBeGreaterThanOrEqual(3);
  }, 30_000);

  it('concurrency is bounded under a compare burst', async () => {
    const hash = hashPassword('burst-probe');
    const results = await Promise.all(
      Array.from({ length: 6 }, () => comparePasswordAsync('burst-probe', hash)),
    );
    expect(results.every(Boolean)).toBe(true);
    const stats = asyncBcryptStats();
    expect(stats.maxActiveObserved).toBeLessThanOrEqual(ASYNC_BCRYPT_MAX_CONCURRENT);
    expect(stats.active).toBe(0);
    expect(stats.queued).toBe(0);
  }, 60_000);
});
