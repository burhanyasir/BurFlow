/**
 * WhatsApp / Instagram channel adapters — design + LOCAL STUBS ONLY.
 *
 * No credentials, no signup, no network: the adapters in this file are
 * dry-run stubs that validate a would-be send against the same consent
 * and platform-window rules a real Meta integration must enforce, then
 * record it in an in-memory outbox instead of delivering it. They exist
 * so proactive flows (proactive-flows.ts), lead follow-up and booking
 * reminders can be built and tested end-to-end before any tenant
 * connects a real WhatsApp Business / Instagram professional account.
 *
 * Real wiring (future, per tenant — see docs/proactive-flows-channels.md):
 * - Credentials live in the existing secrets vault, per tenant, never in
 *   code/env shared across tenants; the WhatsApp send path already
 *   exists (saas-core WhatsAppClient + saas-api routes/whatsapp.ts with
 *   X-Hub-Signature-256 webhook verification and STOP handling).
 * - A real adapter implements this same ChannelAdapter interface and
 *   swaps the outbox write for the Meta Graph API call; every guard
 *   below (explicit per-channel opt-in, opt-out, 24h window, template
 *   requirement, length caps, idempotency) must stay in front of it.
 *
 * Consent rules enforced here, before any send:
 * - Web/widget consent NEVER authorises a WhatsApp/Instagram message.
 *   Each channel needs its own explicit opt-in record (scope + source +
 *   timestamp), captured where the visitor gave the number/handle.
 * - An opt-out (STOP / unsubscribe, see booking-lifecycle isOptedOut)
 *   suppresses every proactive/marketing send on that channel.
 * - Outside Meta's 24-hour customer-service window, WhatsApp requires
 *   a pre-approved template message; Instagram proactive sends are
 *   suppressed outright (no template route for marketing DMs).
 * - Recipients are masked in every result/outbox record (last 2 digits
 *   for phones, opaque scoped id for Instagram) — raw contact details
 *   never land in logs or test snapshots.
 */

export type OutboundChannel = 'whatsapp' | 'instagram';

export interface ChannelConsent {
  /** Explicit opt-in for THIS channel; web consent does not count. */
  optedIn: boolean;
  /** Where/when the opt-in was captured, e.g. 'checkout_checkbox'. */
  source?: string;
  /** Epoch ms the opt-in was captured. */
  at?: number;
  /** STOP/unsubscribe recorded for this channel. Wins over optedIn. */
  optedOut?: boolean;
}

export interface ChannelMessage {
  tenantId: string;
  channel: OutboundChannel;
  /**
   * WhatsApp: E.164 phone (+<country><number>).
   * Instagram: the app-scoped user id from the messaging webhook
   * (never a username — usernames are not addressable via the API).
   */
  recipient: string;
  text: string;
  consent: ChannelConsent;
  /** Epoch ms of the recipient's last inbound message, if any. */
  lastInboundAt?: number | null;
  /** WhatsApp approved-template name; required outside the 24h window. */
  templateName?: string;
  /** Caller idempotency key; a repeat send with the same key is a no-op. */
  idempotencyKey: string;
  /** Epoch ms now (injectable for tests). */
  now?: number;
}

export type ChannelSuppressReason =
  | 'consent_missing'
  | 'opted_out'
  | 'invalid_recipient'
  | 'empty_text'
  | 'text_too_long'
  | 'outside_24h_window'
  | 'template_required'
  | 'duplicate';

export interface ChannelSendResult {
  status: 'queued_dry_run' | 'suppressed';
  channel: OutboundChannel;
  /** Masked recipient — safe to log. */
  recipientMasked: string;
  reason?: ChannelSuppressReason;
  /** True when the send used (or would use) an approved template. */
  viaTemplate?: boolean;
  idempotencyKey: string;
}

export interface ChannelAdapter {
  readonly channel: OutboundChannel;
  /** Dry-run stubs report false; a real Meta adapter reports true. */
  readonly live: boolean;
  send(message: ChannelMessage): Promise<ChannelSendResult>;
}

/** Meta customer-service window: free-form replies within 24h of inbound. */
export const CHANNEL_WINDOW_MS = 24 * 60 * 60_000;
/** WhatsApp text cap (saas-core WhatsAppClient chunks above this). */
export const WHATSAPP_TEXT_MAX_CHARS = 4096;
/** Instagram DM text cap. */
export const INSTAGRAM_TEXT_MAX_CHARS = 1000;

