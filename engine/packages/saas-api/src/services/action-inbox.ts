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
 * Counts are the real queue sizes; `items` is the newest slice, sorted by
 * priority then recency. Completed or still-snoozed follow-ups and
 * disqualified leads never appear (same exclusion as the follow-up queue).
 */

import { UNANSWERED_QUESTION_MAX } from '@conversation-engine/saas-core';
import { bookingCardLabel } from './booking';
import { resolveTenantBusinessKind } from './order-feed';

export type ActionKind = 'handoff' | 'booking' | 'unanswered' | 'followup';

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
/** Bounded lead scan, mirroring the follow-up queue's own cap. */
const LEAD_SCAN_LIMIT = 1000;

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

function pendingBooking(metadata: Record<string, any>): Record<string, any> | null {
  const requests: any[] = Array.isArray(metadata.bookingRequests) && metadata.bookingRequests.length
    ? metadata.bookingRequests
    : (metadata.booking ? [metadata.booking] : []);
  return requests.find((b) => b && b.status === 'requested') || null;
}

function bookingDetail(booking: Record<string, any>): string {
  const parts = [booking.service, booking.date, booking.time]
    .map((v) => (typeof v === 'string' ? v.trim() : ''))
    .filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Awaiting team confirmation';
}

export function getActionInbox(
  db: InboxDb,
  tenantId: string,
  options: { limit?: number; now?: Date } = {},
): ActionInbox {
  const now = options.now || new Date();
  const limit = Math.max(1, Math.min(50, Math.floor(options.limit ?? 20) || 20));
  const items: ActionItem[] = [];
  const counts: Record<ActionKind, number> = { handoff: 0, booking: 0, unanswered: 0, followup: 0 };

  // ── Pending handoffs ──────────────────────────────────────
  // Counts are exact (COUNT), row fetches bounded: items is sliced to
  // <=50 after a priority-then-recency sort, so the newest 50 per kind
  // is sufficient and a huge backlog no longer loads in full per poll.
  counts.handoff = Number((db.prepare(
    `SELECT COUNT(*) AS c FROM handoff_requests WHERE tenant_id = ? AND status = 'pending'`,
  ).get(tenantId) as any)?.c || 0);
  const handoffs = db.prepare(
    `SELECT id, visitor_email, conversation_summary, created_at
     FROM handoff_requests
     WHERE tenant_id = ? AND status = 'pending'
     ORDER BY created_at DESC LIMIT 50`,
  ).all(tenantId) as any[];
  for (const row of handoffs) {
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
  counts.unanswered = Number((db.prepare(
    `SELECT COUNT(*) AS c FROM unanswered_questions
     WHERE tenant_id = ? AND resolved_at IS NULL
       AND COALESCE(escalation_status, 'none') != 'resolved'`,
  ).get(tenantId) as any)?.c || 0);
  const unanswered = db.prepare(
    `SELECT id, substr(question, 1, ${UNANSWERED_QUESTION_MAX}) AS question, created_at
     FROM unanswered_questions
     WHERE tenant_id = ? AND resolved_at IS NULL
       AND COALESCE(escalation_status, 'none') != 'resolved'
     ORDER BY created_at DESC LIMIT 50`,
  ).all(tenantId) as any[];
  for (const row of unanswered) {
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
  // Per-type gate, same as the engagement funnel's booking stage:
  // booking/demo is an appointment signal, so a known store gets no
  // booking count/item in the bell even if stray booking metadata
  // sits on a lead — and that stray booking must not swallow the
  // lead's hot follow-up. Booking/SaaS/unknown (recorded-data
  // rescue) keep the booking item.
  const businessKind = resolveTenantBusinessKind(db, tenantId);
  const bookingAllowed = businessKind !== 'store';
  // Owner words for the hot-lead signal, per kind — same labels as
  // the dashboard's intentLabel. "High buying intent" in the bell
  // was the store wording leaking to clinic/SaaS owners; unknown
  // keeps it (recorded-data rescue, never a guessed label).
  const hotIntentDetail = businessKind === 'booking'
    ? 'High booking intent'
    : businessKind === 'saas' ? 'High demo intent' : 'High buying intent';
  const leads = db.prepare(
    `SELECT id, name, email, qualification_status, lead_score, buying_intent, metadata, created_at
     FROM leads
     WHERE tenant_id = ?
     ORDER BY created_at DESC
     LIMIT ${LEAD_SCAN_LIMIT}`,
  ).all(tenantId) as any[];
  for (const lead of leads) {
    if (lead.qualification_status === 'disqualified') continue;
    const metadata = parseMetadata(lead.metadata);
    if (followUpExcluded(metadata, now)) continue;
    const who = String(lead.name || lead.email || 'New lead');
    const booking = bookingAllowed ? pendingBooking(metadata) : null;
    if (booking) {
      counts.booking += 1;
      items.push({
        id: `booking:${lead.id}:${booking.id || 'request'}`,
        kind: 'booking',
        priority: 'high',
        title: `${bookingCardLabel(booking.kind)} — ${who}`,
        detail: bookingDetail(booking),
        href: '/dashboard/followups',
        createdAt: String(booking.createdAt || lead.created_at),
      });
      continue; // one action per lead; the booking is the urgent one
    }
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
    total: counts.handoff + counts.booking + counts.unanswered + counts.followup,
    counts,
    items: items.slice(0, limit),
    generatedAt: now.toISOString(),
  };
}
