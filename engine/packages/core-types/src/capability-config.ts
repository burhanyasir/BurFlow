/**
 * Canonical vertical capability config (Phase 1 slice C, 2027-01-01).
 *
 * Spec: phase0-freeze-typed-spec §4. One config replaces the three
 * competing business-type vocabularies (§0.4):
 *   1. DerivedBusinessType (saas-core widget-defaults/derive.ts)
 *      pet|beauty|home|healthcare|restaurant|real_estate|education|
 *      services|saas|ecommerce|general
 *   2. Vertical + CapabilityProfile (conversation-orchestrator
 *      tenant-grounding.ts) pet|beauty|home|saas|restaurant|clinic|
 *      real-estate|education|services|ecommerce|generic
 *   3. bookingKindForBusinessType (saas-api services/booking.ts)
 *
 * This module lives in core-types because it is the one package every
 * consumer may depend on: conversation-orchestrator cannot depend on
 * saas-core, and saas-api/saas-core both already sit above core-types
 * in the workspace graph. It is pure data + pure functions: no I/O,
 * no prose composition, no phrase patching (freeze §1.1). Resolution
 * precedence (vertical > business_type > businessType > industry >
 * category, false-friend scrubbing, stale-alias rules, KB-signal
 * refinement) stays in resolveCapabilityProfile today; this module
 * owns the config that resolution outputs
 * (capabilityConfigFromProfile) plus the exact alias map between the
 * legacy vocabularies and the canonical Vertical.
 *
 * Adapters (behaviour-identical, proven by equivalence tests):
 *   - derive.ts reads WIDGET_STARTER_QUESTIONS / WIDGET_TOPIC_QUESTIONS
 *     / WIDGET_PRIMARY_* below (tables moved verbatim, keys remapped
 *     healthcare->clinic, real_estate->real-estate, general->generic)
 *     and converts its DerivedBusinessType through
 *     verticalFromDerivedBusinessType.
 *   - booking.ts delegates bookingKindForBusinessType /
 *     isClinicBusinessType to bookingKindForTypeText /
 *     isClinicTypeText below (regex maps moved verbatim) and
 *     re-exports BookingKind from here.
 * tenant-grounding.ts still carries its private VERTICAL_STARTERS /
 * VERTICAL_CTAS copy this slice (frozen prose path, untouched);
 * VERTICAL_STARTERS / VERTICAL_CTAS below are byte-identical copies
 * and a saas-api equivalence test pins config starters/CTAs/tools
 * against resolveCapabilityProfile so the copies cannot drift
 * silently. Deleting the private copy is Phase 5 (§5).
 */

export type Vertical =
  | 'pet' | 'beauty' | 'home' | 'ecommerce' | 'saas' | 'restaurant'
  | 'clinic' | 'real-estate' | 'education' | 'services' | 'generic';

export const VERTICALS: readonly Vertical[] = [
  'pet', 'beauty', 'home', 'ecommerce', 'saas', 'restaurant',
  'clinic', 'real-estate', 'education', 'services', 'generic',
];

export type BookingKind =
  | 'demo' | 'appointment' | 'table' | 'viewing' | 'counselling';

export const BOOKING_KINDS: readonly BookingKind[] = [
  'demo', 'appointment', 'table', 'viewing', 'counselling',
];

/** Typed record kinds (spec §2.1). */
export type RecordKind =
  | 'product' | 'service' | 'plan' | 'policy' | 'booking-option'
  | 'feature';

export const RECORD_KINDS: readonly RecordKind[] = [
  'product', 'service', 'plan', 'policy', 'booking-option', 'feature',
];

export interface CapabilityTools {
  /** Commerce quoting / basket over product records. */
  productQuote: boolean;
  /** Order CTA / buy-URL cards. */
  buyLink: boolean;
  shippingPolicy: boolean;
  returnsPolicy: boolean;
  sizing: boolean;
  menu: boolean;
  /** SaaS plans / trial facts. */
  planPricing: boolean;
  /** SaaS trial/demo language. Only ever true for the saas vertical. */
  trialDemo: boolean;
  /** Allowed booking kinds; [] = no booking flow may open. */
  booking: BookingKind[];
  /** Services "get a quote" lead. */
  quoteRequest: boolean;
  listings: boolean;
  courses: boolean;
  leadCapture: boolean;
}

