import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Brain 12:53 PKT 2026-12-31 live-probe facet failures, fixed
 * as classes (typed record / facet binding, variant wordings):
 * (1) Consultant "pehla audit free hai ya fees hai?" answered
 *     only the bare record label "Service: Marketing Audit." —
 *     free/fee facet dropped, listed free/price ignored.
 * (2) WagBreeze vest size+price: price facet garbled
 *     ("vest theek rahega ki price listed nahi") though the
 *     vest price is listed — size/fit grammar bound as the
 *     priced subject in compound completion.
 * (3) Dentist braces price+duration: duplicate decline
 *     blocks, duration misbound to SaaS setup time, duration
 *     facet not addressed separately (unpriced named service).
 * (4) Homepage privacy storage+GDPR: data-collection dump,
 *     storage/GDPR facets dropped — "store" misread as a
 *     collect verb and GDPR had no primary privacy facet.
 */
const CONS = [
  '[DEMO NorthPeak Test Consulting] Business consulting services.',
  '[Marketing Audit] Service: Marketing Audit\nDetails: Review of current marketing channels with written recommendations.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a written action plan.',
].join('\n\n');
const CONS_FREE = CONS.replace('written recommendations.',
  'written recommendations. The first marketing audit is free for new clients.');
const CONS_PRICED = CONS.replace('Service: Marketing Audit',
  'Service: Marketing Audit\nPrice: USD 199.00');
const CONS_ASSESS = [
  '[DEMO NorthPeak Test Consulting] Business consulting services.',
  '[Business Assessment] Service: Business Assessment\nPrice: USD 249.00\nDetails: Full business health assessment with a written report.',
].join('\n\n');
const WAG = [
  '[WagBreeze Australia] Pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95\nVariant: Default | Price: AUD 59.95',
  '[Cooling Mat] Product: Cooling Mat\nPrice: AUD 39.95\nVariant: XL | Price: AUD 39.95',
].join('\n\n');
const DENT = [
  '[DEMO BrightSmile Test Dental] Dental clinic services.',
  '[Braces] Service: Braces\nDetails: Orthodontic treatment to straighten teeth, assessment required first.',
  '[Veneers] Service: Veneers\nDetails: Porcelain veneers fitted over front teeth.',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: USD 80.00\nDetails: Routine cleaning and polish, takes 45 minutes.',
].join('\n\n');
const DENT_PRICED = DENT.replace('Service: Braces', 'Service: Braces\nPrice: USD 2500.00');
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for business websites.',
  '[Pricing] Free plan $0/month with 100 conversations. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
  '[Privacy and data] BurFlow collects visitor behaviour data such as pages viewed, time on page and add-to-cart actions to show business owners in their dashboard. Lead details shared in chat are shown to the business owner.',
].join('\n\n');
const HOME_GDPR = HOME
  + '\n\n[Data hosting] Customer data is stored on servers in the European Union and BurFlow is GDPR compliant.';
