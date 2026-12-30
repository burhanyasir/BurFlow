/**
 * Platform-owner session gate for navigation and route guards.
 *
 * Owner auth is separate from workspace auth: /owner mints an
 * `owner_token` JWT (role=owner, panel=owner, 24h expiry — see
 * routes/owner-auth.ts) and every owner API re-verifies it
 * server-side. This core only decides what the UI may *show*:
 * owner links stay hidden from ordinary workspace users, and the
 * owner sub-pages bounce to the /owner login instead of rendering
 * a page whose every fetch 401s.
 *
 * Fail closed: a missing, malformed, non-owner-claim, or expired
 * token is not a session. The previous OwnerRoute check decoded
 * the payload with a bare atob() — base64url payloads whose length
 * needs padding threw, were treated as "opaque tokens", and an
 * expired owner token passed the gate into broken pages.
 */

export interface OwnerTokenClaims {
  role?: unknown;
  panel?: unknown;
  exp?: unknown;
  email?: unknown;
  sub?: unknown;
}

export function decodeOwnerTokenClaims(token: string | null | undefined): OwnerTokenClaims | null {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4);
    const binary = atob(padded);
    // JWT payloads are UTF-8 JSON; atob alone mangles non-ASCII names.
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
    const payload = JSON.parse(new TextDecoder().decode(bytes));
    return payload && typeof payload === 'object' ? payload : null;
  } catch {
    return null;
  }
}

export function hasOwnerSession(
  token: string | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  const claims = decodeOwnerTokenClaims(token);
  if (!claims) return false;
  if (claims.role !== 'owner' || claims.panel !== 'owner') return false;
  // Owner tokens are always minted with an expiry; no exp = not one.
  return typeof claims.exp === 'number' && claims.exp * 1000 > nowMs;
}

export function readOwnerSession(nowMs: number = Date.now()): boolean {
  try {
    return hasOwnerSession(localStorage.getItem('owner_token'), nowMs);
  } catch {
    return false;
  }
}

/** True when an owner API error means the session is gone, not a
 *  transient failure — the page should return to the /owner login
 *  instead of offering a Retry that can never succeed. */
export function isOwnerSessionError(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status;
  return status === 401 || status === 403;
}

export function clearOwnerSession(): void {
  try {
    localStorage.removeItem('owner_token');
  } catch {
    /* storage unavailable — the login page still renders */
  }
}
