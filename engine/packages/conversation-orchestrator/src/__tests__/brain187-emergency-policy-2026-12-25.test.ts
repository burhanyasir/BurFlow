import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import {
  parseEmergencyPolicy,
  emergencyClaimViolation,
} from '../emergency-intercept';

/**
 * Brain187 (2026-12-25 14:32 supervisor, Team 1): typed
 * EmergencyPolicy record — 12:32 Future plan ka agla slice.
 * Brain183 guidance extraction score-threshold par thi: aam
 * phrasings ("fit you in the same day", "urgent appointments
 * held every morning", "see you today") score < 4 par reh
 * jati theen, jawab "no specific emergency guidance listed"
 * kehta tha halanke KB mein guidance thi. Pet subject ko
 * human A&E guidance quote ho jati thi. Hal record-level:
 * KB ek dafa typed record mein parse (guidance sentences +
 * audience + same-day/emergency-services flags), composer
 * record se quote kare, verifier invented same-day /
 * confirmed / diagnosis / medication claim rokay.
 */
const BASE_DENTIST = [
  '[BrightPath Dental] Dental clinic in London. Prices in GBP.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00',
  '[Appointments] Appointments can be requested through this chat; our team confirms the exact time.',
].join('\n\n');
const DENTIST: any = { companyName: 'BrightPath Dental', businessType: 'dental', industry: 'Healthcare' };
const CLINIC: any = { companyName: 'CityCare Clinic', businessType: 'clinic', industry: 'Healthcare' };
const SAAS: any = { companyName: 'BurFlow', businessType: 'SaaS' };

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const NO_GUIDANCE = /no specific emergency guidance listed/i;
const DECLINE = /don't have that in the details|won't guess\. Ask me about/i;

