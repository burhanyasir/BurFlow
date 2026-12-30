import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import {
  buildMultiItemTotalReply, extractProductCards,
} from '../advanced-sales';

/**
 * Hunt2053 — live PR #251 (5fd496b) mixed-basket failure,
 * WagBreeze tenant, typed: "2 vest aur 1 hammock ka total
 * kitna hoga?" answered Cat Window Hammock A$44.95 and
 * claimed "vest yahan listed nahi hai" — the vest IS listed
 * (single A$59.95, 2-pack A$99.95; 3-vest totalled exact in
 * the same probe). Class roots, generic core:
 *  1. The basket builder declared a segment "not listed"
 *     from the retrieved card pool alone, although the
 *     tenant knowledge handed to it lists the product —
 *     a segment whose record was crowded out of the pool
 *     (only bundle/harness siblings present) read as
 *     unlisted.
 *  2. Bare-head ambiguity lost the mid-title sibling:
 *     "hammock" kept only head-noun candidates (Cat Window
 *     Hammock), dropping Dog Car Hammock & Waterproof Seat
 *     Cover (head "cover") — a silent pick, and brain47's
 *     both-totals tests already fail on live main.
 *  3. A segment binding to one base suppressed the
 *     ambiguity note even when several listed products
 *     share the bare head.
 * Shapes: 2 of A + 1 of B, ambiguous B, cross-currency
 * clarify, unknown item honest partial. Non-pet proof too.
 */
const SHIPPING = '[Shipping policy] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days.';
const LIVE = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nURL: https://wagbreeze.store/products/dog-cooling-vest\nDescription: A lightweight evaporative vest for warm-weather walks.',
  '[Dog Cooling Vest — Wet, Wring & Wear] Price: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: S / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Cooling Vest + Cooling Bandana Bundle — WagBreeze Australia] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nVariant: Default | Price: AUD 74.90',
  '[Dog Cooling Vest Harness] Product: Dog Cooling Vest Harness\nPrice: AUD 39.95\nVariant: Default | Price: AUD 39.95',
  '[Cooling Bandana 2-Pack — WagBreeze Australia] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95',
  '[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  SHIPPING,
].join('\n\n');
const STORE: any = {
  companyName: 'WagBreeze Australia', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.',
};
function ask(message: string, dump = LIVE, profile: any = STORE) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => dump,
    getBusinessKnowledge: () => dump,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: profile,
  } as any) as Promise<any>;
}

describe('hunt2053: mixed basket 2 of A + 1 of B', () => {
  it('live wording: both hammock totals, vest never unlisted', async () => {
    const out = await ask('2 vest aur 1 hammock ka total kitna hoga?');
    expect(out.responseText).toMatch(/144\.90/);
    expect(out.responseText).toMatch(/179\.90/);
    expect(out.responseText).toMatch(/Cat Window Hammock/);
    expect(out.responseText).toMatch(/Car Hammock/);
    expect(out.responseText).toMatch(/konsa|which/i);
    expect(out.responseText).not.toMatch(/vest yahan listed nahi/i);
  });

  it('pool crowded out: vest record only in knowledge still totals', () => {
    // Retrieved pool carries hammocks + vest bundle/harness
    // siblings but not the vest single record — the live
    // shape. Knowledge (tenant dump) lists the vest.
    const pool = extractProductCards(LIVE, 96)
      .filter((c) => !/^Dog Cooling Vest —/.test(c.title));
    const out = buildMultiItemTotalReply(
      '2 vest aur 1 hammock ka total kitna hoga?', pool, 'roman-urdu', LIVE);
    expect(out).toBeTruthy();
    expect(out).toMatch(/144\.90/);
    expect(out).toMatch(/179\.90/);
    expect(out).not.toMatch(/vest yahan listed nahi/i);
  });

  it('named B stays one exact total (2-pack + cat hammock)', async () => {
    const out = await ask('2 vest aur 1 cat window hammock ka total kitna hoga?');
    expect(out.responseText).toMatch(/144\.90/);
    expect(out.responseText).not.toMatch(/179\.90/);
    expect(out.responseText).not.toMatch(/listed nahi/i);
  });

  it('reversed order totals the same, ambiguity still shown', async () => {
    const out = await ask('1 hammock aur 2 vest ka total kitna hoga?');
    expect(out.responseText).toMatch(/144\.90/);
    expect(out.responseText).toMatch(/179\.90/);
    expect(out.responseText).not.toMatch(/listed nahi/i);
  });
});

describe('hunt2053: cross-currency + unknown item', () => {
  const MIXED_CUR = [
    '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95\nVariant: Default | Price: EUR 79.95',
    '[Cotton Shirt] Product: Cotton Shirt\nPrice: USD 40.00\nVariant: Default | Price: USD 40.00',
    '[Shipping] Free shipping on all orders.',
  ].join('\n\n');
  const FASHION: any = {
    companyName: 'TrailShop', businessType: 'ecommerce', domain: 'shop.example',
  };

  it('cross-currency basket clarifies, never invents a combined total', async () => {
    const out = await ask(
      '2 denim jacket aur 1 cotton shirt ka total kitna hoga?',
      MIXED_CUR, FASHION);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).toMatch(/40\.00/);
    expect(out.responseText).toMatch(/currency|currencies/i);
    expect(out.responseText).not.toMatch(/199\.90/);
  });

  it('unknown item: honest partial, listed item priced, no combined total', async () => {
    const out = await ask('2 vest aur 1 keyboard ka total kitna hoga?');
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).toMatch(/keyboard/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/vest yahan listed nahi/i);
  });

  it('non-pet unambiguous basket: 2 jackets + 1 shirt exact', async () => {
    const EUR = MIXED_CUR.replace(/USD/g, 'EUR');
    const out = await ask(
      '2 denim jacket aur 1 cotton shirt ka total kitna hoga?',
      EUR, FASHION);
    expect(out.responseText).toMatch(/199\.90/);
    expect(out.responseText).not.toMatch(/listed nahi/i);
  });
});
