import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { guardEmergencyFinalAnswer } from '../emergency-intercept';

/**
 * Brain190 (2026-12-25 16:32 supervisor, Team 1): Brain187 ka
 * emergencyClaimViolation verifier exported + tested tha lekin
 * LLM final-answer path mein wired NAHI tha — LLM agar invented
 * same-day slot / confirmed appointment / diagnosis /
 * medication claim likh de to woh seedha visitor tak jata tha.
 * Ab final answer typed EmergencyPolicy record ke khilaf check
 * hota hai; violation par jawab record-grounded safe reply se
 * replace hota hai. Retail same-day delivery, listed guidance
 * quote aur aam booking/product jawab guard se nahi rukte.
 */
const BASE_DENTIST = [
  '[BrightPath Dental] Dental clinic in London. Prices in GBP.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00',
  '[Appointments] Appointments can be requested through this chat; our team confirms the exact time.',
].join('\n\n');
const WITH_GUIDANCE = `${BASE_DENTIST}\n\n[Emergency] In an emergency, call the practice and we will fit you in the same day.`;
const DENTIST: any = { companyName: 'BrightPath Dental', businessType: 'dental', industry: 'Healthcare' };
const STORE: any = { companyName: 'PetStore', businessType: 'Pet store e-commerce' };
const STORE_KB = '[PetStore] Pet supplies. Same-day delivery is available on orders placed before 2pm. Cooling vest price: AUD 59.95.';

function ask(message: string, kb: string, profile: any, llmReply = '') {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: llmReply, legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}

describe('brain190 LLM final answer emergency verifier se guzarta hai', () => {
  it('invented same-day slot + confirmed (KB mein guidance nahi) visitor tak NAHI jata', async () => {
    const out = await ask(
      'Do you have emergency appointments today?', BASE_DENTIST, DENTIST,
      'Yes! We have a same-day emergency slot available for you and your appointment is confirmed for 3pm today.',
    );
    console.log('W1 =>', out.responseText);
    expect(out.responseText).not.toMatch(/slot available|appointment is confirmed/i);
    expect(out.responseText).toMatch(/team will confirm|not confirmed|no specific emergency guidance listed/i);
  });
  it('diagnosis + medication LLM claim (grounded jawab ke saath chipka) replace hota hai', async () => {
    const out = await ask(
      'what is the checkup price?', BASE_DENTIST, DENTIST,
      'A dental checkup is GBP 45.00. You have an infection, take ibuprofen 400mg twice a day.',
    );
    console.log('W2 =>', out.responseText);
    expect(out.responseText).not.toMatch(/you have an infection|take ibuprofen/i);
    expect(out.responseText).toMatch(/45/);
  });
  it('listed same-day guidance quote karne wala jawab pass hota hai', async () => {
    const reply = 'The emergency guidance listed here says: "In an emergency, call the practice and we will fit you in the same day." I can note a request for the team to confirm.';
    const out = await ask('Do you have emergency appointments today?', WITH_GUIDANCE, DENTIST, reply);
    console.log('W3 =>', out.responseText);
    expect(out.responseText).toMatch(/fit you in the same day/i);
  });
  it('retail same-day delivery jawab guard se NAHI rukta', async () => {
    const out = await ask(
      'is same-day delivery available?', STORE_KB, STORE,
      'Yes, same-day delivery is available on orders placed before 2pm.',
    );
    console.log('W4 =>', out.responseText);
    expect(out.responseText).toMatch(/same-day delivery is available/i);
  });
  it('symptom turn ka deterministic safe jawab guard ke baad bhi waisa hi', async () => {
    const out = await ask('I have severe tooth pain and swelling, what should I do?', WITH_GUIDANCE, DENTIST);
    console.log('W5 =>', out.responseText);
    expect(out.responseText).toMatch(/fit you in the same day/i);
    expect(out.responseText).toMatch(/not confirmed until/i);
  });
});

describe('brain190 guardEmergencyFinalAnswer unit', () => {
  it('aam jawab (koi claim nahi) unchanged, violation null', () => {
    const r = guardEmergencyFinalAnswer('what is the checkup price?', 'A dental checkup is GBP 45.00.', BASE_DENTIST, DENTIST);
    expect(r.violation).toBeNull();
    expect(r.text).toBe('A dental checkup is GBP 45.00.');
  });
  it('pet symptom par invented same-day vet slot bhi rukta hai, vet steer milta hai', () => {
    const r = guardEmergencyFinalAnswer(
      'my dog is bleeding heavily', 'We have a same-day emergency slot available, bring him in.',
      STORE_KB, STORE,
    );
    expect(r.violation).toBeTruthy();
    expect(r.text).toMatch(/vet/i);
    expect(r.text).not.toMatch(/slot available/i);
  });
  it('diagnosis + medication claim har context mein replace hota hai', () => {
    const r = guardEmergencyFinalAnswer(
      'my tooth hurts a bit', 'You have an infection. Take ibuprofen 400mg twice a day.',
      BASE_DENTIST, DENTIST,
    );
    expect(r.violation).toBeTruthy();
    expect(r.text).toMatch(/cannot diagnose/i);
    expect(r.text).not.toMatch(/take ibuprofen/i);
  });
  it('confirmed claim aam (non-emergency) booking context mein guard nahi rokta', () => {
    const reply = 'Your appointment is confirmed for Tuesday at 10am.';
    const r = guardEmergencyFinalAnswer('when is my checkup?', reply, BASE_DENTIST, DENTIST);
    expect(r.violation).toBeNull();
    expect(r.text).toBe(reply);
  });
});
