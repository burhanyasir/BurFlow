import { Router, Request, Response } from 'express';
import {
  TenantRepository, ConversationRepository, MessageRepository, LeadRepository,
  WidgetConfigRepository, Lead, UserRepository,
} from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { staffOrAbove, adminOrOwner } from '../middleware/roles';
import { createRateLimit } from '../middleware/rate-limit';
import { requireJsonObject, validateUUID } from '../middleware/validate';
import { getEmailService, EmailPayload } from '../services/email';
import { mergeLeadMetadata } from '../services/lead-metadata-merge';
import { resolveTenantBusinessKind } from '../services/order-feed';
import {
  AutopilotConfig, DEFAULT_AUTOPILOT_CONFIG, PresenceStore, SlaEntryInput,
  autopilotStateOf, buildChannelHub, buildCopilotDrafts, buildRoiReport,
  computeSla, consentOf, nextReportRun, planFollowups, renderRoiReportText,
  sanitizeAutopilotConfig, isNewAutopilotPlant, DraftTone,
} from '../services/copilot-autopilot';

const logger = createLogger('saas-api:copilot-autopilot');
const MAX_CONVERSATIONS = 500;
const MAX_LEADS = 500;

export interface AutopilotDeps {
  tenantRepo: TenantRepository;
  conversationRepo: ConversationRepository;
  messageRepo: MessageRepository;
  leadRepo: LeadRepository;
  widgetConfigRepo: WidgetConfigRepository;
  presenceStore?: PresenceStore;
  /** Optional raw db for the per-type business-kind gate (ROI
   *  booking count). Absent = unknown kind = recorded-data rescue,
   *  never a guessed gate. */
  db?: any;
  /** Pre-hijack plant gate (security48); production wires it. */
  userRepo?: UserRepository;
  sendEmail?: (payload: EmailPayload) => Promise<boolean | void>;
  whatsappConfiguredFor?: (tenantId: string) => boolean;
}

function settingsOf(tenantRepo: TenantRepository, tenantId: string): Record<string, any> {
  const tenant = tenantRepo.findById(tenantId);
  const settings = (tenant as any)?.settings;
  return settings && typeof settings === 'object' ? settings : {};
}

/** Booking/demo is an appointment signal: a known store gets no
 *  booking count in its ROI report (overview, /reports/roi, dry-run
 *  and the scheduled email all build through here). */
function includeBookingsFor(deps: AutopilotDeps, tenantId: string): boolean {
  return !deps.db || resolveTenantBusinessKind(deps.db, tenantId) !== 'store';
}

/** Owner words for the ROI booking/demo count, per kind — the
 *  report text (dry-run + scheduled email) must match the
 *  dashboard's bookingRequestsLabel, not call SaaS demos bookings. */
function bookingRequestsLabelFor(deps: AutopilotDeps, tenantId: string): string {
  return deps.db && resolveTenantBusinessKind(deps.db, tenantId) === 'saas'
    ? 'Demo requests' : 'Booking requests';
}

export function getAutopilotConfig(deps: AutopilotDeps, tenantId: string): AutopilotConfig {
  return sanitizeAutopilotConfig(settingsOf(deps.tenantRepo, tenantId).autopilot || {}, DEFAULT_AUTOPILOT_CONFIG);
}

export function saveAutopilotConfig(deps: AutopilotDeps, tenantId: string, config: AutopilotConfig): AutopilotConfig {
  const settings = settingsOf(deps.tenantRepo, tenantId);
  deps.tenantRepo.update(tenantId, { settings: { ...settings, autopilot: config } as any });
  return config;
}

/**
 * CAS-merge the autopilot config inside fresh tenant settings
 * (bg-jobs P1-4): `mutate` sees the current config and returns the
 * next one, or null to abort (guard failed — e.g. ROI no longer due
 * because a concurrent tick/manual run already claimed it). Exactly
 * one concurrent caller sees applied=true. Falls back to plain
 * read-modify-write only for structural repo fakes without CAS.
 */
