import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain152 — PR #216 ship retest partials (typed 19P/4partial/0F),
 * reproduce-first on ship tip c9a45f06 + Brain151 cherry-pick:
 *  1. WagBreeze collect+sell ordering: children's-data line led,
 *     collect facet duplicated, substantive collect line last.
 *  2. Padel capability ask got honest decline, not capability answer.
 *  3. Archery minimum-age capability ask, same class.
 *  4. brain82 confidential+Pro: first line "confidential cannot
 *     promise", listed no-train/no-sell substance buried last.
 * Generic core, own-tenant KB only, nothing invented.
 */
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff',
  '[Privacy] What data we collect: we collect account data (name, email address, company name, website URL) provided at registration. How data is used: conversation and lead data are used to deliver replies, show the workspace owner their conversations, leads, and analytics, and operate the service. We do not train models on customer data, and we do not sell personal data.',
  '[Trial] Trial: there is no trial and no paid trial period — a new account starts on the Free plan at $0/month, and paid plans begin with an activation request, not a free trial.',
].join('\n\n');
// Store privacy shape like the live WagBreeze KB: children's-data
// sentence carries "collect", substantive sources line later,
// no sell/share line listed.
const STORE_PRIVACY_KB = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95',
  "[Privacy policy] Children's Data The Services are not intended to be used by children, and we do not knowingly collect any personal information about children under the age of majority in your jurisdiction.",
  '[Privacy policy] Personal Information Sources We may collect personal information from the following sources: Directly from you including when you create an account, visit or use the Services, communicate with us, or otherwise provide us with your personal information; Automatically through the Services including from your device when you use our products or services or visit our websites, and through the use of cookies and similar technologies.',
  '[Privacy policy] Security and Retention of Your Information Please be aware that no security measures are perfect or impenetrable, and we cannot guarantee "perfect security."',
].join('\n\n');
// Generic other store whose policy DOES list a no-sell line.
const CLOTHING_PRIVACY_KB = [
  '[Cotton Shirt] Product: Cotton Shirt\nPrice: AUD 40.00',
  "[Privacy] Children's data: our services are not directed at children and we do not knowingly collect data from children under 13.",
  '[Privacy] We collect personal information such as your name, email address and delivery address when you place an order. We do not sell your personal information to third parties.',
].join('\n\n');
const PADEL_KB = [
  '[Padel Club] Padel court hire is available. Padel A$18 per person for a 90 minute session. Minimum age for archery sessions is 8 years.',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.' };
const CLOTHING: any = { companyName: 'Thread Co', businessType: 'Clothing store e-commerce' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const PADEL: any = { companyName: 'Padel Club', businessType: 'Sports club' };
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
const DECLINE_TAIL = /confirm nahi kar sakta|main is ki price/i;

function ask(message: string, kb = HOME_KB, profile: any = SAAS) {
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
    knowledgeBaseProvider: provider, businessProfile: profile,
  } as any) as Promise<any>;
}
const firstSentence = (s: string) => s.split(/(?<=[.!?])\s+/)[0] || '';

