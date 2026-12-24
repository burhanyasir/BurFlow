import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain149 — the 9 pre-existing neighbour fails left by
 * Brain148 (brain16 x4, brain18 x2, brain27 x3), reproduced
 * on base 30638e6d: 9 fail / 79 pass across the three files.
 * Classification: eight are real customer-facing defects,
 * mostly later completers replacing a correct deterministic
 * answer or dropping half the ask; one (brain27 discount
 * code) is a stale test regex — the answer "Discount code
 * yahan listed nahi hai" was already honest, the regex
 * demanded the words adjacent without "yahan".
 *  1. Annual saving: brain78 yearly completer dropped the
 *     monthly x12 total ($588) and the saving label, and
 *     knew only Starter/Pro/Advanced/Free, so a generic
 *     tenant's listed Basic $190/year was replaced with a
 *     false "not listed" dodge.
 *  2. Address change: brain51 duplicate shape paraphrased
 *     away "change" and ignored a listed address-change
 *     line; brain78 split-address shape read English "how
 *     do I change the delivery address" as two addresses
 *     ("do" = RU two vs EN auxiliary).
 *  3. Care binding: "care instructions" matched the
 *     manual/guide attribute shape, so a listed own-product
 *     machine-wash line was never quoted; the EN vest wash
 *     answer said "Washing/machine-wash details ... not
 *     listed" instead of plain machine-wash wording.
 *  4. Refund timing: the faulty-item route answered the
 *     route half and silently dropped "kitne din" — timing
 *     must be quoted when listed, honest not-listed else.
 *  5. Delivery charges shamil/alag: the included-or-extra
 *     shape had no delivery-charges item, so listed free
 *     shipping was replaced by a generic included dodge.
 * Generic core, own-tenant KB only, nothing invented.
 */
const vestRec = (title: string) => [
  `[${title}] Product: ${title}`,
  'Price: AUD 59.95 - AUD 99.95',
  'Variant: XS / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: M / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  'URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
].join('\n');
const WAG_KB = [
  vestRec('Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia'),
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95\nURL: https://wagbreeze-au.myshopify.com/products/cooling-mat',
  '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Returns] What if I ordered the wrong size? You can request a wrong-size exchange within 30 days of delivery. You pay the return postage, and we will send the replacement free of charge. If your item arrives faulty or damaged, send us a photo and we will offer a refund or replacement.',
].join('\n\n');
const STORE: any = {
  companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
  description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.',
};
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nLead capture\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nIntegrations and API access\nMulti-tenant workspaces\nWhatsApp channel',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const OTHER_SAAS: any = { companyName: 'Acme Tools', businessType: 'SaaS software' };
const KURTA: any = { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' };
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

function ask(message: string, opts: { kb?: string; profile?: any } = {}) {
  const kb = opts.kb ?? HOME_KB;
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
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
    knowledgeBaseProvider: provider, businessProfile: opts.profile ?? SAAS,
  } as any) as Promise<any>;
}
const wag = (message: string) => ask(message, { kb: WAG_KB, profile: STORE });