export interface CapabilityConfig {
  vertical: Vertical;
  /**
   * Pet split the spec table (§4) names separately: a pet store takes
   * orders, pet services take appointments, a tenant can be both.
   * Absent for every other vertical.
   */
  petMode?: 'store' | 'services' | 'store+services';
  tools: CapabilityTools;
  /** Record kinds this tenant may hold/serve (candidate-supply gate). */
  recordKinds: RecordKind[];
  /** Chip labels (VERTICAL_STARTERS). */
  starters: string[];
  /** CTA kinds this vertical may show (VERTICAL_CTAS). */
  allowedCtas: string[];
}

/** Owner-explicit tool overrides. Inference never overrides these. */
export type CapabilityOverrides = Partial<
  Omit<CapabilityTools, 'booking'> & { booking: BookingKind[] }
>;

export interface CapabilityConfigOptions {
  petMode?: 'store' | 'services' | 'store+services';
  /** Sizing tool only when size data is actually listed (spec §4). */
  sizingListed?: boolean;
  /**
   * Generic vertical only: capability comes from records actually
   * listed, never from assumptions (spec §4 generic row).
   */
  recordKindsPresent?: RecordKind[];
  /** Generic vertical only: booking kinds of listed BookingOptions. */
  genericBookingKinds?: BookingKind[];
  ownerOverrides?: CapabilityOverrides;
}

/** Chip starters per vertical — verbatim from tenant-grounding.ts. */
export const VERTICAL_STARTERS: Record<Vertical, string[]> = {
  pet: ['Check a price', 'Size help', 'Shipping & delivery', 'Returns & exchange'],
  beauty: ['Check a price', 'Shade & skin help', 'Shipping & delivery', 'Returns & exchange'],
  home: ['Check a price', 'Delivery & assembly', 'Dimensions & materials', 'Returns & exchange'],
  saas: ['View Pricing', 'See Features', 'Book a Demo', 'Start Free'],
  restaurant: ['View the menu', 'Make a reservation', 'Opening hours', 'Delivery options'],
  clinic: ['Book an appointment', 'View services', 'Check pricing', 'Opening hours'],
  'real-estate': ['View listings', 'Schedule a viewing', 'Rentals & prices', 'Areas covered'],
  education: ['View courses', 'Book counselling', 'Fees & admission', 'Class timings'],
  services: ['Book an appointment', 'View services', 'Get a quote', 'Check pricing'],
  ecommerce: ['Check a price', 'Best sellers', 'Shipping & delivery', 'Returns & exchange'],
  generic: ['What do you offer?', 'Check Pricing', 'Opening Hours'],
};

/** CTA kinds per vertical — verbatim from tenant-grounding.ts. */
export const VERTICAL_CTAS: Record<Vertical, string[]> = {
  pet: ['order', 'shipping', 'returns', 'contact'],
  beauty: ['order', 'shipping', 'returns', 'contact'],
  home: ['order', 'delivery', 'returns', 'contact'],
  saas: ['start_free_trial', 'book_demo', 'pricing', 'contact_sales'],
  restaurant: ['reservation', 'menu', 'order', 'contact'],
  clinic: ['book_appointment', 'contact'],
  'real-estate': ['viewing', 'listings', 'contact'],
  education: ['counselling', 'courses', 'contact'],
  services: ['book_appointment', 'quote', 'contact'],
  ecommerce: ['order', 'shipping', 'returns', 'contact'],
  generic: ['contact'],
};

/** Booking pet services take appointments, not orders (tenant-grounding). */
const PET_SERVICES_STARTERS = ['Book an appointment', 'View services', 'Check pricing', 'Opening hours'];
const PET_SERVICES_CTAS = ['book_appointment', 'contact'];

