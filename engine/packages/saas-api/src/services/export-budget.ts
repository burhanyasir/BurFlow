import { Request, Response } from 'express';

/**
 * Dedicated rate budget for bulk PII exports (security80).
 *
 * The four bulk-download routes — leads export (10k rows serialized
 * in memory), conversations export (1000 conversations x up to 500
 * messages, one query per conversation, pretty-printed JSON), audit
 * export (10k rows) and the whole-list booking calendar .ics
 * (50k-lead scan) — are admin/owner (calendar: staff) only, but were
 * bounded by nothing except the global 100/min per-IP limiter. One
 * compromised admin token, or one free account that seeded its own
 * tenant, could re-run the heaviest synchronous reads in the API
 * 100x/min from one IP and unboundedly by rotating IPs, stalling the
 * single process for every tenant; the per-tenant ceilings added in
 * security58-79 do not cover read amplification of already-stored
 * data.
 *
 * Two layers, claimed synchronously together or not at all:
 * per-tenant 20/15min shared across ALL FOUR routes (alternating
 * leads/conversations/audit/calendar cannot multiply one tenant's
 * allowance; IP rotation is irrelevant because the key is the
 * tenant), plus a platform-wide 120/15min ceiling so minting
 * workspaces (capped at 20/owner, security79, behind the 120/15min
 * account-creation ceiling, security71/72) cannot multiply the
 * aggregate either. 20/15min is far above a legit owner exporting
 * leads + conversations + audit + calendar with retries; 120/15min
 * still bounds sustained heavy-export burn to 8/min platform-wide.
 *
 * Claimed inside each handler only after auth + role + cheap
 * validation have passed and immediately before the expensive scan,
 * so unauthenticated/viewer/invalid junk consumes nothing and cannot
 * lock the real owner out. A claimed slot is not refunded when the
 * export then fails — the scan already burned. Past the ceiling
 * only the download stops (429 + Retry-After); dashboard list views
 * and every other route stay available. In-process, like the other
 * rate limiters; single-instance deployment.
 *
 * Tradeoff: a tenant exporting more than 20 bulk files in 15
 * minutes (or a platform-wide burst past 120) waits for the window
 * to slide. Constants here if Burhan wants them raised. The
 * single-booking .ics / PATCH decision candidate-hit path is not
 * in this budget (security81: metadata-needle lookup, no paging);
 * only its candidate-miss fallback — a nonexistent id or legacy
 * JSON spacing forcing the exact full-tenant paging — claims this
 * same budget via tryConsumeExport, so deep misses and bulk
 * exports cannot multiply each other.
 */
export const EXPORT_PER_TENANT_MAX_PER_WINDOW = 20;
export const EXPORT_GLOBAL_MAX_PER_WINDOW = 120;
export const EXPORT_WINDOW_MS = 900_000;

const tenantExportsAt = new Map<string, number[]>();
const globalExportsAt: number[] = [];

function prune(sentAt: number[], cutoff: number): void {
  while (sentAt.length > 0 && sentAt[0] <= cutoff) sentAt.shift();
}

/** Drop tenants whose whole window has slid past, so one-off
 *  exporters cannot grow the map without bound over time. */
function sweepExpiredTenants(cutoff: number): void {
  if (tenantExportsAt.size < 10_000) return;
  for (const [tenantId, sentAt] of tenantExportsAt) {
    prune(sentAt, cutoff);
    if (sentAt.length === 0) tenantExportsAt.delete(tenantId);
  }
}

export interface ExportBudgetClaim {
  allowed: boolean;
  /** Seconds until the blocking bucket frees a slot (0 if allowed). */
  retryAfterSec: number;
  /** Per-tenant slots left after this claim. */
  remaining: number;
}

/**
 * Claim one bulk export for `tenantId`. Returns allowed=false (and
 * claims nothing) when either the per-tenant or the global ceiling
 * is already hit.
 */
export function tryConsumeExport(tenantId: string): ExportBudgetClaim {
  const now = Date.now();
  const cutoff = now - EXPORT_WINDOW_MS;
  sweepExpiredTenants(cutoff);
  prune(globalExportsAt, cutoff);
  let tenantAt = tenantExportsAt.get(tenantId);
  if (!tenantAt) {
    tenantAt = [];
    tenantExportsAt.set(tenantId, tenantAt);
  }
  prune(tenantAt, cutoff);

  const tenantRetryMs = tenantAt.length >= EXPORT_PER_TENANT_MAX_PER_WINDOW
    ? tenantAt[0] + EXPORT_WINDOW_MS - now
    : 0;
  const globalRetryMs = globalExportsAt.length >= EXPORT_GLOBAL_MAX_PER_WINDOW
    ? globalExportsAt[0] + EXPORT_WINDOW_MS - now
    : 0;
  if (tenantRetryMs > 0 || globalRetryMs > 0) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil(Math.max(tenantRetryMs, globalRetryMs) / 1000)),
      remaining: Math.max(0, EXPORT_PER_TENANT_MAX_PER_WINDOW - tenantAt.length),
    };
  }

  tenantAt.push(now);
  globalExportsAt.push(now);
  return {
    allowed: true,
    retryAfterSec: 0,
    remaining: EXPORT_PER_TENANT_MAX_PER_WINDOW - tenantAt.length,
  };
}

/**
 * Handler guard: claim the export budget for the request tenant.
 * Returns true when the export may proceed; otherwise writes the
 * 429 (with Retry-After) and returns false. Call after auth, role
 * and cheap validation, immediately before the expensive scan.
 */
export function claimBulkExport(req: Request, res: Response): boolean {
  const tenantId = (req as any).tenantId || (req as any).user?.tenantId;
  if (!tenantId) return true; // handler's own tenant check answers 401
  const claim = tryConsumeExport(String(tenantId));
  res.setHeader('RateLimit-Limit', String(EXPORT_PER_TENANT_MAX_PER_WINDOW));
  res.setHeader('RateLimit-Remaining', String(claim.remaining));
  if (claim.allowed) return true;
  res.setHeader('Retry-After', String(claim.retryAfterSec));
  res.setHeader('RateLimit-Reset', String(claim.retryAfterSec));
  // Ops 2353: coded body + retryAfterSeconds like every other
  // refusal (RATE_LIMITED ops2253) — the wait was header-only and
  // the cross-origin dashboard client reading the body saw neither
  // a code to branch on nor how long to wait.
  res.status(429).json({
    error: 'Too many exports right now. Please wait a few minutes and try the export again.',
    code: 'EXPORT_RATE_LIMITED',
    retryAfterSeconds: claim.retryAfterSec,
  });
  return false;
}
