/**
 * Brain159 — fresh unseen typed compound wordings,
 * reproduce-first on Brain158 tip 4e41ec8d: 9/20 fail
 * (P12 country half also dropped under a tightened
 * assertion). Dispatch/delivery-time, faulty, shipping-
 * charge, return-postage, ship-scope, plan-price (prise
 * typo, nearest-plan binding) and widget-embed halves
 * were silently dropped beside a compound companion.
 * Generic core, own-tenant KB only, nothing invented.
 */
import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
const STORE_KB = [
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia] Product: Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Refund policy — WagBreeze Australia] Shop products View cart Prices in AUD Returns policy applies. Change of mind We do not offer change-of-mind refunds, except as required by Australian consumer law. Wrong size You can request a wrong-size exchange within 30 days of delivery. You pay the return postage, and we will send the replacement free of charge. Faulty or damaged If your item arrives faulty or damaged, send us a photo and we will offer a refund or replacement.',
  '[Privacy policy] We collect your name, email address, delivery address and order details when you place an order, and we use them to fulfil your order and provide support. We do not sell your personal information. We do not train AI models on your data.',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime. Start free, no credit card required.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff',
  '[Demo] Book a demo to see BurFlow on your own website. A demo request needs only your name and contact details; no credit card is required to book a demo.',
  '[Privacy] We collect account and usage data to run the service. We do not sell your data. We do not train AI models on your business data.',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
function ask(message: string, kb = STORE_KB, profile: any = STORE) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
// [label, msg, kb, profile, mustMatch[]]
const CASES: any[] = [
 ['P1 dispatch+exchange+faulty RU','order kitne din mein dispatch hoga, size ghalat aya to exchange kitne din mein hoga, aur cheez kharab nikli to kya hoga?',STORE_KB,STORE,[/1-3|1–3/,/30/,/faulty|damaged|kharab|photo/i]],
 ['P2 delivery time+shipping cost+exchange EN','How long does delivery take, is shipping free, and can I exchange if the size is wrong?',STORE_KB,STORE,[/7-17/,/free/i,/30|exchange/i]],
 ['P3 XS stock+price+delivery free RU','vest XS size available hai kya, price kya hai, aur delivery free hai?',STORE_KB,STORE,[/stock|available/i,/59\.95/,/free/i]],
 ['P4 negation 2pack single price+delivery','mujhe 2-pack nahi chahiye, single vest ki price batao aur delivery charge kitna hai?',STORE_KB,STORE,[/59\.95/,/free/i]],
 ['P5 typo price+delivery','vest ki prise kya hai aur delivry free hai kya?',STORE_KB,STORE,[/59\.95/,/free/i]],
 ['P6 typo shipping days+exchange','shiping kitne din lagegi aur exchang ho jayega agar size ghalat aya to?',STORE_KB,STORE,[/7-17|1-3/,/30|exchange/i]],
 ['P7 order how+price RU','order kaise karoon aur vest kitne ki hai?',STORE_KB,STORE,[/order/i,/59\.95/]],
 ['P8 single vs 2pack per vest+delivery','single vs 2-pack konsa sasta padta hai per vest, aur delivery charge bhi bata dein?',STORE_KB,STORE,[/59\.95/,/99\.95/,/free/i]],
 ['P9 faulty photo+return postage who','agar vest faulty aya to photo bhejna hoga kya, aur wrong size par return postage kon dega?',STORE_KB,STORE,[/photo/i,/return postage/i]],
 ['P10 change of mind+wrong size','mann badal jaye to refund milega kya, aur size ghalat ho to exchange hoga?',STORE_KB,STORE,[/change.of.mind|mann/i,/30|exchange/i]],
 ['H1 demo+cancel+setup fee','demo kaise book karoon, plan cancel kabhi bhi kar sakte hain kya, aur setup fee kitni hai?',HOME_KB,SAAS,[/demo/i,/cancel/i,/setup/i]],
 ['H2 starter conv+pro price+free card','Starter mein kitni conversations milti hain, Pro kitne ka hai, aur free start par card chahiye kya?',HOME_KB,SAAS,[/3,000/,/\$49/,/no credit card|card.*nahi|nahi.*card/i]],
 ['H3 negation pro starter price+conv','mujhe Pro nahi chahiye, Starter kitne ka hai aur usmein conversations kitni hain?',HOME_KB,SAAS,[/\$29/,/3,000/]],
 ['H4 analytics+handoff+advanced price','analytics milta hai kya, human handoff hai kya, aur Advanced kitne ka hai?',HOME_KB,SAAS,[/analytics/i,/handoff/i,/\$99/]],
 ['H5 typo pro price+demo','pro plan ki prise kya hai aur demo kaise book karoon?',HOME_KB,SAAS,[/\$49/,/demo/i]],
 ['H6 free conv+starter price EN','How many conversations does the Free plan include, and what does Starter cost?',HOME_KB,SAAS,[/100/,/\$29/]],
 ['H7 billed how+cancel EN','How am I billed for Pro, and can I cancel anytime?',HOME_KB,SAAS,[/Whop|monthly/i,/cancel/i]],
 ['P11 price+dispatch EN','What is the vest price and how soon do you dispatch orders?',STORE_KB,STORE,[/59\.95/,/1-3/]],
 ['P12 delivery address country+price','kya aap Australia se bahar bhi bhejte hain, aur vest ki price kya hai?',STORE_KB,STORE,[/ship within Australia/i,/59\.95/]],
 ['H8 widget embed+free price','widget website par lag sakta hai kya, aur Free plan kitne ka hai?',HOME_KB,SAAS,[/widget|embed/i,/\$0|free/i]],
];
describe('brain159 compound halves', () => {
  for (const [label, msg, kb, prof, must] of CASES) {
    it(label, async () => {
      const out = await ask(msg, kb, prof);
      console.log(label, '=>', out.responseText);
      for (const re of must) expect(out.responseText, label+' missing '+re).toMatch(re);
      expect(out.responseText).not.toMatch(CANNED);
    });
  }
});