describe('brain149-1: annual saving maths complete + generic plans (brain16)', () => {
  it('Pro RU: $49/month, $588 over 12 months, $470/year, saving $118', async () => {
    const out = await ask('annual plan loon to monthly ke muqable kitni saving hogi Pro plan mein?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\$49\/month/);
    expect(out.responseText).toMatch(/\$588/);
    expect(out.responseText).toMatch(/\$470\/year/);
    expect(out.responseText).toMatch(/saving \$118/);
    expect(out.responseText).not.toMatch(/59\.95|cooling vest/i);
  });
  it('generic tenant: listed Basic $190/year computes $228 / saving $38, no BurFlow leak', async () => {
    const kb = '[Pricing] Basic $19/month, Growth $79/month. Basic plan $190/year.';
    const out = await ask('annual plan mein Basic plan ki kitni saving hogi?',
      { kb, profile: OTHER_SAAS });
    expect(out.responseText).toMatch(/\$228/);
    expect(out.responseText).toMatch(/saving \$38/);
    expect(out.responseText).not.toMatch(/\$470|\$118|listed nahi/i);
  });
  it('generic tenant without yearly price: honest, no invented saving', async () => {
    const out = await ask('annual plan mein Basic plan ki kitni saving hogi?', {
      kb: '[Pricing] Basic $19/month, Growth $79/month.', profile: OTHER_SAAS,
    });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(/saving \$\d/);
  });
  it('neighbour EN: yearly Pro rate still answered with saving', async () => {
    const out = await ask('what is the yearly rate for the Pro plan, how much do I save?');
    expect(out.responseText).toMatch(/\$470/);
    expect(out.responseText).toMatch(/\$118/);
  });
});

describe('brain149-2: post-order address change vs split addresses (brain16)', () => {
  it('RU exact: address change listed nahi + dispatch window + order number', async () => {
    const out = await wag('mera order ho gaya hai, delivery address change karna hai, kese karun?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/address change.*listed nahi/i);
    expect(out.responseText).toMatch(/1-3 business days/);
    expect(out.responseText).toMatch(/order number/);
  });
  it('EN listed line quoted, never read as split addresses', async () => {
    const kb = [
      '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999\nURL: https://kurtaco.example/products/kurta',
      '[Orders] You can change your delivery address within 12 hours of ordering by contacting support.',
    ].join('\n\n');
    const out = await ask('I placed an order, how do I change the delivery address?',
      { kb, profile: KURTA });
    expect(out.responseText).toMatch(/within 12 hours/);
    expect(out.responseText).not.toMatch(/two separate addresses|split-address/i);
  });
  it('neighbour: real split-address ask still gets split honest answer', async () => {
    const out = await wag('do alag addresses par bhejna hai, ek order me ho jayega ya alag alag?');
    expect(out.responseText).toMatch(/alag|split/i);
    expect(out.responseText).toMatch(/listed nahi/i);
  });
  it('neighbour: wrong-size exchange untouched', async () => {
    const out = await wag('galat size deliver ho gaya, exchange? postage kon dega?');
    expect(out.responseText).toMatch(/30 din|30 days/);
  });
});

describe('brain149-3: care lines bind, manual shape does not hijack (brain18)', () => {
  it('EN vest machine wash: plain machine-wash not-listed, no foreign care', async () => {
    const out = await wag('can I machine wash the cooling vest?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/machine wash.*not listed|not listed.*machine/i);
    expect(out.responseText).not.toMatch(/wet food/i);
  });
  it('own-product care line quoted despite "care instructions" wording', async () => {
    const kb = [
      '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999',
      '[Cotton Kurta care] Cotton Kurta: machine wash cold, do not bleach.',
    ].join('\n\n');
    const out = await ask('kurta ko washing machine mein dho sakta hun? care instructions?',
      { kb, profile: KURTA });
    expect(out.responseText).toMatch(/machine wash cold/i);
    expect(out.responseText).not.toMatch(/manual\/guide ki tafseel/i);
  });
  it('other product care line never bound to asked product', async () => {
    const kb = [
      '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999',
      '[Silk Scarf] Silk Scarf. Hand wash cold, do not bleach.',
    ].join('\n\n');
    const out = await ask('kurta ko washing machine mein dho sakta hun? care instructions?',
      { kb, profile: KURTA });
    expect(out.responseText).not.toMatch(/Hand wash cold/);
    expect(out.responseText).toMatch(/listed nahi/);
  });
  it('neighbour: a real manual ask still gets the manual answer', async () => {
    const kb = '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999';
    const out = await ask('kurta ke sath manual ya guide book milta hai?',
      { kb, profile: KURTA });
    expect(out.responseText).toMatch(/manual\/guide/i);
    expect(out.responseText).toMatch(/listed nahi/);
  });
});

describe('brain149-4: refund timing half answered (brain27)', () => {
  it('RU timing: honest listed nahi beside faulty route, no invented days', async () => {
    const out = await wag('faulty cheez ka refund kitne din mein milta hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi/i);
    expect(out.responseText).toMatch(/photo|refund ya replacement/i);
    expect(out.responseText).not.toMatch(/\b\d+\s*(din|days)\b[^.]*refund|refund[^.]*\b\d+\s*(din|days)\b/i);
  });
  it('listed refund timing quoted when the tenant lists it', async () => {
    const kb = [
      '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999',
      '[Returns] If your item arrives faulty or damaged, send a photo for a refund or replacement. Refunds are processed within 5 business days.',
    ].join('\n\n');
    const out = await ask('faulty cheez ka refund kitne din mein milta hai?',
      { kb, profile: KURTA });
    expect(out.responseText).toMatch(/5 business days/);
  });
  it('neighbour EN cracked item: faulty route, never shipping dump', async () => {
    const out = await wag('the vest arrived damaged, can I get my money back?');
    expect(out.responseText).toMatch(/photo/i);
    expect(out.responseText).toMatch(/refund or a replacement|refund or replacement/i);
  });
});

describe('brain149-5: delivery charges included-or-extra (brain27)', () => {
  it('charges shamil: listed free shipping quoted, no included dodge', async () => {
    const out = await wag('delivery charges alag se hain ya price mein shamil hain?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).not.toMatch(/ye cheez price\/package mein shamil hai ya extra\/alag charge hai yahan listed nahi/i);
  });
  it('paid-shipping tenant: listed charge quoted, free never claimed', async () => {
    const kb = [
      '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999',
      '[Shipping] Shipping charge is PKR 250 per order, added at checkout.',
    ].join('\n\n');
    const out = await ask('delivery charges alag se hain ya price mein shamil hain?',
      { kb, profile: KURTA });
    expect(out.responseText).toMatch(/250/);
    expect(out.responseText).not.toMatch(/shipping (is )?free/i);
  });
  it('neighbour Hobart delivery still answered', async () => {
    const out = await wag('Hobart mein delivery ho jati hai? kitne din lagenge?');
    expect(out.responseText).toMatch(/Hobart/);
  });
});

describe('brain149-7: same-class neighbour fails found in regression', () => {
  it('generic [Care] heading line quoted (brain17)', async () => {
    const kb = '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999\n[Care] Machine wash cold, do not bleach. Hand wash recommended for embroidered kurtas.';
    const out = await ask('kurta ko washing machine mein dho sakta hun? care instructions?',
      { kb, profile: KURTA });
    expect(out.responseText).toMatch(/Machine wash cold/);
  });
  it('separate-part price alag se is not an included-or-extra ask (brain55)', async () => {
    const kb = [
      '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95',
      '[Cat Water Fountain with Filter] Product: Cat Water Fountain with Filter\nPrice: AUD 94.95\nVariant: Default | Price: AUD 94.95',
      '[Shipping policy] Shipping is free — there is no shipping charge at checkout.',
    ].join('\n\n');
    const out = await ask('fountain ka filter kitne ka hai alag se',
      { kb, profile: STORE });
    expect(out.responseText).toMatch(/alag se listed nahi/);
    expect(out.responseText).toMatch(/94\.95/);
  });
});

describe('brain149-6: discount code honest, no invented code (brain27)', () => {
  it('RU code ask: discount code listed nahi, no code invented, no plan leak', async () => {
    const out = await wag('koi discount code batao');
    expect(out.responseText).toMatch(/discount code (yahan )?listed nahi/i);
    expect(out.responseText).not.toMatch(/code[:\s]+[A-Z0-9]{4,}\b|\b\d+%\s*off\b/);
    expect(out.responseText).not.toMatch(/Starter \$29|Pro \$49/);
  });
});
