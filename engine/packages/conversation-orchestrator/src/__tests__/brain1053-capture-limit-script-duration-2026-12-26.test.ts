import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain1053 (10:53 PKT 2026-12-26 live probe + visual, PR #230
 * 709ea4c, base 355fc49b local stack): 5P/8Pa/15F, 10 quota-429.
 * Genuinely new:
 *  #24 CONS explicit "booking nahi karni, sirf maloomat" still
 *     got name-capture push, coverage facet dropped.
 *  Visual HOME Advanced team+KB both refused "listed nahi"
 *     though homepage lists 50/50 (compound limit facets).
 *  Script nouns: أعضاء الفريق (#3 Arabic Advanced team 50
 *     dropped + demo push), قميص/كتان (#11 linen €39.95),
 *     بلوط (#17 oak £349), پرو (visual Urdu Pro $49+10,000).
 *  #8 Urdu fountain price landed + "price of billi is not
 *     listed" noise tail.
 *  #21 CONS 2 sessions US$300 exact, duration facet dropped.
 * Guards already local-fixed: pack qty6 A$299.85, compare team
 * facet, grand-total delivery-samet.
 * Typed/class fixes, core-generic every tenant.
 */
const HOME_KB = [
  '[BurFlow] BurFlow — autonomous AI sales agent for websites. Embeddable chat widget, lead capture, analytics dashboard, human handoff.',
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Plan features] Starter features: 3,000 conversations / mo, 50 documents, 5 knowledge bases, 5 team members, Email support. Pro features: 10,000 conversations / mo, 200 documents, 20 knowledge bases, 20 team members, Advanced analytics, Priority support. Advanced features: 25,000 conversations / mo, 1,000 documents, 50 knowledge bases, 50 team members, Advanced controls, Dedicated support.',
  '[Annual billing] Annual billing: Starter $278/year, Pro $470/year, Advanced $950/year, billed annually. Annual billing saves about 20% versus monthly billing.',
].join('\n\n');
const WAG_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Cat Water Fountain — Automatic Pet Water Dispenser] Product: Cat Water Fountain — Automatic Pet Water Dispenser\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n\n');
const FASH_KB = `[DEMO Maison Test Fashion Store] DEMO test store. Fashion clothing, prices in euros, shipping within Europe.

[Cotton T-Shirt] Product: Cotton T-Shirt
Price: EUR 19.95
Variant: M | Price: EUR 19.95 | Availability: In stock

[Linen Shirt] Product: Linen Shirt
Price: EUR 39.95
Variant: M | Price: EUR 39.95 | Availability: In stock

[Denim Jacket] Product: Denim Jacket
Price: EUR 79.95
Variant: M | Price: EUR 79.95 | Availability: In stock

[Shipping policy] Shipping costs EUR 4.95 flat per order. Shipping is free on orders over EUR 75. Delivery takes 3-5 business days.`;
const FURN_KB = `[DEMO Oakline Test Furniture Store] DEMO test store. Furniture, prices in pounds sterling, located in London, United Kingdom.

[Walnut Dining Table] Product: Walnut Dining Table
Price: GBP 429.00
Variant: Default | Price: GBP 429.00 | Availability: In stock

[Oak Dining Table] Product: Oak Dining Table
Price: GBP 349.00
Variant: Default | Price: GBP 349.00 | Availability: In stock

[Assembly service] Assembly service costs GBP 49 per item. Our team can assemble your furniture at home.

[Shipping policy] Delivery within the United Kingdom costs GBP 29 flat per order. Delivery is free on orders over GBP 500.`;
const CONS_KB = [
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy. Business consulting for small companies, prices in US dollars, working online worldwide.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
  '[Discovery Call] Service: Discovery Call\nPrice: USD 0.00\nDetails: Free 30 minute introductory call to understand your goals, no obligation.',
].join('\n\n');
const CONS_NODUR_KB = [
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy. Business consulting for small companies, prices in US dollars, working online worldwide.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: Video call with a senior consultant, written summary included.',
].join('\n\n');
const DENT_KB = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic. Dental treatments, prices in pounds sterling, located in London, United Kingdom.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination with X-rays if needed, 30 minutes.',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299.00\nDetails: Professional whitening treatment, one visit.',
].join('\n\n');
const HOME: any = { companyName: 'BurFlow', businessType: 'saas', industry: 'SaaS' };
const WAG: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const FASH: any = { companyName: 'DEMO Maison Test Fashion Store', businessType: 'fashion', industry: 'Fashion store' };
const FURN: any = { companyName: 'DEMO Oakline Test Furniture Store', businessType: 'furniture', industry: 'Furniture store' };
const CONS: any = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consultant', industry: 'Business consultant' };
const DENT: any = { companyName: 'DEMO BrightPath Test Dental Clinic', businessType: 'dental', industry: 'Dental clinic' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CAPTURE = /naam bata|apna naam|note kar deta|note kar leta|request note|book karna hai to|booking ke liye|your name|share your name/i;

describe('brain1053 #24 negated booking / info-only never capture-pushes, facet answers', () => {
  it('exact #24 coverage info, booking nahi: coverage answered, no capture', async () => {
    const out = await ask('sirf maloomat chahiye, booking nahi karni: strategy consultation session mein kya kya cover hota hai?', CONS_KB, CONS);
    console.log('C1 =>', out.responseText);
    expect(out.responseText).toMatch(/video call|written summary|senior consultant/i);
    expect(out.responseText).not.toMatch(CAPTURE);
  });
  it('variant EN info only do not book: what is covered', async () => {
    const out = await ask('I do not want to book, just information: what does the strategy consultation session cover?', CONS_KB, CONS);
    console.log('C2 =>', out.responseText);
    expect(out.responseText).toMatch(/video call|written summary|senior consultant/i);
    expect(out.responseText).not.toMatch(CAPTURE);
  });
  it('variant negated booking + duration info ask', async () => {
    const out = await ask('booking nahi karni, sirf ye batao strategy consultation session kitni dair ka hota hai?', CONS_KB, CONS);
    console.log('C3 =>', out.responseText);
    expect(out.responseText).toMatch(/one hour|1 hour|60 min/i);
    expect(out.responseText).not.toMatch(CAPTURE);
  });
  it('variant dental info-only negated booking: whitening details, no capture', async () => {
    const out = await ask('sirf maloomat chahiye, appointment book nahi karni: teeth whitening mein kya hota hai?', DENT_KB, DENT);
    console.log('C4 =>', out.responseText);
    expect(out.responseText).toMatch(/whitening/i);
    expect(out.responseText).not.toMatch(CAPTURE);
  });
});

describe('brain1053 visual HOME compound limit facets team+KB', () => {
  it('exact visual: Advanced 50 team + 50 knowledge bases, no listed-nahi', async () => {
    const out = await ask('Advanced plan mein kitne team members aur kitni knowledge bases milti hain?', HOME_KB, HOME);
    console.log('H1 =>', out.responseText);
    expect(out.responseText).toMatch(/50 team|team[^.]*\b50\b/i);
    expect(out.responseText).toMatch(/50 knowledge|knowledge bases[^.]*\b50\b/i);
    expect(out.responseText).not.toMatch(/listed nahi|not listed/i);
  });
  it('variant EN Advanced team + KB', async () => {
    const out = await ask('how many team members and knowledge bases does the Advanced plan include?', HOME_KB, HOME);
    console.log('H2 =>', out.responseText);
    expect(out.responseText).toMatch(/50 team|team[^.]*\b50\b/i);
    expect(out.responseText).toMatch(/50 knowledge|knowledge bases[^.]*\b50\b/i);
    expect(out.responseText).not.toMatch(/listed nahi|not listed/i);
  });
  it('variant Pro team+KB: 20 + 20', async () => {
    const out = await ask('Pro plan mein kitne team members aur kitni knowledge bases milti hain?', HOME_KB, HOME);
    console.log('H3 =>', out.responseText);
    expect(out.responseText).toMatch(/20 team|team[^.]*\b20\b/i);
    expect(out.responseText).toMatch(/20 knowledge|knowledge bases[^.]*\b20\b/i);
    expect(out.responseText).not.toMatch(/listed nahi|not listed/i);
  });
  it('variant Advanced documents+team compound', async () => {
    const out = await ask('Advanced plan mein kitne documents aur kitne team members milte hain?', HOME_KB, HOME);
    console.log('H4 =>', out.responseText);
    expect(out.responseText).toMatch(/1,?000 documents|documents[^.]*1,?000/i);
    expect(out.responseText).toMatch(/50 team|team[^.]*\b50\b/i);
    expect(out.responseText).not.toMatch(/listed nahi|not listed/i);
  });
});

describe('brain1053 script nouns', () => {
  it('exact #3 Arabic Advanced team members: 50, no demo push', async () => {
    const out = await ask('كم عدد أعضاء الفريق في خطة أدفانسد؟', HOME_KB, HOME);
    console.log('S1 =>', out.responseText);
    expect(out.responseText).toMatch(/\b50\b/);
    expect(out.responseText).not.toMatch(/demo book|book a demo|احجز/i);
  });
  it('exact #11 Arabic linen shirt €39.95', async () => {
    const out = await ask('كم سعر قميص الكتان؟', FASH_KB, FASH);
    console.log('S2 =>', out.responseText);
    expect(out.responseText).toMatch(/39\.95/);
  });
  it('exact #17 Urdu oak dining table £349', async () => {
    const out = await ask('بلوط کی کھانے والی میز کی قیمت کتنی ہے؟', FURN_KB, FURN);
    console.log('S3 =>', out.responseText);
    expect(out.responseText).toMatch(/349/);
    expect(out.responseText).not.toMatch(/429/);
  });
  it('visual Urdu Pro: $49 + 10,000 conversations', async () => {
    const out = await ask('پرو پلان کی قیمت کیا ہے اور اس میں کتنی گفتگو شامل ہیں؟', HOME_KB, HOME);
    console.log('S4 =>', out.responseText);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).toMatch(/10,?000/);
    expect(out.responseText).not.toMatch(/shamil hai ya extra|Trial:|team se connect/i);
  });
  it('variant Arabic Pro team members: 20', async () => {
    const out = await ask('كم عدد أعضاء الفريق في خطة برو؟', HOME_KB, HOME);
    console.log('S5 =>', out.responseText);
    expect(out.responseText).toMatch(/\b20\b/);
  });
});

