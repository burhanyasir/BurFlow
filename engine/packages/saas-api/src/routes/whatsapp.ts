import { Router, Request, Response, NextFunction } from 'express';
import { createHmac, timingSafeEqual } from 'crypto';
import {
  ConversationRepository, MessageRepository, UsageRepository,
  LeadService, WhatsAppClient, WhatsAppNotConfiguredError,
  extractContactDetails, mapScoreToBuyingIntent, hasContactInfo, WidgetConfigRepository,
  type AsyncSqlDatabase, type LeadRepository,
} from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import {
  processConversationBrain,
  DefaultKnowledgeBaseProvider,
  KnowledgeBaseProvider,
  normalizeMessageContent,
  PayloadValidationError,
  detectCrisis, canonicalBusinessType, resolveCapabilityProfile,
} from '@conversation-engine/conversation-orchestrator';
import { executePipeline } from '../orchestrator';
import { DEFAULT_TENANT_POLICY } from '../orchestrator/types';
import { requireJsonObject, MESSAGE_MAX } from '../middleware/validate';
import { dispatchLeadWebhook, dispatchLeadWebhookAsync } from '../services/webhook-dispatcher';
import { dispatchLeadNotifications, LeadNotificationConfig } from '../services/lead-notifier';
import { detectEmergency, EMERGENCY_REPLY, detectDiagnosisRequest, DIAGNOSIS_REPLY, advanceBooking, bookingSummary, storeBookingBlockedReply, mismatchedBookingBlockedReply, type BookingDraft } from '../services/booking';
import { consentRecord, isStopMessage, STOP_REPLY } from '../services/booking-lifecycle';
import { bookingReplyWithInfoHalf } from '../services/booking-compound';
import { sanitizeOrderContext, CHAT_FALLBACK_RESPONSE, type LeadCaptureOptions } from './chat';

const logger = createLogger('saas-api:whatsapp');

/** Mask a visitor phone for logs: last 2 digits only (PII minimisation,
 *  security29 — the raw number was logged in the `to` field). */
export function maskPhoneForLog(value: string): string {
  const digits = String(value || '').replace(/\D/g, '');
  return digits.length >= 2 ? `***${digits.slice(-2)}` : '***';
}

interface WhatsAppTextMessage {
  from: string;
  id: string;
  timestamp: string;
  type: string;
  text?: { body: string };
}

interface WhatsAppWebhookValue {
  messaging_product: string;
  metadata?: { display_phone_number?: string; phone_number_id?: string };
  contacts?: { profile?: { name?: string }; wa_id?: string }[];
  messages?: WhatsAppTextMessage[];
  statuses?: unknown[];
}

interface WhatsAppWebhookPayload {
  object?: string;
  entry?: {
    id?: string;
    changes?: { field?: string; value?: WhatsAppWebhookValue }[];
  }[];
}

export interface WhatsAppRouteOptions {
  conversationRepo: ConversationRepository;
  messageRepo: MessageRepository;
  usageRepo: UsageRepository;
  kbProvider?: KnowledgeBaseProvider;
  leadOptions?: LeadCaptureOptions;
  whatsappClient?: WhatsAppClient;
  /** Verification token for GET challenge handshake. Defaults to WHATSAPP_VERIFY_TOKEN env. */
  verifyToken?: string;
  /** App secret for X-Hub-Signature-256 verification of inbound webhooks. Defaults to WHATSAPP_APP_SECRET env. */
  appSecret?: string;
  /** Tenant that owns the configured WhatsApp phone number. Defaults to WHATSAPP_TENANT_ID env. */
  tenantId?: string;
  /** Meta phone_number_id bound to that tenant. Defaults to WHATSAPP_PHONE_NUMBER_ID env. */
  phoneNumberId?: string;
  /** Plan conversation-quota check (same rule as widget chat). When it
   * returns false the brain does not run; safety replies still send. */
  checkConversationQuota?: (tenantId: string) => boolean | Promise<boolean>;
  /** Tenant profile store, to resolve the booking business type
   *  exactly as widget chat does (store tenants must not take
   *  appointment bookings over WhatsApp either). */
  widgetConfigRepo?: WidgetConfigRepository;
  /** Async DB pool (optional, lat0253/lat0353/lat0432): when present,
   *  WhatsApp lead reads/writes (capture, STOP opt-out, booking
   *  persist/escape), the turn core (conversation find/create/
   *  increment, message create, usage increment, widget-config get)
   *  and the lead webhook enqueue (captured/qualified) ride the
   *  chat-path async twins instead of freezing the event loop on
   *  the sync bridge. Absent/null keeps exact sync behaviour. */
  asyncDb?: AsyncSqlDatabase | null;
  /** Explicit tenant currency (tenants.currency); absent/null = KB detection. */
  getTenantCurrency?: (tenantId: string) => Promise<string | null> | string | null;
}

