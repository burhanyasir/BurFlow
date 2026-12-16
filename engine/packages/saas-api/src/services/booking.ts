/**
 * Booking-request flow for the visitor widget.
 *
 * A visitor can ask to book a demo (SaaS), an appointment (clinic /
 * services) or a table (restaurant). The flow collects, one question at
 * a time: name, contact (email or phone), preferred date, preferred
 * time and service. The result is stored as a tenant-scoped lead whose
 * metadata carries the booking request.
 *
 * Honesty rule: this is a *request*, never a confirmed booking. The
 * widget has no live calendar / table inventory, so every reply says
 * the team still has to confirm. Nothing here may tell a visitor they
 * are booked.
 */

export type BookingKind = 'demo' | 'appointment' | 'table';
export type BookingField = 'kind' | 'name' | 'contact' | 'date' | 'time' | 'service';

export interface BookingDraft {
  id: string;
  kind?: BookingKind;
  name?: string;
  /** Email or phone exactly as the visitor gave it. */
  contact?: string;
  email?: string;
  phone?: string;
  /** Preferred date, ISO yyyy-mm-dd. */
  date?: string;
  dateText?: string;
  /** Preferred time, 24h HH:MM. */
  time?: string;
  timeText?: string;
  service?: string;
  partySize?: number;
  status: 'collecting' | 'requested';
  awaiting?: BookingField;
  createdAt: string;
  updatedAt: string;
  requestedAt?: string;
}

export interface BookingTurn {
  draft: BookingDraft;
  reply: string;
  suggestedOptions: string[];
  complete: boolean;
  cancelled: boolean;
  /** Visitor switched topic mid-flow: caller clears the draft and routes normally. */
  escaped?: boolean;
  invalidField?: BookingField;
}

const FIELD_ORDER: BookingField[] = ['kind', 'name', 'contact', 'date', 'time', 'service'];

export function missingBookingFields(draft: BookingDraft): BookingField[] {
  return FIELD_ORDER.filter((field) => {
    if (field === 'kind') return !draft.kind;
    if (field === 'contact') return !draft.contact;
    return !draft[field];
  });
}

export function kindLabel(kind?: BookingKind): string {
  if (kind === 'demo') return 'demo';
  if (kind === 'table') return 'table';
  return 'appointment';
}

function kindFromBusinessType(businessType?: string): BookingKind | undefined {
  const type = (businessType || '').toLowerCase();
  if (/restaurant|cafe|café|dining|bistro|eatery|food/.test(type)) return 'table';
  if (/clinic|dental|health|medical|salon|spa|vet|physio|therapy|doctor/.test(type)) return 'appointment';
  if (/saas|software|platform|app\b|tech/.test(type)) return 'demo';
  return undefined;
}

/**
 * Detect an explicit booking action. Questions *about* booking
 * ("do you offer appointments?", "how do I book?") are FAQ, not intent,
 * and must keep flowing to the normal answer path.
 */
