/**
 * Booking-request flow for the visitor widget.
 *
 * A visitor can ask to book a demo (SaaS), an appointment (clinic /
 * services), a table (restaurant), a property viewing (real estate) or
 * counselling / a demo class (education). The flow collects, one
 * question at a time: name, contact (email or phone), preferred date,
 * preferred time, service and — for viewing/counselling — one skippable
 * per-vertical qualification question. Volunteered qualification detail
 * (dietary needs, new/existing patient, team size, budget, bedrooms,
 * course level, start timing) is captured for every kind. The result is
 * stored as a tenant-scoped lead whose metadata carries the request.
 *
 * Honesty rule: this is a *request*, never a confirmed booking. The
 * widget has no live calendar / table inventory, so every reply says
 * the team still has to confirm. Nothing here may tell a visitor they
 * are booked.
 */

export type BookingKind = 'demo' | 'appointment' | 'table' | 'viewing' | 'counselling';
export type BookingField = 'kind' | 'name' | 'contact' | 'date' | 'time' | 'service' | 'qualification';

/** Per-vertical qualification detail, only ever what the visitor said. */
export interface BookingQualification {
  buyOrRent?: 'buy' | 'rent';
  budget?: string;
  bedrooms?: number;
  bathrooms?: number;
  area?: string;
  courseLevel?: string;
  startTiming?: string;
  patientType?: 'new' | 'existing';
  /** Cover is never confirmed here; this only records it was mentioned. */
  insurance?: string;
  dietary?: string;
  occasion?: string;
  teamSize?: number;
  notes?: string;
}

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
  qualification?: BookingQualification;
  /** Viewing/counselling qualification asked (answered or skipped). */
  qualificationAnswered?: boolean;
  businessType?: string;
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

const FIELD_ORDER: BookingField[] = ['kind', 'name', 'contact', 'date', 'time', 'service', 'qualification'];

export function missingBookingFields(draft: BookingDraft): BookingField[] {
  return FIELD_ORDER.filter((field) => {
    if (field === 'kind') return !draft.kind;
    if (field === 'contact') return !draft.contact;
    if (field === 'qualification') {
      // One skippable qualification step for the new verticals only;
      // demo/appointment/table keep their established shorter flow and
      // capture qualification detail only when volunteered.
      return (draft.kind === 'viewing' || draft.kind === 'counselling') && !draft.qualificationAnswered;
    }
    return !draft[field];
  });
}

export function kindLabel(kind?: BookingKind): string {
  if (kind === 'demo') return 'demo';
  if (kind === 'table') return 'table';
  if (kind === 'viewing') return 'viewing';
  if (kind === 'counselling') return 'counselling';
  if (kind === 'appointment') return 'appointment';
  return 'booking';
}

function kindFromBusinessType(businessType?: string): BookingKind | undefined {
  const type = (businessType || '').toLowerCase();
  if (/real[ _-]?estate|property|realtor|estate agent|letting/.test(type)) return 'viewing';
  if (/education|school|university|college|academy|institute|course|training|tutor|admission/.test(type)) return 'counselling';
  if (/restaurant|cafe|café|dining|bistro|eatery|food/.test(type)) return 'table';
  if (/clinic|dental|health|medical|hospital|salon|spa|vet|physio|therapy|doctor/.test(type)) return 'appointment';
  if (/saas|software|platform|app\b|tech/.test(type)) return 'demo';
  return undefined;
}

function isEducationType(businessType?: string): boolean {
  return kindFromBusinessType(businessType) === 'counselling';
}
function isClinicType(businessType?: string): boolean {
  return kindFromBusinessType(businessType) === 'appointment';
}

/** Fee / tuition intent (education pricing). A fee question is a pricing
 * question for the grounded answer path, never a booking action. */
export function detectFeeIntent(message: string): boolean {
  return /\b(fees?|tuition|admission (fee|charges?)|course (fee|charges?|cost)|charges? for (the )?course)\b/i.test(message || '');
}

/** Diagnosis / prescribing requests must never be answered as sales or
 * collected as a booking "service". Deterministic safety intercept. */
const DIAGNOSIS_RE = /\b(diagnose me|what (disease|illness|condition) do i have|do i have (diabetes|cancer|infection|a fever|flu|covid|hypertension|asthma)|what (medicine|drug|antibiotic|tablet)s? should i take|prescribe (me|something)|which medicine (for|should)|dosage (for me|should i)|is it (serious|cancer)|what is wrong with me)\b/i;
export function detectDiagnosisRequest(message: string): boolean {
  return DIAGNOSIS_RE.test(message || '');
}
export const DIAGNOSIS_REPLY =
  'I cannot diagnose a condition or recommend medicine or a dosage — a clinician who can assess you needs to do that. ' +
  'If symptoms are severe or getting worse, please seek urgent care or your local emergency number now. ' +
  'Otherwise I can take an appointment request for the team to confirm; please do not share detailed medical history here.';

