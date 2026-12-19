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
 * Explicit kind for every onboarding industry
 * (onboarding-context.ts INDUSTRIES). This map is the source of
 * truth — regex guessing classified Healthcare / Hospitality /
 * Legal / Technology / Finance as `unknown` (their booking/demo
 * funnel row never showed) and "Beauty" as a store (a salon got
 * cart rows). "Other" is honestly unknown.
 * Keys are normalized: lowercase, single spaces.
 */
export const INDUSTRY_KIND: Record<string, BusinessKind> = {
  'pet': 'store',
  // A beauty business on BurFlow books appointments (salon/spa);
  // beauty *products* sold online pick E-commerce / say so in
  // free text, which the fallback below still classifies as store.
  'beauty': 'booking',
  'home & living': 'store',
  'saas': 'saas',
  'restaurant': 'booking',
  'healthcare': 'booking',
  'real estate': 'booking',
  'education': 'booking',
  'services': 'booking',
  'e-commerce': 'store',
  'ecommerce': 'store',
  // Technology firms sell software / demos / consultations;
  // the demo row (saas) is the honest funnel step for them.
  'technology': 'saas',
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
const BOOKING_PHRASE = /salon|spa\b|clinic|dent|hospital|medical|healthcare|health care|grooming|veterinar|\bvet\b|home services?|beauty (salon|spa|studio|services?)|law firm|legal|attorney|hotel|hospitality|finance|financial|insurance|mortgage/;
const SAAS_FALLBACK = /technology|\btech\b|agency/;
const STORE_FALLBACK = /e-?commerce|retail|\bstore\b|\bshop\b|fashion|grocery|home (&|and) living|home goods|furniture|beauty products?|cosmetics|skincare products?|\bpet\b/;
const BOOKING_FALLBACK = /restaurant|cafe|consult|services?|education|school|real ?estate|fitness|\bgym\b|\blaw\b|travel|repair|booking|appointment/;

export function classifyBusinessType(raw?: string | null): BusinessKind {
  if (!raw) return 'unknown';
  const t = normalize(raw);
  if (!t) return 'unknown';
  const mapped = INDUSTRY_KIND[t];
  if (mapped) return mapped;
  if (SAAS_EXPLICIT.test(t)) return 'saas';
  if (BOOKING_PHRASE.test(t)) return 'booking';
  if (SAAS_FALLBACK.test(t)) return 'saas';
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
 * Funnel step as a whole percent of the first step, capped at
 * 100. Recorded steps (leads/bookings/sales) and chat opens can
 * legitimately exceed page-view sessions (manual leads, chat-only
 * visitors, page-view loss); showing "150%" reads as a bug, and
 * the backend already refuses >100% for its own stage percents.
 * Returns null when there is no base to divide by.
 */
export function funnelPercent(value: number, base: number): number | null {
  if (!Number.isFinite(value) || !Number.isFinite(base) || base <= 0) return null;
  return Math.min(100, Math.max(0, Math.round((value / base) * 100)));
}

/** Plain owner words for the customers page, per kind. */
export function customersLabel(kind: BusinessKind): string {
  if (kind === 'store') return 'Customers & sign-ups';
  if (kind === 'saas') return 'Leads & demo requests';
  if (kind === 'booking') return 'Leads & bookings';
  return 'Customers';
}
