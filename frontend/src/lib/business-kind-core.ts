/**
 * What kind of business this workspace is, for dashboard gating.
 * Booking cards/nav only make sense for appointment businesses
 * (clinic, salon, restaurant, consultant, SaaS demo). A store
 * (ecommerce / pet / retail / home goods) must never see booking
 * signals — it sees customers, product questions and email
 * sign-ups instead. Unknown type = show the neutral set until the
 * type is known, never guess booking on (the one exception: a
 * recorded booking is real data, so its row may show — see
 * shouldShowBookingRow).
 *
 * Pure module (no React / api imports) so it is unit-testable with
 * `node --test`; business-kind.ts adds the useBusinessKind hook.
 */
export type BusinessKind = 'store' | 'booking' | 'saas' | 'unknown';

/**
 * Canonical backend verticals (engine tenant-grounding.ts
 * `Vertical` / resolveCapabilityProfile) mapped to the dashboard
 * kind. This is the shared vocabulary: the onboarding PUT already
 * stores canonicalBusinessType() output in progress.businessType,
 * and the widget/brain serve the same vertical, so the dashboard
 * must derive its gating from that vertical — never re-guess from
 * the industry label with opposite assumptions. 'beauty' is an
 * ordering store there (a salon resolves to 'services'); 'pet'
 * defaults to store because the bare vertical carries no
 * ordering/booking flags (pet-services booking needs the
 * capability profile, not this string); 'generic' is honestly
 * unknown. Keep in lockstep with the engine union.
 */
export type CanonicalVertical =
  | 'pet' | 'beauty' | 'home' | 'saas' | 'restaurant' | 'clinic'
  | 'real-estate' | 'education' | 'services' | 'ecommerce' | 'generic';

export const VERTICAL_KIND: Record<CanonicalVertical, BusinessKind> = {
  'pet': 'store',
  'beauty': 'store',
  'home': 'store',
  'saas': 'saas',
  'restaurant': 'booking',
  'clinic': 'booking',
  'real-estate': 'booking',
  'education': 'booking',
  'services': 'booking',
  'ecommerce': 'store',
  'generic': 'unknown',
};

/** Dashboard kind for a canonical vertical string, or null when
 *  the value is not a canonical vertical (free text / legacy). */
export function kindForVertical(raw?: string | null): BusinessKind | null {
  if (!raw) return null;
  const key = raw.toLowerCase().trim().replace(/[\s_]+/g, '-');
  return (VERTICAL_KIND as Record<string, BusinessKind>)[key] ?? null;
}

/**
 * Explicit kind for every onboarding industry
 * (onboarding-context.ts INDUSTRIES), aligned with the canonical
 * backend vertical each label resolves to (VERTICAL_KIND above)
 * so owner and visitor surfaces describe the same business.
 * Regex guessing classified Healthcare / Hospitality / Legal /
 * Finance as `unknown` (their booking funnel row never showed).
 * "Other" and bare "Technology" (no backend vertical) are
 * honestly unknown. Keys are normalized: lowercase, single spaces.
 */
export const INDUSTRY_KIND: Record<string, BusinessKind> = {
  'pet': 'store',
  // Canonical vertical 'beauty' is an ordering store in the
  // backend classifier (shade/shipping starters); salon/spa
  // wording resolves to 'services' there and to booking in the
  // free-text fallback below. The bare Beauty pick must match
  // the widget, not promise a booking funnel it never runs.
  'beauty': 'store',
  'home & living': 'store',
  'saas': 'saas',
  'restaurant': 'booking',
  'healthcare': 'booking',
  'real estate': 'booking',
  'education': 'booking',
  'services': 'booking',
  'e-commerce': 'store',
  'ecommerce': 'store',
  // The backend classifier has no 'technology' vertical: bare
  // Technology resolves generic (neutral starters, no demo
  // gate), so a saas demo funnel here would promise what the
  // widget/brain do not run. Software firms pick SaaS or say
  // software/platform in free text, which still classifies saas.
  'technology': 'unknown',
  'finance': 'booking',
  'travel': 'booking',
  'hospitality': 'booking',
  'legal': 'booking',
  'other': 'unknown',
};

function normalize(raw: string): string {
  return raw.toLowerCase().trim().replace(/\s+/g, ' ');
}

