import { Router, Request, Response } from 'express';
import { randomUUID } from 'crypto';
import {
  LeadRepository, LeadService, WebhookRepository, WebhookDeliveryRepository, ConversationRepository,
  TenantRepository, Lead, QualificationStatus, BuyingIntentLevel,
} from '@conversation-engine/saas-core';
import type { AsyncSqlDatabase } from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { requireJsonObject, validationError, validateUUID } from '../middleware/validate';
import { dispatchLeadWebhook, dispatchLeadWebhookAsync } from '../services/webhook-dispatcher';
import { toCsv } from '../utils/csv-formatter';
import { stripSessionIds } from '../utils/strip-session-ids';
import { isBoundedJsonObject } from '../utils/bounded-json';
import { adminOrOwner, staffOrAbove, isAgentScoped, agentCanAccess } from '../middleware/roles';
import {
  crmOf, validateCrmPatch, hasCrmPatch, applyCrmPatch,
  parseCrmFilter, hasCrmFilter, matchesCrmFilter, scanAllLeadsPagedAsync, CRM_STAGES,
} from '../services/lead-crm';
import {
  buildIcsCalendar, buildReminders, isValidTimezone, zonedTimeToUtc, REMINDER_DELIVERY_NOTE,
  nextBookingSequence,
} from '../services/booking-calendar';
import { buildRevenueAttribution, validateRevenueInput } from '../services/revenue-attribution';
import { resolveTenantBusinessKind, resolveTenantBusinessKindAsync, type BusinessKind } from '../services/order-feed';
import { bookingCardLabel, bookingCtaLabel } from '../services/booking';
import { validateDateRange } from '../services/date-range';
import { explainLeadScore } from '../services/lead-scoring';
import { BOOKING_STATUSES, buildVisitorNotification, notifyVisitor } from '../services/booking-lifecycle';
import { getEmailService, isEmailConfigured, tryConsumeBookingVisitorEmail } from '../services/email';
import {
  claimBulkExport, tryConsumeExport, EXPORT_PER_TENANT_MAX_PER_WINDOW,
} from '../services/export-budget';
import { runReminderDispatchForTenant } from '../services/reminder-dispatch';
import { claimHeavyScan } from '../services/heavy-scan-budget';
import {
  mergeLeadMetadata, recordVisitorNotification, recordVisitorNotificationAsync,
  findBookingCopy, patchBookingCopies,
} from '../services/lead-metadata-merge';

const logger = createLogger('saas-api:leads');

const VALID_QUALIFICATION_STATUSES: QualificationStatus[] = ['unqualified', 'marketing_qualified', 'sales_qualified', 'disqualified'];
const VALID_BUYING_INTENTS: BuyingIntentLevel[] = ['low', 'medium', 'high'];

// No Session ID column (security31): the session id is a bearer
// credential, and this file leaves the building. Lead id in the JSON
// export / dashboard remains the correlation key.
const EXPORT_HEADERS = ['Date', 'Name', 'Email', 'Phone', 'Company', 'Score', 'Status', 'Source', 'Stage', 'Tags', 'Assigned To', 'Next Follow-up'];

function serializeLead(lead: Lead, kind: BusinessKind = 'unknown') {
  return {
    id: lead.id,
    sessionId: lead.sessionId,
    conversationId: lead.conversationId,
    email: lead.email,
    phone: lead.phone,
    name: lead.name,
    company: lead.company,
    qualificationStatus: lead.qualificationStatus,
    leadScore: lead.leadScore,
    buyingIntent: lead.buyingIntent,
    source: lead.source,
    metadata: lead.metadata,
    crm: crmOf(lead),
    scoring: explainLeadScore(lead, new Date(), kind),
    notes: lead.notes,
    createdAt: lead.createdAt,
    updatedAt: lead.updatedAt,
  };
}

function leadToCsvRow(lead: Lead): (string | number)[] {
  return [
    lead.createdAt.slice(0, 10),
    lead.name || '',
    lead.email || '',
    lead.phone || '',
    lead.company || '',
    lead.leadScore,
    lead.qualificationStatus,
    lead.source,
    crmOf(lead).stage,
    crmOf(lead).tags.join('; '),
    crmOf(lead).assignedToEmail || crmOf(lead).assignedToUserId || '',
    crmOf(lead).nextFollowUpAt || '',
  ];
}