function tools(partial: Partial<CapabilityTools>): CapabilityTools {
  return {
    productQuote: false,
    buyLink: false,
    shippingPolicy: false,
    returnsPolicy: false,
    sizing: false,
    menu: false,
    planPricing: false,
    trialDemo: false,
    booking: [],
    quoteRequest: false,
    listings: false,
    courses: false,
    leadCapture: true,
    ...partial,
  };
}

/**
 * The canonical config for one vertical (spec §4 table, reconciled
 * with CapabilityProfile semantics). Tools are permissions, not
 * facts: shippingPolicy=true means the shipping template/record kind
 * is reachable; the renderer still needs a listed policy record to
 * state anything. A clinic tenant physically cannot emit a commerce
 * answer: no product record kind, no buy tool, no shipping tool.
 */
export function capabilityConfigForVertical(
  vertical: Vertical,
  opts: CapabilityConfigOptions = {},
): CapabilityConfig {
  const sizing = opts.sizingListed === true;
  let config: CapabilityConfig;
  switch (vertical) {
    case 'pet': {
      const petMode = opts.petMode ?? 'store';
      const store = petMode !== 'services';
      const services = petMode !== 'store';
      config = {
        vertical,
        petMode,
        tools: tools({
          productQuote: store,
          buyLink: store,
          shippingPolicy: store,
          returnsPolicy: store,
          sizing: store && sizing,
          booking: services ? ['appointment'] : [],
        }),
        recordKinds: store && services
          ? ['product', 'service', 'policy', 'booking-option', 'feature']
          : store
            ? ['product', 'policy', 'feature']
            : ['service', 'policy', 'booking-option', 'feature'],
        starters: services && !store
          ? [...PET_SERVICES_STARTERS]
          : [...VERTICAL_STARTERS.pet],
        allowedCtas: services && !store
          ? [...PET_SERVICES_CTAS]
          : [...VERTICAL_CTAS.pet],
      };
      break;
    }
    case 'beauty':
    case 'home':
    case 'ecommerce':
      config = {
        vertical,
        tools: tools({
          productQuote: true,
          buyLink: true,
          shippingPolicy: true,
          returnsPolicy: true,
          sizing,
        }),
        recordKinds: ['product', 'policy', 'feature'],
        starters: [...VERTICAL_STARTERS[vertical]],
        allowedCtas: [...VERTICAL_CTAS[vertical]],
      };
      break;
    case 'saas':
      config = {
        vertical,
        tools: tools({
          planPricing: true,
          trialDemo: true,
          booking: ['demo'],
        }),
        recordKinds: ['plan', 'policy', 'booking-option', 'feature'],
        starters: [...VERTICAL_STARTERS.saas],
        allowedCtas: [...VERTICAL_CTAS.saas],
      };
      break;
    case 'restaurant':
      // Menu items are service records; delivery policy only — no
      // shipping/returns wording, no basket (spec §4).
      config = {
        vertical,
        tools: tools({
          menu: true,
          shippingPolicy: true,
          booking: ['table'],
        }),
        recordKinds: ['service', 'policy', 'booking-option', 'feature'],
        starters: [...VERTICAL_STARTERS.restaurant],
        allowedCtas: [...VERTICAL_CTAS.restaurant],
      };
      break;
    case 'clinic':
      // No commerce tools at all: services + fees + hours +
      // insurance-mentioned; no buy links, no basket, no shipping.
      config = {
        vertical,
        tools: tools({ booking: ['appointment'] }),
        recordKinds: ['service', 'policy', 'booking-option', 'feature'],
        starters: [...VERTICAL_STARTERS.clinic],
        allowedCtas: [...VERTICAL_CTAS.clinic],
      };
      break;
    case 'real-estate':
      config = {
        vertical,
        tools: tools({ listings: true, booking: ['viewing'] }),
        recordKinds: ['product', 'policy', 'booking-option', 'feature'],
        starters: [...VERTICAL_STARTERS['real-estate']],
        allowedCtas: [...VERTICAL_CTAS['real-estate']],
      };
      break;
    case 'education':
      // Trial lesson is not a SaaS trial: no planPricing/trialDemo.
      config = {
        vertical,
        tools: tools({ courses: true, booking: ['counselling'] }),
        recordKinds: ['service', 'policy', 'booking-option', 'feature'],
        starters: [...VERTICAL_STARTERS.education],
        allowedCtas: [...VERTICAL_CTAS.education],
      };
      break;
    case 'services':
      config = {
        vertical,
        tools: tools({ quoteRequest: true, booking: ['appointment'] }),
        recordKinds: ['service', 'policy', 'booking-option', 'feature'],
        starters: [...VERTICAL_STARTERS.services],
        allowedCtas: [...VERTICAL_CTAS.services],
      };
      break;
    case 'generic': {
      const present = [...new Set(opts.recordKindsPresent ?? [])]
        .filter((k) => RECORD_KINDS.includes(k));
      const hasPolicy = present.includes('policy');
      config = {
        vertical,
        tools: tools({
          productQuote: present.includes('product'),
          buyLink: present.includes('product'),
          // Shipping only if a policy record actually exists.
          shippingPolicy: hasPolicy,
          returnsPolicy: hasPolicy,
          menu: present.includes('service'),
          planPricing: present.includes('plan'),
          booking: present.includes('booking-option')
            ? [...new Set(opts.genericBookingKinds ?? [])]
              .filter((k) => BOOKING_KINDS.includes(k))
            : [],
        }),
        recordKinds: present,
        starters: [...VERTICAL_STARTERS.generic],
        allowedCtas: [...VERTICAL_CTAS.generic],
      };
      break;
    }
  }
  return applyOwnerOverrides(config, opts.ownerOverrides);
}

