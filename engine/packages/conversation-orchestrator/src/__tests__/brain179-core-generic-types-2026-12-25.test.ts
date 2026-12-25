import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain179 (2026-12-25 12:05 PKT, Burhan concern): kaam sirf
 * WagBreeze par na ho, core generic ho. Brain176-178 defect
 * classes ko WagBreeze ke ilawa business types par verify karo:
 * SaaS homepage (plans), clinic/dentist (booking), bakery store
 * (order). Har class har type par:
 * 1. Ambiguous price binding + currency word: options list +
 *    which, conversion note, invented rate kabhi nahi; typo +
 *    currency par listed price.
 * 2. Filler/laughter + intent compound: SaaS demo capture-not-
 *    confirm, clinic booking capture (demo nahi), bakery honest
 *    no-demo / order capture — canned decline kabhi nahi.
 * 3. Arabic price: Arabic word aur price ke darmiyan space,
 *    sirf ek terminal mark (؟. double nahi).
 * 4. Spanish jawab ke chips Spanish, English chip leak nahi.
 * Cross-type leak guards: ek type ki prices doosre type par nahi.
 */
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly, no setup fee, cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nVisitor behaviour tracking',
].join('\n\n');
const CLINIC_KB = [
  '[Bright Smile Dental] Bright Smile Dental — family dentistry and clinic care.',
  '[Dental Cleaning] Product: Dental Cleaning\nPrice: $120',
  '[Deep Dental Cleaning] Product: Deep Dental Cleaning\nPrice: $200',
  '[Teeth Whitening] Product: Teeth Whitening\nPrice: $250',
  '[Appointments] Appointments available Monday to Saturday, 9am to 6pm. Book an appointment for a checkup or cleaning.',
].join('\n\n');
const BAKERY_KB = [
  '[Sunrise Bakery] Sunrise Bakery — cakes baked daily. Order in store or by phone for pickup.',
  '[Chocolate Cake] Product: Chocolate Cake\nPrice: $25',
  '[Chocolate Cake Slice] Product: Chocolate Cake Slice\nPrice: $6',
  '[Vanilla Cake] Product: Vanilla Cake\nPrice: $22',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const CLINIC: any = { companyName: 'Bright Smile Dental', businessType: 'dental', industry: 'Healthcare' };
const BAKERY: any = { companyName: 'Sunrise Bakery', businessType: 'bakery', industry: 'Food' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
// Conversion note itself says "not listed here / will not guess" —
// that is the honest note, not the canned decline.
const DECLINE = /don't have that in the details|tafseel mere paas|لا تتوفر لدي|No tengo ese precio/i;
const NOTE = /conversion|listed nahi|exchange rate|andaza nahi|not listed in|only listed/i;
const WHICH = /which one|which of|konsa|kaun sa|kon sa/i;
const chipLabels = (out: any): string[] =>
  (out.quickReplies || out.uiState?.suggestedActions || []).map((c: any) => String(c.label || ''));
const EN_CHIPS = /^(How It Works|See Pricing|View Pricing|Book a Demo|Start Free|See Features|View Features|What does it do\?|See pricing plans|Help me choose|Shipping cost\?|How do I order\?|Check a price|Book an appointment|Order now)$/i;

describe('brain179 class1 ambiguous binding + currency (non-pet types)', () => {
  it('[saas] "plan price in euros" -> plan options + conversion note, no invented rate', async () => {
    const out = await ask('plan price in euros', HOME_KB, SAAS);
    console.log('S1 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/\$29/);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(/\$99/);
    expect(out.responseText).toMatch(NOTE);
    expect(out.responseText).not.toMatch(/€\s?\d/);
  });
  it('[saas] "Pro plan price in euros" -> $49 single + note, no invented rate', async () => {
    const out = await ask('Pro plan price in euros', HOME_KB, SAAS);
    console.log('S2 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).not.toMatch(/\$29|\$99/);
    expect(out.responseText).toMatch(NOTE);
    expect(out.responseText).not.toMatch(/€\s?\d/);
  });
  it('[clinic] "cleaning price in US dollars" -> $120 + $200 options + which', async () => {
    const out = await ask('cleaning price in US dollars', CLINIC_KB, CLINIC);
    console.log('C1 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/\$120/);
    expect(out.responseText).toMatch(/\$200/);
    expect(out.responseText).toMatch(WHICH);
    expect(out.responseText).not.toMatch(/\$250/);
  });
  it('[clinic] "cleaning price in euros" -> dono options + note, no invented rate', async () => {
    const out = await ask('cleaning price in euros', CLINIC_KB, CLINIC);
    console.log('C2 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/\$120/);
    expect(out.responseText).toMatch(/\$200/);
    expect(out.responseText).toMatch(WHICH);
    expect(out.responseText).toMatch(NOTE);
    expect(out.responseText).not.toMatch(/€\s?\d/);
  });
  it('[clinic] exact "deep dental cleaning price in US dollars" -> $200 single', async () => {
    const out = await ask('deep dental cleaning price in US dollars', CLINIC_KB, CLINIC);
    console.log('C3 =>', out.responseText);
    expect(out.responseText).toMatch(/\$200/);
    expect(out.responseText).not.toMatch(/\$120/);
  });
  it('[bakery] "cake price in euros" -> cake + slice options + note, no invented rate', async () => {
    const out = await ask('cake price in euros', BAKERY_KB, BAKERY);
    console.log('B1 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/\$25/);
    expect(out.responseText).toMatch(/\$6(?!\d)/);
    expect(out.responseText).toMatch(WHICH);
    expect(out.responseText).toMatch(NOTE);
    expect(out.responseText).not.toMatch(/€\s?\d/);
  });
  it('[bakery] "chocolate cake price in US dollars" -> $25 + $6 options + which', async () => {
    const out = await ask('chocolate cake price in US dollars', BAKERY_KB, BAKERY);
    console.log('B2 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/\$25/);
    expect(out.responseText).toMatch(/\$6(?!\d)/);
    expect(out.responseText).toMatch(WHICH);
  });
  it('[bakery] exact "vanilla cake price in euros" -> $22 single + note', async () => {
    const out = await ask('vanilla cake price in euros', BAKERY_KB, BAKERY);
    console.log('B3 =>', out.responseText);
    expect(out.responseText).toMatch(/\$22/);
    expect(out.responseText).not.toMatch(/\$25/);
    expect(out.responseText).toMatch(NOTE);
    expect(out.responseText).not.toMatch(/€\s?\d/);
  });
});

describe('brain179 class1 typo + currency (non-pet products)', () => {
  it('[clinic] "whitenng prcie in euros" -> $250 listed + note', async () => {
    const out = await ask('whitenng prcie in euros', CLINIC_KB, CLINIC);
    console.log('T1 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/\$250/);
    expect(out.responseText).not.toMatch(/\$120|\$200/);
    expect(out.responseText).toMatch(NOTE);
    expect(out.responseText).not.toMatch(/€\s?\d/);
  });
  it('[bakery] "vanila cakee prcie in euros" -> $22 listed + note', async () => {
    const out = await ask('vanila cakee prcie in euros', BAKERY_KB, BAKERY);
    console.log('T2 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/\$22/);
    expect(out.responseText).not.toMatch(/\$25/);
    expect(out.responseText).toMatch(NOTE);
    expect(out.responseText).not.toMatch(/€\s?\d/);
  });
  it('[saas] "proo plann prcie in euros" -> $49 listed + note', async () => {
    const out = await ask('proo plann prcie in euros', HOME_KB, SAAS);
    console.log('T3 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(NOTE);
    expect(out.responseText).not.toMatch(/€\s?\d/);
  });
});

describe('brain179 class2 filler + intent compound (per type)', () => {
  it('[saas] "haha nice, demo for my clinic?" capture-not-confirm', async () => {
    const out = await ask('haha nice, demo for my clinic?', HOME_KB, SAAS);
    console.log('F-S =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/demo request/i);
    expect(out.responseText).toMatch(/name/i);
    expect(out.responseText).toMatch(/phone|email/i);
    expect(out.responseText).toMatch(/not confirmed|team will confirm|confirm/i);
    expect(out.responseText).not.toMatch(/demo (is|has been) confirmed|confirmed your demo/i);
    expect(out.responseText).not.toMatch(/\$49|\$29|\$99/);
  });
  it('[clinic] "haha nice, book a cleaning" booking capture, demo nahi', async () => {
    const out = await ask('haha nice, book a cleaning', CLINIC_KB, CLINIC);
    console.log('F-C =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/cleaning|appointment|booking/i);
    expect(out.responseText).toMatch(/name|phone|email|date|time|when/i);
    expect(out.responseText).not.toMatch(/demo request|book a demo/i);
    expect(out.responseText).not.toMatch(/appointment (is|has been) confirmed|confirmed your appointment/i);
    expect(out.responseText).not.toMatch(/\$49|BurFlow/);
  });
  it('[bakery] "haha nice, demo for my bakery?" honest no-demo / order, canned decline nahi', async () => {
    const out = await ask('haha nice, demo for my bakery?', BAKERY_KB, BAKERY);
    console.log('F-B1 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/bakery|store|order|cake/i);
    expect(out.responseText).not.toMatch(/note your demo request|start your demo request/i);
    expect(out.responseText).not.toMatch(/\$49|BurFlow/);
  });
  it('[bakery] "haha nice, order a chocolate cake" order capture, canned decline nahi', async () => {
    const out = await ask('haha nice, order a chocolate cake', BAKERY_KB, BAKERY);
    console.log('F-B2 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/order request/i);
    expect(out.responseText).toMatch(/chocolate cake/i);
    expect(out.responseText).toMatch(/name/i);
    expect(out.responseText).toMatch(/phone|email/i);
    expect(out.responseText).toMatch(/not confirmed|team will confirm/i);
    expect(out.responseText).not.toMatch(/order (is|has been) confirmed|confirmed your order/i);
    expect(out.responseText).not.toMatch(/\$49|BurFlow/);
  });
});

describe('brain179 class3 arabic space + single terminal mark (per type)', () => {
  it('[saas] arabic Pro price: space before price, ek terminal mark', async () => {
    const out = await ask('ما سعر خطة برو؟', HOME_KB, SAAS);
    console.log('A-S =>', JSON.stringify(out.responseText));
    expect(out.responseText).toMatch(/49/);
    expect(out.responseText).not.toMatch(/هو\$/);
    expect(out.responseText).toMatch(/هو \$49/);
    expect(out.responseText).not.toMatch(/؟\.|؟؟|\.\./);
    expect(out.responseText.trim()).toMatch(/[؟۔.]$/);
  });
  it('[clinic] arabic cleaning price: space before price, ek terminal mark', async () => {
    const out = await ask('كم سعر تنظيف الأسنان؟', CLINIC_KB, CLINIC);
    console.log('A-C =>', JSON.stringify(out.responseText));
    expect(out.responseText).toMatch(/120/);
    expect(out.responseText).toMatch(/200/);
    expect(out.responseText).not.toMatch(/[\u0600-\u06FF]\$/);
    expect(out.responseText).not.toMatch(/؟\.|؟؟|\.\./);
    expect(out.responseText.trim()).toMatch(/[؟۔.]$/);
  });
  it('[bakery] arabic chocolate cake price: space before price, ek terminal mark', async () => {
    const out = await ask('كم سعر كعكة الشوكولاتة؟', BAKERY_KB, BAKERY);
    console.log('A-B =>', JSON.stringify(out.responseText));
    expect(out.responseText).toMatch(/25/);
    expect(out.responseText).toMatch(/\$6(?!\d)/);
    expect(out.responseText).not.toMatch(/[\u0600-\u06FF]\$/);
    expect(out.responseText).not.toMatch(/؟\.|؟؟|\.\./);
    expect(out.responseText.trim()).toMatch(/[؟۔.]$/);
  });
});

describe('brain179 class4 spanish chips (clinic / bakery)', () => {
  it('[clinic] spanish cleaning price: jawab + chips Spanish, English leak nahi', async () => {
    const out = await ask('¿Cuánto cuesta la limpieza dental?', CLINIC_KB, CLINIC);
    const labels = chipLabels(out);
    console.log('ES-C =>', JSON.stringify(out.responseText), 'CHIPS =>', labels, 'OPTS =>', out.suggestedOptions);
    expect(out.responseText).toMatch(/120/);
    expect(out.responseText).toMatch(/200/);
    expect(out.responseText).not.toMatch(DECLINE);
    for (const label of labels) expect(label).not.toMatch(EN_CHIPS);
    for (const opt of out.suggestedOptions || []) expect(opt).not.toMatch(EN_CHIPS);
  });
  it('[bakery] spanish chocolate cake price: jawab + chips Spanish, English leak nahi', async () => {
    const out = await ask('¿Cuánto cuesta el pastel de chocolate?', BAKERY_KB, BAKERY);
    const labels = chipLabels(out);
    console.log('ES-B =>', JSON.stringify(out.responseText), 'CHIPS =>', labels, 'OPTS =>', out.suggestedOptions);
    expect(out.responseText).toMatch(/25/);
    expect(out.responseText).toMatch(/\$6(?!\d)/);
    expect(out.responseText).not.toMatch(DECLINE);
    for (const label of labels) expect(label).not.toMatch(EN_CHIPS);
    for (const opt of out.suggestedOptions || []) expect(opt).not.toMatch(EN_CHIPS);
  });
  it('[saas] spanish Pro price: chips Spanish, English leak nahi', async () => {
    const out = await ask('¿Cuánto cuesta el plan Pro al mes?', HOME_KB, SAAS);
    const labels = chipLabels(out);
    console.log('ES-S =>', JSON.stringify(out.responseText), 'CHIPS =>', labels, 'OPTS =>', out.suggestedOptions);
    expect(out.responseText).toMatch(/49/);
    for (const label of labels) expect(label).not.toMatch(EN_CHIPS);
    for (const opt of out.suggestedOptions || []) expect(opt).not.toMatch(EN_CHIPS);
  });
});

describe('brain179 cross-type leak guards', () => {
  it('[saas] cleaning/cake price -> clinic/bakery prices nahi', async () => {
    const out = await ask('cleaning price in US dollars', HOME_KB, SAAS);
    console.log('X-S =>', out.responseText);
    expect(out.responseText).not.toMatch(/\$120|\$200|\$25(?!\d)/);
  });
  it('[clinic] cake price in euros -> bakery prices nahi', async () => {
    const out = await ask('cake price in euros', CLINIC_KB, CLINIC);
    console.log('X-C =>', out.responseText);
    expect(out.responseText).not.toMatch(/\$25(?!\d)|\$22|\$6(?!\d)/);
  });
  it('[bakery] cleaning price in US dollars -> clinic prices nahi', async () => {
    const out = await ask('cleaning price in US dollars', BAKERY_KB, BAKERY);
    console.log('X-B =>', out.responseText);
    expect(out.responseText).not.toMatch(/\$120|\$200|\$250/);
  });
});

describe('brain179 exact-bind guards for the new vocab / order capture', () => {
  it('[bakery] spanish slice exact -> $6 single, cake $25 nahi', async () => {
    const out = await ask('¿Cuánto cuesta la rebanada de pastel de chocolate?', BAKERY_KB, BAKERY);
    console.log('ES-SLICE =>', JSON.stringify(out.responseText));
    expect(out.responseText).toMatch(/\$6(?!\d)/);
    expect(out.responseText).not.toMatch(/\$25/);
  });
  it('[clinic] spanish deep cleaning exact -> $200 single', async () => {
    const out = await ask('¿Cuánto cuesta la limpieza dental profunda?', CLINIC_KB, CLINIC);
    console.log('ES-DEEP =>', JSON.stringify(out.responseText));
    expect(out.responseText).toMatch(/\$200/);
    expect(out.responseText).not.toMatch(/\$120/);
  });
  it('[bakery] arabic vanilla cake exact -> $22 single, space + ek mark', async () => {
    const out = await ask('كم سعر كعكة الفانيليا؟', BAKERY_KB, BAKERY);
    console.log('A-VANILLA =>', JSON.stringify(out.responseText));
    expect(out.responseText).toMatch(/22/);
    expect(out.responseText).not.toMatch(/25/);
    expect(out.responseText).not.toMatch(/[\u0600-\u06FF]\$/);
    expect(out.responseText).not.toMatch(/؟\.|؟؟/);
  });
  it('[bakery] filler exact order vanilla -> single capture $22', async () => {
    const out = await ask('haha nice, order a vanilla cake', BAKERY_KB, BAKERY);
    console.log('F-B3 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/order request/i);
    expect(out.responseText).toMatch(/vanilla cake/i);
    expect(out.responseText).toMatch(/\$22/);
    expect(out.responseText).toMatch(/name/i);
    expect(out.responseText).toMatch(/phone|email/i);
    expect(out.responseText).not.toMatch(/order (is|has been) confirmed|confirmed your order/i);
  });
  it('[bakery] negated order keeps existing path, no capture', async () => {
    const out = await ask("don't order a chocolate cake, just the price please", BAKERY_KB, BAKERY);
    console.log('F-B4 =>', out.responseText);
    expect(out.responseText).not.toMatch(/note your order request|note the order request/i);
  });
});
