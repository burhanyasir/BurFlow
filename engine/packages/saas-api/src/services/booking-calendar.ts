/**
 * Calendar sync (ICS) + reminder queue for booking requests.
 *
 * Honesty rules:
 * - A "requested" booking exports as STATUS:TENTATIVE and says so in the
 *   summary/description; only a team-confirmed booking is CONFIRMED, and a
 *   declined one exports as CANCELLED so an imported copy updates instead
 *   of lingering as if it were still on.
 * - The widget collects a preferred date/time but no timezone. Without a
 *   timezone the event is exported as floating local time (no TZID, no Z)
 *   and reminder queue entries stay "awaiting_timezone" with no UTC due
 *   time invented. When the team confirms with an IANA timezone, the event
 *   carries that TZID and reminders get real UTC due times.
 * - Reminder entries start queued with delivery "not_sent". The reminder
 *   scheduler (services/reminder-dispatch.ts) sends due email reminders
 *   for confirmed bookings and records the real outcome per entry
 *   (sent/failed/expired/cancelled) — an entry is only "sent" when the
 *   email provider accepted it.
 */

export type BookingCalendarStatus = 'requested' | 'confirmed' | 'declined';

export interface CalendarBooking {
  id: string;
  kind?: string | null;
  status: BookingCalendarStatus;
  name?: string | null;
  contact?: string | null;
  email?: string | null;
  phone?: string | null;
  date?: string | null; // yyyy-mm-dd
  time?: string | null; // HH:MM 24h
  service?: string | null;
  partySize?: number | null;
  qualification?: Record<string, unknown> | null;
  timezone?: string | null;
  requestedAt?: string | null;
  decidedAt?: string | null;
  statusHistory?: Array<{ status: string; at: string; by?: string | null }>;
  /** ICS SEQUENCE counter (security56). Stored statusHistory is
   * capped at the newest 50 entries at the repository choke point,
   * so SEQUENCE cannot be the history length any more; this counter
   * is stamped/incremented on every decision and never decreases.
   * Absent on legacy bookings — SEQUENCE then falls back to the
   * history length, exactly as before. */
  sequence?: number;
  reminders?: BookingReminder[];
}

export interface BookingReminder {
  id: string;
  bookingId: string;
  offsetMinutes: number;
  /** Local wall-clock due time "yyyy-mm-ddTHH:MM" in the booking timezone. */
  dueLocal: string;
  /** Real UTC instant, only when a timezone is known; otherwise null. */
  dueAtUtc: string | null;
  timezone: string | null;
  channel: 'email' | 'phone' | 'manual';
  recipient: string | null;
  status: 'queued' | 'awaiting_timezone' | 'cancelled' | 'sending' | 'sent' | 'failed' | 'expired';
  delivery: 'not_sent' | 'sent' | 'failed';
  sentAt?: string;
  createdAt: string;
}

export const REMINDER_OFFSETS_MINUTES = [24 * 60, 60] as const;

/** Current ICS SEQUENCE for a booking: the stored counter when it is
 * a sane non-negative integer, never below the history length (so a
 * legacy booking, or one whose counter was lost, keeps the SEQUENCE
 * its history implies). Garbage counters fall back to history. */
export function bookingSequence(
  booking: { statusHistory?: unknown; sequence?: unknown },
): number {
  const historyLength = Array.isArray(booking?.statusHistory)
    ? booking.statusHistory.length : 0;
  const counter = booking?.sequence;
  const sane = typeof counter === 'number' && Number.isFinite(counter) && counter >= 0
    ? Math.floor(counter) : 0;
  return Math.max(sane, historyLength);
}

/** SEQUENCE to stamp on the next staff decision. */
export function nextBookingSequence(
  booking: { statusHistory?: unknown; sequence?: unknown },
): number {
  return bookingSequence(booking) + 1;
}
const DURATION_MINUTES: Record<string, number> = { demo: 60, appointment: 60, table: 90, viewing: 45, counselling: 45 };

export function isValidTimezone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || !tz.trim() || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** Offset (ms) of `tz` from UTC at the given instant. */
function tzOffsetMs(tz: string, instant: Date): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hour12: false,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(instant);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value || 0);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour') % 24, get('minute'), get('second'));
  return asUtc - Math.floor(instant.getTime() / 1000) * 1000;
}

