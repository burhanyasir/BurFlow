/**
 * Dashboard booking reschedule contract (Phase 1B batch C).
 * Pure helpers so the payload/validation/message rules are testable
 * without rendering: the UI sends exactly what
 * PATCH /api/leads/bookings/:id accepts (status + date yyyy-mm-dd +
 * time HH:MM), the booking's own timezone is preserved server-side
 * (staff browser timezone is never sent here), and the success
 * message reports the visitor-notification outcome honestly instead
 * of assuming the visitor was told.
 */

export interface ReschedulableBooking {
  status: string;
  date: string | null;
  time: string | null;
  timezone?: string | null;
  email?: string | null;
  contact?: string | null;
}

export interface VisitorNotificationOutcome {
  channel?: string;
  status?: string;
  at?: string;
  forStatus?: string;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function canReschedule(booking: ReschedulableBooking): boolean {
  return booking.status === 'requested' || booking.status === 'confirmed';
}

export type BookingActionStatus =
  | 'requested' | 'confirmed' | 'declined' | 'cancelled' | 'completed' | 'no_show';

/**
 * Owner actions offered per booking status, mirroring the backend
 * ALLOWED transitions in PATCH /api/leads/bookings/:id (routes/leads.ts).
 * The inbox previously offered Confirm/Decline/Reopen on every status:
 * on a completed booking all three 409'd (dead buttons), and the
 * completion states the backend supports (cancelled/completed/no_show)
 * had no button at all, so a confirmed booking could never be closed
 * out from the dashboard. Keep in lockstep with ALLOWED.
 */
const BOOKING_ACTIONS: Record<string, BookingActionStatus[]> = {
  requested: ['confirmed', 'declined', 'cancelled'],
  confirmed: ['completed', 'no_show', 'cancelled', 'declined', 'requested'],
  declined: ['confirmed', 'requested'],
  cancelled: ['confirmed', 'requested'],
  completed: [],
  no_show: ['requested'],
};

export function bookingActionsFor(status: string): BookingActionStatus[] {
  return BOOKING_ACTIONS[status] ?? [];
}

/** Returns an error message, or null when the slot is submittable. */
export function validateReschedule(
  booking: ReschedulableBooking,
  date: string,
  time: string,
  todayLocal: string,
  nowLocalTime?: string,
): string | null {
  if (!date) return 'Pick a new date.';
  if (!DATE_RE.test(date)) return 'Date must be yyyy-mm-dd.';
  const [y, m, d] = date.split('-').map(Number);
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) {
    return 'That date does not exist — check the day and month.';
  }
  if (!time) return 'Pick a new time.';
  if (!TIME_RE.test(time)) return 'Time must be HH:MM (24h).';
  if (date < todayLocal) return 'That date is in the past — pick a future slot.';
  if (date === todayLocal && nowLocalTime && time <= nowLocalTime) {
    return 'That time today has already passed — pick a later time.';
  }
  if (date === booking.date && time === booking.time) {
    return 'That is the current slot — pick a different date or time.';
  }
  return null;
}

/**
 * PATCH body for a reschedule. Status is sent unchanged (rescheduling
 * a requested booking does not confirm it); no timezone is sent, so
 * the visitor's captured timezone is preserved.
 */
export function reschedulePayload(booking: ReschedulableBooking, date: string, time: string) {
  return { status: booking.status, date, time };
}

/** Honest post-save message from the API's visitorNotification outcome. */
export function rescheduleOutcomeMessage(
  booking: ReschedulableBooking,
  date: string,
  time: string,
  notification: VisitorNotificationOutcome | null | undefined,
): string {
  const slot = `${date} at ${time}${booking.timezone ? ` (${booking.timezone})` : ''}`;
  if (notification?.status === 'sent') {
    return `Rescheduled to ${slot}. The visitor was emailed the new time.`;
  }
  if (notification?.status === 'no_email') {
    return `Rescheduled to ${slot}. The visitor has no email on file, so no notification was sent — contact them yourself.`;
  }
  if (notification?.status === 'not_configured') {
    return `Rescheduled to ${slot}. Email sending is not configured, so no notification was sent — contact the visitor yourself.`;
  }
  if (notification?.status === 'failed') {
    return `Rescheduled to ${slot}, but the visitor notification email failed — contact the visitor yourself.`;
  }
  if (notification?.status === 'rate_limited') {
    return `Rescheduled to ${slot}. The visitor notification email was held by the sending limit — contact the visitor yourself.`;
  }
  return `Rescheduled to ${slot}. Visitor notification status is unknown — check with the visitor.`;
}

/** Local today as yyyy-mm-dd (for the date input min + validation). */
export function todayLocalIso(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
