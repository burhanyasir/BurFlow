// Typed-plan renderer — Phase 3 slice A (2027-01-01).
//
// Deterministic renderer of the strangler migration (spec:
// goals/burflow-customer-ready-upgrade/hidden_files/
// phase0-freeze-typed-spec-2027-01-01.md §3.5 + Phase 3).
// Templates per SubResult kind, `en` + `roman-urdu` first; any
// other locale falls back to the `en` template (never an LLM
// translation of facts).
//
// Grounding by construction:
// - Money and dates are formatted ONLY from claim-ledger entries
//   (executor output). A money value with no matching ledger
//   claim in the segment throws, and the whole reply is replaced
//   by the deterministic handoff template (§3.5) — a reply is
//   grounded or it does not ship. Sentence-stripping repair is
//   banned here exactly as the spec bans it.
// - ONE canonical verifier (Phase 3 integrate): post-render
//   verification is typed-verifier.ts verifyRenderedReply —
//   binding-aware (subrequest/record/declared claimIds), links
//   included. This module carries no second verifier; the
//   weaker slice-A verifyRenderedClaims was deleted so the two
//   can never disagree about what may ship.
// - Cards/CTAs come only from bound records carried in the
//   SubResults (title / imageUrl / buyUrl / option price), so
//   text and card cannot disagree.
// - Every SubResult renders exactly one segment, in order, plus
//   one basket segment when the executor produced a basket
//   aggregate: zero dropped subrequests. Capability, decline,
//   clarify and unresolved results render honestly — never
//   "temporarily unavailable", never a canned decline for an
//   in-scope ask.
// - Plan features render only on a listing/features segment,
//   where the executor ledgers each feature statement; the
//   plan-pricing segment still does not print features /
//   seatsIncluded / perSeat (not ledgered there).
//
// Freeze rules honoured: pure module, chat/answer path untouched,
// nothing imports this yet, BURFLOW_TYPED_PLAN_MODE defaults off,
// checkout/Whop/WagBreeze untouched.

import { formatCatalogueCents } from './catalogue';
import type {
  AttributeResult, BasketResult, BookingResult, Claim,
  ExecutorOutput, ListingResult, NonAnswerResult,
  PlanPricingResult, PolicyResult, PriceResult, QuoteResult,
  SubResult,
} from './typed-executor';
import type { CapabilityResponseFacet } from './typed-plan';
import {
  handoffText, verifyRenderedReply, type VerifierIncident,
} from './typed-verifier';

// ─── Public types ────────────────────────────────────────────────

export type RendererLocale = 'en' | 'roman-urdu';

export interface RenderCard {
  recordId: string;
  title: string;
  imageUrl: string | null;
  buyUrl: string | null;
  /** Formatted from a ledger money claim; null when unpriced. */
  priceText: string | null;
}

export interface RenderCta {
  kind: 'buy' | 'contact';
  label: string;
  url: string;
  recordId: string | null;
}

export interface RenderSegment {
  subrequestId: string;
  /** SubResult kind, 'basket-total' | 'basket-partial', or
   *  'capability-decline' when a capability facet overrode it. */
  kind: string;
  text: string;
  /** Record this segment is about (null for basket / plan
   *  ladder / non-answers); verifier binding input. */
  recordId: string | null;
  claimIds: string[];
  /** CTA urls rendered with the segment; each must resolve to
   *  a ledger link claim (executor ledgers buyUrl/contact). */
  links: string[];
  cards: RenderCard[];
  ctas: RenderCta[];
}
// RenderSegment is structurally the canonical verifier's
// RenderedSegment (subrequestId/text/recordId/claimIds/links),
// so renderer output feeds verifyRenderedReply directly.

export interface RenderedReply {
  text: string;
  segments: RenderSegment[];
  /** Union of segment claimIds, in render order. */
  claimIds: string[];
  cards: RenderCard[];
  ctas: RenderCta[];
  locale: RendererLocale;
  /** True when the requested language has no template yet and
   *  the `en` template was used (spec §3.5 fallback). */
  localeFallback: boolean;
  /** Claim-ledger verifier outcome (§3.5). */
  verification: ClaimVerification;
}

export interface ClaimVerification {
  ok: boolean;
  /** Offending claims from the canonical verifier, kind:text. */
  violations: string[];
  /** Canonical verifier incident when ok is false (log it). */
  incident: VerifierIncident | null;
}

export interface RenderOptions {
  /** Plan language tag: 'en' | 'roman-urdu' | anything else. */
  language?: string | null;
  /**
   * Capability-disallowed subrequests from plan validation
   * (§3.3.4). A listed subrequest renders the deterministic
   * capability response instead of its executor result (still
   * exactly one segment, no cards/CTAs, no claims) — this is
   * how a dentist asked for shipping, or a store asked for an
   * appointment, gets an honest capability answer and never a
   * leaked cross-vertical flow.
   */
  capabilityResponses?: readonly CapabilityResponseFacet[];
}

// ─── Locale ──────────────────────────────────────────────────────

function resolveLocale(language: string | null | undefined): {
  locale: RendererLocale; fallback: boolean;
} {
  const tag = (language ?? 'en').trim().toLowerCase().replace(/_/g, '-');
  if (tag === 'roman-urdu' || tag === 'ur-roman' || tag === 'romanurdu') {
    return { locale: 'roman-urdu', fallback: false };
  }
  if (tag === 'en' || tag.startsWith('en-')) {
    return { locale: 'en', fallback: false };
  }
  return { locale: 'en', fallback: true };
}

// ─── Ledger-bound formatting ─────────────────────────────────────
// The ONLY ways a number/date reaches text. Each looks the value
// up in the segment's ledger claims; absent ⇒ throw ⇒ whole
// reply becomes the handoff template. The renderer invents no
// price, total, date or link.

class UngroundedClaimError extends Error {}

interface LedgerView {
  byId: Map<string, Claim>;
}

function segmentClaims(view: LedgerView, claimIds: string[]): Claim[] {
  return claimIds
    .map((id) => view.byId.get(id))
    .filter((c): c is Claim => c !== undefined);
}

