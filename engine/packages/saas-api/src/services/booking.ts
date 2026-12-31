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

import { isValidTimezone, zonedTimeToUtc } from './booking-calendar';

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
  /** Visitor reply language for this flow (facets 1753): a Roman
   * Urdu booking ask ("table book karni hai kal raat 8 baje")
   * was prompted in English. Detected from the visitor's own
   * turns, persisted on the draft so neutral field answers
   * (name/email/date) keep the flow in their language. */
  language?: 'en' | 'roman-urdu';
  /** Visitor IANA timezone when the widget sent one; slot date/time are
   * wall-clock in this zone. Absent = timezone unknown, never guessed. */
  timezone?: string;
  status: 'collecting' | 'requested';
  awaiting?: BookingField;
  /** Drift-style round-robin owner assigned at completion (chat route). */
  assignedTo?: { userId: string; name: string; role: string };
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

/**
 * The one booking-kind map, keyed by the tenant's business type.
 * Store verticals (ecommerce / pet / beauty / home, and any explicit
 * store/shop/retail wording) map to 'none': a store takes orders, not
 * booking requests, so no demo/appointment/table/viewing/counselling
 * flow may open there however the visitor phrases it. Pet *services*
 * (grooming, training, walking, boarding, vet) are the exception —
 * they book appointments, and the chat route passes that distinction
 * through instead of the bare canonical 'pet'. An unrecognised type
 * returns undefined: the visitor's own wording decides the kind.
 */
export function bookingKindForBusinessType(
  businessType?: string,
): BookingKind | 'none' | undefined {
  const type = (businessType || '').toLowerCase().replace(/[_-]+/g, ' ').trim();
  if (!type) return undefined;
  // Service exceptions inside store-flavoured verticals first.
  // Shop-suffix trades (barber shop, repair shop) and cafe-shaped
  // shops (coffee shop, bakery) are not stores: the bare "shop"
  // below blocked their booking flow while the capability profile
  // already called them services/restaurant (vertical1753).
  // Supplies/parts wording keeps the retail reading.
  if (!/\b(supplies|parts|equipment store)\b/.test(type)
    && (/\b(coffee shop|tea house|bakery|cafe|café)\b/.test(type))) return 'table';
  if (/\b(pet|dog|cat)\s+(services?|grooming|training|walking|sitting|boarding|day ?care)\b/.test(type)
    || /\b(dog|pet)\s+(trainer|walker|sitter)\b/.test(type)
    || /\b(beauty|hair|nail)\s+(salon|spa|studio)\b/.test(type)
    || /\bhome\s+(services?|care|cleaning|repair|renovation)\b/.test(type)
    || (!/\b(supplies|parts)\b/.test(type)
      && /\b(barber|barbershop|hairdresser|repair)\b/.test(type))) return 'appointment';
  if (/\b(e ?commerce|retail|store|shop|boutique|marketplace|online store|home & living|home goods|furniture|pharmacy|supermarket|bookstore|florist|grocery|clothing|apparel|fashion|meal kit)\b/.test(type)
    || /^(pet|beauty|home|pets|pet supplies)$/.test(type)) return 'none';
  if (/real estate|property|realtor|estate agent|letting/.test(type)) return 'viewing';
  if (/education|school|university|college|academy|institute|course|training|tutor|lessons?|admission/.test(type)) return 'counselling';
  if (/restaurant|cafe|café|dining|bistro|eatery|food/.test(type)) return 'table';
  if (/clinic|dental|health|medical|hospital|salon|spa|vet|physio|therapy|doctor/.test(type)) return 'appointment';
  if (/\b(services?|legal|law firm|agency|consulting|consultancy|consultants?|advisors?|advisory|repair|plumbing|plumber|cleaning|fitness|gym|yoga|pilates|dance studio|tattoo|piercing|hotel|hospitality|accommodation|mortgage|insurance|broker|rental|hire|coaching|contractor|handyman|electrician|accounting)\b/.test(type)) return 'appointment';
  if (/saas|software|platform|app\b|tech/.test(type)) return 'demo';
  return undefined;
}

function kindFromBusinessType(businessType?: string): BookingKind | undefined {
  const kind = bookingKindForBusinessType(businessType);
  return kind === 'none' ? undefined : kind;
}

function isEducationType(businessType?: string): boolean {
  return kindFromBusinessType(businessType) === 'counselling';
}

/**
 * Clinic wording (doctor / insurance / medical history) is only for
 * actual clinical tenants. A salon, plumber, law firm or pet groomer
 * books the same 'appointment' kind with plain service wording —
 * telling their visitors not to share medical history, or that a
 * doctor cannot be confirmed, is cross-vertical leakage.
 */
export function isClinicBusinessType(businessType?: string): boolean {
  const type = (businessType || '').toLowerCase().replace(/[_-]+/g, ' ');
  return /\b(clinic|dental|dentist|healthcare|health care|medical|hospital|doctor|physio|physiotherapy|therapy|veterinary|vet)\b/.test(type);
}

/** Per-vertical call-to-action label; null when the tenant takes no
 * booking requests (store) or the kind is not known yet. */
export function bookingCtaLabel(kind?: BookingKind | null): string | null {
  switch (kind) {
    case 'demo': return 'Book a demo';
    case 'appointment': return 'Book an appointment';
    case 'table': return 'Reserve a table';
    case 'viewing': return 'Schedule a viewing';
    case 'counselling': return 'Book counselling';
    default: return null;
  }
}

