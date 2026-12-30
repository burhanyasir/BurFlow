/**
 * Integrations priority design + local stubs (fast-track 2026-12-30).
 * SiteGPT advertises broad integrations; BurFlow wins on depth for
 * the three that move bookings/leads for pilot verticals, in order:
 *
 *  1. Webhook/API (LIVE already): signed outbound webhooks with
 *     retry/SSRF guard (webhook-dispatcher.ts). A Zapier "Catch
 *     Hook" is just a webhook URL — `toZapierPayload` flattens our
 *     event envelope into the flat shape Zapier/Make/n8n map best.
 *     No Zapier app listing needed for pilots.
 *  2. Calendly (STUB): slot source + event sink behind an adapter
 *     interface. Local stub serves slots from booking-slots.ts and
 *     records events in memory; the real adapter swaps in the
 *     Calendly API with the owner's token (owner-supplied secret,
 *     encrypted at rest like data sources) — no code path here
 *     touches the network or holds a credential.
 *  3. WhatsApp (PARTIAL LIVE): inbound webhook route exists
 *     (routes/whatsapp.ts, operator-configured single tenant).
 *     `whatsappTemplatePayload` builds the outbound template-message
 *     body for booking confirmation / handoff alert; sending stays
 *     behind the owner's Meta app + template approval (external
 *     account step, Burhan/owner decision) so nothing sends here.
 *
 * Event names are the webhook contract: booking.requested and
 * handoff.requested join lead.captured/lead.qualified so a Zapier
 * hook or CRM sees the completed workflow, not just a lead row.
 */
import { daySlots, type SlotRequest } from './booking-slots';
import type { BookingDraft, BookingKind } from './booking';

export type IntegrationEvent =
  | 'lead.captured' | 'lead.qualified' | 'booking.requested' | 'handoff.requested';

/** Flat, Zapier/Make/n8n-friendly payload. No nested metadata dump,
 *  no consent internals, no session ids. */
export function toZapierPayload(
  event: IntegrationEvent,
  input: { tenantId: string; lead?: Record<string, any> | null; booking?: BookingDraft | null; message?: string },
): Record<string, string | number | boolean | null> {
  const lead = input.lead || {};
  const b = input.booking || (lead as any).booking || null;
  return {
    event,
    tenant_id: input.tenantId,
    timestamp: new Date().toISOString(),
    name: lead.name ?? b?.name ?? null,
    email: lead.email ?? b?.email ?? null,
    phone: lead.phone ?? b?.phone ?? null,
    source: lead.source ?? 'chat',
    booking_kind: b?.kind ?? null,
    booking_date: b?.date ?? null,
    booking_time: b?.time ?? null,
    booking_service: b?.service ?? null,
    party_size: b?.partySize ?? null,
    booking_status: b?.status ?? null,
    message: input.message ?? null,
  };
}

/** Calendly-shaped adapter. Real implementation = owner token +
 *  Calendly API; this stub is local-only and deterministic. */
export interface CalendarAdapter {
  readonly provider: 'local' | 'calendly';
  listSlots(kind: BookingKind, date: string): Promise<string[]>;
  createEvent(draft: BookingDraft): Promise<{ externalId: string; status: 'requested' }>;
}

export class LocalCalendarStub implements CalendarAdapter {
  readonly provider = 'local' as const;
  readonly events: BookingDraft[] = [];
  constructor(private existing: SlotRequest[] = []) {}
  async listSlots(kind: BookingKind, date: string): Promise<string[]> {
    return daySlots(this.existing, kind, date);
  }
  async createEvent(draft: BookingDraft): Promise<{ externalId: string; status: 'requested' }> {
    this.events.push(draft);
    return { externalId: `local-${draft.id}`, status: 'requested' };
  }
}

/** WhatsApp Cloud API template-message body (build only, never sent
 *  from here). Template names must exist + be approved in the
 *  owner's Meta app before any send path is wired. */
export function whatsappTemplatePayload(
  toPhone: string,
  template: 'booking_confirmation' | 'handoff_alert',
  params: string[],
): Record<string, unknown> {
  return {
    messaging_product: 'whatsapp',
    to: toPhone.replace(/[^\d]/g, ''),
    type: 'template',
    template: {
      name: template,
      language: { code: 'en' },
      components: [{ type: 'body', parameters: params.map((text) => ({ type: 'text', text })) }],
    },
  };
}