/** Format money that must exist as a ledger claim in this segment. */
function money(
  view: LedgerView, claimIds: string[], currency: string, cents: number,
): string {
  const found = segmentClaims(view, claimIds).some(
    (c) => c.priceCents === cents && c.currency === currency,
  );
  if (!found) {
    throw new UngroundedClaimError(
      `money ${currency} ${cents} not in segment ledger`,
    );
  }
  return formatCatalogueCents(currency, cents);
}

/**
 * Format a derived part subtotal (count × unit price). Allowed
 * only when the segment ledger carries a total claim whose
 * operands include exactly this count × price in this currency.
 */
function derivedMoney(
  view: LedgerView, claimIds: string[],
  currency: string, count: number, priceCentsEach: number,
): string {
  const subtotal = count * priceCentsEach;
  const found = segmentClaims(view, claimIds).some(
    (c) => (c.operands ?? []).some(
      (o) => o.count === count
        && o.priceCentsEach === priceCentsEach
        && o.currency === currency,
    ),
  );
  if (!found) {
    throw new UngroundedClaimError(
      `derived money ${count}x${currency} ${priceCentsEach} not in ledger operands`,
    );
  }
  return formatCatalogueCents(currency, subtotal);
}

/** Format an ISO instant that must exist as a ledger date claim. */
function ledgerDate(
  view: LedgerView, claimIds: string[], iso: string,
  timezone: string | null, locale: RendererLocale,
): string {
  const found = segmentClaims(view, claimIds).some(
    (c) => c.value === iso,
  );
  if (!found) {
    throw new UngroundedClaimError(`date ${iso} not in segment ledger`);
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    throw new UngroundedClaimError(`date ${iso} unparseable`);
  }
  try {
    return new Intl.DateTimeFormat(
      locale === 'roman-urdu' ? 'en-GB' : 'en-GB',
      {
        day: 'numeric', month: 'short', year: 'numeric',
        ...(timezone ? { timeZone: timezone } : {}),
      },
    ).format(date);
  } catch {
    // Bad timezone string in a record: render the UTC date rather
    // than failing the whole reply over a formatting detail.
    return new Intl.DateTimeFormat('en-GB', {
      day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
    }).format(date);
  }
}

// ─── Templates ───────────────────────────────────────────────────

type T = Record<string, string>;

