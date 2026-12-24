import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/** Brain143 — 2026-12-24 live probe (ship 0907) defects:
 * 1) "vest aur cooling mat ... konsa behtar" pair vest vs
 *    vest-HARNESS bind hua (dono 59.95), cooling mat gira.
 * 2) "discount code ... 2-pack par kitni bachat" par
 *    Christmas Plush 3-Pack sale hijack, vest 2-pack
 *    bachat (99.95 vs 2x59.95=119.90, bachat 19.95) giri.
 * 3) Bowling ask par paw-cleaner price-per-unit dump
 *    honest decline se pehle.
 * 4) Pickleball ask par padel-court decline pehle.
 * Generic core: named dusri cheez apna distinguishing
 * token laye; pack bachat usi product ki jis ka pack
 * listed hai; vertical topic par unrelated product dump
 * nahi; har vertical sirf apna decline. */
const VEST = [
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Price: AUD 59.95 - AUD 99.95',
  'Variant: M / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
].join('\n');
const HARNESS = '[Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia\nPrice: AUD 59.95 - AUD 119.90\nVariant: Yellow / Single | Price: AUD 59.95\nVariant: Yellow / 2-Pack | Price: AUD 119.90';
const MAT = '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95';
const PLUSH = '[Christmas Plush Squeaky Toy 3-Pack] Product: Christmas Plush Squeaky Toy 3-Pack\nPrice: AUD 39.95\nDescription: Christmas Sale: A$24.95 (was A$39.95).\nVariant: Default | Price: AUD 39.95';
const PAW = '[Paw Cleaner Cup] Product: Paw Cleaner Cup\nPrice: AUD 24.95 - AUD 39.95\nDescription: Price per unit: A$19.98 per paw cleaner cup (2-pack, A$39.95).\nVariant: 2-Pack | Price: AUD 39.95';
const SHIPPING = '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days.';
const DUMP = [PLUSH, HARNESS, VEST, MAT, PAW, SHIPPING].join('\n\n');
const HOME = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff',
].join('\n\n');
function ask(message: string, dump: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => dump, getBusinessKnowledge: () => dump, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const W = (m: string) => ask(m, DUMP, { companyName: 'WagBreeze Australia', businessType: 'pet' });
const B = (m: string) => ask(m, HOME, { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' });
const CANNED = /temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;

describe('brain143 live-probe binding defects', () => {
  it('1 RU vest vs cooling mat: mat bind, harness nahi, ranking invent nahi', async () => {
    const o = await W('vest aur cooling mat mein konsa behtar hai, dono ki price batao?');
    expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).toMatch(/64\.95/);
    expect(o.responseText).toMatch(/cooling mat/i);
    expect(o.responseText).not.toMatch(/harness/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('1b EN vest or cooling mat which is better', async () => {
    const o = await W('which is better, the vest or the cooling mat? tell me both prices');
    expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).toMatch(/64\.95/);
    expect(o.responseText).not.toMatch(/harness/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('2 RU discount code + 2-pack bachat: vest 2-pack saving, plush hijack nahi', async () => {
    const o = await W('discount code hai kya, 2-pack par kitni bachat hoti hai?');
    expect(o.responseText).toMatch(/code[^.]{0,80}(nahi|not)|nahi[^.]{0,60}code/i);
    expect(o.responseText).toMatch(/99\.95/);
    expect(o.responseText).toMatch(/19\.95|119\.90/);
    expect(o.responseText).not.toMatch(/plush/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('2b EN discount code + 2-pack saving', async () => {
    const o = await W('is there a discount code, and how much do I save on the 2-pack?');
    expect(o.responseText).toMatch(/99\.95/);
    expect(o.responseText).toMatch(/19\.95|119\.90/);
    expect(o.responseText).not.toMatch(/plush/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('3 RU bowling: honest decline, paw-cleaner dump nahi', async () => {
    const o = await W('bowling milti hai kya, per person price kitna hai aur lane kitni der ke liye milti hai?');
    expect(o.responseText).toMatch(/bowling/i);
    expect(o.responseText).not.toMatch(/paw cleaner|19\.98/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('4 RU pickleball: sirf pickleball, padel dump nahi', async () => {
    const o = await W('pickleball court booking milti hai kya, paddle hire milta hai kya?');
    expect(o.responseText).toMatch(/pickleball/i);
    expect(o.responseText).not.toMatch(/padel/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard vest alone price', async () => {
    const o = await W('cooling vest ki price kya hai?');
    expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard mat alone price', async () => {
    const o = await W('cooling mat ki price kya hai?');
    expect(o.responseText).toMatch(/64\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard padel alone: padel decline, pickleball nahi', async () => {
    const o = await W('padel court booking milti hai kya, per person price kitna hai?');
    expect(o.responseText).toMatch(/padel/i);
    expect(o.responseText).not.toMatch(/pickleball/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard squash alone', async () => {
    const o = await W('squash court milta hai kya, per person price kitna hai aur racket hire shamil hai kya?');
    expect(o.responseText).toMatch(/squash/i);
    expect(o.responseText).not.toMatch(/padel|pickleball|paw cleaner/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard discount code alone: honest, code invent nahi', async () => {
    const o = await W('koi discount code hai kya?');
    expect(o.responseText).toMatch(/code/i);
    expect(o.responseText).not.toMatch(/WELCOME|STUDENT/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard plush price explicitly asked still works', async () => {
    const o = await W('Christmas plush toy ki price kya hai?');
    expect(o.responseText).toMatch(/39\.95|24\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard home tenant leak 0', async () => {
    const o = await B('vest aur cooling mat mein konsa behtar hai, dono ki price batao?');
    expect(o.responseText).not.toMatch(/59\.95|64\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
