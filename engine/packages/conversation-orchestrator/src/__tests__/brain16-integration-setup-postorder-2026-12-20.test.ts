import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import {
  mechanismSuitabilityReply, postOrderAddressChangeReply, sizeChartReply,
} from '../advanced-sales';

/**
 * Brain16 — remaining Batch A fail class (2026-12-20 11:53 eval,
 * live 561991f): homepage SaaS integration/setup/customise +
 * annual saving, WagBreeze post-order/COD. Exact failing probes
 * 36 WordPress, 37 setup-time EN, 43 setup-time RU, 42 Shopify+Wix,
 * 44 Google Calendar (misleading Yes), 48 widget colour RU,
 * 76 annual saving RU, 21 COD+phone (mislabelled chunk, phone
 * ignored), 62 address-change RU, 46 hates-water mechanism,
 * 47 size-chart typo RU — each reproduced locally on live-shaped
 * KB before fixing.
 * Root causes: no layer owned named-platform/setup-duration/
 * customise/annual/post-order/mechanism/size-chart asks, so they
 * canned-declined, dumped pricing/shipping, or (Google Calendar)
 * fell into the generic API "Yes". The homepage crawl also misses
 * FAQ/docs/catalog facts (setup under 10 minutes, embed variants
 * HTML/React/WordPress/Shopify/Webflow, widget colours, yearly
 * prices $278/$470/$950), now carried by the identity-gated
 * BurFlow supplement from repo sources only. Generic/KB-driven
 * for every tenant: customer tenants answer only from their own
 * listed evidence, honest not-listed otherwise, nothing invented.
 */