const STRINGS: Record<RendererLocale, T> = {
  en: {
    orderHere: 'Order here',
    total: 'total',
    coversExtra: 'That covers {units} units — {extra} extra than the {qty} you asked for.',
    was: 'was',
    outOfStock: 'out of stock',
    from: 'from',
    perHour: '/hour',
    perSession: '/session',
    monthly: '/month',
    annual: '/year',
    oneTime: 'one-time',
    annualSaving: 'Annual billing saves {amount} a year.',
    trialDays: '{days}-day trial listed.',
    basketTotal: 'Basket total: {amount} (products only, shipping not included).',
    basketPartial: 'I could not price every item, so there is no basket total yet. Still unpriced: {titles}.',
    basketMixed: 'The items are priced in different currencies, so I cannot give one basket total.',
    freeShipping: 'Free shipping{scope}.',
    shippingCost: 'Shipping is {amount}{scope}.',
    shippingNotListed: 'The shipping cost is not listed.',
    dispatch: 'Dispatch takes {range} business days.',
    delivery: 'Delivery takes {range} days.',
    returnsWindow: 'Returns are accepted within {days} days.',
    exchangeWindow: 'Exchanges are accepted within {days} days.',
    saleOn: '{name} is on.',
    saleEnds: 'It ends on {date}.',
    saleStarts: 'It starts on {date}.',
    saleNoEnd: 'No end date is listed for this sale.',
    hours: 'Opening hours: {hours}.',
    contact: 'Contact: {contact}.',
    policyNotStated: 'That detail is not listed.',
    clarifyWhich: 'Which one do you mean — {titles}?',
    clarifyQuantity: 'How many would you like?',
    clarifyGeneric: 'Could you tell me a bit more so I give you the right answer?',
    negatedAck: 'Understood — I will not include that one. What would you like instead?',
    clarifyConflict: 'I found conflicting listed prices for {title}, so I will not quote a number until the team confirms the correct one.',
    clarifyConflictGeneric: 'I found conflicting listed information, so I will not quote a number until the team confirms the correct one.',
    handoff: 'I cannot confirm that from the listed information. Leave your contact details and the team will follow up.',
    handoffSpan: 'I cannot confirm “{span}” from the listed information. Leave your contact details and the team will follow up.',
    declineOos: 'I can\'t help with that here — I don\'t have access to other businesses\' or customers\' private information. Ask me about what is listed here and I will help.',
    notListed: 'That is not listed here.',
    notListedTitle: '{title} is listed, but that detail is not.',
    availabilityNotListed: 'I don\'t have that option listed here, so I cannot confirm it from the listed information — the team can confirm.',
    capability: 'That is not something this business offers.',
    capabilityShipping: 'Shipping is not something this business offers.',
    capabilityBooking: 'Bookings or appointments are not something this business offers.',
    capabilityPlans: 'Subscription plans or trials are not something this business offers.',
    capabilitySizing: 'Sizing help is not something this business offers.',
    capabilityReturns: 'Returns are not something this business offers.',
    capabilityStarters: 'I can help with: {starters}.',
    capabilityListed: 'I can help with what is listed here instead.',
    bookingRequest: 'I can take {kind} request here. Please share your {fields}, and leave it with the team to confirm — it is not confirmed yet.',
    registrationNotListed: 'We don\'t have an {label} listed here, so I cannot confirm a registration number.',
    sizingNotListed: 'Size details are not listed here, so I cannot confirm a size from the listed information. Please share the body measurement in cm (for example chest measurement) so the team can confirm the right size.',
    trialNotListedFreePlan: 'No trial is listed; the {title} plan is {price}{period}.',
    trialNotListed: 'No trial is listed here.',
    listingPartial: 'Some listed items could not be confirmed here, so this list may be incomplete — the team can confirm the full list.',
    priceNotListed: 'price not listed',
    freePrice: 'free',
    cheapestListed: 'Cheapest listed:',
    mostExpensiveListed: 'Most expensive listed:',
    shippingDestinationNotListed: 'Shipping to {destination} is not listed here.',
    planIncludes: 'Includes: {features}.',
    includesNotListed: 'What it includes is not listed.',
    budgetNoneUnder: 'Nothing listed under {amount}.',
    budgetNoneWithin: 'Nothing listed within {amount}.',
    attributeStated: 'For the {title}, the listing says: “{statement}”',
    attributeNotStated: 'The {title} listing doesn\'t say whether it\'s {labels}, so I can\'t confirm that from the listed information.',
  },
  'roman-urdu': {
    orderHere: 'Yahan se order karein',
    total: 'total',
    coversExtra: 'Is se {units} units mil jayenge — aap ke {qty} se {extra} zyada.',
    was: 'pehle',
    outOfStock: 'stock mein nahi hai',
    from: 'se shuru',
    perHour: '/ghanta',
    perSession: '/session',
    monthly: '/mahina',
    annual: '/saal',
    oneTime: 'ek dafa',
    annualSaving: 'Saalana billing par saal ke {amount} bach jate hain.',
    trialDays: '{days}-day trial listed hai.',
    basketTotal: 'Basket total: {amount} (sirf products, shipping shamil nahi).',
    basketPartial: 'Har cheez ki qeemat nahi mil saki, is liye basket total abhi nahi de sakta. Qeemat baqi hai: {titles}.',
    basketMixed: 'Cheezon ki qeematein mukhtalif currencies mein hain, is liye ek basket total nahi de sakta.',
    // Roman Urdu commerce register: 'free shipping' is the loan
    // phrase visitors themselves use ('shipping free hai kya').
    freeShipping: 'Free shipping hai{scope} — bilkul muft.',
    shippingCost: 'Shipping {amount} hai{scope}.',
    shippingNotListed: 'Shipping ki qeemat listed nahi hai.',
    dispatch: 'Dispatch mein {range} business days lagte hain.',
    delivery: 'Delivery mein {range} days lagte hain.',
    returnsWindow: 'Returns {days} days ke andar qabool hain.',
    exchangeWindow: 'Exchange {days} days ke andar qabool hai.',
    saleOn: '{name} chal rahi hai.',
    saleEnds: 'Yeh {date} ko khatam hogi.',
    saleStarts: 'Yeh {date} se shuru hogi.',
    saleNoEnd: 'Is sale ki koi end date listed nahi hai.',
    hours: 'Opening hours: {hours}.',
    contact: 'Rabta: {contact}.',
    policyNotStated: 'Yeh tafseel listed nahi hai.',
    clarifyWhich: 'Aap kis ki baat kar rahe hain — {titles}?',
    clarifyQuantity: 'Kitni tadaad chahiye?',
    clarifyGeneric: 'Thori aur tafseel bata dein taake sahi jawab de sakoon?',
    negatedAck: 'Theek hai — woh shamil nahi karunga. Us ke bajaye kya chahiye?',
    clarifyConflict: '{title} ki listed qeematein aapas mein mukhtalif hain, is liye team ke confirm karne tak number nahi bata sakta.',
    clarifyConflictGeneric: 'Listed maloomat mein ikhtilaf hai, is liye team ke confirm karne tak number nahi bata sakta.',
    handoff: 'Listed maloomat se yeh confirm nahi kar sakta. Apna rabta number chhor dein, team follow up kar legi.',
    handoffSpan: '“{span}” listed maloomat se confirm nahi kar sakta. Apna rabta number chhor dein, team follow up kar legi.',
    declineOos: 'Is mein yahan madad nahi kar sakta — doosre businesses ya customers ki private maloomat tak meri rasai nahi hai. Jo yahan listed hai us ke baare mein poochein, madad kar dunga.',
    notListed: 'Yeh yahan listed nahi hai.',
    notListedTitle: '{title} listed hai, lekin yeh tafseel listed nahi hai.',
    availabilityNotListed: 'Yeh option yahan listed nahi hai, is liye listed maloomat se confirm nahi kar sakta — team confirm kar degi.',
    capability: 'Yeh is business ki offer nahi hai.',
    capabilityShipping: 'Shipping is business ki offer nahi hai.',
    capabilityBooking: 'Booking ya appointment is business ki offer nahi hai.',
    capabilityPlans: 'Subscription plans ya trial is business ki offer nahi hai.',
    capabilitySizing: 'Sizing ki madad is business ki offer nahi hai.',
    capabilityReturns: 'Returns is business ki offer nahi hai.',
    capabilityStarters: 'Mein in mein madad kar sakta hoon: {starters}.',
    capabilityListed: 'Jo yahan listed hai us mein madad kar sakta hoon.',
    bookingRequest: 'Mein yahan {kind} request le sakta hoon. Apni {fields} bata dein, aur team to confirm kar legi — abhi confirmed nahi hai.',
    registrationNotListed: 'Hamare paas yahan {label} listed nahi hai, is liye registration number confirm nahi kar sakta.',
    sizingNotListed: 'Size ki tafseel yahan listed nahi hai, is liye size confirm nahi kar sakta. Body measurement cm mein bata dein (masalan chest measurement) taake team sahi size confirm kar sake.',
    trialNotListedFreePlan: 'Trial listed nahi hai; {title} plan {price}{period} hai.',
    trialNotListed: 'Trial yahan listed nahi hai.',
    listingPartial: 'Kuch listed cheezein yahan confirm nahi ho sakin, is liye ye list mukammal nahi ho sakti — team poori list confirm kar degi.',
    priceNotListed: 'qeemat listed nahi hai',
    freePrice: 'muft',
    cheapestListed: 'Sab se sasta listed:',
    mostExpensiveListed: 'Sab se mehnga listed:',
    shippingDestinationNotListed: '{destination} tak shipping yahan listed nahi hai.',
    planIncludes: 'Shamil hai: {features}.',
    includesNotListed: 'Is mein kya shamil hai, yeh listed nahi hai.',
    budgetNoneUnder: '{amount} se kam mein kuch listed nahi hai.',
    budgetNoneWithin: '{amount} ke andar kuch listed nahi hai.',
    attributeStated: '{title} ki listing mein likha hai: “{statement}”',
    attributeNotStated: '{title} ki listing mein yeh nahi likha ke yeh {labels} hai ya nahi, is liye listed maloomat se confirm nahi kar sakta.',
  },
};

