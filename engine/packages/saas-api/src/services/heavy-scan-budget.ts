import { Request, Response } from 'express';

/**
 * Dedicated rate budget for heavy lead/booking dashboard scans
 * (security82).
 *
 * security80 budgeted the four bulk exports (20/15min per tenant)
 * and security81 closed the single-booking lookup paging bypass,
 * but the dashboard read routes that run the IDENTICAL 50k-lead
 * paged scan (scanAllLeadsPaged / scanLeadsForCrmFilter: 50 pages
 * x 1000, every row and its metadata materialised in JS) were
 * bounded by nothing except the global 100/min per-IP limiter:
 * bookings list, booking reminders list, CRM pipeline,
 * revenue-attribution (10k read plus the 50k scan), CRM-filtered
 * lead lists (staff and admin), the admin follow-up queue, and
 * the manual reminder-dispatch run (which also serialises on the
 * global reminder chain, so a looping staff token queues scans
 * ahead of the scheduler ticks for every other tenant). The
 * whole-list calendar .ics pays the security80 budget for
 * exactly the bookings scan GET /leads/bookings gave away
 * unboundedly, IP rotation included. One compromised staff token,
 * or one free account that seeded its own tenant, could re-run
 * the heaviest synchronous reads in the API 100x/min from one IP
 * and without limit by rotating IPs, stalling the single process
 * for every tenant.
 *
 * A SEPARATE budget from exports, deliberately: dashboard list
 * views must not die because the export budget is spent, and
 * exports must not die because scans are spent (security80's
 * "list views stay up", in both directions). Two layers, claimed
 * synchronously together or not at all:
 * per-tenant 120/15min shared across ALL heavy-scan routes
 * (alternating bookings/pipeline/followups/reminder-runs or IPs
 * cannot multiply one tenant's allowance; 8/min sustained is far
 * above a team working LeadInbox — bookings + reminders per load
 * — plus pipeline/analytics/followups navigation and booking
 * decisions with reloads), plus a platform-wide 900/15min
 * ceiling so minting workspaces (capped at 20/owner, security79,
 * behind the 120/15min account-creation ceiling, security71/72)
 * cannot multiply the aggregate past 60 heavy scans/min either.
 *
 * Claimed inside each handler only after auth + role + cheap
 * validation have passed and immediately before the scan, so
 * unauthenticated/viewer/invalid junk consumes nothing and
 * cannot lock the real owner out. A claimed slot is not refunded
 * when the scan then fails — the scan already burned. Past the
 * ceiling only the heavy scan stops (429 + Retry-After); the
 * plain paginated lead list, single-booking .ics (security81
 * candidate path), exports and every other route stay
 * available. The reminder scheduler tick does not go through
 * the manual-run route and is untouched. In-process, like the
 * other rate limiters; single-instance deployment.
 *
 * security84 joined the copilot/autopilot loadEntries routes
 * (5k conversations + 50k leads + batched messages per staff
 * read) to this same budget: the hub overview loads once per
 * visit/action, not polled, so the bound cannot break a legit
 * owner. The polled action-inbox bell (30s dashboard poll) was
 * closed separately by candidate narrowing (security83), not by
 * this budget — budgeting it would break the bell.
 *
 * Tradeoff: a tenant running more than 120 heavy dashboard
 * scans in 15 minutes (or a platform-wide burst past 900) waits
 * for the window to slide. Constants here if Burhan wants them
 * raised.
 */
export const HEAVY_SCAN_PER_TENANT_MAX_PER_WINDOW = 120;
export const HEAVY_SCAN_GLOBAL_MAX_PER_WINDOW = 900;
export const HEAVY_SCAN_WINDOW_MS = 900_000;

const tenantScansAt = new Map<string, number[]>();
const globalScansAt: number[] = [];

function prune(sentAt: number[], cutoff: number): void {
  while (sentAt.length > 0 && sentAt[0] <= cutoff) sentAt.shift();
}

/** Drop tenants whose whole window has slid past, so one-off
 *  scanners cannot grow the map without bound over time. */
function sweepExpiredTenants(cutoff: number): void {
  if (tenantScansAt.size < 10_000) return;
  for (const [tenantId, sentAt] of tenantScansAt) {
    prune(sentAt, cutoff);
    if (sentAt.length === 0) tenantScansAt.delete(tenantId);
  }
}

export interface HeavyScanBudgetClaim {
  allowed: boolean;
  /** Seconds until the blocking bucket frees a slot (0 if allowed). */
  retryAfterSec: number;
  /** Per-tenant slots left after this claim. */
  remaining: number;
}

/**
 * Claim one heavy scan for `tenantId`. Returns allowed=false (and
 * claims nothing) when either the per-tenant or the global ceiling
 * is already hit.
 */
export function tryConsumeHeavyScan(tenantId: string): HeavyScanBudgetClaim {
  const now = Date.now();
  const cutoff = now - HEAVY_SCAN_WINDOW_MS;
  sweepExpiredTenants(cutoff);
  prune(globalScansAt, cutoff);
  let tenantAt = tenantScansAt.get(tenantId);
  if (!tenantAt) {
    tenantAt = [];
    tenantScansAt.set(tenantId, tenantAt);
  }
  prune(tenantAt, cutoff);

  const tenantRetryMs = tenantAt.length >= HEAVY_SCAN_PER_TENANT_MAX_PER_WINDOW
    ? tenantAt[0] + HEAVY_SCAN_WINDOW_MS - now
    : 0;
  const globalRetryMs = globalScansAt.length >= HEAVY_SCAN_GLOBAL_MAX_PER_WINDOW
    ? globalScansAt[0] + HEAVY_SCAN_WINDOW_MS - now
    : 0;
  if (tenantRetryMs > 0 || globalRetryMs > 0) {
    return {
      allowed: false,
      retryAfterSec: Math.max(1, Math.ceil(Math.max(tenantRetryMs, globalRetryMs) / 1000)),
      remaining: Math.max(0, HEAVY_SCAN_PER_TENANT_MAX_PER_WINDOW - tenantAt.length),
    };
  }

  tenantAt.push(now);
  globalScansAt.push(now);
  return {
    allowed: true,
    retryAfterSec: 0,
    remaining: HEAVY_SCAN_PER_TENANT_MAX_PER_WINDOW - tenantAt.length,
  };
}

/**
 * Handler guard: claim the heavy-scan budget for the request
 * tenant. Returns true when the scan may proceed; otherwise
 * writes the 429 (with Retry-After) and returns false. Call
 * after auth, role and cheap validation, immediately before
 * the expensive scan.
 */
export function claimHeavyScan(req: Request, res: Response): boolean {
  const tenantId = (req as any).tenantId || (req as any).user?.tenantId;
  if (!tenantId) return true; // handler's own tenant check answers 401
  const claim = tryConsumeHeavyScan(String(tenantId));
  res.setHeader('RateLimit-Limit', String(HEAVY_SCAN_PER_TENANT_MAX_PER_WINDOW));
  res.setHeader('RateLimit-Remaining', String(claim.remaining));
  if (claim.allowed) return true;
  res.setHeader('Retry-After', String(claim.retryAfterSec));
  res.setHeader('RateLimit-Reset', String(claim.retryAfterSec));
  // Ops 2353: coded body + retryAfterSeconds (export-budget twin).
  res.status(429).json({
    error: 'Too many heavy dashboard scans right now. Please wait a few minutes and try again.',
    code: 'HEAVY_SCAN_RATE_LIMITED',
    retryAfterSeconds: claim.retryAfterSec,
  });
  return false;
}
