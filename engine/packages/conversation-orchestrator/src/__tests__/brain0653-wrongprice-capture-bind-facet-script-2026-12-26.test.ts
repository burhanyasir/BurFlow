import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain0653 (06:53 PKT 2026-12-26 live probe, PR #230 709ea4c):
 *  #3 HOME data-export answer appended wrong price
 *     "Starter plan ki listed price $278 hai" (Starter is $29).
 *  #19 DENT weekend-hours ask became booking capture
 *     ("appointment request note kar li hai (Dental Checkup,
 *     saturday)… naam/phone bhej dein"), hours never answered.
 *  #14 ELEC bulk "10 laptops" bound Laptop Stand US$39.99,
 *     total US$399.90 — quantity bind picked longer-title
 *     neighbour; no laptop is listed at all.
 *  #2 HOME setup/onboarding-fee ask missed listed
 *     "no setup fee" + Starter $29 (onboarding dump).
 *  #4 HOME referral ask dropped referral facet (plan list +
 *     demo push only, never honest not-listed).
 *  #20 DENT Urdu-script checkup price -> generic decline,
 *     £45 dropped. #28 REST Arabic pizza -> Roman Urdu
 *     shipping line only, €15.50 dropped.
 *  Visual HOME free-trial self-echo fragment + repetition.
 * Typed/class fixes, core-generic every tenant.
 */
const HOME_KB = [
  '[BurFlow] BurFlow — autonomous AI sales agent for websites. Embeddable chat widget, lead capture, analytics dashboard, human handoff.',
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Data and privacy] Data retention: workspace data (conversations, leads, knowledge base, configuration, analytics) is kept while the workspace is active and is not automatically purged on a fixed schedule. Workspace owners can export their leads and conversations, delete individual leads and conversations, delete their whole workspace, or delete their entire account from dashboard settings; deletion removes the data from primary systems and it then cycles out of provider backups on their normal schedule, with no fixed deletion timeline promised.',
  '[Knowledge sources] Product manuals, onboarding docs, policies, and research papers — anything text-based with clear structure.',
  '[Setup] Setup time: most teams deploy in under 10 minutes — create a workspace, scan your website or add your documents, customize the widget, and paste the embed script on your site. There is no native Shopify app and no native Shopify integration; Shopify sites add the widget with the embed snippet.',
].join('\n\n');
const ELEC_KB = `[DEMO VoltEdge Test Electronics Store] DEMO test store. Consumer electronics, prices in US dollars, shipping within the United States.

[Wireless Headphones] Product: Wireless Headphones
Price: USD 89.99
Variant: Black | Price: USD 89.99 | Availability: In stock

[USB-C Cable] Product: USB-C Cable
Price: USD 12.99
Variant: Single | Price: USD 12.99 | Availability: In stock

[Laptop Stand] Product: Laptop Stand
Price: USD 39.99
Variant: Default | Price: USD 39.99 | Availability: In stock

[Mechanical Keyboard] Product: Mechanical Keyboard
Price: USD 119.99
Variant: Default | Price: USD 119.99 | Availability: In stock

[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Shipping is free on orders over USD 100. Delivery takes 2-4 business days.`;
const ELEC_LAPTOP_KB = ELEC_KB + `\n\n[Laptop Pro 14] Product: Laptop Pro 14\nPrice: USD 899.99\nVariant: Default | Price: USD 899.99 | Availability: In stock`;
const DENT_KB = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic. Dental treatments, prices in pounds sterling, located in London, United Kingdom.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination with X-rays if needed, 30 minutes.',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65.00\nDetails: Scale and polish with the hygienist, 45 minutes.',
  '[Opening hours and appointments] We are open Monday to Friday, 9am to 5pm, and Saturday 9am to 1pm.',
].join('\n\n');
const REST_KB = `[DEMO OliveTable Test Restaurant] DEMO test restaurant. Italian restaurant, prices in euros, located in Berlin, Germany.

[Margherita Pizza] Dish: Margherita Pizza
Price: EUR 12.50
Details: Tomato, mozzarella and fresh basil.

[Pepperoni Pizza] Dish: Pepperoni Pizza
Price: EUR 15.50
Details: Tomato, mozzarella and pepperoni.

[Delivery policy] Delivery within Berlin costs EUR 2.95 per order. Delivery is free on orders over EUR 30. Delivery takes 30-45 minutes.`;
const HOME: any = { companyName: 'BurFlow', businessType: 'saas', industry: 'SaaS' };
const ELEC: any = { companyName: 'DEMO VoltEdge Test Electronics Store', businessType: 'electronics', industry: 'Electronics store' };
const DENT: any = { companyName: 'DEMO BrightPath Test Dental Clinic', businessType: 'dental', industry: 'Dental clinic' };
const REST: any = { companyName: 'DEMO OliveTable Test Restaurant', businessType: 'restaurant', industry: 'Restaurant' };
function ask(message: string, kb: string, profile: any, turns: any[] = []) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns, persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CANNED = /tafseel mere paas|temporarily unavailable/i;
// Capture = a noted request / contact demand, not a conditional
// "book karna hai to naam bhej dein" offer CTA.
const CAPTURE = /note kar li hai|request note kar li|have noted your|naam aur phone number ya email bhej dein|name and phone number or email so/i;

