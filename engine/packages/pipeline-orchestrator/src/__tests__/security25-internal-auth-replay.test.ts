import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createInternalAuth } from '../internal-auth';

// Security25 (2026-12-23 00:32 PKT): requireInternalAuth claimed nonce
// replay protection ("require X-Nonce header not recently seen") but only
// checked the nonce was >= 8 chars — it was never stored, so a captured
// internal sync request replayed freely inside the 30s timestamp window.
// Worst case: replaying a captured sync-key after revoke-key resurrects a
// revoked/rotated API key in the pipeline registry. The bearer token was
// also compared with !== (not constant-time), unlike every other secret
// comparison in the repo. Fix: seen-nonce store kept until the request's
// timestamp leaves the tolerance window, hashed timingSafeEqual compare,
// strict timestamp/nonce shapes, crypto-random client nonces.
describe('security25 internal sync auth replay protection', () => {
  const KEY = 'test-internal-key-12345';
  const T0 = 1_700_000_000_000;

  function makeAuth(start = T0) {
    let clock = start;
    const auth = createInternalAuth(() => KEY, { now: () => clock });
    return { auth, setClock: (t: number) => { clock = t; } };
  }

  function headers(over: Record<string, string> = {}): Record<string, string> {
    return {
      authorization: `Bearer ${KEY}`,
      'x-timestamp': String(T0),
      'x-nonce': 'saas-nonce-0001',
      ...over,
    };
  }

  it('accepts a fresh valid request', () => {
    const { auth } = makeAuth();
    expect(auth(headers()).ok).toBe(true);
  });

  it('rejects a replayed nonce inside the timestamp window', () => {
    const { auth, setClock } = makeAuth();
    expect(auth(headers()).ok).toBe(true);
    setClock(T0 + 5000);
    const replay = auth(headers());
    expect(replay.ok).toBe(false);
    expect(replay.reason).toMatch(/nonce/i);
  });

  it('still rejects replay at the last valid instant of a future-dated request', () => {
    // Timestamp +30s (max skew) stays acceptable for 60s of wall time;
    // the nonce must be remembered that whole span, not just 30s.
    const { auth, setClock } = makeAuth();
    const h = headers({ 'x-timestamp': String(T0 + 30000) });
    expect(auth(h).ok).toBe(true);
    setClock(T0 + 60000);
    expect(auth(h).ok).toBe(false);
  });

  it('accepts a different nonce, and the same nonce again after its window passes', () => {
    const { auth, setClock } = makeAuth();
    expect(auth(headers()).ok).toBe(true);
    expect(auth(headers({ 'x-nonce': 'saas-nonce-0002' })).ok).toBe(true);
    setClock(T0 + 31000);
    expect(auth(headers({ 'x-timestamp': String(T0 + 31000) })).ok).toBe(true);
  });

  it('does not burn a nonce on a request that fails auth or timestamp checks', () => {
    const { auth } = makeAuth();
    expect(auth(headers({ authorization: 'Bearer wrong-key' })).ok).toBe(false);
    expect(auth(headers({ 'x-timestamp': String(T0 - 120000) })).ok).toBe(false);
    expect(auth(headers()).ok).toBe(true);
  });

  it('rejects wrong token, missing key config, and malformed headers', () => {
    const { auth } = makeAuth();
    expect(auth(headers({ authorization: 'Bearer wrong-key' })).ok).toBe(false);
    expect(auth(headers({ authorization: '' })).ok).toBe(false);
    expect(auth(headers({ 'x-timestamp': `${T0}abc` })).ok).toBe(false);
    expect(auth(headers({ 'x-timestamp': 'not-a-number' })).ok).toBe(false);
    expect(auth(headers({ 'x-nonce': 'short' })).ok).toBe(false);
    expect(auth(headers({ 'x-nonce': 'x'.repeat(129) })).ok).toBe(false);
    const noKey = createInternalAuth(() => '', { now: () => T0 });
    expect(noKey(headers()).ok).toBe(false);
  });

  it('fails closed when the seen-nonce store is full of unexpired entries', () => {
    const auth = createInternalAuth(() => KEY, { now: () => T0, maxSeenNonces: 2 });
    expect(auth(headers({ 'x-nonce': 'saas-nonce-a001' })).ok).toBe(true);
    expect(auth(headers({ 'x-nonce': 'saas-nonce-a002' })).ok).toBe(true);
    // Never evict an unexpired nonce to make room — that reopens replay.
    expect(auth(headers({ 'x-nonce': 'saas-nonce-a003' })).ok).toBe(false);
    expect(auth(headers({ 'x-nonce': 'saas-nonce-a001' })).ok).toBe(false);
  });

  it('server.ts wires the shared guard and clients mint crypto-random nonces', () => {
    const server = readFileSync(join(__dirname, '..', 'server.ts'), 'utf8');
    expect(server).toContain("from './internal-auth'");
    expect(server).not.toContain('token !== INTERNAL_SYNC_KEY');
    const sync = readFileSync(
      join(__dirname, '..', '..', '..', 'saas-api', 'src', 'services', 'pipeline-key-sync.ts'), 'utf8');
    const authRoutes = readFileSync(
      join(__dirname, '..', '..', '..', 'saas-api', 'src', 'routes', 'auth.ts'), 'utf8');
    for (const src of [sync, authRoutes]) {
      expect(src).not.toContain('Math.random().toString(36)');
      expect(src).toContain('randomBytes(16)');
    }
  });
});