const CLOTHING_KB = [
  '[Cotton Shirt] Product: Cotton Shirt\nPrice: AUD 40.00\nVariant: M | Price: AUD 40.00',
  '[Shipping] Shipping is free within Australia. Dispatch within 2 business days. Estimated delivery is 3-5 days after dispatch.',
].join('\n\n');
const CLOTHING: any = { companyName: 'Thread Co', businessType: 'Clothing store e-commerce' };
describe('brain159 guards', () => {
  it('generic clothing dispatch+delivery from own KB, no vest leak', async () => {
    const out = await ask('shirt kitne din mein dispatch hogi, aur delivery kitne din lagegi?', CLOTHING_KB, CLOTHING);
    console.log('G-CLOTH:', out.responseText);
    expect(out.responseText).toMatch(/2/);
    expect(out.responseText).toMatch(/3-5/);
    expect(out.responseText).not.toMatch(/59\.95|vest|7-17/i);
  });
  it('homepage dispatch ask invents no store dispatch figure', async () => {
    const out = await ask('order kitne din mein dispatch hoga, aur Pro kitne ka hai?', HOME_KB, SAAS);
    console.log('G-HOME:', out.responseText);
    expect(out.responseText).not.toMatch(/1-3 business|7-17/);
    expect(out.responseText).toMatch(/\$49/);
  });
  it('store plan-price ask invents no SaaS plan price', async () => {
    const out = await ask('Pro plan ki prise kya hai, aur vest kitne ki hai?');
    console.log('G-STORE:', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/\$49\/month/);
  });
  it('single dispatch ask still answered, no duplicate facet', async () => {
    const out = await ask('order kitne din mein dispatch hoga?');
    console.log('G-SINGLE:', out.responseText);
    expect(out.responseText).toMatch(/1-3/);
    expect((out.responseText.match(/1-3/g) || []).length).toBeLessThanOrEqual(2);
  });
});
