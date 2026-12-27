/**
 * Booking lifecycle completion (Phase 1B): visitor notifications,
 * reminder dispatch decisions, consent records and STOP handling.
 * Pure helpers so routes stay thin and every rule is unit-testable.
 * Honesty: a notification is only "sent" when the provider accepted it;
 * callers record the returned outcome, never assume it.
 */
import { resolveReplyTo, sanitizeEmailSubject, type EmailPayload } from './email';

export const BOOKING_STATUSES = [
  'requested', 'confirmed', 'declined', 'cancelled', 'completed', 'no_show',
] as const;
export type BookingStatus = (typeof BOOKING_STATUSES)[number];

export interface LifecycleBooking {
  id: string;
  kind?: string | null;
  status: string;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  contact?: string | null;
  date?: string | null;
  time?: string | null;
  timezone?: string | null;
  service?: string | null;
  declineReason?: string | null;
  reminders?: any[];
  /** Previous slot when this notification is for a reschedule. */
  rescheduledFrom?: { date?: string | null; time?: string | null } | null;
}

function kindLabel(kind?: string | null): string {
  if (kind === 'demo') return 'demo';
  if (kind === 'table') return 'table reservation';
  if (kind === 'viewing') return 'property viewing';
  if (kind === 'counselling') return 'counselling session';
  return 'appointment';
}

function slotLine(b: LifecycleBooking): string {
  const parts = [b.date, b.time ? `at ${b.time}` : '', b.timezone ? `(${b.timezone})` : ''].filter(Boolean);
  return parts.length ? parts.join(' ') : 'the time you requested';
}

export interface VisitorMailOptions {
  /** Tenant inbox a visitor reply should land in. When no honest
   *  reply path exists (no tenant inbox, no EMAIL_REPLY_TO), copy
   *  must not invite an email reply nobody will read. */
  replyTo?: string | null;
}

/** Visitor email for a booking decision/lifecycle change, or null when
 *  there is no email address to send to (phone-only visitors are recorded
 *  as no_email by the caller, never claimed notified). */
export function buildVisitorNotification(
  booking: LifecycleBooking,
  businessName?: string | null,
  opts: VisitorMailOptions = {},
): EmailPayload | null {
  const replyTo = resolveReplyTo(opts.replyTo);
  const to = booking.email || (booking.contact && booking.contact.includes('@') ? booking.contact : null);
  if (!to) return null;
  const label = kindLabel(booking.kind);
  const biz = businessName?.trim() || 'the team';
  const slot = slotLine(booking);
  const hi = booking.name ? `Hi ${booking.name},` : 'Hi,';
  let subject: string;
  let body: string;
  switch (booking.status) {
    case 'confirmed': {
      const from = booking.rescheduledFrom
        ? slotLine({ ...booking, date: booking.rescheduledFrom.date, time: booking.rescheduledFrom.time })
        : null;
      if (from && from !== slot) {
        subject = `Your ${label} has been rescheduled — ${slot}`;
        body = `${hi}\n\nYour ${label} with ${biz} has been rescheduled from ${from} to ${slot}${booking.service ? ` (${booking.service})` : ''}.\n\nIf the new time does not work, ${replyTo ? 'just reply to this email or message us again' : 'message us again'}.\n\nSee you then.`;
      } else {
        subject = `Your ${label} is confirmed — ${slot}`;
        body = `${hi}\n\nGood news: ${biz} has confirmed your ${label} for ${slot}${booking.service ? ` (${booking.service})` : ''}.\n\nIf you need to reschedule or cancel, ${replyTo ? 'just reply to this email or message us again' : 'message us again'}.\n\nSee you then.`;
      }
      break;
    }
    case 'declined':
      subject = `About your ${label} request — ${slot}`;
      body = `${hi}\n\nSorry, ${biz} could not confirm your ${label} for ${slot}.${booking.declineReason ? ` Reason: ${booking.declineReason}` : ''}\n\n${replyTo ? 'Reply with another time that suits you' : 'Message us again with another time that suits you'} and we will check it.`;
      break;
    case 'cancelled':
      subject = `Your ${label} has been cancelled — ${slot}`;
      body = `${hi}\n\nYour ${label} for ${slot} has been cancelled. If this was a mistake, ${replyTo ? 'reply to this email' : 'message us again'} and we will rebook you.`;
      break;
    case 'requested': {
      const from = booking.rescheduledFrom
        ? slotLine({ ...booking, date: booking.rescheduledFrom.date, time: booking.rescheduledFrom.time })
        : null;
      if (from && from !== slot) {
        subject = `Your ${label} request has been rescheduled — ${slot}`;
        body = `${hi}\n\nYour ${label} request with ${biz} has been moved from ${from} to ${slot}. This is still a request, not a confirmed booking yet — ${biz} will reply to confirm or suggest another time.`;
      } else {
        subject = `We received your ${label} request — ${slot}`;
        body = `${hi}\n\nWe have received your ${label} request for ${slot}. This is a request, not a confirmed booking yet — ${biz} will reply to confirm or suggest another time.`;
      }
      break;
    }
    default:
      return null;
  }
  return { to, ...(replyTo ? { replyTo } : {}), subject: sanitizeEmailSubject(subject), text: body };
}

export interface NotificationOutcome {
  channel: 'email' | 'none';
  status: 'sent' | 'failed' | 'no_email' | 'not_configured' | 'rate_limited';
  at: string;
  forStatus: string;
}