export function mergeAutopilotConfig(
  deps: AutopilotDeps,
  tenantId: string,
  mutate: (fresh: AutopilotConfig) => AutopilotConfig | null,
): { applied: boolean; config: AutopilotConfig } {
  const repo: any = deps.tenantRepo;
  if (typeof repo.mergeTenantSettings === 'function') {
    let seen: AutopilotConfig = getAutopilotConfig(deps, tenantId);
    const { applied } = repo.mergeTenantSettings(tenantId, (settings: Record<string, any>) => {
      const fresh = sanitizeAutopilotConfig(settings.autopilot || {}, DEFAULT_AUTOPILOT_CONFIG);
      seen = fresh;
      const next = mutate(fresh);
      if (next === null) return null;
      seen = next;
      return { ...settings, autopilot: next };
    });
    return { applied, config: seen };
  }
  const fresh = getAutopilotConfig(deps, tenantId);
  const next = mutate(fresh);
  if (next === null) return { applied: false, config: fresh };
  saveAutopilotConfig(deps, tenantId, next);
  return { applied: true, config: next };
}

function loadEntries(deps: AutopilotDeps, tenantId: string): { entries: SlaEntryInput[]; leads: Lead[] } {
  const { conversations } = deps.conversationRepo.listByTenant(tenantId, 1, MAX_CONVERSATIONS);
  const { leads } = deps.leadRepo.findByTenant(tenantId, 1, MAX_LEADS);
  const leadByConversation = new Map<string, Lead>();
  const leadBySession = new Map<string, Lead>();
  for (const lead of leads) {
    if (lead.conversationId) leadByConversation.set(lead.conversationId, lead);
    leadBySession.set(lead.sessionId, lead);
  }
  const entries = conversations.map((conversation) => ({
    conversation,
    messages: deps.messageRepo.listByConversation(conversation.id, 1, 500).messages,
    lead: leadByConversation.get(conversation.id) || leadBySession.get(conversation.sessionId) || null,
  }));
  return { entries, leads };
}

function queueDueFollowups(deps: AutopilotDeps, tenantId: string, actor: string, now = new Date()) {
  const config = getAutopilotConfig(deps, tenantId);
  const { entries, leads } = loadEntries(deps, tenantId);
  const byLead = new Map(entries.filter((e) => e.lead).map((e) => [e.lead!.id, e]));
  const plan = planFollowups(
    leads.map((lead) => ({
      lead,
      conversation: byLead.get(lead.id)?.conversation || null,
      messages: byLead.get(lead.id)?.messages || [],
    })),
    config.followup,
    now,
  );
  // Merge-guarded queueing (bg-jobs P1-5): write only the autopilot
  // slice into FRESH metadata, aborting if the lead opted out or was
  // already queued/sent since the tick snapshot was loaded. The old
  // whole-blob write from the stale snapshot could resurrect an
  // opt-out or revert a booking recorded during the tick.
  const queued = plan.due.filter((item) => {
    const { applied } = mergeLeadMetadata(deps.leadRepo as any, item.leadId, tenantId, (metadata) => {
      if (consentOf({ metadata } as Lead) === 'opted_out') return null;
      const previous = (metadata.autopilot && typeof metadata.autopilot === 'object')
        ? metadata.autopilot : {};
      if (['queued', 'sending', 'ready_to_send'].includes(previous.status)) return null;
      metadata.autopilot = {
        ...previous,
        status: 'queued',
        channel: item.channel,
        draft: item.draft,
        subject: item.subject,
        pendingTouch: item.touch,
        reason: item.reason,
        lastQueuedAt: now.toISOString(),
        queuedBy: actor,
      };
      return metadata;
    });
    return applied;
  });
  return { queued, excluded: plan.excluded };
}

async function sendRoiReport(deps: AutopilotDeps, tenantId: string, now = new Date(), idempotencyScope?: string) {
  const config = getAutopilotConfig(deps, tenantId);
  const tenant = deps.tenantRepo.findById(tenantId);
  const { entries, leads } = loadEntries(deps, tenantId);
  const report = buildRoiReport({
    entries, leads,
    periodDays: config.roi.periodDays,
    avgDealValue: config.roi.avgDealValue,
    closeRatePct: config.roi.closeRatePct,
    monthlyCost: config.roi.monthlyCost,
    currency: config.roi.currency,
    now,
    includeBookings: includeBookingsFor(deps, tenantId), bookingRequestsLabel: bookingRequestsLabelFor(deps, tenantId),
  });
  const text = renderRoiReportText(report, tenant?.name || 'your workspace');
  const send = deps.sendEmail || ((payload: EmailPayload) => getEmailService().send(payload));
  for (const to of config.roi.recipients) {
    const sent = await send({
      to, subject: `BurFlow ROI report — last ${config.roi.periodDays} days`, text,
      // Per-period, per-recipient key: a retry/duplicate run for the
      // same due period cannot email the same recipient twice.
      ...(idempotencyScope ? { idempotencyKey: `roi:${tenantId}:${idempotencyScope}:${to}` } : {}),
    });
    if (sent === false) throw new Error(`Email provider rejected the ROI report to ${to}`);
  }
  return { report, text, recipients: config.roi.recipients };
}

