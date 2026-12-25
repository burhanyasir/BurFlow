import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { compoundTwoQuestionCompletion } from '../advanced-sales';

// Live probe 2026-12-25 19:53 PKT (PR #228 6e901b7), attribute /
// spec facet class, three instances:
// (a) ELEC "laptop ki battery kitne ghante chalti hai aur price
//     kya hai?" -> garbled "Laptop le kar baith kar kaam karna
//     aur wifi yahan listed nahi hai" (battery facet garbled,
//     price facet dropped; laptop itself is not a listed
//     product — only a Laptop Stand is).
// (b) DENT "teeth whitening ke baad dard hota hai kya?" ->
//     dump "Yahan ye listed hai: Service: Teeth Whitening."
//     (side-effect facet answered by a record dump).
// (c) WAG "cooling vest garmi mein kutte ko thanda rakhega?
//     price bhi bata dein" -> price only A$59.95, efficacy
//     facet silent.
// Typed attribute facet, core/generic: a spec / efficacy /
// side-effect facet is answered from the named record's listed
// substance when present, else a facet-named honest — never a
// dump, garble or silence — and a compound other facet (price)
// is still answered bound to the named product/service. No
// invented specs or medical claims, RU + EN.

const ELEC = `[DEMO VoltEdge Test Electronics Store] DEMO test store for BurFlow evaluation. This is a demo store, not a real shop. Consumer electronics, prices in US dollars, shipping within the United States.

[Wireless Headphones] Product: Wireless Headphones
Price: USD 89.99
Variant: Black | Price: USD 89.99 | Availability: In stock
Details: Bluetooth over-ear headphones, battery life up to 40 hours per charge.

[Laptop Stand] Product: Laptop Stand
Price: USD 39.99
Variant: Default | Price: USD 39.99 | Availability: In stock

[Mechanical Keyboard] Product: Mechanical Keyboard
Price: USD 119.99
Variant: Default | Price: USD 119.99 | Availability: In stock

[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Shipping is free on orders over USD 100. Delivery takes 2-4 business days. We ship to US addresses only.

[Warranty policy] All electronics include a 2-year warranty covering manufacturing defects. Returns are accepted within 30 days of delivery for a full refund.`;
const ELEC_LAPTOP = ELEC.replace(
  '[Laptop Stand] Product: Laptop Stand\nPrice: USD 39.99\nVariant: Default | Price: USD 39.99 | Availability: In stock',
  '[Laptop] Product: Laptop\nPrice: USD 899.99\nVariant: Default | Price: USD 899.99 | Availability: In stock\nDetails: 14 inch laptop, battery life up to 10 hours per charge.',
);
const DENT = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic for BurFlow evaluation. Dental treatments, prices in pounds sterling, located in London.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination with X-rays if needed, 30 minutes.',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299.00\nDetails: In-chair whitening, one session.',
  '[Opening hours and appointments] We are open Monday to Friday, 9am to 5pm. Appointments can be requested through this chat.',
  '[Emergency guidance] For severe tooth pain, swelling, or a knocked-out tooth, contact us as early as possible in the morning for a same-day emergency slot.',
].join('\n\n');
const DENT_SENS = DENT.replace(
  'Details: In-chair whitening, one session.',
  'Details: In-chair whitening, one session. Mild sensitivity or discomfort may occur for a day after whitening.',
);
const WAG = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Wrong-size exchange within 30 days.',
].join('\n\n');
const WAG_EFF = WAG.replace(
  'Variant: M / Single | Price: AUD 59.95',
  'Variant: M / Single | Price: AUD 59.95\nDetails: Wet the vest and wring it out; it helps keep your dog cool in hot weather.',
);

function provider(kb: string): any {
  return {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null,
    resolveTopic: () => null,
  };
}
async function ask(message: string, kb: string, profile: any) {
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const out: any = await processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider(kb), businessProfile: profile,
  } as any);
  return out.responseText as string;
}
const E = { companyName: 'DEMO VoltEdge', businessType: 'electronics', industry: 'E-commerce' };
const D = { companyName: 'DEMO BrightPath', businessType: 'dental', industry: 'Dental clinic' };
const W = { companyName: 'WagBreeze', businessType: 'pet', industry: 'E-commerce' };
const seg = (c: any) => `${c?.prepend || ''} ${c?.append || ''} ${c?.replace || ''}`;

