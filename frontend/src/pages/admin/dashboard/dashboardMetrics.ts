// Honest-metric helpers for the dashboard surfaces.
//
// Core rule: "no data" (fetch failed, field absent, or a rate whose
// denominator is zero) is NOT zero. These helpers return null for
// no-data so callers render "—"; a measured 0 stays 0.

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * A 0-100 percentage rate, or null when it was not measured:
 * the value is absent/not a number, or the denominator (e.g. total
 * sessions the rate was computed over) is missing or zero.
 */
export function rateOrNull(value: unknown, denominator: unknown): number | null {
  if (!isFiniteNumber(value)) return null;
  if (!isFiniteNumber(denominator) || denominator <= 0) return null;
  return Math.round(value);
}

/**
 * Knowledge coverage %, or null when monitoring data is unavailable
 * or there are no documents to cover (0/0 is undefined, not 0%).
 */
export function coverageOrNull(
  indexedDocs: unknown,
  totalDocs: unknown,
): number | null {
  if (!isFiniteNumber(indexedDocs) || !isFiniteNumber(totalDocs)) return null;
  if (totalDocs <= 0) return null;
  return Math.round((indexedDocs / totalDocs) * 100);
}

/**
 * Composite health score from MEASURED components only, renormalised
 * to 100. Returns null when nothing was measured — never a fake 0
 * (which reads as "critical") and never free points for missing data.
 */
export function healthScoreOrNull(
  parts: Array<{ value: number | null; weight: number }>,
): number | null {
  const measured = parts.filter(
    (p): p is { value: number; weight: number } => isFiniteNumber(p.value),
  );
  const totalWeight = measured.reduce((s, p) => s + p.weight, 0);
  if (totalWeight === 0) return null;
  return Math.round(
    measured.reduce((s, p) => s + p.value * p.weight, 0) / totalWeight,
  );
}

/**
 * Usage as a % of limit, or null when either side is unknown or the
 * limit is not positive (unknown limit is not "0% consumed").
 */
export function usagePercentOrNull(
  used: unknown,
  limit: unknown,
): number | null {
  if (!isFiniteNumber(used) || !isFiniteNumber(limit) || limit <= 0) return null;
  return Math.round((used / limit) * 100);
}

/**
 * Whether a count taken from a capped newest-first list (Home
 * loads the latest 200 sessions) provably covers every item since
 * `sinceMs`. Exact only when every item is loaded, or the oldest
 * loaded item predates the counted window — then anything inside
 * the window is necessarily among the newest loaded. Otherwise
 * items inside the window may sit past the cap and the count is
 * a floor (dash0953-dec29: 350 chats this week read as exactly
 * the 200 loaded). An unknown/unparseable oldest proves nothing.
 */
export function loadedWindowCoversSince(
  total: number,
  loadedCount: number,
  oldestLoadedMs: number | null,
  sinceMs: number,
): boolean {
  if (isFiniteNumber(total) && isFiniteNumber(loadedCount) && total <= loadedCount) {
    return true;
  }
  return isFiniteNumber(oldestLoadedMs) && oldestLoadedMs < sinceMs;
}

/** A capped-list count with its honesty qualifier: plain when the
 *  loaded window provably covers the counted period, "at least N"
 *  when it is only a floor. */
export function floorCountLabel(count: number, complete: boolean): string {
  return complete ? String(count) : `at least ${count}`;
}

/** A count from an API payload, or null when the field is absent. */
export function countOrNull(value: unknown): number | null {
  return isFiniteNumber(value) ? value : null;
}

export interface StuckKnowledgeDocument {
  name: string;
  status: string;
  /** Chunks already written; retrieval serves none of them while stuck. */
  chunkCount: number;
}

/**
 * Stuck-indexing documents from GET /api/tenants/:id/kb-status
 * (ops-1632), or null when the payload is absent/malformed — unknown
 * is never rendered as "none stuck". A measured zero stays zero.
 * Malformed rows are dropped, never invented; `total` is the
 * server count (the document list itself is capped server-side).
 */
export function stuckDocumentsOrNull(
  payload: unknown,
): { total: number; documents: StuckKnowledgeDocument[] } | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  if (!isFiniteNumber(p.stuck_document_count) || p.stuck_document_count < 0) return null;
  if (!Array.isArray(p.stuck_documents)) return null;
  const documents: StuckKnowledgeDocument[] = [];
  for (const row of p.stuck_documents) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    if (typeof r.filename !== 'string' || r.filename.trim() === '') continue;
    documents.push({
      name: r.filename,
      status: typeof r.status === 'string' && r.status !== '' ? r.status : 'pending',
      chunkCount: isFiniteNumber(r.chunkCount) && r.chunkCount > 0 ? Math.floor(r.chunkCount) : 0,
    });
  }
  return { total: Math.floor(p.stuck_document_count), documents };
}

