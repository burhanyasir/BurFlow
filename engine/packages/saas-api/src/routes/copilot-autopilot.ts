import { Router, Request, Response } from 'express';
import {
  TenantRepository, ConversationRepository, MessageRepository, LeadRepository,
  WidgetConfigRepository, Lead,
} from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { staffOrAbove, adminOrOwner } from '../middleware/roles';
import { requireJsonObject, validateUUID } from '../middleware/validate';
import { getEmailService, EmailPayload } from '../services/email';
import {
  AutopilotConfig, DEFAULT_AUTOPILOT_CONFIG, PresenceStore, SlaEntryInput,
  autopilotStateOf, buildChannelHub, buildCopilotDrafts, buildRoiReport,
  computeSla, consentOf, nextReportRun, planFollowups, renderRoiReportText,
  sanitizeAutopilotConfig, DraftTone,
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
  sendEmail?: (payload: EmailPayload) => Promise<boolean | void>;
  whatsappConfiguredFor?: (tenantId: string) => boolean;
}

function settingsOf(tenantRepo: TenantRepository, tenantId: string): Record<string, any> {
  const tenant = tenantRepo.findById(tenantId);
  const settings = (tenant as any)?.settings;
  return settings && typeof settings === 'object' ? settings : {};
}

export function getAutopilotConfig(deps: AutopilotDeps, tenantId: string): AutopilotConfig {
  return sanitizeAutopilotConfig(settingsOf(deps.tenantRepo, tenantId).autopilot || {}, DEFAULT_AUTOPILOT_CONFIG);
}

export function saveAutopilotConfig(deps: AutopilotDeps, tenantId: string, config: AutopilotConfig): AutopilotConfig {
  const settings = settingsOf(deps.tenantRepo, tenantId);
  deps.tenantRepo.update(tenantId, { settings: { ...settings, autopilot: config } as any });
  return config;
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
  const queued = plan.due.map((item) => {
    const lead = leads.find((l) => l.id === item.leadId)!;
    const previous = autopilotStateOf(lead);
    deps.leadRepo.update(lead.id, {
      metadata: {
        ...((lead.metadata as any) || {}),
        autopilot: {
          ...previous,
          status: 'queued',
          channel: item.channel,
          draft: item.draft,
          subject: item.subject,
          pendingTouch: item.touch,
          reason: item.reason,
          lastQueuedAt: now.toISOString(),
          queuedBy: actor,
        },
      },
    });
    return item;
  });
  return { queued, excluded: plan.excluded };
}