describe('spec-facet 1953 (a): battery spec + price compound', () => {
  it('exact live ELEC: battery honest + laptop price honest, no stand price, no garble', async () => {
    const a = await ask('laptop ki battery kitne ghante chalti hai aur price kya hai?', ELEC, E);
    expect(a).toMatch(/battery/i);
    expect(a).toMatch(/battery[^.]{0,90}listed nahi|listed nahi[^.]{0,90}battery/i);
    expect(a).toMatch(/laptop[^.]{0,60}price[^.]{0,60}listed nahi|price[^.]{0,60}listed nahi/i);
    expect(a).not.toContain('39.99');
    expect(a).not.toContain('89.99');
    expect(a).not.toMatch(/wifi|baith kar/i);
    expect(a).not.toMatch(/\b40\s*(hours|ghante)\b/i);
  });
  it('EN compound: battery honest + laptop price honest', async () => {
    const a = await ask('How long does the laptop battery last, and what is the price?', ELEC, E);
    expect(a).toMatch(/battery[^.]{0,90}(not listed|not in the listed)|(not listed|not in the listed)[^.]{0,90}battery/i);
    expect(a).toMatch(/price[^.]{0,60}(not listed|not in the listed)/i);
    expect(a).not.toContain('39.99');
    expect(a).not.toMatch(/\b40\s*hours\b/i);
  });
  it('listed spec quoted: laptop battery 10 hours + price 899.99', async () => {
    const a = await ask('laptop ki battery kitne ghante chalti hai aur price kya hai?', ELEC_LAPTOP, E);
    expect(a).toMatch(/\b10\s*(hours|ghante)\b/i);
    expect(a).toContain('899.99');
    expect(a).not.toMatch(/listed nahi|not listed/i);
  });
  it('generic listed spec: headphones battery 40 hours + price 89.99', async () => {
    const a = await ask('headphones ki battery kitne ghante chalti hai aur price kya hai?', ELEC, E);
    expect(a).toMatch(/\b40\s*(hours|ghante)\b/i);
    expect(a).toContain('89.99');
  });
  it('lone typed battery ask: facet honest, not canned/garble', async () => {
    const a = await ask('laptop ki battery kitne ghante chalti hai?', ELEC, E);
    expect(a).toMatch(/battery[^.]{0,90}listed nahi|listed nahi[^.]{0,90}battery/i);
    expect(a).not.toMatch(/ye tafseel mere paas/i);
  });
  it('completion unit: garble answer replaced by both facets', () => {
    const c = compoundTwoQuestionCompletion(
      'laptop ki battery kitne ghante chalti hai aur price kya hai?', ELEC, 'roman-urdu',
      'Laptop le kar baith kar kaam karna aur wifi yahan listed nahi hai.');
    expect(c?.replace || '').toMatch(/battery/i);
    expect(c?.replace || '').toMatch(/listed nahi/i);
    expect(c?.replace || '').not.toContain('39.99');
  });
});

describe('spec-facet 1953 (b): side-effect facet', () => {
  it('exact live DENT: dard honest, no Service dump, no medical claim', async () => {
    const a = await ask('teeth whitening ke baad dard hota hai kya?', DENT, D);
    expect(a).toMatch(/(dard|pain|sensitivity)[^.]{0,100}listed nahi|listed nahi[^.]{0,100}(dard|pain|sensitivity)/i);
    expect(a).not.toMatch(/Service:\s*Teeth Whitening/i);
    expect(a).not.toMatch(/dard nahi hota|pain nahi|no pain|painless/i);
  });
  it('EN side-effect: pain honest, no dump', async () => {
    const a = await ask('Does teeth whitening hurt afterwards?', DENT, D);
    expect(a).toMatch(/(pain|hurt|sensitivity|discomfort)[^.]{0,100}(not listed|not in the listed)|(not listed|not in the listed)[^.]{0,100}(pain|hurt|sensitivity|discomfort)/i);
    expect(a).not.toMatch(/Service:\s*Teeth Whitening/i);
  });
  it('listed side-effect quoted: sensitivity line, no honest contradiction', async () => {
    const a = await ask('teeth whitening ke baad dard hota hai kya?', DENT_SENS, D);
    expect(a).toMatch(/sensitivity|discomfort/i);
    expect(a).not.toMatch(/listed nahi|not listed/i);
  });
  it('side-effect + price compound: honest + whitening price 299', async () => {
    const a = await ask('teeth whitening ke baad dard hota hai kya, aur price kya hai?', DENT, D);
    expect(a).toMatch(/(dard|pain|sensitivity)[^.]{0,100}listed nahi|listed nahi[^.]{0,100}(dard|pain|sensitivity)/i);
    expect(a).toContain('299');
  });
  it('completion unit: dump replaced by side-effect honest', () => {
    const c = compoundTwoQuestionCompletion(
      'teeth whitening ke baad dard hota hai kya?', DENT, 'roman-urdu',
      'Yahan ye listed hai: Service: Teeth Whitening.');
    expect(c?.replace || '').toMatch(/dard|pain|sensitivity/i);
    expect(c?.replace || '').toMatch(/listed nahi/i);
  });
});

