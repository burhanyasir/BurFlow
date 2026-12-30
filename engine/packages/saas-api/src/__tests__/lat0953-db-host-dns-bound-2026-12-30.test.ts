import { describe, it, expect } from 'vitest';
import { resolvePublicDbHost } from '../services/db-connector';

/**
 * lat0953: db-connector host validation awaited DNS with no bound.
 * ops0953 bounded the ssrf-guard / knowledge-pipeline lookups (5s,
 * fail-closed), but resolvePublicDbHost kept a bare dns.lookup on both
 * branches. Callers await it inside the owner request (create/test
 * data source) and inside syncDataSource AFTER acquireSyncSlot and
 * after deadlineAt is armed — so one hung resolver latched the request
 * and held the sync slot past the 60s sync deadline until restart,
 * while every downstream phase (pool connect 10s, statement 10s) was
 * already bounded. Bounding is duplicate-safe: resolution is a
 * read-only validation that runs before any row is stored or query
 * issued, and a timeout takes the exact existing failure path
 * (public: 'Could not resolve database host'; allowPrivate dev mode:
 * unpinned fallback), so a retry cannot double-apply anything.
 */

const hungLookup = () => new Promise<never>(() => { /* resolver never answers */ });

async function settleWithin<T>(p: Promise<T>, ms: number): Promise<{ settled: true; value?: T; error?: unknown } | { settled: false }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      p.then(
        (value) => ({ settled: true as const, value }),
        (error) => ({ settled: true as const, error }),
      ),
      new Promise<{ settled: false }>((resolve) => { timer = setTimeout(() => resolve({ settled: false }), ms); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

describe('lat0953 db-host DNS bound', () => {
  it('public branch: hung resolver fails closed instead of latching', async () => {
    const outcome = await settleWithin(
      resolvePublicDbHost('postgres://u:p@db.example.com:5432/shop', {
        lookupImpl: hungLookup,
        dnsTimeoutMs: 50,
      }),
      2_000,
    );
    expect(outcome.settled).toBe(true);
    if (outcome.settled) {
      expect(String((outcome.error as Error)?.message)).toMatch(/Could not resolve database host/);
    }
  });

  it('allowPrivate branch: hung resolver takes the unpinned fallback instead of latching', async () => {
    const outcome = await settleWithin(
      resolvePublicDbHost('postgres://u:p@db.internal.example:5432/shop', {
        allowPrivateHosts: true,
        lookupImpl: hungLookup,
        dnsTimeoutMs: 50,
      }),
      2_000,
    );
    expect(outcome.settled).toBe(true);
    if (outcome.settled) {
      expect(outcome.error).toBeUndefined();
      expect(outcome.value?.addresses).toEqual([]);
    }
  });

  it('guard: fast public answer still resolves and pins', async () => {
    const { addresses } = await resolvePublicDbHost('postgres://u:p@db.example.com:5432/shop', {
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
      dnsTimeoutMs: 50,
    });
    expect(addresses).toEqual([{ address: '93.184.216.34', family: 4 }]);
  });

  it('guard: fast private answer is still blocked', async () => {
    await expect(resolvePublicDbHost('postgres://u:p@db.example.com:5432/shop', {
      lookupImpl: async () => [{ address: '10.0.0.5', family: 4 }],
      dnsTimeoutMs: 50,
    })).rejects.toThrow(/private/);
  });
});