function fill(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, key) => String(vars[key] ?? ''));
}

function formLabel(form: string, locale: RendererLocale): string {
  if (form === 'single') return locale === 'roman-urdu' ? 'single' : 'single';
  const pack = /^pack(\d+)$/.exec(form);
  if (pack) return `${pack[1]}-pack`;
  return form;
}

function rangeText(range: [number, number]): string {
  return range[0] === range[1] ? `${range[0]}` : `${range[0]}–${range[1]}`;
}

// ─── Segment renderers ───────────────────────────────────────────

interface Ctx {
  view: LedgerView;
  locale: RendererLocale;
  t: T;
}

function buyCta(ctx: Ctx, result: QuoteResult | PriceResult): RenderCta[] {
  if (!result.buyUrl) return [];
  return [{
    kind: 'buy', label: ctx.t.orderHere,
    url: result.buyUrl, recordId: result.recordId,
  }];
}

function renderQuote(ctx: Ctx, result: QuoteResult): RenderSegment {
  const lines: string[] = [];
  const partTexts = result.parts.map((part) => {
    const each = money(
      ctx.view, result.claimIds, result.currency, part.priceCentsEach,
    );
    const label = formLabel(part.form, ctx.locale)
      + (part.variant ? ` (${part.variant})` : '');
    if (part.count === 1) return `${label} ${each}`;
    const subtotal = derivedMoney(
      ctx.view, result.claimIds, result.currency,
      part.count, part.priceCentsEach,
    );
    return `${part.count} × ${label} ${each} = ${subtotal}`;
  });
  const total = money(
    ctx.view, result.claimIds, result.currency, result.totalCents,
  );
  const variant = result.variant ? ` (${result.variant})` : '';
  lines.push(
    `${result.title}${variant}: ${partTexts.join(' + ')}`
    + ` — ${ctx.t.total} ${total}.`,
  );
  if (!result.exact && result.surplusUnits > 0) {
    lines.push(fill(ctx.t.coversExtra, {
      units: result.unitsDelivered,
      extra: result.surplusUnits,
      qty: result.requestedQuantity,
    }));
  }
  if (result.buyUrl) lines.push(`${ctx.t.orderHere}: ${result.buyUrl}`);
  const ctas = buyCta(ctx, result);
  return {
    subrequestId: result.subrequestId, kind: result.kind,
    text: lines.join('\n'), recordId: result.recordId,
    claimIds: [...result.claimIds],
    links: ctas.map((c) => c.url),
    cards: [{
      recordId: result.recordId, title: result.title,
      imageUrl: result.imageUrl, buyUrl: result.buyUrl,
      priceText: total,
    }],
    ctas,
  };
}

function renderPrice(ctx: Ctx, result: PriceResult): RenderSegment {
  const lines = result.options.map((option) => {
    const price = money(
      ctx.view, result.claimIds, option.currency, option.priceCents,
    );
    const basis = option.priceBasis === 'from'
      ? `${ctx.t.from} ${price}`
      : option.priceBasis === 'per-hour'
        ? `${price}${ctx.t.perHour}`
        : option.priceBasis === 'per-session'
          ? `${price}${ctx.t.perSession}`
          : price;
    const label = formLabel(option.label, ctx.locale)
      + (option.variant ? ` (${option.variant})` : '');
    let line = `${result.title} — ${label}: ${basis}`;
    if (option.compareAtCents !== null) {
      const was = money(
        ctx.view, result.claimIds, option.currency, option.compareAtCents,
      );
      line += ` (${ctx.t.was} ${was})`;
    }
    if (option.availability === 'out-of-stock') {
      line += ` — ${ctx.t.outOfStock}`;
    }
    return `${line}.`;
  });
  if (result.buyUrl) lines.push(`${ctx.t.orderHere}: ${result.buyUrl}`);
  const first = result.options[0];
  const ctas = buyCta(ctx, result);
  return {
    subrequestId: result.subrequestId, kind: result.kind,
    text: lines.join('\n'), recordId: result.recordId,
    claimIds: [...result.claimIds],
    links: ctas.map((c) => c.url),
    cards: [{
      recordId: result.recordId, title: result.title,
      imageUrl: result.imageUrl, buyUrl: result.buyUrl,
      priceText: first
        ? money(ctx.view, result.claimIds, first.currency, first.priceCents)
        : null,
    }],
    ctas,
  };
}

