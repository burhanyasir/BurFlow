/**
 * Unified Action Inbox — one tenant-scoped queue behind the dashboard bell.
 *
 * Aggregates the things that actually need a human, from the tables that
 * already own them (no new storage, no invented state):
 *   - pending handoff requests        -> /agent
 *   - unresolved unanswered questions -> /dashboard/unanswered
 *   - booking requests awaiting team confirmation -> /dashboard/followups
 *   - hot / qualified leads with an open follow-up -> /dashboard/followups
 *
 * Counts are the real queue sizes over a bounded lead window (50k,
 * `truncated` flags anything past it); `items` is the newest slice, sorted by
 * priority then recency. Only candidate leads cross into JS (see the
 * narrowing note at the lead read, security83) — this bell is polled
 * every 30s by every open dashboard, so it is narrowed, never
 * rate-budgeted. Completed or still-snoozed follow-ups,
 * disqualified leads and CRM-closed (won/lost) leads never appear as
 * follow-ups — but a pending booking request on such a lead still
 * appears: it is a recorded booking awaiting a team decision (the
 * bookings list and visitor funnel count it regardless of CRM state),
 * so hiding it here left the owner unaware a visitor had booked.
 */

import { UNANSWERED_QUESTION_MAX } from '@conversation-engine/saas-core';
import type { AsyncSqlDatabase } from '@conversation-engine/saas-core';
import { bookingCardLabel } from './booking';
import { crmOf } from './lead-crm';
import {
  resolveTenantBusinessKind,
  resolveTenantBusinessKindAsync,
  type BusinessKind,
} from './order-feed';

export type ActionKind = 'handoff' | 'booking' | 'unanswered' | 'followup' | 'order';

export interface ActionItem {
  id: string;
  kind: ActionKind;
  priority: 'high' | 'normal';
  title: string;
  detail: string;
  href: string;
  createdAt: string;
}

export interface ActionInbox {
  total: number;
  counts: Record<ActionKind, number>;
  items: ActionItem[];
  generatedAt: string;
  /** True when the tenant has more leads than the bounded scan read,
   *  so booking/followup counts cover only the newest scanned leads. */
  truncated: boolean;
}

interface InboxDb {
  dialect?: string;
  prepare(sql: string): {
    get(...params: unknown[]): any;
    all(...params: unknown[]): any[];
    run(...params: unknown[]): unknown;
  };
}

const PRIORITY_RANK: Record<ActionItem['priority'], number> = { high: 0, normal: 1 };
/**
 * Bounded lead scan, mirroring the follow-up queue's own bound
 * (50 pages x 1000, sup0232). The old newest-1000 cap undercounted
 * booking/followup counts for every older lead while the header
 * claimed exact counts; one extra row is fetched so truncation past
 * the bound is flagged, never silent.
 */
const LEAD_SCAN_LIMIT = 50_000;