describe('brain152-1: capability questions get capability answers', () => {
  it('exact ship probe: padel per-person price handle karega, invent baghair?', async () => {
    const out = await ask('padel court business ke liye BurFlow per person price ke sawal handle karega kya, price invent kiye baghair?');
    console.log('CAP-PADEL:', out.responseText);
    expect(out.responseText).toMatch(/handle/i);
    expect(out.responseText).toMatch(/listed knowledge|listed information|apni listed/i);
    expect(out.responseText).toMatch(/invent nahi|nahi karega|will not invent|won't invent|andaza nahi/i);
    expect(out.responseText).not.toMatch(DECLINE_TAIL);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/A\$\d/);
  });
  it('exact ship probe: archery minimum age widget invent karega kya?', async () => {
    const out = await ask('archery range ke liye minimum age ka sawal widget invent karega kya?');
    console.log('CAP-ARCHERY:', out.responseText);
    expect(out.responseText).toMatch(/archery/i);
    expect(out.responseText).toMatch(/minimum age/i);
    expect(out.responseText).toMatch(/invent nahi|nahi karega|will not invent|won't invent/i);
    expect(out.responseText).toMatch(/listed/i);
    expect(out.responseText).not.toMatch(DECLINE_TAIL);
    expect(out.responseText).not.toMatch(/\b\d+\s*(years|saal)\b/i);
  });
  it('fresh EN: can BurFlow answer minimum-age questions for a climbing gym without inventing?', async () => {
    const out = await ask('Can BurFlow answer minimum-age questions for a climbing gym without inventing the age?');
    console.log('CAP-CLIMB:', out.responseText);
    expect(out.responseText).toMatch(/climbing/i);
    expect(out.responseText).toMatch(/listed/i);
    expect(out.responseText).toMatch(/invent/i);
    expect(out.responseText).not.toMatch(DECLINE_TAIL);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('fresh RU other vertical: dental clinic fee sawal handle karega?', async () => {
    const out = await ask('dental clinic ke liye widget appointment fee ke sawal handle kar sakta hai kya, fee invent kiye baghair?');
    console.log('CAP-DENTAL:', out.responseText);
    expect(out.responseText).toMatch(/handle/i);
    expect(out.responseText).toMatch(/listed/i);
    expect(out.responseText).toMatch(/invent nahi|nahi karega/i);
    expect(out.responseText).not.toMatch(DECLINE_TAIL);
  });
  it('fresh: agent delivery time khud bana dega agar listed na ho?', async () => {
    const out = await ask('kya agent delivery time khud bana dega agar website par listed na ho?');
    console.log('CAP-DELIVERY:', out.responseText);
    expect(out.responseText).toMatch(/invent nahi|nahi banayega|bana nahi|andaza nahi/i);
    expect(out.responseText).toMatch(/listed/i);
    expect(out.responseText).not.toMatch(/khud banana mumkin|ready-made/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('guard: padel tenant actual price ask still quotes listed price', async () => {
    const out = await ask('padel per person price kitna hai?', PADEL_KB, PADEL);
    console.log('GUARD-PADEL-PRICE:', out.responseText);
    expect(out.responseText).toMatch(/18/);
    expect(out.responseText).not.toMatch(/handle karega/i);
  });
  it('guard: archery tenant minimum age ask quotes listed age', async () => {
    const out = await ask('archery ke liye minimum age kya hai?', PADEL_KB, PADEL);
    console.log('GUARD-ARCHERY-AGE:', out.responseText);
    expect(out.responseText).toMatch(/8/);
  });
  it('guard: Pro price ask untouched by capability shape', async () => {
    const out = await ask('Pro plan kitne ka hai?');
    console.log('GUARD-PRO:', out.responseText);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).not.toMatch(/handle karega/i);
  });
});

describe('brain152-2: collect+sell ordering, substantive collect first', () => {
  it('exact ship probe: what personal data collect and do you sell it?', async () => {
    const out = await ask('What personal data do you collect from me and do you sell it?', STORE_PRIVACY_KB, STORE);
    console.log('COLLECT-SELL:', out.responseText);
    expect(firstSentence(out.responseText)).toMatch(/collect/i);
    expect(firstSentence(out.responseText)).not.toMatch(/children/i);
    expect(out.responseText).toMatch(/Directly from you|following sources/i);
    expect(out.responseText).toMatch(/sell/i);
    expect(out.responseText).toMatch(/not listed|will not invent|won't invent/i);
    expect((out.responseText.match(/What personal data is collected/g) || []).length).toBeLessThanOrEqual(1);
    expect(out.responseText.indexOf('Directly from you'))
      .toBeLessThan(out.responseText.toLowerCase().indexOf('sell'));
  });
  it('generic store with listed no-sell line quotes it, collect first', async () => {
    const out = await ask('What personal data do you collect and do you sell it?', CLOTHING_PRIVACY_KB, CLOTHING);
    console.log('COLLECT-SELL-GENERIC:', out.responseText);
    expect(firstSentence(out.responseText)).not.toMatch(/children/i);
    expect(out.responseText).toMatch(/name, email/i);
    expect(out.responseText).toMatch(/do not sell/i);
    expect(out.responseText).not.toMatch(/59\.95|vest/i);
  });
  it('RU collect+sell: data collect aur bechte hain kya?', async () => {
    const out = await ask('aap mera personal data collect karte hain kya aur bechte bhi hain kya?', STORE_PRIVACY_KB, STORE);
    console.log('COLLECT-SELL-RU:', out.responseText);
    expect(out.responseText).toMatch(/Directly from you|following sources/i);
    expect(out.responseText).not.toMatch(/Children's Data/i);
    expect(out.responseText).toMatch(/bech|sell/i);
  });
  it('guard: children data ask still gets children policy', async () => {
    const out = await ask('What is your policy on children\'s data?', STORE_PRIVACY_KB, STORE);
    console.log('GUARD-CHILDREN:', out.responseText);
    expect(out.responseText).toMatch(/children/i);
  });
});

describe('brain152-3: confidential facet leads with listed substance', () => {
  it('exact ship probe: confidential + train/sell + Pro cost', async () => {
    const out = await ask('Is my business data confidential with BurFlow, do you train on it or sell it? And what does the Pro plan cost?');
    console.log('CONF-PRO:', out.responseText);
    expect(firstSentence(out.responseText)).toMatch(/confidential/i);
    expect(firstSentence(out.responseText)).not.toMatch(/cannot promise|not listed/i);
    expect(out.responseText).toMatch(/do not train/i);
    expect(out.responseText).toMatch(/do not sell/i);
    expect(out.responseText).toMatch(/Pro \$49|\$49\/month/);
    expect(out.responseText).not.toMatch(/no trial|free trial/i);
  });
  it('RU confidential + Pro: data confidential rahega, Pro kitna hai?', async () => {
    const out = await ask('mera customer data confidential rahega kya, aur Pro kitna hai?');
    console.log('CONF-RU:', out.responseText);
    expect(firstSentence(out.responseText)).toMatch(/confidential/i);
    expect(firstSentence(out.responseText)).not.toMatch(/wada nahi|listed nahi/i);
    expect(out.responseText).toMatch(/do not train|do not sell/i);
    expect(out.responseText).toMatch(/49/);
  });
  it('confidential alone, no listed line: honest, no invented promise', async () => {
    const out = await ask('Is my data confidential with you?', STORE_PRIVACY_KB, STORE);
    console.log('CONF-HONEST:', out.responseText);
    expect(out.responseText).toMatch(/confidential/i);
    expect(out.responseText).not.toMatch(/do not train|do not sell/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
});
