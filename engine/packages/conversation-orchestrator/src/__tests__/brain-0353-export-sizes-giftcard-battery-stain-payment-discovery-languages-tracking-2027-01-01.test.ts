import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain 03:53 PKT 2027-01-01 live defects (backend aa53923,
 * live-probe-0353): dropped halves / misbinds / duplicates / dumps /
 * lead-capture + workflow hijacks in compound asks. Each half must
 * complete by name from this tenant's KB, or honestly decline as not
 * listed — never invented, never another facet's answer.
 */
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites.',
  '[Pricing] Free plan $0/month. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
  '[Features] Features include API access, visitor analytics, lead capture and a website widget in 26 languages.',
  '[Privacy] Workspace owners can export their leads and conversations, delete individual leads and conversations, delete their whole workspace, or delete their entire account from dashboard settings.',
].join('\n\n');
const HOME_LISTED = `${HOME}\n\n[Deletion] After account deletion, data is permanently deleted within 30 days.\n\n[Handoff] Human agent handoff is available from 9am to 6pm on weekdays.`;
const WAG = [
  '[WagBreeze] Pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95',
  '[Shipping] Free shipping Australia-wide. Orders are dispatched within 1-3 business days.',
  '[Exchange] Wrong-size exchange is available within 30 days of delivery. You pay the return postage, and we will send the replacement free of charge.',
].join('\n\n');
const WAG_LISTED = `${WAG}\n\n[Sizing] If your dog is between sizes, we recommend sizing up to the larger size.`;
const FASHION = [
  '[DEMO Test Fashion Store] Fashion store, prices in euros.',
  '[Summer Dress] Product: Summer Dress\nPrice: EUR 49.95',
  '[Shipping] Shipping is available to delivery addresses in the European Union.',
  '[Exchange] Wrong-size exchange is available within 30 days of delivery. A free return label is included for EU orders. Items must be unworn with tags attached.',
].join('\n\n');
const FASHION_LISTED = `${FASHION}\n\n[Gift card] Gift card balance can be checked on the gift card page by entering the card number.\n\n[Size guide] The size guide lists chest measurements in centimetres (cm).`;
const ELEC = [
  '[DEMO Test Electronics Store] Electronics store, prices in US dollars.',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 79',
  '[Bluetooth Speaker] Product: Bluetooth Speaker\nPrice: USD 49',
  '[USB-C Cable] Product: USB-C Cable\nPrice: USD 12.99',
  '[Warranty] All electronics include a 2-year warranty covering manufacturing defects.',
].join('\n\n');
const ELEC_LISTED = `${ELEC}\n\n[Battery] Phone battery replacement is available in store.\n\n[Data transfer] Data transfer from your old phone to a new phone is available in store.`;
const FURN = [
  '[DEMO Test Furniture Store] Furniture store, prices in pounds.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799',
  '[Assembly] Optional assembly service costs GBP 49 per item, booked at checkout.',
  '[Delivery] Delivery takes 7-10 days after dispatch. Shipping charge GBP 29.',
].join('\n\n');
const FURN_LISTED = `${FURN}\n\n[Care] Tea stains on sofa fabric can be cleaned with a damp cloth and mild soap.\n\n[Upstairs delivery] The delivery team can carry furniture upstairs to upper floors even without a lift.`;
const DENT = [
  '[DEMO Test Dentist] Dental clinic, prices in pounds.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299',
  '[White Filling] Service: White Filling\nPrice: GBP 120',
  '[Root Canal Treatment] Service: Root Canal Treatment\nPrice: GBP 450',
].join('\n\n');
const DENT_LISTED = `${DENT}\n\n[Children] Children can have a dental checkup from age 3.\n\n[Payment plan] A monthly payment plan is available for larger treatments.`;
const CONS = [
  '[DEMO Test Consultant] Business consultancy, prices in US dollars.',
  '[Discovery Call] Service: Discovery Call\nFree 30 minute introductory call to understand your goals, no obligation.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150',
  '[Monthly Advisory] Service: Monthly Advisory\nPrice: USD 1200',
].join('\n\n');
const CONS_LISTED = `${CONS}\n\n[Industries] We have worked with clients in retail, healthcare and finance industries.`;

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
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const count = (s: string, re: RegExp) => (s.match(new RegExp(re, 'gi')) || []).length;

