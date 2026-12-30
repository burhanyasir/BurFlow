import { Request, Response } from 'express';
import {
  ConversationRepository,
  HandoffRequestRepository,
  LeadRepository,
  Lead,
} from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { requestHandoff } from '../services/handoff-request';
import { createRateLimit } from '../middleware/rate-limit';
import { chatMountBudgetExhausted, sendChatMountBusy } from '../middleware/chat-load';

const logger = createLogger('saas-api:widget-handoff');

/**
 * Handoff spam bounds. Every unique sessionId creates a conversation, a
 * pending handoff, a sales-qualified lead and a tenant alert
 * (email/Slack/webhook) — previously bounded only by the global
 * 100/min-per-IP limiter, so one widget token could flood a tenant's
 * Lead Inbox and alert channels. Legitimate handoffs are rare:
 * 10/min per IP+tenant and 30/min per tenant is generous headroom.
 * Mounted in index.ts ahead of the handler (tenant is known there from
 * publicChatAuth); exported so the limits are unit-testable.
 */
export const widgetHandoffIpLimiter = createRateLimit({
  windowMs: 60_000,
  max: 10,
  keyFn: (req) => `widget-handoff:${req.ip || 'unknown'}:${req.tenantId || ''}`,
  message: 'Too many handoff requests. Please wait a moment.',
});
export const widgetHandoffTenantLimiter = createRateLimit({
  windowMs: 60_000,
  max: 30,
  keyFn: (req) => `widget-handoff-tenant:${req.tenantId || 'unknown'}`,
  message: 'Too many handoff requests. Please wait a moment.',
});

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export interface WidgetHandoffDeps {
  conversationRepo: ConversationRepository;
  handoffRepo: HandoffRequestRepository;
  leadRepo: LeadRepository;
  /** Fired after a lead is captured/updated so the tenant gets alerted. */
  onLeadCaptured?: (lead: Lead, message: string) => void;
}

/**
 * POST /api/widget/handoff — a visitor asked the sales agent to connect
 * them with the team and left contact details in the handoff form.
 *
 * Beyond recording the handoff request, this upserts a real lead (email +
 * phone) keyed by tenant+session, so the contact lands in the Lead Inbox
 * and triggers the tenant's lead alerts instead of vanishing into a
 * handoff row nobody is notified about.
 */
export function createWidgetHandoffHandler(deps: WidgetHandoffDeps) {
  return (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId;
      if (!tenantId) return res.status(401).json({ error: 'Tenant context required' });
      const { sessionId, visitorEmail, email, phone, name, message, preferredDate, preferredTime } = req.body || {};
      if (!sessionId || typeof sessionId !== 'string' || sessionId.length > 200) {
        return res.status(400).json({ error: 'sessionId is required' });
      }
      const contactEmail = typeof (visitorEmail ?? email) === 'string' ? (visitorEmail ?? email).trim() : '';
      // Length cap before the regex/store: phone/name/message were
      // sliced, but email was stored and alerted at arbitrary length.
      if (contactEmail.length > 254 || (contactEmail && !EMAIL_RE.test(contactEmail))) {
        return res.status(400).json({ error: 'A valid email address is required' });
      }
      const contactPhone = typeof phone === 'string' && phone.trim() ? phone.trim().slice(0, 40) : undefined;
      const contactName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 120) : undefined;
      const note = typeof message === 'string' && message.trim() ? message.trim().slice(0, 2000) : undefined;
      // Lead/booking form preferred slot (slice A): a booking request
      // behind the chat, never a confirmed booking. Strict shapes;
      // a malformed or past date is a 400 so the form keeps the
      // typed values instead of silently dropping the slot.
      let slotDate: string | undefined;
      if (preferredDate !== undefined && preferredDate !== null && preferredDate !== '') {
        if (typeof preferredDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(preferredDate)
          || Number.isNaN(Date.parse(`${preferredDate}T00:00:00Z`))
          || new Date(`${preferredDate}T00:00:00Z`).toISOString().slice(0, 10) !== preferredDate) {
          return res.status(400).json({ error: 'preferredDate must be a valid yyyy-mm-dd date' });
        }
        if (preferredDate < new Date().toISOString().slice(0, 10)) {
          return res.status(400).json({ error: 'preferredDate must not be in the past' });
        }
        slotDate = preferredDate;
      }
      let slotTime: string | undefined;
      if (preferredTime !== undefined && preferredTime !== null && preferredTime !== '') {
        if (typeof preferredTime !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(preferredTime)) {
          return res.status(400).json({ error: 'preferredTime must be HH:MM' });
        }
        slotTime = preferredTime;
      }
      // Contact is email OR phone (form parity): neither is a 400,
      // not a contactless handoff row nobody can reply to.
      if (!contactEmail && !contactPhone) {
        return res.status(400).json({ error: 'An email address or phone number is required' });
      }

      // Lat2253: the handoff mount is stamped with the shared
      // mount budget (index.ts) and the auth/origin stages race
      // it. The writes below are sync (sync DB bridge) and cannot
      // be interrupted mid-call, so an already-exhausted budget
      // must not dispatch them at all: coded busy terminal, form
      // + typed values kept for retry, no half-recorded lead.
      // Validation verdicts above (400) are real and stay first.
      if (chatMountBudgetExhausted(req)) return sendChatMountBusy(res);

      const { handoff, created, leadId } = requestHandoff(
        {
          conversationRepo: deps.conversationRepo,
          handoffRepo: deps.handoffRepo,
          leadRepo: deps.leadRepo,
          onLeadCaptured: deps.onLeadCaptured,
        },
        {
          tenantId,
          sessionId,
          email: contactEmail || undefined,
          phone: contactPhone,
          name: contactName,
          message: note,
          preferredDate: slotDate,
          preferredTime: slotTime,
        },
      );

      res.json({
        success: true,
        message: 'Your request has been received. Someone will reach out shortly.',
        handoffId: handoff.id,
        created,
        ...(leadId ? { leadId } : {}),
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Handoff request failed');
      res.status(500).json({ error: 'Failed to submit handoff request' });
    }
  };
}