const HUB_SIGNATURE_HEADER = 'x-hub-signature-256';
const SHA256_SIGNATURE_RE = /^[0-9a-f]{64}$/i;

/**
 * Verify Meta's X-Hub-Signature-256 header ("sha256=<hex-hmac>") over the RAW
 * request body using the WhatsApp app secret. Constant-time comparison.
 * Returns false for missing, malformed, or mismatched signatures — never logs
 * the header value or the secret.
 */
export function verifyHubSignature(rawBody: Buffer | undefined, signatureHeader: string | undefined, appSecret: string): boolean {
  if (!appSecret || !rawBody) return false;
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) return false;
  const provided = signatureHeader.slice('sha256='.length);
  if (!SHA256_SIGNATURE_RE.test(provided)) return false;
  const expected = createHmac('sha256', appSecret).update(rawBody).digest('hex');
  const a = Buffer.from(provided.toLowerCase(), 'hex');
  const b = Buffer.from(expected, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

function isTextMessage(message: unknown): message is WhatsAppTextMessage {
  if (!message || typeof message !== 'object') return false;
  const m = message as WhatsAppTextMessage;
  return typeof m.from === 'string' && typeof m.text?.body === 'string';
}

export function createWhatsAppRoutes(options: WhatsAppRouteOptions): Router {
  const {
    conversationRepo, messageRepo, usageRepo,
    kbProvider, leadOptions, whatsappClient,
  } = options;
  const router = Router();
  const kb = kbProvider || new DefaultKnowledgeBaseProvider();
  const client = whatsappClient || new WhatsAppClient();
  const asyncDb = options.asyncDb ?? null;

  // Lead read/write seam (lat0253, mirroring chat.ts lat0153): pool
  // only when asyncDb AND the async twin exist; exact sync fallback
  // otherwise. Failures land in the same handler catches as the sync
  // throws did (STOP/escape best-effort, booking saved=false retry
  // reply, capture logged) — semantics unchanged, bridge avoided.
  const findLeadBySession = async (tenantId: string, sessionId: string) => {
    if (!leadOptions?.leadRepo) return null;
    return asyncDb && typeof leadOptions.leadRepo.findBySessionAsync === 'function'
      ? leadOptions.leadRepo.findBySessionAsync(asyncDb, tenantId, sessionId)
      : leadOptions.leadRepo.findBySession(tenantId, sessionId);
  };
  const upsertLeadBySession = async (
    data: Parameters<LeadRepository['upsertBySession']>[0],
  ) => {
    const repo = leadOptions!.leadRepo!;
    return asyncDb && typeof repo.upsertBySessionAsync === 'function'
      ? repo.upsertBySessionAsync(asyncDb, data)
      : repo.upsertBySession(data);
  };
  const updateLeadById = async (
    id: string, tenantId: string,
    updates: Parameters<LeadRepository['updateLead']>[2],
  ) => {
    const repo = leadOptions!.leadRepo!;
    return asyncDb && typeof repo.updateLeadAsync === 'function'
      ? repo.updateLeadAsync(asyncDb, id, tenantId, updates)
      : repo.updateLead(id, tenantId, updates);
  };
  const upsertLeadViaService = async (
    input: Parameters<LeadService['upsertLead']>[0],
  ) => {
    const service = leadOptions!.leadService!;
    return asyncDb && typeof service.upsertLeadAsync === 'function'
      ? service.upsertLeadAsync(asyncDb, input)
      : service.upsertLead(input);
  };
  // Lead webhook enqueue seam (lat0432, chat latency-1032 twin):
  // captureLeadFromTurn is awaited before the reply record/send, and
  // its two dispatches (lead.captured + lead.qualified) ran the sync
  // listByTenant + per-webhook delivery INSERT/requery on the
  // Atomics.wait bridge — freezing every visitor and delaying this
  // reply. With the pool AND both repo twins present the enqueue
  // rides dispatchLeadWebhookAsync; exact sync fallback otherwise
  // (no pool, or partial repo fakes without twins). Awaited, not
  // fire-and-forget, so semantics stay exact: captured before
  // qualified, both complete before notify/reply, and failures stay
  // isolated inside the dispatcher (never thrown into the turn).
  const dispatchLeadWebhookTurn = async (
    tenantId: string,
    eventType: 'lead.captured' | 'lead.qualified',
    payload: Record<string, unknown>,
  ) => {
    const webhookRepo = leadOptions!.webhookRepo!;
    const webhookDeliveryRepo = leadOptions!.webhookDeliveryRepo!;
    if (asyncDb
      && typeof webhookRepo.listByTenantAsync === 'function'
      && typeof webhookDeliveryRepo.createAsync === 'function') {
      await dispatchLeadWebhookAsync(
        webhookRepo, webhookDeliveryRepo, asyncDb, tenantId, eventType, payload,
      );
    } else {
      dispatchLeadWebhook(webhookRepo, webhookDeliveryRepo, tenantId, eventType, payload);
    }
  };

  // Turn-core seam (lat0353, mirroring chat.ts): conversation /
  // message / usage / widget-config ops ride the async twins when
  // the pool AND the twin exist; exact sync fallback otherwise
  // (partial repo fakes without twins keep working, as lat0253's
  // harness proved). Every site is awaited in the same order the
  // sync calls ran, so failures land in the same handler catches /
  // router 500 + claim-release path as the sync throws did.
  const findConversationBySession = async (tenantId: string, sessionId: string) =>
    asyncDb && typeof conversationRepo.findBySessionAsync === 'function'
      ? conversationRepo.findBySessionAsync(asyncDb, tenantId, sessionId)
      : conversationRepo.findBySession(tenantId, sessionId);
  const createConversation = async (tenantId: string, sessionId: string) =>
    asyncDb && typeof conversationRepo.createAsync === 'function'
      ? conversationRepo.createAsync(asyncDb, tenantId, sessionId)
      : conversationRepo.create(tenantId, sessionId);
  const incrementMessageCount = async (id: string, tenantId: string) => {
    if (asyncDb && typeof conversationRepo.incrementMessageCountAsync === 'function') {
      await conversationRepo.incrementMessageCountAsync(asyncDb, id, 1, tenantId);
    } else {
      conversationRepo.incrementMessageCount(id, 1, tenantId);
    }
  };
  const createMessage = async (data: Parameters<MessageRepository['create']>[0]) =>
    asyncDb && typeof messageRepo.createAsync === 'function'
      ? messageRepo.createAsync(asyncDb, data)
      : messageRepo.create(data);
  const incrementUsageMessages = async (tenantId: string, period: string) => {
    if (asyncDb && typeof usageRepo.incrementMessagesAsync === 'function') {
      await usageRepo.incrementMessagesAsync(asyncDb, tenantId, period);
    } else {
      usageRepo.incrementMessages(tenantId, period);
    }
  };
  const getWidgetConfig = async (tenantId: string) => {
    const repo = options.widgetConfigRepo!;
    return asyncDb && typeof repo.getAsync === 'function'
      ? repo.getAsync(asyncDb, tenantId)
      : repo.get(tenantId);
  };
  // Assistant-reply record, repeated verbatim at every early-return
  // branch: message row (seq +2) then the two count increments
  // (user + assistant), awaited sequentially exactly as the sync
  // calls ran — no merged amount, no parallel reordering.
  const recordAssistantReply = async (
    conversation: { id: string; messageCount: number },
    tenantId: string, content: string,
  ) => {
    await createMessage({
      conversationId: conversation.id,
      tenantId,
      role: 'assistant',
      content,
      sequenceNumber: conversation.messageCount + 2,
    });
    await incrementMessageCount(conversation.id, tenantId);
    await incrementMessageCount(conversation.id, tenantId);
  };

  const verifyToken = (): string => {
    const token = (options.verifyToken || process.env.WHATSAPP_VERIFY_TOKEN || '').trim();
    if (!token) throw new WhatsAppNotConfiguredError('VERIFY_TOKEN');
    return token;
  };

  const resolveTenantId = (): string | null => {
    const tenantId = (options.tenantId || process.env.WHATSAPP_TENANT_ID || '').trim();
    return tenantId || null;
  };

  // One Meta app (one app secret) can serve several phone numbers, so a
  // valid signature alone does not prove the message was sent to THIS
  // tenant's number. FAIL CLOSED: inbound is processed only when BOTH a
  // tenant and its phone_number_id are configured AND the payload's
  // phone_number_id matches exactly. Unconfigured/unmapped/mismatched
  // payloads are acknowledged and dropped — never routed into a demo or
  // default tenant, never answered, never creating a lead/booking.
  const resolvePhoneNumberId = (): string => {
    return (options.phoneNumberId || process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim();
  };

  const captureLeadFromTurn = async (input: {
    tenantId: string;
    sessionId: string;
    conversationId: string;
    message: string;
    leadCapture?: { email?: string; phone?: string; name?: string; company?: string } | null;
    buyingIntentScore: number;
    orderContext?: Record<string, unknown> | null;
  }) => {
    if (!leadOptions?.leadService) return;
    try {
      const regexExtracted = extractContactDetails(input.message);
      const llmCapture = input.leadCapture || {};
      const extracted = {
        // S8: Regex exact-match takes priority for email/phone
        email: regexExtracted.email || llmCapture.email,
        phone: regexExtracted.phone || llmCapture.phone,
        name: llmCapture.name ?? regexExtracted.name,
        company: llmCapture.company ?? regexExtracted.company,
      };
      const orderContext = sanitizeOrderContext(input.orderContext);
      // Explicit order intent is a high-intent lead even before a
      // contact exists: capture it with the product context so the
      // CRM row is created now and the contact turn merges onto it
      // (metadata merge preserves orderContext).
      const effectiveScore = orderContext?.intent === 'order'
        ? Math.max(input.buyingIntentScore, 60) : input.buyingIntentScore;
      if (!hasContactInfo(extracted) && effectiveScore < 60) return;

      const result = await upsertLeadViaService({
        tenantId: input.tenantId,
        sessionId: input.sessionId,
        conversationId: input.conversationId,
        email: extracted?.email,
        phone: extracted?.phone,
        name: extracted?.name,
        company: extracted?.company,
        leadScore: effectiveScore,
        buyingIntent: mapScoreToBuyingIntent(effectiveScore),
        source: 'whatsapp',
        metadata: { message: input.message.slice(0, 500), channel: 'whatsapp', ...(orderContext ? { orderContext } : {}) },
      });
      if (!result) return;

      const payload = {
        id: result.lead.id,
        tenantId: result.lead.tenantId,
        sessionId: result.lead.sessionId,
        conversationId: result.lead.conversationId,
        email: result.lead.email,
        phone: result.lead.phone,
        name: result.lead.name,
        company: result.lead.company,
        qualificationStatus: result.lead.qualificationStatus,
        leadScore: result.lead.leadScore,
        buyingIntent: result.lead.buyingIntent,
        source: result.lead.source,
        createdAt: result.lead.createdAt,
        updatedAt: result.lead.updatedAt,
      };
      if (result.isNew && leadOptions.webhookRepo && leadOptions.webhookDeliveryRepo) {
        await dispatchLeadWebhookTurn(input.tenantId, 'lead.captured', payload);
      }
      if (result.qualificationChanged && result.lead.qualificationStatus === 'sales_qualified' && leadOptions.webhookRepo && leadOptions.webhookDeliveryRepo) {
        await dispatchLeadWebhookTurn(input.tenantId, 'lead.qualified', payload);
      }

      if (result.isNew || (result.qualificationChanged && result.lead.qualificationStatus === 'sales_qualified')) {
        // Shared resolver first (tenant notificationEmail + team
        // fallback + Settings toggle/Slack, same as chat). The raw
        // widget-config path alone meant a default tenant — no
        // dashboard UI sets those fields — got NO alert for
        // WhatsApp leads, silently.
        if (leadOptions.notifyLeadCaptured) {
          leadOptions.notifyLeadCaptured(result.lead, { message: input.message });
        } else if (leadOptions.getNotificationConfig) {
          const notificationConfig = leadOptions.getNotificationConfig(input.tenantId);
          dispatchLeadNotifications(notificationConfig, result.lead);
        }
      }
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'WhatsApp lead capture failed');
    }
  };

  // Meta retries deliveries (and a captured signed payload can be
  // replayed): without dedup on the message id every retry re-ran the
  // pipeline, re-sent the reply, and re-counted usage. Bounded
  // in-process set; ids expire after 24h (Meta retry window).
  const seenMessageIds = new Map<string, number>();
  const MAX_SEEN_MESSAGE_IDS = 10_000;
  const MAX_MESSAGES_PER_PAYLOAD = 20;
  function claimMessageId(id: unknown): boolean {
    if (typeof id !== 'string' || !id) return true; // no id: cannot dedup
    const now = Date.now();
    const seenAt = seenMessageIds.get(id);
    if (seenAt && now - seenAt < 24 * 60 * 60 * 1000) return false;
    if (seenMessageIds.size >= MAX_SEEN_MESSAGE_IDS) {
      for (const [key, ts] of seenMessageIds) {
        if (now - ts >= 24 * 60 * 60 * 1000) seenMessageIds.delete(key);
      }
      // Still full of live ids: evict oldest-inserted.
      for (const key of seenMessageIds.keys()) {
        if (seenMessageIds.size < MAX_SEEN_MESSAGE_IDS) break;
        seenMessageIds.delete(key);
      }
    }
    seenMessageIds.set(id, now);
    return true;
  }

  const processInboundMessage = async (message: WhatsAppTextMessage, value: WhatsAppWebhookValue): Promise<{ status: number; error?: string }> => {
    const tenantId = resolveTenantId();
    if (!tenantId) {
      // Fail closed, ack-drop: a 5xx only makes Meta retry a message we
      // will never route; processing it would land it on a wrong tenant.
      logger.warn('WhatsApp webhook dropped: no tenant mapped (fail closed)');
      return { status: 200 };
    }

    // Self-sent messages from the business phone are echoed back by Meta — ignore.
    if (value.metadata?.display_phone_number && message.from === value.metadata.display_phone_number.replace(/\D/g, '')) {
      return { status: 200 };
    }

    let normalizedText: string;
    try {
      normalizedText = normalizeMessageContent(message.text!.body, MESSAGE_MAX);
    } catch (err: unknown) {
      if (err instanceof PayloadValidationError) {
        return { status: 400, error: err.message };
      }
      throw err;
    }
    if (!normalizedText.trim()) {
      return { status: 400, error: 'Message content is required' };
    }

    // Map the sender's phone number to a persistent session so follow-ups
    // continue the same conversation through the LLM brain pipeline.
    const sessionId = `whatsapp:${message.from}`;
    let conversation = await findConversationBySession(tenantId, sessionId);
    if (!conversation) {
      conversation = await createConversation(tenantId, sessionId);
    }
    const conversationId = conversation.id;

    await createMessage({
      conversationId,
      tenantId,
      role: 'user',
      content: normalizedText,
      sequenceNumber: conversation.messageCount + 1,
    });

    const period = new Date().toISOString().slice(0, 7);
    await incrementUsageMessages(tenantId, period);

    // Safety intercepts run on WhatsApp exactly as on the widget:
    // a crisis, emergency or diagnosis request never reaches the
    // sales pipeline or lead capture on any channel. Crisis first —
    // it gets the empathetic reply, not the generic medical one.
    const crisis = detectCrisis(normalizedText);
    if (crisis) {
      (logger as any).warn(
        { event: 'crisis_detected', tenantId, conversationId, sessionId, category: crisis.category, language: crisis.language, ownerHandoff: true },
        'Crisis/self-harm message intercepted on WhatsApp — owner handoff flagged',
      );
    }
    const safetyReply = crisis ? crisis.reply
      : detectEmergency(normalizedText) ? EMERGENCY_REPLY
      : detectDiagnosisRequest(normalizedText) ? DIAGNOSIS_REPLY : null;
    if (safetyReply) {
      await recordAssistantReply(conversation, tenantId, safetyReply);
      const sendResult = await client.sendWhatsAppMessage(message.from, safetyReply);
      if (!sendResult.ok) {
        logger.error({ err: sendResult.error, status: sendResult.status, to: maskPhoneForLog(message.from) }, 'WhatsApp safety reply send failed');
        return { status: 502, error: 'Failed to deliver WhatsApp message' };
      }
      return { status: 200 };
    }

    // STOP/opt-out parity: record opt-out on the lead, confirm, stop.
    if (isStopMessage(normalizedText)) {
      try {
        const prior: any = await findLeadBySession(tenantId, sessionId);
        const optOutMeta = { ...((prior?.metadata as any) || {}), optOut: true, consent: false, optOutAt: new Date().toISOString() };
        if (prior) {
          // updateLead, not a partial upsertBySession (wrote leadScore=NaN).
          await updateLeadById(prior.id, tenantId, { metadata: optOutMeta } as any);
        } else if (leadOptions?.leadRepo) {
          await upsertLeadBySession({
            tenantId, sessionId, conversationId, phone: message.from,
            qualificationStatus: 'unqualified', leadScore: 0, buyingIntent: 'low',
            source: 'whatsapp', metadata: optOutMeta,
          } as any);
        }
      } catch { /* reply still sent */ }
      await recordAssistantReply(conversation, tenantId, STOP_REPLY);
      const r = await client.sendWhatsAppMessage(message.from, STOP_REPLY);
      return r.ok ? { status: 200 } : { status: 502, error: 'Failed to deliver WhatsApp message' };
    }

    // Booking parity: WhatsApp runs the same deterministic booking flow
    // as the widget and stores the same bookingRequests record, so a
    // WhatsApp booking is visible/decidable in the dashboard.
    // Tenant business profile, shared by booking classification and
    // the brain turn below (widget chat passes it; WhatsApp previously
    // did not, so a store tenant got the generic/SaaS brain on WhatsApp).
    let businessProfile: Record<string, unknown> | undefined;
    {
      // Same tenant classification as widget chat: profile + domain +
      // knowledge. Without it a store tenant took appointment
      // bookings over WhatsApp that the widget correctly blocks.
      let bookingBusinessType: string | undefined;
      if (options.widgetConfigRepo) {
        try {
          const wc: any = await getWidgetConfig(tenantId);
          const profile: Record<string, unknown> = { ...(wc?.businessProfile || {}) };
          businessProfile = profile;
          if (wc?.companyName) profile.companyName = wc.companyName;
          if (wc?.allowedDomains?.length) profile.domain = profile.domain || wc.allowedDomains[0];
          let knowledge = '';
          if (/\b(book|booking|appointment|demo|table|reservation|reserve|schedule|viewing|counselling|counseling|consultation)\b/i.test(normalizedText)) {
            try { knowledge = ((kb as KnowledgeBaseProvider).getBusinessKnowledge?.(tenantId) || '').slice(0, 30000); } catch { /* profile still classifies */ }
          }
          const capability = resolveCapabilityProfile(profile, knowledge);
          bookingBusinessType = capability.vertical === 'pet' && capability.booking
            ? 'pet services' : canonicalBusinessType(profile, knowledge) || undefined;
        } catch { /* kind falls back to message wording */ }
      }
      const storeBlocked = storeBookingBlockedReply(normalizedText, bookingBusinessType)
        || mismatchedBookingBlockedReply(normalizedText, bookingBusinessType);
      if (storeBlocked) {
        await recordAssistantReply(conversation, tenantId, storeBlocked);
        const r = await client.sendWhatsAppMessage(message.from, storeBlocked);
        return r.ok ? { status: 200 } : { status: 502, error: 'Failed to deliver WhatsApp message' };
      }
      let existingDraft: BookingDraft | null = null;
      try {
        const lead: any = await findLeadBySession(tenantId, sessionId);
        const stored = lead?.metadata?.booking as BookingDraft | undefined;
        // Same 2h draft TTL as widget chat: a stale collecting draft
        // must not hijack an unrelated message days later.
        if (stored && stored.status === 'collecting'
          && Date.now() - new Date(stored.updatedAt).getTime() < 2 * 60 * 60 * 1000) existingDraft = stored;
      } catch { /* best-effort */ }
      const turn = advanceBooking(existingDraft, normalizedText, { businessType: bookingBusinessType });
      if (turn?.escaped) {
        // Topic switch: tombstone the draft so it cannot restore and
        // hijack the next turn, then fall through to the pipeline.
        try {
          const prior: any = await findLeadBySession(tenantId, sessionId);
          if (prior) await updateLeadById(prior.id, tenantId, {
            metadata: { ...((prior.metadata as any) || {}), booking: { ...turn.draft, status: 'cancelled' } },
          } as any);
        } catch { /* pipeline still answers */ }
      } else if (turn) {
        let saved = false;
        if (!turn.cancelled && (turn.draft.name || turn.draft.contact || turn.complete)) {
          try {
            const prior: any = await findLeadBySession(tenantId, sessionId);
            const priorRequests: any[] = Array.isArray(prior?.metadata?.bookingRequests) ? prior.metadata.bookingRequests : [];
            const bookingRequests = turn.complete && !priorRequests.some((r: any) => r?.id === turn.draft.id)
              ? [...priorRequests, { ...turn.draft, source: 'whatsapp' }] : priorRequests;
            const metadata = {
              ...((prior?.metadata as any) || {}),
              booking: { ...turn.draft, source: 'whatsapp' }, bookingRequests,
              message: bookingSummary(turn.draft),
              ...(turn.complete ? consentRecord('whatsapp_booking_request') : {}),
            };
            if (leadOptions?.leadService) {
              await upsertLeadViaService({
                tenantId, sessionId, conversationId,
                email: turn.draft.email, phone: turn.draft.phone || message.from, name: turn.draft.name,
                leadScore: turn.complete ? 90 : 75, buyingIntent: 'high', source: 'whatsapp', metadata,
              });
              saved = true;
            } else if (leadOptions?.leadRepo) {
              await upsertLeadBySession({
                tenantId, sessionId, conversationId,
                email: turn.draft.email, phone: turn.draft.phone || message.from, name: turn.draft.name,
                qualificationStatus: 'sales_qualified', leadScore: turn.complete ? 90 : 75,
                buyingIntent: 'high', source: 'whatsapp', metadata,
              } as any);
              saved = true;
            }
          } catch (err: any) {
            logger.error({ err }, 'WhatsApp booking persistence failed');
          }
        }
        // Compound info+booking (hunt 04:53): same info-half
        // completion as widget chat on a fresh booking turn.
        let kbText = '';
        if (!existingDraft && !turn.cancelled) {
          try { kbText = ((kb as KnowledgeBaseProvider).getBusinessKnowledge?.(tenantId) || '').slice(0, 60000); } catch { /* decline-by-name still applies */ }
        }
        const reply = turn.complete && !saved
          ? "I have all the details, but I could not save the request just now, so nothing has been sent yet. Please send 'retry' in a moment."
          : !existingDraft && !turn.cancelled
            ? bookingReplyWithInfoHalf(normalizedText, turn.reply, kbText)
            : turn.reply;
        await recordAssistantReply(conversation, tenantId, reply);
        const r = await client.sendWhatsAppMessage(message.from, reply);
        return r.ok ? { status: 200 } : { status: 502, error: 'Failed to deliver WhatsApp message' };
      }
    }

    if (options.checkConversationQuota && !(await options.checkConversationQuota(tenantId))) {
      const limitReply = 'This chat has reached its monthly conversation limit, so I can\'t reply right now. Please contact the business directly, or try again next month.';
      await recordAssistantReply(conversation, tenantId, limitReply);
      const sendResult = await client.sendWhatsAppMessage(message.from, limitReply);
      if (!sendResult.ok) {
        logger.error({ err: sendResult.error, status: sendResult.status, to: maskPhoneForLog(message.from) }, 'WhatsApp quota reply send failed');
        return { status: 502, error: 'Failed to deliver WhatsApp message' };
      }
      return { status: 200 };
    }

    const brainFn = async (input: any) => processConversationBrain(input);
    let tenantCurrency: string | null = null;
    try { tenantCurrency = (await options.getTenantCurrency?.(tenantId)) ?? null; } catch { /* KB detection fallback */ }
    const pipelineResult = await executePipeline({
      message: normalizedText,
      sessionId,
      tenantId,
      brainFunction: brainFn,
      knowledgeBaseProvider: kb,
      businessProfile,
      tenantCurrency,
      policy: {
        qualification: DEFAULT_TENANT_POLICY.qualification,
        cta: DEFAULT_TENANT_POLICY.cta,
        smallTalk: DEFAULT_TENANT_POLICY.smallTalk,
        trustBuilding: DEFAULT_TENANT_POLICY.trustBuilding,
      },
    });

    const {
      response: pipelineResponse,
      buyingIntentScore,
      leadCapture,
      orderContext,
    } = pipelineResult as any;
    // Empty/blank pipeline answer must never reach WhatsApp as an
    // empty bubble (or a failed send): same honest fallback as chat.
    const finalResponse = typeof pipelineResponse === 'string' && pipelineResponse.trim()
      ? pipelineResponse
      : CHAT_FALLBACK_RESPONSE;

    await captureLeadFromTurn({
      tenantId,
      sessionId,
      conversationId,
      message: normalizedText,
      leadCapture,
      buyingIntentScore,
      orderContext,
    });

    await recordAssistantReply(conversation, tenantId, finalResponse);

    const sendResult = await client.sendWhatsAppMessage(message.from, finalResponse);
    if (!sendResult.ok) {
      logger.error({ err: sendResult.error, status: sendResult.status, to: maskPhoneForLog(message.from) }, 'WhatsApp outbound send failed');
      return { status: 502, error: 'Failed to deliver WhatsApp message' };
    }

    logger.info({ event: 'whatsapp_message', tenantId, conversationId, to: maskPhoneForLog(message.from) }, 'WhatsApp message processed');
    return { status: 200 };
  };

  // ─── Webhook verification challenge (Meta handshake) ─────────────
  router.get('/', (req: Request, res: Response) => {
    try {
      const mode = req.query['hub.mode'];
      const token = req.query['hub.verify_token'];
      const challenge = req.query['hub.challenge'];
      const expectedToken = verifyToken();
      const tokenOk = typeof token === 'string'
        && Buffer.byteLength(token) === Buffer.byteLength(expectedToken)
        && timingSafeEqual(Buffer.from(token), Buffer.from(expectedToken));
      if (mode === 'subscribe' && tokenOk && typeof challenge === 'string') {
        return res.status(200).send(challenge);
      }
      return res.status(403).json({ error: 'Verification failed: invalid hub.mode, hub.verify_token, or hub.challenge' });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'WhatsApp verification failed');
      return res.status(403).json({ error: 'Verification failed' });
    }
  });

  // ─── Inbound webhook events ──────────────────────────────────────
  // Fail closed: without an app secret there is no way to authenticate Meta's
  // delivery, so inbound events are refused rather than processed unauthenticated.
  const signatureGuard = (req: Request, res: Response, next: NextFunction): void => {
    const appSecret = (options.appSecret || process.env.WHATSAPP_APP_SECRET || '').trim();
    if (!appSecret) {
      createContextLogger(logger).error('WHATSAPP_APP_SECRET not configured — refusing unauthenticated webhook');
      res.status(500).json({ error: 'WhatsApp webhook signature verification is not configured' });
      return;
    }
    const rawBody = (req as any).rawBody as Buffer | undefined;
    if (!verifyHubSignature(rawBody, req.header(HUB_SIGNATURE_HEADER), appSecret)) {
      res.status(401).json({ error: 'Invalid signature' });
      return;
    }
    next();
  };

  router.post('/', signatureGuard, requireJsonObject, async (req: Request, res: Response) => {
    const payload = req.body as WhatsAppWebhookPayload;

    // Meta sends object: 'whatsapp_business_account'. The legacy
    // 'whatsapp' value is still accepted so existing test fixtures and
    // any older sender keep working; everything else is acknowledged
    // without processing.
    if ((payload?.object !== 'whatsapp_business_account' && payload?.object !== 'whatsapp') || !Array.isArray(payload.entry)) {
      return res.status(200).json({ received: false });
    }

    let processingError: { status: number; error: string } | null = null;
    // Global cap across every entry/change: the per-value slice alone
    // let one signed payload fan out 20 x entries x changes LLM calls.
    let processedCount = 0;

    for (const entry of payload.entry) {
      for (const change of entry.changes || []) {
        const value = change.value;
        if (!value || !Array.isArray(value.messages)) continue;
        const expectedPhoneNumberId = resolvePhoneNumberId();
        if (!resolveTenantId() || !expectedPhoneNumberId
          || String(value.metadata?.phone_number_id ?? '') !== expectedPhoneNumberId) {
          logger.warn('WhatsApp webhook dropped: unmapped tenant/phone_number_id (fail closed)');
          continue;
        }

        // One signed payload must not fan out into unbounded LLM calls
        // and outbound sends.
        for (const rawMessage of value.messages) {
          if (processedCount >= MAX_MESSAGES_PER_PAYLOAD) break;
          processedCount++;
          if (!isTextMessage(rawMessage)) continue; // ignore non-text (image, audio, etc.)
          if (!claimMessageId(rawMessage.id)) continue; // Meta retry / replay
          try {
            const result = await processInboundMessage(rawMessage, value);
            if (result.status >= 400) {
              // Release the claim so Meta's retry can reprocess a
              // genuinely failed message instead of being deduped away.
              if (typeof rawMessage.id === 'string') seenMessageIds.delete(rawMessage.id);
              processingError = { status: result.status, error: result.error || 'WhatsApp inbound processing failed' };
              createContextLogger(logger).warn({ status: result.status, error: result.error }, 'WhatsApp inbound processing failed');
            }
          } catch (err: any) {
            if (typeof rawMessage.id === 'string') seenMessageIds.delete(rawMessage.id);
            processingError = { status: 500, error: err?.message || String(err) };
            createContextLogger(logger).error({ err }, 'WhatsApp inbound processing error');
          }
        }
      }
    }

    if (processingError) {
      const message = processingError.status >= 500 ? 'WhatsApp message processing failed' : processingError.error;
      return res.status(processingError.status).json({ error: message });
    }
    return res.status(200).json({ received: true });
  });

  return router;
}