/** Per-vertical card/list label for a booking request. */
export function bookingCardLabel(kind?: BookingKind | string | null): string {
  switch (kind) {
    case 'demo': return 'Demo request';
    case 'appointment': return 'Appointment request';
    case 'table': return 'Table reservation request';
    case 'viewing': return 'Viewing request';
    case 'counselling': return 'Counselling request';
    default: return 'Booking request';
  }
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
/** Same safety intercept for tenants that take no appointment
 * requests (stores, SaaS, restaurant…): never offer a booking
 * flow this tenant does not have. */
export const DIAGNOSIS_REPLY_NO_BOOKING =
  'I cannot diagnose a condition or recommend medicine or a dosage — a clinician who can assess you needs to do that. ' +
  'If symptoms are severe or getting worse, please seek urgent care or your local emergency number now. ' +
  'Otherwise please contact the team directly; please do not share detailed medical history here.';

/**
 * Detect an explicit booking action. Questions *about* booking
 * ("do you offer appointments?", "how do I book?") are FAQ, not intent,
 * and must keep flowing to the normal answer path.
 */
export function detectBookingIntent(
  message: string,
  businessType?: string,
): { kind?: BookingKind } | null {
  // Live 2026-12-30 "set a appoinment for me": booking-noun typos
  // normalize at this choke point; bare "set" is a weak verb only
  // with a booking object (added below).
  const raw = message.trim().toLowerCase()
    .replace(/\b(appoinment|apointment|appointmnt|appointement|appoitment)\b/g, 'appointment');
  const text = ` ${raw} `;
  if (!raw) return null;
  const mappedKind = bookingKindForBusinessType(businessType);
  const businessKind = mappedKind === 'none' ? undefined : mappedKind;

  // False triggers first: negations, signup/start-free, buying a book,
  // unrelated travel bookings and reserving store stock are not booking
  // requests for this tenant, however booking-shaped the words look.
  if (/\b(i (don't|do not|dont) want|please (don't|do not)|don't book|do not book|not (booking|ready to book|interested in booking)|no booking|no need to book|without booking|just (asking|browsing|looking)|never (book|schedule|reserve|arrange|sign)|stop booking)\b/.test(text)) return null;
  // Negated kind noun: "No demo please, what's your return policy?"
  // fired the "demo please" action and got store booking
  // boilerplate instead of the policy (live 2026-12-18). A negated
  // demo/booking/appointment/table is a decline, not a request —
  // unless a different explicit booking action follows it.
  // Roman Urdu booking action (live homepage 2026-12-19: "demo
  // chahiye mujhe" / "demo book karna hai" dumped a retrieval chunk
  // because every action pattern below was English-only). Generic
  // for every business type: a kind noun (demo / appointment /
  // table / counselling / viewing / call) plus a Roman Urdu want /
  // book verb. Bare "pricing chahiye" / "signup karna hai" carry no
  // kind noun and never open a flow; FAQ shapes ("demo kya hai?",
  // "demo conversion rate kya hai?", "demo ki price kya hai?")
  // carry no want/book verb and stay with the answer path.
  const RU_KIND = '(?:demo class|trial class|demo|appointment|table|reservation|viewing|counselling|counseling|consultation|call|meeting|session)';
  const romanUrduKindAction =
    new RegExp(`\\b${RU_KIND}\\s+(?:book|schedule|reserve)\\s+(?:karna|karni|karwana|karwani)\\s+hai\\b`).test(text)
    || new RegExp(`\\b${RU_KIND}\\s+(?:book|schedule|reserve)\\s+(?:kar\\s+dein|kar\\s+den|kar\\s+dijiye|kardo|kar\\s+do)\\b`).test(text)
    || new RegExp(`\\b(?:${RU_KIND}|booking)\\s+(?:chahiye|chaiye|chahye|chaiey|chahiyay)\\b(?!\\s+(?:tha|thi|thay|hota|hoti)\\b)`).test(text)
    || new RegExp(`\\b${RU_KIND}\\s+(?:lena|leni|dekhna|dekhni)\\s+hai\\b`).test(text)
    || /\b(?:demo|appointment|counselling|counseling|consultation|call|meeting)\s+(?:karna|karni)\s+hai\b/.test(text)
    || /\bdemo\s+(?:dikhao|dikha\s+dein|dikha\s+do)\b/.test(text);
  const romanUrduBareAction =
    /\bbooking\s+(?:karni|karna)\s+hai\b/.test(text)
    || /\bbook\s+(?:karna|karni)\s+hai\b/.test(text)
    || /\bbook\s+(?:kar\s+dein|kardo|kar\s+do)\b/.test(text);
  const negatedKind = /\bno\s+(demo|booking|appointment|table|reservation|call)\b/.test(text)
    || /\b(don'?t|do not|dont|never)\s+(want|need)\b[^.?!]{0,40}\b(demo|book|booking|appointment|table|call|anything)\b/.test(text)
    || /\bnot\s+(interested in|looking for)\b[^.?!]{0,30}\b(demo|booking|appointment|table|call)\b/.test(text)
    || /\b(demo class|demo|booking|appointment|table|reservation|counselling|counseling|viewing|call)\s+(nahi|nhi|nahin)\b/.test(text)
    || /\b(demo class|demo|appointment|table|booking)\s+(book|schedule)\s+(nahi|nhi|nahin)\b/.test(text)
    || /\bbook\s+(nahi|nhi|nahin)\s+(karna|karni|karne)\b/.test(text);
  if (negatedKind
    && !romanUrduKindAction
    && !/\b(book|schedule|reserve|arrange)\b[^.?!]*\b(demo class|trial class|appointment|table|reservation|viewing|counselling|counseling|consultation)\b/.test(text)) {
    return null;
  }
  const explicitKindAction = romanUrduKindAction
    || /\b(book|schedule|reserve|arrange|request|make)\b[^.?!]*\b(demo class|trial class|demo|appointment|table|reservation|viewing|counselling|counseling|consultation|session)\b/.test(text);
  if (/\b(start free|free trial|sign ?up|get started|create (an?|my) account)\b/.test(text) && !explicitKindAction) return null;
  if (/\b(buy|purchase|order)\b[^.?!]*\b(a |the )?book\b/.test(text)) return null;
  // Buying a book, Roman Urdu word order ("book kharidna hai" read
  // as the bare English "book ..." action and opened a demo).
  if (/\bbook\b[^.?!]*\b(kharidna|kharidni|kharidne)\b/.test(text)) return null;
  if (/\b(book|reserve)\b[^.?!]*\b(flight|hotel|taxi|cab|movie|train|bus|ticket)s?\b/.test(text)
      && !/travel|hotel|tourism/.test((businessType || '').toLowerCase())) return null;
  // Unrelated travel booking, Roman Urdu word order ("hotel book
  // karna hai" / "flight book karni hai").
  if (/\b(flight|hotel|taxi|cab|movie|train|bus|ticket)s?\b[^.?!]*\b(book|reserve)\b/.test(text)
      && !/travel|hotel|tourism/.test((businessType || '').toLowerCase())) return null;
  if (/\breserve\b/.test(text) && !/\b(table|reservation|seat|place|spot)\b/.test(text)
      && /e-?commerce|store|shop|pet|retail/.test((businessType || '').toLowerCase())) return null;

  // How-to-book ask ("demo kaise book karun?" canned-declined and
  // "how do I book a demo?" dumped a KB line live on main d19dd4f):
  // asking how to book IS the booking action, for every business
  // type — it opens the same request flow the chip opens. FAQ
  // shapes below (do you offer / how does booking work / price /
  // availability), bare "how do I book?" with no kind named, and
  // cancel/reschedule asks stay out.
  const howToBookAction = !/\b(cancel|reschedule)\b/.test(text)
    && (new RegExp(`\\bhow\\s+(?:do|can|to)\\s+(?:i\\s+)?(?:book|schedule|reserve)\\s+(?:a\\s+|an\\s+|the\\s+)?${RU_KIND}\\b`).test(text)
      || new RegExp(`\\b${RU_KIND}\\s+(?:kaise|kase|kaisay)\\s+(?:book|schedule|reserve)\\b`).test(text)
      || /\b(?:kaise|kase|kaisay)\s+(?:book|schedule|reserve)\s+(?:karun|karoon|karein|karna|karni|hoga|hogi)\b/.test(text)
      || new RegExp(`\\b(?:kaise|kase|kaisay)\\s+${RU_KIND}\\s+(?:book|schedule|reserve)\\b`).test(text)
      || new RegExp(`\\b${RU_KIND}\\s+(?:book|schedule|reserve)\\s+(?:kaise|kase|kaisay)\\b`).test(text)
      || /\bbooking\s+(?:kaise|kase|kaisay)\b/.test(text));

  const asksAboutBooking =
    /\b(do you|does|can you tell|how (do|can|to)|what (are|is)|when (are|is)|where)\b[^.?!]*\b(book|booking|appointment|demo|reservation|reserve|viewing|counselling|counseling)\b/.test(text) ||
    /\b(opening hours|available times|availability|how booking works|book online|need to book|booking required|is booking)\b/.test(text);
  // A fee question is answered from tenant knowledge first, even when it
  // rides along with a booking phrase but no contact/date detail yet.
  const feeQuestion = detectFeeIntent(text)
    && /(\?|how much|what|tell me|please share)/.test(text)
    && !/@|\b\d{4}-\d{1,2}-\d{1,2}\b|\btomorrow\b/.test(text);
  if (feeQuestion) return null;

  // "Watch Demo" is a starter chip on SaaS tenants; typed or clicked
  // it must open the demo path, never fall to retrieval/decline
  // (live 2026-12-18: generic decline + same chip loop on homepage,
  // competitor chunk dump on a store). A question about whether a
  // demo video exists ("do you have a demo video?") stays FAQ.
  const watchDemoAction =
    /^\s*(watch|see|view|show me|play)\s+(a\s+|the\s+|your\s+)?demo\s*[.!?]*$/.test(raw)
    || /\b(i want|i'd like|i would like|can i|could i|let me|please)\b[^.?!]*\b(watch|see|view)\b[^.?!]*\bdemo\b/.test(text);
  // Weak action verbs (make/arrange/request/set up) are booking
  // actions only with a booking object. Bare "make my teeth
  // whiter" (guarantee question, live 2026-12-26), "arrange a
  // loan", "request a refund" and "set up my website" opened the
  // appointment flow and the actual facet was never declined —
  // the verb alone carries no booking intent, its object does.
  const weakVerbBookingObject =
    /\b(arrange|set up|set|make|request)\b[^.?!]{0,40}\b(demo class|trial class|demo|appointment|booking|reservation|table|viewing|counselling|counseling|consultation|call|meeting|visit|check-?up|walkthrough|callback)\b/.test(text);
  const action = watchDemoAction || romanUrduKindAction || romanUrduBareAction || howToBookAction ||
    weakVerbBookingObject ||
    /\b(i want|i'd like|i would like|i need|can i|could i|please|let me|help me)\b[^.?!]*\b(book|reserve|schedule)\b/.test(text) ||
    /^(book|reserve|schedule)\b/.test(raw) ||
    /\b(book|reserve|schedule)\s+(me|us|a|an|the|my)\b/.test(text) ||
    /\b(i want|i'd like|i would like|i need|can i|could i)\b[^.?!]*\b(an?|the)\s+(demo class|trial class|demo|appointment|table|reservation|consultation|visit|viewing|counselling|counseling)\b/.test(text) ||
    /\b(demo class|trial class|demo|appointment|table|reservation|viewing|counselling|counseling)\s+please\b/.test(text) ||
    /\b(sign me up|enrol me|enroll me)\b[^.?!]*\b(demo class|trial class|counselling|counseling|appointment|viewing)\b/.test(text) ||
    /\b(i want|i'd like|i would like|i need)\b[^.?!]*\b(see|view)\b[^.?!]*\b(property|house|flat|apartment|listing|home)\b/.test(text);
  if (!action || (asksAboutBooking && !howToBookAction)) return null;

  // Store verticals take orders, not bookings: every booking-shaped
  // phrase falls through to the normal answer path there.
  if (mappedKind === 'none') return null;
  // A known tenant kind wins over the visitor's noun. "Book a demo"
  // on a clinic, "reserve a table" on a SaaS tenant and "book an
  // appointment" at a restaurant all remap to the one kind this
  // tenant actually offers, instead of opening another vertical's
  // flow (with its prompts, qualification and summary) here.
  if (businessKind) return { kind: businessKind };

  // Unknown tenant type: the visitor's wording decides. Demo/trial
  // class is education, never a SaaS demo.
  if (/\b(demo|trial|free)\s+(class|lesson)\b/.test(text)) return { kind: 'counselling' };
  if (/\b(counselling|counseling)\b/.test(text)) return { kind: 'counselling' };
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
  // A named session ("strategy session book kar do", live consultant
  // demo 2026-12-31) is an appointment with that service named —
  // never the generic five-kind menu, which leaked other verticals.
  if (/\bsession\b/.test(text)) return { kind: 'appointment' };
  if (/\bdemo\b/.test(text)) {
    if (isEducationType(businessType)) return { kind: 'counselling' };
    return { kind: businessKind && businessKind !== 'demo' ? businessKind : 'demo' };
  }
  if (/\b(call|meeting|walkthrough|visit)\b/.test(text)) return { kind: businessKind || 'demo' };
  return { kind: businessKind };
}

/**
 * Explicit booking request on a store vertical (pet / ecommerce /
 * beauty / home / retail): the intercept answer, or null when this
 * is not an explicit booking action or the tenant does take
 * bookings. Falling through to the answer pipeline left the reply
 * to chance — and any classification slip upstream opened a real
 * appointment/demo/table flow on a store. Questions *about*
 * booking and negations stay with the normal path (detectBookingIntent
 * already separates them); only an explicit request is redirected,
 * honestly, to products and support. Nothing is collected or sent.
 */
export const STORE_BOOKING_BLOCKED_REPLY =
  "Booking requests aren't taken here — this is a store, so I can't book an appointment, demo or table for you. " +
  'I can help with products, prices, shipping and returns, or point you to support if you need the team.';
export const STORE_BOOKING_BLOCKED_OPTIONS = [
  'What products do you offer?',
  'Shipping & delivery',
  'Returns & exchange',
];
/**
 * Explicit table-reservation request on a tenant that is not a
 * restaurant (live homepage 2026-12-18: "book a table for two"
 * opened the SaaS demo flow with service "two"). A table noun is
 * unambiguous — never remap it into another vertical's flow.
 */
export function mismatchedBookingBlockedReply(
  message: string,
  businessType?: string,
): string | null {
  const kind = bookingKindForBusinessType(businessType);
  if (!kind || kind === 'none' || kind === 'table') return null;
  const text = ` ${(message || '').trim().toLowerCase()} `;
  if (!/\b(book|reserve|reservation|table for)\b[^.?!]*\btable\b|\breserve a table\b|\btable\s+(book|reserve)\s+(karna|karni|kar\s+dein|kardo|kar\s+do)\b/.test(text)) return null;
  if (!detectBookingIntent(message, undefined)) return null;
  const offer = kind === 'demo'
    ? 'I can help with pricing, features, or booking a demo instead.'
    : kind === 'appointment'
      ? 'I can help with services or booking an appointment instead.'
      : kind === 'viewing'
        ? 'I can help with listings or scheduling a viewing instead.'
        : 'I can help with courses or booking counselling instead.';
  return `Table reservations aren't taken here — this isn't a restaurant, so I can't reserve a table for you. ${offer}`;
}

export function storeBookingBlockedReply(
  message: string,
  businessType?: string,
): string | null {
  if (bookingKindForBusinessType(businessType) !== 'none') return null;
  // Explicit-action check with the tenant kind removed: the mapped
  // 'none' above is the block, this only asks whether the visitor
  // actually requested a booking (vs asking about one / declining).
  if (!detectBookingIntent(message, undefined)) return null;
  return STORE_BOOKING_BLOCKED_REPLY;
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

/**
 * Correction handling (session/memory hunt 2026-12-19 P1-8): visitors
 * correct a slot in the same breath — "Friday nahi Saturday",
 * "3pm nahi 5pm", "old@… nahi new@…", "not Friday, Saturday",
 * "Saturday instead of Friday", "Friday ki jagah Saturday".
 * First-match extraction completed the booking on the REJECTED value.
 * Every extractor now collects all candidates, drops the negated
 * ones and takes the last surviving value; when every candidate is
 * negated the field is rejected (caller clears it and re-prompts)
 * instead of silently keeping the old slot.
 *
 * Negation shapes, deliberately narrow so a correction opener never
 * negates the replacement: "nahi, Saturday" / "nahi Saturday" keep
 * Saturday (leading nahi rejects the PREVIOUS turn's value), while
 * "nahi Friday Saturday" negates Friday because a replacement
 * follows, "yeh mera email nahi hai victim@…" negates via the
 * "nahi hai" (is-not) construction, and "Friday nahi" negates via
 * the trailing marker. A comma between marker and value breaks the
 * negation ("phone nahi, ali@example.com" keeps the email).
 */
interface SlotCandidate<T> { index: number; end: number; value: T }

function isNegatedCandidate(
  text: string, cand: { index: number; end: number }, hasLaterCandidate: boolean,
): boolean {
  const before = text.slice(Math.max(0, cand.index - 32), cand.index);
  const after = text.slice(cand.end, cand.end + 24);
  // Trailing marker: "Friday nahi …", "Friday ki jagah Saturday".
  // Whitespace only between value and marker — "Saturday, nahi 3pm"
  // negates 3pm, not Saturday.
  if (/^\s+(nahi|nhi|nahin)\b/i.test(after)) return true;
  if (/^\s+(ki jagah|ke bajaye|kay bajaye)\b/i.test(after)) return true;
  // Leading markers in the same clause (no comma/semicolon between).
  if (/\b(instead of|rather than)\s+$/i.test(before)) return true;
  if (/\b(nahi|nhi|nahin)\s+(hai|hain|is)\s+$/i.test(before)) return true;
  if (/\b(not|never)\s+(the\s+|a\s+|on\s+|at\s+)?$/i.test(before)) return true;
  // "nahi Friday Saturday": leading nahi negates only when a
  // replacement candidate follows in the same message.
  if (hasLaterCandidate && /\b(nahi|nhi|nahin)\s+$/i.test(before)) return true;
  return false;
}

/** Last non-negated candidate; 'rejected' when all are negated. */
function pickCandidate<T>(
  text: string, candidates: Array<SlotCandidate<T>>,
): { value: T } | { rejected: true } | null {
  if (!candidates.length) return null;
  const sorted = [...candidates].sort((a, b) => a.index - b.index);
  const live = sorted.filter((cand, i) =>
    !isNegatedCandidate(text, cand, i < sorted.length - 1));
  if (!live.length) return { rejected: true };
  return { value: live[live.length - 1].value };
}

type ContactResult = { value: string } | { rejected: true } | null;

function extractEmail(text: string): ContactResult {
  const candidates = [...text.matchAll(new RegExp(EMAIL_RE, 'g'))]
    .map((m) => ({ index: m.index, end: m.index + m[0].length, value: m[0].toLowerCase() }));
  return pickCandidate(text, candidates);
}

function extractPhone(text: string): ContactResult {
  // Blank dates/times/emails (same length, so candidate positions
  // still line up with the original text for negation checks).
  const blank = (re: RegExp) => (s: string) =>
    s.replace(re, (m) => ' '.repeat(m.length));
  const cleaned = blank(new RegExp(EMAIL_RE, 'g'))(
    blank(/\b\d{1,2}[:.]\d{2}\s*(am|pm)?\b/gi)(
      blank(/\b\d{4}-\d{1,2}-\d{1,2}\b/g)(text)));
  const candidates: Array<SlotCandidate<string>> = [];
  for (const m of cleaned.matchAll(/\+?\d[\d\s().-]{5,}\d/g)) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) continue;
    // A bare short number is more likely a party size / year than a phone.
    if (!m[0].startsWith('+') && !/[\s().-]/.test(m[0].trim()) && digits.length < 10) continue;
    candidates.push({
      index: m.index, end: m.index + m[0].length,
      value: m[0].trim().replace(/\s+/g, ' '),
    });
  }
  return pickCandidate(text, candidates);
}

function extractName(text: string): string | undefined {
  const match =
    text.match(/\bmy name is\s+([A-Za-z][A-Za-z'’-]+(?:\s+[A-Za-z][A-Za-z'’-]+){0,2})/i) ||
    // Roman Urdu: "mera naam Ahmed hai" — previously invisible, so a
    // name correction in Roman Urdu never replaced the old name.
    text.match(/\bmera naam\s+([A-Za-z][A-Za-z'’-]+(?:\s+[A-Za-z][A-Za-z'’-]+){0,2}?)\s+hai\b/i) ||
    // Brain0953: bare "naam Ahmed hai" at the end of a booking
    // turn ("table book kar do, naam Ahmed hai") was not
    // captured and the flow re-asked the name. Question shapes
    // ("naam kya hai") are guarded by the stopwords below.
    text.match(/\bnaam\s+([A-Za-z][A-Za-z'’-]+(?:\s+[A-Za-z][A-Za-z'’-]+){0,2}?)\s+hai\b/i) ||
    text.match(/\bnaam\s*[:\-]\s*([A-Za-z][A-Za-z'’-]+(?:\s+[A-Za-z][A-Za-z'’-]+){0,2})/i) ||
    text.match(/\bname\s*[:\-]\s*([A-Za-z][A-Za-z'’-]+(?:\s+[A-Za-z][A-Za-z'’-]+){0,2})/i) ||
    text.match(/\b(?:[Ii]'?m|[Ii] am|[Tt]his is)\s+([A-Z][A-Za-z'’-]+(?:\s+[A-Z][A-Za-z'’-]+){0,2})(?=\s*(?:,|\.|!|$|\s+(?:and|from|at)\b))/);
  const name = match?.[1]?.trim().replace(/\s+(and|from|at)$/i, '');
  // "my name is not Ali" names who they are NOT — never store it.
  if (!name || /^(not|nahi|nhi|nahin)\b/i.test(name)) return undefined;
  if (/^(here|looking|interested|booking|a|the)$/i.test(name)) return undefined;
  // "naam kya hai" / "konsa naam likhe" ask for a name, they do
  // not state one (brain0953 guard for the bare-naam shape).
  if (/^(kya|konsa|kaunsa|kon|likhe|likha|batao|bata|chahiye|hoga|hogi)\b/i.test(name)) return undefined;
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

type DateResult = { date: string; dateText: string } | { invalid: string } | { rejected: true } | null;

function localToday(now: Date, timezone?: string): Date {
  // "today" / "tomorrow" / weekday names are the visitor's local dates.
  // Resolving them in server UTC put Karachi visitors (UTC+5) a day
  // behind for the first five hours of their day. Without a timezone
  // from the widget we keep the UTC reading rather than guessing.
  if (timezone && isValidTimezone(timezone)) {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
    }).formatToParts(now);
    const get = (type: string) => Number(parts.find((part) => part.type === type)?.value || 0);
    return new Date(Date.UTC(get('year'), get('month') - 1, get('day')));
  }
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

function extractDate(text: string, now: Date, timezone?: string): DateResult {
  const lower = text.toLowerCase();
  const today = localToday(now, timezone);
  const todayIso = toIso(today);
  // A slot years out (9999-12-31 was accepted) is a typo, not a request
  // the team can confirm; two years covers course intakes/viewings.
  const horizonIso = toIso(new Date(today.getTime() + 731 * 24 * 60 * 60 * 1000));
  const finish = (date: Date | null, dateText: string): DateResult => {
    if (!date) return { invalid: dateText };
    const iso = toIso(date);
    return iso < todayIso || iso > horizonIso ? { invalid: dateText } : { date: iso, dateText };
  };

  // Collect every date the message names, then let the correction
  // rules pick: "Friday nahi Saturday" keeps Saturday, a bare
  // "Friday nahi" rejects the slot. Last surviving value wins, so
  // "Friday, actually Saturday" also lands on Saturday.
  const candidates: Array<SlotCandidate<DateResult>> = [];
  const add = (m: RegExpMatchArray, result: DateResult) => {
    candidates.push({ index: m.index!, end: m.index! + m[0].length, value: result });
  };

  for (const m of lower.matchAll(/\b(\d{4})-(\d{1,2})-(\d{1,2})\b/g)) {
    add(m, finish(validDate(+m[1], +m[2] - 1, +m[3]), m[0]));
  }
  for (const m of lower.matchAll(/\b(\d{1,2})[/-](\d{1,2})[/-](\d{4})\b/g)) {
    // Day-first; fall back to month-first only when day-first is impossible.
    const dayFirst = validDate(+m[3], +m[2] - 1, +m[1]);
    add(m, finish(dayFirst || validDate(+m[3], +m[1] - 1, +m[2]), m[0]));
  }
  const monthName = (day: number, monthWord: string, yearWord: string | undefined, text: string): DateResult => {
    const month = MONTHS[monthWord];
    if (yearWord) return finish(validDate(+yearWord, month, day), text);
    let date = validDate(today.getUTCFullYear(), month, day);
    if (date && toIso(date) < todayIso) date = validDate(today.getUTCFullYear() + 1, month, day);
    return finish(date, text);
  };
  for (const m of lower.matchAll(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:\s+(\d{4}))?\b/g)) {
    add(m, monthName(+m[1], m[2], m[3], m[0]));
  }
  for (const m of lower.matchAll(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/g)) {
    add(m, monthName(+m[2], m[1], m[3], m[0]));
  }
  for (const m of lower.matchAll(/\btomorrow\b/g)) {
    const date = new Date(today); date.setUTCDate(date.getUTCDate() + 1);
    add(m, { date: toIso(date), dateText: 'tomorrow' });
  }
  for (const m of lower.matchAll(/\btoday\b/g)) {
    add(m, { date: todayIso, dateText: 'today' });
  }
  // Roman Urdu relative dates (facets 1753): in a booking ask
  // kal is tomorrow, aaj today, parson the day after tomorrow.
  for (const m of lower.matchAll(/\b(aaj|kal|parson)\b/g)) {
    const date = new Date(today);
    date.setUTCDate(date.getUTCDate() + (m[1] === 'aaj' ? 0 : m[1] === 'kal' ? 1 : 2));
    add(m, { date: toIso(date), dateText: m[1] });
  }
  for (const m of lower.matchAll(/\b(next\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/g)) {
    const target = WEEKDAYS[m[2]];
    let delta = (target - today.getUTCDay() + 7) % 7;
    if (m[1] && delta === 0) delta = 7;
    const date = new Date(today); date.setUTCDate(date.getUTCDate() + delta);
    add(m, { date: toIso(date), dateText: m[0] });
  }

  const picked = pickCandidate(text, candidates);
  if (!picked) return null;
  if ('rejected' in picked) return { rejected: true };
  return picked.value;
}

type TimeResult = { time: string; timeText: string } | { invalid: string } | { rejected: true } | null;

function extractTime(text: string): TimeResult {
  const lower = text.toLowerCase();
  // Same correction rules as dates: "3pm nahi 5pm" keeps 5pm, a bare
  // "3pm nahi" rejects the slot instead of keeping it.
  const candidates: Array<SlotCandidate<TimeResult>> = [];
  const add = (m: RegExpMatchArray, result: TimeResult) => {
    candidates.push({ index: m.index!, end: m.index! + m[0].length, value: result });
  };

  for (const m of lower.matchAll(/\b(noon|midday)\b/g)) add(m, { time: '12:00', timeText: 'noon' });
  for (const m of lower.matchAll(/\bmidnight\b/g)) add(m, { time: '00:00', timeText: 'midnight' });
  // Roman Urdu daypart times (facets 1753): "raat 8 baje" is
  // 20:00, "shaam 5 baje" 17:00, "subah 10 baje" 10:00,
  // "dopahar 1 baje" 13:00. A bare "8 baje" with no daypart
  // stays ambiguous and is re-asked, never guessed.
  for (const m of lower.matchAll(/\b(raat|shaam|sham|subah|dopahar)\s+(\d{1,2})(?:[:.](\d{2}))?\s*baje\b/g)) {
    let hour = +m[2];
    const minute = m[3] ? +m[3] : 0;
    if (hour < 1 || hour > 12 || minute > 59) { add(m, { invalid: m[0] }); continue; }
    if ((m[1] === 'raat' || m[1] === 'shaam' || m[1] === 'sham') && hour !== 12) hour += 12;
    if (m[1] === 'dopahar' && hour !== 12) hour += 12;
    if (m[1] === 'subah' && hour === 12) hour = 0;
    add(m, { time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`, timeText: m[0] });
  }
  for (const m of lower.matchAll(/\b(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)\b/g)) {
    let hour = +m[1];
    const minute = m[2] ? +m[2] : 0;
    if (hour < 1 || hour > 12 || minute > 59) { add(m, { invalid: m[0] }); continue; }
    if (m[3] === 'pm' && hour !== 12) hour += 12;
    if (m[3] === 'am' && hour === 12) hour = 0;
    add(m, { time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`, timeText: m[0] });
  }
  for (const m of lower.matchAll(/\b(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)\b/g)) {
    add(m, { time: `${m[1].padStart(2, '0')}:${m[2]}`, timeText: m[0].replace(/^at\s+/, '') });
  }
  for (const m of lower.matchAll(/\bat\s+(\d{1,2})(?::(\d{2}))?\b/g)) {
    const hour = +m[1];
    const minute = m[2] ? +m[2] : 0;
    // Bare "at 3" is ambiguous (am or pm) — ask rather than guess.
    if (hour > 23 || minute > 59 || (hour >= 1 && hour <= 12)) { add(m, { invalid: m[0] }); continue; }
    add(m, { time: `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`, timeText: m[0].replace(/^at\s+/, '') });
  }

  // Overlapping shapes ("at 3pm" also matches bare "at 3"): keep the
  // longest span at each position, drop candidates inside another.
  const deduped = candidates
    .sort((a, b) => a.index - b.index || (b.end - b.index) - (a.end - a.index))
    .filter((cand, i, all) => !all.some((other, j) =>
      j !== i && other.index <= cand.index && cand.end <= other.end
      && (other.end - other.index) > (cand.end - cand.index)));

  const picked = pickCandidate(text, deduped);
  if (!picked) return null;
  if ('rejected' in picked) return { rejected: true };
  return picked.value;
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

const WORD_NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8,
  nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14,
  fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20,
  ek: 1, do: 2, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6,
  saat: 7, aath: 8, nau: 9, das: 10,
};

export function parsePartySize(value: string): number | undefined {
  const size = /^\d+$/.test(value.trim()) ? +value.trim() : WORD_NUMBERS[value.trim().toLowerCase()];
  // "Table for 0" completed as a booking request; 99+ is an event
  // enquiry, not a table the team can confirm from this flow.
  return size !== undefined && size >= 1 && size <= 100 ? size : undefined;
}

function extractService(text: string, draft: BookingDraft): 'rejected' | undefined {
  // Party size is table-only: a remapped request ("reserve a table
  // for 4" on a clinic tenant) must not carry a table service into
  // an appointment summary.
  const party = draft.kind === 'table'
    ? text.match(/\btable\s+for\s+(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\b/i)
      || text.match(/\bfor\s+(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)\s+(?:people|persons|guests)\b/i)
      // Roman Urdu party size (facets 1753): "4 log hain".
      // Brain0953: "6 logon ke liye" — the oblique plural
      // logon/logo/bandon/mehmaanon never matched \blog\b, so
      // the stated party size was dropped beside the name.
      || text.match(/\b(\d{1,3}|ek|do|teen|char|chaar|paanch|panch|chhe|saat|aath|nau|das)\s+(?:logon|logoun|logo|log|bandon|bande|banday|mehmaanon|mehmaan|afraad)\b/i)
    : null;
  if (party) {
    const size = parsePartySize(party[1]);
    if (size !== undefined) {
      draft.partySize = size;
      draft.service = `Table for ${size}`;
    } else if (draft.kind === 'table') {
      // An impossible party size must re-prompt, never complete.
      draft.partySize = undefined;
      if (draft.service && /^table for /i.test(draft.service)) draft.service = undefined;
    }
    return;
  }
  const labelled = text.match(/\b(?:service|treatment|focus)\s*[:\-]\s*([^.,;]+)/i);
  if (labelled) { draft.service = cleanService(labelled[1]) || draft.service; return; }

  // Known services by position with correction rules, never list
  // order: "teeth cleaning nahi haircut" is a haircut, and a bare
  // "teeth cleaning nahi" rejects the stored service.
  const lowerText = text.toLowerCase();
  const knownCandidates: Array<SlotCandidate<string>> = [];
  for (const service of KNOWN_SERVICES) {
    let at = lowerText.indexOf(service);
    while (at !== -1) {
      knownCandidates.push({ index: at, end: at + service.length, value: service });
      at = lowerText.indexOf(service, at + service.length);
    }
  }
  // "dental cleaning" contains no shorter known service, but
  // "check-up"/"checkup" style overlaps must not double-count.
  const knownPicked = pickCandidate(text, knownCandidates.filter((cand, i, all) =>
    !all.some((other, j) => j !== i && other.index <= cand.index && cand.end <= other.end
      && (other.end - other.index) > (cand.end - cand.index))));
  if (knownPicked && 'value' in knownPicked) { draft.service = knownPicked.value; return; }
  if (knownPicked && 'rejected' in knownPicked) return 'rejected';

  // Demo class: service is the class (plus subject when named), so the
  // team never reads it as a SaaS product demo. Counselling only — a
  // remapped demo-class phrase on another vertical is not its service.
  const demoClass = draft.kind === 'counselling'
    ? text.match(/\b(demo|trial|free)\s+(class|lesson)\b(?:\s+(?:for|in|of)\s+([^.,;]+?)(?=\s+(?:on|at)\s|\s+(?:tomorrow|today)\b|$))?/i)
    : null;
  if (demoClass) {
    const subject = demoClass[3] ? cleanService(demoClass[3]) : undefined;
    draft.service = subject ? `demo class — ${subject}` : 'demo class';
    return;
  }

  const ofMatch = text.match(/\b(?:demo|viewing)\s+of\s+([^.,;]+?)(?=\s+(?:on|at|tomorrow|today)\b|$)/i);
  if (ofMatch) { draft.service = cleanService(ofMatch[1]) || draft.service; return; }

  // Named session is the service ("strategy session", "discovery
  // session"): keep up to two qualifier words, drop time/filler
  // words before them ("kal subah 10 baje strategy session").
  const sessionMatch = text.toLowerCase().match(/([a-z][a-z'\- ]*?)\bsession\b/);
  if (sessionMatch && draft.kind === 'appointment') {
    const stop = new Set(['kal','aaj','parson','subah','shaam','sham','raat','baje','book','please','the','a','an','my','for','tomorrow','today','morning','evening','at','on','me','us','i','want','need','counselling','counseling','to','would','like','could','can','will','pehle','phir','first','then','start','karo','karna','karni']);
    const words = sessionMatch[1].trim().split(/\s+/).filter((w) => w && !stop.has(w) && !/^\d+$/.test(w));
    const service = cleanService([...words.slice(-2), 'session'].join(' '));
    if (service && service !== 'session') { draft.service = service; return; }
    if (!draft.service) draft.service = 'session';
    return;
  }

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
  // Patient/insurance detail is clinic-only; a services tenant's
  // appointment must not be summarised as a patient visit.
  if (draft.kind === 'appointment'
    && (isClinicBusinessType(draft.businessType)
      || bookingKindForBusinessType(draft.businessType) === undefined)) {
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

function applyExtracted(draft: BookingDraft, text: string, now: Date, timezone?: string): BookingField | undefined {
  let invalid: BookingField | undefined;
  const correction = /\b(nahi|nhi|nahin|not|instead|actually|ki jagah)\b/i.test(text);

  const email = extractEmail(text);
  const phone = extractPhone(text);
  if (email && 'value' in email) {
    draft.email = email.value; draft.contact = email.value;
    // An email correction replaces the phone it corrects; merely
    // adding an email later keeps both.
    if (correction && !(phone && 'value' in phone)) draft.phone = undefined;
  } else if (email && 'rejected' in email && draft.email) {
    // "yeh mera email nahi hai …" — the stored email is disowned.
    if (draft.contact === draft.email) draft.contact = draft.phone;
    draft.email = undefined;
    invalid = invalid || 'contact';
  }
  if (phone && 'value' in phone) {
    draft.phone = phone.value; draft.contact = phone.value;
    if (correction && !(email && 'value' in email)) draft.email = undefined;
  } else if (phone && 'rejected' in phone && draft.phone) {
    if (draft.contact === draft.phone) draft.contact = draft.email;
    draft.phone = undefined;
    invalid = invalid || 'contact';
  }

  const name = extractName(text);
  if (name) draft.name = name;

  const date = extractDate(text, now, timezone);
  if (date && 'date' in date) { draft.date = date.date; draft.dateText = date.dateText; }
  else if (date && 'invalid' in date) invalid = 'date';
  else if (date && 'rejected' in date) {
    // Bare rejection ("Friday nahi"): clear and re-ask, never keep
    // the slot the visitor just refused.
    if (draft.date || draft.awaiting === 'date') invalid = 'date';
    draft.date = undefined; draft.dateText = undefined;
  }

  const time = extractTime(text);
  if (time && 'time' in time) { draft.time = time.time; draft.timeText = time.timeText; }
  else if (time && 'invalid' in time) invalid = invalid || 'time';
  else if (time && 'rejected' in time) {
    if (draft.time || draft.awaiting === 'time') invalid = invalid || 'time';
    draft.time = undefined; draft.timeText = undefined;
  }

  if (extractService(text, draft) === 'rejected' && draft.service) {
    draft.service = undefined;
    invalid = invalid || 'service';
  }
  extractQualification(text, draft);
  return invalid;
}

/** Facets 1753: booking prompts follow the visitor's language.
 * Roman Urdu markers in the visitor's own turn; a neutral field
 * answer (name, email, bare date) returns null and keeps the
 * draft's language; a clear English sentence switches back. */
const ROMAN_URDU_BOOKING_WORDS = new Set([
  'karni', 'karna', 'karun', 'karoon', 'karo', 'kar', 'chahiye', 'chaiye',
  'kal', 'aaj', 'parson', 'raat', 'shaam', 'sham', 'subah', 'dopahar',
  'baje', 'log', 'hain', 'hai', 'mujhe', 'mera', 'meri', 'naam', 'batao',
  'bata', 'leni', 'lena', 'liye', 'mehmaan', 'bande', 'banday', 'karwana',
  'karwani', 'dein', 'doon', 'hoga', 'hogi', 'kitne', 'kitna', 'konsa',
]);
const ROMAN_URDU_BOOKING_STRONG = new Set([
  'karni', 'karna', 'chahiye', 'chaiye', 'baje', 'mujhe', 'karwana', 'leni',
]);
export function detectBookingLanguage(
  text: string,
): 'en' | 'roman-urdu' | null {
  const words = (text || '').toLowerCase().replace(/[^a-z\s]/g, ' ')
    .split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const hits = words.filter((w) => ROMAN_URDU_BOOKING_WORDS.has(w)).length;
  const strong = words.filter((w) => ROMAN_URDU_BOOKING_STRONG.has(w)).length;
  if (hits >= 2 || strong >= 1) return 'roman-urdu';
  if (words.some((w) => ['what', 'how', 'when', 'where', 'please',
    'would', 'could', 'tomorrow', 'thanks', 'thank'].includes(w))) return 'en';
  return null;
}

function promptFor(field: BookingField, draft: BookingDraft, invalid = false): string {
  const label = kindLabel(draft.kind);
  const ru = draft.language === 'roman-urdu';
  switch (field) {
    case 'kind': {
      // A known tenant kind is never a menu: only that vertical's
      // request is on offer here. The five-kind menu is solely for
      // tenants whose type we do not know.
      const mapped = bookingKindForBusinessType(draft.businessType);
      if (mapped && mapped !== 'none') {
        return ru
          ? `Zaroor, aap ki ${kindLabel(mapped)} request team ke liye note kar leta hoon.`
          : `Happy to take a ${kindLabel(mapped)} request for the team.`;
      }
      return ru
        ? 'Zaroor, booking request team ke liye note kar leta hoon. Ye abhi confirm nahi hai — team ke jawab ke baad hi confirm hogi. Aap kya book karna chahte hain — demo, appointment, table, property viewing, ya counselling?'
        : 'Happy to take a booking request for the team. Please note it is not confirmed until they reply to you. What would you like to request — a demo, an appointment, a table, a property viewing, or counselling?';
    }
    case 'name':
      if (ru) return invalid
        ? 'Naam samajh nahi aya. Team kis naam se rabta kare?'
        : `Team ${label} request par konsa naam likhe?`;
      return invalid
        ? 'I did not catch your name there. What name should the team ask for?'
        : `What name should the team put on the ${label} request?`;
    case 'contact':
      if (ru) return invalid
        ? 'Ye contact mukammal nahi lag raha. Apna email address ya phone number bhej dein jis par team jawab de sake.'
        : 'Team confirm karne ke liye kis email address ya phone number par jawab de?';
      return invalid
        ? 'That contact does not look complete. Please share an email address or phone number the team can reply on.'
        : 'What email address or phone number can the team reply on to confirm?';
    case 'date':
      if (ru) return invalid
        ? 'Ye date theek nahi lag rahi — guzri hui ya ghalat ho sakti hai. Konsi aanay wali date chahiye? Masalan kal ya 2027-01-20.'
        : `${label} ke liye konsi date chahiye? Masalan kal ya 2027-01-20.`;
      return invalid
        ? 'That date does not work — it may be in the past or not a real date. What future date would you prefer? For example, tomorrow or 2027-01-20.'
        : `What date would you prefer for the ${label}? For example, tomorrow or 2027-01-20.`;
    case 'time':
      if (ru) return invalid
        ? 'Ye time theek nahi lag raha — guzar chuka ho sakta hai. Konsa time chahiye? Masalan shaam 5 baje ya 15:30.'
        : 'Konsa time chahiye? Masalan shaam 5 baje ya 15:30.';
      return invalid
        ? 'That time does not work — it may already have passed or not be a real time. What time would you prefer? For example, 3pm or 15:30.'
        : 'What time would you prefer? For example, 3pm or 15:30.';
    case 'service':
      if (draft.kind === 'table') return ru ? 'Table kitne logon ke liye hai?' : 'How many people is the table for?';
      if (draft.kind === 'demo') return ru ? 'Demo mein kis cheez par focus karna chahte hain?' : 'What would you like the demo to focus on?';
      if (draft.kind === 'viewing') return ru ? 'Konsi property ya area dekhna chahte hain?' : 'Which property or area would you like to view?';
      if (draft.kind === 'counselling') return ru ? 'Counselling kis course ya goal ke liye hai?' : 'Which course or goal is the counselling for?';
      // Clinic tenants (and unknown-type appointments, most often a
      // clinic starter) keep the medical-history guard; known
      // services tenants (salon, repair, legal, pet care…) get
      // plain wording.
      if (isClinicBusinessType(draft.businessType)
        || bookingKindForBusinessType(draft.businessType) === undefined) {
        return ru
          ? 'Appointment kis service ya treatment ke liye hai? Mukhtasar bata dein — yahan tafseeli medical history na bhejein.'
          : 'Which service or treatment is the appointment for? Please keep it brief — no detailed medical history here.';
      }
      return ru ? 'Appointment kis service ke liye hai?' : 'Which service is the appointment for?';
    case 'qualification':
      if (draft.kind === 'viewing') {
        return ru
          ? 'Team ki tayyari ke liye: aap kharidna chahte hain ya rent par lena, budget range kya hai, aur kitne bedrooms chahiye? Aap chhor dein bhi keh sakte hain.'
          : 'To help the team prepare: are you looking to buy or rent, what budget range, and how many bedrooms do you need? You can also say skip.';
      }
      return ru
        ? 'Team ki tayyari ke liye: aap ka current level ya qualification kya hai, aur kab start karna chahte hain? Aap chhor dein bhi keh sakte hain.'
        : 'To help the team prepare: what is your current level or qualification, and when would you like to start? You can also say skip.';
  }
}

function optionsFor(field: BookingField, draft?: BookingDraft): string[] {
  const ru = draft?.language === 'roman-urdu';
  if (field === 'kind') {
    const mapped = bookingKindForBusinessType(draft?.businessType);
    if (mapped === 'none') return [];
    const cta = mapped ? bookingCtaLabel(mapped) : null;
    if (cta) return [cta];
    // RU labels keep the kind word so a chip click still parses.
    return ru
      ? ['Demo book karo', 'Appointment book karo', 'Table reserve karo', 'Viewing book karo', 'Counselling book karo']
      : ['Book a demo', 'Book an appointment', 'Reserve a table', 'Schedule a viewing', 'Book counselling'];
  }
  if (field === 'date') return [ru ? 'Kal' : 'Tomorrow'];
  if (field === 'qualification') return [ru ? 'Chhor dein' : 'Skip'];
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
  /\b(how much|what('s| is) the (price|cost|fee)|prices?|pricing|cost|fees?|tuition|do you (ship|deliver|offer|have|accept)|shipping|delivery|return policy|refund|exchange|warranty|in stock|discount|coupon|where are you|opening hours|menu|listings|available properties|course list|admission|insurance|medicine|diagnose)\b/i;

// Bare words that are a plausible demo focus / service answer. Asked
// "what would you like the demo to focus on?", a visitor answering
// "sales" (or "pricing", "support", "agent") was escaped out of the
// flow and the whole draft dropped. Navigation words (help, back,
// menu, options) still escape at the service step, and every bare
// word still escapes at name/contact/date/time steps.
const SERVICE_ANSWER_WORDS = /^(sales|agent|support|pricing|prices?|plans?|features?|shipping|delivery|refunds?|exchange|returns?)( please)?[.!]?$/i;

export function isTopicSwitch(text: string, awaiting?: BookingField, kind?: BookingKind): boolean {
  const t = text.trim();
  if (awaiting === 'service' && SERVICE_ANSWER_WORDS.test(t)) return false;
  if (awaiting === 'service' && kind === 'viewing' && /^home[.!]?$/i.test(t)) return false;
  if (TOPIC_SWITCH_RE.test(t)) return true;
  // Signup / start-free phrasing in any form, and bare fee/menu/listing
  // asks, are a new intent — never a name, service or qualification.
  // "How do I start free?", "I want to sign up" and "sign up please"
  // previously fell through and were swallowed as a name answer.
  if (/^(start free( trial)?( please)?|i want to start free.*|sign me up.*|create (my|an?) account.*|view (the )?menu|view (available )?listings|show (me )?(the )?(menu|listings|courses))\b/i.test(t)) return true;
  if (/\b(start free|sign ?up|create (my|an?) account|get started)\b/i.test(t)) return true;
  // A human request in any form ("I want to talk to a human",
  // "talk to a human please") escapes; only the bare word did.
  if (/\b(talk|speak|chat|connect me|put me through)\b[^.?!]{0,30}\b(human|person|agent|someone|sales|team)\b/i.test(t)) return true;
  if (/^(real person|human|agent|sales)( please)?[.!]?$/i.test(t)) return true;
  // Bare pricing asks ("pricing please", "prices please").
  if (/^(pricing|prices?|plans?|features?)( please)?[.!?]?$/i.test(t)) return true;
  // Intent change mid-flow ("actually just pricing", "wait,
  // pricing instead", "no, just the price", "pricing batao"): the
  // change marker + a topic word is a new intent, never a field
  // answer — live it was stored as the booking name and the flow
  // asked for contact (2026-12-18). At the service step a bare
  // topic word can still be the demo focus (handled above), but
  // an explicit change marker escapes at every step.
  const changeMarker = /^(actually|wait|no|nope|instead|rather|just|only|hold on|sorry)\b/i.test(t)
    || /\b(instead|rather)\b/i.test(t)
    || /\b(don'?t|do not|dont)\s+(want|need)\b/i.test(t)
    || /\b(demo|booking|appointment|table|reservation|consultation|viewing|counselling|counseling)\s+(nahi|nhi|nahin)\b/i.test(t);
  const topicWord = /\b(pricing|prices?|cost|plans?|features?|shipping|delivery|returns?|refund|exchange|discount|offers?|menu|listings?|batao|bata dein)\b/i.test(t);
  if (changeMarker && topicWord) return true;
  if (/^(just|only)\s+(the\s+)?(pricing|prices?|cost|plans?|features?)\b/i.test(t)) return true;
  if (/\b(pricing|prices?|plans?)\s+(batao|bata dein|chahiye)\b/i.test(t)) return true;
  if (/\b(don'?t|do not|dont)\s+(want|need)\b[^.?!]{0,40}\b(demo|book|booking|appointment|table)\b/i.test(t)) return true;
  // Explicit negated kind in Roman Urdu escapes on its own, with
  // or without a topic word ("consultation nahi chahiye" was
  // swallowed as a field answer mid-flow).
  if (/\b(demo|booking|appointment|table|reservation|consultation|viewing|counselling|counseling)\s+(nahi|nhi|nahin)\b/i.test(t)) return true;
  if (detectFeeIntent(t) && /(\?|how much|what|tell me)/i.test(t)) return true;
  if (detectDiagnosisRequest(t) || detectEmergency(t)) return true;
  // A question is never a name/contact/date/time answer. Service answers
  // are short noun phrases, so a priced/policy question escapes too.
  if (t.includes('?') && TOPIC_QUESTION_RE.test(t)) return true;
  if (/^(how|what|when|where|why|do|does|can|could|is|are)\b/i.test(t) && TOPIC_QUESTION_RE.test(t)) return true;
  return false;
}

/**
 * A question the visitor asks mid-flow ("Where is the clinic?",
 * "Which courses are available?", "Tell me about your company") is a
 * new intent, not a field answer. Without this it was swallowed whole
 * as the visitor's name or the demo focus and the booking completed
 * with garbage. Callers only escape when the message carried no
 * extractable field value, so "Can we do tomorrow at 3pm?" and
 * "Teeth cleaning?" still count as answers.
 */
export function isQuestionIntent(text: string): boolean {
  const t = text.trim();
  if (/^(tell me|show me|explain|describe)\b/i.test(t)) return true;
  if (/\b(i have a question|one question|quick question|question first)\b/i.test(t)) return true;
  const interrogative = /^(how|what|where|when|why|who|which|whose|whom|can|could|do|does|did|is|are|was|were|should)\b/i.test(t);
  if (!interrogative) return false;
  return t.includes('?') || t.split(/\s+/).length >= 3;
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
  options: { now?: Date; businessType?: string; timezone?: string } = {},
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
  const detectedLanguage = detectBookingLanguage(text);
  if (detectedLanguage) draft.language = detectedLanguage;
  const ru = draft.language === 'roman-urdu';
  if (options.timezone && isValidTimezone(options.timezone)) draft.timezone = options.timezone;

  // Tenant kind is authoritative for a restored draft too. A draft
  // opened before the tenant was classified (or under a stale type)
  // remaps to the tenant's kind, dropping kind-specific detail that
  // would leak into the summary; a store tenant's draft is dropped
  // honestly instead of completing a booking it cannot take.
  const mappedKind = bookingKindForBusinessType(draft.businessType);
  if (!isNew && mappedKind === 'none') {
    draft.awaiting = undefined;
    draft.updatedAt = now.toISOString();
    return {
      draft,
      reply: ru
        ? 'Mazrat — yahan booking requests nahi li jatin, is liye main ne ye request chhor di hai aur team ko kuch nahi bheja. Main products, prices, shipping aur returns mein madad kar sakta hoon.'
        : 'Sorry — booking requests are not taken here, so I have dropped that request and nothing was sent to the team. I can still help with products, prices, shipping and returns.',
      suggestedOptions: [],
      complete: false,
      cancelled: true,
    };
  }
  if (mappedKind && mappedKind !== 'none' && draft.kind !== mappedKind) {
    draft.kind = mappedKind;
    draft.partySize = undefined;
    draft.qualification = undefined;
    draft.qualificationAnswered = undefined;
    if (draft.service && /^(table for |demo class)/i.test(draft.service)) draft.service = undefined;
    if (draft.awaiting === 'kind' || draft.awaiting === 'qualification') draft.awaiting = undefined;
  }

  // Topic switch mid-flow ("start free", "how much is it?", "talk to a
  // human") is not a field answer. Escape so the caller drops the draft
  // and the normal pipeline answers the new intent instead of swallowing
  // it as a name/service or leaving an empty reply.
  if (!isNew && isTopicSwitch(text, draft.awaiting, draft.kind)) {
    draft.awaiting = undefined;
    draft.updatedAt = now.toISOString();
    return { draft, reply: '', suggestedOptions: [], complete: false, cancelled: false, escaped: true };
  }

  if (!isNew && (/\b(cancel|never mind|nevermind|stop|forget it)\b/i.test(text)
    || /\b(rehne dein|rehne do|cancel kar dein|cancel kar do)\b/i.test(text))) {
    draft.status = 'collecting';
    draft.awaiting = undefined;
    draft.updatedAt = now.toISOString();
    return {
      draft,
      reply: ru
        ? 'Koi baat nahi — main ne booking request chhor di hai aur team ko kuch nahi bheja.'
        : 'No problem — I have dropped that booking request and nothing was sent to the team.',
      suggestedOptions: [],
      complete: false,
      cancelled: true,
    };
  }

  // A chip / short answer while we are waiting on the kind. Demo class
  // is checked before demo so it can never land as a SaaS demo.
  if (!draft.kind) {
    if (/\b(demo|trial|free)\s+(class|lesson)\b/i.test(text)) draft.kind = 'counselling';
    else if (/\bcounselling|counseling\b/i.test(text)) draft.kind = 'counselling';
    else if (/\bviewing|property tour\b/i.test(text)) draft.kind = 'viewing';
    else if (/\bdemo\b/i.test(text)) draft.kind = isEducationType(draft.businessType) ? 'counselling' : 'demo';
    else if (/\btable|reservation\b/i.test(text)) draft.kind = 'table';
    else if (/\bappointment|consultation|visit|session\b/i.test(text)) draft.kind = 'appointment';
  }

  const awaitingBefore = draft.awaiting;
  const beforeExtract = JSON.stringify([
    draft.kind, draft.name, draft.contact, draft.email, draft.phone,
    draft.date, draft.time, draft.service, draft.partySize, draft.qualification,
  ]);
  let invalid = applyExtracted(draft, text, now, draft.timezone);

  // Question-shaped new intent with no field value in it escapes to
  // the normal pipeline instead of being stored as name/service.
  if (!isNew && isQuestionIntent(text)) {
    const afterExtract = JSON.stringify([
      draft.kind, draft.name, draft.contact, draft.email, draft.phone,
      draft.date, draft.time, draft.service, draft.partySize, draft.qualification,
    ]);
    if (afterExtract === beforeExtract) {
      draft.awaiting = undefined;
      draft.updatedAt = now.toISOString();
      return { draft, reply: '', suggestedOptions: [], complete: false, cancelled: false, escaped: true };
    }
  }

  // Whole-reply answers for the field we just asked about.
  // A short correction ("nahi Ahmed", "not Ali, Ahmed") replaces a
  // stored name at any step — previously whole-reply only filled an
  // empty name, so the wrong name completed the booking (P1-8).
  const nameCorrection = !isNew
    ? text.replace(/[.,!?]+$/g, '').trim()
      .match(/^(?:nahi|nhi|nahin|not|no|actually|sorry)[,\s]+(?:[A-Za-z][A-Za-z'’-]+,\s*)?([A-Za-z][A-Za-z'’-]+(?:\s+[A-Za-z][A-Za-z'’-]+){0,2})$/i)
    : null;
  if (nameCorrection && draft.name
    && !/^(yes|no|ok|okay|sure|tomorrow|today|hello|hi|hey)$/i.test(nameCorrection[1])
    && !/\b(pricing|prices?|cost|plans?|features?|demo|booking|book|please|thanks|info|information|shipping|delivery|returns?|refund|discount|batao|chahiye)\b/i.test(nameCorrection[1])) {
    draft.name = nameCorrection[1].trim();
  }
  if (!isNew && awaitingBefore === 'name' && !draft.name) {
    const candidate = text.replace(/[.,!?]+$/g, '').trim()
      .replace(/^(?:nahi|nhi|nahin|not|no|actually|sorry)[,\s]+/i, '');
    // Intent/function words are never a name ("actually just
    // pricing", "just the pricing info" were stored as the name
    // live) — re-prompt instead of completing with garbage.
    // Greetings neither ("hello" completed as the name, hunt P3-10).
    const intentWords = /\b(actually|just|only|pricing|prices?|cost|plans?|features?|demo|booking|book|instead|rather|wait|please|thanks|info|information|shipping|delivery|returns?|refund|discount|batao|chahiye)\b/i;
    if (/^[A-Za-z][A-Za-z'’-]+(?:\s+[A-Za-z][A-Za-z'’-]+){0,3}$/.test(candidate) && !/^(yes|no|ok|okay|sure|tomorrow|today|hello|hi|hey|hii+|salam|assalam|aoa|welcome|good morning|good afternoon|good evening)$/i.test(candidate) && !intentWords.test(candidate)) {
      draft.name = candidate;
    } else invalid = invalid || 'name';
  }
  if (!isNew && awaitingBefore === 'contact' && !draft.contact) invalid = invalid || 'contact';
  if (!isNew && awaitingBefore === 'date' && !draft.date) invalid = invalid || 'date';
  if (!isNew && awaitingBefore === 'time' && !draft.time) invalid = invalid || 'time';
  if (!isNew && awaitingBefore === 'service' && !draft.service) {
    const partyAnswer = draft.kind === 'table'
      ? text.trim().match(/^(\d{1,3}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)(?:\s+(?:people|persons|guests))?[.!]?$/i)
      : null;
    const partySize = partyAnswer ? parsePartySize(partyAnswer[1]) : undefined;
    const candidate = partyAnswer
      ? (partySize !== undefined ? String(partySize) : undefined)
      // Strip a correction opener: "nahi, haircut" is the haircut,
      // and "nahi Saturday" is a date answer, never a service named
      // "nahi Saturday" (P1-8).
      : cleanService(text.replace(/^for\s+/i, '')
        .replace(/^(?:nahi|nhi|nahin|not|no|actually|sorry)[,\s]+/i, ''));
    if (candidate && !/^(yes|no|ok|okay|sure|skip|none|later|not sure|idk|dunno)$/i.test(candidate)) {
      draft.service = draft.kind === 'table' && partySize !== undefined
        ? `Table for ${partySize}`
        : candidate;
      if (draft.kind === 'table' && partySize !== undefined) draft.partySize = partySize;
    } else if (draft.kind === 'appointment' && text.length > 80) {
      // A long narrative is not stored as the service; the team
      // takes the detail directly, not through this chat.
      draft.service = isClinicBusinessType(draft.businessType)
        ? 'appointment — details to discuss with the clinic'
        : 'appointment — details to discuss with the team';
    } else invalid = invalid || 'service';
  }
  if (!isNew && awaitingBefore === 'qualification' && !draft.qualificationAnswered) {
    if (/^(skip|no|none|not sure|later|prefer not to say|chhor dein|chor dein|rehne dein)[.!]?$/i.test(text)) {
      draft.qualification = { ...(draft.qualification || {}), notes: 'skipped' };
    } else {
      draft.qualification = { ...(draft.qualification || {}), notes: text.slice(0, 200) };
    }
    draft.qualificationAnswered = true;
  }

  // With a visitor timezone the slot instant is knowable: a time
  // already past today must re-prompt, not complete as a request the
  // team cannot honour. Without a timezone the wall-clock reading is
  // ambiguous, so we never reject on a guess.
  if (draft.date && draft.time && draft.timezone) {
    const slot = zonedTimeToUtc(draft.date, draft.time, draft.timezone);
    if (slot && slot.getTime() < now.getTime() - 60_000) {
      draft.time = undefined;
      draft.timeText = undefined;
      invalid = 'time';
    }
  }

  draft.updatedAt = now.toISOString();
  const missing = missingBookingFields(draft);

  // An invalid/rejected correction must re-prompt, never silently
  // complete on the old slot the visitor just tried to change.
  if (missing.length === 0 && !invalid) {
    draft.status = 'requested';
    draft.awaiting = undefined;
    draft.requestedAt = now.toISOString();
    return {
      draft,
      reply: ru
        ? `Shukriya${draft.name ? `, ${draft.name.split(' ')[0]}` : ''} — aap ki ${bookingSummary(draft)} team ko bhej di hai. ` +
          `Ye abhi request hai, confirmed booking nahi hai. Team ${draft.contact} par confirm karne ya doosra time batane ke liye rabta karegi.`
        : `Thanks${draft.name ? `, ${draft.name.split(' ')[0]}` : ''} — I have sent your ${bookingSummary(draft)} to the team. ` +
          `This is a request, not a confirmed booking yet. The team will contact you at ${draft.contact} to confirm or suggest another time.`,
      suggestedOptions: [],
      complete: true,
      cancelled: false,
    };
  }

  const next = invalid || missing[0];
  draft.awaiting = next;
  const safetyNote = draft.kind === 'appointment'
    && (isClinicBusinessType(draft.businessType)
      || bookingKindForBusinessType(draft.businessType) === undefined)
    ? (ru
      ? 'Main yahan kisi khaas doctor ya insurance cover ki confirmation nahi de sakta, aur barah-e-karam is chat mein tafseeli medical history na bhejein. '
      : 'I cannot confirm a specific doctor or insurance cover here, and please do not share detailed medical history in this chat. ')
    : draft.kind === 'appointment'
      ? (ru ? 'Appointment ki availability yahan confirm nahi hoti. ' : 'Appointment availability is not confirmed here. ')
      : draft.kind === 'viewing'
      ? (ru ? 'Property ki availability yahan confirm nahi hoti. ' : 'Property availability is not confirmed here. ')
      : draft.kind === 'counselling'
        ? (ru ? 'Seat aur exact fee yahan confirm nahi hoti. ' : 'A seat and the exact fee are not confirmed here. ')
        : draft.kind === 'table'
          ? (ru ? 'Table ki availability yahan confirm nahi hoti. ' : 'Table availability is not confirmed here. ')
          : '';
  const intro = isNew
    ? (ru
      ? `Zaroor, aap ki ${kindLabel(draft.kind)} request team ke liye note kar leta hoon. Ye abhi confirm nahi hai — team ke jawab ke baad hi confirm hogi. ${safetyNote}`
      : `Happy to take that ${kindLabel(draft.kind)} request for the team. Please note it is not confirmed until they reply to you. ${safetyNote}`)
    : '';
  // Brain0953: echo the slots captured so far (stated name,
  // party size, date/time, service) so the visitor can see
  // they were noted instead of being re-asked — "naam Ahmed
  // hai, 6 logon ke liye, raat 8 baje" previously got only
  // "konsa naam likhe?" back.
  const capturedParts = [
    draft.name ? (ru ? `naam ${draft.name}` : `name ${draft.name}`) : '',
    draft.partySize ? (ru ? `${draft.partySize} log` : `${draft.partySize} people`) : '',
    draft.service && !/^table for \d+$/i.test(draft.service)
      ? draft.service : '',
    draft.dateText || draft.date || '',
    draft.timeText || draft.time || '',
  ].filter(Boolean);
  const newlyNamed = !!draft.name && !(existing && existing.name);
  const capturedEcho = capturedParts.length && (isNew || newlyNamed)
    ? (ru
      ? `Note kar liya: ${capturedParts.join(', ')}. `
      : `Noted: ${capturedParts.join(', ')}. `)
    : '';
  return {
    draft,
    // The kind prompt carries its own lead-in + honesty line; adding
    // intro too duplicated 'note kar leta hoon' live (2026-12-31).
    reply: (next === 'kind' ? '' : intro + capturedEcho) + promptFor(next, draft, invalid === next),
    suggestedOptions: optionsFor(next, draft),
    complete: false,
    cancelled: false,
    invalidField: invalid === next ? next : undefined,
  };
}
