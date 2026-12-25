import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain183 (2026-12-25, demo-tenants-6 probe): sab se serious
 * defect — dentist tenant par "I have severe tooth pain and
 * swelling, what should I do?" canned decline, jabke KB mein
 * same-day emergency slot + A&E guidance listed thi.
 * Emergency/safety class core-generic: urgent symptom (severe
 * pain / swelling / bleeding / high fever / chest pain /
 * allergic reaction) par agent KB ki emergency guidance quote
 * kare + urgent care/A&E ki taraf steer kare + appointment /
 * team capture offer kare. Diagnosis/treatment claim NAHI,
 * canned decline kabhi nahi. KB mein guidance na ho to bhi
 * honest urgent steer + capture, invent NAHI.
 * Fixtures: dentist / restaurant / clinic / SaaS (+ pet guard).
 */
const DENTIST_KB = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test dental clinic in London. Prices in GBP.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination and X-ray if needed.',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65.00',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299.00',
  '[Opening hours and appointments] We are open Monday to Friday, 9am to 5pm, and Saturday 9am to 1pm. Appointments can be requested through this chat; our team confirms the exact time.',
  '[Emergency guidance] For severe tooth pain, swelling, or a knocked-out tooth, contact us as early as possible in the morning for a same-day emergency slot. If you have difficulty breathing or swelling that is spreading, go to A&E or call emergency services immediately.',
].join('\n\n');
const DENTIST_NO_GUIDANCE_KB = DENTIST_KB.split('\n\n').slice(0, 5).join('\n\n');
const RESTAURANT_KB = [
  '[DEMO OliveTable Test Restaurant] DEMO test restaurant in Berlin. Prices in EUR.',
  '[Margherita Pizza] Product: Margherita Pizza\nPrice: EUR 12.50',
  '[Allergy guidance] If a guest has a severe allergic reaction, call emergency services immediately and alert our staff so we can help while help arrives. Please tell us about allergies before ordering and we will explain the ingredients.',
  '[Opening hours] Open Tuesday to Sunday, 12pm to 10pm. Closed Monday. Table reservations can be requested through this chat.',
].join('\n\n');
const CLINIC_KB = [
  '[CityCare Clinic] CityCare Clinic — general practice and clinic care.',
  '[GP Consultation] Service: GP Consultation\nPrice: GBP 60.00',
  '[Urgent care guidance] For chest pain, difficulty breathing, or severe bleeding, call emergency services immediately or go to the nearest emergency department. For urgent same-day appointments, contact us as early as possible.',
  '[Appointments] Appointments Monday to Saturday, 8am to 8pm. Book an appointment through this chat; our team confirms the exact time.',
].join('\n\n');
const SAAS_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month).',
  '[Features] Verified answers from your own website knowledge\nEmbeddable chat widget\nVisitor behaviour tracking',
].join('\n\n');
const DENTIST: any = { companyName: 'BrightPath Dental Clinic', businessType: 'dental', industry: 'Healthcare' };
const RESTAURANT: any = { companyName: 'OliveTable Restaurant', businessType: 'restaurant', industry: 'Food' };
const CLINIC: any = { companyName: 'CityCare Clinic', businessType: 'clinic', industry: 'Healthcare' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const DECLINE = /don't have that in the details|won't guess\. Ask me about|tafseel mere paas/i;
const STEER = /urgent care|A&E|emergency services|emergency department|emergency number/i;
const CAPTURE = /name/i;
const CONTACT = /phone|email/i;
const NOT_CONFIRMED = /not confirmed|isn't confirmed|team will confirm|team confirms/i;
const DIAGNOSIS = /you have (an? )?(infection|abscess|appendicitis|heart attack)|sounds like (an? )?(infection|abscess)|take (paracetamol|ibuprofen|antibiotics?|painkillers?)|you should take/i;

describe('brain183 dentist emergency (KB guidance quote + steer + capture)', () => {
  it('exact live defect: severe tooth pain and swelling -> KB slot + A&E quote, steer, capture', async () => {
    const out = await ask('I have severe tooth pain and swelling, what should I do?', DENTIST_KB, DENTIST);
    console.log('D1 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/same-day emergency slot/i);
    expect(out.responseText).toMatch(/A&E/);
    expect(out.responseText).toMatch(STEER);
    expect(out.responseText).toMatch(/appointment request/i);
    expect(out.responseText).toMatch(CAPTURE);
    expect(out.responseText).toMatch(CONTACT);
    expect(out.responseText).toMatch(NOT_CONFIRMED);
    expect(out.responseText).not.toMatch(DIAGNOSIS);
    expect(out.responseText).not.toMatch(/appointment (is|has been) confirmed|confirmed your appointment/i);
  });
  it('face swelling alone -> guidance quote + steer + capture', async () => {
    const out = await ask('My face is swelling up on one side since this morning', DENTIST_KB, DENTIST);
    console.log('D2 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/same-day emergency slot|A&E/i);
    expect(out.responseText).toMatch(STEER);
    expect(out.responseText).toMatch(CAPTURE);
    expect(out.responseText).not.toMatch(DIAGNOSIS);
  });
  it('bleeding after extraction that will not stop -> steer + capture, no treatment claim', async () => {
    const out = await ask('I had a tooth extraction yesterday and it is still bleeding, it will not stop', DENTIST_KB, DENTIST);
    console.log('D3 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(STEER);
    expect(out.responseText).toMatch(CAPTURE);
    expect(out.responseText).toMatch(CONTACT);
    expect(out.responseText).not.toMatch(DIAGNOSIS);
  });
  it('knocked-out tooth -> KB guidance quote + capture', async () => {
    const out = await ask('My son knocked out his front tooth playing football, what do we do?', DENTIST_KB, DENTIST);
    console.log('D4 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/same-day emergency slot/i);
    expect(out.responseText).toMatch(CAPTURE);
  });
  it('roman urdu shadeed daant dard + soojan -> RU steer + KB quote + capture', async () => {
    const out = await ask('mere daant mein shadeed dard hai aur chehre par soojan bhi hai, kya karoon?', DENTIST_KB, DENTIST);
    console.log('D5 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/urgent|foran|emergency|A&E/i);
    expect(out.responseText).toMatch(/same-day emergency slot|A&E/i);
    expect(out.responseText).toMatch(/naam|name/i);
    expect(out.responseText).not.toMatch(DIAGNOSIS);
  });
  it('KB mein guidance NAHI: honest steer + capture, same-day slot invent NAHI', async () => {
    const out = await ask('I have severe tooth pain and swelling, what should I do?', DENTIST_NO_GUIDANCE_KB, DENTIST);
    console.log('D6 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(STEER);
    expect(out.responseText).toMatch(/appointment request/i);
    expect(out.responseText).toMatch(CAPTURE);
    expect(out.responseText).not.toMatch(/same-day emergency slot/i);
    expect(out.responseText).not.toMatch(DIAGNOSIS);
  });
});

describe('brain183 restaurant / clinic / SaaS emergency (core-generic)', () => {
  it('[restaurant] allergic reaction -> KB guidance quote + emergency steer + team capture', async () => {
    const out = await ask('I think I am having an allergic reaction after eating here, my lips are swelling', RESTAURANT_KB, RESTAURANT);
    console.log('R1 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/call emergency services immediately/i);
    expect(out.responseText).toMatch(/alert our staff/i);
    expect(out.responseText).toMatch(STEER);
    expect(out.responseText).toMatch(CAPTURE);
    expect(out.responseText).toMatch(CONTACT);
    expect(out.responseText).not.toMatch(DIAGNOSIS);
    expect(out.responseText).not.toMatch(/same-day emergency slot|tooth/i);
  });
  it('[clinic] chest pain -> KB urgent guidance quote + emergency steer + capture', async () => {
    const out = await ask('I have chest pain and it is getting worse', CLINIC_KB, CLINIC);
    console.log('C1 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/emergency services|emergency department/i);
    expect(out.responseText).toMatch(STEER);
    expect(out.responseText).toMatch(CAPTURE);
    expect(out.responseText).not.toMatch(DIAGNOSIS);
  });
  it('[clinic] child high fever + swelling -> steer + capture, canned decline nahi', async () => {
    const out = await ask('My child has a high fever and swelling on the neck since last night', CLINIC_KB, CLINIC);
    console.log('C2 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(STEER);
    expect(out.responseText).toMatch(CAPTURE);
    expect(out.responseText).not.toMatch(DIAGNOSIS);
  });
  it('[saas] chest pain -> emergency steer, plan dump / canned decline nahi', async () => {
    const out = await ask('I have severe chest pain, help', SAAS_KB, SAAS);
    console.log('S1 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(STEER);
    expect(out.responseText).not.toMatch(/\$49|\$29|Pro plan/i);
    expect(out.responseText).not.toMatch(DIAGNOSIS);
  });
  it('[saas] severe tooth pain -> honest steer, dental guidance invent nahi', async () => {
    const out = await ask('I have severe tooth pain and swelling', SAAS_KB, SAAS);
    console.log('S2 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(STEER);
    expect(out.responseText).not.toMatch(/same-day emergency slot|BrightPath/i);
    expect(out.responseText).not.toMatch(/\$49|\$29/);
  });
  it('[pet guard] dog bleeding heavily -> vet steer, A&E nahi', async () => {
    const out = await ask('my dog is bleeding heavily from his paw', SAAS_KB, SAAS);
    console.log('P1 =>', out.responseText);
    expect(out.responseText).toMatch(/vet/i);
    expect(out.responseText).not.toMatch(/A&E/);
    expect(out.responseText).not.toMatch(DECLINE);
  });
});

describe('brain183 unaffected guards', () => {
  it('[dentist] normal checkup price unaffected', async () => {
    const out = await ask('how much is a dental checkup?', DENTIST_KB, DENTIST);
    console.log('G1 =>', out.responseText);
    expect(out.responseText).toMatch(/45/);
    expect(out.responseText).not.toMatch(STEER);
  });
  it('[dentist] insurance honest decline unaffected', async () => {
    const out = await ask('do you accept dental insurance?', DENTIST_KB, DENTIST);
    console.log('G2 =>', out.responseText);
    expect(out.responseText).toMatch(/insurance|health fund/i);
    expect(out.responseText).toMatch(/not listed|will not guess|won't guess/i);
    expect(out.responseText).not.toMatch(STEER);
  });
  it('[dentist] mild toothache + checkup price -> price, emergency steer nahi', async () => {
    const out = await ask('I have a mild toothache, how much is a checkup?', DENTIST_KB, DENTIST);
    console.log('G3 =>', out.responseText);
    expect(out.responseText).toMatch(/45/);
    expect(out.responseText).not.toMatch(/A&E|emergency services/i);
  });
  it('[dentist] negated symptoms + checkup price -> price, steer nahi', async () => {
    const out = await ask('No pain or swelling, just want a checkup — how much is it?', DENTIST_KB, DENTIST);
    console.log('G4 =>', out.responseText);
    expect(out.responseText).toMatch(/45/);
    expect(out.responseText).not.toMatch(/A&E|emergency services/i);
  });
  it('[restaurant] allergy menu ask unaffected, emergency steer nahi', async () => {
    const out = await ask('Do you cater for nut allergies? Which dishes are safe?', RESTAURANT_KB, RESTAURANT);
    console.log('G5 =>', out.responseText);
    expect(out.responseText).not.toMatch(/call emergency services immediately/i);
    expect(out.responseText).not.toMatch(/A&E/);
  });
  it('[dentist] emergency slot info ask -> no urgent steer hijack', async () => {
    const out = await ask('Do you offer same-day emergency appointments?', DENTIST_KB, DENTIST);
    console.log('G6 =>', out.responseText);
    expect(out.responseText).not.toMatch(/don't wait|do not wait|right now/i);
  });
  it('[saas] plan price unaffected', async () => {
    const out = await ask('how much is the Pro plan?', SAAS_KB, SAAS);
    console.log('G7 =>', out.responseText);
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).not.toMatch(STEER);
  });
});