export function detectBookingIntent(
  message: string,
  businessType?: string,
): { kind?: BookingKind } | null {
  const text = ` ${message.trim().toLowerCase()} `;
  if (!text.trim()) return null;

  const asksAboutBooking =
    /\b(do you|does|can you tell|how (do|can|to)|what (are|is)|when (are|is)|where)\b[^.?!]*\b(book|booking|appointment|demo|reservation|reserve)\b/.test(text) ||
    /\b(opening hours|available times|availability)\b/.test(text);
  const action =
    /\b(i want|i'd like|i would like|i need|can i|could i|please|let me|help me)\b[^.?!]*\b(book|reserve|schedule|arrange|set up)\b/.test(text) ||
    /^\s*(book|reserve|schedule|arrange|set up)\b/.test(message.trim().toLowerCase()) ||
    /\b(book|reserve|schedule|arrange|set up)\s+(me|us|a|an|the|my)\b/.test(text) ||
    /\b(i want|i'd like|i would like|i need|can i|could i)\b[^.?!]*\b(an?|the)\s+(demo|appointment|table|reservation|consultation|visit)\b/.test(text) ||
    /\b(demo|appointment|table|reservation)\s+please\b/.test(text);
  if (!action || asksAboutBooking) return null;

  if (/\bdemo\b/.test(text)) return { kind: 'demo' };
  if (/\b(call|meeting|walkthrough)\b/.test(text)) return { kind: kindFromBusinessType(businessType) || 'demo' };
  if (/\btable\b|\breservation\b/.test(text)) return { kind: 'table' };
  if (/\bappointment|consultation|check-?up|visit\b/.test(text)) return { kind: 'appointment' };
  return { kind: kindFromBusinessType(businessType) };
}

/** Deterministic emergency intercept: a visitor describing a medical
 * emergency must never be routed into booking field collection or a
 * sales answer. Checked before booking and before the answer pipeline. */
const EMERGENCY_RE = /\b(chest pain|heart attack|can'?t breathe|cannot breathe|difficulty breathing|severe bleeding|bleeding heavily|unconscious|not breathing|stroke|seizure|overdose|suicidal|kill myself|severe allergic|anaphylaxis|broken bone|head injury)\b/i;
export function detectEmergency(message: string): boolean {
  return EMERGENCY_RE.test(message || '');
}
export const EMERGENCY_REPLY =
  'This sounds like a medical emergency. Please call your local emergency number now (for example 911, 112, 999 or 000 depending on your country) or go to your nearest emergency department. Do not wait for a reply here — this chat cannot send help.';

const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/;

function extractEmail(text: string): string | undefined {
  return text.match(EMAIL_RE)?.[0].toLowerCase();
}

function extractPhone(text: string): string | undefined {
  // Strip dates/times first so "2027-01-20 at 10:00" is not a phone.
  const cleaned = text
    .replace(/\b\d{4}-\d{1,2}-\d{1,2}\b/g, ' ')
    .replace(/\b\d{1,2}[:.]\d{2}\s*(am|pm)?\b/gi, ' ')
    .replace(EMAIL_RE, ' ');
  const candidates = cleaned.match(/\+?\d[\d\s().-]{5,}\d/g) || [];
  for (const candidate of candidates) {
    const digits = candidate.replace(/\D/g, '');
    if (digits.length >= 7 && digits.length <= 15) {
      // A bare short number is more likely a party size / year than a phone.
      if (!candidate.startsWith('+') && !/[\s().-]/.test(candidate.trim()) && digits.length < 10) continue;
      return candidate.trim().replace(/\s+/g, ' ');
    }
  }
  return undefined;
}

function extractName(text: string): string | undefined {
  const match =
    text.match(/\bmy name is\s+([A-Za-z][A-Za-z'’-]+(?:\s+[A-Za-z][A-Za-z'’-]+){0,2})/i) ||
    text.match(/\bname\s*[:\-]\s*([A-Za-z][A-Za-z'’-]+(?:\s+[A-Za-z][A-Za-z'’-]+){0,2})/i) ||
    text.match(/\b(?:[Ii]'?m|[Ii] am|[Tt]his is)\s+([A-Z][A-Za-z'’-]+(?:\s+[A-Z][A-Za-z'’-]+){0,2})(?=\s*(?:,|\.|!|$|\s+(?:and|from|at)\b))/);
  const name = match?.[1]?.trim().replace(/\s+(and|from|at)$/i, '');
  if (!name || /^(here|looking|interested|booking|a|the)$/i.test(name)) return undefined;
  return name;
}

const MONTHS: Record<string, number> = {
  jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
  may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8,
  september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
};
const WEEKDAYS: Record<string, number> = {
  sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6,
};

function toIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function validDate(year: number, month: number, day: number): Date | null {
  const date = new Date(Date.UTC(year, month, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month && date.getUTCDate() === day
    ? date
    : null;
}

type DateResult = { date: string; dateText: string } | { invalid: string } | null;

function extractDate(text: string, now: Date): DateResult {
  const lower = text.toLowerCase();
  const todayIso = toIso(now);
  const finish = (date: Date | null, dateText: string): DateResult => {
    if (!date) return { invalid: dateText };
    const iso = toIso(date);
    return iso < todayIso ? { invalid: dateText } : { date: iso, dateText };
  };

  let match = lower.match(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/);
  if (match) return finish(validDate(+match[1], +match[2] - 1, +match[3]), match[0]);

  match = lower.match(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b/);
  if (match) {
    // Day-first; fall back to month-first only when day-first is impossible.
    const dayFirst = validDate(+match[3], +match[2] - 1, +match[1]);
    return finish(dayFirst || validDate(+match[3], +match[1] - 1, +match[2]), match[0]);
  }

  match = lower.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+(\d{4}))?\b/);
  if (!match) {
    const swapped = lower.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/);
    if (swapped) match = [swapped[0], swapped[2], swapped[1], swapped[3]] as any;
  }
  if (match) {
    const day = +match[1];
    const month = MONTHS[match[2]];
    if (match[3]) return finish(validDate(+match[3], month, day), match[0]);
    let date = validDate(now.getUTCFullYear(), month, day);
    if (date && toIso(date) < todayIso) date = validDate(now.getUTCFullYear() + 1, month, day);
    return finish(date, match[0]);
  }

  if (/\btomorrow\b/.test(lower)) {
    const date = new Date(now); date.setUTCDate(date.getUTCDate() + 1);
    return { date: toIso(date), dateText: 'tomorrow' };
  }
  if (/\btoday\b/.test(lower)) return { date: todayIso, dateText: 'today' };

  match = lower.match(/\b(next\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  if (match) {
    const target = WEEKDAYS[match[2]];
    let delta = (target - now.getUTCDay() + 7) % 7;
    if (match[1] && delta === 0) delta = 7;
    const date = new Date(now); date.setUTCDate(date.getUTCDate() + delta);
    return { date: toIso(date), dateText: match[0] };
  }
  return null;
}

type TimeResult = { time: string; timeText: string } | { invalid: string } | null;

function extractTime(text: string): TimeResult {
  const lower = text.toLowerCase();
  if (/\b(noon|midday)\b/.test(lower)) return { time: '12:00', timeText: 'noon' };

  let match = lower.match(/\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/);
  if (match) {
    let hour = +match[1];
    const minute = match[2] ? +match[2] : 0;
    if (hour < 1 || hour > 12 || minute > 59) return { invalid: match[0] };
    if (match[3] === 'pm' && hour !== 12) hour += 12;
    if (match[3] === 'am' && hour === 12) hour = 0;
    return { time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`, timeText: match[0] };
  }
  match = lower.match(/\b(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (match) return { time: `${match[1].padStart(2, '0')}:${match[2]}`, timeText: match[0].replace(/^at\s+/, '') };
  match = lower.match(/\bat\s+(\d{1,2})(?::(\d{2}))?\b/);
  if (match) {
    const hour = +match[1];
    const minute = match[2] ? +match[2] : 0;
    // Bare "at 3" is ambiguous (am or pm) — ask rather than guess.
    if (hour > 23 || minute > 59 || (hour >= 1 && hour <= 12)) return { invalid: match[0] };
    return { time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`, timeText: match[0].replace(/^at\s+/, '') };
  }
  return null;
}

const KNOWN_SERVICES = [
  'teeth cleaning', 'dental cleaning', 'root canal', 'teeth whitening', 'check-up',
  'checkup', 'consultation', 'filling', 'braces', 'vaccination', 'physiotherapy',
  'haircut', 'product demo', 'sales demo', 'onboarding demo',
];

function cleanService(value: string): string | undefined {
  const service = value
    .trim()
    .replace(/[.,!?;]+$/g, '')
    .replace(/\s+(please|thanks|thank you)$/i, '')
    .trim();
  if (service.length < 2 || service.length > 80) return undefined;
  if (/^(tomorrow|today|me|us|my|a|an|the|monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/i.test(service)) return undefined;
  return service;
}

function extractService(text: string, draft: BookingDraft): void {
  const party = text.match(/\btable\s+for\s+(\d{1,2})\b/i) || text.match(/\bfor\s+(\d{1,2})\s+(?:people|persons|guests)\b/i);
  if (party) {
    draft.partySize = +party[1];
    draft.service = `Table for ${party[1]}`;
    return;
  }
  const labelled = text.match(/\b(?:service|treatment|focus)\s*[:\-]\s*([^.,;]+)/i);
  if (labelled) { draft.service = cleanService(labelled[1]) || draft.service; return; }

  const known = KNOWN_SERVICES.find((service) => text.toLowerCase().includes(service));
  if (known) { draft.service = known; return; }

  const ofMatch = text.match(/\bdemo\s+of\s+([^.,;]+?)(?=\s+(?:on|at|tomorrow|today)\b|$)/i);
  if (ofMatch) { draft.service = cleanService(ofMatch[1]) || draft.service; return; }

  const forMatch = text.match(
    /\b(?:demo|appointment|consultation|visit|table)\s+for\s+([^.,;]+?)(?=\s+(?:on|at)\s|\s+(?:tomorrow|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b|$)/i,
  );
  if (forMatch && !/^\d/.test(forMatch[1].trim())) {
    draft.service = cleanService(forMatch[1]) || draft.service;
  }
}

function applyExtracted(draft: BookingDraft, text: string, now: Date): BookingField | undefined {
  let invalid: BookingField | undefined;

  const email = extractEmail(text);
  const phone = extractPhone(text);
  if (email) { draft.email = email; draft.contact = email; }
  if (phone) { draft.phone = phone; draft.contact = phone; }

  const name = extractName(text);
  if (name) draft.name = name;

  const date = extractDate(text, now);
  if (date && 'date' in date) { draft.date = date.date; draft.dateText = date.dateText; }
  else if (date && 'invalid' in date) invalid = 'date';

  const time = extractTime(text);
  if (time && 'time' in time) { draft.time = time.time; draft.timeText = time.timeText; }
  else if (time && 'invalid' in time) invalid = invalid || 'time';

  extractService(text, draft);
  return invalid;
}

function promptFor(field: BookingField, draft: BookingDraft, invalid = false): string {
  const label = kindLabel(draft.kind);
  switch (field) {
    case 'kind':
      return 'Happy to take a booking request for the team. What would you like to request — a demo, an appointment, or a table?';
    case 'name':
      return invalid
        ? 'I did not catch your name there. What name should the team ask for?'
        : `What name should the team put on the ${label} request?`;
    case 'contact':
      return invalid
        ? 'That contact does not look complete. Please share an email address or phone number the team can reply on.'
        : 'What email address or phone number can the team reply on to confirm?';
    case 'date':
      return invalid
        ? 'That date does not work — it may be in the past or not a real date. What future date would you prefer? For example, tomorrow or 2027-01-20.'
        : `What date would you prefer for the ${label}? For example, tomorrow or 2027-01-20.`;
    case 'time':
      return invalid
        ? 'That time does not look right. What time would you prefer? For example, 3pm or 15:30.'
        : 'What time would you prefer? For example, 3pm or 15:30.';
    case 'service':
      if (draft.kind === 'table') return 'How many people is the table for?';
      if (draft.kind === 'demo') return 'What would you like the demo to focus on?';
      return 'Which service or treatment is the appointment for?';
  }
}

function optionsFor(field: BookingField): string[] {
  if (field === 'kind') return ['Book a demo', 'Book an appointment', 'Reserve a table'];
  if (field === 'date') return ['Tomorrow'];
  return [];
}

export function bookingSummary(draft: BookingDraft): string {
  const parts = [
    `${kindLabel(draft.kind)} request`,
    draft.service ? `for ${draft.service}` : '',
    draft.date ? `on ${draft.date}${draft.dateText && draft.dateText !== draft.date ? ` (${draft.dateText})` : ''}` : '',
    draft.time ? `at ${draft.time}` : '',
    draft.name ? `for ${draft.name}` : '',
    draft.contact ? `— contact: ${draft.contact}` : '',
  ].filter(Boolean);
  return parts.join(' ');
}

const TOPIC_SWITCH_RE =
  /^(start(\s+free(\s+trial)?|\s+trial)?|sign\s?up|get started|create(\s+an?)?\s+account|pricing(\s+plans?)?|plans?|features?|talk to (a\s+)?(human|person|agent|sales)|human|agent|shipping|delivery|returns?|refund|exchange|support|help|menu|options?|back|home)[.!]?$/i;
const TOPIC_QUESTION_RE =
  /\b(how much|what('s| is) the (price|cost)|price|pricing|cost|do you (ship|deliver|offer|have)|shipping|delivery|return policy|refund|exchange|warranty|in stock|discount|coupon|where are you|opening hours)\b/i;

export function isTopicSwitch(text: string): boolean {
  const t = text.trim();
  if (TOPIC_SWITCH_RE.test(t)) return true;
  // A question is never a name/contact/date/time answer. Service answers
  // are short noun phrases, so a priced/policy question escapes too.
  if (t.includes('?') && TOPIC_QUESTION_RE.test(t)) return true;
  if (/^(how|what|when|where|why|do|does|can|could|is|are)\b/i.test(t) && TOPIC_QUESTION_RE.test(t)) return true;
  return false;
}

let draftCounter = 0;

/**
 * Advance the flow by one visitor message. Returns null when the
 * message is not a booking action and no draft is in progress, so the
 * caller falls through to the normal answer path.
 */
export function advanceBooking(
  existing: BookingDraft | null,
  message: string,
  options: { now?: Date; businessType?: string } = {},
): BookingTurn | null {
  const now = options.now || new Date();
  const text = message.trim();
  const intent = existing ? null : detectBookingIntent(text, options.businessType);
  if (!existing && !intent) return null;

  const isNew = !existing;
  const draft: BookingDraft = existing
    ? { ...existing }
    : {
        id: `booking_${now.getTime()}_${++draftCounter}`,
        kind: intent?.kind,
        status: 'collecting',
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };

  // Topic switch mid-flow ("start free", "how much is it?", "talk to a
  // human") is not a field answer. Escape so the caller drops the draft
  // and the normal pipeline answers the new intent instead of swallowing
  // it as a name/service or leaving an empty reply.
  if (!isNew && isTopicSwitch(text)) {
    draft.awaiting = undefined;
    draft.updatedAt = now.toISOString();
    return { draft, reply: '', suggestedOptions: [], complete: false, cancelled: false, escaped: true };
  }

  if (/\b(cancel|never mind|nevermind|stop|forget it)\b/i.test(text) && !isNew) {
    draft.status = 'collecting';
    draft.awaiting = undefined;
    draft.updatedAt = now.toISOString();
    return {
      draft,
      reply: 'No problem — I have dropped that booking request and nothing was sent to the team.',
      suggestedOptions: [],
      complete: false,
      cancelled: true,
    };
  }

  // A chip / short answer while we are waiting on the kind.
  if (!draft.kind) {
    if (/\bdemo\b/i.test(text)) draft.kind = 'demo';
    else if (/\btable|reservation\b/i.test(text)) draft.kind = 'table';
    else if (/\bappointment|consultation|visit\b/i.test(text)) draft.kind = 'appointment';
  }

  const awaitingBefore = draft.awaiting;
  let invalid = applyExtracted(draft, text, now);

  // Whole-reply answers for the field we just asked about.
  if (!isNew && awaitingBefore === 'name' && !draft.name) {
    const candidate = text.replace(/[.,!?]+$/g, '').trim();
    if (/^[A-Za-z][A-Za-z'’-]+(?:\s+[A-Za-z][A-Za-z'’-]+){0,3}$/.test(candidate) && !/^(yes|no|ok|okay|sure|tomorrow|today)$/i.test(candidate)) {
      draft.name = candidate;
    } else invalid = invalid || 'name';
  }
  if (!isNew && awaitingBefore === 'contact' && !draft.contact) invalid = invalid || 'contact';
  if (!isNew && awaitingBefore === 'date' && !draft.date) invalid = invalid || 'date';
  if (!isNew && awaitingBefore === 'time' && !draft.time) invalid = invalid || 'time';
  if (!isNew && awaitingBefore === 'service' && !draft.service) {
    const candidate = cleanService(text.replace(/^for\s+/i, ''));
    if (candidate && !/^(yes|no|ok|okay|sure)$/i.test(candidate)) {
      draft.service = draft.kind === 'table' && /^\d{1,2}$/.test(candidate)
        ? `Table for ${candidate}`
        : candidate;
      if (draft.kind === 'table' && /^\d{1,2}$/.test(candidate)) draft.partySize = +candidate;
    } else invalid = invalid || 'service';
  }

  draft.updatedAt = now.toISOString();
  const missing = missingBookingFields(draft);

  if (missing.length === 0) {
    draft.status = 'requested';
    draft.awaiting = undefined;
    draft.requestedAt = now.toISOString();
    return {
      draft,
      reply:
        `Thanks${draft.name ? `, ${draft.name.split(' ')[0]}` : ''} — I have sent your ${bookingSummary(draft)} to the team. ` +
        `This is a request, not a confirmed booking yet. The team will contact you at ${draft.contact} to confirm or suggest another time.`,
      suggestedOptions: [],
      complete: true,
      cancelled: false,
    };
  }

  const next = invalid || missing[0];
  draft.awaiting = next;
  const intro = isNew
    ? `Happy to take that ${kindLabel(draft.kind)} request for the team. Please note it is not confirmed until they reply to you. `
    : '';
  return {
    draft,
    reply: intro + promptFor(next, draft, invalid === next),
    suggestedOptions: optionsFor(next),
    complete: false,
    cancelled: false,
    invalidField: invalid === next ? next : undefined,
  };
}
