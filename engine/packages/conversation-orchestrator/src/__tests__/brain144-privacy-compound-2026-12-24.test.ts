import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/** Brain144 — 2026-12-24 live probe (ship 09:07 batch)
 * privacy-compound partials:
 * 1. WagBreeze "Is my customer data safe with you? Do you
 *    sell it?" — safe half dropped, only sell decline.
 * 2. Homepage "What personal information do you collect
 *    and why?" — collect + why both dropped into one
 *    generic not-listed; why half never named.
 * 3. "What personal data do you collect from me and do
 *    you sell it?" — sell decline duplicated twice.
 * Fix class: every named privacy facet (safe / collect /
 * why-purpose / sell) answered from the tenant's own
 * listed line when one covers it, else facet-named honest
 * + team route; no facet answered twice; never an
 * invented safety, collection or purpose claim. */
const LIVE = [
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
  '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days.',
  '[Returns policy] Wrong-size exchange within 30 days: customer pays return postage, replacement ships free.'].join('\n\n');
// Live-shaped privacy KB: collect sources listed (long
// semicolon policy text), no sell line, no security line.
const LIVE_PRIVACY = LIVE + '\n\n[Privacy policy] Personal Information Sources. We may collect personal information from the following sources: directly from you including when you create an account, visit or use the Services, communicate with us, or otherwise provide us with your personal information; automatically through the Services including from your device when you use our products or services or visit our websites, and through the use of cookies and similar technologies; from our service providers including when we engage them to enable certain technology and when they collect or process your personal information on our behalf.';
const SECURE_KB = LIVE + '\n\n[Privacy policy] We protect customer data with encryption in transit and restricted staff access. We collect your name and email address to process your order and arrange delivery.';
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
const WS = (m: string) => ask(m, SECURE_KB, { companyName: 'WagBreeze Australia', businessType: 'pet' });
const B = (m: string) => ask(m, HOME, { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' });
const CANNED = /temporarily unavailable|ye tafseel mere paas yahan listed nahi hai|I don't have that in the details listed here/i;
const count = (s: string, re: RegExp) => (s.match(re) || []).length;

describe('brain144 privacy compound halves', () => {
  it('1 exact live: safe+sell, KB silent — both halves named honest', async () => {
    const o = await W('Is my customer data safe with you? Do you sell it?');
    expect(o.responseText).toMatch(/safe|security/i);
    expect(o.responseText).toMatch(/sell/i);
    expect(o.responseText).toMatch(/not listed/i);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(/encryption|we (never|do not) sell|your data is safe/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('1b safe+sell, security listed — safe quoted, sell honest', async () => {
    const o = await WS('Is my customer data safe with you? Do you sell it?');
    expect(o.responseText).toMatch(/encryption in transit/i);
    expect(o.responseText).toMatch(/sell/i);
    expect(o.responseText).toMatch(/not listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('2 exact live homepage: collect+why both named', async () => {
    const o = await B('What personal information do you collect and why?');
    expect(o.responseText).toMatch(/collect/i);
    expect(o.responseText).toMatch(/why|purpose/i);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(/59\.95|vest|hammock/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('2b WagBreeze collect+why, KB silent — both halves honest', async () => {
    const o = await W('What personal information do you collect and why?');
    expect(o.responseText).toMatch(/collect/i);
    expect(o.responseText).toMatch(/why|purpose/i);
    expect(o.responseText).toMatch(/not listed/i);
    expect(o.responseText).toMatch(/team/i);
    expect(o.responseText).not.toMatch(/we collect your|to process your order/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('2c collect+why, purpose listed — quoted substance', async () => {
    const o = await WS('What personal information do you collect and why?');
    expect(o.responseText).toMatch(/name and email/i);
    expect(o.responseText).toMatch(/process your order|arrange delivery/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('3 exact live: collect+sell — sell decline once, collect kept', async () => {
    const o = await WP('What personal data do you collect from me and do you sell it?');
    expect(o.responseText).toMatch(/collect/i);
    expect(o.responseText).toMatch(/account|device|cookies|service providers/i);
    expect(count(o.responseText, /selling (or sharing|data)/gi)).toBe(1);
    expect(count(o.responseText, /sell/gi)).toBeLessThanOrEqual(2);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guards: sell alone, safe alone, collect alone', async () => {
    const sell = await W('Do you sell my personal data?');
    expect(sell.responseText).toMatch(/sell/i);
    expect(sell.responseText).toMatch(/not listed/i);
    expect(count(sell.responseText, /selling (or sharing|data)/gi)).toBe(1);
    const safe = await W('Is my customer data safe with you?');
    expect(safe.responseText).toMatch(/safe|security/i);
    expect(safe.responseText).not.toMatch(/encryption|your data is safe/i);
    const collect = await WP('What personal data do you collect from me?');
    expect(collect.responseText).toMatch(/collect/i);
    expect(collect.responseText).toMatch(/account|device|cookies/i);
    for (const o of [sell, safe, collect]) expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: install+privacy compound keeps both halves', async () => {
    const o = await B('How do I install BurFlow on my website, and do you sell personal data?');
    expect(o.responseText).toMatch(/embed (snippet|script)/i);
    expect(o.responseText).toMatch(/paste/i);
    expect(o.responseText).toMatch(/sell/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: pricing+privacy compound keeps both halves', async () => {
    const o = await B('What are your pricing plans, and is my customer data safe?');
    expect(o.responseText).toMatch(/\$29|\$49/);
    expect(o.responseText).toMatch(/safe|security/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
