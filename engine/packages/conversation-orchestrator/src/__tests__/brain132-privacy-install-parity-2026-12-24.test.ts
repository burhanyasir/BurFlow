import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { privacyDataReply } from '../advanced-sales';

/** Brain132 — 2026-12-24 02:32 PKT Team1 allotment:
 * live PR #213 typed partials: privacy dono tenants
 * substance nahi (W: "What personal data do you
 * collect from me and do you sell it?" sirf honest
 * decline; H: "How do you handle visitor privacy
 * and personal data?" generic canned), English
 * install partial ("How do I install BurFlow on my
 * website?" exact steps declined) jabke Roman Urdu
 * same ask full 5-step. Generic core fix: privacy
 * facets (collect / sell-share / retention /
 * delete-export / opt-out / handling) own-KB line
 * quoted jab listed, warna facet-named honest,
 * invented fact kabhi nahi; explicit install verb
 * ask supplement ground kare steps/platform ask ki
 * tarah taake EN/RU parity ho. */
const LIVE = [
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
  '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days.',
  '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free.'].join('\n\n');
const LIVE_PRIVACY = LIVE + '\n\n[Privacy policy] We collect personal information such as your name, email address and delivery address when you place an order. We do not sell your personal information to third parties. Order information is retained for our records unless you ask us to delete it.';
const HOME = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff'].join('\n\n');
function ask(message: string, dump: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => dump, getBusinessKnowledge: () => dump, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const W = (m: string) => ask(m, LIVE, { companyName: 'WagBreeze Australia', businessType: 'pet' });
const WP = (m: string) => ask(m, LIVE_PRIVACY, { companyName: 'WagBreeze Australia', businessType: 'pet' });
const B = (m: string) => ask(m, HOME, { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' });
const CANNED = /temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;

describe('brain132 privacy substance + EN install parity', () => {
  it('W-privacy exact live probe, KB listed: collect + sell substance quoted', async () => {
    const o = await WP('What personal data do you collect from me and do you sell it?');
    expect(o.responseText).toMatch(/collect/i);
    expect(o.responseText).toMatch(/name|email|delivery address/i);
    expect(o.responseText).toMatch(/do not sell|not sell|never sell/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/hammock|59\.95/i);
  });
  it('W-privacy exact live probe, KB silent: facet-named honest, no invented claim', async () => {
    const o = await W('What personal data do you collect from me and do you sell it?');
    expect(o.responseText).toMatch(/collect/i);
    expect(o.responseText).toMatch(/sell/i);
    expect(o.responseText).toMatch(/not listed/i);
    expect(o.responseText).not.toMatch(/we (never|do not) sell|we collect your/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('H-privacy exact live probe: retention/delete/aggregate substance, not canned', async () => {
    const o = await B('How do you handle visitor privacy and personal data?');
    expect(o.responseText).toMatch(/privacy|personal data/i);
    expect(o.responseText).toMatch(/retention|kept while|delete|aggregate/i);
    expect(o.responseText).not.toMatch(CANNED);
    expect(o.responseText).not.toMatch(/59\.95|hammock/i);
  });
  it('retention ask quoted from own KB (homepage supplement)', async () => {
    const o = await B('How long do you retain visitor data, what is your data retention?');
    expect(o.responseText).toMatch(/retention|kept while the workspace is active/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('retention ask store KB listed quoted; silent KB honest', async () => {
    const o = await WP('How long do you keep my personal data?');
    expect(o.responseText).toMatch(/retained|delete/i);
    const o2 = await W('How long do you keep my personal data?');
    expect(o2.responseText).toMatch(/not listed/i);
    expect(o2.responseText).not.toMatch(/\b\d+\s*(days|months|years)\b/i);
  });
  it('opt-out ask: honest facet, no invented opt-out mechanism', async () => {
    const o = await B('Can I opt out of visitor tracking and analytics?');
    expect(o.responseText).toMatch(/opt[- ]?out|tracking/i);
    expect(o.responseText).not.toMatch(CANNED);
    const o2 = await W('Can I opt out of tracking on your store?');
    expect(o2.responseText).toMatch(/opt[- ]?out|tracking/i);
    expect(o2.responseText).toMatch(/not listed/i);
  });
  it('delete/export ask keeps substance (homepage)', async () => {
    const o = await B('Can I delete my personal data and export it?');
    expect(o.responseText).toMatch(/delete/i);
    expect(o.responseText).toMatch(/export/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('Roman Urdu privacy substance parity', async () => {
    const o = await WP('mera personal data kya collect karte ho aur kya bechte ho?');
    expect(o.responseText).toMatch(/collect/i);
    expect(o.responseText).toMatch(/sell|bech/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('unit: privacyDataReply detects handling/collect shapes', () => {
    expect(privacyDataReply('How do you handle visitor privacy and personal data?', {}, LIVE_PRIVACY, 'en')).toMatch(/collect|sell/i);
    expect(privacyDataReply('What personal data do you collect from me and do you sell it?', {}, '', 'en')).toMatch(/not listed/i);
  });
  it('H-install-en exact live probe: full steps EN parity with RU', async () => {
    const o = await B('How do I install BurFlow on my website?');
    expect(o.responseText).toMatch(/embed snippet/i);
    expect(o.responseText).toMatch(/1\./);
    expect(o.responseText).toMatch(/scan your website/i);
    expect(o.responseText).toMatch(/paste/i);
    expect(o.responseText).not.toMatch(/aren't listed|are not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('H-install-ru still full steps', async () => {
    const o = await B('meri website par BurFlow kaise install karun, steps batao?');
    expect(o.responseText).toMatch(/embed snippet/i);
    expect(o.responseText).toMatch(/1\./);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('EN install variant without steps/widget/platform words', async () => {
    const o = await B('How can I install this on my site?');
    expect(o.responseText).toMatch(/embed snippet/i);
    expect(o.responseText).toMatch(/paste/i);
  });
  it('guards: vest price, plans, negated install, parcel tracking', async () => {
    const v = await W('How much is the dog cooling vest?');
    expect(v.responseText).toMatch(/59\.95/);
    const p = await B('What are your pricing plans?');
    expect(p.responseText).toMatch(/\$29|\$49/);
    const n = await B("I don't want to install anything, what are the plans?");
    expect(n.responseText).not.toMatch(/paste the snippet/i);
    const t = await W('How can I track my parcel delivery?');
    expect(t.responseText).not.toMatch(/opt[- ]?out|personal data/i);
  });
  it('guards: no cross-tenant leak either way', async () => {
    const o = await W('How do you handle visitor privacy and personal data?');
    expect(o.responseText).not.toMatch(/workspace|BurFlow|embed snippet/i);
    const o2 = await B('What personal data do you collect from me and do you sell it?');
    expect(o2.responseText).not.toMatch(/59\.95|vest|hammock/i);
  });
});