// Fallback for free-text / legacy businessType values that are not
// an onboarding industry. Order matters: appointment phrases are
// tested before store words so "home services", "beauty salon"
// and "pet grooming" are booking businesses, not stores.
const SAAS_EXPLICIT = /\bsaas\b|software|platform/;
// Pet-services wording mirrors the backend petServiceType signal
// (grooming/training/walking/sitting/boarding/daycare, trainer/
// walker/sitter, veterinary): those tenants book appointments.
const BOOKING_PHRASE = /salon|spa\b|clinic|dent|hospital|medical|healthcare|health care|grooming|veterinar|\bvet\b|home services?|beauty (salon|spa|studio|services?)|law firm|legal|attorney|hotel|hospitality|finance|financial|insurance|mortgage|broker|barber|hairdresser|repair shop|coffee shop|bakery|yoga|pilates|tattoo|dance studio|car rental|equipment rental|tool hire|\b(pet|dog|cat) (services?|training|walking|sitting|boarding|day ?care)\b|\b(dog|pet) (trainer|walker|sitter)\b/;
const STORE_FALLBACK = /e-?commerce|retail|\bstore\b|\bshop\b|fashion|grocery|home (&|and) living|home goods|furniture|beauty products?|cosmetics|skincare products?|pharmacy|supermarket|bookstore|florist|clothing|apparel|meal kit|\bpet\b/;
// Agency is 'services' in the backend classifier (booking/quote),
// never SaaS; bare tech/technology has no backend vertical and
// stays unknown rather than promising a demo funnel.
const BOOKING_FALLBACK = /restaurant|cafe|consult|services?|education|school|academy|tutor|lessons?|real[ -]?estate|fitness|\bgym\b|\blaw\b|travel|repair|booking|appointment|accounting|rental|\bagency\b/;

export function classifyBusinessType(raw?: string | null): BusinessKind {
  if (!raw) return 'unknown';
  const t = normalize(raw);
  if (!t) return 'unknown';
  // Canonical vertical first: stored progress.businessType is
  // already canonicalBusinessType() output for new tenants
  // ('home', 'real-estate', 'clinic', ...), and that exact
  // vertical is what the widget/brain serve.
  const verticalKind = kindForVertical(t);
  if (verticalKind) return verticalKind;
  const mapped = INDUSTRY_KIND[t];
  if (mapped) return mapped;
  if (SAAS_EXPLICIT.test(t)) return 'saas';
  if (BOOKING_PHRASE.test(t)) return 'booking';
  if (STORE_FALLBACK.test(t)) return 'store';
  if (BOOKING_FALLBACK.test(t)) return 'booking';
  return 'unknown';
}

export function showsBooking(kind: BusinessKind): boolean {
  return kind === 'booking' || kind === 'saas';
}

/**
 * Whether the visitor funnel shows its booking/demo row.
 * Known booking/saas kinds always show it. An unknown kind shows
 * it only when bookings were actually recorded in the window —
 * real recorded data must not be hidden just because onboarding
 * never saved a business type. A store never shows it.
 */
export function shouldShowBookingRow(kind: BusinessKind, recordedBookings: number): boolean {
  if (showsBooking(kind)) return true;
  return kind === 'unknown' && recordedBookings > 0;
}

/**
 * Whether the visitor funnel shows its product/cart/checkout rows.
 * Symmetric with shouldShowBookingRow: a store always shows them,
 * an unknown kind shows them only when product/cart/checkout
 * events were actually recorded in the window (onboarding skipped
 * or "Other" must not hide a real store's cart funnel), and a
 * known booking/saas kind never shows them — recorded store events
 * on a clinic/SaaS site (e.g. a stray /shop page) do not turn it
 * into a store; that would be the cross-vertical leak in reverse.
 */
export function shouldShowStoreRows(kind: BusinessKind, recordedStoreEvents: number): boolean {
  if (kind === 'store') return true;
  return kind === 'unknown' && recordedStoreEvents > 0;
}

export interface BusinessKindEntry {
  kind: BusinessKind;
  raw?: string;
}

/**
 * Workspace-scoped cache for the resolved business kind.
 * The kind belongs to one workspace (scope = tenant id): reading
 * it under a different scope is a miss, never the previous
 * workspace's kind. invalidate() is called on every identity
 * change (workspace switch, logout, login) and notifies mounted
 * hooks so they refetch instead of keeping stale gating until a
 * hard reload. generation() lets an in-flight fetch detect that
 * it was superseded and drop its result.
 */