/** Send the visitor notification and return the honest outcome to store.
 *  emailConfigured=false (console provider only, which resolves true
 *  without delivering) must never record "sent" — same gate the
 *  reminder scheduler already applies. */
export async function notifyVisitor(
  booking: LifecycleBooking,
  send: (payload: EmailPayload) => Promise<boolean>,
  businessName?: string | null,
  now: Date = new Date(),
  emailConfigured: boolean = true,
  opts: VisitorMailOptions = {},
): Promise<NotificationOutcome> {
  const payload = buildVisitorNotification(booking, businessName, opts);
  if (!payload) return { channel: 'none', status: 'no_email', at: now.toISOString(), forStatus: booking.status };
  if (!emailConfigured) return { channel: 'email', status: 'not_configured', at: now.toISOString(), forStatus: booking.status };
  try {
    const ok = await send(payload);
    return { channel: 'email', status: ok ? 'sent' : 'failed', at: now.toISOString(), forStatus: booking.status };
  } catch {
    return { channel: 'email', status: 'failed', at: now.toISOString(), forStatus: booking.status };
  }
}

/** Reminders due for dispatch right now. Past-due by more than the grace
 *  window are expired, not sent late (a 24h reminder after the slot is
 *  worse than none). Only confirmed bookings, only queued entries with a
 *  real UTC due time and an email recipient. */
export const REMINDER_GRACE_MS = 2 * 60 * 60 * 1000;
export function dueReminders(booking: LifecycleBooking, now: Date = new Date()): any[] {
  if (booking.status !== 'confirmed' || !Array.isArray(booking.reminders)) return [];
  return booking.reminders.filter((r: any) => {
    if (!r || r.status !== 'queued' || r.delivery === 'sent' || !r.dueAtUtc) return false;
    // A failed attempt re-queues with nextAttemptAt (bounded retry in
    // reminder-dispatch); it is not due again until that time, so a
    // manual run or the next scheduler tick cannot hammer the provider
    // or double-send inside the backoff window.
    if (r.nextAttemptAt) {
      const next = new Date(r.nextAttemptAt).getTime();
      if (!Number.isNaN(next) && next > now.getTime()) return false;
    }
    const due = new Date(r.dueAtUtc).getTime();
    if (Number.isNaN(due) || due > now.getTime() || now.getTime() - due > REMINDER_GRACE_MS) return false;
    // Never remind after the slot itself: the 1h reminder inside the
    // 2h grace could otherwise land up to an hour after the start.
    const offsetMs = typeof r.offsetMinutes === 'number' ? r.offsetMinutes * 60_000 : null;
    if (offsetMs !== null && due + offsetMs <= now.getTime()) return false;
    return true;
  });
}

export function buildReminderEmail(
  booking: LifecycleBooking,
  businessName?: string | null,
  opts: VisitorMailOptions = {},
): EmailPayload | null {
  const to = booking.email || (booking.contact && booking.contact.includes('@') ? booking.contact : null);
  if (!to) return null;
  const replyTo = resolveReplyTo(opts.replyTo);
  const label = kindLabel(booking.kind);
  const biz = businessName?.trim() || 'the team';
  return {
    to,
    ...(replyTo ? { replyTo } : {}),
    subject: sanitizeEmailSubject(`Reminder: your ${label} — ${slotLine(booking)}`),
    text: `${booking.name ? `Hi ${booking.name},` : 'Hi,'}\n\nReminder from ${biz}: your ${label} is scheduled for ${slotLine(booking)}${booking.service ? ` (${booking.service})` : ''}.\n\nNeed to reschedule or cancel? ${replyTo ? 'Reply to this email.' : 'Message us again.'}`,
  };
}

/** Transactional consent record: the visitor gave contact details so the
 *  team can confirm/remind about THIS booking. This is what follow-up
 *  sending gates on; it is not marketing consent. */
export function consentRecord(source: string, now: Date = new Date()) {
  return {
    consent: true,
    // A fresh explicit booking/demo request supersedes an earlier
    // STOP for booking contact; without this the stale optOut flag
    // silently cancelled the new booking's reminders.
    optOut: false,
    consentSource: source,
    consentAt: now.toISOString(),
    consentScope: 'booking_and_followup',
  };
}

const STOP_RE = /^\s*(please\s+)?(stop|unsubscribe|opt[\s-]?out|cancel all|band kar(?:o| do)?|rok do)(\s+(please|me|messaging me|messages?|all messages?))?\s*[.!]?\s*$|^\s*(messages?\s+band karo|message band kar do)\s*[.!]?\s*$/i;
export function isStopMessage(text: string): boolean {
  return STOP_RE.test(String(text || ''));
}
export const STOP_REPLY =
  'You have been unsubscribed and will not receive follow-up messages. ' +
  'If you have an existing booking, the team may still contact you about that booking only.';

/** Internal opt-out check (STOP): follow-up sends (reminders, autopilot)
 *  must honour this BEFORE sending, even though the consent/opt-out
 *  fields themselves are stripped from outbound webhooks. Transactional
 *  contact about an existing booking is separate (see STOP_REPLY). */
export function isOptedOut(metadata: unknown): boolean {
  const m: any = metadata && typeof metadata === 'object' ? metadata : {};
  return m.optOut === true || m.optedOut === true || m.consent === false
    || m.marketingConsent === false || m.autopilot?.optOut === true;
}
