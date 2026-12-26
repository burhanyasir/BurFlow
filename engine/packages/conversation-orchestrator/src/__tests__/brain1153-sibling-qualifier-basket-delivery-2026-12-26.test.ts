import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain1153 (11:53 PKT 2026-12-26 live probe, PR #230 709ea4c,
 * base 8097c8fa local stack): 2P/2Pa/4F on HOME+WAG only.
 * Genuinely new:
 *  #7 WAG "dog car hammock aur cooling vest harness ki price
 *     mein kitna farq hai, konsa sasta hai?" bound Cat Window
 *     Hammock A$44.95 vs Dog Car Hammock A$79.95 ("farq A$35")
 *     — harness A$79.95 never priced; asked pair is equal
 *     (79.95/79.95, farq 0). The bare "hammock" token pulled
 *     the cat sibling in; species/context qualifiers in the
 *     ask (dog/car) must bind and exclude the conflicting
 *     sibling (cat/window).
 *  #8 WAG Arabic "كم سعر أرجوحة السيارة للكلاب؟" answered
 *     "The Cat Window Hammock is A$44.95." in English — wrong
 *     product, wrong language. Arabic qualifier nouns
 *     (السيارة car / للكلاب dogs) must bind the dog-car
 *     record and the reply must be Arabic.
 *  #5 WAG "1 cooling vest aur 1 dog car hammock lun to
 *     delivery samet total kitna hoga?" — shipping/dispatch/
 *     delivery dump hijacked the ask, both prices and the
 *     A$139.90 total dropped. Basket total with a delivery
 *     facet must give item prices, subtotal, delivery
 *     (free if listed) and grand total.
 * Guards (local-fixed classes, exact 1153 shapes):
 *  #1 constraint-fit 9,000 conv + 15 team Starter vs Pro —
 *     team facet must be addressed.
 *  #3 Pro-vs-Advanced KB-limit compare 20 vs 50, no false
 *     "koi feature farq listed nahi" overclaim.
 *  #4 negated demo + setup/coding info — no demo capture
 *     push after explicit "demo booking nahi chahiye".
 * Typed/class fixes, core-generic every tenant.
 */
const HOME_KB = [
  '[BurFlow] BurFlow — autonomous AI sales agent for websites. Embeddable chat widget, lead capture, analytics dashboard, human handoff.',
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Plan features] Starter features: 3,000 conversations / mo, 50 documents, 5 knowledge bases, 5 team members, Email support. Pro features: 10,000 conversations / mo, 200 documents, 20 knowledge bases, 20 team members, Advanced analytics, Priority support. Advanced features: 25,000 conversations / mo, 1,000 documents, 50 knowledge bases, 50 team members, Advanced controls, Dedicated support.',
  '[Setup and install] Setup time: most teams deploy in under 10 minutes — create a workspace, scan your website or add your documents, customize the widget, and paste the embed script on your site. The embed script works on any website including WordPress, WooCommerce, Shopify, Wix and custom sites.',
].join('\n\n');
const WAG_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia\nPrice: AUD 79.95\nVariant: M / Single | Price: AUD 79.95 | Availability: In stock',
  '[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95\nVariant: Default | Price: AUD 44.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95 | Availability: In stock',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n\n');
const FASH_KB = `[DEMO Maison Test Fashion Store] DEMO test store. Fashion clothing, prices in euros, shipping within Europe.

[Men Cotton Shirt] Product: Men Cotton Shirt
Price: EUR 19.95
Variant: M | Price: EUR 19.95 | Availability: In stock

[Women Cotton Shirt] Product: Women Cotton Shirt
Price: EUR 24.95
Variant: M | Price: EUR 24.95 | Availability: In stock

[Kids Cotton Shirt] Product: Kids Cotton Shirt
Price: EUR 14.95
Variant: M | Price: EUR 14.95 | Availability: In stock

[Linen Shirt] Product: Linen Shirt
Price: EUR 39.95
Variant: M | Price: EUR 39.95 | Availability: In stock

[Denim Jacket] Product: Denim Jacket
Price: EUR 79.95
Variant: M | Price: EUR 79.95 | Availability: In stock

[Shipping policy] Shipping costs EUR 4.95 flat per order. Shipping is free on orders over EUR 75. Delivery takes 3-5 business days.`;
const ELEC_KB = `[DEMO VoltEdge Test Electronics Store] DEMO test store. Consumer electronics, prices in US dollars, shipping within the United States.

[Wireless Headphones] Product: Wireless Headphones
Price: USD 89.99
Variant: Black | Price: USD 89.99 | Availability: In stock

[Wired Headphones] Product: Wired Headphones
Price: USD 49.99
Variant: Black | Price: USD 49.99 | Availability: In stock

[USB-C Cable] Product: USB-C Cable
Price: USD 12.99
Variant: Single | Price: USD 12.99 | Availability: In stock

[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Shipping is free on orders over USD 100. Delivery takes 2-4 business days.`;
const HOME: any = { companyName: 'BurFlow', businessType: 'saas', industry: 'SaaS' };
const WAG: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const FASH: any = { companyName: 'DEMO Maison Test Fashion Store', businessType: 'fashion', industry: 'Fashion store' };
const ELEC: any = { companyName: 'DEMO VoltEdge Test Electronics Store', businessType: 'electronics', industry: 'Electronics store' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}