async function sendRoiReport(deps: AutopilotDeps, tenantId: string, now = new Date()) {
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
  });
  const text = renderRoiReportText(report, tenant?.name || 'your workspace');
  const send = deps.sendEmail || ((payload: EmailPayload) => getEmailService().send(payload));
  for (const to of config.roi.recipients) {
    const sent = await send({ to, subject: `BurFlow ROI report — last ${config.roi.periodDays} days`, text });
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

  const claimed: AutopilotConfig = {
    ...config,
    roi: { ...config.roi, nextRunAt: nextReportRun(config.roi, now).toISOString(), lastRunAt: now.toISOString(), lastStatus: 'sending' },
  };
  saveAutopilotConfig(deps, tenantId, claimed);
  try {
    await sendRoiReport(deps, tenantId, now);
    const after = getAutopilotConfig(deps, tenantId);
    saveAutopilotConfig(deps, tenantId, { ...after, roi: { ...after.roi, lastStatus: 'sent' } });
    result.roiSent = true;
  } catch (err: any) {
    const after = getAutopilotConfig(deps, tenantId);
    saveAutopilotConfig(deps, tenantId, {
      ...after,
      roi: { ...after.roi, lastStatus: `failed: ${String(err?.message || err).slice(0, 160)}` },
    });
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
  if (process.env.AUTOPILOT_SCHEDULER === 'off') return null;
  const tick = async () => {
    for (const tenantId of deps.listTenantIds()) {
      try {
        await runDueAutopilotForTenant(deps, tenantId);
      } catch (err) {
        createContextLogger(logger).error({ err, tenantId }, 'Autopilot scheduler tick failed');
      }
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
  const whatsappConfigured = (tenantId: string) =>
    deps.whatsappConfiguredFor ? deps.whatsappConfiguredFor(tenantId) : process.env.WHATSAPP_TENANT_ID === tenantId;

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
    res.json(buildCopilotDrafts(conversation, messages, lead, tone));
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
    const state = autopilotStateOf(lead) as Record<string, any>;
    if (state.status !== 'queued') {
      return res.status(409).json({ error: 'This follow-up is not queued for approval' });
    }
    if (consentOf(lead) !== 'granted') {
      return res.status(409).json({
        error: 'Recorded consent is required before sending. The draft stays queued.',
        code: 'consent_required',
        consent: consentOf(lead),
      });
    }
    const draft = typeof req.body.draft === 'string' && req.body.draft.trim() ? req.body.draft.slice(0, 4000) : state.draft;
    const now = new Date().toISOString();
    try {
      if (state.channel === 'email') {
        if (!lead.email) return res.status(409).json({ error: 'Lead has no email address' });
        const send = deps.sendEmail || ((payload: EmailPayload) => getEmailService().send(payload));
        const tenant = deps.tenantRepo.findById(req.tenantId!);
        const wc = deps.widgetConfigRepo.get(req.tenantId!);
        const sent = await send({
          to: lead.email,
          // Visitor reply lands in the tenant inbox, not BurFlow's.
          replyTo: wc?.notificationEmail || tenant?.notificationEmail || undefined,
          subject: state.subject || 'Following up on your enquiry', text: draft,
        });
        if (sent === false) throw new Error('Email provider rejected the send');
        deps.leadRepo.update(lead.id, {
          metadata: {
            ...((lead.metadata as any) || {}),
            autopilot: {
              ...state, status: 'sent', draft,
              touchCount: state.pendingTouch || (state.touchCount || 0) + 1,
              lastSentAt: now, approvedBy: req.user!.sub,
            },
          },
        });
        return res.json({ leadId: lead.id, status: 'sent', channel: 'email', sentAt: now });
      }
      // WhatsApp / call tasks are approved and handed back ready — the API
      // does not pretend a message went out on a channel it cannot send on.
      deps.leadRepo.update(lead.id, {
        metadata: {
          ...((lead.metadata as any) || {}),
          autopilot: { ...state, status: 'ready_to_send', draft, approvedBy: req.user!.sub },
        },
      });
      return res.json({
        leadId: lead.id, status: 'ready_to_send', channel: state.channel, draft,
        note: 'Approved and ready. Send it from the channel itself — BurFlow did not send it.',
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Follow-up send failed');
      return res.status(502).json({ error: 'Email provider rejected the send; the draft stays queued' });
    }
  });

  router.post('/followups/:leadId/reject', admin, requireJsonObject, (req: Request, res: Response) => {
    const lead = loadLead(req, res);
    if (!lead) return;
    const state = autopilotStateOf(lead);
    deps.leadRepo.update(lead.id, {
      metadata: { ...((lead.metadata as any) || {}), autopilot: { ...state, status: 'rejected', approvedBy: req.user!.sub } },
    });
    res.json({ leadId: lead.id, status: 'rejected' });
  });

  router.post('/followups/:leadId/opt-out', staff, requireJsonObject, (req: Request, res: Response) => {
    const lead = loadLead(req, res);
    if (!lead) return;
    const state = autopilotStateOf(lead);
    deps.leadRepo.update(lead.id, {
      metadata: {
        ...((lead.metadata as any) || {}),
        optOut: true,
        autopilot: { ...state, status: 'rejected', optOut: true },
      },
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
    });
    const tenant = deps.tenantRepo.findById(tenantId);
    res.json({ report, text: renderRoiReportText(report, tenant?.name || 'your workspace'), schedule: config.roi });
  });

  router.post('/reports/run', admin, requireJsonObject, async (req: Request, res: Response) => {
    const tenantId = req.tenantId!;
    const config = getAutopilotConfig(deps, tenantId);
    if (req.body.dryRun === true) {
      const { entries, leads } = loadEntries(deps, tenantId);
      const report = buildRoiReport({
        entries, leads, periodDays: config.roi.periodDays,
        avgDealValue: config.roi.avgDealValue, closeRatePct: config.roi.closeRatePct,
        monthlyCost: config.roi.monthlyCost, currency: config.roi.currency,
      });
      const tenant = deps.tenantRepo.findById(tenantId);
      return res.json({ dryRun: true, report, text: renderRoiReportText(report, tenant?.name || 'your workspace') });
    }
    if (!config.roi.recipients.length) {
      return res.status(400).json({ error: 'Add report recipients in config first' });
    }
    try {
      const { report, recipients } = await sendRoiReport(deps, tenantId);
      const after = getAutopilotConfig(deps, tenantId);
      saveAutopilotConfig(deps, tenantId, {
        ...after,
        roi: {
          ...after.roi,
          lastRunAt: new Date().toISOString(),
          lastStatus: 'sent',
          nextRunAt: after.roi.enabled ? nextReportRun(after.roi).toISOString() : null,
        },
      });
      res.json({ sent: true, recipients, report });
    } catch (err) {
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