function renderPolicy(ctx: Ctx, result: PolicyResult): RenderSegment {
  const slots = result.slots;
  const lines: string[] = [];
  const ctas: RenderCta[] = [];
  const scope = typeof slots.shippingScope === 'string'
    ? ` (${slots.shippingScope})` : '';

  // Destination outside the listed scope first, so the
  // scope-qualified line below can never be read as covering
  // the asked destination ("free shipping there?").
  if (result.destinationNotListed) {
    lines.push(fill(ctx.t.shippingDestinationNotListed, {
      destination: result.destinationNotListed,
    }));
  }
  if (slots.freeShipping === true) {
    // EN template reads "Free shipping Australia-wide." (scope
    // bare); RU reads "Shipping muft hai (Australia-wide)."
    const freeScope = ctx.locale === 'en'
      ? (typeof slots.shippingScope === 'string'
        ? ` ${slots.shippingScope}` : '')
      : scope;
    lines.push(fill(ctx.t.freeShipping, { scope: freeScope }));
  } else if (typeof slots.shippingCents === 'number'
    && typeof slots.currency === 'string') {
    lines.push(fill(ctx.t.shippingCost, {
      amount: money(ctx.view, result.claimIds, slots.currency, slots.shippingCents),
      scope,
    }));
  } else if (result.topic === 'shipping') {
    lines.push(ctx.t.shippingNotListed);
  }
  if (Array.isArray(slots.dispatchDays)) {
    lines.push(fill(ctx.t.dispatch, {
      range: rangeText(slots.dispatchDays as [number, number]),
    }));
  }
  if (Array.isArray(slots.deliveryDays)) {
    lines.push(fill(ctx.t.delivery, {
      range: rangeText(slots.deliveryDays as [number, number]),
    }));
  }
  if (typeof slots.returnWindowDays === 'number') {
    lines.push(fill(ctx.t.returnsWindow, { days: slots.returnWindowDays }));
  } else if (result.topic === 'returns') {
    lines.push(ctx.t.policyNotStated);
  }
  if (typeof slots.exchangeWindowDays === 'number') {
    lines.push(fill(ctx.t.exchangeWindow, { days: slots.exchangeWindowDays }));
  } else if (result.topic === 'exchange') {
    lines.push(ctx.t.policyNotStated);
  }

  const sale = slots.sale as {
    name?: string | null; startsAt?: string | null;
    endsAt?: string | null; timezone?: string | null;
  } | undefined;
  if (sale) {
    if (sale.name) lines.push(fill(ctx.t.saleOn, { name: sale.name }));
    if (sale.startsAt) {
      lines.push(fill(ctx.t.saleStarts, {
        date: ledgerDate(
          ctx.view, result.claimIds, sale.startsAt,
          sale.timezone ?? null, ctx.locale,
        ),
      }));
    }
    if (sale.endsAt) {
      lines.push(fill(ctx.t.saleEnds, {
        date: ledgerDate(
          ctx.view, result.claimIds, sale.endsAt,
          sale.timezone ?? null, ctx.locale,
        ),
      }));
    } else if (result.topic === 'sale' || sale.name) {
      // No published end ⇒ say so; never render a deadline (§2.5).
      lines.push(ctx.t.saleNoEnd);
    }
  }

  if (Array.isArray(slots.hours)) {
    const hours = (slots.hours as Array<{
      days: string; open: string; close: string;
    }>).map((h) => `${h.days} ${h.open}–${h.close}`).join(', ');
    if (hours) lines.push(fill(ctx.t.hours, { hours }));
  }

  const contact = slots.contact as {
    email?: string | null; phone?: string | null;
    handle?: string | null; contactPageUrl?: string | null;
  } | undefined;
  if (contact) {
    const parts = [contact.email, contact.phone, contact.handle]
      .filter((v): v is string => Boolean(v));
    if (parts.length) {
      lines.push(fill(ctx.t.contact, { contact: parts.join(', ') }));
    }
    if (contact.contactPageUrl) {
      ctas.push({
        kind: 'contact', label: ctx.t.contact.split(':')[0],
        url: contact.contactPageUrl, recordId: result.recordId,
      });
      lines.push(contact.contactPageUrl);
    }
  }

  if (Array.isArray(slots.conditions)) {
    for (const condition of slots.conditions as string[]) {
      if (condition.trim()) lines.push(condition.trim());
    }
  }

  // Whole-or-decline: slots rendered above are the whole listed
  // policy. The verbatim statement is rendered only when no slot
  // produced a line (statement-only record); its numbers still
  // face the claim-ledger verifier like everything else.
  if (!lines.length && result.statement.trim()) {
    lines.push(result.statement.trim());
  }
  if (!lines.length) lines.push(ctx.t.policyNotStated);

  return {
    subrequestId: result.subrequestId, kind: result.kind,
    text: lines.join('\n'), recordId: result.recordId,
    claimIds: [...result.claimIds],
    links: ctas.map((c) => c.url),
    cards: [], ctas,
  };
}

/** Plan-ladder money: whole-dollar USD renders as $29 (canonical
 *  plan copy), everything else keeps the exact ledger format.
 *  Still ledger-checked via money() first — format only. */
function planMoney(
  ctx: Ctx, claimIds: string[], currency: string, cents: number,
): string {
  const exact = money(ctx.view, claimIds, currency, cents);
  return currency === 'USD' && cents % 100 === 0
    ? `$${cents / 100}` : exact;
}

function renderPlanPricing(
  ctx: Ctx, result: PlanPricingResult,
): RenderSegment {
  const lines: string[] = [];
  const periodOrder: Record<string, number> = {
    monthly: 0, annual: 1, 'one-time': 2,
  };
  for (const plan of result.plans) {
    const options = [...plan.options].sort(
      (a, b) => (periodOrder[a.period] ?? 3) - (periodOrder[b.period] ?? 3)
        || a.priceCents - b.priceCents,
    );
    const optionTexts = options.map((option) => {
      const price = planMoney(
        ctx, result.claimIds, option.currency, option.priceCents,
      );
      const period = option.period === 'monthly'
        ? ctx.t.monthly
        : option.period === 'annual'
          ? ctx.t.annual
          : ` (${ctx.t.oneTime})`;
      const caveat = option.caveat ? ` (${option.caveat})` : '';
      return `${price}${period}${caveat}`;
    });
    let line = `${plan.title} ${optionTexts.join(', ')}.`;
    if (plan.annualSavingCents !== null && plan.annualSavingCurrency) {
      line += ` ${fill(ctx.t.annualSaving, {
        amount: planMoney(
          ctx, result.claimIds,
          plan.annualSavingCurrency, plan.annualSavingCents,
        ),
      })}`;
    }
    if (plan.trialDays !== null) {
      line += ` ${fill(ctx.t.trialDays, { days: plan.trialDays })}`;
    }
    lines.push(line);
    if (result.includesAsked && plan.features.length) {
      lines.push(`  ${fill(ctx.t.planIncludes, {
        features: plan.features.join(', '),
      })}`);
    }
  }
  if (result.includesAsked
    && !result.plans.some((plan) => plan.features.length)) {
    lines.push(ctx.t.includesNotListed);
  }
  if (result.trialAsked
    && !result.plans.some((plan) => plan.trialDays !== null)) {
    // Trial asked, none listed: say so plainly and point at the
    // free plan when one is listed — never imply a trial exists.
    const freePlan = result.plans.find((plan) =>
      plan.options.some((o) => o.priceCents === 0));
    if (freePlan) {
      const freeOption = freePlan.options.find(
        (o) => o.priceCents === 0)!;
      lines.push(fill(ctx.t.trialNotListedFreePlan, {
        title: freePlan.title,
        price: planMoney(ctx, result.claimIds,
          freeOption.currency, freeOption.priceCents),
        period: freeOption.period === 'monthly'
          ? ctx.t.monthly
          : freeOption.period === 'annual' ? ctx.t.annual : '',
      }));
    } else {
      lines.push(ctx.t.trialNotListed);
    }
  }
  return {
    subrequestId: result.subrequestId, kind: result.kind,
    text: lines.join('\n'), recordId: null,
    claimIds: [...result.claimIds], links: [],
    // No buy URL exists on a plan result — no card/CTA invented.
    cards: [], ctas: [],
  };
}


