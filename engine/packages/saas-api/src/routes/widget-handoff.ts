import { Request, Response } from 'express';
import {
  ConversationRepository,
  HandoffRequestRepository,
  LeadRepository,
  Lead,
} from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { requestHandoff } from '../services/handoff-request';

const logger = createLogger('saas-api:widget-handoff');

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
      const { sessionId, visitorEmail, email, phone, name, message } = req.body || {};
      if (!sessionId || typeof sessionId !== 'string' || sessionId.length > 200) {
        return res.status(400).json({ error: 'sessionId is required' });
      }
      const contactEmail = typeof (visitorEmail ?? email) === 'string' ? (visitorEmail ?? email).trim() : '';
      if (contactEmail && !EMAIL_RE.test(contactEmail)) {
        return res.status(400).json({ error: 'A valid email address is required' });
      }
      const contactPhone = typeof phone === 'string' && phone.trim() ? phone.trim().slice(0, 40) : undefined;
      const contactName = typeof name === 'string' && name.trim() ? name.trim().slice(0, 120) : undefined;
      const note = typeof message === 'string' && message.trim() ? message.trim().slice(0, 2000) : undefined;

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