/**
 * Owner-explicit overrides win over inference (spec §4). Unknown or
 * mistyped override values are ignored, never guessed. One invariant
 * is not overridable: trial/demo language is SaaS-only, so
 * trialDemo stays false on every other vertical however the override
 * is set — that leak class is exactly what the config exists to kill.
 */
export function applyOwnerOverrides(
  config: CapabilityConfig,
  overrides?: CapabilityOverrides,
): CapabilityConfig {
  if (!overrides) return config;
  const next: CapabilityTools = { ...config.tools, booking: [...config.tools.booking] };
  const boolKeys = [
    'productQuote', 'buyLink', 'shippingPolicy', 'returnsPolicy',
    'sizing', 'menu', 'planPricing', 'trialDemo', 'quoteRequest',
    'listings', 'courses', 'leadCapture',
  ] as const;
  for (const key of boolKeys) {
    if (typeof overrides[key] === 'boolean') next[key] = overrides[key] as boolean;
  }
  if (Array.isArray(overrides.booking)) {
    next.booking = [...new Set(overrides.booking)]
      .filter((k) => BOOKING_KINDS.includes(k));
  }
  if (config.vertical !== 'saas') next.trialDemo = false;
  return { ...config, tools: next };
}

/** The one booking kind a vertical books, or null (stores/generic). */
export function bookingKindForVertical(vertical: Vertical): BookingKind | null {
  switch (vertical) {
    case 'saas': return 'demo';
    case 'clinic':
    case 'services': return 'appointment';
    case 'restaurant': return 'table';
    case 'real-estate': return 'viewing';
    case 'education': return 'counselling';
    default: return null; // pet depends on petMode; stores/generic: none
  }
}

/**
 * Exact alias map from every legacy vocabulary string to the
 * canonical Vertical. Exact-match only (after trim/lowercase and
 * [_-] -> space folding): free-text classification stays with the
 * existing resolvers, this map only collapses stored aliases so
 * every surface reads the same vertical (healthcare=clinic,
 * real_estate=real-estate, general=generic, consultant=services,
 * fashion/electronics=furniture-adjacent demo types, …).
 */