function renderListing(ctx: Ctx, result: ListingResult): RenderSegment {
  const lines: string[] = [];
  if (result.budgetNone && result.budget) {
    // Explicit none first: the nearest listed tie below must
    // never read as meeting the visitor's bound.
    const currency = result.budget.currency
      ?? result.entries.flatMap((e) => e.options)
        .find((o) => o.currency)?.currency;
    if (currency) {
      lines.push(fill(
        result.budget.exclusive
          ? ctx.t.budgetNoneUnder : ctx.t.budgetNoneWithin,
        {
          amount: money(
            ctx.view, result.claimIds, currency, result.budget.cents),
        }));
    }
    lines.push(ctx.t.cheapestListed);
  } else if (result.selection === 'cheapest') {
    lines.push(ctx.t.cheapestListed);
  } else if (result.selection === 'most-expensive') {
    lines.push(ctx.t.mostExpensiveListed);
  }
  const cards: RenderCard[] = [];
  const ctas: RenderCta[] = [];
  for (const entry of result.entries) {
    if (entry.kind === 'plan' && entry.options.length) {
      // Plan winner (compare): canonical plan money + listed
      // inclusions only — never "monthly: free" and never an
      // invented feature. No listed inclusions + asked =
      // stated not-listed, not silence.
      const optionTexts = entry.options.map((option) => {
        if (option.priceCents === null || !option.currency) {
          return ctx.t.priceNotListed;
        }
        const price = planMoney(
          ctx, result.claimIds, option.currency, option.priceCents);
        return option.priceBasis === 'per-month'
          ? `${price}${ctx.t.monthly}`
          : option.priceBasis === 'per-year'
            ? `${price}${ctx.t.annual}` : price;
      });
      lines.push(`- ${entry.title} — ${optionTexts.join(', ')}.`);
      if (entry.statements.length) {
        lines.push(`  ${fill(ctx.t.planIncludes, {
          features: entry.statements.join(', '),
        })}`);
      } else if (result.includesAsked) {
        lines.push(`  ${ctx.t.includesNotListed}`);
      }
    } else if (entry.statements.length && !entry.options.length) {
      for (const statement of entry.statements) {
        // Statement verbatim from the ledger claim; title prefix
        // only when the statement does not already carry it, so
        // qualifiers inside the statement are never dropped.
        lines.push(statement.toLowerCase()
          .startsWith(entry.title.toLowerCase())
          ? `- ${statement}`
          : `- ${entry.title}: ${statement}`);
      }
    } else {
      const optionTexts = entry.options.map((option) => {
        const label = formLabel(option.label, ctx.locale)
          + (option.variant ? ` (${option.variant})` : '');
        if (option.priceCents === null || !option.currency) {
          return option.label.toLowerCase() === entry.title.toLowerCase()
            ? ctx.t.priceNotListed
            : `${label}: ${ctx.t.priceNotListed}`;
        }
        const formatted = money(
          ctx.view, result.claimIds, option.currency, option.priceCents);
        // A listed 0 is free, stated as free — never a bare
        // "US$0.00" a reader can miss, and never dropped from
        // a cheapest selection as if unpriced.
        const price = option.priceCents === 0 ? ctx.t.freePrice : formatted;
        const basis = option.priceBasis === 'from'
          ? `${ctx.t.from} ${price}`
          : option.priceBasis === 'per-hour'
            ? `${price}${ctx.t.perHour}`
            : option.priceBasis === 'per-session'
              ? `${price}${ctx.t.perSession}`
              : price;
        let text = option.label === 'single'
          || option.label.toLowerCase() === entry.title.toLowerCase()
          ? basis : `${label}: ${basis}`;
        if (option.compareAtCents !== null) {
          text += ` (${ctx.t.was} ${money(
            ctx.view, result.claimIds,
            option.currency, option.compareAtCents)})`;
        }
        if (option.availability === 'out-of-stock') {
          text += ` — ${ctx.t.outOfStock}`;
        }
        return text;
      });
      lines.push(optionTexts.length
        ? `- ${entry.title}: ${optionTexts.join('; ')}.`
        : `- ${entry.title}: ${ctx.t.priceNotListed}.`);
      for (const statement of entry.statements) {
        lines.push(`  ${statement}`);
      }
      if (result.selection && result.includesAsked
        && !entry.statements.length) {
        lines.push(`  ${ctx.t.includesNotListed}`);
      }
    }
    const firstPriced = entry.options.find(
      (o) => o.priceCents !== null && o.currency);
    // A superlative winner is what the visitor asked to see
    // ("show me your cheapest …"): card every priced product/
    // service winner even when no buy link/image is listed —
    // title + listed price, never a placeholder image. Plain
    // listings keep the link/image card rule.
    if (entry.buyUrl || entry.imageUrl
      || (result.selection && firstPriced
        && (entry.kind === 'product' || entry.kind === 'service'))) {
      cards.push({
        recordId: entry.recordId, title: entry.title,
        imageUrl: entry.imageUrl, buyUrl: entry.buyUrl,
        priceText: firstPriced
          ? money(ctx.view, result.claimIds,
            firstPriced.currency!, firstPriced.priceCents!)
          : null,
      });
    }
    if (entry.buyUrl) {
      ctas.push({
        kind: 'buy', label: ctx.t.orderHere,
        url: entry.buyUrl, recordId: entry.recordId,
      });
    }
  }
  if (result.partial) lines.push(ctx.t.listingPartial);
  return {
    subrequestId: result.subrequestId, kind: result.kind,
    text: lines.join('\n'), recordId: null,
    claimIds: [...result.claimIds],
    links: ctas.map((c) => c.url),
    cards, ctas,
  };
}