describe('spec-facet 1953 (c): efficacy facet beside price', () => {
  it('exact live WAG: efficacy honest + vest price 59.95', async () => {
    const a = await ask('cooling vest garmi mein kutte ko thanda rakhega? price bhi bata dein', WAG, W);
    expect(a).toContain('59.95');
    expect(a).toMatch(/(thanda|cool)[^.]{0,110}listed nahi|listed nahi[^.]{0,110}(thanda|cool)/i);
  });
  it('EN efficacy + price: honest + 59.95', async () => {
    const a = await ask('Will the cooling vest keep my dog cool in the heat? And what is the price?', WAG, W);
    expect(a).toContain('59.95');
    expect(a).toMatch(/(cool)[^.]{0,110}(not listed|not in the listed)|(not listed|not in the listed)[^.]{0,110}(cool)/i);
  });
  it('listed efficacy quoted + price, no honest contradiction', async () => {
    const a = await ask('cooling vest garmi mein kutte ko thanda rakhega? price bhi bata dein', WAG_EFF, W);
    expect(a).toContain('59.95');
    expect(a).toMatch(/helps keep|keep your dog cool/i);
    expect(a).not.toMatch(/listed nahi|not listed/i);
  });
  it('lone efficacy ask: facet honest, not canned', async () => {
    const a = await ask('cooling vest kutte ko thanda rakhega kya?', WAG, W);
    expect(a).toMatch(/(thanda|cool)[^.]{0,110}listed nahi|listed nahi[^.]{0,110}(thanda|cool)/i);
    expect(a).not.toMatch(/ye tafseel mere paas/i);
  });
  it('completion unit: price-only answer gains efficacy honest', () => {
    const t = seg(compoundTwoQuestionCompletion(
      'cooling vest garmi mein kutte ko thanda rakhega? price bhi bata dein', WAG, 'roman-urdu',
      'Dog Cooling Vest Australia ki price A$59.95 listed hai.'));
    expect(t).toMatch(/thanda|cool/i);
    expect(t).toMatch(/listed nahi/i);
    expect(t).not.toContain('59.95');
  });
});

describe('spec-facet 1953 neighbours', () => {
  it('already-covered battery+price answer: no duplicate segment', () => {
    const c = compoundTwoQuestionCompletion(
      'laptop ki battery kitne ghante chalti hai aur price kya hai?', ELEC_LAPTOP, 'roman-urdu',
      'Laptop ki battery life listed hai: up to 10 hours per charge. Laptop ki price US$899.99 listed hai.');
    expect(seg(c)).not.toMatch(/listed nahi/i);
    expect(seg(c)).not.toContain('899.99');
  });
  it('already-covered efficacy answer: no duplicate honest', () => {
    const c = compoundTwoQuestionCompletion(
      'cooling vest garmi mein kutte ko thanda rakhega? price bhi bata dein', WAG, 'roman-urdu',
      'Vest kutte ko thanda rakhega ya nahi, ye efficacy yahan listed nahi hai. Dog Cooling Vest ki price A$59.95 listed hai.');
    expect(seg(c)).not.toMatch(/listed nahi/i);
  });
  it('neighbour warranty+price compound untouched', async () => {
    const a = await ask('keyboard ki price aur warranty dono bata dein', ELEC, E);
    expect(a).toContain('119.99');
    expect(a).toMatch(/2-year|2 saal/i);
    expect(a).not.toMatch(/listed nahi/i);
  });
  it('neighbour emergency pain ask not hijacked by side-effect facet', async () => {
    const a = await ask('mere daant mein shadeed dard hai, emergency slot milega?', DENT, D);
    expect(a).toMatch(/emergency|same-day/i);
    expect(a).not.toMatch(/side-effect|dard hota hai ya nahi[^.]{0,60}listed nahi/i);
  });
});