const VERTICAL_ALIASES: Record<string, Vertical> = {
  pet: 'pet', pets: 'pet', 'pet store': 'pet', 'pet supplies': 'pet',
  'pet services': 'pet', 'pet grooming': 'pet', veterinary: 'pet', vet: 'pet',
  beauty: 'beauty', cosmetics: 'beauty', skincare: 'beauty',
  home: 'home', furniture: 'home', 'home goods': 'home',
  'home & living': 'home', homeware: 'home',
  ecommerce: 'ecommerce', 'e commerce': 'ecommerce', retail: 'ecommerce',
  store: 'ecommerce', shop: 'ecommerce', fashion: 'ecommerce',
  clothing: 'ecommerce', apparel: 'ecommerce', electronics: 'ecommerce',
  pharmacy: 'ecommerce', supermarket: 'ecommerce', bookstore: 'ecommerce',
  florist: 'ecommerce', grocery: 'ecommerce', marketplace: 'ecommerce',
  saas: 'saas', software: 'saas', platform: 'saas', b2b: 'saas',
  restaurant: 'restaurant', cafe: 'restaurant', café: 'restaurant',
  dining: 'restaurant', bakery: 'restaurant', catering: 'restaurant',
  clinic: 'clinic', healthcare: 'clinic', 'health care': 'clinic',
  dental: 'clinic', dentist: 'clinic', medical: 'clinic',
  hospital: 'clinic', doctor: 'clinic',
  'real estate': 'real-estate', property: 'real-estate',
  realtor: 'real-estate', letting: 'real-estate',
  education: 'education', school: 'education', academy: 'education',
  institute: 'education', tutoring: 'education', courses: 'education',
  services: 'services', service: 'services', consulting: 'services',
  consultancy: 'services', consultant: 'services', consultants: 'services',
  agency: 'services', legal: 'services', salon: 'services', spa: 'services',
  generic: 'generic', general: 'generic', other: 'generic',
};

export function verticalFromAlias(raw?: string | null): Vertical | null {
  const key = (raw || '').toLowerCase().replace(/[_-]+/g, ' ').trim()
    .replace(/\s+/g, ' ');
  if (!key) return null;
  if ((VERTICALS as readonly string[]).includes(key)) return key as Vertical;
  return VERTICAL_ALIASES[key] ?? null;
}

/** DerivedBusinessType (derive.ts vocabulary) -> canonical Vertical. */
export function verticalFromDerivedBusinessType(type: string): Vertical {
  return verticalFromAlias(type) ?? 'generic';
}

/** Canonical Vertical -> DerivedBusinessType string (derive adapter). */
export function derivedBusinessTypeFromVertical(vertical: Vertical): string {
  if (vertical === 'clinic') return 'healthcare';
  if (vertical === 'real-estate') return 'real_estate';
  if (vertical === 'generic') return 'general';
  return vertical;
}

/**
 * CapabilityProfile-shaped input (tenant-grounding resolve output).
 * Structural type: core-types must not import the orchestrator.
 */
export interface CapabilityProfileLike {
  vertical: string;
  ordering: boolean;
  booking: boolean;
  menu: boolean;
  listings: boolean;
  courses: boolean;
  quote: boolean;
  shipping: boolean;
  sizing: boolean;
  returns: boolean;
  trialDemo: boolean;
  starters: string[];
  allowedCtas: string[];
}

/**
 * The config today's resolution outputs (spec §4: resolution keeps
 * its proven precedence, outputs this config). Field mapping is
 * behaviour-identical to CapabilityProfile: ordering gates commerce
 * tools, booking bool + vertical gives the booking kinds, starters /
 * allowedCtas pass through untouched. Restaurant ordering (takeaway)
 * does not mint a basket: productQuote stays false there, buyLink
 * follows ordering so the order CTA the profile already allows
 * keeps working.
 */