function capabilityText(
  ctx: Ctx, facet: CapabilityResponseFacet | null,
  result: NonAnswerResult,
): string {
  const intent = facet?.intent ?? result.intent;
  const topic = facet?.policyTopic ?? null;
  let head: string;
  if (topic === 'shipping') {
    head = ctx.t.capabilityShipping;
  } else if (topic === 'returns' || topic === 'exchange'
    || topic === 'refund') {
    head = ctx.t.capabilityReturns;
  } else if (intent === 'booking' || facet?.bookingKind) {
    head = ctx.t.capabilityBooking;
  } else if (intent === 'plan-pricing'
    || result.reason === 'capability-plan-pricing') {
    head = ctx.t.capabilityPlans;
  } else if (intent === 'sizing') {
    head = ctx.t.capabilitySizing;
  } else {
    head = ctx.t.capability;
  }
  // Redirect to what this business does offer (capability
  // starters from config) instead of only refusing.
  const starters = (facet?.starters ?? []).filter(Boolean);
  return starters.length
    ? `${head} ${fill(ctx.t.capabilityStarters, {
      starters: starters.join(', '),
    })}`
    : `${head} ${ctx.t.capabilityListed}`;
}

const BOOKING_KIND_LABELS: Record<string, Record<RendererLocale, string>> = {
  appointment: { en: 'an appointment', 'roman-urdu': 'appointment' },
  table: { en: 'a table reservation', 'roman-urdu': 'table reservation' },
  demo: { en: 'a demo', 'roman-urdu': 'demo' },
  viewing: { en: 'a viewing', 'roman-urdu': 'viewing' },
  counselling: { en: 'a counselling', 'roman-urdu': 'counselling' },
};

function renderBooking(ctx: Ctx, result: BookingResult): RenderSegment {
  const kind = (BOOKING_KIND_LABELS[result.bookingKind]
    ?? BOOKING_KIND_LABELS.appointment)[ctx.locale];
  const fields = result.fields.length
    ? result.fields.join(', ') : 'name, contact';
  return {
    subrequestId: result.subrequestId, kind: result.kind,
    text: fill(ctx.t.bookingRequest, { kind, fields }),
    recordId: result.recordId, claimIds: [...result.claimIds],
    links: [], cards: [], ctas: [],
  };
}

function renderAttribute(
  ctx: Ctx, result: AttributeResult,
): RenderSegment {
  // Stated verdicts quote the bound record's own sentence —
  // never a bare "yes" the record did not say. Not-stated
  // verdicts combine into one honest-unknown line naming the
  // product, so another product's attribute can never fill
  // the gap by implication.
  const lines: string[] = [];
  for (const v of result.verdicts) {
    if (v.verdict === 'stated' && v.statement) {
      lines.push(fill(ctx.t.attributeStated, {
        title: result.title, statement: v.statement,
      }));
    }
  }
  const unknown = result.verdicts.filter((v) => v.verdict !== 'stated');
  if (unknown.length) {
    const labels = unknown.map((v) =>
      ctx.locale === 'roman-urdu' ? v.labelRu : v.label);
    const joined = labels.length > 1
      ? `${labels.slice(0, -1).join(', ')} ${
        ctx.locale === 'roman-urdu' ? 'ya' : 'or'} ${
        labels[labels.length - 1]}`
      : labels[0];
    lines.push(fill(ctx.t.attributeNotStated, {
      title: result.title, labels: joined,
    }));
  }
  return {
    subrequestId: result.subrequestId, kind: result.kind,
    text: lines.join(' '), recordId: result.recordId,
    claimIds: [...result.claimIds], links: [], cards: [], ctas: [],
  };
}

function renderNonAnswer(
  ctx: Ctx, result: NonAnswerResult,
  facet: CapabilityResponseFacet | null,
): RenderSegment {
  let text: string;
  const title = result.titles[0];
  switch (result.kind) {
    case 'capability-decline':
      text = capabilityText(ctx, facet, result);
      break;
    case 'clarify-ambiguous':
      if (result.titles.length > 1) {
        text = fill(ctx.t.clarifyWhich, { titles: result.titles.join(', ') });
      } else if (result.reason === 'negated-ask') {
        text = ctx.t.negatedAck;
      } else if (result.reason === 'quantity-not-stated'
        || result.reason === 'quantity-invalid') {
        text = ctx.t.clarifyQuantity;
      } else {
        text = ctx.t.clarifyGeneric;
      }
      break;
    case 'clarify-conflict':
      text = title
        ? fill(ctx.t.clarifyConflict, { title })
        : ctx.t.clarifyConflictGeneric;
      break;
    case 'decline-out-of-scope':
      text = ctx.t.declineOos;
      break;
    case 'not-listed':
      if (result.reason === 'registration-not-listed') {
        text = fill(ctx.t.registrationNotListed, {
          label: result.spanText ?? 'registration number',
        });
      } else if (result.reason === 'sizing-not-listed') {
        text = ctx.t.sizingNotListed;
      } else if (result.reason === 'availability-not-listed') {
        text = ctx.t.availabilityNotListed;
      } else {
        text = title
          ? fill(ctx.t.notListedTitle, { title })
          : ctx.t.notListed;
      }
      break;
    case 'handoff-team':
    default:
      text = result.spanText
        ? fill(ctx.t.handoffSpan, { span: result.spanText })
        : ctx.t.handoff;
      break;
  }
  return {
    subrequestId: result.subrequestId, kind: result.kind,
    text, recordId: null, claimIds: [], links: [],
    cards: [], ctas: [],
  };
}