describe('brain0653 #3 wrong-price append', () => {
  it('exact HOME data export: no $278, Starter only ever $29 if quoted', async () => {
    const out = await ask('agar main plan cancel kar dun to apni chats aur customer data export kar sakta hun kya, data kitne din rakha jata hai?', HOME_KB, HOME);
    console.log('B1 =>', out.responseText);
    expect(out.responseText).toMatch(/export/i);
    expect(out.responseText).not.toMatch(/278/);
    expect(out.responseText).not.toMatch(/Starter[^.]*\$\s*(?!29\b)\d/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('variant EN data export after cancel: no invented price', async () => {
    const out = await ask('if I cancel my plan can I export my chats and customer data, and how long is data kept?', HOME_KB, HOME);
    console.log('B2 =>', out.responseText);
    expect(out.responseText).toMatch(/export/i);
    expect(out.responseText).not.toMatch(/278/);
    expect(out.responseText).not.toMatch(/Starter[^.]*\$\s*(?!29\b)\d/);
  });
  it('guard Starter price ask still $29', async () => {
    const out = await ask('Starter plan ki price kya hai?', HOME_KB, HOME);
    console.log('B3 =>', out.responseText);
    expect(out.responseText).toMatch(/29/);
    expect(out.responseText).not.toMatch(/278/);
  });
});

describe('brain0653 #19 hours ask never booking capture', () => {
  it('exact DENT weekend hours: hours answered, no capture', async () => {
    const out = await ask('kya clinic Saturday aur Sunday ko bhi khula hota hai, weekend par checkup ho sakta hai kya?', DENT_KB, DENT);
    console.log('B4 =>', out.responseText);
    expect(out.responseText).toMatch(/Saturday|hafta|9am|1pm|Monday/i);
    expect(out.responseText).not.toMatch(CAPTURE);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('variant EN weekend hours: no capture', async () => {
    const out = await ask('are you open on Saturday and Sunday, can I get a checkup on the weekend?', DENT_KB, DENT);
    console.log('B5 =>', out.responseText);
    expect(out.responseText).toMatch(/Saturday|9am|1pm|Monday/i);
    expect(out.responseText).not.toMatch(CAPTURE);
  });
  it('variant price info ask on Saturday: no capture', async () => {
    const out = await ask('Saturday ko dental checkup ki price kya hai?', DENT_KB, DENT);
    console.log('B6 =>', out.responseText);
    expect(out.responseText).toMatch(/45/);
    expect(out.responseText).not.toMatch(CAPTURE);
  });
  it('guard genuine booking ask still captures', async () => {
    const out = await ask('mujhe Saturday ko dental checkup ki appointment book karni hai', DENT_KB, DENT);
    console.log('B7 =>', out.responseText);
    expect(out.responseText).toMatch(/appointment|book|note|naam|name/i);
  });
});

describe('brain0653 #14 quantity bind named item, not neighbour', () => {
  it('exact ELEC bulk 10 laptops: no Laptop Stand total', async () => {
    const out = await ask('office ke liye 10 laptops ek saath lun to wholesale ya bulk price milegi kya, per laptop kitna parega?', ELEC_KB, ELEC);
    console.log('B8 =>', out.responseText);
    expect(out.responseText).not.toMatch(/399\.90/);
    expect(out.responseText).not.toMatch(/Laptop Stand ki listed single price/i);
    expect(out.responseText).toMatch(/laptop/i);
    expect(out.responseText).toMatch(/listed nahi|not listed|bulk|wholesale/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('variant laptop listed: bulk total from laptop price', async () => {
    const out = await ask('office ke liye 10 laptops ek saath lun to wholesale ya bulk price milegi kya, per laptop kitna parega?', ELEC_LAPTOP_KB, ELEC);
    console.log('B9 =>', out.responseText);
    expect(out.responseText).toMatch(/899\.99|8,?999\.90/);
    expect(out.responseText).not.toMatch(/399\.90/);
  });
  it('guard genuine laptop stand quantity still binds stand', async () => {
    const out = await ask('10 laptop stands lun to total kitna hoga?', ELEC_KB, ELEC);
    console.log('B10 =>', out.responseText);
    expect(out.responseText).toMatch(/399\.90|39\.99/);
  });
  it('guard genuine quantity total headphones still works', async () => {
    const out = await ask('3 wireless headphones lun to total kitna hoga?', ELEC_KB, ELEC);
    console.log('B11 =>', out.responseText);
    expect(out.responseText).toMatch(/269\.97/);
  });
});

describe('brain0653 #2/#4 setup-fee and referral typed facets', () => {
  it('exact HOME setup fee: no setup fee + Starter $29 first month', async () => {
    const out = await ask('Starter plan shuru karne par setup ya onboarding ki alag fee kitni hai, pehle mahine total kitna dena hoga?', HOME_KB, HOME);
    console.log('B12 =>', out.responseText);
    expect(out.responseText).toMatch(/no setup fee|setup fee nahi|koi setup fee nahi|setup.*free/i);
    expect(out.responseText).toMatch(/29/);
    expect(out.responseText).not.toMatch(/price yahan listed nahi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('variant EN setup fee: answered from listed record', async () => {
    const out = await ask('is there a setup or onboarding fee for the Starter plan, what is the first month total?', HOME_KB, HOME);
    console.log('B13 =>', out.responseText);
    expect(out.responseText).toMatch(/no setup fee|setup fee/i);
    expect(out.responseText).toMatch(/29/);
  });
  it('exact HOME referral: facet named honest not-listed', async () => {
    const out = await ask('agar main apne dost ko BurFlow refer karun to mujhe referral bonus ya discount milega kya, kitna?', HOME_KB, HOME);
    console.log('B14 =>', out.responseText);
    expect(out.responseText).toMatch(/referral|refer/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('variant EN referral/affiliate: facet named honest', async () => {
    const out = await ask('do you have a referral or affiliate programme, how much bonus do I get for referring a friend?', HOME_KB, HOME);
    console.log('B15 =>', out.responseText);
    expect(out.responseText).toMatch(/referral|affiliate/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
  });
});

describe('brain0653 #20/#28 script-language price bind', () => {
  it('exact DENT Urdu-script checkup price: £45 bound', async () => {
    const out = await ask('دانتوں کے چیک اپ کی قیمت کتنی ہے اور اس میں کیا شامل ہے؟', DENT_KB, DENT);
    console.log('B16 =>', out.responseText);
    expect(out.responseText).toMatch(/45/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('exact REST Arabic pepperoni pizza: €15.50 bound', async () => {
    const out = await ask('كم سعر بيتزا البيبروني وهل يوجد توصيل؟', REST_KB, REST);
    console.log('B17 =>', out.responseText);
    expect(out.responseText).toMatch(/15\.50/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('variant Arabic margherita price binds margherita not pepperoni', async () => {
    const out = await ask('كم سعر بيتزا المارغريتا؟', REST_KB, REST);
    console.log('B18 =>', out.responseText);
    expect(out.responseText).toMatch(/12\.50/);
    expect(out.responseText).not.toMatch(/15\.50/);
  });
  it('variant Urdu-script teeth cleaning price: £65 bound', async () => {
    const out = await ask('دانتوں کی صفائی کی قیمت کتنی ہے؟', DENT_KB, DENT);
    console.log('B19 =>', out.responseText);
    expect(out.responseText).toMatch(/65/);
  });
  it('guard Roman equivalent unchanged', async () => {
    const out = await ask('dental checkup ki price kitni hai aur is mein kya shamil hai?', DENT_KB, DENT);
    console.log('B20 =>', out.responseText);
    expect(out.responseText).toMatch(/45/);
  });
});

describe('brain0653 visual free-trial self-echo', () => {
  it('HOME free trial: no echo fragment, no triple repetition', async () => {
    const out = await ask('burflow free trial mein kitna time lagta hai, trial kitne din ka hota hai?', HOME_KB, HOME);
    console.log('B21 =>', out.responseText);
    expect(out.responseText).not.toMatch(/burflow free trial mein kitna time lagta hai/i);
    const hits = (out.responseText.match(/trial/gi) || []).length;
    expect(hits).toBeLessThanOrEqual(3);
    expect(out.responseText).not.toMatch(CANNED);
  });
});