describe('brain0353 home export + delete timeline', () => {
  const MSG = 'agar main BurFlow chor doon to apna data export kar sakta hoon kya, aur account delete karne par data kitne din mein permanently delete hota hai?';
  it('exact: export quoted, deletion timeline named honest decline, no invented days', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME EXPORT DELETE =>', o.responseText);
    expect(o.responseText).toMatch(/export/i);
    expect(o.responseText).toMatch(/(permanent\w* delete|delete[^.]*kitne din|deletion)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/\d+\s*(din|days?)\b/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: 30-day permanent deletion quoted, no false decline', async () => {
    const o = await ask(MSG, HOME_LISTED, HOME_P);
    console.log('HOME EXPORT DELETE LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/export/i);
    expect(o.responseText).toMatch(/30\s*(din|days?)/i);
    expect(o.responseText).not.toMatch(/(permanent\w* delete|deletion)[^.]*listed nahi/i);
  });
  it('variant english: export + deletion timeline both named', async () => {
    const o = await ask('if I leave BurFlow can I export my data, and how many days until data is permanently deleted after account deletion?', HOME, HOME_P);
    console.log('HOME EXPORT DELETE EN =>', o.responseText);
    expect(o.responseText).toMatch(/export/i);
    expect(o.responseText).toMatch(/permanent\w* delet\w*/i);
    expect(o.responseText).not.toMatch(/\d+\s*days?\b/i);
  });
});

describe('brain0353 wag between sizes + exchange postage', () => {
  const MSG = 'mera dog do sizes ke darmiyan hai to bara size loon ya chota, aur agar size ghalat aa jaye to exchange ki return postage kon dega?';
  it('exact: between-sizes named, postage exact kept, no duplicate English sentence', async () => {
    const o = await ask(MSG, WAG, WAG_P);
    console.log('WAG BETWEEN =>', o.responseText);
    expect(o.responseText).toMatch(/(between sizes|do sizes ke (darmiyan|beech)|bara size|chota size|size up|size down)[^.]*listed nahi|between sizes[^.]*recommend/i);
    expect(o.responseText).toMatch(/postage/i);
    expect(o.responseText).toMatch(/replacement[^.]*free|free[^.]*replacement/i);
    expect(o.responseText).not.toMatch(/You pay the return postage/i);
    expect(count(o.responseText, /replacement[^.]*free/g)).toBeLessThanOrEqual(1);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: sizing-up guidance quoted', async () => {
    const o = await ask(MSG, WAG_LISTED, WAG_P);
    console.log('WAG BETWEEN LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/between sizes|sizing up|larger size|bara size/i);
    expect(o.responseText).not.toMatch(/between sizes[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/postage/i);
    expect(o.responseText).not.toMatch(/You pay the return postage/i);
  });
});

describe('brain0353 fashion gift-card balance + size-guide chest units', () => {
  const MSG = 'gift card ka balance kaise check karoon, aur size guide mein chest measurement inches mein hai ya cm mein?';
  it('exact: gift-card balance named, chest units named, no gift-shipping sentence', async () => {
    const o = await ask(MSG, FASHION, FASHION_P);
    console.log('FASHION GIFTCARD =>', o.responseText);
    expect(o.responseText).toMatch(/gift card[^.]*balance|balance[^.]*gift card/i);
    expect(o.responseText).toMatch(/(size guide|chest)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/seedha lene wale|gift ke liye product/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: balance check + chest in cm quoted', async () => {
    const o = await ask(MSG, FASHION_LISTED, FASHION_P);
    console.log('FASHION GIFTCARD LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/gift card balance/i);
    expect(o.responseText).toMatch(/chest[^.]*\bcm\b|centimetres/i);
    expect(o.responseText).not.toMatch(/(gift card|size guide|chest)[^.]*listed nahi/i);
  });
});

describe('brain0353 elec battery replace + data transfer', () => {
  const MSG = 'phone ki battery replace ho sakti hai kya aur kitni dair lagti hai, aur purane phone se data transfer bhi kar dete hain kya?';
  it('exact: battery replacement itself named, data transfer named, no privacy misbind, no service dump', async () => {
    const o = await ask(MSG, ELEC, ELEC_P);
    console.log('ELEC BATTERY =>', o.responseText);
    expect(o.responseText).toMatch(/(battery replacement|battery replace hona|battery badalna)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/data transfer[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/personal data bechna|privacy/i);
    expect(o.responseText).not.toMatch(/listed services ye hain|Wireless Headphones/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: battery replacement + data transfer quoted', async () => {
    const o = await ask(MSG, ELEC_LISTED, ELEC_P);
    console.log('ELEC BATTERY LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/battery replacement/i);
    expect(o.responseText).toMatch(/data transfer/i);
    expect(o.responseText).not.toMatch(/(battery|data transfer)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/personal data bechna|privacy/i);
  });
});

describe('brain0353 furn stain cleaning + stairs/no-lift delivery', () => {
  const MSG = 'sofa fabric par chai ka stain lag jaye to saaf ho jata hai kya, aur teesri manzil par lift na ho to delivery team upar le jayegi kya?';
  it('exact: stain named, floor/lift delivery named, no material/skin misbind, no price/shipping dump', async () => {
    const o = await ask(MSG, FURN, FURN_P);
    console.log('FURN STAIN =>', o.responseText);
    expect(o.responseText).toMatch(/stain[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/(lift|manzil|floor|upar|stairs|upstairs)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/material aur skin|skin safety/i);
    expect(o.responseText).not.toMatch(/799|Shipping charge/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: stain cleaning + carry upstairs quoted', async () => {
    const o = await ask(MSG, FURN_LISTED, FURN_P);
    console.log('FURN STAIN LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/stain/i);
    expect(o.responseText).toMatch(/upstairs|upper floors|without a lift/i);
    expect(o.responseText).not.toMatch(/(stain|lift|upstairs)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Shipping charge|material ke baray/i);
  });
});

describe('brain0353 dent kids age + monthly payment plan', () => {
  const MSG = 'bachon ka checkup kis umar se karte hain, aur bare treatment ke liye monthly payment plan milta hai kya?';
  it('exact: age decline once only, payment plan named, no service dump', async () => {
    const o = await ask(MSG, DENT, DENT_P);
    console.log('DENT KIDS =>', o.responseText);
    expect(o.responseText).toMatch(/umar|age/i);
    expect(count(o.responseText, /listed nahi/g)).toBeLessThanOrEqual(2);
    expect(count(o.responseText, /(umar \(age suitability\)|bachon checkup kis umar)/g)).toBeLessThanOrEqual(1);
    expect(o.responseText).toMatch(/payment plan[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/listed services ye hain|Teeth Whitening/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: kids from age 3 + payment plan quoted', async () => {
    const o = await ask(MSG, DENT_LISTED, DENT_P);
    console.log('DENT KIDS LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/age 3|umar[^.]*3/i);
    expect(o.responseText).toMatch(/monthly payment plan/i);
    expect(o.responseText).not.toMatch(/(payment plan|umar|age)[^.]*listed nahi/i);
  });
});

describe('brain0353 cons free discovery call + industries', () => {
  const MSG = 'pehli discovery call free hoti hai kya aur kitni dair ki, aur kin industries ke clients ke saath kaam kar chuke hain?';
  it('exact: free 30-min discovery kept, no free-gift contradiction, industries named, no strategy price dump', async () => {
    const o = await ask(MSG, CONS, CONS_P);
    console.log('CONS DISCOVERY =>', o.responseText);
    expect(o.responseText).toMatch(/discovery[^.]*free|free[^.]*30/i);
    expect(o.responseText).not.toMatch(/free gift|doosri cheez free|free ka wada nahi/i);
    expect(o.responseText).toMatch(/industr\w*[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Strategy Consultation|USD 150/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: industries quoted', async () => {
    const o = await ask(MSG, CONS_LISTED, CONS_P);
    console.log('CONS DISCOVERY LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/retail|healthcare|finance/i);
    expect(o.responseText).not.toMatch(/industr\w*[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/free gift/i);
  });
});

describe('brain0353 home languages + human handoff hours', () => {
  const MSG = 'BurFlow widget kin languages mein jawab de sakta hai, aur human agent ko handoff kis time available hota hai?';
  it('exact: listed 26 languages quoted, handoff availability named, Roman Urdu, no lead-capture hijack', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME LANG =>', o.responseText);
    expect(o.responseText).toMatch(/26 languages|languages[^.]*26/i);
    expect(o.responseText).toMatch(/(handoff|human agent)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/What's the email|Of course|connect you with our team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: handoff hours quoted, no false decline', async () => {
    const o = await ask(MSG, HOME_LISTED, HOME_P);
    console.log('HOME LANG LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/26 languages/i);
    expect(o.responseText).toMatch(/9am|6pm/i);
    expect(o.responseText).not.toMatch(/(handoff|human agent)[^.]*listed nahi/i);
  });
  it('variant english: languages + handoff both named, no lead capture', async () => {
    const o = await ask('which languages can the BurFlow widget answer in, and at what times is human agent handoff available?', HOME, HOME_P);
    console.log('HOME LANG EN =>', o.responseText);
    expect(o.responseText).toMatch(/26 languages/i);
    expect(o.responseText).toMatch(/handoff/i);
    expect(o.responseText).not.toMatch(/What's the email/i);
  });
});

describe('brain0353 fashion tracking number where + address change after order', () => {
  const MSG = 'order tracking number kahan milega, aur order place karne ke baad delivery address change ho sakta hai kya?';
  it('exact: tracking-where named, address-change named, Roman Urdu, no order-number workflow hijack', async () => {
    const o = await ask(MSG, FASHION, FASHION_P);
    console.log('FASHION TRACKING =>', o.responseText);
    expect(o.responseText).toMatch(/tracking[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/address change[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/What is your order number/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: tracking in confirmation + address change quoted', async () => {
    const kb = `${FASHION}\n\n[Tracking] Your tracking number is sent in the shipping confirmation email.\n\n[Address change] Delivery address change is possible before dispatch by contacting support.`;
    const o = await ask(MSG, kb, FASHION_P);
    console.log('FASHION TRACKING LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/tracking number[^.]*confirmation|confirmation[^.]*tracking/i);
    expect(o.responseText).toMatch(/address change/i);
    expect(o.responseText).not.toMatch(/(tracking|address change)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/What is your order number/i);
  });
});