/** Convert a wall-clock date/time in `tz` to the UTC instant. */
export function zonedTimeToUtc(date: string, time: string, tz: string): Date | null {
  const start = parseDateTime(date, time);
  if (!start || !isValidTimezone(tz)) return null;
  // Two passes settle DST-transition offsets.
  let utc = start.getTime() - tzOffsetMs(tz, start);
  utc = start.getTime() - tzOffsetMs(tz, new Date(utc));
  return new Date(utc);
}

/** Parse yyyy-mm-dd + HH:MM as a naive (floating) instant held in UTC fields. */
export function parseDateTime(date?: string | null, time?: string | null): Date | null {
  if (!date || !time) return null;
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const t = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!d || !t) return null;
  const parsed = new Date(Date.UTC(+d[1], +d[2] - 1, +d[3], +t[1], +t[2]));
  if (parsed.getUTCFullYear() !== +d[1] || parsed.getUTCMonth() !== +d[2] - 1 || parsed.getUTCDate() !== +d[3]) return null;
  return parsed;
}

function pad(n: number): string { return String(n).padStart(2, '0'); }

function formatFloating(date: Date): string {
  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}00`;
}

function formatUtc(date: Date): string {
  return `${formatFloating(date)}Z`;
}

function localIso(date: Date): string {
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}`;
}

export function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/** RFC 5545 folding: lines at most 75 octets, continuations start with a space. */
export function foldIcsLine(line: string): string {
  const encoder = new TextEncoder();
  if (encoder.encode(line).length <= 75) return line;
  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;
  let limit = 75;
  for (const ch of line) {
    const bytes = encoder.encode(ch).length;
    if (currentBytes + bytes > limit) {
      chunks.push(current);
      current = ch;
      currentBytes = bytes;
      limit = 74; // continuation lines carry a leading space
    } else {
      current += ch;
      currentBytes += bytes;
    }
  }
  if (current) chunks.push(current);
  return chunks.join('\r\n ');
}

function kindLabel(kind?: string | null): string {
  if (kind === 'demo') return 'Demo';
  if (kind === 'table') return 'Table';
  if (kind === 'viewing') return 'Viewing';
  if (kind === 'counselling') return 'Counselling';
  return 'Appointment';
}

function qualificationLine(booking: CalendarBooking): string {
  const q = booking.qualification;
  if (!q || typeof q !== 'object') return '';
  const parts = Object.entries(q)
    .filter(([k, v]) => v !== undefined && v !== null && v !== '' && !(k === 'notes' && v === 'skipped'))
    .map(([k, v]) => `${k}: ${String(v)}`);
  return parts.length ? `Qualification: ${parts.join(', ')}` : '';
}

export function bookingEventLines(booking: CalendarBooking, now: Date = new Date()): string[] | null {
  const start = parseDateTime(booking.date, booking.time);
  if (!start) return null;
  const duration = DURATION_MINUTES[booking.kind || ''] || 60;
  const end = new Date(start.getTime() + duration * 60_000);
  const tz = isValidTimezone(booking.timezone) ? booking.timezone : null;
  const status = booking.status === 'confirmed' ? 'CONFIRMED'
    : booking.status === 'declined' ? 'CANCELLED' : 'TENTATIVE';
  const label = kindLabel(booking.kind);
  const summary = booking.status === 'requested'
    ? `${label} request (not confirmed)${booking.name ? ` — ${booking.name}` : ''}`
    : `${label}${booking.status === 'declined' ? ' (declined)' : ''}${booking.name ? ` — ${booking.name}` : ''}`;
  const description = [
    booking.service ? `Service: ${booking.service}` : '',
    booking.partySize ? `Party size: ${booking.partySize}` : '',
    qualificationLine(booking),
    booking.name ? `Visitor: ${booking.name}` : '',
    booking.email ? `Email: ${booking.email}` : '',
    booking.phone ? `Phone: ${booking.phone}` : '',
    !booking.email && !booking.phone && booking.contact ? `Contact: ${booking.contact}` : '',
    booking.status === 'requested'
      ? 'Status: requested only — the team has not confirmed this booking yet.'
      : `Status: ${booking.status} by the team.`,
    tz ? `Timezone: ${tz}` : 'Timezone was not captured; this is floating local time — check it against the visitor before relying on it.',
    'Source: BurFlow website widget booking request.',
  ].filter(Boolean).join('\n');
  const dtStart = tz ? `DTSTART;TZID=${tz}:${formatFloating(start)}` : `DTSTART:${formatFloating(start)}`;
  const dtEnd = tz ? `DTEND;TZID=${tz}:${formatFloating(end)}` : `DTEND:${formatFloating(end)}`;
  const lines = [
    'BEGIN:VEVENT',
    // security154: the id is read back from stored lead metadata, so
    // a legacy/imported/other-writer row can carry CRLF — unescaped
    // it broke out of the UID line and forged whole VEVENTs in the
    // staff calendar export. Escape like SUMMARY/DESCRIPTION;
    // ordinary server-minted ids are unchanged.
    `UID:${escapeIcsText(String(booking.id ?? ''))}@burflow`,
    `DTSTAMP:${formatUtc(now)}`,
    dtStart,
    dtEnd,
    `SUMMARY:${escapeIcsText(summary)}`,
    `DESCRIPTION:${escapeIcsText(description)}`,
    `STATUS:${status}`,
    `SEQUENCE:${bookingSequence(booking)}`,
  ];
  if (booking.status !== 'declined') {
    for (const offset of REMINDER_OFFSETS_MINUTES) {
      lines.push(
        'BEGIN:VALARM',
        'ACTION:DISPLAY',
        `TRIGGER:-PT${offset >= 60 ? `${offset / 60}H` : `${offset}M`}`,
        `DESCRIPTION:${escapeIcsText(`Reminder: ${summary}`)}`,
        'END:VALARM',
      );
    }
  }
  lines.push('END:VEVENT');
  return lines;
}