function parseMetadata(raw: unknown): Record<string, any> {
  if (raw && typeof raw === 'object') return raw as Record<string, any>;
  if (typeof raw !== 'string' || !raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function followUpExcluded(metadata: Record<string, any>, now: Date): boolean {
  const state = metadata.followUp;
  if (!state || typeof state !== 'object') return false;
  if (state.status === 'completed') return true;
  if (state.status === 'snoozed' && state.snoozedUntil) {
    return new Date(state.snoozedUntil).getTime() > now.getTime();
  }
  return false;
}

function pendingBookings(metadata: Record<string, any>): Record<string, any>[] {
  const requests: any[] = Array.isArray(metadata.bookingRequests) && metadata.bookingRequests.length
    ? metadata.bookingRequests
    : (metadata.booking ? [metadata.booking] : []);
  return requests.filter((b) => b && b.status === 'requested');
}

function bookingDetail(booking: Record<string, any>): string {
  const parts = [booking.service, booking.date, booking.time]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Awaiting team confirmation';
}

// ── Shared SQL + shaping (lat0232) ──────────────────────────
// Sync and async twins run the identical statements and shaping
// below, so counts/items can never drift between the pool path
// and the sync fallback. Only the transport differs: sync rides
// the Atomics.wait bridge, async rides the pool.
const HANDOFF_COUNT_SQL =
  `SELECT COUNT(*) AS c FROM handoff_requests WHERE tenant_id = ? AND status = 'pending'`;
const HANDOFF_ROWS_SQL =
  `SELECT id, visitor_email, conversation_summary, created_at
     FROM handoff_requests
     WHERE tenant_id = ? AND status = 'pending'
     ORDER BY created_at DESC LIMIT 50`;
const UNANSWERED_COUNT_SQL =
  `SELECT COUNT(*) AS c FROM unanswered_questions
     WHERE tenant_id = ? AND resolved_at IS NULL
       AND COALESCE(escalation_status, 'none') != 'resolved'`;
const UNANSWERED_ROWS_SQL =
  `SELECT id, substr(question, 1, ${UNANSWERED_QUESTION_MAX}) AS question, created_at
     FROM unanswered_questions
     WHERE tenant_id = ? AND resolved_at IS NULL
       AND COALESCE(escalation_status, 'none') != 'resolved'
     ORDER BY created_at DESC LIMIT 50`;
const TRUNCATED_COUNT_SQL =
  `SELECT COUNT(*) AS c FROM (
       SELECT 1 FROM leads WHERE tenant_id = ? LIMIT ${LEAD_SCAN_LIMIT + 1}
     ) AS capped`;

// Per-type gate, same as the engagement funnel's booking stage:
// booking/demo is an appointment signal, so a known store gets no
// booking count/item in the bell even if stray booking metadata
// sits on a lead — and that stray booking must not swallow the
// lead's hot follow-up. Booking/SaaS/unknown (recorded-data
// rescue) keep the booking item.
function candidateLeadsSql(bookingAllowed: boolean, orderAllowed = false): string {
  // Candidate narrowing (security83): this read used to select the
  // newest 50,001 leads WITH metadata and JSON-parse every row in
  // JS on every 30s dashboard poll, although only two shapes can
  // ever surface — a pending booking request (metadata) or a hot
  // lead (intent/score/qualification columns). A tenant with 50k
  // cold leads made every poll transfer and parse 50k metadata
  // blobs to say "nothing", stalling the single process for every
  // other tenant; budgeting the bell instead would break it for a
  // legit owner, so the filter moves into the DB. The newest-50k
  // window semantics (sup0232) are preserved exactly: candidates
  // are drawn only from that window (join against the capped
  // newest-id set) and `truncated` still flags a tenant past it
  // (capped count, no metadata read). The predicate is a strict
  // superset of what the JS loop below can count:
  //   - hot columns and not disqualified (NULL qualification is
  //     not disqualified in JS, hence COALESCE), or
  //   - metadata carrying the substring 'requested' when bookings
  //     are allowed for the kind. A pending booking's status value
  //     must appear in the stored JSON text whatever spacing
  //     legacy rows used, so the bare substring cannot miss one;
  //     a tighter '"status":"requested"' needle would silently
  //     drop legacy spaced JSON (security81 spacing lesson) and
  //     hide a real booking. Confirmed bookings (requestedAt),
  //     notes mentioning "requested", completed/snoozed follow-ups
  //     and won/lost CRM rows may cross as candidates and are
  //     filtered exactly in JS below, unchanged. The booking arm
  //     has no disqualified/CRM exclusion: a pending booking on a
  //     closed lead still counts (dash1653/sup0032).
  const hotPredicate = `((buying_intent = 'high' OR lead_score >= 60
          OR qualification_status = 'sales_qualified')
         AND COALESCE(qualification_status, '') <> 'disqualified')`;
  // Order-action requests (status/cancel/refund) are a store signal:
  // the metadata arm only runs for store/unknown kinds, mirroring the
  // booking arm's per-type gate in the opposite direction.
  const candidatePredicate = hotPredicate
    + (bookingAllowed ? ` OR metadata LIKE '%requested%'` : '')
    + (orderAllowed ? ` OR metadata LIKE '%orderRequests%'` : '');
  return `SELECT l.id, l.name, l.email, l.qualification_status, l.lead_score,
            l.buying_intent, l.metadata, l.created_at
     FROM leads l
     JOIN (
       SELECT id FROM leads
       WHERE tenant_id = ?
       ORDER BY created_at DESC
       LIMIT ${LEAD_SCAN_LIMIT}
     ) AS lead_window ON lead_window.id = l.id
     WHERE l.tenant_id = ? AND (${candidatePredicate})
     ORDER BY l.created_at DESC`;
}

interface InboxRows {
  handoffCount: number;
  handoffs: any[];
  unansweredCount: number;
  unanswered: any[];
  businessKind: BusinessKind;
  leads: any[];
  truncatedCount: number;
}

function shapeActionInbox(
  rows: InboxRows,
  options: { limit?: number; now?: Date },
): ActionInbox {
  const now = options.now || new Date();
  const limit = Math.max(1, Math.min(50, Math.floor(options.limit ?? 20) || 20));
  const items: ActionItem[] = [];
  const counts: Record<ActionKind, number> = { handoff: 0, booking: 0, unanswered: 0, followup: 0, order: 0 };

  // ── Pending handoffs ──────────────────────────────────────
  // Counts are exact (COUNT), row fetches bounded: items is sliced to
  // <=50 after a priority-then-recency sort, so the newest 50 per kind
  // is sufficient and a huge backlog no longer loads in full per poll.
  counts.handoff = rows.handoffCount;
  for (const row of rows.handoffs) {
    items.push({
      id: `handoff:${row.id}`,
      kind: 'handoff',
      priority: 'high',
      title: 'Visitor asked for a human',
      detail: String(row.conversation_summary || row.visitor_email || 'Open the agent inbox to reply'),
      href: '/agent',
      createdAt: String(row.created_at),
    });
  }

  // ── Unresolved unanswered questions ───────────────────────
  counts.unanswered = rows.unansweredCount;
  for (const row of rows.unanswered) {
    items.push({
      id: `unanswered:${row.id}`,
      kind: 'unanswered',
      priority: 'normal',
      title: 'Unanswered question',
      detail: String(row.question || '').slice(0, UNANSWERED_QUESTION_MAX),
      href: '/dashboard/unanswered',
      createdAt: String(row.created_at),
    });
  }

  // ── Booking requests + hot-lead follow-ups (from leads) ───
  const bookingAllowed = rows.businessKind !== 'store';
  // Owner words for the hot-lead signal, per kind — same labels as
  // the dashboard's intentLabel. "High buying intent" in the bell
  // was the store wording leaking to clinic/SaaS owners; unknown
  // keeps it (recorded-data rescue, never a guessed label).
  const hotIntentDetail = rows.businessKind === 'booking'
    ? 'High booking intent'
    : rows.businessKind === 'saas' ? 'High demo intent' : 'High buying intent';
  const truncated = rows.truncatedCount > LEAD_SCAN_LIMIT;
  for (const lead of rows.leads) {
    const metadata = parseMetadata(lead.metadata);
    const who = String(lead.name || lead.email || 'New lead');
    // A pending booking request needs a team decision whatever the
    // lead's CRM state: a visitor who books after the follow-up was
    // completed/snoozed (or the lead disqualified) is still waiting
    // on confirmation, and the bookings list shows the request.
    // The follow-up exclusions below gate only the follow-up item.
    const pending = bookingAllowed ? pendingBookings(metadata) : [];
    if (pending.length > 0) {
      // Count requests, as every surface labels it ("booking
      // requests waiting", bookings-list total): one lead can hold
      // two pending requests for different slots. The item stays
      // one per lead — the oldest pending request is the decision
      // that has waited longest.
      counts.booking += pending.length;
      const booking = pending[0];
      items.push({
        id: `booking:${lead.id}:${booking.id || 'request'}`,
        kind: 'booking',
        priority: 'high',
        title: `${bookingCardLabel(booking.kind)} — ${who}`,
        detail: bookingDetail(booking),
        href: '/dashboard/followups',
        createdAt: String(booking.requestedAt || booking.createdAt || lead.created_at),
      });
      continue; // one action per lead; the booking is the urgent one
    }
    // Pending order-action requests (store/unknown only): a customer
    // waiting on a status check or cancel/refund decision, whatever
    // the lead's CRM state — same rule as pending bookings.
    const orderAllowed = rows.businessKind === 'store' || rows.businessKind === 'unknown';
    const pendingOrders: any[] = orderAllowed && Array.isArray(metadata.orderRequests)
      ? metadata.orderRequests.filter((r: any) => r && r.status === 'requested') : [];
    if (pendingOrders.length > 0) {
      counts.order += pendingOrders.length;
      const request = pendingOrders[0];
      const label = request.action === 'cancel_request' ? 'Cancellation request'
        : request.action === 'refund_request' ? 'Refund request' : 'Order status check';
      items.push({
        id: `order:${lead.id}:${request.id || 'request'}`,
        kind: 'order',
        priority: 'high',
        title: `${label} — ${who}`,
        detail: `Order ${request.orderId || ''}`.trim(),
        href: '/dashboard/leads',
        createdAt: String(request.requestedAt || lead.created_at),
      });
      continue;
    }
    if (lead.qualification_status === 'disqualified') continue;
    if (followUpExcluded(metadata, now)) continue;
    // A lead the team closed in the CRM pipeline (won/lost) is not
    // an open follow-up: the pipeline open check, overdue queue and
    // lead scoring all treat won/lost as closed, so the bell must
    // not keep saying "Follow up" for a deal already decided. The
    // booking branch above still runs first — a pending booking
    // request on a closed lead awaits a team decision regardless.
    const crmStage = crmOf({
      metadata, qualificationStatus: lead.qualification_status,
    } as any).stage;
    if (crmStage === 'won' || crmStage === 'lost') continue;
    const hot = lead.buying_intent === 'high' || Number(lead.lead_score) >= 60
      || lead.qualification_status === 'sales_qualified';
    if (hot) {
      counts.followup += 1;
      items.push({
        id: `followup:${lead.id}`,
        kind: 'followup',
        priority: 'normal',
        title: `Follow up — ${who}`,
        detail: lead.buying_intent === 'high'
          ? hotIntentDetail
          : `Lead score ${Number(lead.lead_score) || 0}`,
        href: '/dashboard/followups',
        createdAt: String(lead.created_at),
      });
    }
  }

  items.sort((a, b) =>
    PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]
    || (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));

  return {
    total: counts.handoff + counts.booking + counts.unanswered + counts.followup + counts.order,
    counts,
    items: items.slice(0, limit),
    generatedAt: now.toISOString(),
    truncated,
  };
}

export function getActionInbox(
  db: InboxDb,
  tenantId: string,
  options: { limit?: number; now?: Date } = {},
): ActionInbox {
  const businessKind = resolveTenantBusinessKind(db, tenantId);
  return shapeActionInbox({
    handoffCount: Number((db.prepare(HANDOFF_COUNT_SQL).get(tenantId) as any)?.c || 0),
    handoffs: db.prepare(HANDOFF_ROWS_SQL).all(tenantId) as any[],
    unansweredCount: Number((db.prepare(UNANSWERED_COUNT_SQL).get(tenantId) as any)?.c || 0),
    unanswered: db.prepare(UNANSWERED_ROWS_SQL).all(tenantId) as any[],
    businessKind,
    leads: db.prepare(candidateLeadsSql(businessKind !== 'store', businessKind === 'store' || businessKind === 'unknown'))
      .all(tenantId, tenantId) as any[],
    truncatedCount: Number((db.prepare(TRUNCATED_COUNT_SQL).get(tenantId) as any)?.c || 0),
  }, options);
}

/**
 * Async-pool twin (lat0232): the bell is polled every 30s by every
 * open dashboard, yet all seven reads rode the sync bridge, so an
 * owner's poll froze every visitor chat/health probe behind it.
 * Same SQL, same shaping, same honest-unknown kind failure; a pool
 * read failure propagates to the handler's existing 500 — never a
 * silent sync-bridge retry that re-freezes the loop.
 */
export async function getActionInboxAsync(
  asyncDb: AsyncSqlDatabase,
  tenantId: string,
  options: { limit?: number; now?: Date } = {},
): Promise<ActionInbox> {
  const businessKind = await resolveTenantBusinessKindAsync(asyncDb, tenantId);
  const [handoffCount, handoffs, unansweredCount, unanswered, leads, truncatedCount] =
    await Promise.all([
      asyncDb.get<any>(HANDOFF_COUNT_SQL, [tenantId]),
      asyncDb.query(HANDOFF_ROWS_SQL, [tenantId]),
      asyncDb.get<any>(UNANSWERED_COUNT_SQL, [tenantId]),
      asyncDb.query(UNANSWERED_ROWS_SQL, [tenantId]),
      asyncDb.query(candidateLeadsSql(businessKind !== 'store', businessKind === 'store' || businessKind === 'unknown'), [tenantId, tenantId]),
      asyncDb.get<any>(TRUNCATED_COUNT_SQL, [tenantId]),
    ]);
  return shapeActionInbox({
    handoffCount: Number(handoffCount?.c || 0),
    handoffs: handoffs as any[],
    unansweredCount: Number(unansweredCount?.c || 0),
    unanswered: unanswered as any[],
    businessKind,
    leads: leads as any[],
    truncatedCount: Number(truncatedCount?.c || 0),
  }, options);
}