export function capabilityConfigFromProfile(
  profile: CapabilityProfileLike,
  opts: { ownerOverrides?: CapabilityOverrides } = {},
): CapabilityConfig {
  const vertical = verticalFromAlias(profile.vertical) ?? 'generic';
  const petMode = vertical === 'pet'
    ? profile.ordering && profile.booking
      ? 'store+services' as const
      : profile.booking
        ? 'services' as const
        : 'store' as const
    : undefined;
  const base = capabilityConfigForVertical(vertical, {
    petMode,
    sizingListed: profile.sizing,
    recordKindsPresent: vertical === 'generic'
      ? [
        ...(profile.ordering ? ['product' as const] : []),
        ...(profile.shipping || profile.returns ? ['policy' as const] : []),
        ...(profile.booking ? ['booking-option' as const] : []),
      ]
      : undefined,
  });
  const kind = bookingKindForVertical(vertical);
  // SaaS demo booking is not in the profile's booking bool (that
  // flag is appointment/table/viewing/counselling); the demo kind
  // comes from the vertical itself, as in the canonical table.
  const booking: BookingKind[] = vertical === 'saas'
    ? ['demo']
    : !profile.booking
      ? []
        : vertical === 'pet'
          ? ['appointment']
          : kind
            ? [kind]
            : [];
  const config: CapabilityConfig = {
    ...base,
    tools: {
      ...base.tools,
      productQuote: profile.ordering && vertical !== 'restaurant'
        && vertical !== 'clinic' && vertical !== 'saas',
      buyLink: profile.ordering && vertical !== 'clinic' && vertical !== 'saas',
      shippingPolicy: profile.shipping,
      returnsPolicy: profile.returns,
      sizing: profile.sizing,
      menu: profile.menu,
      planPricing: vertical === 'saas',
      trialDemo: profile.trialDemo && vertical === 'saas',
      booking,
      quoteRequest: profile.quote,
      listings: profile.listings,
      courses: profile.courses,
    },
    starters: [...profile.starters],
    allowedCtas: [...profile.allowedCtas],
  };
  return applyOwnerOverrides(config, opts.ownerOverrides);
}

/**
 * Booking-kind map keyed by the tenant's business type text — moved
 * verbatim from saas-api booking.ts bookingKindForBusinessType
 * (behaviour-identical; booking.ts now delegates here). Store
 * verticals map to 'none': a store takes orders, not booking
 * requests. Pet services are the exception. Unrecognised type
 * returns undefined: the visitor's own wording decides the kind.
 */
