import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/** Brain146 — 2026-12-24 live probe (ship 11:01, PR #215)
 * defects:
 * 1) FAIL compound vest price + free shipping + exchange
 *    got only the timeout handoff deflection ("Would you
 *    like me to have someone from our team reach out..."),
 *    no answer at all (20.1s, ceiling fallback).
 * 2) PARTIAL discount code + 2-pack bachat: code decline
 *    honest, but 2-pack saving declined not-listed even
 *    though Brain143 pack scan exists — live KB shapes
 *    (records joined without blank lines, pack as its own
 *    product, variant wording variants) miss the scan.
 * 3) PARTIAL pickleball + paddle hire: "paddle" hijacked
 *    by the Paddle payment-provider decline first.
 * 4) PARTIAL homepage collect+why: both halves not-listed
 *    with no substance, though BurFlow's own privacy page
 *    lists what is collected and how data is used.
 * Generic core: handoff deflection never replaces
 * answerable halves; pack saving bound to the product
 * whose pack is listed, in whatever listed shape; sport
 * paddle is equipment, not a payment provider; privacy
 * facets quoted from the tenant's own listed lines. */
const VEST = [
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia',
  'Price: AUD 59.95 - AUD 99.95',
  'Variant: M / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
].join('\n');
const HARNESS = '[Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia\nPrice: AUD 59.95 - AUD 119.90\nVariant: Yellow / Single | Price: AUD 59.95\nVariant: Yellow / 2-Pack | Price: AUD 119.90';
const SHIPPING = '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days.';
const RETURNS = '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free.';
const WAG = [HARNESS, VEST, SHIPPING, RETURNS].join('\n\n');
// Live dump shape: chunk records joined with single
// newlines, no blank line between products.
const WAG_JOINED = [HARNESS, VEST, SHIPPING, RETURNS].join('\n');
// Pack listed as its own product beside the single.
const WAG_PACK_PRODUCT = [
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M | Price: AUD 59.95',
  '[Dog Cooling Vest Australia 2-Pack] Product: Dog Cooling Vest Australia 2-Pack\nPrice: AUD 99.95\nVariant: M | Price: AUD 99.95',
  SHIPPING,
].join('\n\n');
// Variant wording shapes a real catalogue uses.
const WAG_PACK_WORDING = [
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia',
  'Price: AUD 59.95 - AUD 99.95',
  'Variant: M / 1 Vest | Price: AUD 59.95',
  'Variant: M / 2 Vests | Price: AUD 99.95',
].join('\n') + '\n\n' + SHIPPING;
const WAG_NO_PACK = [
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M | Price: AUD 59.95',
  SHIPPING,
].join('\n\n');
const HOME = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff',
].join('\n\n');
function ask(message: string, dump: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => dump, getBusinessKnowledge: () => dump, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const W = (m: string, dump = WAG) => ask(m, dump, { companyName: 'WagBreeze Australia', businessType: 'pet' });
const B = (m: string) => ask(m, HOME, { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' });
const CANNED = /temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const HANDOFF_ONLY = /have someone from our team reach out|connect you with our team who can help|not fully confident/i;

describe('brain146 live-probe 1101 defects', () => {
  it('1 exact live compound: price + free shipping + exchange all answered', async () => {
    const o = await W('cooling vest ki price kya hai aur shipping free hai ya nahi, exchange ho jayega kya?');
    expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).toMatch(/free shipping|shipping free/i);
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/30 days|return postage|replacement/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('1b timeout fallback composes deterministic answer, never handoff-only', async () => {
    const brain: any = await import('../conversation-brain');
    expect(typeof brain.buildTimeoutFallback).toBe('function');
    const provider: any = { hasOwnKnowledge: () => true, getBusinessKnowledge: () => WAG };
    const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
    const o = brain.buildTimeoutFallback({
      message: 'cooling vest ki price kya hai aur shipping free hai ya nahi, exchange ho jayega kya?',
      responseText: '', legacyMemory: memory, tenantId: 't',
      knowledgeBaseProvider: provider,
      businessProfile: { companyName: 'WagBreeze Australia', businessType: 'pet' },
    });
    expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).toMatch(/free shipping|shipping free/i);
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).not.toMatch(HANDOFF_ONLY);
  });
  it('1c timeout fallback with no KB keeps honest handoff', async () => {
    const brain: any = await import('../conversation-brain');
    expect(typeof brain.buildTimeoutFallback).toBe('function');
    const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
    const o = brain.buildTimeoutFallback({
      message: 'cooling vest ki price kya hai?', responseText: '',
      legacyMemory: memory, tenantId: 't',
      knowledgeBaseProvider: { hasOwnKnowledge: () => false, getBusinessKnowledge: () => '' },
      businessProfile: { companyName: 'WagBreeze Australia', businessType: 'pet' },
    });
    expect(o.responseText).not.toMatch(/59\.95/);
    expect(o.responseText.length).toBeGreaterThan(10);
  });
  it('2 exact live discount + 2-pack bachat, records joined single-newline', async () => {
    const o = await W('discount code hai kya, 2-pack par kitni bachat hoti hai?', WAG_JOINED);
    expect(o.responseText).toMatch(/code[^.]{0,80}(nahi|not)|nahi[^.]{0,60}code/i);
    expect(o.responseText).toMatch(/99\.95/);
    expect(o.responseText).toMatch(/19\.95|119\.90/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('2b pack listed as its own product: saving bound to that product', async () => {
    const o = await W('discount code hai kya, 2-pack par kitni bachat hoti hai?', WAG_PACK_PRODUCT);
    expect(o.responseText).toMatch(/99\.95/);
    expect(o.responseText).toMatch(/19\.95|119\.90/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('2c variant wording "1 Vest / 2 Vests": saving still bound', async () => {
    const o = await W('discount code hai kya, 2-pack par kitni bachat hoti hai?', WAG_PACK_WORDING);
    expect(o.responseText).toMatch(/99\.95/);
    expect(o.responseText).toMatch(/19\.95|119\.90/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('2d guard: no pack listed anywhere — honest, saving invent nahi', async () => {
    const o = await W('discount code hai kya, 2-pack par kitni bachat hoti hai?', WAG_NO_PACK);
    expect(o.responseText).toMatch(/code/i);
    expect(o.responseText).not.toMatch(/99\.95|19\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('3 exact live pickleball: paddle equipment, payment decline nahi', async () => {
    const o = await W('pickleball court booking milti hai kya, paddle hire milta hai kya?');
    expect(o.responseText).toMatch(/pickleball/i);
    expect(o.responseText).not.toMatch(/payment methods|Paddle se payment|payment through Paddle/i);
    expect(o.responseText).not.toMatch(/padel/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('3b guard: genuine Paddle payment question still named', async () => {
    const o = await B('do you accept Paddle?');
    expect(o.responseText).toMatch(/paddle/i);
    expect(o.responseText).not.toMatch(CANNED);
    const o2 = await W('Paddle se payment hoti hai kya?');
    expect(o2.responseText).toMatch(/paddle/i);
    expect(o2.responseText).not.toMatch(CANNED);
  });
  it('3c guard: padel alone, squash alone unchanged', async () => {
    const p = await W('padel court booking milti hai kya, per person price kitna hai?');
    expect(p.responseText).toMatch(/padel/i);
    expect(p.responseText).not.toMatch(/pickleball|payment methods/i);
    const s = await W('squash court milta hai kya, per person price kitna hai aur racket hire shamil hai kya?');
    expect(s.responseText).toMatch(/squash/i);
    expect(s.responseText).not.toMatch(/padel|pickleball|payment methods/i);
  });
  it('4 exact live homepage collect+why: listed substance both halves', async () => {
    const o = await B('What personal information do you collect and why?');
    expect(o.responseText).toMatch(/collect/i);
    expect(o.responseText).toMatch(/account data|name, email|conversation data|lead details/i);
    expect(o.responseText).toMatch(/why|purpose|used to|deliver replies|operate/i);
    expect(o.responseText).not.toMatch(/that is not listed here/i);
    expect(o.responseText).not.toMatch(/59\.95|vest/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('4b guard: customer SaaS tenant gets no BurFlow privacy facts', async () => {
    const o = await ask('What personal information do you collect and why?', HOME,
      { companyName: 'Acme Clinics', domain: 'acme.example', businessType: 'SaaS' });
    expect(o.responseText).not.toMatch(/account data \(name|lead inbox|workspace owner/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('4c guard: homepage sell + safe compounds keep substance', async () => {
    const sell = await B('What personal data do you collect from me and do you sell it?');
    expect(sell.responseText).toMatch(/collect/i);
    expect(sell.responseText).toMatch(/sell/i);
    expect(sell.responseText).not.toMatch(CANNED);
    const safe = await B('Is my customer data safe with you? Do you sell it?');
    expect(safe.responseText).toMatch(/safe|security/i);
    expect(safe.responseText).toMatch(/sell/i);
    expect(safe.responseText).not.toMatch(CANNED);
  });
});
