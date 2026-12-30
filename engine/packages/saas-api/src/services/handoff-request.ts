import {
  ConversationRepository,
  HandoffRequestRepository,
  LeadRepository,
  Lead,
  HandoffRequest,
  Conversation,
} from '@conversation-engine/saas-core';
import { takeoverEvents } from './takeover-events';

/**
 * The single visitor-handoff path. Both entry points — the widget
 * follow-up form (/api/widget/handoff) and the "talk to a human"
 * button (/api/support/request-human) — land here, so a request
 * always produces the same state:
 *   - one pending handoff_requests row per tenant+session (reused,
 *     enriched with contact details when they arrive later),
 *   - the conversation in human_takeover while staying 'active' so
 *     the agent inbox (which lists active conversations) sees it and
 *     the sales agent stops answering,
 *   - a lead when contact details were left, with the tenant alert.
 * Previously the form path escalated (and ended) the conversation
 * without takeover, and the button path created a support ticket
 * with no handoff row or lead — each invisible to half the tooling.
 */
export interface HandoffRequestDeps {
  conversationRepo: ConversationRepository;
  handoffRepo: HandoffRequestRepository;
  leadRepo?: LeadRepository;
  onLeadCaptured?: (lead: Lead, message: string) => void;
  /** Fired once, when the pending handoff is first created. */
  onHandoffCreated?: (handoff: HandoffRequest, conversation: Conversation) => void;
}

export interface HandoffRequestInput {
  tenantId: string;
  sessionId: string;
  email?: string;
  phone?: string;
  name?: string;
  message?: string;
  /** Preferred booking slot from the lead/booking form. A request
   *  for the team to confirm — never a confirmed booking. */
  preferredDate?: string;
  preferredTime?: string;
}

export interface HandoffRequestResult {
  handoff: HandoffRequest;
  created: boolean;
  conversation: Conversation;
  leadId?: string;
}

export function requestHandoff(
  deps: HandoffRequestDeps,
  input: HandoffRequestInput,
): HandoffRequestResult {
  const { tenantId, sessionId } = input;
  let conversation = deps.conversationRepo.findBySession(tenantId, sessionId);
  if (!conversation) {
    conversation = deps.conversationRepo.create(tenantId, sessionId);
  }
  // Keep status 'active': the agent inbox lists active conversations,
  // and 'escalated' also stamps ended_at. Takeover is the state that
  // suppresses automated replies.
  if (conversation.status !== 'active') {
    deps.conversationRepo.updateStatus(conversation.id, 'active', tenantId);
  }
  if (conversation.sessionState !== 'human_takeover') {
    conversation = deps.conversationRepo.setSessionState(conversation.id, 'human_takeover', undefined, tenantId)
      || conversation;
  }

  const { handoff, created } = deps.handoffRepo.createOrReusePending({
    tenantId,
    sessionId,
    visitorEmail: input.email || undefined,
    conversationSummary: input.message || undefined,
  });

  let leadId: string | undefined;
  if (deps.leadRepo && (input.email || input.phone)) {
    const { lead, isNew } = deps.leadRepo.upsertBySession({
      tenantId,
      sessionId,
      conversationId: conversation.id,
      email: input.email || undefined,
      phone: input.phone || undefined,
      name: input.name || undefined,
      qualificationStatus: 'sales_qualified',
      leadScore: 80,
      buyingIntent: 'high',
      source: 'chat',
      metadata: {
        handoff: true,
        handoffId: handoff.id,
        ...(input.message ? { message: input.message } : {}),
        ...((input.preferredDate || input.preferredTime)
          ? {
            bookingRequest: {
              ...(input.preferredDate ? { preferredDate: input.preferredDate } : {}),
              ...(input.preferredTime ? { preferredTime: input.preferredTime } : {}),
              status: 'requested',
            },
          }
          : {}),
      },
    });
    leadId = lead.id;
    // Alert when the lead is first created OR the handoff itself is
    // newly created. A visitor who left contact details earlier in
    // the chat (lead exists) and only then asks for a human produced
    // NO alert before — the owner never learned. Repeat submits of
    // the same pending handoff still alert only once (created=false
    // and isNew=false).
    if (isNew || created) {
      try {
        const slot = [input.preferredDate, input.preferredTime].filter(Boolean).join(' ');
        deps.onLeadCaptured?.(lead,
          [input.message, slot ? `Preferred booking slot (to confirm): ${slot}` : '']
            .filter(Boolean).join(' — ')
          || 'Visitor requested a handoff from the widget.');
      } catch { /* alert failure must not lose the handoff */ }
    }
  }

  if (created) {
    try {
      takeoverEvents.emit({
        type: 'TAKEOVER_STARTED',
        tenantId,
        sessionId,
        conversationId: conversation.id,
        payload: { reason: 'visitor_requested', handoffId: handoff.id },
      });
    } catch { /* realtime is best-effort */ }
    try {
      deps.onHandoffCreated?.(handoff, conversation);
    } catch { /* notification failure must not lose the handoff */ }
  }

  return { handoff, created, conversation, leadId };
}