const GYM = [
  '[Fit Gym] Fitness gym, memberships and personal training.',
  '[Membership] Service: Membership\nPrice: USD 49.00\nDetails: Monthly gym membership.',
  '[Privacy] We collect your name and email to manage your membership.',
].join('\n\n');

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CONS_P = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consultant' };
const WAG_P = { companyName: 'WagBreeze Australia', businessType: 'pet store' };
const DENT_P = { companyName: 'DEMO BrightSmile Test Dental', businessType: 'dentist' };
const HOME_P = { companyName: 'BurFlow', businessType: 'saas' };
const GYM_P = { companyName: 'Fit Gym', businessType: 'gym' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;

describe('brain1253 (1) first-service free-or-fee facet', () => {
  it('exact live shape: audit free/fee declined by name, never bare label dump', async () => {
    const o = await ask('kya pehla audit free hai ya uski bhi fees hai?', CONS, CONS_P);
    console.log('AUDIT FREE =>', o.responseText);
    expect(o.responseText).toMatch(/Marketing Audit free hai ya us ki fees hai, ye yahan listed nahi hai/);
    expect(o.responseText).toMatch(/team se confirm/);
    expect(o.responseText).not.toMatch(/Service: Marketing Audit/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed free first audit answers free from KB', async () => {
    const o = await ask('kya pehla audit free hai ya uski bhi fees hai?', CONS_FREE, CONS_P);
    console.log('AUDIT FREE LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/free listed hai|first marketing audit is free/i);
    expect(o.responseText).not.toMatch(/listed nahi hai, is liye main free ka wada/);
  });
  it('listed audit price answers the fee facet', async () => {
    const o = await ask('kya pehla audit free hai ya uski bhi fees hai?', CONS_PRICED, CONS_P);
    console.log('AUDIT PRICED =>', o.responseText);
    expect(o.responseText).toContain('199');
    expect(o.responseText).toMatch(/free yahan listed nahi/);
  });
  it.each([
    ['is the first marketing audit free or is there a fee?', CONS],
    ['audit muft hai ya charges lagenge?', CONS],
    ['pehla assessment free hai ya us ki fee hai?', CONS_ASSESS],
    ['is the first business assessment free or charged?', CONS_ASSESS],
  ])('unseen free-or-fee neighbour: %s', async (msg, kb) => {
    const o = await ask(msg, kb, CONS_P);
    console.log('FREE/FEE NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).not.toMatch(/Service: (Marketing Audit|Business Assessment)\.?$/);
    expect(o.responseText).toMatch(/free|muft/i);
    expect(o.responseText).toMatch(/listed nahi|not listed|249|team/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: first consultation free/fee unchanged', async () => {
    const o = await ask('kya pehli consultation free hai ya fees lagti hai?', CONS, CONS_P);
    console.log('CONSULT FREE =>', o.responseText);
    expect(o.responseText).toContain('150');
    expect(o.responseText).toMatch(/free yahan listed nahi/);
  });
});

describe('brain1253 (2) size+price compound binds named product price', () => {
  it('exact live shape: 12 kg vest size declined honestly, price answered', async () => {
    const o = await ask('mera dog 12 kg ka hai, vest ka konsa size theek rahega aur price kya hai?', WAG, WAG_P);
    console.log('VEST SIZE+PRICE =>', o.responseText);
    expect(o.responseText).toContain('59.95');
    expect(o.responseText).toMatch(/size chart|exact size/);
    expect(o.responseText).not.toMatch(/theek rahega ki price|price listed nahi|price yahan listed nahi/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    'my dog weighs 12 kg, which vest size fits and what is the price?',
    'vest ka size 12 kg ke dog ke liye theek rahega kya, aur uski price kya hai?',
    'mera dog 20 kg ka hai, cooling mat ka size theek rahega kya aur price kya hai?',
  ])('unseen size+price neighbour: %s', async (msg) => {
    const o = await ask(msg, WAG, WAG_P);
    console.log('SIZE+PRICE NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/59\.95|39\.95/);
    expect(o.responseText).not.toMatch(/theek rahega ki price|fits ki price|price listed nahi|price is not listed/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('direct compound completion: size-only body gains listed vest price, no garble', () => {
    const out = completeCompoundAnswer(
      'mera dog 12 kg ka hai, vest ka konsa size theek rahega aur price kya hai?',
      '12 kg weight se exact size yahan listed nahi hai, main andaza nahi lagaunga. Chest ka measure bata dein, team sahi size confirm kar degi.',
      WAG, 'roman-urdu');
    console.log('DIRECT COMPOUND VEST =>', out.text);
    expect(out.text).toContain('59.95');
    expect(out.text).not.toMatch(/theek rahega ki price|price yahan listed nahi/);
  });
});

describe('brain1253 (3) braces price+duration one clean decline', () => {
  it('exact live shape: both facets in one decline, no setup misbind, no duplicates', async () => {
    const o = await ask('braces ki price kya hai aur kitna time lagta hai?', DENT, DENT_P);
    console.log('BRACES =>', o.responseText);
    expect(o.responseText).toMatch(/Braces ki price yahan listed nahi hai aur us ki duration/);
    expect(o.responseText).not.toMatch(/setup/);
    expect((o.responseText.match(/listed nahi hai/g) || []).length).toBe(2);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('EN shape: one decline covering both, no duplicate duration block', async () => {
    const o = await ask('how much do braces cost and how long does the treatment take?', DENT, DENT_P);
    console.log('BRACES EN =>', o.responseText);
    expect(o.responseText).toMatch(/price for Braces is not listed here and its duration/);
    expect((o.responseText.match(/not listed here/g) || []).length).toBe(2);
    expect(o.responseText).not.toMatch(/The duration is not listed/);
  });
  it.each([
    'veneers ki price kya hai aur kitna time lagta hai?',
    'braces lagwane ka kharcha kitna hai aur kitni der lagti hai?',
  ])('unseen unpriced-service price+duration neighbour: %s', async (msg) => {
    const o = await ask(msg, DENT, DENT_P);
    console.log('PRICE+DURATION NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/price|kharcha/i);
    expect(o.responseText).toMatch(/duration|kitna time|kitni der/i);
    expect(o.responseText).not.toMatch(/setup/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed price part answers, duration declined once', async () => {
    const o = await ask('braces ki price kya hai aur kitna time lagta hai?', DENT_PRICED, DENT_P);
    console.log('BRACES PRICED =>', o.responseText);
    expect(o.responseText).toContain('2500');
    expect((o.responseText.match(/listed nahi hai/g) || []).length).toBe(1);
  });
  it('guard: priced service with listed duration answers both', async () => {
    const o = await ask('teeth cleaning ki price kya hai aur kitna time lagta hai?', DENT, DENT_P);
    console.log('CLEANING =>', o.responseText);
    expect(o.responseText).toContain('80');
    expect(o.responseText).toMatch(/45\s*minutes/);
  });
  it('direct compound: duplicate duration declines deduped to one', () => {
    const out = completeCompoundAnswer(
      'how much do braces cost and how long does the treatment take?',
      'The price for braces is not listed here, so I will not guess it. How long the Braces takes is not listed here, so I will not guess. The duration is not listed here, so I will not guess it.',
      DENT, 'en');
    console.log('DIRECT DEDUPE =>', out.text);
    expect((out.text.match(/not listed here/g) || []).length).toBe(2);
  });
});

describe('brain1253 (4) privacy storage+GDPR facets', () => {
  it('exact live shape: storage answered from listed line, GDPR declined, no collect dump', async () => {
    const o = await ask('customer ka data kahan store hota hai, GDPR compliant ho kya?', HOME, HOME_P);
    console.log('PRIVACY GDPR =>', o.responseText);
    expect(o.responseText).toMatch(/Data kahan store\/host hota hai/);
    expect(o.responseText).toMatch(/GDPR compliance — ye yahan listed nahi hai/);
    expect(o.responseText).not.toMatch(/Kya personal data collect hota hai/);
    expect((o.responseText.match(/team se connect/g) || []).length).toBeLessThanOrEqual(1);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed GDPR + storage answers both from KB, no compliance invention beyond it', async () => {
    const o = await ask('customer ka data kahan store hota hai, GDPR compliant ho kya?', HOME_GDPR, HOME_P);
    console.log('PRIVACY GDPR LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/European Union/);
    expect(o.responseText).toMatch(/GDPR compliant/);
    expect(o.responseText).not.toMatch(/SOC2|ISO 27001/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it.each([
    ['where is customer data stored and are you GDPR compliant?', HOME, HOME_P],
    ['data kahan store hota hai aur SOC2 certified ho kya?', HOME, HOME_P],
    ['mera data kahan store hota hai, GDPR compliant ho kya?', GYM, GYM_P],
  ])('unseen storage+compliance neighbour: %s', async (msg, kb, profile) => {
    const o = await ask(msg, kb, profile);
    console.log('PRIVACY NEIGHBOUR =>', msg, '=>', o.responseText);
    expect(o.responseText).toMatch(/store|stored|host/i);
    expect(o.responseText).toMatch(/GDPR|SOC2/);
    expect(o.responseText).toMatch(/listed nahi|not listed|hosted on|stored on/);
    expect(o.responseText).not.toMatch(/Kya personal data collect hota hai|What personal data is collected/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: collect ask still answers collection substance', async () => {
    const o = await ask('kya personal data collect karte ho aur kyun?', HOME, HOME_P);
    console.log('COLLECT GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/collect/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});