export function createLeadRoutes(
  leadRepo: LeadRepository,
  webhookRepo?: WebhookRepository,
  webhookDeliveryRepo?: WebhookDeliveryRepository,
  conversationRepo?: ConversationRepository,
  tenantRepo?: TenantRepository,
  // Optional raw db for the per-type business-kind gate (revenue
  // attribution booking counts). Absent = unknown kind = recorded
  // data rescue, never a guessed gate.
  db?: any,
  asyncDb?: AsyncSqlDatabase | null,
): Router {
  const router = Router();
  // Latency hunt-2353: the assignee membership read rides the async
  // pool when wired (lat2032/lat2232 pattern); exact sync fallback
  // otherwise. No cache, and a pool error lands in the handler catch
  // (500, lead untouched) exactly like a sync throw did.
  const roleForUser = async (tenantId: string, userId: string) => asyncDb && tenantRepo && typeof tenantRepo.roleForUserAsync === 'function'
    ? tenantRepo.roleForUserAsync(asyncDb, tenantId, userId)
    : tenantRepo!.roleForUser(tenantId, userId);
  const leadService = new LeadService(leadRepo);
  // Webhook-trigger write/enqueue seams (sup0632, lat0432 residual):
  // POST /webhook ran upsertLead + dispatchLeadWebhook x2 fully sync
  // on the Atomics.wait bridge (upsert find/insert/requery; each
  // dispatch listByTenant + per-webhook delivery INSERT/requery),
  // freezing every visitor on a staff/CRM burst even though prod
  // already wires asyncDb here. Pool only when asyncDb AND the async
  // twins exist; exact sync fallback otherwise (no pool, or partial
  // repo fakes without twins). Awaited, not chat's fire-and-forget:
  // webhookDeliveriesEnqueued must stay exact, captured enqueues
  // before qualified, and an upsert pool error lands in the handler
  // catch (500) exactly like the sync throw did. Dispatcher failures
  // stay isolated inside dispatchLeadWebhookAsync, as sync dispatch
  // isolated them.
  const upsertLeadViaService = async (
    input: Parameters<LeadService['upsertLead']>[0],
  ) => (asyncDb
    && typeof leadService.upsertLeadAsync === 'function'
    && typeof leadRepo.upsertBySessionAsync === 'function'
    ? leadService.upsertLeadAsync(asyncDb, input)
    : leadService.upsertLead(input));
  const dispatchLeadWebhookTrigger = async (
    tenantId: string,
    eventType: 'lead.captured' | 'lead.qualified',
    payload: Record<string, unknown>,
  ): Promise<number> => {
    if (asyncDb
      && typeof webhookRepo!.listByTenantAsync === 'function'
      && typeof webhookDeliveryRepo!.createAsync === 'function') {
      return dispatchLeadWebhookAsync(
        webhookRepo!, webhookDeliveryRepo!, asyncDb, tenantId, eventType, payload,
      );
    }
    return dispatchLeadWebhook(webhookRepo!, webhookDeliveryRepo!, tenantId, eventType, payload);
  };
  // Webhook-trigger guard reads (hunt0753, sup0632 residual): the
  // leadId lookup and the conversationId tenant check still ran
  // sync findById on the bridge before the pooled upsert/dispatch.
  // Same seam shape: pool only when asyncDb AND the async twin
  // exist, exact sync fallback otherwise; tenant check, 404s and
  // ordering unchanged, a pool error lands in the handler catch
  // (500, nothing written) exactly like the sync throw did.
  // security108: tenant-scoped read — foreign id reads as not found
  // in SQL, not after loading another tenant's lead PII.
  const findLeadById = async (id: string, tenantId: string) => (asyncDb
    && typeof leadRepo.findByIdAsync === 'function'
    ? leadRepo.findByIdAsync(asyncDb, id, tenantId)
    : leadRepo.findById(id, tenantId));
  const findConversationById = async (id: string, tenantId: string) => (asyncDb
    && conversationRepo
    && typeof conversationRepo.findByIdAsync === 'function'
    ? conversationRepo.findByIdAsync(asyncDb, id, tenantId)
    : conversationRepo?.findById(id, tenantId));
  // Business-kind resolve (sup0832, hunt0753 residual): serialize()
  // ran sync resolveTenantBusinessKind on EVERY lead — up to 3 sync
  // bridge reads per POST /webhook, 100 per list page, 10,000 per
  // JSON export — freezing visitors behind staff bursts even though
  // prod wires asyncDb and the twin exists since lat0232. Resolve
  // once per request: pool only when asyncDb with its get twin
  // exists, exact sync fallback otherwise, no db + no pool = honest
  // 'unknown' rescue wording. Pool failure keeps the twin's
  // honest-'unknown' verdict, like the sync unreadable-table path;
  // never a sync retry.
  const resolveKind = async (tenantId: string): Promise<BusinessKind> => (asyncDb
    && typeof (asyncDb as any).get === 'function'
    ? resolveTenantBusinessKindAsync(asyncDb as any, tenantId)
    : db ? resolveTenantBusinessKind(db, tenantId) : 'unknown');
  const serialize = (lead: Lead, kind: BusinessKind) => serializeLead(lead, kind);
  // Assigned-only: a sales agent sees their leads plus the unassigned
  // pickup queue; a teammate's lead is a 404 / absent from lists,
  // exactly like another tenant's. Owner/admin unscoped.
  const leadVisible = (req: Request, lead: Lead) =>
    agentCanAccess(req, crmOf(lead).assignedToUserId);
  // Staff lead reads/writes (sup1032, sup0832 residual): plain list,
  // email lookup, export (up to 10,000 rows), GET/PATCH/DELETE /:id
  // still ran sync on the bridge even though prod wires asyncDb and
  // findById/updateLead twins exist since lat0153 (searchLeads and
  // delete twins added with this slice). Same seam shape: pool only
  // when asyncDb AND the async twin exist, exact sync fallback
  // otherwise; a pool error lands in the handler catch (500) exactly
  // like the sync throw did, never a sync retry. The CRM-filtered
  // list, pipeline, bookings and revenue scans ride the same seam
  // via scanAllLeadsPagedAsync below (hunt1153); admin-router scans
  // and the single-booking deep scan stay sync — residuals.
  const searchLeads = async (
    tenantId: string,
    params: Parameters<LeadRepository['searchLeads']>[1],
  ) => (asyncDb
    && typeof (asyncDb as any).get === 'function'
    && typeof (asyncDb as any).query === 'function'
    && typeof leadRepo.searchLeadsAsync === 'function'
    ? leadRepo.searchLeadsAsync(asyncDb, tenantId, params)
    : leadRepo.searchLeads(tenantId, params));
  const findLeadByEmail = async (tenantId: string, email: string) => (asyncDb
    && typeof (asyncDb as any).get === 'function'
    && typeof leadRepo.findByEmailAsync === 'function'
    ? leadRepo.findByEmailAsync(asyncDb, tenantId, email)
    : leadRepo.findByEmail(tenantId, email));
  const updateLead = async (id: string, tenantId: string, updates: Partial<Lead>) => (asyncDb
    && typeof (asyncDb as any).get === 'function'
    && typeof (asyncDb as any).run === 'function'
    && typeof leadRepo.updateLeadAsync === 'function'
    ? leadRepo.updateLeadAsync(asyncDb, id, tenantId, updates)
    : leadRepo.updateLead(id, tenantId, updates));
  const deleteLead = async (id: string, tenantId: string) => (asyncDb
    && typeof (asyncDb as any).run === 'function'
    && typeof leadRepo.deleteAsync === 'function'
    ? leadRepo.deleteAsync(asyncDb, id, tenantId)
    : leadRepo.delete(id, tenantId));
  // Paged lead scans (hunt1153, lat1032 residual): CRM-filtered
  // list, pipeline, bookings/calendar/reminders and revenue paged
  // up to 50 pages x 1000 rows sync via scanAllLeadsPaged — the
  // heaviest owner-dashboard reads in this router — though prod
  // wires asyncDb and searchLeadsAsync exists. Drive the async
  // twin with the searchLeads seam above, so pool-vs-sync choice,
  // SQL, ordering, page cap and truncated flag are identical by
  // construction; a pool error lands in the handler catch (500,
  // no partial data) exactly like the sync throw, never a retry.
  const scanLeads = (tenantId: string, baseFilters: Record<string, unknown> = {}) =>
    scanAllLeadsPagedAsync(
      (t, params) => searchLeads(t, params as Parameters<LeadRepository['searchLeads']>[1]),
      tenantId, baseFilters,
    );
  // Booking decision writes (hunt0253, hunt0153 residual): PATCH
  // /bookings/:id persisted the decision and then the visitor
  // notification outcome with two synchronous CAS merges (read + CAS
  // update + re-read each) on the Atomics.wait bridge, freezing
  // concurrent visitor chats behind a dashboard confirm/decline
  // during a Neon stall, though prod wires asyncDb here and
  // mergeLeadMetadataAsync exists since lat1632. Same seam shape:
  // pool only when complete (asyncDb get+run AND the merge twin,
  // the lat1632 completeness rule), exact sync arm otherwise
  // (partial pool included); a pool error lands in the handler
  // catch (500, decision unpersisted, no email sent) exactly like
  // the sync throw did, never a sync retry.
  const bookingMergePoolComplete = !!(asyncDb
    && typeof (asyncDb as any).get === 'function'
    && typeof (asyncDb as any).run === 'function'
    && typeof leadRepo.mergeLeadMetadataAsync === 'function');
  const mergeBookingMetadata = async (
    leadId: string, tenantId: string,
    mutate: (metadata: Record<string, any>) => Record<string, any> | null,
  ) => (bookingMergePoolComplete
    ? leadRepo.mergeLeadMetadataAsync(asyncDb!, leadId, tenantId, mutate)
    : mergeLeadMetadata(leadRepo, leadId, tenantId, mutate));
  const recordBookingNotification = async (
    leadId: string, tenantId: string, bookingId: string,
    outcome: { forStatus: string }, expectedDecidedAt?: string | null,
  ) => (bookingMergePoolComplete
    ? recordVisitorNotificationAsync(
      (id, t, mutate) => leadRepo.mergeLeadMetadataAsync(asyncDb!, id, t, mutate),
      leadId, tenantId, bookingId, outcome, expectedDecidedAt)
    : recordVisitorNotification(
      leadRepo, leadId, tenantId, bookingId, outcome, expectedDecidedAt));

  // Bulk lead PII: staff and above (viewer is read-only, no bulk PII).
  router.get('/', staffOrAbove(), async (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const page = Math.max(1, parseInt(req.query.page as string) || 1);
      const limit = Math.min(Math.max(1, parseInt(req.query.limit as string) || 20), 100);
      const status = req.query.status as string | undefined;
      const email = req.query.email as string | undefined;
      const search = req.query.search as string | undefined;
      const minScore = req.query.minScore !== undefined ? parseInt(req.query.minScore as string, 10) : undefined;
      const startDate = req.query.startDate as string | undefined;
      const endDate = req.query.endDate as string | undefined;
      const { filter: crmFilter, error: crmError } = parseCrmFilter(req.query as Record<string, any>);
      if (crmError) return res.status(400).json({ error: crmError });

      const agentScoped = isAgentScoped(req);
      let result: { leads: Lead[]; total: number };
      // CRM-filtered totals cover the bounded scan only; past the
      // bound truncated/scannedLeads/totalLeads say so instead of
      // `total` posing as the exact filtered count (hunt0553).
      let scanCoverage = { truncated: false, scannedLeads: 0, totalLeads: 0 };
      if (hasCrmFilter(crmFilter) || agentScoped) {
        // CRM fields live in metadata, so filter before paginating —
        // over every lead, paged (dash0153): a newest-1000 scan dropped
        // older stage/overdue matches from both list and total.
        // Heavy-scan budget (security82): claimed after validation,
        // before the 50k scan; the plain paginated list stays free.
        if (!claimHeavyScan(req, res)) return;
        const scan = await scanLeads(tenantId, {
          status, search, minScore, startDate, endDate,
        });
        const matched = scan.leads
          .filter(l => leadVisible(req, l))
          .filter(l => matchesCrmFilter(l, crmFilter, (req.user as any)?.sub));
        result = { leads: matched.slice((page - 1) * limit, page * limit), total: matched.length };
        scanCoverage = {
          truncated: scan.truncated,
          scannedLeads: scan.leads.length,
          totalLeads: scan.total,
        };
      } else if (email) {
        const byEmail = await findLeadByEmail(tenantId, email);
        result = {
          leads: byEmail ? [byEmail] : [],
          total: byEmail ? 1 : 0,
        };
        scanCoverage = { truncated: false, scannedLeads: result.total, totalLeads: result.total };
      } else {
        result = await searchLeads(tenantId, {
          status, search, minScore, startDate, endDate, page, limit,
        });
        scanCoverage = { truncated: false, scannedLeads: result.total, totalLeads: result.total };
      }

      const kind = await resolveKind(tenantId);
      res.json({
        leads: result.leads.map((lead) => serialize(lead, kind)),
        total: result.total,
        page,
        limit,
        ...scanCoverage,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'List leads failed');
      res.status(500).json({ error: 'Failed to list leads' });
    }
  });


  // CRM-lite pipeline summary: stage counts, overdue follow-ups and
  // unassigned open leads over a bounded scan. Includes recorded /
  // expected revenue totals, so staff-or-above like the lead list and
  // revenue-attribution routes (viewer must not read money totals).
  router.get('/pipeline', staffOrAbove(), async (req: Request, res: Response) => {
    try {
      // Paged scan to the shared 50k bound (hunt0453): the newest-1000
      // read capped stage/overdue/unassigned/value counts as exact
      // past 1000 leads — its truncated flag reached no dashboard
      // surface. Past the bound, truncated still says so honestly.
      if (!claimHeavyScan(req, res)) return;
      const scan = await scanLeads(req.tenantId!);
      const leads = scan.leads.filter(l => leadVisible(req, l));
      const total = isAgentScoped(req) ? leads.length : scan.total;
      const stages: Record<string, number> = Object.fromEntries(CRM_STAGES.map(s => [s, 0]));
      let overdue = 0;
      let unassignedOpen = 0;
      const expectedOpenByCurrency = new Map<string, number>();
      const recordedByCurrency = new Map<string, number>();
      let leadsWithValue = 0;
      const now = new Date().toISOString();
      for (const lead of leads) {
        const crm = crmOf(lead);
        stages[crm.stage]++;
        const open = crm.stage !== 'won' && crm.stage !== 'lost';
        if (open && crm.nextFollowUpAt && crm.nextFollowUpAt < now) overdue++;
        if (open && !crm.assignedToUserId) unassignedOpen++;
        const scoring = explainLeadScore(lead);
        if (scoring.value) {
          leadsWithValue++;
          const map = scoring.value.basis === 'recorded_revenue'
            ? recordedByCurrency : expectedOpenByCurrency;
          if (scoring.value.basis === 'recorded_revenue' || open) {
            map.set(scoring.value.currency,
              Math.round(((map.get(scoring.value.currency) || 0) + scoring.value.amount) * 100) / 100);
          }
        }
      }
      res.json({
        stages, overdue, unassignedOpen, scanned: leads.length, total,
        truncated: scan.total > scan.leads.length,
        // Value is only what was recorded or team-entered, per currency;
        // currencies are never summed together and scores never imply money.
        value: {
          expectedOpenByCurrency: [...expectedOpenByCurrency.entries()].map(([currency, amount]) => ({ currency, amount })),
          recordedByCurrency: [...recordedByCurrency.entries()].map(([currency, amount]) => ({ currency, amount })),
          leadsWithValue,
          coveragePct: leads.length ? Math.round((leadsWithValue / leads.length) * 1000) / 10 : null,
        },
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Lead pipeline summary failed');
      res.status(500).json({ error: 'Failed to load lead pipeline' });
    }
  });

  // Booking requests collected by the widget (demo / appointment /
  // Booking requests carry visitor name/contact PII: staff and above only.
  // table), stored on tenant-scoped leads. A request starts as
  // "requested" — nothing is auto-confirmed — and the team then moves
  // it through its lifecycle (confirmed / declined, or back to
  // requested to reopen) from the dashboard. The decision is persisted
  // on every stored copy of the booking (metadata.bookingRequests and
  // the legacy metadata.booking) so the list, a later widget turn and
  // any re-read all agree on the status.
  type BookingStatus = typeof BOOKING_STATUSES[number];

  function bookingCopies(lead: Lead): any[] {
    const metadata: any = lead.metadata || {};
    if (Array.isArray(metadata.bookingRequests) && metadata.bookingRequests.length) {
      return metadata.bookingRequests;
    }
    return metadata.booking ? [metadata.booking] : [];
  }

  function serializeBooking(lead: Lead, booking: any) {
    return {
      id: booking.id || lead.id,
      leadId: lead.id,
      kind: booking.kind || null,
      label: bookingCardLabel(booking.kind),
      ctaLabel: bookingCtaLabel(booking.kind),
      status: booking.status as BookingStatus,
      name: booking.name || lead.name || null,
      contact: booking.contact || lead.email || lead.phone || null,
      email: booking.email || lead.email || null,
      phone: booking.phone || lead.phone || null,
      date: booking.date || null,
      dateText: booking.dateText || null,
      time: booking.time || null,
      service: booking.service || null,
      partySize: booking.partySize || null,
      qualification: booking.qualification || null,
      sessionId: lead.sessionId,
      requestedAt: booking.requestedAt || lead.createdAt,
      decidedAt: booking.decidedAt || null,
      decidedBy: booking.decidedBy || null,
      timezone: booking.timezone || null,
      reminders: Array.isArray(booking.reminders) ? booking.reminders : [],
      declineReason: booking.declineReason || null,
      visitorNotification: booking.visitorNotification || null,
      source: booking.source || null,
      createdAt: lead.createdAt,
    };
  }

  async function collectBookings(tenantId: string, req?: Request) {
    return (await collectBookingsWithScan(tenantId, req)).bookings;
  }

  // Bookings live on leads, scanned paged to the shared 50k bound.
  // Past the bound the oldest requests are absent — scannedLeads /
  // totalLeads / truncated say so instead of `total` posing as the
  // whole queue (hunt0453; the list/reminders had no flag at all).
  async function collectBookingsWithScan(tenantId: string, req?: Request) {
    const scan = await scanLeads(tenantId);
    const leads = req ? scan.leads.filter(l => leadVisible(req, l)) : scan.leads;
    const bookings: ReturnType<typeof serializeBooking>[] = [];
    for (const lead of leads) {
      for (const booking of bookingCopies(lead)) {
        if (!booking || !BOOKING_STATUSES.includes(booking.status)) continue;
        bookings.push(serializeBooking(lead, booking));
      }
    }
    // Pending requests first (they need a decision), then by preferred slot.
    const rank = (b: { status: string }) => (b.status === 'requested' ? 0 : 1);
    bookings.sort((a, b) =>
      rank(a) - rank(b) ||
      `${a.date || ''} ${a.time || ''}`.localeCompare(`${b.date || ''} ${b.time || ''}`) ||
      String(a.requestedAt).localeCompare(String(b.requestedAt)));
    return {
      bookings,
      scannedLeads: leads.length,
      totalLeads: scan.total,
      truncated: scan.truncated,
    };
  }

  // Single-booking lookup (PATCH decision, calendar export) must be
  // exact, not scan-bounded (hunt0553): the newest-50k scan 404'd
  // the oldest recorded booking, so the owner could never confirm,
  // decline or export it. But paging the whole tenant into JS on
  // every lookup is the scan-bound class security80 deferred
  // (security81): a staff token looping a nonexistent id forced a
  // full-tenant paging per request, bypassing the bulk-export
  // budget the whole-list calendar pays for the same scan.
  // Order: legacy lead-id hit, then tenant-scoped metadata-needle
  // candidates verified exactly (legit recent AND ancient bookings
  // resolve with no paging and no budget), and only a candidate
  // miss — nonexistent id, or legacy metadata whose JSON spacing
  // differs — may page until found/exhausted, claiming the SAME
  // security80 bulk-export budget first so alternating bulk
  // exports and deep misses cannot multiply the allowance. Past
  // the budget the deep scan stops (429) while candidate-hit
  // downloads/decisions keep working.
  class BookingDeepScanBudgetError extends Error {
    constructor(public retryAfterSec: number) {
      super('booking deep-scan budget exhausted');
    }
  }
  function findLeadWithBooking(tenantId: string, bookingId: string): Lead | null {
    const matches = (lead: Lead) => bookingCopies(lead).some(
      (b: any) => b && (b.id || lead.id) === bookingId
        && BOOKING_STATUSES.includes(b.status),
    );
    // Legacy bookings carry the lead id as their id.
    const byId = leadRepo.findById(bookingId, tenantId); // security108: scoped read
    if (byId && byId.tenantId === tenantId && matches(byId)) return byId;
    const candidate = leadRepo.findBookingCandidates(tenantId, bookingId).find(matches);
    if (candidate) return candidate;
    const claim = tryConsumeExport(tenantId);
    if (!claim.allowed) throw new BookingDeepScanBudgetError(claim.retryAfterSec);
    for (let page = 1; ; page += 1) {
      const { leads, total } = leadRepo.searchLeads(tenantId, { page, limit: 1000, maxLimit: 1000 });
      const hit = leads.find(matches);
      if (hit) return hit;
      if (!leads.length || page * 1000 >= total) return null;
    }
  }
  // 429 writer for the deep-scan budget, mirroring claimBulkExport.
  function sendDeepScan429(res: Response, err: BookingDeepScanBudgetError) {
    res.setHeader('RateLimit-Limit', String(EXPORT_PER_TENANT_MAX_PER_WINDOW));
    res.setHeader('RateLimit-Remaining', '0');
    res.setHeader('Retry-After', String(err.retryAfterSec));
    res.setHeader('RateLimit-Reset', String(err.retryAfterSec));
    // Ops 2353: coded body + retryAfterSeconds (export-budget twin).
    return res.status(429).json({
      error: 'Too many booking lookups right now. Please wait a few minutes and try again.',
      code: 'BOOKING_LOOKUP_RATE_LIMITED',
      retryAfterSeconds: err.retryAfterSec,
    });
  }

  router.get('/bookings', staffOrAbove(), async (req: Request, res: Response) => {
    try {
      const kind = typeof req.query.kind === 'string' ? req.query.kind : undefined;
      const status = typeof req.query.status === 'string' ? req.query.status : undefined;
      if (status && !BOOKING_STATUSES.includes(status as BookingStatus)) {
        return res.status(400).json({ error: `status must be one of: ${BOOKING_STATUSES.join(', ')}` });
      }
      // Heavy-scan budget (security82): same 50k scan the whole-list
      // calendar .ics pays the security80 export budget for; claimed
      // after validation so junk status consumes nothing.
      if (!claimHeavyScan(req, res)) return;
      const scan = await collectBookingsWithScan(req.tenantId!, req);
      const bookings = scan.bookings
        .filter(b => (!kind || b.kind === kind) && (!status || b.status === status));
      res.json({
        bookings, total: bookings.length,
        scannedLeads: scan.scannedLeads, totalLeads: scan.totalLeads,
        truncated: scan.truncated,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'List booking requests failed');
      res.status(500).json({ error: 'Failed to list booking requests' });
    }
  });

  // Calendar sync: .ics export for one booking or the whole list.
  // Staff-only and no-store: events carry visitor name/contact PII.
  function sendIcs(res: Response, bookings: any[], filename: string) {
    const { ics, included, skipped } = buildIcsCalendar(bookings, { calendarName: 'BurFlow bookings' });
    res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
    // security154: the single-booking filename embeds the stored
    // booking id — a quote/CRLF in a legacy/imported id broke the
    // Content-Disposition header (or 500'd setHeader). Keep only
    // filename-safe characters; ordinary ids are unchanged.
    const safeFilename = filename.replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 120);
    res.setHeader('Content-Disposition', `attachment; filename="${safeFilename}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Calendar-Events', String(included));
    res.setHeader('X-Calendar-Skipped', String(skipped));
    return res.send(ics);
  }

  router.get('/bookings/calendar.ics', staffOrAbove(), async (req: Request, res: Response) => {
    try {
      const status = typeof req.query.status === 'string' ? req.query.status : 'confirmed';
      if (status !== 'all' && !BOOKING_STATUSES.includes(status as BookingStatus)) {
        return res.status(400).json({ error: `status must be one of: ${BOOKING_STATUSES.join(', ')}, all` });
      }
      // Bulk export budget (security80): claimed after validation,
      // before the 50k-lead scan; junk status consumes nothing.
      if (!claimBulkExport(req, res)) return;
      const scan = await collectBookingsWithScan(req.tenantId!, req);
      const bookings = scan.bookings
        .filter(b => status === 'all' || b.status === status);
      res.setHeader('X-Scan-Truncated', String(scan.truncated));
      return sendIcs(res, bookings, 'burflow-bookings.ics');
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Booking calendar export failed');
      return res.status(500).json({ error: 'Failed to export booking calendar' });
    }
  });

  router.get('/bookings/:id/calendar.ics', staffOrAbove(), (req: Request, res: Response) => {
    try {
      const bookingLead = findLeadWithBooking(req.tenantId!, String(req.params.id));
      const bookingCopy = bookingLead
        ? bookingCopies(bookingLead).find((b: any) => b && (b.id || bookingLead.id) === String(req.params.id))
        : null;
      const booking = bookingLead && bookingCopy && leadVisible(req, bookingLead)
        ? serializeBooking(bookingLead, bookingCopy) : null;
      if (!booking) return res.status(404).json({ error: 'Booking request not found' });
      if (!booking.date || !booking.time) {
        return res.status(422).json({ error: 'Booking has no preferred date/time to put on a calendar' });
      }
      return sendIcs(res, [booking], `burflow-booking-${booking.id}.ics`);
    } catch (err: any) {
      if (err instanceof BookingDeepScanBudgetError) return sendDeepScan429(res, err);
      createContextLogger(logger).error({ err }, 'Booking calendar export failed');
      return res.status(500).json({ error: 'Failed to export booking calendar' });
    }
  });

  // Reminder queue across confirmed bookings, with each entry's real
  // status (queued/sent/failed/expired/cancelled) from the scheduler.
  router.get('/bookings/reminders', staffOrAbove(), async (req: Request, res: Response) => {
    try {
      if (!claimHeavyScan(req, res)) return;
      const scan = await collectBookingsWithScan(req.tenantId!, req);
      const reminders = scan.bookings
        .flatMap(b => (Array.isArray(b.reminders) ? b.reminders : []))
        .filter((r: any) => r && r.status !== 'cancelled')
        .sort((a: any, b: any) => String(a.dueAtUtc || a.dueLocal).localeCompare(String(b.dueAtUtc || b.dueLocal)));
      res.json({
        reminders, total: reminders.length, deliveryNote: REMINDER_DELIVERY_NOTE,
        scannedLeads: scan.scannedLeads, totalLeads: scan.totalLeads,
        truncated: scan.truncated,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'List booking reminders failed');
      res.status(500).json({ error: 'Failed to list booking reminders' });
    }
  });

  // Reminder dispatch: send due reminders for confirmed bookings and
  // record sent/failed per entry. Staff-triggered manual run of the
  // same dispatch the startup scheduler ticks (consent/STOP gate,
  // claim-before-send idempotency, email-not-configured skip).
  // Manual dispatch sends reminders tenant-wide, so it is an
  // admin/owner action; the scheduler tick is unaffected.
  router.post('/bookings/reminders/run', adminOrOwner(), async (req: Request, res: Response) => {
    try {
      // Heavy-scan budget (security82): manual run only — the
      // scheduler tick calls dispatch directly and is untouched, so
      // a looping staff token can no longer queue 50k scans ahead
      // of other tenants' ticks on the serialised reminder chain.
      if (!claimHeavyScan(req, res)) return;
      const result = await runReminderDispatchForTenant({
        leadRepo,
        // sup1432: manual run's 50-page lead scan rides the pool
        // when complete (same condition as the searchLeads seam
        // above); absent seam = dispatch's exact sync scan. Pool
        // error lands in the handler catch (500), no sync retry.
        searchLeadsAsync: asyncDb
          && typeof (asyncDb as any).get === 'function'
          && typeof (asyncDb as any).query === 'function'
          && typeof leadRepo.searchLeadsAsync === 'function'
          ? (tenantId, params) => leadRepo.searchLeadsAsync(
            asyncDb, tenantId,
            params as Parameters<LeadRepository['searchLeads']>[1])
          : undefined,
        // sup1632: claim/outcome/patch CAS merges ride the pool
        // when complete; absent seam = exact sync merge. Pool
        // error lands in the handler catch (500), no sync retry.
        mergeLeadMetadataAsync: asyncDb
          && typeof (asyncDb as any).get === 'function'
          && typeof (asyncDb as any).run === 'function'
          && typeof leadRepo.mergeLeadMetadataAsync === 'function'
          ? (leadId, tenantId, mutate) => leadRepo.mergeLeadMetadataAsync(
            asyncDb, leadId, tenantId, mutate)
          : undefined,
        send: (payload) => getEmailService().send(payload),
        emailConfigured: isEmailConfigured,
        replyToForTenant: (tenantId) => tenantRepo?.findById(tenantId)?.notificationEmail,
        businessNameForTenant: (tenantId) => tenantRepo?.findById(tenantId)?.name,
      }, req.tenantId!);
      res.json(result);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Reminder dispatch failed');
      res.status(500).json({ error: 'Failed to dispatch reminders' });
    }
  });

  // ROI centre: assisted revenue from values recorded on leads only.
  router.get('/revenue-attribution', staffOrAbove(), async (req: Request, res: Response) => {
    try {
      const startDate = typeof req.query.startDate === 'string' ? req.query.startDate : undefined;
      const endDate = typeof req.query.endDate === 'string' ? req.query.endDate : undefined;
      const invalid = validateDateRange(startDate, endDate);
      if (invalid) return res.status(400).json(invalid);
      // Heavy-scan budget (security82): 10k read + 50k booking scan.
      if (!claimHeavyScan(req, res)) return;
      const CAP = 10000;
      const found = await searchLeads(req.tenantId!, { page: 1, limit: CAP, maxLimit: CAP });
      const leads = found.leads.filter(l => leadVisible(req, l));
      const total = isAgentScoped(req) ? leads.length : found.total;
      res.json(buildRevenueAttribution(leads, await collectBookings(req.tenantId!, req), {
        startDate, endDate, truncated: total > leads.length,
        scannedLeads: leads.length, totalLeads: total,
        // Known store: no booking/demo counts in the ROI funnel.
        includeBookings: (await resolveKind(req.tenantId!)) !== 'store',
      }));
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Revenue attribution failed');
      res.status(500).json({ error: 'Failed to load revenue attribution' });
    }
  });

  // Confirm / decline / reopen one booking request. Tenant-scoped: a
  // booking id from another workspace is a 404, never a cross-tenant write.
  router.patch('/bookings/:id', staffOrAbove(), requireJsonObject, async (req: Request, res: Response) => {
    try {
      const status = (req.body || {}).status;
      if (!BOOKING_STATUSES.includes(status)) {
        return res.status(400).json({ error: `status must be one of: ${BOOKING_STATUSES.join(', ')}` });
      }
      const bookingId = String(req.params.id);
      // Only a submitted request can be decided. A collecting draft or
      // a cancelled tombstone was confirmable here, resurrecting a
      // booking the visitor never finished / explicitly dropped.
      // Exact lookup (hunt0553): a 50k-bounded scan 404'd the oldest
      // recorded booking past the bound.
      const lead = findLeadWithBooking(req.tenantId!, bookingId);
      if (!lead || !leadVisible(req, lead)) return res.status(404).json({ error: 'Booking request not found' });
      const current = bookingCopies(lead).find((b: any) => b && (b.id || lead.id) === bookingId);

      const timezoneInput = (req.body || {}).timezone;
      const dateInput = (req.body || {}).date;
      const timeInput = (req.body || {}).time;
      if (dateInput !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(String(dateInput))) {
        return res.status(400).json({ error: 'date must be yyyy-mm-dd', field: 'date' });
      }
      if (dateInput !== undefined) {
        // Regex alone accepted 2026-02-31, which then queued reminders
        // for a day that does not exist.
        const [y, m, d] = String(dateInput).split('-').map(Number);
        const probe = new Date(Date.UTC(y, m - 1, d));
        if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) {
          return res.status(400).json({ error: 'date must be a real calendar date', field: 'date' });
        }
      }
      if (timeInput !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(timeInput))) {
        return res.status(400).json({ error: 'time must be HH:MM 24h', field: 'time' });
      }
      const declineReason = typeof (req.body || {}).declineReason === 'string'
        ? String((req.body || {}).declineReason).slice(0, 500) : undefined;
      if (timezoneInput !== undefined && timezoneInput !== null && !isValidTimezone(timezoneInput)) {
        return res.status(400).json({ error: 'timezone must be a valid IANA timezone, e.g. Asia/Karachi', field: 'timezone' });
      }
      const now = new Date().toISOString();
      const actor = (req.user as any)?.email || (req.user as any)?.sub || null;
      const decide = (booking: any) => {
        const decided = {
          ...booking,
          status,
          // Reschedule: explicit date/time replaces the slot.
          date: dateInput !== undefined ? dateInput : booking.date,
          time: timeInput !== undefined ? timeInput : booking.time,
          declineReason: status === 'declined' ? (declineReason ?? booking.declineReason ?? null) : null,
          // Timezone preserve: staff browser tz must never clobber the
          // visitor's captured tz. Only fill when booking has none, or
          // staff explicitly overrides with timezoneOverride:true.
          timezone: (req.body || {}).timezoneOverride === true && timezoneInput !== undefined
            ? timezoneInput
            : (booking.timezone || timezoneInput || null),
          decidedAt: status === 'requested' ? null : now,
          decidedBy: status === 'requested' ? null : actor,
          statusHistory: [
            ...(Array.isArray(booking.statusHistory) ? booking.statusHistory : []),
            { status, at: now, by: actor },
          ],
          // ICS SEQUENCE counter (security56): stored history is
          // capped at the newest 50, so the counter — not the
          // history length — carries SEQUENCE monotonically.
          sequence: nextBookingSequence(booking),
        };
        // Confirming (or rescheduling) queues reminders for the
        // scheduler; declining/reopening stands them down.
        decided.reminders = buildReminders({
          ...decided,
          email: decided.email || lead.email || null,
          phone: decided.phone || lead.phone || null,
        }, new Date(now));
        return decided;
      };
      // Idempotent re-decision: double-clicking Confirm appended a
      // second history entry, bumped the calendar SEQUENCE and rebuilt
      // reminders. Same status + same timezone is a no-op.
      const nextTimezone = (req.body || {}).timezoneOverride === true && timezoneInput !== undefined
        ? timezoneInput : (current.timezone || timezoneInput || null);
      const slotChanged = (dateInput !== undefined && dateInput !== current.date)
        || (timeInput !== undefined && timeInput !== current.time);
      const declineChanged = status === 'declined' && declineReason !== undefined
        && declineReason !== (current.declineReason || null);
      if (current.status === status && (current.timezone || null) === nextTimezone && !slotChanged && !declineChanged) {
        return res.json({ booking: serializeBooking(lead, current) });
      }
      // Lifecycle guard: terminal bookings cannot be resurrected and
      // a declined/cancelled booking must reopen before confirming,
      // so history/notifications never claim an impossible path.
      const ALLOWED: Record<string, string[]> = {
        requested: ['requested', 'confirmed', 'declined', 'cancelled'],
        confirmed: ['requested', 'confirmed', 'declined', 'cancelled', 'completed', 'no_show'],
        declined: ['requested', 'declined', 'confirmed'],
        cancelled: ['requested', 'cancelled', 'confirmed'],
        completed: ['completed'],
        no_show: ['no_show', 'requested'],
      };
      if (!(ALLOWED[current.status] || []).includes(status)) {
        return res.status(409).json({ error: `Cannot move a ${current.status} booking to ${status}` });
      }
      // Confirming/rescheduling into the past emails the visitor a
      // confirmation for a slot that already happened and queues
      // reminders that can only expire. Decline/cancel/complete a
      // past slot stays allowed.
      if (status === 'confirmed' || (slotChanged && status === 'requested')) {
        const slotDate = dateInput !== undefined ? dateInput : current.date;
        const slotTime = timeInput !== undefined ? timeInput : current.time;
        const slotTz = nextTimezone && isValidTimezone(nextTimezone) ? nextTimezone : null;
        if (slotDate && slotTime) {
          const slotUtc = slotTz ? zonedTimeToUtc(slotDate, slotTime, slotTz)
            : new Date(`${slotDate}T${slotTime}:00Z`);
          // No timezone known: allow a 48h window so a visitor ahead
          // of UTC is never rejected on zone grounds (demo-form rule).
          const floor = Date.now() - (slotTz ? 0 : 48 * 60 * 60 * 1000);
          if (slotUtc && slotUtc.getTime() < floor) {
            return res.status(400).json({ error: 'That slot is in the past — pick a future date/time', field: 'date' });
          }
        }
      }
      // Persist the decision BEFORE notifying: emailing a
      // confirmation that then failed to save told the visitor the
      // opposite of what the dashboard showed. The write is a
      // compare-and-swap merge on fresh metadata, guarded on the
      // booking still being in the state the lifecycle checks above
      // ran against: a concurrent decision (another staff member, a
      // reminder claim) is never overwritten by this stale copy.
      let updatedBooking: any = null;
      let decisionConflict = false;
      const decision = await mergeBookingMetadata(lead.id, req.tenantId!, (metadata) => {
        const fresh = findBookingCopy(metadata, lead.id, bookingId);
        if (!fresh) return null;
        if (fresh.status !== current.status) { decisionConflict = true; return null; }
        // Decide once and write the same object to every stored
        // copy; deciding each copy separately let histories diverge.
        updatedBooking = decide(fresh);
        patchBookingCopies(metadata, lead.id, bookingId, () => updatedBooking);
        return metadata;
      });
      if (!decision.applied) {
        if (decisionConflict) {
          return res.status(409).json({
            error: 'This booking changed while you were deciding — refresh and try again',
          });
        }
        return res.status(404).json({ error: 'Booking request not found' });
      }
      const persisted = decision.lead!;

      // Visitor notification: confirm/decline/cancel/reschedule must
      // reach the visitor, not only the dashboard. Outcome recorded
      // honestly (sent/failed/no_email/not_configured) on the booking.
      if (['confirmed', 'declined', 'cancelled'].includes(status) || slotChanged || declineChanged) {
        let businessName: string | null = null;
        let replyTo: string | null = null;
        try {
          const tenant = tenantRepo?.findById(req.tenantId!);
          businessName = tenant?.name || null;
          // Visitor replies land in the tenant inbox, not BurFlow's.
          replyTo = tenant?.notificationEmail || null;
        } catch { /* generic */ }
        const notifyBooking = {
          ...updatedBooking,
          email: updatedBooking.email || lead.email || null,
          rescheduledFrom: slotChanged ? { date: current.date, time: current.time } : null,
        };
        // Flood ceiling (security76): decision flip-flops / decline-
        // reason churn email the visitor-supplied address every flip.
        // Claim per-recipient + global slots only when a real send is
        // about to happen (no-email / not-configured consume nothing);
        // past the ceiling the decision above still persists and the
        // outcome records rate_limited honestly.
        const pendingPayload = buildVisitorNotification(notifyBooking, businessName, { replyTo });
        const outcome = pendingPayload && isEmailConfigured()
          && !tryConsumeBookingVisitorEmail(pendingPayload.to)
          ? {
            channel: 'email' as const,
            status: 'rate_limited' as const,
            at: new Date().toISOString(),
            forStatus: notifyBooking.status,
          }
          : await notifyVisitor(
            notifyBooking,
            (payload) => getEmailService().send(payload),
            businessName,
            new Date(),
            isEmailConfigured(),
            { replyTo },
          );
        // Merge ONLY the outcome into the fresh booking, and only if
        // this exact decision is still current. The email await is a
        // window where another staff member can cancel/reschedule or
        // a reminder claim can land; writing back the pre-await
        // metadata resurrected the old status over theirs.
        const recorded = await recordBookingNotification(
          lead.id, req.tenantId!, bookingId, outcome, updatedBooking.decidedAt);
        if (recorded.applied) {
          updatedBooking = { ...updatedBooking, visitorNotification: outcome };
          return res.json({ booking: serializeBooking(recorded.lead || persisted, updatedBooking) });
        }
        // Newer state won during the await: report what is actually
        // stored now, not the decision this request made.
        const freshLead = recorded.lead || leadRepo.findById(lead.id, req.tenantId!) || persisted; // security108: scoped read
        const freshBooking = findBookingCopy(freshLead.metadata, lead.id, bookingId);
        return res.json({
          booking: serializeBooking(freshLead, freshBooking || updatedBooking),
        });
      }
      res.json({ booking: serializeBooking(persisted, updatedBooking) });
    } catch (err: any) {
      if (err instanceof BookingDeepScanBudgetError) return sendDeepScan429(res, err);
      createContextLogger(logger).error({ err }, 'Update booking request failed');
      res.status(500).json({ error: 'Failed to update booking request' });
    }
  });

  // Bulk lead PII export is admin/owner only; viewers keep the list view.
  router.get('/export', adminOrOwner(), async (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const format = (req.query.format as string || 'csv').toLowerCase();
      const status = req.query.status as string | undefined;
      const search = req.query.search as string | undefined;
      const minScore = req.query.minScore !== undefined ? parseInt(req.query.minScore as string, 10) : undefined;
      const startDate = req.query.startDate as string | undefined;
      const endDate = req.query.endDate as string | undefined;

      // Bulk export budget (security80), shared with the other
      // bulk-download routes; claimed before the 10k-row scan.
      if (!claimBulkExport(req, res)) return;

      // searchLeads caps page size at 100 by default, which silently
      // truncated every export to the newest 100 leads. Export raises
      // the ceiling to a bounded 10k and signals truncation honestly
      // instead of pretending the file is complete.
      const EXPORT_CAP = 10000;
      const result = await searchLeads(tenantId, {
        status, search, minScore, startDate, endDate, page: 1, limit: EXPORT_CAP, maxLimit: EXPORT_CAP,
      });
      const leads = result.leads;
      res.setHeader('X-Export-Total', String(result.total));
      res.setHeader('X-Export-Returned', String(leads.length));
      res.setHeader('X-Export-Truncated', result.total > leads.length ? 'true' : 'false');

      // Bulk visitor PII file: private/no-store like the booking .ics
      // export, so browsers/intermediaries do not cache it.
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      if (format === 'json') {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="leads-export.json"');
        // serializeLead carries sessionId for the dashboard join; the
        // exported file must not (security31, incl. nested metadata).
        const kind = await resolveKind(tenantId);
        return res.send(JSON.stringify(stripSessionIds(leads.map((lead) => serialize(lead, kind))), null, 2));
      }

      const csv = toCsv(EXPORT_HEADERS, leads.map(leadToCsvRow));
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="leads-export.csv"');
      res.send(csv);
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Export leads failed');
      res.status(500).json({ error: 'Failed to export leads' });
    }
  });

  router.patch('/:id', staffOrAbove(), requireJsonObject, async (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });

      const lead = await findLeadById(req.params.id, req.tenantId!);
      if (!lead || lead.tenantId !== req.tenantId || !leadVisible(req, lead)) {
        return res.status(404).json({ error: 'Lead not found' });
      }
      const body = (req.body || {}) as Record<string, any>;
      const updates: Partial<Lead> = {};
      const errors: string[] = [];

      if (body.qualificationStatus !== undefined) {
        if (VALID_QUALIFICATION_STATUSES.includes(body.qualificationStatus)) {
          updates.qualificationStatus = body.qualificationStatus;
        } else {
          errors.push(`qualificationStatus must be one of: ${VALID_QUALIFICATION_STATUSES.join(', ')}`);
        }
      }
      if (body.buyingIntent !== undefined) {
        if (VALID_BUYING_INTENTS.includes(body.buyingIntent)) {
          updates.buyingIntent = body.buyingIntent;
        } else {
          errors.push(`buyingIntent must be one of: ${VALID_BUYING_INTENTS.join(', ')}`);
        }
      }
      if (body.leadScore !== undefined) {
        if (typeof body.leadScore === 'number' && !isNaN(body.leadScore)) {
          updates.leadScore = Math.min(Math.max(0, Math.round(body.leadScore)), 100);
        } else {
          errors.push('leadScore must be a number between 0 and 100');
        }
      }
      let revenueMetadata: Record<string, unknown> | undefined;
      if (body.revenue !== undefined) {
        if (body.revenue === null) {
          revenueMetadata = { ...(lead.metadata || {}) };
          delete revenueMetadata.revenue;
        } else {
          const checked = validateRevenueInput(body.revenue);
          if ('error' in checked) errors.push(checked.error);
          else {
            revenueMetadata = {
              ...(lead.metadata || {}),
              revenue: {
                ...checked.revenue,
                source: 'manual',
                recordedAt: new Date().toISOString(),
                recordedBy: (req.user as any)?.email || (req.user as any)?.sub || null,
              },
            };
          }
        }
      }
      if (body.notes !== undefined) {
        if (typeof body.notes === 'string' && body.notes.length <= 10000) {
          updates.notes = body.notes;
        } else {
          errors.push('notes must be a string (max 10000 chars)');
        }
      }
      for (const field of ['email', 'phone', 'name', 'company'] as const) {
        if (body[field] !== undefined) {
          if (typeof body[field] === 'string' && body[field].length <= 320) {
            updates[field] = body[field].trim();
          } else {
            errors.push(`${field} must be a string (max 320 chars)`);
          }
        }
      }
      if (updates.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(updates.email)) {
        errors.push('email must be a valid email address');
      }

      // CRM-lite fields (stage/tags/assignee/follow-up/activity).
      let crmMetadata: Record<string, unknown> | undefined;
      if (hasCrmPatch(body)) {
        const { patch, errors: crmErrors } = validateCrmPatch(body);
        errors.push(...crmErrors);
        if (patch.assignedToUserId && isAgentScoped(req)
          && patch.assignedToUserId !== 'me'
          && patch.assignedToUserId !== (req.user as any)?.sub) {
          // Agents claim leads for themselves; assigning work to a
          // teammate is an admin/owner decision.
          errors.push('Sales agents can only assign leads to themselves');
        }
        if (patch.assignedToUserId) {
          // Assignee must be a real member/owner of THIS workspace;
          // assigning to a foreign user id would leak the lead's
          // existence and strand it with someone who cannot open it.
          const assigneeId = patch.assignedToUserId === 'me' ? (req.user as any)?.sub : patch.assignedToUserId;
          const role = tenantRepo ? await roleForUser(req.tenantId!, assigneeId) : null;
          if (!tenantRepo || !role) {
            errors.push('assignedToUserId must be a member of this workspace');
          } else {
            patch.assignedToUserId = assigneeId;
            patch.assignedToEmail = assigneeId === (req.user as any)?.sub
              ? ((req.user as any)?.email || null) : null;
          }
        }
        if (crmErrors.length === 0 && errors.length === 0) {
          const actor = (req.user as any)?.email || (req.user as any)?.sub || null;
          crmMetadata = applyCrmPatch(lead, patch, actor);
        }
      }

      if (errors.length > 0) return validationError(res, errors as any);
      if (crmMetadata) updates.metadata = crmMetadata;

      if (revenueMetadata) updates.metadata = revenueMetadata;
      const updated = await updateLead(lead.id, req.tenantId!, updates);
      res.json({ lead: serialize(updated!, await resolveKind(req.tenantId!)) });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Update lead failed');
      res.status(500).json({ error: 'Failed to update lead' });
    }
  });

  router.get('/:id', staffOrAbove(), async (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });

      const lead = await findLeadById(req.params.id, req.tenantId!);
      if (!lead || lead.tenantId !== req.tenantId || !leadVisible(req, lead)) {
        return res.status(404).json({ error: 'Lead not found' });
      }
      res.json({ lead: serialize(lead, await resolveKind(req.tenantId!)) });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Get lead failed');
      res.status(500).json({ error: 'Failed to get lead' });
    }
  });

  // Delete one lead (visitor erasure). Admin/owner only, like the
  // bulk export: viewers/support keep read access, not destruction.
  router.delete('/:id', adminOrOwner(), async (req: Request, res: Response) => {
    try {
      const err = validateUUID(req.params.id, 'id');
      if (err) return res.status(400).json({ error: err.message, field: err.field });
      const deleted = await deleteLead(req.params.id, req.tenantId!);
      if (!deleted) return res.status(404).json({ error: 'Lead not found' });
      res.status(204).send();
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Delete lead failed');
      res.status(500).json({ error: 'Failed to delete lead' });
    }
  });

  router.post('/webhook', staffOrAbove(), requireJsonObject, async (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const body = req.body as Record<string, any>;

      let lead: Lead | null = null;
      let isNew = false;
      let qualificationChanged = false;

      if (body.leadId) {
        lead = await findLeadById(String(body.leadId), tenantId);
        if (!lead || lead.tenantId !== tenantId || !leadVisible(req, lead)) {
          return res.status(404).json({ error: 'Lead not found' });
        }
        isNew = false;
        qualificationChanged = true;
      } else {
        const data = body.lead && typeof body.lead === 'object'
          ? { ...body.lead, ...body }
          : body;
        // A caller-supplied conversationId must belong to this tenant;
        // otherwise a lead could be linked to another tenant's transcript
        // and surface it through lead enrichment. Fail closed when the
        // conversation cannot be verified.
        let conversationId: string | undefined;
        if (data.conversationId !== undefined && data.conversationId !== null && data.conversationId !== '') {
          if (typeof data.conversationId !== 'string') {
            return res.status(400).json({ error: 'conversationId must be a string', field: 'conversationId' });
          }
          const conversation = await findConversationById(data.conversationId, tenantId);
          if (!conversation || conversation.tenantId !== tenantId) {
            return res.status(404).json({ error: 'Conversation not found', field: 'conversationId' });
          }
          conversationId = conversation.id;
        }
        // Caller metadata must not forge server-owned state: a
        // metadata.bookingRequests entry with status "confirmed"
        // appeared in the booking list/calendar as a team-confirmed
        // booking, and consent/optOut/autopilot/followUp keys let a
        // support_agent silently reverse a visitor STOP, grant
        // consent, plant a queued autopilot follow-up, or hide a lead
        // from the follow-up queues. Those keys are written only by
        // the booking/consent flow, the STOP handler, the CRM patch
        // and the follow-up/autopilot services. (Stripping here, at
        // the staff-API boundary — not in upsertBySession, where the
        // visitor consent/STOP flows legitimately write them.)
        // Caller metadata is persisted verbatim and echoed by the
        // lead list/export and outbound webhook payloads, and
        // merged/spread by booking/CRM/revenue consumers — the same
        // raw-JSON class as onboarding businessProfile (security35).
        // A scalar was silently dropped, an array became
        // numeric-string keys, and up to the 1MB authed body limit
        // of nested JSON (incl. __proto__ keys) could be parked per
        // lead row. Plain object within size/depth bounds only;
        // absent/null stays legal. Checked after the server-owned
        // strip below so forged-key payloads keep their strip
        // behaviour instead of becoming a 400.
        if (data.metadata !== undefined && data.metadata !== null
          && (typeof data.metadata !== 'object' || Array.isArray(data.metadata))) {
          return res.status(400).json({ error: 'metadata must be a plain object within size limits', field: 'metadata' });
        }
        let webhookMetadata = data.metadata ? { ...data.metadata } : undefined;
        if (webhookMetadata) {
          for (const key of [
            'booking', 'bookingRequests', 'crm',
            'consent', 'marketingConsent', 'consentSource', 'consentAt', 'consentScope',
            'optOut', 'optedOut', 'optOutAt',
            'autopilot', 'followUp', 'handoff', 'handoffId',
            'unverifiedEmailMatch', 'possibleDuplicateOfLeadId',
          ]) {
            delete webhookMetadata[key];
          }
          if (!isBoundedJsonObject(webhookMetadata)) {
            return res.status(400).json({ error: 'metadata must be a plain object within size limits', field: 'metadata' });
          }
        }
        const revenueInput = data.revenue !== undefined ? data.revenue : webhookMetadata?.revenue;
        if (revenueInput !== undefined && revenueInput !== null) {
          const checked = validateRevenueInput(revenueInput);
          if ('error' in checked) {
            return res.status(400).json({ error: checked.error, field: 'revenue' });
          }
          webhookMetadata = {
            ...(webhookMetadata || {}),
            revenue: {
              ...checked.revenue, source: 'webhook',
              recordedAt: new Date().toISOString(), recordedBy: null,
            },
          };
        }
        const leadScore = typeof data.leadScore === 'number' && Number.isFinite(data.leadScore)
          ? Math.min(100, Math.max(0, Math.round(data.leadScore))) : 0;
        if (data.buyingIntent !== undefined && !VALID_BUYING_INTENTS.includes(data.buyingIntent)) {
          return res.status(400).json({ error: `buyingIntent must be one of: ${VALID_BUYING_INTENTS.join(', ')}`, field: 'buyingIntent' });
        }
        const buyingIntent = (data.buyingIntent || 'low') as BuyingIntentLevel;
        // Bearer join key (chat joins client sessionId to this lead
        // row): CSPRNG UUID, not timestamp + 6 Math.random chars
        // (~31 bits, timestamp known — brute-forceable online).
        const sessionId = data.sessionId || `webhook_${randomUUID()}`;
        if (String(sessionId).length > 200) {
          return res.status(400).json({ error: 'sessionId must be at most 200 characters', field: 'sessionId' });
        }
        const email = data.email ? String(data.email).trim().toLowerCase() : undefined;
        if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
          return res.status(400).json({ error: 'email must be a valid email address', field: 'email' });
        }
        const phone = data.phone ? String(data.phone).trim() : undefined;
        if (phone && (!/^[+\d][\d\s().-]*$/.test(phone)
          || phone.replace(/\D/g, '').length < 7 || phone.replace(/\D/g, '').length > 15)) {
          return res.status(400).json({ error: 'phone must be a valid phone number', field: 'phone' });
        }
        for (const field of ['name', 'company'] as const) {
          if (data[field] !== undefined && data[field] !== null
            && (typeof data[field] !== 'string' || data[field].length > 200)) {
            return res.status(400).json({ error: `${field} must be a string of at most 200 characters`, field });
          }
        }

        // An agent reposting a teammate's sessionId must not mutate
        // or read that lead through the upsert.
        if (isAgentScoped(req) && data.sessionId) {
          const existing = leadRepo.findBySession(tenantId, String(data.sessionId));
          if (existing && !leadVisible(req, existing)) {
            return res.status(404).json({ error: 'Lead not found' });
          }
        }
        const result = await upsertLeadViaService({
          tenantId,
          sessionId: String(sessionId),
          conversationId,
          email,
          phone,
          name: data.name ? String(data.name).trim() : undefined,
          company: data.company ? String(data.company).trim() : undefined,
          leadScore,
          buyingIntent,
          source: 'api',
          metadata: webhookMetadata,
        });
        if (!result) {
          return res.status(400).json({ error: 'Lead requires at least one contact field (email, phone, name, company)' });
        }
        lead = result.lead;
        isNew = result.isNew;
        qualificationChanged = result.qualificationChanged;
      }

      // Non-null here: both branches either set lead or returned
      // (404 unknown leadId / 400 no contact). Captured as a const
      // because the awaited dispatches below reset let-narrowing.
      // A sales agent adding a lead owns it: without this the new
      // lead landed unassigned and vanished from their My leads.
      if (isAgentScoped(req) && !crmOf(lead!).assignedToUserId) {
        const actor = (req.user as any)?.email || (req.user as any)?.sub || null;
        const metadata = applyCrmPatch(lead!, {
          assignedToUserId: (req.user as any).sub,
          assignedToEmail: (req.user as any)?.email || null,
        }, actor);
        lead = (await updateLead(lead!.id, tenantId, { metadata })) || lead;
      }
      const savedLead = lead!;
      const kind = await resolveKind(tenantId);
      let deliveries = 0;
      if (webhookRepo && webhookDeliveryRepo) {
        // lead.captured once, when the lead is actually new. The old
        // source==='api' clause re-fired it on every repost of an
        // existing api lead (duplicate downstream CRM entries).
        if (isNew) {
          deliveries += await dispatchLeadWebhookTrigger(tenantId, 'lead.captured', serialize(savedLead, kind));
        }
        if (qualificationChanged && savedLead.qualificationStatus === 'sales_qualified') {
          deliveries += await dispatchLeadWebhookTrigger(tenantId, 'lead.qualified', serialize(savedLead, kind));
        }
      }

      res.json({
        success: true,
        lead: serialize(savedLead, kind),
        isNew,
        qualificationChanged,
        webhookDeliveriesEnqueued: deliveries,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Lead webhook trigger failed');
      res.status(500).json({ error: 'Failed to trigger lead webhook' });
    }
  });

  return router;
}
