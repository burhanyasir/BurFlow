import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/** Brain135 — 2026-12-24 04:32 PKT Team1 allotment:
 * privacy/install parity (886760db) ke baad agli generic
 * typed-partial class: compound/multi-intent facet drop.
 * Reproduce (base 05e5d5c0): W "How much is the vest, is
 * shipping free, and can I exchange it if the size is
 * wrong?" sirf exchange; W RU "vest ki price kya hai aur
 * shipping free hai ya nahi?" sirf price (ya-nahi negation
 * samjha gaya); H "What are the pricing plans and how do
 * I install it?" sirf install, plans drop; H "How much
 * is the Pro plan and can I cancel anytime?" cancel quote
 * magar Pro $49 drop ($0 dekh kar pricing covered samjha);
 * H RU "website par kaise lagana hai aur plans kitne ke
 * hain?" steps decline + plans drop. Root: Brain71
 * compound completer mein how-much/kitne price clause,
 * exchange/install/cancel-anytime/stock topics hi nahi
 * thay, planPricing detection tang thi. Generic core:
 * har asked facet own-KB quote ya facet-named honest,
 * invented fact kabhi nahi, dono tenants shapes. */
const LIVE = [
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
  '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days.',
  '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free.'].join('\n\n');
const HOME = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
function ask(message: string, dump: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => dump, getBusinessKnowledge: () => dump, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const W = (m: string) => ask(m, LIVE, { companyName: 'WagBreeze Australia', businessType: 'pet' });
const B = (m: string) => ask(m, HOME, { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' });
const CANNED = /temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;

describe('brain135 compound facet parity', () => {
  it('W compound EN price+shipping+exchange: teeno facets', async () => {
    const o = await W('How much is the vest, is shipping free, and can I exchange it if the size is wrong?');
    expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).toMatch(/shipping is free|free shipping|shipping free/i);
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/30 days|30 din/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('W compound RU price+shipping ya-nahi: shipping facet drop nahi', async () => {
    const o = await W('vest ki price kya hai aur shipping free hai ya nahi?');
    expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).toMatch(/shipping free|free shipping|shipping is free/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('W compound EN stock+price: stock facet confirm', async () => {
    const o = await W('Is the medium vest in stock and how much is it with shipping?');
    expect(o.responseText).toMatch(/in stock|stock/i);
    expect(o.responseText).toMatch(/59\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('W compound RU exchange+shipping: dono facets', async () => {
    const o = await W('size ghalat ho gaya to exchange ho jayega aur shipping free hai?');
    expect(o.responseText).toMatch(/exchange/i);
    expect(o.responseText).toMatch(/30/);
    expect(o.responseText).toMatch(/shipping free|free shipping|shipping is free/i);
  });
  it('H compound EN plans+install: plans facet drop nahi', async () => {
    const o = await B('What are the pricing plans and how do I install it on my website?');
    expect(o.responseText).toMatch(/\$29/);
    expect(o.responseText).toMatch(/\$49/);
    expect(o.responseText).toMatch(/embed snippet/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/59\.95|vest/i);
  });
  it('H compound EN named Pro price+cancel: $49 drop nahi ($0 covered nahi)', async () => {
    const o = await B('How much is the Pro plan and can I cancel anytime?');
    expect(o.responseText).toMatch(/\$49/);
    expect(o.responseText).toMatch(/cancel anytime/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('H compound RU lagana+plans: embed substance + plan amounts', async () => {
    const o = await B('website par kaise lagana hai aur plans kitne ke hain?');
    expect(o.responseText).toMatch(/embed[^.]{0,40}snippet|snippet/i);
    expect(o.responseText).toMatch(/\$29|\$49/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('H compound RU plans+cancel kabhi bhi: dono facets', async () => {
    const o = await B('plans kitne ke hain aur cancel kabhi bhi kar sakta hun?');
    expect(o.responseText).toMatch(/\$29|\$49/);
    expect(o.responseText).toMatch(/cancel/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guards: single price, negated shipping, comparison untouched shape', async () => {
    const s = await W('How much is the dog cooling vest?');
    expect(s.responseText).toMatch(/59\.95/);
    const n = await W('shipping nahi pooch raha, sirf vest ki price batao');
    expect(n.responseText).toMatch(/59\.95/);
    expect(n.responseText).not.toMatch(/shipping is free|free shipping|shipping free hai/i);
    const c = await B('Starter vs Pro, farq kya hai?');
    expect(c.responseText).toMatch(/\$29/);
    expect(c.responseText).toMatch(/\$49/);
  });
  it('guards: no cross-tenant leak either way', async () => {
    const o = await W('plans kitne ke hain aur install kaise karun?');
    expect(o.responseText).not.toMatch(/\$29|\$49|embed snippet/i);
    const o2 = await B('How much is the vest and is shipping free?');
    expect(o2.responseText).not.toMatch(/59\.95/);
    expect(o2.responseText).not.toMatch(/shipping is free|free shipping/i);
  });
});
