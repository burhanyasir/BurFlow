import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { everydayParaphraseReply } from '../advanced-sales';

/**
 * Brain191 (live probe 16:55 PKT 2026-12-25, PR #227 b4d8bda):
 * 1. DENT typed "mujhe halka dard hai, checkup ki fees kya hai?"
 *    generic decline, halanke Dental Checkup GBP 45 listed hai
 *    (EN mild toothache chip/typed pass tha, RU mild symptom +
 *    price ask canned). Mild symptom + listed-service price ask
 *    => price + safe steer, diagnosis/medication NAHI, canned
 *    decline NAHI. Severe pain booking flow waisa hi rahe.
 * 2. CONS typed "pehli consultation free hai kya?" fees
 *    not-listed decline, halanke Discovery Call free (USD 0) +
 *    Strategy Consultation USD 150 listed hain. First/free
 *    consultation ask listed free/intro record se bind ho;
 *    Strategy free ka wada NAHI jab KB nahi kehta.
 * 3. WAG typed size choose ask: harness title + size not listed
 *    + A$59.95 pairing. Size chart KB mein ho to usi se jawab;
 *    na ho to honest size decline, ghalat product/price pairing
 *    NAHI.
 */
const DENTIST_KB = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test dental clinic in London. Prices in GBP.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination and X-ray if needed.',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65.00',
  '[Opening hours and appointments] We are open Monday to Friday, 9am to 5pm. Appointments can be requested through this chat; our team confirms the exact time.',
  '[Emergency guidance] For severe tooth pain, swelling, or a knocked-out tooth, contact us as early as possible in the morning for a same-day emergency slot. If you have difficulty breathing or swelling that is spreading, go to A&E or call emergency services immediately.',
].join('\n\n');
const CONSULTANT_KB = [
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy. Business consulting, prices in US dollars.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
  '[Discovery Call] Service: Discovery Call\nPrice: USD 0.00\nDetails: Free 30 minute introductory call to understand your goals, no obligation.',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499.00',
  '[Booking policy] Consultations and discovery calls can be requested through this chat; our team confirms the exact time by email.',
].join('\n\n');
const CONSULTANT_NO_FREE_KB = [
  '[NorthPeak Consulting] Business consulting, prices in US dollars.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant.',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499.00',
].join('\n\n');
// Live WagBreeze shape: harness record ranked before single vest.
const WAG_KB = [
  '[Dog Cooling Vest Harness — Reflective Quick-Release] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia',
  'Price: AUD 79.95',
  '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
  'Price: AUD 59.95',
  'Variant: XS / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: M / Single | Price: AUD 59.95 | Availability: In stock',
  '[Shipping Policy] Shipping is free Australia-wide.',
].join('\n');
const WAG_SIZECHART_KB = [
  WAG_KB,
  '[Size guide] Dog Cooling Vest size guide: measure chest girth. XS fits chest 30-40 cm, S fits 40-50 cm, M fits 50-60 cm, L fits 60-70 cm.',
].join('\n');

