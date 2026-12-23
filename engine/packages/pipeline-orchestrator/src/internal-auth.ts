/**
 * Internal sync auth for the SaaS API -> pipeline endpoints
 * (/api/internal/sync-key, revoke-key, sync-config). Extracted from
 * server.ts (which boots on import) so the guard is unit-testable.
 *
 * Security25: the nonce was only length-checked, never stored, so a
 * captured sync request replayed freely inside the 30s timestamp
 * window — replaying a sync-key after revoke-key resurrects a revoked
 * API key in the pipeline registry. Seen nonces are now kept until the
 * request timestamp leaves the tolerance window (a max-skew future
 * timestamp stays replayable for 2x tolerance of wall time), the store
 * fails closed instead of evicting unexpired entries, and the bearer
 * token is compared in constant time like every other secret here.
 */
import { createHash, timingSafeEqual } from 'crypto';

export interface InternalAuthResult {
  ok: boolean;
  reason?: string;
}

export const SYNC_TIMESTAMP_TOLERANCE_MS = 30000; // 30s clock skew tolerance
const NONCE_MIN_LENGTH = 8;
const NONCE_MAX_LENGTH = 128; // clients send `saas-<22 chars>`; bound store keys
const DEFAULT_MAX_SEEN_NONCES = 10000;

function tokenMatches(token: string, expected: string): boolean {
  // Hash both sides first so timingSafeEqual always compares
  // equal-length buffers and length does not leak (lib/admin-auth.js).
  const a = createHash('sha256').update(token).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export function createInternalAuth(
  getKey: () => string,
  opts: { now?: () => number; toleranceMs?: number; maxSeenNonces?: number } = {},
): (headers: Record<string, string | string[] | undefined>) => InternalAuthResult {
  const toleranceMs = opts.toleranceMs ?? SYNC_TIMESTAMP_TOLERANCE_MS;
  const maxSeenNonces = opts.maxSeenNonces ?? DEFAULT_MAX_SEEN_NONCES;
  const now = opts.now ?? Date.now;
  // nonce -> last wall-clock instant a replay of that request could
  // still pass the timestamp check (timestamp + tolerance).
  const seenNonces = new Map<string, number>();

  return (headers) => {
    const internalSyncKey = getKey();
    // Require INTERNAL_SYNC_KEY to be configured
    if (!internalSyncKey) {
      return { ok: false, reason: 'Internal sync not configured (INTERNAL_SYNC_KEY not set)' };
    }

    const authHeader = headers['authorization'];
    const token = typeof authHeader === 'string' && authHeader.startsWith('Bearer ')
      ? authHeader.slice(7).trim() : '';

    // Verify bearer token matches (constant time)
    if (!token || !tokenMatches(token, internalSyncKey)) {
      return { ok: false, reason: 'Invalid or missing internal sync token' };
    }

    // Replay protection: require X-Timestamp header within tolerance window
    const timestampStr = headers['x-timestamp'];
    if (typeof timestampStr !== 'string' || !timestampStr) {
      return { ok: false, reason: 'Missing X-Timestamp header (replay protection)' };
    }
    if (!/^-?\d+$/.test(timestampStr)) {
      return { ok: false, reason: 'X-Timestamp must be a Unix epoch millisecond number' };
    }
    const timestamp = Number(timestampStr);
    if (!Number.isSafeInteger(timestamp)) {
      return { ok: false, reason: 'X-Timestamp must be a Unix epoch millisecond number' };
    }
    const nowMs = now();
    if (Math.abs(nowMs - timestamp) > toleranceMs) {
      return { ok: false, reason: 'X-Timestamp is outside tolerance window (max 30s skew)' };
    }

    // Replay protection: require X-Nonce header not recently seen.
    // Recorded only after token + timestamp pass, so an unauthenticated
    // caller cannot burn a legitimate nonce or fill the store.
    const nonce = headers['x-nonce'];
    if (typeof nonce !== 'string' || nonce.length < NONCE_MIN_LENGTH || nonce.length > NONCE_MAX_LENGTH) {
      return { ok: false, reason: 'Missing or invalid X-Nonce header' };
    }
    for (const [seen, expiry] of seenNonces) {
      if (expiry < nowMs) seenNonces.delete(seen);
    }
    if (seenNonces.has(nonce)) {
      return { ok: false, reason: 'Replayed X-Nonce header (replay protection)' };
    }
    if (seenNonces.size >= maxSeenNonces) {
      // Fail closed: evicting an unexpired nonce would reopen replay.
      return { ok: false, reason: 'Too many recent internal sync requests (replay protection)' };
    }
    seenNonces.set(nonce, timestamp + toleranceMs);

    return { ok: true };
  };
}