/** Full .ics document for the given bookings; unschedulable ones are skipped and counted. */
export function buildIcsCalendar(
  bookings: CalendarBooking[],
  options: { now?: Date; calendarName?: string } = {},
): { ics: string; included: number; skipped: number } {
  const now = options.now || new Date();
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//BurFlow//Booking Calendar//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(options.calendarName || 'BurFlow bookings')}`,
  ];
  let included = 0;
  let skipped = 0;
  for (const booking of bookings) {
    const event = bookingEventLines(booking, now);
    if (!event) { skipped += 1; continue; }
    lines.push(...event);
    included += 1;
  }
  lines.push('END:VCALENDAR');
  return { ics: `${lines.map(foldIcsLine).join('\r\n')}\r\n`, included, skipped };
}

/**
 * Reminder queue entries for a booking. Only a confirmed booking queues
 * reminders; anything else cancels (returns cancelled entries so a stored
 * queue is visibly stood down rather than silently dropped).
 */
export function buildReminders(
  booking: CalendarBooking,
  now: Date = new Date(),
): BookingReminder[] {
  const start = parseDateTime(booking.date, booking.time);
  if (!start) return [];
  const tz = isValidTimezone(booking.timezone) ? booking.timezone : null;
  const channel: BookingReminder['channel'] = booking.email ? 'email' : booking.phone ? 'phone' : 'manual';
  const recipient = booking.email || booking.phone || booking.contact || null;
  return REMINDER_OFFSETS_MINUTES.map((offset) => {
    const dueLocalDate = new Date(start.getTime() - offset * 60_000);
    const dueUtc = tz
      ? zonedTimeToUtc(booking.date!, booking.time!, tz)
      : null;
    return {
      id: `${booking.id}:reminder:${offset}`,
      bookingId: booking.id,
      offsetMinutes: offset,
      dueLocal: localIso(dueLocalDate),
      dueAtUtc: dueUtc ? new Date(dueUtc.getTime() - offset * 60_000).toISOString() : null,
      timezone: tz,
      channel,
      recipient,
      status: booking.status !== 'confirmed' ? 'cancelled' : tz ? 'queued' : 'awaiting_timezone',
      delivery: 'not_sent' as const,
      createdAt: now.toISOString(),
    };
  });
}

export const REMINDER_DELIVERY_NOTE =
  'Email reminders for confirmed bookings are sent automatically 24h and 1h before ' +
  'the slot (in the booking timezone) when the visitor gave booking contact consent ' +
  'and email sending is configured. Each entry shows its real status — queued, sent, ' +
  'failed, expired or cancelled. Phone-only visitors get no email reminder, and entries ' +
  'without a timezone have no UTC due time and are not sent; import the .ics file or ' +
  'contact the visitor yourself for those.';