/**
 * Detect an explicit booking action. Questions *about* booking
 * ("do you offer appointments?", "how do I book?") are FAQ, not intent,
 * and must keep flowing to the normal answer path.
 */
export function detectBookingIntent(
  message: string,
  businessType?: string,
): { kind?: BookingKind } | null {
  const raw = message.trim().toLowerCase();
  const text = ` ${raw} `;
  if (!raw) return null;
  const businessKind = kindFromBusinessType(businessType);

  // False triggers first: negations, signup/start-free, buying a book,
  // unrelated travel bookings and reserving store stock are not booking
  // requests for this tenant, however booking-shaped the words look.
  if (/\b(i (don't|do not|dont) want|please (don't|do not)|don't book|do not book|not (booking|ready to book)|no booking|without booking|just (asking|browsing|looking))\b/.test(text)) return null;
  const explicitKindAction =
    /\b(book|schedule|reserve|arrange|request|make)\b[^.?!]*\b(demo class|trial class|demo|appointment|table|reservation|viewing|counselling|counseling|consultation)\b/.test(text);
  if (/\b(start free|free trial|sign ?up|get started|create (an?|my) account)\b/.test(text) && !explicitKindAction) return null;
  if (/\b(buy|purchase|order)\b[^.?!]*\b(a |the )?book\b/.test(text)) return null;
  if (/\b(book|reserve)\b[^.?!]*\b(flight|hotel|taxi|cab|movie|train|bus|ticket)s?\b/.test(text)
      && !/travel|hotel|tourism/.test((businessType || '').toLowerCase())) return null;
  if (/\breserve\b/.test(text) && !/\b(table|reservation|seat|place|spot)\b/.test(text)
      && /e-?commerce|store|shop|pet|retail/.test((businessType || '').toLowerCase())) return null;

  const asksAboutBooking =
    /\b(do you|does|can you tell|how (do|can|to)|what (are|is)|when (are|is)|where)\b[^.?!]*\b(book|booking|appointment|demo|reservation|reserve|viewing|counselling|counseling)\b/.test(text) ||
    /\b(opening hours|available times|availability|how booking works|book online|need to book|booking required|is booking)\b/.test(text);
  // A fee question is answered from tenant knowledge first, even when it
  // rides along with a booking phrase but no contact/date detail yet.
  const feeQuestion = detectFeeIntent(text)
    && /(\?|how much|what|tell me|please share)/.test(text)
    && !/@|\b\d{4}-\d{1,2}-\d{1,2}\b|\btomorrow\b/.test(text);
  if (feeQuestion) return null;

  const action =
    /\b(i want|i'd like|i would like|i need|can i|could i|please|let me|help me)\b[^.?!]*\b(book|reserve|schedule|arrange|set up|make|request)\b/.test(text) ||
    /^(book|reserve|schedule|arrange|set up|make|request)\b/.test(raw) ||
    /\b(book|reserve|schedule|arrange|set up|make|request)\s+(me|us|a|an|the|my)\b/.test(text) ||
    /\b(i want|i'd like|i would like|i need|can i|could i)\b[^.?!]*\b(an?|the)\s+(demo class|trial class|demo|appointment|table|reservation|consultation|visit|viewing|counselling|counseling)\b/.test(text) ||
    /\b(demo class|trial class|demo|appointment|table|reservation|viewing|counselling|counseling)\s+please\b/.test(text) ||
    /\b(sign me up|enrol me|enroll me)\b[^.?!]*\b(demo class|trial class|counselling|counseling|appointment|viewing)\b/.test(text) ||
    /\b(i want|i'd like|i would like|i need)\b[^.?!]*\b(see|view)\b[^.?!]*\b(property|house|flat|apartment|listing|home)\b/.test(text);
  if (!action || asksAboutBooking) return null;

  // Demo/trial class is education, never a SaaS demo — phrase wins over
  // any tenant type. Same for a plain "demo" on an education tenant.
  if (/\b(demo|trial|free)\s+(class|lesson)\b/.test(text)) return { kind: 'counselling' };
  if (/\b(counselling|counseling)\b/.test(text)) {
    return { kind: isClinicType(businessType) ? 'appointment' : 'counselling' };
  }
  if (/\b(viewing|property tour|house tour|open house)\b/.test(text)
      || /\b(see|view)\b[^.?!]*\b(property|house|flat|apartment|listing)\b/.test(text)) return { kind: 'viewing' };
  if (/\breserve\b[^.?!]*\b(seat|place|spot)\b/.test(text) && isEducationType(businessType)) return { kind: 'counselling' };
  if (/\btable\b|\breservation\b/.test(text)) return { kind: 'table' };
  if (/\bappointment|check-?up\b/.test(text)) return { kind: 'appointment' };
  if (/\bconsultation\b/.test(text)) {
    if (isEducationType(businessType)) return { kind: 'counselling' };
    if (businessKind === 'viewing') return { kind: 'viewing' };
    return { kind: 'appointment' };
  }
  if (/\bdemo\b/.test(text)) {
    if (isEducationType(businessType)) return { kind: 'counselling' };
    return { kind: businessKind && businessKind !== 'demo' ? businessKind : 'demo' };
  }
  if (/\b(call|meeting|walkthrough|visit)\b/.test(text)) return { kind: businessKind || 'demo' };
  return { kind: businessKind };
}

/** Deterministic emergency intercept: a visitor describing a medical
 * emergency must never be routed into booking field collection or a
 * sales answer. Checked before booking and before the answer pipeline. */
const EMERGENCY_RE = /\b(chest pain|chest tightness|heart attack|can'?t breathe|cannot breathe|difficulty breathing|saans nahi|severe bleeding|bleeding heavily|can'?t stop bleeding|cannot stop bleeding|vomiting blood|unconscious|not breathing|stroke|face drooping|slurred speech|seizure|overdose|overdosed|took too many pills|suicidal|kill myself|want to die|end my life|severe allergic|allergic reaction|swelling (lips|tongue|throat)|anaphylaxis|broken bone|head injury)\b/i;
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

  // Demo class: service is the class (plus subject when named), so the
  // team never reads it as a SaaS product demo.
  const demoClass = text.match(/\b(demo|trial|free)\s+(class|lesson)\b(?:\s+(?:for|in|of)\s+([^.,;]+?)(?=\s+(?:on|at)\s|\s+(?:tomorrow|today)\b|$))?/i);
  if (demoClass) {
    const subject = demoClass[3] ? cleanService(demoClass[3]) : undefined;
    draft.service = subject ? `demo class — ${subject}` : 'demo class';
    return;
  }

  const ofMatch = text.match(/\b(?:demo|viewing)\s+of\s+([^.,;]+?)(?=\s+(?:on|at|tomorrow|today)\b|$)/i);
  if (ofMatch) { draft.service = cleanService(ofMatch[1]) || draft.service; return; }

  const forMatch = text.match(
    /\b(?:demo|appointment|consultation|visit|table|viewing|counselling|counseling|reservation)\s+for\s+([^.,;]+?)(?=\s+(?:on|at)\s|\s+(?:tomorrow|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b|$)/i,
  );
  if (forMatch && !/^\d/.test(forMatch[1].trim())) {
    draft.service = cleanService(forMatch[1]) || draft.service;
  }
}

function extractQualification(text: string, draft: BookingDraft): void {
  const q: BookingQualification = draft.qualification || {};
  const lower = text.toLowerCase();
  if (draft.kind === 'viewing') {
    if (/\b(buying|to buy|purchase|for sale)\b/.test(lower)) q.buyOrRent = 'buy';
    else if (/\b(renting|to rent|for rent|rental)\b/.test(lower)) q.buyOrRent = 'rent';
    const budget = text.match(/budget[^0-9$£€]{0,16}([$£€]?\s?\d(?:[\d,]*\d)?(?:\.\d+)?\s?(?:k|m|million|lakh|crore)?)/i);
    if (budget) q.budget = budget[1].trim();
    const beds = lower.match(/\b(\d{1,2})\s*(?:bed|bedroom|br)\b/);
    if (beds) q.bedrooms = +beds[1];
    const baths = lower.match(/\b(\d{1,2})\s*(?:bath|bathroom)\b/);
    if (baths) q.bathrooms = +baths[1];
    const area = text.match(/\b(?:in|near)\s+([A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+){0,2})\b/);
    if (area && !/^(january|february|march|april|may|june|july|august|september|october|november|december|monday|tuesday|wednesday|thursday|friday|saturday|sunday)$/i.test(area[1])) q.area = area[1];
    if (q.buyOrRent && q.budget) draft.qualificationAnswered = true;
  }
  if (draft.kind === 'counselling') {
    const level = lower.match(/\b(beginner|intermediate|advanced|matric|bachelor'?s?|master'?s?|undergraduate|postgraduate|grade \d{1,2}|class \d{1,2})\b/);
    if (level) q.courseLevel = level[1];
    const timing = lower.match(/\b(?:start|starting|join|joining|intake)\b[^.,;]{0,24}?\b(january|february|march|april|may|june|july|august|september|october|november|december|next month|immediately|as soon as possible)\b/);
    if (timing) q.startTiming = timing[1];
    if (q.courseLevel && q.startTiming) draft.qualificationAnswered = true;
  }
  if (draft.kind === 'appointment') {
    if (/\bnew patient\b|\bfirst visit\b/.test(lower)) q.patientType = 'new';
    else if (/\bexisting patient\b|\breturning patient\b/.test(lower)) q.patientType = 'existing';
    if (/\binsurance\b/.test(lower)) q.insurance = 'mentioned — cover not confirmed';
  }
  if (draft.kind === 'table') {
    const dietary = ['vegetarian', 'vegan', 'gluten-free', 'gluten free', 'halal', 'nut allergy', 'dairy-free']
      .filter((d) => lower.includes(d));
    if (dietary.length) q.dietary = dietary.join(', ');
    const occasion = lower.match(/\b(birthday|anniversary|business dinner|date night|family dinner)\b/);
    if (occasion) q.occasion = occasion[1];
  }
  if (draft.kind === 'demo') {
    const team = lower.match(/team of (\d{1,5})\b|(\d{1,5})\s+(?:users|employees|staff)\b/);
    if (team) q.teamSize = +(team[1] || team[2]);
  }
  if (Object.keys(q).length) draft.qualification = q;
}

export function qualificationSummary(draft: BookingDraft): string {
  const q = draft.qualification;
  if (!q) return '';
  const parts = [
    q.buyOrRent ? `looking to ${q.buyOrRent}` : '',
    q.budget ? `budget ${q.budget}` : '',
    q.bedrooms ? `${q.bedrooms} bed` : '',
    q.bathrooms ? `${q.bathrooms} bath` : '',
    q.area ? `area ${q.area}` : '',
    q.courseLevel ? `level ${q.courseLevel}` : '',
    q.startTiming ? `start ${q.startTiming}` : '',
    q.patientType ? `${q.patientType} patient` : '',
    q.insurance ? `insurance ${q.insurance}` : '',
    q.dietary ? `dietary: ${q.dietary}` : '',
    q.occasion ? q.occasion : '',
    q.teamSize ? `team of ${q.teamSize}` : '',
    q.notes && q.notes !== 'skipped' ? q.notes : '',
  ].filter(Boolean);
  return parts.join(', ');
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
  extractQualification(text, draft);
  return invalid;
}

function promptFor(field: BookingField, draft: BookingDraft, invalid = false): string {
  const label = kindLabel(draft.kind);
  switch (field) {
    case 'kind':
      return 'Happy to take a booking request for the team. What would you like to request — a demo, an appointment, a table, a property viewing, or counselling?';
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
      if (draft.kind === 'viewing') return 'Which property or area would you like to view?';
      if (draft.kind === 'counselling') return 'Which course or goal is the counselling for?';
      return 'Which service or treatment is the appointment for? Please keep it brief — no detailed medical history here.';
    case 'qualification':
      if (draft.kind === 'viewing') {
        return 'To help the team prepare: are you looking to buy or rent, what budget range, and how many bedrooms do you need? You can also say skip.';
      }
      return 'To help the team prepare: what is your current level or qualification, and when would you like to start? You can also say skip.';
  }
}

function optionsFor(field: BookingField): string[] {
  if (field === 'kind') return ['Book a demo', 'Book an appointment', 'Reserve a table', 'Schedule a viewing', 'Book counselling'];
  if (field === 'date') return ['Tomorrow'];
  if (field === 'qualification') return ['Skip'];
  return [];
}

export function bookingSummary(draft: BookingDraft): string {
  const parts = [
    `${kindLabel(draft.kind)} request`,
    draft.service ? `for ${draft.service}` : '',
    draft.date ? `on ${draft.date}${draft.dateText && draft.dateText !== draft.date ? ` (${draft.dateText})` : ''}` : '',
    draft.time ? `at ${draft.time}` : '',
    qualificationSummary(draft) ? `(${qualificationSummary(draft)})` : '',
    draft.name ? `for ${draft.name}` : '',
    draft.contact ? `— contact: ${draft.contact}` : '',
  ].filter(Boolean);
  return parts.join(' ');
}

const TOPIC_SWITCH_RE =
  /^(start(\s+free(\s+trial)?|\s+trial)?|sign\s?up|get started|create(\s+an?)?\s+account|pricing(\s+plans?)?|plans?|features?|talk to (a\s+)?(human|person|agent|sales)|human|agent|shipping|delivery|returns?|refund|exchange|support|help|menu|options?|back|home)[.!]?$/i;
const TOPIC_QUESTION_RE =
  /\b(how much|what('s| is) the (price|cost|fee)|price|pricing|cost|fees?|tuition|do you (ship|deliver|offer|have|accept)|shipping|delivery|return policy|refund|exchange|warranty|in stock|discount|coupon|where are you|opening hours|menu|listings|available properties|course list|admission|insurance|medicine|diagnose)\b/i;

export function isTopicSwitch(text: string): boolean {
  const t = text.trim();
  if (TOPIC_SWITCH_RE.test(t)) return true;
  // Signup / start-free phrasing in any form, and bare fee/menu/listing
  // asks, are a new intent — never a name, service or qualification.
  if (/^(start free( trial)?( please)?|i want to start free.*|sign me up.*|create (my|an?) account.*|view (the )?menu|view (available )?listings|show (me )?(the )?(menu|listings|courses))\b/i.test(t)) return true;
  if (detectFeeIntent(t) && /(\?|how much|what|tell me)/i.test(t)) return true;
  if (detectDiagnosisRequest(t) || detectEmergency(t)) return true;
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
    ? { ...existing, qualification: existing.qualification ? { ...existing.qualification } : undefined }
    : {
        id: `booking_${now.getTime()}_${++draftCounter}`,
        kind: intent?.kind,
        status: 'collecting',
        businessType: options.businessType,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
  if (options.businessType) draft.businessType = options.businessType;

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

  // A chip / short answer while we are waiting on the kind. Demo class
  // is checked before demo so it can never land as a SaaS demo.
  if (!draft.kind) {
    if (/\b(demo|trial|free)\s+(class|lesson)\b/i.test(text)) draft.kind = 'counselling';
    else if (/\bcounselling|counseling\b/i.test(text)) draft.kind = isClinicType(draft.businessType) ? 'appointment' : 'counselling';
    else if (/\bviewing|property tour\b/i.test(text)) draft.kind = 'viewing';
    else if (/\bdemo\b/i.test(text)) draft.kind = isEducationType(draft.businessType) ? 'counselling' : 'demo';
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
    const partyAnswer = draft.kind === 'table' ? text.trim().match(/^(\d{1,2})(?:\s+(?:people|persons|guests))?[.!]?$/i) : null;
    const candidate = partyAnswer ? partyAnswer[1] : cleanService(text.replace(/^for\s+/i, ''));
    if (candidate && !/^(yes|no|ok|okay|sure)$/i.test(candidate)) {
      draft.service = draft.kind === 'table' && /^\d{1,2}$/.test(candidate)
        ? `Table for ${candidate}`
        : candidate;
      if (draft.kind === 'table' && /^\d{1,2}$/.test(candidate)) draft.partySize = +candidate;
    } else if (draft.kind === 'appointment' && text.length > 80) {
      // A long symptom narrative is not stored as the service; the
      // clinic takes the detail directly, not through this chat.
      draft.service = 'appointment — details to discuss with the clinic';
    } else invalid = invalid || 'service';
  }
  if (!isNew && awaitingBefore === 'qualification' && !draft.qualificationAnswered) {
    if (/^(skip|no|none|not sure|later|prefer not to say)[.!]?$/i.test(text)) {
      draft.qualification = { ...(draft.qualification || {}), notes: 'skipped' };
    } else {
      draft.qualification = { ...(draft.qualification || {}), notes: text.slice(0, 200) };
    }
    draft.qualificationAnswered = true;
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
  const safetyNote = draft.kind === 'appointment'
    ? 'I cannot confirm a specific doctor or insurance cover here, and please do not share detailed medical history in this chat. '
    : draft.kind === 'viewing'
      ? 'Property availability is not confirmed here. '
      : draft.kind === 'counselling'
        ? 'A seat and the exact fee are not confirmed here. '
        : draft.kind === 'table'
          ? 'Table availability is not confirmed here. '
          : '';
  const intro = isNew
    ? `Happy to take that ${kindLabel(draft.kind)} request for the team. Please note it is not confirmed until they reply to you. ${safetyNote}`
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