describe('brain1153 #7/#8 sibling qualifier bind (dog/car vs cat/window)', () => {
  it('exact #7 hammock vs harness equal-price compare: both 79.95, farq 0, no cat sibling', async () => {
    const out = await ask('dog car hammock aur cooling vest harness ki price mein kitna farq hai, konsa sasta hai?', WAG_KB, WAG);
    console.log('S1 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/44\.95|Cat Window/i);
    expect(out.responseText).toMatch(/barabar|equal|same|koi farq nahi|farq[^.]*\b0\b|0\.00/i);
  });
  it('exact #8 Arabic dog car hammock price: Arabic reply, 79.95, no cat sibling', async () => {
    const out = await ask('كم سعر أرجوحة السيارة للكلاب؟', WAG_KB, WAG);
    console.log('S2 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/44\.95|Cat Window/i);
    expect(out.responseText).toMatch(/[\u0600-\u06FF]/);
  });
  it('variant Arabic cat window hammock still binds cat record in Arabic', async () => {
    const out = await ask('كم سعر أرجوحة النافذة للقطط؟', WAG_KB, WAG);
    console.log('S3 =>', out.responseText);
    expect(out.responseText).toMatch(/44\.95/);
    expect(out.responseText).not.toMatch(/79\.95/);
    expect(out.responseText).toMatch(/[\u0600-\u06FF]/);
  });
  it('variant EN cat window hammock vs dog car hammock compare keeps both', async () => {
    const out = await ask('cat window hammock aur dog car hammock ki price mein kitna farq hai?', WAG_KB, WAG);
    console.log('S4 =>', out.responseText);
    expect(out.responseText).toMatch(/44\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/35\.00|35\b/);
  });
  it('variant fashion men vs women cotton shirt compare excludes kids sibling', async () => {
    const out = await ask('men cotton shirt aur women cotton shirt ki price mein kitna farq hai, konsa sasta hai?', FASH_KB, FASH);
    console.log('S5 =>', out.responseText);
    expect(out.responseText).toMatch(/19\.95/);
    expect(out.responseText).toMatch(/24\.95/);
    expect(out.responseText).toMatch(/5\.00|sasta|cheaper/i);
    expect(out.responseText).not.toMatch(/14\.95|Kids|konsa wala/i);
  });
  it('variant electronics wired headphones price excludes wireless sibling', async () => {
    const out = await ask('wired headphones ki price kya hai?', ELEC_KB, ELEC);
    console.log('S6 =>', out.responseText);
    expect(out.responseText).toMatch(/49\.99/);
    expect(out.responseText).not.toMatch(/89\.99/);
  });
  it('variant dog car hammock single price never cat sibling', async () => {
    const out = await ask('dog car hammock ki price kya hai?', WAG_KB, WAG);
    console.log('S7 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/44\.95|Cat Window/i);
  });
  it('variant bare qualifier dog hammock binds dog-car record, never cat sibling', async () => {
    const out = await ask('dog hammock ki price kya hai?', WAG_KB, WAG);
    console.log('S8 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/44\.95|Cat Window/i);
  });
  it('variant bare qualifier cat hammock binds cat record, never dog sibling', async () => {
    const out = await ask('cat hammock ki price kya hai?', WAG_KB, WAG);
    console.log('S9 =>', out.responseText);
    expect(out.responseText).toMatch(/44\.95/);
    expect(out.responseText).not.toMatch(/79\.95|Dog Car/i);
  });
});

describe('brain1153 #5 mixed-basket delivery-samet total', () => {
  it('exact #5 vest + hammock delivery samet: 59.95 + 79.95, free delivery, total 139.90', async () => {
    const out = await ask('1 cooling vest aur 1 dog car hammock lun to delivery samet total kitna hoga?', WAG_KB, WAG);
    console.log('B1 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/139\.90/);
    expect(out.responseText).toMatch(/free|muft/i);
    expect(out.responseText).not.toMatch(/44\.95|Cat Window/i);
  });
  it('variant hammock + XL mat delivery samet total 144.90', async () => {
    const out = await ask('1 dog car hammock aur 1 XL cooling mat lun to delivery samet total kitna hoga?', WAG_KB, WAG);
    console.log('B2 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/144\.90/);
  });
  it('variant fashion linen + denim delivery samet: free over 75, total 119.90', async () => {
    const out = await ask('1 linen shirt aur 1 denim jacket lun to delivery samet total kitna hoga?', FASH_KB, FASH);
    console.log('B3 =>', out.responseText);
    expect(out.responseText).toMatch(/39\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/119\.90/);
    expect(out.responseText).not.toMatch(/don't have that in the details|temporarily unavailable/i);
  });
  it('variant fashion men shirt + kids shirt delivery samet: 19.95+14.95+4.95 shipping = 39.85', async () => {
    const out = await ask('1 men cotton shirt aur 1 kids cotton shirt lun to delivery samet total kitna hoga?', FASH_KB, FASH);
    console.log('B4 =>', out.responseText);
    expect(out.responseText).toMatch(/19\.95/);
    expect(out.responseText).toMatch(/14\.95/);
    expect(out.responseText).toMatch(/4\.95/);
    expect(out.responseText).toMatch(/39\.85/);
    expect(out.responseText).not.toMatch(/don't have that in the details|temporarily unavailable/i);
  });
  it('variant electronics wireless headphones + cable delivery samet: free over 100, total 102.98', async () => {
    const out = await ask('1 wireless headphones aur 1 USB-C cable lun to delivery samet total kitna hoga?', ELEC_KB, ELEC);
    console.log('B5 =>', out.responseText);
    expect(out.responseText).toMatch(/89\.99/);
    expect(out.responseText).toMatch(/12\.99/);
    expect(out.responseText).toMatch(/102\.98/);
    expect(out.responseText).not.toMatch(/don't have that in the details|temporarily unavailable/i);
    expect(out.responseText).not.toMatch(/49\.99/);
  });
});

describe('brain1153 guards #1/#3/#4 exact shapes', () => {
  it('guard #1 constraint-fit 9000 conv + 15 team: Pro verdict, team facet addressed', async () => {
    const out = await ask('agar meri shop par mahine mein 9000 conversations aati hain aur team 15 logon ki hai, to Starter plan chalega ya Pro lena parega, dono ki price bhi batao?', HOME_KB, HOME);
    console.log('G1 =>', out.responseText);
    expect(out.responseText).toMatch(/Pro/);
    expect(out.responseText).toMatch(/\$49|49/);
    expect(out.responseText).toMatch(/team/i);
    expect(out.responseText).toMatch(/\b20\b|\b15\b/);
  });
  it('guard #3 Pro vs Advanced KB limit compare: 20 vs 50, no false overclaim', async () => {
    const out = await ask('Pro aur Advanced plan mein knowledge base limit ka farq kitna hai, dono ki limits batao?', HOME_KB, HOME);
    console.log('G3 =>', out.responseText);
    expect(out.responseText).toMatch(/\b20\b/);
    expect(out.responseText).toMatch(/\b50\b/);
    expect(out.responseText).not.toMatch(/koi feature farq listed nahi|no (other )?feature difference/i);
  });
  it('guard #4 negated demo + setup/coding: info answered, no demo capture push', async () => {
    const out = await ask('mujhe demo booking nahi chahiye, sirf ye batao widget lagane mein kitna time lagta hai aur coding karni parti hai kya?', HOME_KB, HOME);
    console.log('G4 =>', out.responseText);
    expect(out.responseText).toMatch(/10 minutes|10 minute/i);
    expect(out.responseText).not.toMatch(/demo book kar dun|demo book karna|book a demo|demo booking kar/i);
  });
});