export function bookingKindForTypeText(
  businessType?: string,
): BookingKind | 'none' | undefined {
  const type = (businessType || '').toLowerCase().replace(/[_-]+/g, ' ').trim();
  if (!type) return undefined;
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

/**
 * Clinic wording gate — moved verbatim from booking.ts
 * isClinicBusinessType. Only actual clinical tenants get doctor /
 * insurance / medical-history wording.
 */
export function isClinicTypeText(businessType?: string): boolean {
  const type = (businessType || '').toLowerCase().replace(/[_-]+/g, ' ');
  return /\b(clinic|dental|dentist|healthcare|health care|medical|hospital|doctor|physio|physiotherapy|therapy|veterinary|vet)\b/.test(type);
}

/* ─── Widget starter-question tables (derive.ts adapter) ──────────
 * Moved verbatim from saas-core widget-defaults/derive.ts; keys
 * remapped to canonical Vertical (healthcare->clinic,
 * real_estate->real-estate, general->generic), values unchanged.
 * derive.ts buildStarterOptions/buildSuggestedActions read these
 * through verticalFromDerivedBusinessType — same questions, same
 * order, same caps. */

export const WIDGET_STARTER_QUESTIONS: Record<Vertical, string[]> = {
  pet: ['What are your best-selling products?', 'Which size should I choose?', 'How fast is shipping?', 'What is your return policy?'],
  beauty: ['Which shade or product suits my skin?', 'What ingredients does it contain?', 'How fast is shipping?', 'What is your return policy?'],
  home: ['What are the dimensions and materials?', 'How does delivery and assembly work?', 'What warranty applies?', 'What is your return policy?'],
  education: ['What courses do you offer?', 'How do I book counselling?', 'What are the fees and admission steps?', 'What are the class timings?'],
  services: ['What services do you offer?', 'How do I book an appointment?', 'Can I get a quote?', 'Which areas do you cover?'],
  ecommerce: ['What are your best-selling products?', 'How fast is shipping?', 'What is your return policy?', 'Do you have any discounts or deals?'],
  clinic: ['What services do you offer?', 'How do I book an appointment?', 'Do you accept insurance?', 'What are your hours?'],
  restaurant: ['What is on your menu?', 'How do I make a reservation?', 'Do you have dietary or vegetarian options?', 'What are your hours?'],
  'real-estate': ['What listings do you have available?', 'How do I book a showing?', 'What areas do you serve?', 'How do I get in touch?'],
  saas: ['What does your product do?', 'How much does it cost?', 'Is there a free trial or demo?', 'How do I get started?'],
  generic: ['What do you offer?', 'How can I get started?', 'Do you have pricing or rates?', 'How do I contact you?'],
};

export const WIDGET_TOPIC_QUESTIONS: Record<Vertical, Partial<Record<string, string>>> = {
  pet: {
    shipping: 'How fast is shipping?',
    returns: 'What is your return policy?',
    pricing: 'Do you have any discounts or deals?',
    products: 'What products do you offer?',
    booking: 'Which size should I choose?',
    hours: 'What are your hours?',
    contact: 'How can I contact you?',
  },
  beauty: {
    shipping: 'How fast is shipping?',
    returns: 'What is your return policy?',
    pricing: 'Do you have any discounts or deals?',
    products: 'Which shade or product suits my skin?',
    hours: 'What are your hours?',
    contact: 'How can I contact you?',
  },
  home: {
    shipping: 'How does delivery and assembly work?',
    returns: 'What is your return policy?',
    pricing: 'Do you have any discounts or deals?',
    products: 'What are the dimensions and materials?',
    hours: 'What are your hours?',
    contact: 'How can I contact you?',
  },
  ecommerce: {
    shipping: 'How fast is shipping?',
    returns: 'What is your return policy?',
    pricing: 'Do you have any discounts or deals?',
    products: 'What products do you offer?',
    booking: 'How do I place an order?',
    hours: 'What are your hours?',
    contact: 'How can I contact you?',
  },
  clinic: {
    pricing: 'How much do services cost?',
    products: 'What services do you offer?',
    booking: 'How do I book an appointment?',
    hours: 'What are your hours?',
    contact: 'How can I contact you?',
    insurance: 'Do you accept insurance?',
  },
  restaurant: {
    shipping: 'Do you offer delivery?',
    pricing: 'Do you have set menus or specials?',
    products: 'What is on your menu?',
    booking: 'How do I make a reservation?',
    hours: 'What are your hours?',
    contact: 'How can I contact you?',
  },
  'real-estate': {
    pricing: 'What are the rental prices?',
    products: 'What listings do you have available?',
    booking: 'How do I book a viewing?',
    hours: 'What are your hours?',
    contact: 'How can I contact you?',
  },
  education: {
    pricing: 'What are the fees and admission steps?',
    products: 'What courses do you offer?',
    booking: 'How do I book counselling?',
    hours: 'What are the class timings?',
    contact: 'How can I contact you?',
  },
  services: {
    pricing: 'Can I get a quote?',
    products: 'What services do you offer?',
    booking: 'How do I book an appointment?',
    hours: 'What are your hours?',
    contact: 'How can I contact you?',
  },
  saas: {
    pricing: 'How much does it cost?',
    products: 'What does your product do?',
    booking: 'How do I get started?',
    hours: 'What are your hours?',
    contact: 'How can I contact you?',
  },
  generic: {
    shipping: 'How fast is shipping?',
    returns: 'What is your return policy?',
    pricing: 'Do you have pricing or rates?',
    products: 'What do you offer?',
    booking: 'How do I book or place an order?',
    hours: 'What are your hours?',
    contact: 'How can I contact you?',
  },
};

export const WIDGET_PRIMARY_LABELS: Record<Vertical, string> = {
  pet: 'Browse products',
  beauty: 'Shade & skin help',
  home: 'Dimensions & materials',
  education: 'View courses',
  services: 'Our services',
  ecommerce: 'Browse products',
  clinic: 'Our services',
  restaurant: 'View menu',
  'real-estate': 'Browse listings',
  saas: 'What we do',
  generic: 'What we offer',
};

export const WIDGET_PRIMARY_CATEGORIES: Record<Vertical, string> = {
  pet: 'products',
  beauty: 'products',
  home: 'products',
  education: 'guidance',
  services: 'guidance',
  ecommerce: 'products',
  clinic: 'guidance',
  restaurant: 'guidance',
  'real-estate': 'products',
  saas: 'guidance',
  generic: 'guidance',
};

/* ─── Stored form (spec §5 Phase 1: resolved + stored per tenant) ──
 * The config serialises into tenant settings JSON under
 * `capabilityConfig` with a version stamp. parseCapabilityConfig is
 * the single honoured reader shape: anything malformed, unknown-
 * vertical, or invariant-breaking (trialDemo off-saas, unknown
 * booking/record kinds) reads as null — never a half-trusted config.
 * Wiring the write into scan/serve paths is shadow-only this slice
 * (no chat-path behaviour change, Phase 1 gate); fixtures stamp the
 * stored form and tests round-trip it. */

export const CAPABILITY_CONFIG_VERSION = 1;

export interface StoredCapabilityConfig {
  version: typeof CAPABILITY_CONFIG_VERSION;
  config: CapabilityConfig;
}

export function serializeCapabilityConfig(
  config: CapabilityConfig,
): StoredCapabilityConfig {
  return {
    version: CAPABILITY_CONFIG_VERSION,
    config: {
      vertical: config.vertical,
      ...(config.petMode ? { petMode: config.petMode } : {}),
      tools: { ...config.tools, booking: [...config.tools.booking] },
      recordKinds: [...config.recordKinds],
      starters: [...config.starters],
      allowedCtas: [...config.allowedCtas],
    },
  };
}

const isStrArr = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string');

export function parseCapabilityConfig(raw: unknown): CapabilityConfig | null {
  const stored = raw as StoredCapabilityConfig | null;
  if (!stored || typeof stored !== 'object') return null;
  if (stored.version !== CAPABILITY_CONFIG_VERSION) return null;
  const c = stored.config as CapabilityConfig | undefined;
  if (!c || typeof c !== 'object') return null;
  if (!(VERTICALS as readonly string[]).includes(c.vertical)) return null;
  if (c.petMode !== undefined
    && !['store', 'services', 'store+services'].includes(c.petMode)) return null;
  const t = c.tools as CapabilityTools | undefined;
  if (!t || typeof t !== 'object') return null;
  const boolKeys = [
    'productQuote', 'buyLink', 'shippingPolicy', 'returnsPolicy',
    'sizing', 'menu', 'planPricing', 'trialDemo', 'quoteRequest',
    'listings', 'courses', 'leadCapture',
  ] as const;
  for (const key of boolKeys) {
    if (typeof t[key] !== 'boolean') return null;
  }
  if (!Array.isArray(t.booking)
    || !t.booking.every((k) => BOOKING_KINDS.includes(k))) return null;
  if (c.vertical !== 'saas' && t.trialDemo) return null;
  if (!Array.isArray(c.recordKinds)
    || !c.recordKinds.every((k) => RECORD_KINDS.includes(k))) return null;
  if (!isStrArr(c.starters) || !isStrArr(c.allowedCtas)) return null;
  return {
    vertical: c.vertical,
    ...(c.petMode ? { petMode: c.petMode } : {}),
    tools: { ...t, booking: [...t.booking] },
    recordKinds: [...c.recordKinds],
    starters: [...c.starters],
    allowedCtas: [...c.allowedCtas],
  };
}

/** Read the stored config out of a tenant settings object/JSON. */
export function capabilityConfigFromSettings(
  settings: unknown,
): CapabilityConfig | null {
  let obj: unknown = settings;
  if (typeof settings === 'string') {
    try { obj = JSON.parse(settings); } catch { return null; }
  }
  if (!obj || typeof obj !== 'object') return null;
  return parseCapabilityConfig(
    (obj as Record<string, unknown>).capabilityConfig,
  );
}

/** Settings patch carrying the stored config (merge, never replace). */
export function capabilityConfigSettingsPatch(
  config: CapabilityConfig,
): { capabilityConfig: StoredCapabilityConfig } {
  return { capabilityConfig: serializeCapabilityConfig(config) };
}