/**
 * A monitoring document status as a Knowledge Health source status,
 * or null when unknown — an unrecognised status is never rendered
 * "Indexed" (fake healthy). Mirrors the backend buckets:
 * INDEXED = published/completed, PROCESSING = pending/queued/
 * processing/parsing/normalizing/chunking/embedding.
 */
export function knowledgeSourceStatusOrNull(
  status: unknown,
): 'indexed' | 'failed' | 'processing' | null {
  if (typeof status !== 'string') return null;
  if (status === 'published' || status === 'completed' || status === 'indexed') return 'indexed';
  if (status === 'failed') return 'failed';
  if (['pending', 'queued', 'processing', 'parsing', 'normalizing', 'chunking', 'embedding'].includes(status)) {
    return 'processing';
  }
  return null;
}

/** Plan display name from GET /api/billing/current, or null when the
 *  payload carries none — a malformed payload invents no "Free". */
export function planNameOrNull(subscription: unknown): string | null {
  if (!subscription || typeof subscription !== 'object') return null;
  const name = (subscription as Record<string, unknown>).planName;
  return typeof name === 'string' && name.trim() !== '' ? name : null;
}

function validDateOrNull(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null;
  return Number.isNaN(new Date(value).getTime()) ? null : value;
}

/**
 * Current billing period from the fields the API actually sends
 * (currentPeriodStart/currentPeriodEnd). Invalid/absent dates are
 * null, never rendered as "Invalid Date".
 */
export function billingPeriodOrNull(
  subscription: unknown,
): { start: string | null; end: string | null } {
  if (!subscription || typeof subscription !== 'object') return { start: null, end: null };
  const s = subscription as Record<string, unknown>;
  return {
    start: validDateOrNull(s.currentPeriodStart),
    end: validDateOrNull(s.currentPeriodEnd),
  };
}

function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  });
}

/**
 * Honest billing-state warning from GET /api/billing/current, or
 * null for a plain active/trialing/unknown state. A scheduled
 * cancellation, past-due grace window, or cancelled/expired/paused
 * subscription must never read as a plain active plan. Dates are
 * included only when the API sent a valid one.
 */
export function billingNoticeOrNull(subscription: unknown): string | null {
  if (!subscription || typeof subscription !== 'object') return null;
  const s = subscription as Record<string, unknown>;
  const status = typeof s.status === 'string' ? s.status : null;
  if (s.cancelAtPeriodEnd === true || s.scheduledChangeAction === 'cancel') {
    const ends = validDateOrNull(s.scheduledChangeAt) ?? validDateOrNull(s.currentPeriodEnd);
    return ends
      ? `Cancellation scheduled — this plan ends ${formatDay(ends)}`
      : 'Cancellation scheduled — this plan ends at the period end';
  }
  if (status === 'past_due') {
    const grace = validDateOrNull(s.pastDueGraceEndsAt);
    return grace
      ? `Payment past due — fix payment by ${formatDay(grace)} to keep this plan`
      : 'Payment past due — update your payment method to keep this plan';
  }
  if (status === 'cancelled' || status === 'expired' || status === 'paused') {
    return `Subscription ${status} — paid features are not active`;
  }
  return null;
}

export type ScheduledBillingChange =
  | { kind: 'cancel'; endsAt: string | null }
  | { kind: 'unknown'; action: string; at: string | null };

/**
 * Scheduled billing change from GET /api/billing/current, for
 * surfaces that render their own status/period rows (Billing page;
 * twin of billingNoticeOrNull above). Only the two fields the API
 * actually sends count, strictly typed — a truthy string/number
 * invents nothing. 'past_due_grace' is the past-due state's own
 * marker, not a scheduled change. Any other action string is
 * reported as unknown rather than guessed at. A stale cancel flag
 * on an already cancelled/expired subscription is not a future
 * event. Dates are included only when valid.
 */
export function scheduledBillingChangeOrNull(
  subscription: unknown,
): ScheduledBillingChange | null {
  if (!subscription || typeof subscription !== 'object') return null;
  const s = subscription as Record<string, unknown>;
  const status = typeof s.status === 'string' ? s.status : null;
  if (status === 'cancelled' || status === 'expired') return null;
  const action = typeof s.scheduledChangeAction === 'string' && s.scheduledChangeAction.trim() !== ''
    ? s.scheduledChangeAction
    : null;
  if (s.cancelAtPeriodEnd === true || action === 'cancel') {
    return {
      kind: 'cancel',
      endsAt: validDateOrNull(s.scheduledChangeAt) ?? validDateOrNull(s.currentPeriodEnd),
    };
  }
  if (action !== null && action !== 'past_due_grace') {
    return { kind: 'unknown', action, at: validDateOrNull(s.scheduledChangeAt) };
  }
  return null;
}
