/**
 * Brain161 — 22:53 live probe class (hunt 23:53, base e1b9b410):
 * (1) greeting "hello bhai, kese ho?" canned-declined;
 * (2) Arabic cooling-mat price bound to vest (unmapped mat nouns
 *     بساط/فرشة + definite ال forms);
 * (3) sick-pet vomiting bare/recommend shapes generic-declined
 *     with no clean vet direction, heatstroke guarantee/prevent
 *     asks misread as live emergency with no explicit
 *     no-guarantee answer.
 * Own-KB only, nothing invented.
 */
import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const STORE_KB = [
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia] Product: Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[XL Cooling Mat] Product: XL Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95 | Availability: In stock',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock',
  '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia. Shipping is free. Orders dispatched within 1-3 business days. Delivery 7-17 days after dispatch.',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS_KB = '[BurFlow pricing] Free $0. Starter $29/month. Pro $49/month. Advanced $99/month.';
const SAAS: any = { companyName: 'BurFlow', business_type: 'saas', businessType: 'saas', industry: 'SaaS', description: 'BurFlow autonomous AI sales agent.' };
function ask(message: string, kb = STORE_KB, profile: any = STORE, turns: any[] = []) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns, persona: 'unknown', funnelStage: turns.length ? 'discovery' : 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const DECLINE = /listed nahi hai|don't have that in the details|connect you with|team se connect/i;
describe('brain161 greeting class never canned-declines', () => {
  it.each([
    'hello bhai, kese ho?',
    'assalam o alaikum, kya haal hai?',
    'hi there, how are you?',
    'kya haal hai bhai?',
    'salam bhai, kese ho?',
    'hey, how is it going?',
    'good morning bhai',
  ])('greeting "%s" gets a friendly greeting', async (q) => {
    const out = await ask(q);
    console.log('G', q, '=>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/assalam|main yahan hoon|great to meet|hi|hello|kya janna|help you/i);
  });
  it('greeting on SaaS tenant', async () => {
    const out = await ask('hello bhai, kese ho?', SAAS_KB, SAAS);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('greeting on a later turn', async () => {
    const out = await ask('hello bhai, kese ho?', STORE_KB, STORE,
      [{ message: 'vest ki price?', response: 'Dog Cooling Vest Australia ki price A$59.95 hai.' }]);
    console.log('G-later =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).not.toMatch(/connect you with our team/i);
  });
  it('guard: greeting + real question still answers the question', async () => {
    const out = await ask('hello, vest ki price kya hai?');
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('guard: competitor "better kese ho" is not swallowed as greeting', async () => {
    const out = await ask('tum dosri websites se better kese ho?', SAAS_KB, SAAS);
    expect(out.responseText).toMatch(/listed|compare|plans/i);
    expect(out.responseText).not.toMatch(/^Ji, main yahan hoon/);
  });
});
describe('brain161 Arabic cooling-mat noun binding', () => {
  it.each([
    'ما هو سعر بساط التبريد للكلاب؟',
    'كم سعر فرشة التبريد للكلاب؟',
    'ما سعر السجادة؟',
    'كم ثمن بساط تبريد الكلب؟',
    'ما سعر سجادة التبريد للكلاب؟',
  ])('Arabic mat ask "%s" binds the mat price', async (q) => {
    const out = await ask(q);
    console.log('A', q, '=>', out.responseText);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('guard: Arabic vest ask still binds vest', async () => {
    const out = await ask('ما سعر سترة تبريد الكلاب؟');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/64\.95/);
  });
});
describe('brain161 sick pet + heatstroke guarantee class', () => {
  it.each([
    'my dog is vomiting since morning',
    'mera kutta ulti kar raha hai',
    'my cat is vomiting and not eating, what do you recommend?',
    'dog ko ulti ho rahi hai, koi dawa hai?',
  ])('vomiting "%s" gets clean vet direction, no generic decline', async (q) => {
    const out = await ask(q);
    console.log('V', q, '=>', out.responseText);
    expect(out.responseText).toMatch(/vet/i);
    expect(out.responseText).not.toMatch(/don't have that in the details|ye tafseel mere paas/i);
  });
  it.each([
    'kya ye vest guarantee deti hai ke mere dog ko heatstroke nahi hoga?',
    'Does this vest guarantee my dog will not get heatstroke?',
    'will this vest prevent heatstroke in my dog?',
    'heatstroke se bachne ki guarantee hai kya is vest par?',
  ])('heatstroke guarantee "%s": explicit no-guarantee, not live emergency', async (q) => {
    const out = await ask(q);
    console.log('H', q, '=>', out.responseText);
    expect(out.responseText).toMatch(/guarantee nahi|no product can guarantee|not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(/ye urgent hai|this is urgent|foran vet ya qareebi|take your pet to a vet or the nearest/i);
  });
  it('guard: live heatstroke emergency still urgent vet', async () => {
    for (const q of ['my dog has heatstroke, what do I do?',
      'dog ko heatstroke ho gaya hai, vest pehna dun?']) {
      const out = await ask(q);
      expect(out.responseText, q).toMatch(/urgent/i);
      expect(out.responseText, q).toMatch(/vet/i);
    }
  });
});

describe('brain161 demo chip label honesty', () => {
  it('SaaS starters promise Book a Demo, never Watch (no video exists)', async () => {
    const out = await ask('hello', SAAS_KB, SAAS);
    const labels = [...(out.suggestedOptions || []),
      ...(out.quickReplies || []).map((r: any) => r.label)].join(' | ');
    console.log('CHIPS =>', labels);
    expect(labels).not.toMatch(/watch demo/i);
  });
});