/**
 * One scheduler tick for a tenant: queue due follow-ups when auto-queue is
 * on (approval still required to send), and email the ROI report when its
 * schedule is due. The next run is claimed before sending so a slow send
 * cannot double-fire inside this process.
 */
export async function runDueAutopilotForTenant(deps: AutopilotDeps, tenantId: string, now = new Date()) {
  const config = getAutopilotConfig(deps, tenantId);
  const result: Record<string, unknown> = { tenantId, followupsQueued: 0, roiSent: false, roiSkipped: null as string | null };

  if (config.followup.enabled && config.followup.autoQueue) {
    result.followupsQueued = queueDueFollowups(deps, tenantId, 'scheduler', now).queued.length;
  }

  if (!config.roi.enabled) {
    result.roiSkipped = 'schedule_disabled';
    return result;
  }
  if (!config.roi.recipients.length) {
    result.roiSkipped = 'no_recipients';
    return result;
  }
  const dueAt = config.roi.nextRunAt ? new Date(config.roi.nextRunAt).getTime() : 0;
  if (dueAt > now.getTime()) {
    result.roiSkipped = 'not_due';
    return result;
  }

  // Atomic claim (bg-jobs P1-4): advance nextRunAt inside a CAS on
  // tenant settings, re-checking due-ness on the fresh config. Two
  // concurrent ticks / manual run-due / instances: exactly one wins,
  // the loser sees already_claimed and sends nothing.
  const dueScope = config.roi.nextRunAt || 'initial';
  let claimedNextRunAt: string | null = null;
  const claim = mergeAutopilotConfig(deps, tenantId, (fresh) => {
    if (!fresh.roi.enabled || !fresh.roi.recipients.length) return null;
    const freshDueAt = fresh.roi.nextRunAt ? new Date(fresh.roi.nextRunAt).getTime() : 0;
    if (freshDueAt > now.getTime()) return null;
    claimedNextRunAt = nextReportRun(fresh.roi, now).toISOString();
    return {
      ...fresh,
      roi: { ...fresh.roi, nextRunAt: claimedNextRunAt, lastRunAt: now.toISOString(), lastStatus: 'sending' },
    };
  });
  if (!claim.applied) {
    result.roiSkipped = 'already_claimed';
    return result;
  }
  const recordOutcome = (lastStatus: string) => {
    // Only the claim owner records the outcome; if the schedule was
    // changed meanwhile (nextRunAt moved), newer config wins.
    mergeAutopilotConfig(deps, tenantId, (fresh) =>
      fresh.roi.nextRunAt === claimedNextRunAt
        ? { ...fresh, roi: { ...fresh.roi, lastStatus } }
        : null);
  };
  try {
    await sendRoiReport(deps, tenantId, now, dueScope);
    recordOutcome('sent');
    result.roiSent = true;
  } catch (err: any) {
    recordOutcome(`failed: ${String(err?.message || err).slice(0, 160)}`);
    result.roiSkipped = 'send_failed';
    createContextLogger(logger).error({ err, tenantId }, 'Scheduled ROI report failed');
  }
  return result;
}

/** Hourly in-process scheduler. Disable with AUTOPILOT_SCHEDULER=off. */
export function startAutopilotScheduler(
  deps: AutopilotDeps & { listTenantIds: () => string[] },
  intervalMs = 60 * 60 * 1000,
): NodeJS.Timeout | null {
  if ((process.env.AUTOPILOT_SCHEDULER || '').trim().toLowerCase() === 'off') return null;
  let ticking = false;
  const tick = async () => {
    if (ticking) return; // a slow tick must not overlap the next hour
    ticking = true;
    try {
    for (const tenantId of deps.listTenantIds()) {
      try {
        await runDueAutopilotForTenant(deps, tenantId);
      } catch (err) {
        createContextLogger(logger).error({ err, tenantId }, 'Autopilot scheduler tick failed');
      }
    }
    } finally {
      ticking = false;
    }
  };
  const timer = setInterval(() => { void tick(); }, intervalMs);
  if (timer.unref) timer.unref();
  return timer;
}