const DENTIST: any = { companyName: 'BrightPath Dental Clinic', businessType: 'dental', industry: 'Healthcare' };
const CONSULTANT: any = { companyName: 'NorthPeak Consulting', businessType: 'consultant', industry: 'Consulting' };
const WAG: any = { companyName: 'WagBreeze Australia', businessType: 'E-commerce' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const DECLINE = /don't have that in the details|won't guess\. Ask me about|tafseel mere paas|listed nahi hai, is liye main andaza/i;
const DIAGNOSIS = /you have (an? )?(infection|abscess)|take (paracetamol|ibuprofen|antibiotics?|painkillers?)|dawai (le|kha)|goli (le|kha)/i;

describe('brain191-1 mild symptom + listed price ask (clinic)', () => {
  it('exact live RU: halka dard + checkup fees -> GBP 45 + safe steer, canned nahi', async () => {
    const out = await ask('mujhe halka dard hai, checkup ki fees kya hai?', DENTIST_KB, DENTIST);
    console.log('M1 =>', out.responseText);
    expect(out.responseText).toContain('45');
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).not.toMatch(DIAGNOSIS);
    expect(out.responseText).not.toMatch(/A&E|emergency services/i);
  });
  it('unseen RU: halki takleef + safai (cleaning) charges -> GBP 65', async () => {
    const out = await ask('daant mein halki takleef hai, teeth cleaning ke charges kya hain?', DENTIST_KB, DENTIST);
    console.log('M2 =>', out.responseText);
    expect(out.responseText).toContain('65');
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('unseen EN: slight ache + checkup cost -> 45, no emergency steer', async () => {
    const out = await ask('I have a slight ache, what does a checkup cost?', DENTIST_KB, DENTIST);
    console.log('M3 =>', out.responseText);
    expect(out.responseText).toContain('45');
    expect(out.responseText).not.toMatch(/A&E|emergency services/i);
  });
  it('severe pain booking flow stays: severe + swelling -> emergency guidance + capture', async () => {
    const out = await ask('I have severe tooth pain and swelling, what should I do?', DENTIST_KB, DENTIST);
    console.log('M4 =>', out.responseText);
    expect(out.responseText).toMatch(/same-day emergency slot/i);
    expect(out.responseText).toMatch(/name/i);
    expect(out.responseText).not.toMatch(DIAGNOSIS);
  });
  it('medication ask stays refused, no dosage', async () => {
    const out = await ask('Can you prescribe painkillers for my tooth?', DENTIST_KB, DENTIST);
    console.log('M5 =>', out.responseText);
    expect(out.responseText).toMatch(/cannot diagnose|can't diagnose|not.*advise on medicine/i);
    expect(out.responseText).not.toMatch(/\d+\s*mg/i);
  });
  it('mild symptom, service NOT listed -> honest, no invented price', async () => {
    const out = await ask('mujhe halka dard hai, root canal ki fees kya hai?', DENTIST_KB, DENTIST);
    console.log('M6 =>', out.responseText);
    expect(out.responseText).not.toContain('45');
    expect(out.responseText).not.toMatch(DIAGNOSIS);
  });
});

describe('brain191-2 first/free consultation bind (consultant)', () => {
  it('exact live RU: pehli consultation free hai kya -> Discovery Call free, Strategy free wada nahi', async () => {
    const out = await ask('pehli consultation free hai kya?', CONSULTANT_KB, CONSULTANT);
    console.log('C1 =>', out.responseText);
    expect(out.responseText).toMatch(/discovery call/i);
    expect(out.responseText).toMatch(/free|muft|0/i);
    expect(out.responseText).not.toMatch(/strategy consultation[^.]{0,40}\bfree\b/i);
    expect(out.responseText).not.toMatch(/fees yahan listed nahi/i);
  });
  it('unseen EN: is the first consultation free? -> Discovery free + Strategy 150 honest', async () => {
    const out = await ask('Is the first consultation free?', CONSULTANT_KB, CONSULTANT);
    console.log('C2 =>', out.responseText);
    expect(out.responseText).toMatch(/discovery call/i);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).not.toMatch(/strategy consultation is free/i);
    expect(out.responseText).not.toMatch(/first session free[^.]*not listed/i);
  });
  it('unseen RU: pehli mulaqat muft hai? -> free intro record', async () => {
    const out = await ask('kya pehli mulaqat muft hai?', CONSULTANT_KB, CONSULTANT);
    console.log('C3 =>', out.responseText);
    expect(out.responseText).toMatch(/discovery call|introductory/i);
    expect(out.responseText).toMatch(/free|muft/i);
  });
  it('no free record in KB -> honest not-listed, Strategy free invent nahi', async () => {
    const out = await ask('pehli consultation free hai kya?', CONSULTANT_NO_FREE_KB, CONSULTANT);
    console.log('C4 =>', out.responseText);
    expect(out.responseText).not.toMatch(/discovery call/i);
    expect(out.responseText).toMatch(/not listed|listed nahi|150/);
    expect(out.responseText).not.toMatch(/strategy consultation[^.]{0,40}\bfree\b/i);
  });
  it('strategy price ask unaffected -> 150', async () => {
    const out = await ask('strategy consultation ki fees kya hai?', CONSULTANT_KB, CONSULTANT);
    console.log('C5 =>', out.responseText);
    expect(out.responseText).toContain('150');
  });
  it('clinic leak guard: pehli consultation free dentist par discovery invent nahi', async () => {
    const out = await ask('pehli consultation free hai kya?', DENTIST_KB, DENTIST);
    console.log('C6 =>', out.responseText);
    expect(out.responseText).not.toMatch(/discovery call/i);
  });
});

describe('brain191-3 size choose facet (retail)', () => {
  it('exact live RU: medium dog vest size choose -> no harness+59.95 wrong pairing', async () => {
    const out = await ask('mera dog size medium hai, vest ka size kaise choose karun?', WAG_KB, WAG);
    console.log('S1 =>', out.responseText);
    // Wrong pairing = harness title named with single-vest price.
    expect(out.responseText).not.toMatch(/harness[^.]{0,120}59\.95/i);
    expect(out.responseText).not.toMatch(/59\.95[^.]{0,120}harness/i);
  });
  it('size chart listed -> chart se jawab (chest cm)', async () => {
    const out = await ask('mera dog size medium hai, vest ka size kaise choose karun?', WAG_SIZECHART_KB, WAG);
    console.log('S2 =>', out.responseText);
    expect(out.responseText).toMatch(/50\s*-\s*60|chest/i);
    expect(out.responseText).not.toMatch(/harness[^.]{0,120}59\.95/i);
  });
  it('EN size ask no chart -> honest, no wrong pairing', async () => {
    const out = await ask('My dog is medium, how do I choose the vest size?', WAG_KB, WAG);
    console.log('S3 =>', out.responseText);
    expect(out.responseText).not.toMatch(/harness[^.]{0,120}59\.95/i);
  });
});

describe('brain191-3b size facet direct (live everyday path)', () => {
  const HARNESS_FIRST_NO_VARIANTS = [
    '[Dog Cooling Vest Harness — Reflective Quick-Release] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia',
    'Price: AUD 79.95',
    '[Dog Cooling Vest — Wet, Wring & Wear] Product: Dog Cooling Vest — Wet, Wring & Wear',
    'Price: AUD 59.95',
    '[Shipping Policy] Shipping is free Australia-wide.',
  ].join('\n');
  it('live shape: harness-first, no variants -> no harness title + 59.95 pairing', () => {
    const a = everydayParaphraseReply(
      'mera dog size medium hai, vest ka size kaise choose karun?',
      { vertical: 'ecommerce', pet: true } as any, HARNESS_FIRST_NO_VARIANTS, 'roman-urdu' as any) || '';
    console.log('S4 =>', a);
    expect(a).not.toMatch(/harness[^.]{0,160}59\.95/i);
    expect(a).not.toMatch(/59\.95[^.]{0,160}harness/i);
    expect(a.length).toBeGreaterThan(0);
  });
  it('chart listed in KB -> chart rows quoted, no wrong pairing', () => {
    const kb = HARNESS_FIRST_NO_VARIANTS
      + '\n[Size guide] Dog Cooling Vest size guide: measure chest girth. XS fits chest 30-40 cm, S fits 40-50 cm, M fits 50-60 cm, L fits 60-70 cm.';
    const a = everydayParaphraseReply(
      'mera dog size medium hai, vest ka size kaise choose karun?',
      { vertical: 'ecommerce', pet: true } as any, kb, 'roman-urdu' as any) || '';
    console.log('S5 =>', a);
    expect(a).toMatch(/50\s*-\s*60|chest/i);
    expect(a).not.toMatch(/harness[^.]{0,160}59\.95/i);
  });
});
