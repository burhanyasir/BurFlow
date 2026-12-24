import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/** Brain138 — 2026-12-24 06:32 PKT Team1 allotment:
 * Brain135 compound ke baad agli generic typed-partial
 * class: comparison facet binding + discount saving facet.
 * Conditional (Brain72 conditionalConsequenceCompletion)
 * aur negation/correction pehle se hain — grep verify.
 * Reproduce (base 2afb573c, brain12 ke 4 pre-existing
 * fails har run mein note): "cooling vest aur cooling
 * mat konsa better" par pair vest+BUNDLE bind hota tha
 * (dono 'vest' token share), mat 64.95 gir jata tha;
 * discount code ask par honest not-listed magar KB ki
 * listed sale/2-pack bachat facet gir jati thi.
 * Generic core: comparison pair har item ka apna
 * mentioned distinguishing token laye (shared token wala
 * dusra item asal named dusri cheez ko na dhakay),
 * discount par listed sale/2-pack bachat quote, code
 * kabhi invent/confirm nahi, dono tenants shapes. */
const VEST = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Price: AUD 59.95 - AUD 99.95',
  'Variant: M / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Compare-at price: AUD 139.95 | Availability: In stock',
].join('\n');
const BUNDLE = '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90\nVariant: Default | Price: AUD 74.90';
const MAT = '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95';
const BANDANA = '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95';
const SALE = '[Christmas Sale — WagBreeze Australia] Christmas Sale is on now. Sale prices are listed on each product page.';
const SHIPPING = '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days.';
const RANKED = [BUNDLE, VEST].join('\n\n');
const DUMP = [BUNDLE, VEST, MAT, BANDANA, SALE, SHIPPING].join('\n\n');
const HOME = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
function ask(message: string, dump: string, profile: any, ranked?: string) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => ranked ?? dump, getBusinessKnowledge: () => dump, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const W = (m: string) => ask(m, DUMP, { companyName: 'WagBreeze Australia', businessType: 'pet' }, RANKED);
const B = (m: string) => ask(m, HOME, { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' });
const CANNED = /temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;

describe('brain138 comparison binding + discount saving facet', () => {
  it('W RU vest vs mat: mat bind, bundle nahi', async () => {
    const o = await W('cooling vest aur cooling mat mein se konsa better hai? dono ka farq batao');
    expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).toMatch(/64\.95/);
    expect(o.responseText).not.toMatch(/bundle/i);
    expect(o.responseText).not.toMatch(/84\.95|74\.90/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('W EN vest vs mat: mat bind, bundle nahi', async () => {
    const o = await W('which is better, the cooling vest or the cooling mat? what is the difference?');
    expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).toMatch(/64\.95/);
    expect(o.responseText).not.toMatch(/bundle/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('W EN vest vs bandana: bandana bind, bundle price nahi', async () => {
    const o = await W('cooling vest vs cooling bandana, which is cheaper?');
    expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).toMatch(/24\.95/);
    expect(o.responseText).not.toMatch(/74\.90/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('W guard explicit bundle vs mat: bundle apni price par', async () => {
    const o = await W('cooling vest bundle aur cooling mat mein se konsa better hai?');
    expect(o.responseText).toMatch(/74\.90/);
    expect(o.responseText).toMatch(/64\.95/);
    expect(o.responseText).not.toMatch(/84\.95/);
  });
  it('W RU discount code: honest + listed sale/2-pack bachat', async () => {
    const o = await W('koi discount code hai? WELCOME10 chalega?');
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/WELCOME10[^.]{0,40}(chalega|works|listed hai|valid)/i);
    expect(o.responseText).toMatch(/code[^.]{0,60}(nahi|not)|nahi[^.]{0,40}code/i);
    expect(o.responseText).toMatch(/sale|2-pack|bachat/i);
  });
  it('W EN discount code: honest + listed saving', async () => {
    const o = await W('do you have a discount code? does WELCOME10 work?');
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/WELCOME10[^.]{0,40}(works|is listed|valid)/i);
    expect(o.responseText).toMatch(/sale|2-pack|saving/i);
  });
  it('H EN Starter vs Advanced: dono amounts + limits', async () => {
    const o = await B('Starter vs Advanced, what is the difference?');
    expect(o.responseText).toMatch(/\$29/);
    expect(o.responseText).toMatch(/\$99/);
    expect(o.responseText).not.toMatch(/59\.95|vest/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('H RU Pro vs Advanced farq: dono amounts', async () => {
    const o = await B('Pro aur Advanced mein farq kya hai, konsa behtar hai?');
    expect(o.responseText).toMatch(/\$49/);
    expect(o.responseText).toMatch(/\$99/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('H discount code: KB mein sale nahi, honest, code invent nahi', async () => {
    const o = await B('koi discount code hai? STUDENT20 chalega?');
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/STUDENT20[^.]{0,40}(chalega|works|listed hai|valid)/i);
    expect(o.responseText).not.toMatch(/59\.95|free shipping/i);
  });
  it('guards: single price + cross-tenant leak 0', async () => {
    const s = await W('How much is the dog cooling vest?');
    expect(s.responseText).toMatch(/59\.95/);
    expect(s.responseText).not.toMatch(/\$29|\$49/);
    const o = await B('cooling vest aur cooling mat mein konsa better hai?');
    expect(o.responseText).not.toMatch(/59\.95|64\.95/);
  });
});
