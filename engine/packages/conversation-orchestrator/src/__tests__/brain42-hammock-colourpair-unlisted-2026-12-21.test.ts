import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain42 — remaining live hammock colour-pair decline 2026-12-21
 * (PR #202 live deab007). Live diagnosis: the KB does NOT list
 * black/orange colours for any hammock ("Colour options yahan
 * listed nahi hain"), and the head word "hammock" is ambiguous
 * across two priced products. Brain41's colour-pair path only
 * fires when both colours are listed in a KB chunk, so the exact
 * wording still canned-declined live.
 *
 * Generic rule: a two-colour total for a named product head whose
 * colours are not listed must not canned-decline and must not
 * invent colour availability. It answers grounded 2-unit totals
 * from listed prices with an honest colour-not-listed caveat —
 * every candidate when the head is ambiguous, the one candidate
 * when it is not. Language-matched RU/EN.
 */
// Live-shaped fixture: Default variants only, NO colour prose
// anywhere, head word shared by two priced products.
const LIVE_NOCOLOUR = [
  '[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95\nURL: https://wagbreeze.store/products/dog-car-hammock-seat-cover',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95\nURL: https://wagbreeze.store/products/cat-window-hammock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95',
  '[Cooling Bandana] Product: Cooling Bandana\nPrice: AUD 19.95\nVariant: Default | Price: AUD 19.95',
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: Default | Price: AUD 59.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders are usually dispatched within 1-3 business days.',
].join('\n\n');
const STORE: any = {
  companyName: 'WagBreeze Australia', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
  description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.',
};
// Single-product generic: one priced rain jacket, colours unlisted.
const APPAREL_NOCOLOUR = [
  '[Rain Jacket] Product: Rain Jacket\nPrice: USD 80.00\nVariant: Default | Price: USD 80.00\nURL: https://shop.example/products/rain-jacket',
  '[Trail Shirt] Product: Trail Shirt\nPrice: USD 40.00\nVariant: Default | Price: USD 40.00',
  '[Shipping] Free shipping on all orders.',
].join('\n\n');
// Listed-colour neighbour (brain41 shape): colours prose-listed.
const LIVE_LISTED = [
  '[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95\nURL: https://wagbreeze.store/products/dog-car-hammock-seat-cover',
  '[Dog Car Hammock & Waterproof Seat Cover] The car hammock seat cover protects your back seat on road trips. Ships in black or orange.',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95\nURL: https://wagbreeze.store/products/cat-window-hammock',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month).',
  '[About] BurFlow is an autonomous AI sales agent for business websites.',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };

function ask(message: string, opts: { relevant?: string; dump?: string; profile?: any } = {}) {
  const dump = opts.dump ?? LIVE_NOCOLOUR;
  const relevant = opts.relevant ?? dump;
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => relevant,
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
    knowledgeBaseProvider: provider, businessProfile: opts.profile ?? STORE,
  } as any) as Promise<any>;
}
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

describe('brain42 unlisted colour-pair total, ambiguous head (live shape)', () => {
  it('exact live wording: both 2-unit totals + colour-not-listed honesty, RU', async () => {
    const out = await ask('hammock black aur orange dono ka total?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/89\.90/);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).toMatch(/44\.95 \+ .*44\.95/);
    expect(out.responseText).toMatch(/79\.95 \+ .*79\.95/);
    expect(out.responseText).toMatch(/colour[^.]{0,80}listed nahi/i);
    // Asks which one; never claims the colours are available.
    expect(out.responseText).toMatch(/konsa|kaunsa|which/i);
    expect(out.responseText).not.toMatch(/available hain|mil jayega|ships in/i);
  });
  it('EN variant: both totals + caveat in English', async () => {
    const out = await ask('hammock black and orange, total for both?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/89\.90/);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).toMatch(/colours?[^.]{0,80}not listed/i);
    expect(out.responseText).toMatch(/which/i);
  });
  it('ranked subset: relevant cat-only, dump full -> still both totals', async () => {
    const catOnly = '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95';
    const out = await ask('hammock black aur orange dono ka total?', { relevant: catOnly });
    expect(out.responseText).toMatch(/89\.90/);
    expect(out.responseText).toMatch(/159\.90/);
  });
  it('qualified head narrows to one candidate: car hammock = 159.90 + caveat', async () => {
    const out = await ask('car hammock black aur orange dono ka total?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/89\.90/);
    expect(out.responseText).toMatch(/colour[^.]{0,80}listed nahi/i);
  });
});

describe('brain42 single-product generic + neighbours', () => {
  it('apparel EN: rain jacket red/blue unlisted -> 2x total + caveat', async () => {
    const out = await ask('rain jacket red and blue, total for both?', {
      relevant: APPAREL_NOCOLOUR, dump: APPAREL_NOCOLOUR,
      profile: { companyName: 'TrailShop', businessType: 'ecommerce', domain: 'shop.example' },
    });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/160\.00/);
    expect(out.responseText).toMatch(/80\.00 \+ .*80\.00/);
    expect(out.responseText).toMatch(/colours?[^.]{0,80}not listed/i);
  });
  it('listed colours still take the brain41 path (single total, no caveat)', async () => {
    const out = await ask('hammock black aur orange dono ka total?', {
      relevant: LIVE_LISTED, dump: LIVE_LISTED,
    });
    expect(out.responseText).toMatch(/159\.90/);
    expect(out.responseText).not.toMatch(/89\.90/);
    expect(out.responseText).not.toMatch(/listed nahi|not listed/i);
  });
  it('unlisted-colour availability question stays honest (no total invented)', async () => {
    const out = await ask('dog car hammock black color mein hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/159\.90|89\.90/);
  });
  it('two different products with colours is not a colour pair', async () => {
    const out = await ask('vest black aur bandana orange dono ka total?');
    expect(out.responseText).not.toMatch(/159\.90|89\.90/);
    expect(out.responseText).not.toMatch(/\(Black\).*\(Orange\)/);
    expect(out.responseText).not.toMatch(/colour[^.]{0,80}listed nahi/i);
  });
  it('SaaS tenant: no store leak', async () => {
    const out = await ask('hammock black aur orange dono ka total?', {
      relevant: HOME_KB, dump: HOME_KB, profile: SAAS,
    });
    expect(out.responseText).not.toMatch(/159\.90|89\.90|79\.95|44\.95/);
  });
});