export function createBusinessKindCache() {
  let entry: { scope: string | null; value: BusinessKindEntry } | null = null;
  let generation = 0;
  const listeners = new Set<() => void>();
  return {
    get(scope: string | null): BusinessKindEntry | null {
      return entry && entry.scope === scope ? entry.value : null;
    },
    set(scope: string | null, value: BusinessKindEntry): void {
      entry = { scope, value };
    },
    invalidate(): void {
      entry = null;
      generation++;
      listeners.forEach((fn) => fn());
    },
    subscribe(fn: () => void): () => void {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    generation(): number {
      return generation;
    },
  };
}

export type BusinessKindCache = ReturnType<typeof createBusinessKindCache>;

/**
 * Funnel step as a whole percent of the first step. Recorded
 * steps (leads/bookings/sales) and chat opens can legitimately
 * exceed page-view sessions (manual leads, chat-only visitors,
 * page-view loss) — that shape has no honest percent of visits,
 * so it refuses (null, count shown alone) instead of capping at
 * a fabricated 100% (dash2053: 15 bought on 10 visits read as
 * every visitor buying), the same refusal the backend stage
 * percents, source shares and proactive rates already apply.
 * Returns null when there is no base to divide by.
 */
export function funnelPercent(value: number, base: number): number | null {
  if (!Number.isFinite(value) || !Number.isFinite(base) || base <= 0) return null;
  if (value < 0 || value > base) return null;
  return Math.round((value / base) * 100);
}

/**
 * Whether the visitor funnel shows its "Bought" row. A store always
 * shows it; an unknown kind only when a sale/order was actually
 * recorded; a known booking/saas kind never — a clinic or SaaS owner
 * seeing "Bought (sale recorded) 0" is the store signal leaking
 * across types, symmetric with the booking row. The API also omits
 * the purchase stage for booking/saas workspaces server-side.
 */
export function shouldShowBoughtRow(kind: BusinessKind, recordedPurchases: number): boolean {
  if (kind === 'store') return true;
  return kind === 'unknown' && recordedPurchases > 0;
}

/** Plain owner words for a visitor at purchase_intent, per kind. */
export function readyToActLabel(kind: BusinessKind): string {
  if (kind === 'booking') return 'Ready to book';
  if (kind === 'saas') return 'Ready to start';
  return 'Ready to buy';
}

/** Plain owner words for a chat that reached the converted
 *  ("customer") stage, per kind. A clinic owner reads "Booked with
 *  you" and a SaaS owner "Signed up" — never store wording.
 *  Store/unknown keep the legacy customer wording. */
export function customerStageLabel(kind: BusinessKind): string {
  if (kind === 'booking') return 'Booked with you';
  if (kind === 'saas') return 'Signed up';
  return 'Became a customer';
}

/** Short form of customerStageLabel for stage chips/timelines. */
export function customerStageShortLabel(kind: BusinessKind): string {
  if (kind === 'booking') return 'Booked';
  if (kind === 'saas') return 'Signed up';
  return 'Customer';
}

/** Onboarding Step 9 "at a glance" audience label, per kind. The
 *  snapshot value already reads "Visitors evaluating ..." for every
 *  kind, so a clinic/SaaS/unknown owner saw that under an "Ideal
 *  customer" heading. Unknown during onboarding has no recorded
 *  signal to rescue from, so it gets neutral visitor wording. */
export function idealAudienceLabel(kind: BusinessKind): string {
  return kind === 'store' ? 'Ideal customer' : 'Ideal visitor';
}

/** Plain owner words for the customers page, per kind. Unknown kind
 *  with recorded bookings (bookingVisible) names them, so the nav
 *  label/badge match the booking panel the owner will find there. */
export function customersLabel(kind: BusinessKind, bookingVisible = false): string {
  if (kind === 'store') return 'Customers & sign-ups';
  if (kind === 'saas') return 'Leads & demo requests';
  if (kind === 'booking') return 'Leads & bookings';
  return bookingVisible ? 'Leads & bookings' : 'Customers';
}

/** Autopilot ROI money labels, per kind. A clinic/SaaS owner was
 *  asked for "Average sale value" / "Expected sales" — store wording
 *  leaking across types, same class as the bought row. Unknown gets
 *  neutral deal/revenue wording, never a guessed sale. */
export function roiValueLabel(kind: BusinessKind): string {
  if (kind === 'booking') return 'Average booking value';
  if (kind === 'saas') return 'Average subscription value';
  if (kind === 'store') return 'Average sale value';
  return 'Average deal value';
}
export function roiExpectedLabel(kind: BusinessKind): string {
  if (kind === 'booking') return 'Expected bookings (estimate)';
  if (kind === 'saas') return 'Expected subscriptions (estimate)';
  if (kind === 'store') return 'Expected sales (estimate)';
  return 'Expected revenue (estimate)';
}
export function roiCloseRateLabel(kind: BusinessKind): string {
  if (kind === 'booking') return 'Share that become bookings %';
  if (kind === 'saas') return 'Share that become subscriptions %';
  if (kind === 'store') return 'Share that become sales %';
  return 'Share that become deals %';
}

/** Recorded-revenue labels (Analytics headline + Leads record
 *  panel), per kind. "Sales recorded" / "Record a sale" hardcoded
 *  for every kind told a clinic/SaaS owner their booked/subscribed
 *  revenue was store sales — same leak class as the ROI labels.
 *  Unknown gets neutral revenue/deal wording. */
export function recordedRevenueLabel(kind: BusinessKind): string {
  if (kind === 'booking') return 'Booking revenue recorded';
  if (kind === 'saas') return 'Subscription revenue recorded';
  if (kind === 'store') return 'Sales recorded';
  return 'Revenue recorded';
}
export function recordedDealNoun(kind: BusinessKind, count: number): string {
  const one = count === 1;
  if (kind === 'booking') return one ? 'booking' : 'bookings';
  if (kind === 'saas') return one ? 'subscription' : 'subscriptions';
  if (kind === 'store') return one ? 'sale' : 'sales';
  return one ? 'deal' : 'deals';
}
export function recordDealActionLabel(kind: BusinessKind): string {
  if (kind === 'booking') return 'Record booking revenue';
  if (kind === 'saas') return 'Record subscription revenue';
  if (kind === 'store') return 'Record a sale';
  return 'Record revenue';
}

/** Owner words for the booking/demo request queue, per kind. A SaaS
 *  owner asked for demos, not bookings — "Booking requests" on the
 *  inbox/bell/analytics was the clinic wording leaking to SaaS. */
export function bookingRequestsLabel(kind: BusinessKind): string {
  return kind === 'saas' ? 'Demo requests' : 'Booking requests';
}

export function bookingRequestLabel(kind: BusinessKind): string {
  return kind === 'saas' ? 'Demo request' : 'Booking request';
}

/** Owner words for the detected-intent flag, per kind: a clinic
 *  visitor shows booking intent, a SaaS visitor demo intent — never
 *  "buying intent" outside a store. */
export function intentLabel(kind: BusinessKind): string {
  if (kind === 'booking') return 'Booking intent';
  if (kind === 'saas') return 'Demo intent';
  return 'Buying intent';
}

/** Plain owner word for the people who chat, per kind. A clinic or
 *  SaaS owner has visitors/leads, not customers — Home and the bell
 *  hardcoded "customers" while the nav already said Leads. Store and
 *  unknown (recorded-data rescue) keep the legacy customer wording. */
export function peopleNoun(kind: BusinessKind): string {
  return kind === 'booking' || kind === 'saas' ? 'visitors' : 'customers';
}

export function personNoun(kind: BusinessKind): string {
  return kind === 'booking' || kind === 'saas' ? 'visitor' : 'customer';
}

/** Home attention tile for chats waiting on a human, per kind. */
export function waitingPeopleLabel(kind: BusinessKind): string {
  return kind === 'booking' || kind === 'saas'
    ? 'Visitors waiting for you'
    : 'Customers waiting for you';
}

/** Nav badge for chats waiting on a human, per kind. The shell's
 *  "Chats needing you" badge only renders for booking/SaaS (and
 *  unknown rescued by recorded bookings), yet hardcoded
 *  "customers waiting" — clinic/SaaS owners read store wording. */
export function waitingPeopleBadgeText(kind: BusinessKind, count: number): string {
  return `${count} ${personNoun(kind)}${count === 1 ? '' : 's'} waiting for you`;
}

/**
 * Bell truncated-scan disclosure: which older items the bounded
 * lead scan may have missed. Booking/demo requests are named only
 * when that signal is visible for the kind (bookingVisible, the
 * recorded-data rule) — a store owner was told "older booking
 * requests … may not be included" about a signal the bell removes
 * entirely for stores, and a SaaS owner read booking for demo.
 * Follow-ups are scan-bounded for every kind, so they always name.
 */
export function inboxTruncatedOlderPhrase(
  kind: BusinessKind,
  bookingVisible: boolean,
): string {
  return bookingVisible
    ? `older ${bookingRequestsLabel(kind).toLowerCase()} and follow-ups`
    : 'older follow-ups';
}

/**
 * Onboarding wording after Step 2, where the industry (and so the
 * kind) is already known. Steps 4-8 hardcoded SaaS wording for
 * every kind — a store/clinic owner was told the agent takes "demo
 * requests" and the first-chat help said "real buying question"
 * for a clinic. Unknown (Other/Technology) has no recorded data
 * during onboarding to rescue from, so it gets neutral lead
 * wording, never a guessed demo/booking promise.
 */
export function onboardingNextStepPhrase(kind: BusinessKind): string {
  if (kind === 'booking') return 'take booking requests your team confirms';
  if (kind === 'saas') return 'take demo requests your team confirms';
  if (kind === 'store') return 'capture orders and sign-ups';
  return 'capture leads for your team to follow up';
}

/** What Step 5 steers visitors toward, per kind. */
export function onboardingSteerPhrase(kind: BusinessKind): string {
  if (kind === 'booking') return 'services, pricing, and booking requests';
  if (kind === 'saas') return 'products, pricing, and demo requests';
  if (kind === 'store') return 'products, pricing, and offers';
  return 'your offerings, pricing, and next steps';
}

/** First-chat help: the test question the owner should try. */
export function firstChatQuestionPhrase(kind: BusinessKind): string {
  if (kind === 'booking') return 'a real booking question';
  if (kind === 'saas') return 'a real demo question';
  if (kind === 'store') return 'a real buying question';
  return 'a real visitor question';
}

/** Step 8 fallback suggestion chips when no profile questions exist. */
export function firstChatFallbackSuggestions(kind: BusinessKind): string[] {
  if (kind === 'booking') {
    return [
      'What services do you offer?',
      'Can you tell me the pricing?',
      'Can you help me book an appointment?',
      'Where are you located?',
    ];
  }
  if (kind === 'saas') {
    return [
      'What products do you offer?',
      'Which plan is best for my team?',
      'Can you tell me the pricing?',
      'Can you help me book a demo?',
    ];
  }
  if (kind === 'store') {
    return [
      'What products do you offer?',
      'Can you tell me the pricing?',
      'Do you offer shipping?',
      'What is your returns policy?',
    ];
  }
  return [
    'What do you offer?',
    'Can you tell me the pricing?',
    'How do I get started?',
    'How can I contact you?',
  ];
}

/**
 * Knowledge (Business info) + DataSources (Connect your records)
 * wording. Both pages hardcoded store words for every kind —
 * "answer customer questions", "customer-facing records (not
 * orders, customers...)", a products/stock allowlist example and
 * "live records like stock, orders or bookings" (which also
 * offered bookings to a store). These pages carry no recorded
 * signal to rescue an unknown kind from, so unknown gets neutral
 * visitor/records wording, like onboarding.
 */
export function knowledgeQuestionsPhrase(kind: BusinessKind): string {
  return kind === 'store' ? 'customer questions' : 'visitor questions';
}

/** Live records a data source would answer from, per kind. */
export function dataSourceRecordsPhrase(kind: BusinessKind): string {
  if (kind === 'booking') return 'availability or bookings';
  if (kind === 'saas') return 'plans, features or pricing';
  if (kind === 'store') return 'stock or orders';
  return 'prices or availability';
}

/** Allowlist example table for the data-source form, per kind. */
export function dataSourceAllowlistPlaceholder(kind: BusinessKind): string {
  if (kind === 'booking') return 'services: id, name, price, duration';
  if (kind === 'saas') return 'plans: id, name, price, features';
  if (kind === 'store') return 'products: id, name, price, stock';
  return 'records: id, name, price, details';
}

/** What connected details may be quoted to visitors, per kind. */
export function dataSourceQuotedHint(kind: BusinessKind): string {
  if (kind === 'booking') {
    return 'Names, prices and availability you connect here may be quoted to visitors on your website, so only connect visitor-facing records (not appointments, visitor details or internal costs).';
  }
  if (kind === 'saas') {
    return 'Names, prices and plan details you connect here may be quoted to visitors on your website, so only connect visitor-facing records (not accounts, user details or internal costs).';
  }
  if (kind === 'store') {
    return 'Names, prices and stock you connect here may be quoted to visitors on your website, so only connect customer-facing records (not orders, customers or internal costs).';
  }
  return 'Names and prices you connect here may be quoted to visitors on your website, so only connect visitor-facing records (not private records, people\u2019s details or internal costs).';
}

/** Party size is a restaurant signal. The column shows only when a
 *  party size was actually recorded, so clinic/SaaS/services owners
 *  never see an always-empty "Party" column (recorded-data rule,
 *  same as the funnel rows). */
export function shouldShowPartyColumn(
  bookings: Array<{ partySize?: number | null }>,
): boolean {
  return bookings.some((b) => typeof b.partySize === 'number' && b.partySize > 0);
}

/** The honest no-order-feed disclosure must travel with the Bought
 *  row wherever it shows — including the unknown-kind recorded-sale
 *  rescue, where store rows (and previously the note) stay hidden. */
export function shouldShowBoughtNote(kind: BusinessKind, recordedPurchases: number): boolean {
  return shouldShowBoughtRow(kind, recordedPurchases);
}

/**
 * Owner (platform) per-business visitor funnel rows, at parity with
 * the tenant VisitorInsights funnel over the same summary payload:
 * product/add/checkout use the sequential milestone counts (after
 * a visit; quick-add/buy-now skips count) when the summary carries
 * them, the cart-view row sits between add and
 * checkout, and a known store keeps its commerce rows visible at
 * zero. The summary API already gates server-side (booking/SaaS get
 * no commerce stages, no purchase stage, orderFeed=null; a store
 * gets no booking stage) — the kind checks here are defence in
 * depth so a stray stage can never leak a signal across types.
 * Bought shows for a known store even at zero (owner must see the
 * feed is empty, not missing); unknown kind only when a sale/order
 * was recorded — same rule as shouldShowBoughtRow.
 */
export interface OwnerVisitorSummary {
  totalSessions?: number;
  stages?: { type: string; sessions: number }[];
  sequentialFunnel?: { type: string; sessions: number }[];
  engagementFunnel?: { stages: { type: string; count: number }[] };
  orderFeed?: { businessKind: BusinessKind; orders: number } | null;
}

export function ownerVisitorFunnelRows(v: OwnerVisitorSummary): { label: string; value: number }[] {
  const stage = (type: string) => v.stages?.find((s) => s.type === type)?.sessions ?? 0;
  const seq = (type: string) => v.sequentialFunnel?.find((s) => s.type === type)?.sessions;
  const recordedStage = v.engagementFunnel?.stages.find((s) => s.type === 'purchase');
  const recorded = (type: string) =>
    v.engagementFunnel?.stages.find((s) => s.type === type)?.count ?? 0;
  const kind = v.orderFeed?.businessKind;
  // orderFeed=null is the server's known booking/SaaS marker: no
  // commerce or bought signal may render for those types.
  const commerceAllowed = v.orderFeed !== null;
  const commerce = [
    { label: 'Looked at a product', value: seq('product_view') ?? stage('product_view') },
    { label: 'Added to cart', value: seq('add_to_cart') ?? stage('add_to_cart') },
    // cart_view is not a sequential stage (direct-to-checkout must
    // not drop out), so this counts cart-view sessions, as tenant.
    { label: 'Looked at their cart', value: stage('cart_view') },
    { label: 'Reached checkout', value: seq('checkout_view') ?? stage('checkout_view') },
  ].filter((r) => commerceAllowed && (kind === 'store' || r.value > 0));
  const rows = [
    { label: 'Visited', value: stage('page_view') || v.totalSessions || 0, keep: true },
    // A known store's commerce rows stay visible at zero (tenant
    // parity); every other row shows only when recorded.
    ...commerce.map((r) => ({ ...r, keep: kind === 'store' })),
    { label: 'Opened chat', value: stage('widget_open'), keep: false },
    { label: 'Sent a message', value: stage('message_sent'), keep: false },
    { label: 'Left their details', value: recorded('lead'), keep: false },
    // A known store never gains a booking signal.
    ...(kind === 'store'
      ? []
      : [{ label: 'Booking/demo requests', value: recorded('booking'), keep: false }]),
  ].filter((r) => r.keep || r.value > 0)
    .map(({ label, value }) => ({ label, value }));
  if (commerceAllowed && recordedStage
    && (kind === 'store' || recordedStage.count > 0)) {
    rows.push({
      label: (v.orderFeed?.orders ?? 0) > 0 ? 'Bought (orders reported)' : 'Bought (sale recorded)',
      value: recordedStage.count,
    });
  }
  return rows;
}