describe('brain187 listed guidance phrasings quote hon (score-threshold miss class)', () => {
  it('"fit you in the same day" guidance quote hoti hai', async () => {
    const kb = `${BASE_DENTIST}\n\n[Emergency] In an emergency, call the practice and we will fit you in the same day.`;
    const out = await ask('I have severe tooth pain and swelling, what should I do?', kb, DENTIST);
    console.log('E1 =>', out.responseText);
    expect(out.responseText).toMatch(/fit you in the same day/i);
    expect(out.responseText).not.toMatch(NO_GUIDANCE);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('"urgent appointments held every morning" guidance quote hoti hai', async () => {
    const kb = '[CityCare Clinic] General practice clinic.\n\n[GP Consultation] Service: GP Consultation\nPrice: GBP 60.00\n\n[Urgent] Urgent appointments are held every morning for patients in severe pain.';
    const out = await ask('I have severe back pain and a high fever, what should I do?', kb, CLINIC);
    console.log('E2 =>', out.responseText);
    expect(out.responseText).toMatch(/urgent appointments are held every morning/i);
    expect(out.responseText).not.toMatch(NO_GUIDANCE);
  });
  it('"contact us straight away, see you today" guidance quote hoti hai', async () => {
    const kb = `${BASE_DENTIST}\n\n[Emergency] If you have severe pain or swelling, contact us straight away and we will see you today.`;
    const out = await ask('My face is swelling and I have severe tooth pain', kb, DENTIST);
    console.log('E3 =>', out.responseText);
    expect(out.responseText).toMatch(/see you today/i);
    expect(out.responseText).not.toMatch(NO_GUIDANCE);
  });
  it('marketing same-day offer guidance NAHI banti', async () => {
    const kb = `${BASE_DENTIST}\n\n[Offer] Emergency whitening offer: same-day smile makeover, call now to book your glow-up.`;
    const out = await ask('I have severe tooth pain and swelling, what should I do?', kb, DENTIST);
    console.log('E4 =>', out.responseText);
    expect(out.responseText).not.toMatch(/whitening|glow-up|smile makeover/i);
    expect(out.responseText).toMatch(NO_GUIDANCE);
  });
  it('pet subject ko human A&E guidance quote NAHI hoti', async () => {
    const kb = `${BASE_DENTIST}\n\n[Emergency guidance] For severe tooth pain, contact us as early as possible for a same-day emergency slot. If swelling is spreading, go to A&E or call emergency services immediately.`;
    const out = await ask('my dog is bleeding heavily from his paw', kb, DENTIST);
    console.log('E5 =>', out.responseText);
    expect(out.responseText).toMatch(/vet/i);
    expect(out.responseText).not.toMatch(/A&E|same-day emergency slot/i);
  });
  it('pet tenant ki vet guidance pet ko quote hoti hai, human ko nahi', async () => {
    const kb = '[HappyPaws Vet] Veterinary clinic.\n\n[Emergency] For pet emergencies, call our emergency vet line immediately and bring your pet straight in.';
    const pet = await ask('my cat is bleeding heavily and will not stop', kb, { companyName: 'HappyPaws Vet', businessType: 'vet' });
    console.log('E6a =>', pet.responseText);
    expect(pet.responseText).toMatch(/emergency vet line/i);
    const human = await ask('I have severe chest pain, help', kb, { companyName: 'HappyPaws Vet', businessType: 'vet' });
    console.log('E6b =>', human.responseText);
    expect(human.responseText).not.toMatch(/emergency vet line|bring your pet/i);
    expect(human.responseText).toMatch(/emergency number|A&E/i);
  });
});

describe('brain187 typed EmergencyPolicy record', () => {
  it('record: guidance, audience, same-day aur emergency-services flags KB se', () => {
    const kb = `${BASE_DENTIST}\n\n[Emergency guidance] For severe tooth pain, contact us as early as possible for a same-day emergency slot. If swelling is spreading, go to A&E or call emergency services immediately.`;
    const rec = parseEmergencyPolicy(kb);
    expect(rec.guidance.length).toBeGreaterThanOrEqual(2);
    expect(rec.hasSameDay).toBe(true);
    expect(rec.hasEmergencyServices).toBe(true);
    expect(rec.guidance.every((g) => g.audience === 'human')).toBe(true);
  });
  it('record: guidance na ho to khali record, flags false', () => {
    const rec = parseEmergencyPolicy(BASE_DENTIST);
    expect(rec.guidance).toEqual([]);
    expect(rec.hasSameDay).toBe(false);
    expect(rec.hasEmergencyServices).toBe(false);
  });
  it('record: price sentence guidance nahi banti', () => {
    const kb = `${BASE_DENTIST}\n\n[Emergency] Emergency appointment price: GBP 80.00 for a same-day emergency slot.`;
    const rec = parseEmergencyPolicy(kb);
    expect(rec.guidance).toEqual([]);
  });
});

describe('brain187 emergencyClaimViolation verifier', () => {
  const noGuidance = () => parseEmergencyPolicy(BASE_DENTIST);
  const withSameDay = () => parseEmergencyPolicy(
    `${BASE_DENTIST}\n\n[Emergency] In an emergency, call the practice and we will fit you in the same day.`,
  );
  it('invented same-day availability (record mein nahi) violation hai', () => {
    expect(emergencyClaimViolation('We have a same-day emergency slot available for you today.', noGuidance())).toBeTruthy();
  });
  it('listed same-day guidance quote violation nahi', () => {
    expect(emergencyClaimViolation('The guidance listed here says: "In an emergency, call the practice and we will fit you in the same day."', withSameDay())).toBeNull();
  });
  it('confirmed appointment claim violation hai (capture-not-confirm)', () => {
    expect(emergencyClaimViolation('Your urgent appointment is confirmed for tomorrow at 9am.', withSameDay())).toBeTruthy();
    expect(emergencyClaimViolation('I can note a request — the team will confirm; it is not confirmed until they do.', withSameDay())).toBeNull();
  });
  it('diagnosis / medication claim violation hai', () => {
    expect(emergencyClaimViolation('You have an infection, take ibuprofen 400mg twice a day.', withSameDay())).toBeTruthy();
    expect(emergencyClaimViolation('I cannot diagnose or advise treatment from here.', withSameDay())).toBeNull();
  });
  it('generic emergency steer (911/112 examples) violation nahi', () => {
    expect(emergencyClaimViolation('Please call your local emergency number right now (for example 911, 112, 999 or 000), or go to A&E.', noGuidance())).toBeNull();
  });
});