const E164_RE = /^\+[1-9]\d{6,14}$/;
/** Instagram scoped ids are opaque numerics from the webhook payload. */
const IG_SCOPED_ID_RE = /^\d{5,32}$/;

export function maskChannelRecipient(channel: OutboundChannel, recipient: string): string {
  const raw = String(recipient ?? '');
  if (channel === 'whatsapp') {
    const digits = raw.replace(/\D/g, '');
    return digits.length >= 2 ? `***${digits.slice(-2)}` : '***';
  }
  return raw.length >= 2 ? `ig:***${raw.slice(-2)}` : 'ig:***';
}

function validateMessage(
  message: ChannelMessage,
): { reason: ChannelSuppressReason } | { viaTemplate: boolean } {
  const { channel, recipient, text, consent } = message;
  if (consent?.optedOut) return { reason: 'opted_out' };
  if (!consent?.optedIn || !consent.source || !consent.at) {
    return { reason: 'consent_missing' };
  }
  const recipientOk = channel === 'whatsapp'
    ? E164_RE.test(String(recipient ?? '').trim())
    : IG_SCOPED_ID_RE.test(String(recipient ?? '').trim());
  if (!recipientOk) return { reason: 'invalid_recipient' };
  const body = String(text ?? '').trim();
  if (!body) return { reason: 'empty_text' };
  const max = channel === 'whatsapp' ? WHATSAPP_TEXT_MAX_CHARS : INSTAGRAM_TEXT_MAX_CHARS;
  if (body.length > max) return { reason: 'text_too_long' };

  const now = message.now ?? Date.now();
  const withinWindow = message.lastInboundAt != null
    && now - message.lastInboundAt >= 0
    && now - message.lastInboundAt <= CHANNEL_WINDOW_MS;
  if (withinWindow) return { viaTemplate: false };
  // Outside the window a proactive send is marketing, not a reply.
  if (channel === 'instagram') return { reason: 'outside_24h_window' };
  if (!message.templateName?.trim()) return { reason: 'template_required' };
  return { viaTemplate: true };
}

export interface DryRunOutboxEntry {
  tenantId: string;
  channel: OutboundChannel;
  recipientMasked: string;
  text: string;
  viaTemplate: boolean;
  templateName?: string;
  idempotencyKey: string;
  queuedAt: number;
}

/**
 * Local dry-run adapter: validates exactly like the real thing, then
 * queues to an in-memory outbox. Performs no network I/O and needs no
 * credentials, so it is safe in tests, demos and unconnected tenants —
 * a tenant without a connected account gets honest 'queued_dry_run',
 * never a fake 'delivered'.
 */
export class DryRunChannelAdapter implements ChannelAdapter {
  readonly live = false;
  readonly outbox: DryRunOutboxEntry[] = [];
  private seenKeys = new Set<string>();

  constructor(readonly channel: OutboundChannel) {}

  async send(message: ChannelMessage): Promise<ChannelSendResult> {
    const recipientMasked = maskChannelRecipient(this.channel, message.recipient);
    const base = { channel: this.channel, recipientMasked, idempotencyKey: message.idempotencyKey };
    if (message.channel !== this.channel) {
      // A WhatsApp message handed to the Instagram adapter is a wiring
      // bug; suppress rather than guess a cross-channel translation.
      return { ...base, status: 'suppressed', reason: 'invalid_recipient' };
    }
    if (!message.idempotencyKey?.trim() || this.seenKeys.has(message.idempotencyKey)) {
      return { ...base, status: 'suppressed', reason: 'duplicate' };
    }
    const verdict = validateMessage(message);
    if ('reason' in verdict) {
      return { ...base, status: 'suppressed', reason: verdict.reason };
    }
    this.seenKeys.add(message.idempotencyKey);
    this.outbox.push({
      tenantId: message.tenantId,
      channel: this.channel,
      recipientMasked,
      text: message.text.trim(),
      viaTemplate: verdict.viaTemplate,
      ...(verdict.viaTemplate ? { templateName: message.templateName!.trim() } : {}),
      idempotencyKey: message.idempotencyKey,
      queuedAt: message.now ?? Date.now(),
    });
    return { ...base, status: 'queued_dry_run', viaTemplate: verdict.viaTemplate };
  }
}

/** Both local stubs, keyed by channel. No credentials, no network. */
export function createLocalChannelAdapters(): Record<OutboundChannel, DryRunChannelAdapter> {
  return {
    whatsapp: new DryRunChannelAdapter('whatsapp'),
    instagram: new DryRunChannelAdapter('instagram'),
  };
}
