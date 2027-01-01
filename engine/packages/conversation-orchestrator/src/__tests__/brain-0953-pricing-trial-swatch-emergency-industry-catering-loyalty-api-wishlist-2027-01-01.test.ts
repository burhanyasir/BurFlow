import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Brain 09:53 PKT 2027-01-01 live defects (backend ab76f27,
 * live-probe-0953): dropped halves / cross-vertical pet leak /
 * shipping+price dumps in compound asks. Basket (4 vest) is
 * compound0953, not here. Each half must complete by name from
 * this tenant's KB, or honestly decline as not listed — never
 * invented, never another facet's/vertical's answer. Pricing
 * values are quoted from KB records only, never hardcoded.
 */
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites.',
  '[Pricing] Free plan $0/month. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
  '[Data] We do not train models on customer data, and we do not sell personal data.',
].join('\n\n');
// Different plan names/prices + a listed trial: proves the
// answer quotes whatever the KB records say, nothing hardcoded.
const HOME_LISTED = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites.',
  '[Pricing] Free plan $0/month. Growth plan $79/month. Pro plan $149/month. Enterprise plan $299/month.',
  '[Free trial] A 14-day free trial is available on paid plans.',
  '[API] API access is available for developers with an API key.',
  '[Webhooks] Webhooks are available for lead events.',
].join('\n\n');
const WAG = [
  '[WagBreeze] Australian pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: A$59.95',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: A$64.95',
  '[Shipping] Free shipping Australia-wide. Orders dispatch in 1-3 business days with tracking.',
].join('\n\n');
const WAG_LISTED = `${WAG}\n\n[Subscription] Subscription auto-ship is available every month for repeat orders.\n\n[Loyalty] Loyalty points are earned on every purchase.`;
const FASHION = [
  '[DEMO Test Fashion Store] Fashion store, prices in euros.',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95',
  '[Linen Shirt] Product: Linen Shirt\nPrice: EUR 39.95',
  '[Shipping] Shipping charge EUR 4.95, free on orders over EUR 75.',
].join('\n\n');
const FASHION_LISTED = `${FASHION}\n\n[Loyalty] Loyalty program points are earned on every purchase.\n\n[Wishlist] A wishlist is available to save items and buy them later.`;
const ELEC = [
  '[DEMO Test Electronics Store] Electronics store, prices in US dollars.',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: US$89.99',
  '[USB-C Cable] Product: USB-C Cable\nPrice: US$12.99',
  '[Shipping] Shipping charge USD 6.99, free on orders over USD 100.',
].join('\n\n');
const FURN = [
  '[DEMO Test Furniture Store] Furniture store, prices in pounds.',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 499',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799',
  '[Shipping] Shipping charge GBP 29.',
].join('\n\n');
const FURN_LISTED = `${FURN}\n\n[Finance] Finance/installments are available at checkout for sofas.\n\n[Fabric samples] Fabric sample swatches are available free before you order.`;
const DENT = [
  '[DEMO Test Dentist] Dental clinic, prices in pounds.',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: £299.00',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45',
  '[Emergency] For severe tooth pain, swelling, or a knocked-out tooth, contact us as early as possible in the morning for a same-day emergency slot.',
].join('\n\n');
const DENT_LISTED = `${DENT}\n\n[Payment plan] A payment plan with monthly installments is available for treatment.`;
const CONS = [
  '[DEMO Test Consultant] Business consultancy, prices in US dollars.',
  '[Discovery Call] Service: Discovery Call\nFree 30 minute introductory call to understand your goals, no obligation.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150',
  '[Monthly Advisory] Service: Monthly Advisory\nPrice: USD 1200',
].join('\n\n');
const CONS_LISTED = `${CONS}\n\n[Industries] We work with retail and healthcare clients, specialising in those industries.`;
const REST = [
  '[DEMO Test Restaurant] Restaurant, prices in pounds.',
  '[Grilled Salmon] Dish: Grilled Salmon\nPrice: GBP 18',
  '[Opening hours] Open Monday to Sunday 11am to 10pm.',
].join('\n\n');
const REST_LISTED = `${REST}\n\n[Private dining] Private dining room is available for up to 20 guests.\n\n[Catering] Catering service is available for home events.`;

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const HOME_P = { companyName: 'BurFlow', businessType: 'saas' };
const WAG_P = { companyName: 'WagBreeze', businessType: 'pet-store' };
const FASHION_P = { companyName: 'DEMO Test Fashion Store', businessType: 'fashion' };
const ELEC_P = { companyName: 'DEMO Test Electronics Store', businessType: 'electronics' };
const FURN_P = { companyName: 'DEMO Test Furniture Store', businessType: 'furniture' };
const DENT_P = { companyName: 'DEMO Test Dentist', businessType: 'dentist' };
const CONS_P = { companyName: 'DEMO Test Consultant', businessType: 'consultant' };
const REST_P = { companyName: 'DEMO Test Restaurant', businessType: 'restaurant' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const repair = (msg: string, reply: string, kb: string) =>
  completeCompoundAnswer(msg, reply, kb, 'roman-urdu').text;

describe('brain0953 home plans/pricing + free trial', () => {
  const MSG = 'BurFlow ke plans aur un ki monthly prices kya hain, aur free trial kitne din ka milta hai?';
  it('exact: ALL KB plans quoted + trial named decline (no trial record)', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME PRICING =>', o.responseText);
    expect(o.responseText).toMatch(/Free[^.]*\$0/);
    expect(o.responseText).toMatch(/Starter[^.]*\$29/);
    expect(o.responseText).toMatch(/Pro[^.]*\$49/);
    expect(o.responseText).toMatch(/Advanced[^.]*\$99/);
    expect(o.responseText).toMatch(/(free trial|trial)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed variant: different KB prices quoted verbatim + 14-day trial quoted', async () => {
    const o = await ask(MSG, HOME_LISTED, HOME_P);
    console.log('HOME PRICING LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/Growth[^.]*\$79/);
    expect(o.responseText).toMatch(/Pro[^.]*\$149/);
    expect(o.responseText).toMatch(/Enterprise[^.]*\$299/);
    expect(o.responseText).toMatch(/14[- ]day free trial|free trial[^.]*14/i);
    expect(o.responseText).not.toMatch(/trial[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/\$29(?!\d)|\$99(?!\d)/);
  });
  it('variant reversed english: trial + plans both named, all prices', async () => {
    const o = await ask('how many days is the free trial, and what are the plans and their monthly prices?', HOME, HOME_P);
    console.log('HOME PRICING EN =>', o.responseText);
    expect(o.responseText).toMatch(/Starter[^.]*\$?29/);
    expect(o.responseText).toMatch(/Advanced[^.]*\$?99/);
    expect(o.responseText).toMatch(/trial/i);
  });
});

describe('brain0953 furn finance/installments + fabric swatches', () => {
  const MSG = 'sofa installments/finance par mil sakta hai kya, aur pehle fabric ke sample swatches bhej sakte hain kya?';
  it('exact: finance + swatch both named, no fabric-detail/price dump', async () => {
    const o = await ask(MSG, FURN, FURN_P);
    console.log('FURN SWATCH =>', o.responseText);
    expect(o.responseText).toMatch(/(installments|finance|qist)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/(swatch|sample)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/799|Fabric\/material ki tafseel/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: finance + free swatches quoted', async () => {
    const o = await ask(MSG, FURN_LISTED, FURN_P);
    console.log('FURN SWATCH LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/finance|installments/i);
    expect(o.responseText).toMatch(/swatch/i);
    expect(o.responseText).not.toMatch(/(swatch|finance)[^.]*listed nahi/i);
  });
  it('variant reversed english: swatches + finance both named', async () => {
    const o = await ask('can you send fabric sample swatches first, and can the sofa be bought on finance or installments?', FURN, FURN_P);
    console.log('FURN SWATCH EN =>', o.responseText);
    expect(o.responseText).toMatch(/swatch|sample/i);
    expect(o.responseText).toMatch(/finance|installments/i);
    expect(o.responseText).not.toMatch(/799/);
  });
});

describe('brain0953 dent payment plan + same-day emergency', () => {
  const MSG = 'ilaaj ka payment plan/installments ho sakte hain kya, aur same-day emergency appointment mil sakta hai kya?';
  it('exact: payment plan named + listed emergency quoted, NO pet leak', async () => {
    const o = await ask(MSG, DENT, DENT_P);
    console.log('DENT EMERGENCY =>', o.responseText);
    expect(o.responseText).toMatch(/(payment plan|installments|qist)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/emergency/i);
    expect(o.responseText).toMatch(/same[- ]day|severe tooth pain/i);
    expect(o.responseText).not.toMatch(/pet|surgery estimate/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: payment plan quoted + emergency quoted', async () => {
    const o = await ask(MSG, DENT_LISTED, DENT_P);
    console.log('DENT EMERGENCY LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/payment plan/i);
    expect(o.responseText).toMatch(/emergency/i);
    expect(o.responseText).not.toMatch(/(payment plan|emergency)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/pet|surgery/i);
  });
  it('variant reversed english: emergency + payment plan both named', async () => {
    const o = await ask('can I get a same-day emergency appointment, and is a payment plan or installments possible for treatment?', DENT, DENT_P);
    console.log('DENT EMERGENCY EN =>', o.responseText);
    expect(o.responseText).toMatch(/emergency/i);
    expect(o.responseText).toMatch(/payment plan|installments/i);
    expect(o.responseText).not.toMatch(/pet|surgery/i);
  });
});

describe('brain0953 cons monthly retainer + industry specialization', () => {
  const MSG = 'monthly retainer par kaam karte hain kya, aur kis industry mein specialization hai aap ki?';
  it('exact: retainer NOT false-declined (Monthly Advisory listed) + industry named', async () => {
    const o = await ask(MSG, CONS, CONS_P);
    console.log('CONS RETAINER =>', o.responseText);
    expect(o.responseText).toMatch(/retainer|monthly advisory/i);
    expect(o.responseText).not.toMatch(/retainer[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/(industry|industries|speciali[sz]ation)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: industry specialization quoted, retainer still not declined', async () => {
    const o = await ask(MSG, CONS_LISTED, CONS_P);
    console.log('CONS RETAINER LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/retail|healthcare/i);
    expect(o.responseText).not.toMatch(/(industry|industries)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/retainer[^.]*listed nahi/i);
  });
  it('variant reversed english: industry + retainer both named', async () => {
    const o = await ask('which industry do you specialise in, and do you work on a monthly retainer?', CONS, CONS_P);
    console.log('CONS RETAINER EN =>', o.responseText);
    expect(o.responseText).toMatch(/industry|industries|speciali/i);
    expect(o.responseText).toMatch(/retainer|monthly advisory/i);
    expect(o.responseText).not.toMatch(/retainer[^.]*(listed nahi|not listed)/i);
  });
});

describe('brain0953 rest private dining + catering', () => {
  const MSG = 'private dining room book ho sakta hai kya, aur ghar ke liye catering service bhi dete hain kya?';
  it('exact: private dining + catering both named, no group substitute only', async () => {
    const o = await ask(MSG, REST, REST_P);
    console.log('REST CATERING =>', o.responseText);
    expect(o.responseText).toMatch(/private dining[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/catering[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: private dining + catering quoted', async () => {
    const o = await ask(MSG, REST_LISTED, REST_P);
    console.log('REST CATERING LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/private dining/i);
    expect(o.responseText).toMatch(/catering/i);
    expect(o.responseText).not.toMatch(/(private dining|catering)[^.]*listed nahi/i);
  });
  it('variant reversed english: catering + private dining both named', async () => {
    const o = await ask('do you offer a catering service for home events, and can a private dining room be booked?', REST, REST_P);
    console.log('REST CATERING EN =>', o.responseText);
    expect(o.responseText).toMatch(/catering/i);
    expect(o.responseText).toMatch(/private dining/i);
  });
});

describe('brain0953 wag subscription/autoship + loyalty points', () => {
  const MSG = 'cooling vest subscription/autoship par har mahine bhej sakte hain kya, aur loyalty points milte hain kya khareedari par?';
  it('exact: subscription + loyalty both named, no shipping/tracking dump', async () => {
    const o = await ask(MSG, WAG, WAG_P);
    console.log('WAG LOYALTY =>', o.responseText);
    expect(o.responseText).toMatch(/subscription[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/loyalty[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/shipping free|tracking bhi listed/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: subscription + loyalty quoted, no dump', async () => {
    const o = await ask(MSG, WAG_LISTED, WAG_P);
    console.log('WAG LOYALTY LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/subscription/i);
    expect(o.responseText).toMatch(/loyalty/i);
    expect(o.responseText).not.toMatch(/(subscription|loyalty)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/shipping free|tracking bhi listed/i);
  });
  it('variant reversed english: loyalty + subscription both named', async () => {
    const o = await ask('do purchases earn loyalty points, and can the cooling vest be sent monthly on subscription autoship?', WAG, WAG_P);
    console.log('WAG LOYALTY EN =>', o.responseText);
    expect(o.responseText).toMatch(/loyalty/i);
    expect(o.responseText).toMatch(/subscription|autoship|auto-ship/i);
    expect(o.responseText).not.toMatch(/shipping free|tracking/i);
  });
});

describe('brain0953 home API + webhooks + Zapier', () => {
  const MSG = 'BurFlow ki API aur webhooks milte hain kya developers ke liye, aur Zapier integration hai kya?';
  it('exact: API + webhooks + Zapier all named (quote or decline)', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME API =>', o.responseText);
    expect(o.responseText).toMatch(/\bAPI\b/i);
    expect(o.responseText).toMatch(/webhook/i);
    expect(o.responseText).toMatch(/zapier/i);
    expect(o.responseText).toMatch(/listed nahi|no native/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: API + webhooks quoted, Zapier still named decline', async () => {
    const o = await ask(MSG, HOME_LISTED, HOME_P);
    console.log('HOME API LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/API access/i);
    expect(o.responseText).toMatch(/webhook/i);
    expect(o.responseText).not.toMatch(/(API access|webhook)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/zapier/i);
    expect(o.responseText).toMatch(/listed nahi|no native/i);
  });
  it('variant reversed english: Zapier + webhooks + API all named', async () => {
    const o = await ask('is there a Zapier integration, and do developers get an API and webhooks?', HOME, HOME_P);
    console.log('HOME API EN =>', o.responseText);
    expect(o.responseText).toMatch(/zapier/i);
    expect(o.responseText).toMatch(/webhook/i);
    expect(o.responseText).toMatch(/\bAPI\b/i);
  });
});

describe('brain0953 fashion loyalty program + wishlist', () => {
  const MSG = 'loyalty program ke points milte hain kya, aur wishlist mein item save kar ke baad mein khareed sakte hain kya?';
  it('exact: loyalty + wishlist both named', async () => {
    const o = await ask(MSG, FASHION, FASHION_P);
    console.log('FASHION WISHLIST =>', o.responseText);
    expect(o.responseText).toMatch(/loyalty[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/wishlist[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: loyalty + wishlist quoted', async () => {
    const o = await ask(MSG, FASHION_LISTED, FASHION_P);
    console.log('FASHION WISHLIST LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/loyalty/i);
    expect(o.responseText).toMatch(/wishlist/i);
    expect(o.responseText).not.toMatch(/(loyalty|wishlist)[^.]*listed nahi/i);
  });
  it('variant reversed english: wishlist + loyalty both named', async () => {
    const o = await ask('can I save an item in a wishlist to buy later, and does the loyalty program give points?', FASHION, FASHION_P);
    console.log('FASHION WISHLIST EN =>', o.responseText);
    expect(o.responseText).toMatch(/wishlist/i);
    expect(o.responseText).toMatch(/loyalty/i);
  });
});

describe('brain0953 guards already PASS live — pin them', () => {
  it('fashion student + gift-card balance both named', async () => {
    const o = await ask('student discount milta hai kya, aur gift card ka balance check kar sakte hain kya?', FASHION, FASHION_P);
    console.log('GUARD FASHION STUDENT =>', o.responseText);
    expect(o.responseText).toMatch(/student[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/gift card[^.]*listed nahi/i);
  });
  it('elec student + screen repair both named', async () => {
    const o = await ask('student discount milta hai kya electronics par, aur screen repair service bhi karte hain kya?', ELEC, ELEC_P);
    console.log('GUARD ELEC STUDENT =>', o.responseText);
    expect(o.responseText).toMatch(/student[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/repair[^.]*listed nahi/i);
  });
  it('elec trade-in + home installation both named', async () => {
    const o = await ask('purana phone trade-in kar ke discount mil sakta hai kya, aur ghar par installation service bhi dete hain kya?', ELEC, ELEC_P);
    console.log('GUARD ELEC TRADEIN =>', o.responseText);
    expect(o.responseText).toMatch(/trade[- ]?in[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/installation[^.]*listed nahi/i);
  });
});

describe('brain0953 live reply shapes repaired at final verifier', () => {
  it('home pricing: all plans completed beside trial garble', () => {
    const out = repair(
      'BurFlow ke plans aur un ki monthly prices kya hain, aur free trial kitne din ka milta hai?',
      'Ji, free plan listed hai — Free $0/month. Is ke saath koi trial period ya end date listed nahi hai — ye monthly plan ke tor par listed hai, kitne din wala trial listed nahi hai. Bata dein konsa plan dekhna hai.',
      HOME);
    console.log('LIVE HOME PRICING =>', out);
    expect(out).toMatch(/Starter[^.]*\$29/);
    expect(out).toMatch(/Pro[^.]*\$49/);
    expect(out).toMatch(/Advanced[^.]*\$99/);
    expect(out).toMatch(/(free trial|trial)[^.]*listed nahi/i);
  });
  it('furn fabric/price dump stripped, swatch completed beside finance', () => {
    const out = repair(
      'sofa installments/finance par mil sakta hai kya, aur pehle fabric ke sample swatches bhej sakte hain kya?',
      'Product page ya team se confirm kar dein — chahein to main team se confirm karwa dun? Qiston (EMI/installments/Afterpay/layby) mein payment yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Fabric Sofa ki listed price GBP 799.00 hai. Team se confirm kar dein — main team se connect kar dunga. Fabric/material ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.',
      FURN);
    console.log('LIVE FURN SWATCH =>', out);
    expect(out).toMatch(/(installments|finance|qist)[^.]*listed nahi/i);
    expect(out).toMatch(/(swatch|sample)[^.]*listed nahi/i);
    expect(out).not.toMatch(/799|Fabric\/material ki tafseel/i);
  });
  it('dent pet template stripped, payment plan + emergency completed', () => {
    const out = repair(
      'ilaaj ka payment plan/installments ho sakte hain kya, aur same-day emergency appointment mil sakta hai kya?',
      'Surgery estimate, payment plan aur pet insurance claim yahan listed nahi hai, is liye main is ka wada ya andaza nahi kar sakta. Exact tafseel team confirm kar degi — main team se connect kar dunga.',
      DENT);
    console.log('LIVE DENT EMERGENCY =>', out);
    expect(out).toMatch(/(payment plan|installments|qist)[^.]*listed nahi/i);
    expect(out).toMatch(/emergency/i);
    expect(out).not.toMatch(/pet|surgery/i);
  });
  it('cons retainer false decline replaced, industry completed', () => {
    const out = repair(
      'monthly retainer par kaam karte hain kya, aur kis industry mein specialization hai aap ki?',
      'Monthly retainer kaam yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
      CONS);
    console.log('LIVE CONS RETAINER =>', out);
    expect(out).toMatch(/retainer|monthly advisory/i);
    expect(out).not.toMatch(/retainer[^.]*listed nahi/i);
    expect(out).toMatch(/(industry|industries|speciali[sz]ation)[^.]*listed nahi/i);
  });
  it('rest group substitute completed to private dining + catering', () => {
    const out = repair(
      'private dining room book ho sakta hai kya, aur ghar ke liye catering service bhi dete hain kya?',
      'Bari group booking (kitne log tak, birthday/function) ki capacity yahan listed nahi hai, is liye main group booking confirm nahi kar sakta. Apni date aur logon ki tadaad bhej dein, team confirm kar degi.',
      REST);
    console.log('LIVE REST CATERING =>', out);
    expect(out).toMatch(/private dining[^.]*listed nahi/i);
    expect(out).toMatch(/catering[^.]*listed nahi/i);
  });
  it('wag shipping/tracking dump stripped, loyalty completed beside subscription', () => {
    const out = repair(
      'cooling vest subscription/autoship par har mahine bhej sakte hain kya, aur loyalty points milte hain kya khareedari par?',
      'Subscription par har mahine auto-ship yahan listed nahi hai, is liye main auto-ship ka wada nahi kar sakta. Jo listed hai woh ye hai: Australia mein shipping free hai — checkout par koi shipping charge nahi lagta. Order dispatch ke baad tracking bhi listed hai. Team se confirm kar dein ke subscription option hai ya nahi.',
      WAG);
    console.log('LIVE WAG LOYALTY =>', out);
    expect(out).toMatch(/subscription[^.]*listed nahi/i);
    expect(out).toMatch(/loyalty[^.]*listed nahi/i);
    expect(out).not.toMatch(/shipping free|tracking bhi listed/i);
  });
  it('home Zapier-only completed with API + webhooks', () => {
    const out = repair(
      'BurFlow ki API aur webhooks milte hain kya developers ke liye, aur Zapier integration hai kya?',
      'Zapier ki native integration yahan listed nahi hai, is liye main us ka wada nahi karunga. Chahein to main demo book kar dun, ya team se connect kar dun taake confirm ho jaye?',
      HOME);
    console.log('LIVE HOME API =>', out);
    expect(out).toMatch(/\bAPI\b[^.]*listed nahi/i);
    expect(out).toMatch(/webhook[^.]*listed nahi/i);
    expect(out).toMatch(/zapier[^.]*listed nahi/i);
  });
  it('fashion loyalty-only completed with wishlist', () => {
    const out = repair(
      'loyalty program ke points milte hain kya, aur wishlist mein item save kar ke baad mein khareed sakte hain kya?',
      'Loyalty points ya loyalty program yahan listed nahi hai, is liye main points ka wada nahi kar sakta. Listed prices aur policies bata dun?',
      FASHION);
    console.log('LIVE FASHION WISHLIST =>', out);
    expect(out).toMatch(/loyalty[^.]*listed nahi/i);
    expect(out).toMatch(/wishlist[^.]*listed nahi/i);
  });
});