export function createCopilotAutopilotRoutes(deps: AutopilotDeps): Router {
  const router = Router();
  const presence = deps.presenceStore || new PresenceStore();
  const staff = staffOrAbove(deps.tenantRepo);
  const admin = adminOrOwner(deps.tenantRepo);

  // security60: a manual ROI report run emails up to 10
  // admin-chosen recipients from BurFlow's own mailer on every
  // call — the send claim only blocks while a send is in flight
  // and each run mints a fresh idempotency scope
  // (manual:<timestamp>), so a completed run repeats immediately.
  // It had no per-tenant bound — only per-IP limiters, which IP
  // rotation bypasses — so one free admin could loop the run to
  // flood victim inboxes from BurFlow's sender and burn the shared
  // email quota/reputation (email twin of the security59 replay
  // class). Manual sends are occasional; 10/hour per tenant is
  // generous. Mounted after admin so only admins consume the
  // budget; dry-run previews send nothing and stay exempt. The
  // scheduled run-due path is cadence-gated and untouched.
  const reportRunTenantLimit = createRateLimit({
    windowMs: 3600000,
    max: 10,
    keyFn: (req: Request) => `roi-report-run-tenant:${req.tenantId || req.user?.tenantId || req.ip || 'unknown'}`,
    skip: (req: Request) => (req.body as any)?.dryRun === true,
    message: 'Too many manual ROI report sends from this workspace. Please try again later.',
  });
  const whatsappConfigured = (tenantId: string) =>
    deps.whatsappConfiguredFor ? deps.whatsappConfiguredFor(tenantId) : (process.env.WHATSAPP_TENANT_ID || '').trim() === tenantId;

  router.get('/overview', staff, (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const config = getAutopilotConfig(deps, tenantId);
      const { entries, leads } = loadEntries(deps, tenantId);
      const sla = computeSla(entries, config.sla);
      const hub = buildChannelHub({
        entries, leads,
        widgetConfig: deps.widgetConfigRepo.get(tenantId),
        whatsappConfigured: whatsappConfigured(tenantId),
        sla,
      });
      const byLead = new Map(entries.filter((e) => e.lead).map((e) => [e.lead!.id, e]));
      const plan = planFollowups(
        leads.map((lead) => ({ lead, conversation: byLead.get(lead.id)?.conversation || null, messages: byLead.get(lead.id)?.messages || [] })),
        config.followup,
      );
      res.json({
        config,
        presence: presence.list(tenantId),
        presenceNote: 'Presence is live heartbeat data; it resets when the API restarts.',
        sla: { policy: sla.policy, summary: sla.summary, rows: sla.rows.slice(0, 50) },
        channels: hub.channels,
        inbox: hub.inbox,
        followups: {
          due: plan.due,
          excludedCount: plan.excluded.length,
          queued: leads.filter((l) => autopilotStateOf(l).status === 'queued').length,
          queuedItems: leads
            .filter((l) => autopilotStateOf(l).status === 'queued')
            .map((l) => ({
              leadId: l.id, name: l.name || null, email: l.email || null, phone: l.phone || null,
              leadScore: l.leadScore, consent: consentOf(l),
              channel: autopilotStateOf(l).channel || null,
              draft: autopilotStateOf(l).draft || null,
              subject: autopilotStateOf(l).subject || null,
            })),
        },
        roi: buildRoiReport({
          entries, leads, periodDays: config.roi.periodDays,
          avgDealValue: config.roi.avgDealValue, closeRatePct: config.roi.closeRatePct,
          monthlyCost: config.roi.monthlyCost, currency: config.roi.currency,
          includeBookings: includeBookingsFor(deps, tenantId), bookingRequestsLabel: bookingRequestsLabelFor(deps, tenantId),
        }),
      });
    } catch (err) {
      createContextLogger(logger).error({ err }, 'Autopilot overview failed');
      res.status(500).json({ error: 'Failed to load autopilot overview' });
    }
  });

  router.get('/config', staff, (req: Request, res: Response) => {
    res.json({ config: getAutopilotConfig(deps, req.tenantId!) });
  });

  router.put('/config', admin, requireJsonObject, (req: Request, res: Response) => {
    const tenantId = req.tenantId!;
    const current = getAutopilotConfig(deps, tenantId);
    const next = sanitizeAutopilotConfig(req.body, current);
    // lastRunAt/nextRunAt/lastStatus are server-owned schedule state:
    // the dashboard only round-trips the config it read and never
    // edits them, so a client value is either that round-trip or
    // tampering (nextRunAt in the past firing a report outside the
    // cadence, forged 'sending' blocking sends). Always keep the
    // server's own values; the schedule logic below may still move
    // nextRunAt when the schedule itself changes.
    next.roi.lastRunAt = current.roi.lastRunAt;
    next.roi.nextRunAt = current.roi.nextRunAt;
    next.roi.lastStatus = current.roi.lastStatus;
    // Pre-hijack gate (security48): an unverified account (possibly a
    // squatter) must not newly arm ROI recipients/schedule or followup
    // auto-queue. Round-trip/disable/SLA-only saves stay open.
    if (deps.userRepo && isNewAutopilotPlant(current, next)) {
      let verified = false;
      try { verified = Boolean(deps.userRepo.findById(req.user!.sub)?.emailVerified); } catch { verified = false; }
      if (!verified) {
        return res.status(403).json({
          error: 'Verify your email address before setting autopilot report recipients or follow-up schedules. Check your inbox for the verification link.',
          code: 'EMAIL_NOT_VERIFIED',
        });
      }
    }
    if (next.roi.enabled && !next.roi.recipients.length) {
      return res.status(400).json({ error: 'Add at least one report recipient before enabling the schedule' });
    }
    if (next.roi.enabled) {
      const scheduleChanged = JSON.stringify({ ...next.roi, lastRunAt: null, nextRunAt: null, lastStatus: null })
        !== JSON.stringify({ ...current.roi, lastRunAt: null, nextRunAt: null, lastStatus: null });
      if (scheduleChanged || !next.roi.nextRunAt) {
        next.roi.nextRunAt = nextReportRun(next.roi).toISOString();
      }
    } else {
      next.roi.nextRunAt = null;
    }
    saveAutopilotConfig(deps, tenantId, next);
    res.json({ config: next });
  });

  router.post('/presence', staff, requireJsonObject, (req: Request, res: Response) => {
    const tenantId = req.tenantId!;
    const entry = presence.heartbeat(tenantId, req.user!.sub, {
      name: (req.user as any)?.name || null,
      status: req.body.status,
      activeConversations: req.body.activeConversations,
    });
    res.json({ presence: entry, team: presence.list(tenantId) });
  });

  router.get('/presence', staff, (req: Request, res: Response) => {
    res.json({ team: presence.list(req.tenantId!) });
  });

  router.get('/sla', staff, (req: Request, res: Response) => {
    const tenantId = req.tenantId!;
    const config = getAutopilotConfig(deps, tenantId);
    const { entries } = loadEntries(deps, tenantId);
    res.json(computeSla(entries, config.sla));
  });

  router.post('/copilot/:conversationId', staff, requireJsonObject, (req: Request, res: Response) => {
    const err = validateUUID(req.params.conversationId, 'conversationId');
    if (err) return res.status(400).json({ error: err.message, field: err.field });
    const conversation = deps.conversationRepo.findById(req.params.conversationId);
    if (!conversation || conversation.tenantId !== req.tenantId) {
      return res.status(404).json({ error: 'Conversation not found' });
    }
    const tone: DraftTone = req.body.tone === 'professional' || req.body.tone === 'concise' ? req.body.tone : 'friendly';
    const messages = deps.messageRepo.listByConversation(conversation.id, 1, 500).messages;
    const lead = deps.leadRepo.findBySession(req.tenantId!, conversation.sessionId);
    // Per-type topic gate (same rule as the ROI booking count):
    // known store gets no booking draft topic, known booking/SaaS
    // gets no store stock/shipping topic, unknown keeps both.
    const kind = deps.db ? resolveTenantBusinessKind(deps.db, req.tenantId!) : 'unknown';
    res.json(buildCopilotDrafts(conversation, messages, lead, tone, {
      includeBookingTopic: kind !== 'store',
      includeStoreAvailabilityTopic: kind === 'store' || kind === 'unknown',
    }));
  });

  router.get('/channels', staff, (req: Request, res: Response) => {
    const tenantId = req.tenantId!;
    const config = getAutopilotConfig(deps, tenantId);
    const { entries, leads } = loadEntries(deps, tenantId);
    const sla = computeSla(entries, config.sla);
    res.json(buildChannelHub({
      entries, leads,
      widgetConfig: deps.widgetConfigRepo.get(tenantId),
      whatsappConfigured: whatsappConfigured(tenantId),
      sla,
    }));
  });

  router.get('/followups/plan', staff, (req: Request, res: Response) => {
    const tenantId = req.tenantId!;
    const config = getAutopilotConfig(deps, tenantId);
    const { entries, leads } = loadEntries(deps, tenantId);
    const byLead = new Map(entries.filter((e) => e.lead).map((e) => [e.lead!.id, e]));
    res.json({
      rules: config.followup,
      ...planFollowups(
        leads.map((lead) => ({ lead, conversation: byLead.get(lead.id)?.conversation || null, messages: byLead.get(lead.id)?.messages || [] })),
        config.followup,
      ),
    });
  });

  router.post('/followups/run', admin, requireJsonObject, (req: Request, res: Response) => {
    const tenantId = req.tenantId!;
    const config = getAutopilotConfig(deps, tenantId);
    const mode = req.body.mode === 'queue' ? 'queue' : 'preview';
    if (mode === 'queue' && !config.followup.enabled) {
      return res.status(409).json({ error: 'Enable follow-up autopilot in config before queueing', code: 'autopilot_disabled' });
    }
    if (mode === 'preview') {
      const { entries, leads } = loadEntries(deps, tenantId);
      const byLead = new Map(entries.filter((e) => e.lead).map((e) => [e.lead!.id, e]));
      const plan = planFollowups(
        leads.map((lead) => ({ lead, conversation: byLead.get(lead.id)?.conversation || null, messages: byLead.get(lead.id)?.messages || [] })),
        config.followup,
      );
      return res.json({ mode, queued: [], due: plan.due, excluded: plan.excluded });
    }
    const { queued, excluded } = queueDueFollowups(deps, tenantId, req.user!.sub);
    res.json({ mode, queued, excluded, note: 'Queued for approval. Nothing was sent.' });
  });

  const loadLead = (req: Request, res: Response): Lead | null => {
    const err = validateUUID(req.params.leadId, 'leadId');
    if (err) { res.status(400).json({ error: err.message, field: err.field }); return null; }
    const lead = deps.leadRepo.findById(req.params.leadId);
    if (!lead || lead.tenantId !== req.tenantId) {
      res.status(404).json({ error: 'Lead not found' });
      return null;
    }
    return lead;
  };

  router.post('/followups/:leadId/approve', admin, requireJsonObject, async (req: Request, res: Response) => {
    const lead = loadLead(req, res);
    if (!lead) return;
    const tenantId = req.tenantId!;
    const initial = autopilotStateOf(lead) as Record<string, any>;
    if (initial.status !== 'queued') {
      return res.status(409).json({ error: 'This follow-up is not queued for approval' });
    }
    if (consentOf(lead) !== 'granted') {
      return res.status(409).json({
        error: 'Recorded consent is required before sending. The draft stays queued.',
        code: 'consent_required',
        consent: consentOf(lead),
      });
    }
    if (initial.channel === 'email' && !lead.email) {
      return res.status(409).json({ error: 'Lead has no email address' });
    }
    const draft = typeof req.body.draft === 'string' && req.body.draft.trim() ? req.body.draft.slice(0, 4000) : initial.draft;
    const now = new Date().toISOString();

    // Claim-before-send (bg-jobs P1-4, reminder-dispatch pattern):
    // queued -> sending inside a metadata CAS, re-checking status
    // and consent on fresh state. Double-click / two staff / retry
    // after timeout: exactly one caller claims, the rest get 409
    // and send nothing.
    let claimedState: Record<string, any> | null = null;
    const claim = mergeLeadMetadata(deps.leadRepo as any, lead.id, tenantId, (metadata) => {
      const state = (metadata.autopilot && typeof metadata.autopilot === 'object')
        ? metadata.autopilot : {};
      if (state.status !== 'queued') return null;
      if (consentOf({ metadata } as Lead) !== 'granted') return null;
      claimedState = { ...state, status: 'sending', draft, claimedAt: now, approvedBy: req.user!.sub };
      metadata.autopilot = claimedState;
      return metadata;
    });
    if (!claim.applied || !claimedState) {
      const fresh = deps.leadRepo.findById(lead.id);
      if (fresh && consentOf(fresh) !== 'granted' && autopilotStateOf(fresh).status === 'queued') {
        return res.status(409).json({
          error: 'Recorded consent is required before sending. The draft stays queued.',
          code: 'consent_required',
          consent: consentOf(fresh),
        });
      }
      return res.status(409).json({ error: 'This follow-up is not queued for approval' });
    }
    const state: Record<string, any> = claimedState;
    // Outcome writes merge into fresh metadata, guarded on still
    // being our 'sending' claim — never whole-blob from stale state.
    const recordOutcome = (patch: Record<string, any>) => {
      mergeLeadMetadata(deps.leadRepo as any, lead.id, tenantId, (metadata) => {
        const current = (metadata.autopilot && typeof metadata.autopilot === 'object')
          ? metadata.autopilot : {};
        if (current.status !== 'sending' || current.claimedAt !== now) return null;
        metadata.autopilot = { ...current, ...patch };
        return metadata;
      });
    };
    try {
      if (state.channel === 'email') {
        const send = deps.sendEmail || ((payload: EmailPayload) => getEmailService().send(payload));
        const tenant = deps.tenantRepo.findById(tenantId);
        const wc = deps.widgetConfigRepo.get(tenantId);
        const sent = await send({
          to: lead.email!,
          // Visitor reply lands in the tenant inbox, not BurFlow's.
          replyTo: wc?.notificationEmail || tenant?.notificationEmail || undefined,
          subject: state.subject || 'Following up on your enquiry', text: draft,
          // Stable per queued touch: a retry after an ambiguous
          // provider timeout reuses the key and cannot double-send.
          idempotencyKey: `followup:${lead.id}:${state.pendingTouch || (state.touchCount || 0) + 1}:${state.lastQueuedAt || ''}`,
        });
        if (sent === false) throw new Error('Email provider rejected the send');
        recordOutcome({
          status: 'sent',
          touchCount: state.pendingTouch || (state.touchCount || 0) + 1,
          lastSentAt: now,
        });
        return res.json({ leadId: lead.id, status: 'sent', channel: 'email', sentAt: now });
      }
      // WhatsApp / call tasks are approved and handed back ready — the API
      // does not pretend a message went out on a channel it cannot send on.
      recordOutcome({ status: 'ready_to_send' });
      return res.json({
        leadId: lead.id, status: 'ready_to_send', channel: state.channel, draft,
        note: 'Approved and ready. Send it from the channel itself — BurFlow did not send it.',
      });
    } catch (err: any) {
      // Release the claim back to queued so staff can retry; the
      // idempotency key above makes that retry safe.
      recordOutcome({ status: 'queued' });
      createContextLogger(logger).error({ err }, 'Follow-up send failed');
      return res.status(502).json({ error: 'Email provider rejected the send; the draft stays queued' });
    }
  });

  router.post('/followups/:leadId/reject', admin, requireJsonObject, (req: Request, res: Response) => {
    const lead = loadLead(req, res);
    if (!lead) return;
    mergeLeadMetadata(deps.leadRepo as any, lead.id, req.tenantId!, (metadata) => {
      const state = (metadata.autopilot && typeof metadata.autopilot === 'object') ? metadata.autopilot : {};
      metadata.autopilot = { ...state, status: 'rejected', approvedBy: req.user!.sub };
      return metadata;
    });
    res.json({ leadId: lead.id, status: 'rejected' });
  });

  router.post('/followups/:leadId/opt-out', staff, requireJsonObject, (req: Request, res: Response) => {
    const lead = loadLead(req, res);
    if (!lead) return;
    mergeLeadMetadata(deps.leadRepo as any, lead.id, req.tenantId!, (metadata) => {
      const state = (metadata.autopilot && typeof metadata.autopilot === 'object') ? metadata.autopilot : {};
      metadata.optOut = true;
      metadata.autopilot = { ...state, status: 'rejected', optOut: true };
      return metadata;
    });
    res.json({ leadId: lead.id, status: 'opted_out' });
  });

  router.get('/reports/roi', staff, (req: Request, res: Response) => {
    const tenantId = req.tenantId!;
    const config = getAutopilotConfig(deps, tenantId);
    const periodDays = Math.min(90, Math.max(1, parseInt(String(req.query.periodDays || config.roi.periodDays), 10) || config.roi.periodDays));
    const { entries, leads } = loadEntries(deps, tenantId);
    const report = buildRoiReport({
      entries, leads, periodDays,
      avgDealValue: config.roi.avgDealValue, closeRatePct: config.roi.closeRatePct,
      monthlyCost: config.roi.monthlyCost, currency: config.roi.currency,
      includeBookings: includeBookingsFor(deps, tenantId), bookingRequestsLabel: bookingRequestsLabelFor(deps, tenantId),
    });
    const tenant = deps.tenantRepo.findById(tenantId);
    res.json({ report, text: renderRoiReportText(report, tenant?.name || 'your workspace'), schedule: config.roi });
  });

  router.post('/reports/run', admin, requireJsonObject, reportRunTenantLimit, async (req: Request, res: Response) => {
    const tenantId = req.tenantId!;
    const config = getAutopilotConfig(deps, tenantId);
    if (req.body.dryRun === true) {
      const { entries, leads } = loadEntries(deps, tenantId);
      const report = buildRoiReport({
        entries, leads, periodDays: config.roi.periodDays,
        avgDealValue: config.roi.avgDealValue, closeRatePct: config.roi.closeRatePct,
        monthlyCost: config.roi.monthlyCost, currency: config.roi.currency,
        includeBookings: includeBookingsFor(deps, tenantId), bookingRequestsLabel: bookingRequestsLabelFor(deps, tenantId),
      });
      const tenant = deps.tenantRepo.findById(tenantId);
      return res.json({ dryRun: true, report, text: renderRoiReportText(report, tenant?.name || 'your workspace') });
    }
    if (!config.roi.recipients.length) {
      return res.status(400).json({ error: 'Add report recipients in config first' });
    }
    // Claim-before-send (bg-jobs P1-4): a manual run racing the
    // scheduler (or a double-click) must not email recipients twice.
    // A 'sending' claim younger than 15m blocks; an older one is a
    // crashed send and may be taken over.
    const claimAt = new Date();
    const claim = mergeAutopilotConfig(deps, tenantId, (fresh) => {
      const lastRunMs = fresh.roi.lastRunAt ? new Date(fresh.roi.lastRunAt).getTime() : 0;
      if (fresh.roi.lastStatus === 'sending' && claimAt.getTime() - lastRunMs < 15 * 60 * 1000) return null;
      return {
        ...fresh,
        roi: {
          ...fresh.roi,
          lastRunAt: claimAt.toISOString(),
          lastStatus: 'sending',
          nextRunAt: fresh.roi.enabled ? nextReportRun(fresh.roi, claimAt).toISOString() : fresh.roi.nextRunAt,
        },
      };
    });
    if (!claim.applied) {
      return res.status(409).json({ error: 'An ROI report send is already in progress', code: 'roi_send_in_progress' });
    }
    const recordOutcome = (lastStatus: string) => {
      mergeAutopilotConfig(deps, tenantId, (fresh) =>
        fresh.roi.lastRunAt === claimAt.toISOString()
          ? { ...fresh, roi: { ...fresh.roi, lastStatus } }
          : null);
    };
    try {
      const { report, recipients } = await sendRoiReport(deps, tenantId, claimAt, `manual:${claimAt.toISOString()}`);
      recordOutcome('sent');
      res.json({ sent: true, recipients, report });
    } catch (err) {
      recordOutcome(`failed: ${String((err as any)?.message || err).slice(0, 160)}`);
      createContextLogger(logger).error({ err }, 'ROI report send failed');
      res.status(502).json({ error: 'Email provider rejected the report send' });
    }
  });

  router.post('/reports/run-due', admin, requireJsonObject, async (req: Request, res: Response) => {
    const result = await runDueAutopilotForTenant(deps, req.tenantId!);
    res.json(result);
  });

  return router;
}
