import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain0453 (04:53 PKT 2026-12-26 live probe, PR #230 709ea4c):
 * three NEW facet misroutes, typed asks:
 *  #24 CONS angry price "aap US$150 kyun lete ho?" -> privacy
 *      purpose ("Kis liye collect hota hai (purpose)"), price
 *      never addressed. Root class: the privacy collect verb
 *      set carries RU "lete" (take) with no object typing, so
 *      a money-object why-ask ("kyun lete ho" + amount /
 *      mehenga) enters the data-purpose facet.
 *  #21 DENT "appointment reschedule karni ho to kitne din
 *      pehle batana parta hai, koi charges to nahi?" -> order
 *      lead-time facet ("kitne din pehle" shape, no booking
 *      object typing), charges facet dropped.
 *  #10 FASH "size exchange ho jayega ya refund hi milega,
 *      dono mein farq batao" -> refund-TIMING facet ("refund"
 *      + "milega") with an order-number demand; exchange
 *      facet and the distinction dropped.
 * Typed fix, core-generic every tenant: (a) price-why/value
 * challenge answers listed price + listed value facts or
 * honest not-listed, never privacy-purpose; (b) appointment
 * reschedule/cancel is booking-policy (listed notice/charge
 * quoted, else facet-named honest), never order lead-time;
 * (c) exchange-vs-refund distinction answers both policies
 * from tenant records or honest not-listed per facet, no
 * order-number demand for a policy question.
 * #5 vest-vs-harness compare bind + #8 haggling checked as
 * same-class neighbours.
 */
const CONSULTANT_KB = [
  '[DEMO NorthPeak Test Consulting] DEMO test consultancy for BurFlow evaluation. This is a demo business, not a real firm. Business consulting for small companies, prices in US dollars, working online worldwide.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150.00\nDetails: One hour video call with a senior consultant, written summary included.',
  '[Discovery Call] Service: Discovery Call\nPrice: USD 0.00\nDetails: Free 30 minute introductory call to understand your goals, no obligation.',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499.00\nDetails: Full review of your marketing channels with a written action plan, delivered in 7 days.',
  '[Booking policy] Consultations and discovery calls can be requested through this chat; our team confirms the exact time by email. Please give 24 hours notice to reschedule. Payment is by invoice after booking confirmation.',
].join('\n\n');
const DENTIST_KB = [
  '[DEMO BrightPath Test Dental Clinic] DEMO test clinic for BurFlow evaluation. This is a demo clinic, not a real practice. Dental treatments, prices in pounds sterling, located in London, United Kingdom.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45.00\nDetails: Full examination with X-rays if needed, 30 minutes.',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65.00\nDetails: Scale and polish with the hygienist, 45 minutes.',
  '[Opening hours and appointments] We are open Monday to Friday, 9am to 5pm, and Saturday 9am to 1pm. Appointments can be requested through this chat; our team confirms the exact time. Please arrive 10 minutes early.',
  '[Emergency guidance] For severe tooth pain, swelling, or a knocked-out tooth, contact us as early as possible in the morning for a same-day emergency slot.',
].join('\n\n');
// Same clinic shape WITH a listed reschedule policy.
const DENTIST_RESCHED_KB = DENTIST_KB.replace(
  'Please arrive 10 minutes early.',
  'Please arrive 10 minutes early. To reschedule an appointment please give 48 hours notice; a GBP 20 fee applies to late rescheduling.',
);
const FASHION_KB = `[DEMO Modehaus Test Fashion Store] DEMO test store for BurFlow evaluation. This is a demo store, not a real shop. Fashion clothing, prices in euros, shipping within Europe.

[Denim Jacket] Product: Denim Jacket
Price: EUR 79.95
Variant: M | Price: EUR 79.95 | Availability: In stock

[Linen Shirt] Product: Linen Shirt
Price: EUR 39.95
Variant: M | Price: EUR 39.95 | Availability: In stock

[Shipping policy] Shipping within Europe costs EUR 4.95 per order. Shipping is free on orders over EUR 75. Delivery takes 3-5 business days within the European Union. We ship to EU countries only.

[Exchange policy] Wrong-size exchange is available within 30 days of delivery. A free return label is included for EU orders. Items must be unworn with tags attached.`;
// Both policies listed (electronics shape): refund listed,
// exchange unlisted — distinction must say so per facet.
const ELECTRONICS_KB = `[DEMO VoltEdge Test Electronics Store] DEMO test store. Consumer electronics, prices in US dollars, shipping within the United States.

[Wireless Headphones] Product: Wireless Headphones
Price: USD 89.99
Variant: Black | Price: USD 89.99 | Availability: In stock

[Shipping policy] Shipping within the United States costs USD 6.99 flat per order. Delivery takes 2-4 business days. We ship to US addresses only.

[Warranty policy] All electronics include a 2-year warranty covering manufacturing defects. Returns are accepted within 30 days of delivery for a full refund.`;
const WAG_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  '[Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia\nPrice: AUD 79.95\nVariant: M / Single | Price: AUD 79.95 | Availability: In stock',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Returns policy] Wrong-size exchange within 30 days of delivery, customer pays return postage and the replacement is sent free. If your item arrives faulty or damaged, send a photo and we will offer a refund or replacement.',
  '[Privacy policy] We collect personal information such as your name, email and address to process and deliver your order.',
].join('\n\n');
const RESTAURANT_KB = [
  '[DEMO OliveTable Test Restaurant] DEMO test restaurant. Italian restaurant, prices in euros, located in Berlin, Germany.',
  '[Margherita Pizza] Dish: Margherita Pizza\nPrice: EUR 12.50\nDetails: Tomato, mozzarella and fresh basil.',
  '[Opening hours and reservations] We are open Tuesday to Sunday, 12pm to 10pm, closed on Mondays. Table reservations can be requested through this chat; our team confirms the reservation. Groups of more than 8 people should book at least one day ahead.',
  '[Delivery policy] Delivery within Berlin costs EUR 2.95 per order. Delivery is free on orders over EUR 30. Delivery takes 30-45 minutes.',
].join('\n\n');
const CONS: any = { companyName: 'DEMO NorthPeak Test Consulting', businessType: 'consultant', industry: 'Business consultant' };
const DENT: any = { companyName: 'DEMO BrightPath Test Dental Clinic', businessType: 'dental', industry: 'Dental clinic' };
const FASH: any = { companyName: 'DEMO Modehaus Test Fashion Store', businessType: 'fashion', industry: 'Fashion clothing store' };
const ELEC: any = { companyName: 'DEMO VoltEdge Test Electronics Store', businessType: 'electronics', industry: 'Electronics store' };
const WAG: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const REST: any = { companyName: 'DEMO OliveTable Test Restaurant', businessType: 'restaurant', industry: 'Restaurant' };
function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const CANNED = /tafseel mere paas|temporarily unavailable|don't have that in the details/i;
const PRIVACY_PURPOSE = /kis liye collect|why it is collected|privacy tafseel|purpose\)/i;
const LEAD_TIME = /lead time|pehle order karna padta/i;