function renderBasket(
  ctx: Ctx, basket: BasketResult, results: SubResult[],
): RenderSegment {
  if (basket.kind === 'basket-total') {
    const amount = money(
      ctx.view, basket.claimIds, basket.currency, basket.totalCents,
    );
    return {
      subrequestId: 'basket', kind: basket.kind,
      text: fill(ctx.t.basketTotal, { amount }),
      recordId: null, claimIds: [...basket.claimIds], links: [],
      cards: [], ctas: [],
    };
  }
  if (basket.reason === 'mixed-currencies') {
    return {
      subrequestId: 'basket', kind: basket.kind,
      text: ctx.t.basketMixed, recordId: null,
      claimIds: [], links: [], cards: [], ctas: [],
    };
  }
  const titles = basket.unpricedLineSubrequestIds.map((id) => {
    const result = results.find((r) => r.subrequestId === id);
    if (result && 'title' in result) return result.title;
    if (result && 'titles' in result && result.titles.length) {
      return result.titles[0];
    }
    return id;
  });
  return {
    subrequestId: 'basket', kind: basket.kind,
    text: fill(ctx.t.basketPartial, { titles: titles.join(', ') }),
    recordId: null, claimIds: [], links: [], cards: [], ctas: [],
  };
}

// ─── Entry point ─────────────────────────────────────────────────

/**
 * Render an executor output into a reply. Pure and deterministic:
 * the same SubResults + ledger always render byte-identical text,
 * so chip and typed forms of the same ask (same plan) carry
 * identical claims.
 */
export function renderExecution(
  output: ExecutorOutput, options: RenderOptions = {},
): RenderedReply {
  const { locale, fallback } = resolveLocale(options.language);
  const ctx: Ctx = {
    view: { byId: new Map(output.ledger.map((c) => [c.claimId, c])) },
    locale, t: STRINGS[locale],
  };
  const facets = new Map(
    (options.capabilityResponses ?? []).map((f) => [f.subrequestId, f]),
  );

  try {
    const segments: RenderSegment[] = output.results.map((result) => {
      const facet = facets.get(result.subrequestId) ?? null;
      if (facet) {
        // Capability gate at the renderer (§4): one honest
        // capability segment, no leaked flow, no claims/cards.
        return {
          subrequestId: result.subrequestId,
          kind: 'capability-decline', recordId: null, links: [],
          text: capabilityText(ctx, facet, {
            kind: 'capability-decline', subrequestId: result.subrequestId,
            intent: facet.intent, reason: 'capability',
            recordIds: [], titles: [], spanText: null, claimIds: [],
          }),
          claimIds: [], cards: [], ctas: [],
        };
      }
      switch (result.kind) {
        case 'quote': return renderQuote(ctx, result);
        case 'price': return renderPrice(ctx, result);
        case 'policy': return renderPolicy(ctx, result);
        case 'plan-pricing': return renderPlanPricing(ctx, result);
        case 'booking-request': return renderBooking(ctx, result);
        case 'listing': return renderListing(ctx, result);
        case 'attribute': return renderAttribute(ctx, result);
        default: return renderNonAnswer(ctx, result, null);
      }
    });
    if (output.basket) {
      segments.push(renderBasket(ctx, output.basket, output.results));
    }

    const text = segments.map((s) => s.text).join('\n\n');
    const claimIds = segments.flatMap((s) => s.claimIds);
    // ONE canonical verifier over the exact segments printed:
    // declared claimIds bind each segment, CTA links must be
    // ledgered, no expected subrequest may be dropped.
    const verified = verifyRenderedReply({
      segments,
      ledger: output.ledger,
      expectedSubrequestIds: output.results.map((r) => r.subrequestId),
      locale,
    });
    const verification: ClaimVerification = verified.status === 'verified'
      ? { ok: true, violations: [], incident: null }
      : {
          ok: false,
          violations: verified.incident.offending.map(
            (o) => `${o.kind}:${o.text || o.reason}`),
          incident: verified.incident,
        };
    if (!verification.ok) {
      return handoffReplacement(ctx, fallback, verification);
    }
    // Cards/CTAs match the priced items exactly and dedupe
    // (commerce binding jan2): the same bound record rendered
    // in two segments is one card, never a duplicate row.
    const seenCards = new Set<string>();
    const cards = segments.flatMap((s) => s.cards).filter((card) => {
      const key = `${card.recordId}|${card.title}|${card.buyUrl ?? ''}`;
      if (seenCards.has(key)) return false;
      seenCards.add(key);
      return true;
    });
    const seenCtas = new Set<string>();
    const ctas = segments.flatMap((s) => s.ctas).filter((cta) => {
      const key = `${cta.kind}|${cta.recordId ?? ''}|${cta.url}`;
      if (seenCtas.has(key)) return false;
      seenCtas.add(key);
      return true;
    });
    return {
      text, segments, claimIds, cards, ctas,
      locale, localeFallback: fallback, verification,
    };
  } catch (error) {
    if (error instanceof UngroundedClaimError) {
      return handoffReplacement(ctx, fallback, {
        ok: false, violations: [error.message], incident: null,
      });
    }
    throw error;
  }
}

/**
 * §3.5 whole-reply replacement: an ungrounded reply never ships
 * in part. The handoff template carries no factual claim.
 */
function handoffReplacement(
  ctx: Ctx, fallback: boolean, verification: ClaimVerification,
): RenderedReply {
  const segment: RenderSegment = {
    subrequestId: 'handoff', kind: 'handoff-team',
    text: handoffText({ locale: ctx.locale, leadCaptureAllowed: true }),
    recordId: null, claimIds: [], links: [], cards: [], ctas: [],
  };
  return {
    text: segment.text, segments: [segment], claimIds: [],
    cards: [], ctas: [], locale: ctx.locale,
    localeFallback: fallback, verification,
  };
}