const vestRec = (title: string) => [
  `[${title}] Product: ${title}`,
  'Price: AUD 59.95 - AUD 99.95',
  'Variant: XS / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: S / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: M / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: L / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: XL / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  'You will confirm the size and color at checkout, so please check those options carefully before you complete your order.',
  'Enter your vest size and colour at checkout.',
  'URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
].join('\n');
const WAG_KB = [
  vestRec('Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia'),
  vestRec('Pet Cooling Vest — Wet, Wring & Wear'),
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
  '[Features] Verified answers from your own website knowledge\nLead capture\nAnalytics and reporting\nWebsite scan that learns your offer\nEmbeddable chat widget\nHuman handoff\nFollow-ups and lead CRM\nIntegrations and API access\nMulti-tenant workspaces\nWhatsApp channel',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const OTHER_SAAS: any = { companyName: 'Acme Tools', businessType: 'SaaS software' };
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

describe('brain16-1: named platform / integration (probes 36/42/44)', () => {
  it('probe 36 exact: does it work on WordPress?', async () => {
    const out = await ask('does it work on WordPress?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/WordPress/);
    expect(out.responseText).toMatch(/embed/i);
    expect(out.responseText).not.toMatch(/native WordPress (app|integration) is (listed|available)/i);
  });
  it('probe 42 exact: can I use it on Shopify and Wix both?', async () => {
    const out = await ask('can I use it on Shopify and Wix both?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/which item do you mean/i);
    expect(out.responseText).toMatch(/Shopify.*embed/is);
    expect(out.responseText).toMatch(/native Shopify app\/integration is not listed/i);
    expect(out.responseText).toMatch(/Wix.*not listed/is);
    expect(out.responseText).toMatch(/multi-workspace|two websites/i);
  });
  it('probe 44 exact: Google Calendar never gets a blanket Yes', async () => {
    const out = await ask('does it integrate with Google Calendar for bookings?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/^yes\b/i);
    expect(out.responseText).toMatch(/Google Calendar integration is not listed/i);
    expect(out.responseText).toMatch(/REST API|webhooks/i);
  });
  it('generic SaaS tenant: WordPress answered only from its own KB, no BurFlow leak', async () => {
    const kb = '[Pricing] Basic $19/month, Growth $79/month.\n[Setup] Embed the widget on your website with a snippet.';
    const out = await ask('does it work on WordPress?', { kb, profile: OTHER_SAAS });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/WordPress.*not listed/is);
    expect(out.responseText).toMatch(/embed/i);
    expect(out.responseText).not.toMatch(/Webflow|10 minutes|\$470|BurFlow/i);
  });
  it('generic SaaS tenant with listed WordPress plugin says so', async () => {
    const kb = '[Integrations] A WordPress plugin is available for one-click install. Basic $19/month.';
    const out = await ask('does it work on WordPress?', { kb, profile: OTHER_SAAS });
    expect(out.responseText).toMatch(/WordPress plugin/i);
  });
  it('neighbours: plain API ask still Yes, Shopify sync still sync answer', async () => {
    const api = await ask('do you have API access and webhooks?');
    expect(api.responseText).toMatch(/REST API/);
    const sync = await ask('does the Shopify catalog sync automatically?');
    expect(sync.responseText).toMatch(/rescan/i);
    expect(sync.responseText).not.toMatch(/native Shopify/i);
  });
});

describe('brain16-2: setup time EN/RU (probes 37/43)', () => {
  it('probe 37 exact: how long does setup take?', async () => {
    const out = await ask('how long does setup take?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/under 10 minutes/i);
    expect(out.responseText).not.toMatch(/Starter \$29/);
  });
  it('probe 43 exact RU: setup mein kitna time lagta hai?', async () => {
    const out = await ask('setup mein kitna time lagta hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/under 10 minutes/i);
    expect(out.responseText).toMatch(/listed hai|chahein/i);
    expect(out.responseText).not.toMatch(/Plans ye hain/);
  });
  it('generic tenant: listed setup time quoted, unlisted never invented', async () => {
    const listed = await ask('how long does setup take?', {
      kb: '[Setup] Setup takes about 2 hours with our onboarding team. Basic $19/month.',
      profile: OTHER_SAAS,
    });
    expect(listed.responseText).toMatch(/2 hours/);
    const unlisted = await ask('how long does setup take?', {
      kb: '[Pricing] Basic $19/month, Growth $79/month.',
      profile: OTHER_SAAS,
    });
    expect(unlisted.responseText).not.toMatch(CANNED);
    expect(unlisted.responseText).toMatch(/not listed/i);
    expect(unlisted.responseText).not.toMatch(/\d+\s*(minutes|hours)/i);
    expect(unlisted.responseText).not.toMatch(/10 minutes/);
  });
  it('neighbour: setup how-to still answers steps/next step', async () => {
    const out = await ask('how do I set this up on my website?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/scan|embed|snippet|account/i);
  });
});

describe('brain16-3: widget colour customise RU (probe 48)', () => {
  it('probe 48 exact RU', async () => {
    const out = await ask('kia mein apni website pe chat ka colour change kar sakta hun?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/colours|brand colour/i);
    expect(out.responseText).toMatch(/dashboard|Widget settings/i);
  });
  it('generic tenant without customisation evidence: honest not-listed', async () => {
    const out = await ask('can I change the chat widget colour?', {
      kb: '[Pricing] Basic $19/month, Growth $79/month.',
      profile: OTHER_SAAS,
    });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/not listed/i);
    expect(out.responseText).not.toMatch(/dashboard/i);
  });
});

describe('brain16-4: annual vs monthly saving RU (probe 76)', () => {
  it('probe 76 exact RU: Pro annual saving computed from listed prices', async () => {
    const out = await ask('annual plan loon to monthly ke muqable kitni saving hogi Pro plan mein?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\$49\/month/);
    expect(out.responseText).toMatch(/\$588/);
    expect(out.responseText).toMatch(/\$470\/year/);
    expect(out.responseText).toMatch(/saving \$118/);
    expect(out.responseText).not.toMatch(/Plans ye hain/);
  });
  it('annual-discount chip payload: every paid plan saving, no dump', async () => {
    const out = await ask('Tell me about annual discounts');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/\$118/);
    expect(out.responseText).toMatch(/\$278\/year/);
    expect(out.responseText).toMatch(/\$950\/year/);
  });
  it('generic tenant: own yearly price computes, missing yearly is honest', async () => {
    const kb = '[Pricing] Basic $19/month, Growth $79/month. Basic plan $190/year.';
    const out = await ask('annual plan mein Basic plan ki kitni saving hogi?',
      { kb, profile: OTHER_SAAS });
    expect(out.responseText).toMatch(/\$228/);
    expect(out.responseText).toMatch(/saving \$38/);
    expect(out.responseText).not.toMatch(/\$470|\$118/);
    const noYearly = await ask('annual plan mein Basic plan ki kitni saving hogi?', {
      kb: '[Pricing] Basic $19/month, Growth $79/month.',
      profile: OTHER_SAAS,
    });
    expect(noYearly.responseText).not.toMatch(CANNED);
    expect(noYearly.responseText).toMatch(/not listed|listed nahi/i);
    expect(noYearly.responseText).not.toMatch(/saving \$\d/);
  });
  it('chip parity: pricing chip still monthly plans, never yearly amounts', async () => {
    const out = await ask('What are your pricing plans?');
    expect(out.responseText).toMatch(/Pro \$49\/month/);
    expect(out.responseText).not.toMatch(/\$470|\$278|\$950/);
  });
});

describe('brain16-5: COD + phone (probe 21)', () => {
  it('probe 21 exact: no mislabelled chunk, phone half answered', async () => {
    const out = await wag('cash on delivery available hai? aur apka phone number kia hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/cash on delivery yahan listed nahi/i);
    expect(out.responseText).not.toMatch(/confirm the size and color|enter your vest size/i);
    expect(out.responseText).toMatch(/phone number bhi yahan listed nahi/i);
    expect(out.responseText).not.toMatch(/\+\d{2}[\s-]?\d{3}/);
  });
  it('generic store with listed phone + COD quotes both', async () => {
    const kb = [
      '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999\nURL: https://kurtaco.example/products/kurta',
      '[Contact] Phone: +92 300 1234567. We accept cash on delivery and bank transfer.',
    ].join('\n\n');
    const out = await ask('cash on delivery available hai? aur apka phone number kia hai?',
      { kb, profile: { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' } });
    expect(out.responseText).toMatch(/cash on delivery yahan listed hai/i);
    expect(out.responseText).toMatch(/\+92 300 1234567/);
  });
});

describe('brain16-6: post-order address change RU (probe 62)', () => {
  it('probe 62 exact RU: honest not-listed + dispatch window + team step', async () => {
    const out = await wag('mera order ho gaya hai, delivery address change karna hai, kese karun?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/address change.*listed nahi/i);
    expect(out.responseText).toMatch(/1-3 business days/);
    expect(out.responseText).toMatch(/order number/);
    expect(out.responseText).not.toMatch(/shipping free hai — checkout/);
  });
  it('generic store with listed address-change line quotes it (EN)', async () => {
    const kb = [
      '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999\nURL: https://kurtaco.example/products/kurta',
      '[Orders] You can change your delivery address within 12 hours of ordering by contacting support.',
    ].join('\n\n');
    const out = await ask('I placed an order, how do I change the delivery address?',
      { kb, profile: { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' } });
    expect(out.responseText).toMatch(/within 12 hours/);
  });
  it('neighbours: wrong-size exchange and tracking shapes untouched', () => {
    expect(postOrderAddressChangeReply(
      'galat size deliver ho gaya, exchange? postage kon dega?',
      { ordering: true }, WAG_KB, 'roman-urdu')).toBeNull();
    expect(postOrderAddressChangeReply(
      'mera order late ho gaya hai, tracking kahan hai?',
      { ordering: true }, WAG_KB, 'roman-urdu')).toBeNull();
  });
});

describe('brain16-7: hates-water mechanism (probe 46)', () => {
  it('probe 46 exact: wet mechanism stated, no dry claim, listed alternative', async () => {
    const out = await wag('my dog hates water, will the cooling vest still work?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/wet, wring/i);
    expect(out.responseText).toMatch(/may not suit/i);
    expect(out.responseText).toMatch(/Cooling Mat.*A\$64\.95/s);
    expect(out.responseText).not.toMatch(/tell me your pet's weight/i);
  });
  it('neighbour: garmi heat ask still gets the cooling answer', async () => {
    const out = await wag('garmi mein vest safe hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('neighbour: waterproof ask is not a mechanism-constraint turn', () => {
    expect(mechanismSuitabilityReply(
      'vest waterproof hai? barish mein pehna sakta hun?',
      { ordering: true }, WAG_KB, 'roman-urdu')).toBeNull();
  });
});

describe('brain16-8: size-chart typo RU (probe 47)', () => {
  it('probe 47 exact: listed sizes RU, honest no published chart', async () => {
    const out = await wag('vestt ka sizee chartt bhejo plz');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/XS, S, M, L, XL/);
    expect(out.responseText).toMatch(/published size chart.*listed nahi/i);
    expect(out.responseText).toMatch(/weight \(kg\)/);
  });
  it('generic store with published chart rows quotes them', () => {
    const kb = [
      '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999\nVariant: M / Single | Price: PKR 2999\nVariant: L / Single | Price: PKR 2999',
      'Size chart: M chest 102 cm, L chest 108 cm.',
    ].join('\n\n');
    const out = sizeChartReply('kurta size chart bhejo',
      { ordering: true }, kb, 'roman-urdu');
    expect(out).toMatch(/102 cm/);
  });
  it('chip parity: size chip and vest price chip unchanged', async () => {
    const size = await wag('What size for my dog?');
    expect(size.responseText).toMatch(/XS/);
    expect(size.responseText).toMatch(/XL/);
    const price = await wag('How much is the cooling vest?');
    expect(price.responseText).toMatch(/59\.95/);
    expect(price.responseText).not.toMatch(/99\.95/);
    const ship = await wag('Do you ship to Australia?');
    expect(ship.responseText).toMatch(/Australia/);
  });
});