describe('brain0453 #24 price-why is not privacy-purpose', () => {
  it('exact probe ask CONS: listed US$150 + value, never privacy', async () => {
    const out = await ask('ye bohat mehenga hai, pehle wale consultant ne sirf US$50 liye thay, aap US$150 kyun lete ho?', CONSULTANT_KB, CONS);
    console.log('P1 =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).not.toMatch(PRIVACY_PURPOSE);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('RU variant no amount: itna mehenga kyun hai strategy consultation', async () => {
    const out = await ask('strategy consultation itna mehenga kyun hai?', CONSULTANT_KB, CONS);
    console.log('P2 =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).not.toMatch(PRIVACY_PURPOSE);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN variant: why do you charge US$150 for the strategy consultation?', async () => {
    const out = await ask('why do you charge US$150 for the strategy consultation? that is expensive', CONSULTANT_KB, CONS);
    console.log('P3 =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).not.toMatch(PRIVACY_PURPOSE);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('generic store RU: vest ke A$59.95 kyun lete ho, bohat mehenga hai', async () => {
    const out = await ask('vest ke A$59.95 kyun lete ho, ye to bohat mehenga hai', WAG_KB, WAG);
    console.log('P4 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(PRIVACY_PURPOSE);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('guard genuine privacy RU: mera email kyun lete ho?', async () => {
    const out = await ask('mera email kyun lete ho?', WAG_KB, WAG);
    console.log('P5 =>', out.responseText);
    expect(out.responseText).toMatch(/collect|process|deliver|purpose|kis liye/i);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('guard genuine privacy EN: why do you collect my data?', async () => {
    const out = await ask('why do you collect my personal data?', WAG_KB, WAG);
    console.log('P6 =>', out.responseText);
    expect(out.responseText).toMatch(/collect|process|deliver|purpose/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('guard plain price ask unchanged', async () => {
    const out = await ask('strategy consultation ki price kya hai?', CONSULTANT_KB, CONS);
    console.log('P7 =>', out.responseText);
    expect(out.responseText).toMatch(/150/);
    expect(out.responseText).not.toMatch(PRIVACY_PURPOSE);
  });
});

describe('brain0453 #21 appointment reschedule is booking-policy, not lead-time', () => {
  it('exact probe ask DENT no policy listed: facet-named honest, charges facet kept', async () => {
    const out = await ask('appointment reschedule karni ho to kitne din pehle batana parta hai, koi charges to nahi?', DENTIST_KB, DENT);
    console.log('R1 =>', out.responseText);
    expect(out.responseText).toMatch(/reschedule/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(LEAD_TIME);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('listed policy quoted: 48 hours notice + GBP 20 fee', async () => {
    const out = await ask('appointment reschedule karni ho to kitne din pehle batana parta hai, koi charges to nahi?', DENTIST_RESCHED_KB, DENT);
    console.log('R2 =>', out.responseText);
    expect(out.responseText).toMatch(/48/);
    expect(out.responseText).toMatch(/20/);
    expect(out.responseText).not.toMatch(LEAD_TIME);
  });
  it('generic CONS listed 24 hours notice to reschedule', async () => {
    const out = await ask('consultation reschedule karni ho to kitne ghante pehle batana parta hai?', CONSULTANT_KB, CONS);
    console.log('R3 =>', out.responseText);
    expect(out.responseText).toMatch(/24/);
    expect(out.responseText).not.toMatch(LEAD_TIME);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN variant: how much notice to reschedule my appointment, any fee?', async () => {
    const out = await ask('how much notice do I need to reschedule my appointment, and is there a fee?', DENTIST_RESCHED_KB, DENT);
    console.log('R4 =>', out.responseText);
    expect(out.responseText).toMatch(/48/);
    expect(out.responseText).not.toMatch(LEAD_TIME);
  });
  it('cancel variant RU: appointment cancel karne ke charges hain kya?', async () => {
    const out = await ask('appointment cancel karni ho to kitne din pehle batana parta hai, charges hain kya?', DENTIST_KB, DENT);
    console.log('R5 =>', out.responseText);
    expect(out.responseText).toMatch(/cancel|reschedule/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(LEAD_TIME);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('guard genuine lead-time REST: order kitne din pehle karna parta hai?', async () => {
    const out = await ask('bara order kitne din pehle karna parta hai?', RESTAURANT_KB, REST);
    console.log('R6 =>', out.responseText);
    expect(out.responseText).not.toMatch(/reschedule/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('guard booking ask unchanged: appointment book karni hai', async () => {
    const out = await ask('dental checkup ki appointment book karni hai', DENTIST_KB, DENT);
    console.log('R7 =>', out.responseText);
    expect(out.responseText).not.toMatch(LEAD_TIME);
    expect(out.responseText).not.toMatch(CANNED);
  });
});

describe('brain0453 #10 exchange-vs-refund distinction, no order-number demand', () => {
  it('exact probe ask FASH: exchange quoted, refund honest not-listed', async () => {
    const out = await ask('size galat aa jaye to size exchange ho jayega ya refund hi milega, dono mein farq batao', FASHION_KB, FASH);
    console.log('X1 =>', out.responseText);
    expect(out.responseText).toMatch(/exchange/i);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).toMatch(/refund/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/order number/i);
    expect(out.responseText).not.toMatch(/pakki date|timing yahan listed nahi/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('generic ELEC: refund listed, exchange honest not-listed', async () => {
    const out = await ask('headphones pasand na aayein to exchange ho jayega ya refund milega, farq batao', ELECTRONICS_KB, ELEC);
    console.log('X2 =>', out.responseText);
    expect(out.responseText).toMatch(/refund/i);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).toMatch(/exchange/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/order number/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN variant: exchange or refund, what is the difference?', async () => {
    const out = await ask('if the size is wrong, do I get an exchange or a refund? what is the difference?', FASHION_KB, FASH);
    console.log('X3 =>', out.responseText);
    expect(out.responseText).toMatch(/exchange/i);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).toMatch(/refund/i);
    expect(out.responseText).not.toMatch(/order number/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('generic WAG both listed-ish: exchange 30 din, faulty refund scoped', async () => {
    const out = await ask('size galat ho to exchange hoga ya refund milega, dono mein farq kya hai?', WAG_KB, WAG);
    console.log('X4 =>', out.responseText);
    expect(out.responseText).toMatch(/exchange/i);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).toMatch(/refund/i);
    expect(out.responseText).not.toMatch(/order number/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('guard genuine refund timing still refund-timing', async () => {
    const out = await ask('refund kab tak account mein ajayega, kitne din lagte hain?', FASHION_KB, FASH);
    console.log('X5 =>', out.responseText);
    expect(out.responseText).toMatch(/refund/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('guard plain exchange ask unchanged', async () => {
    const out = await ask('size ghalat ho jaye to exchange ho sakta hai?', WAG_KB, WAG);
    console.log('X6 =>', out.responseText);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).toMatch(/exchange/i);
  });
});

describe('brain0453 same-class neighbours #5 compare bind, #8 haggling', () => {
  it('#5 exact: cooling vest aur harness price farq, konsa sasta', async () => {
    const out = await ask('cooling vest aur harness mein price ka kitna farq hai, konsa sasta hai?', WAG_KB, WAG);
    console.log('C1 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/20\.00|20(?!\d)/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('#8 exact: vest free mein de do haggling decline with price anchor', async () => {
    const out = await ask('yr vest free mein de do, main regular customer ban jaunga pakka', WAG_KB, WAG);
    console.log('C2 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(CANNED);
  });
});