describe('brain1053 #8 Urdu fountain no noise tail', () => {
  it('exact #8: A$79.95, no billi not-listed tail', async () => {
    const out = await ask('بلی کے پانی والے فاؤنٹین کی قیمت کتنی ہے؟', WAG_KB, WAG);
    console.log('N1 =>', out.responseText);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/billi|not in the listed|not listed/i);
  });
  it('variant Urdu vest price no noise tail', async () => {
    const out = await ask('کتے کی کولنگ ویسٹ کی قیمت کتنی ہے؟', WAG_KB, WAG);
    console.log('N2 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/not in the listed|not listed/i);
  });
});

describe('brain1053 #21 duration facet beside total', () => {
  it('exact #21: US$300 + duration one hour', async () => {
    const out = await ask('2 strategy consultation session lun to total kitna hoga aur har session kitni dair ka hota hai?', CONS_KB, CONS);
    console.log('D1 =>', out.responseText);
    expect(out.responseText).toMatch(/300/);
    expect(out.responseText).toMatch(/one hour|1 hour|60 min/i);
  });
  it('variant EN 3 sessions total + duration', async () => {
    const out = await ask('if I take 3 strategy consultation sessions what is the total and how long is each session?', CONS_KB, CONS);
    console.log('D2 =>', out.responseText);
    expect(out.responseText).toMatch(/450/);
    expect(out.responseText).toMatch(/one hour|1 hour|60 min/i);
  });
  it('variant duration not in KB: honest not-listed beside total, never invented', async () => {
    const out = await ask('2 strategy consultation session lun to total kitna hoga aur har session kitni dair ka hota hai?', CONS_NODUR_KB, CONS);
    console.log('D3 =>', out.responseText);
    expect(out.responseText).toMatch(/300/);
    expect(out.responseText).toMatch(/duration|dair/i);
    expect(out.responseText).toMatch(/not listed|listed nahi|confirm/i);
    expect(out.responseText).not.toMatch(/one hour|1 hour|60 min/i);
  });
  it('variant single session price+duration', async () => {
    const out = await ask('strategy consultation session ki price kitni hai aur ye kitni dair ka hota hai?', CONS_KB, CONS);
    console.log('D4 =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).toMatch(/one hour|1 hour|60 min/i);
  });
});

describe('brain1053 guards already local-fixed', () => {
  it('guard pack qty6 cheapest samet A$299.85', async () => {
    const out = await ask('mujhe 6 cooling vest chahiye, delivery samet sab se sasta total kitna hoga?', WAG_KB, WAG);
    console.log('G1 =>', out.responseText);
    expect(out.responseText).toMatch(/299\.85/);
    expect(out.responseText).not.toMatch(/359\.70/);
  });
  it('guard compare team facet Starter vs Pro 5 vs 20', async () => {
    const out = await ask('Starter aur Pro plan mein asal farq kya hai, team members aur conversations dono batao?', HOME_KB, HOME);
    console.log('G2 =>', out.responseText);
    expect(out.responseText).toMatch(/5 team|team[^.]*\b5\b/i);
    expect(out.responseText).toMatch(/20 team|team[^.]*\b20\b/i);
    expect(out.responseText).not.toMatch(/koi feature farq .*listed nahi/i);
  });
  it('guard grand-total delivery-samet oak assembly+delivery £427', async () => {
    const out = await ask('oak dining table assembly aur delivery samet total kitna parega?', FURN_KB, FURN);
    console.log('G3 =>', out.responseText);
    expect(out.responseText).toMatch(/427/);
  });
});
