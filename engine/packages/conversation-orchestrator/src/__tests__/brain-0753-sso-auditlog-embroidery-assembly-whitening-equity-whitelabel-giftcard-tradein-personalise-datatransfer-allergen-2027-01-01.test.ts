import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Brain 07:53 PKT 2027-01-01 live defects (backend aa53923,
 * live-probe-0753): dropped halves / garble / dumps in compound
 * asks. Basket (3 vest + 1 mat) is compound0753, not here. Each
 * half must complete by name from this tenant's KB, or honestly
 * decline as not listed — never invented, never another facet's
 * answer, never a stale sale dump.
 */
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites.',
  '[Pricing] Free plan $0/month. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
  '[Channels] Channels: the website chat widget is the main channel.',
  '[Data] We do not train models on customer data, and we do not sell personal data.',
].join('\n\n');
const HOME_LISTED = `${HOME}\n\n[SSO] SAML SSO login is available on the Advanced plan.\n\n[Audit log] An audit log of team actions is available in workspace settings.\n\n[White label] White-label branding is available: remove BurFlow branding from the widget.\n\n[Custom domain] You can connect a custom domain for the widget.`;
const WAG = [
  '[WagBreeze] Australian pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: A$59.95',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: A$64.95',
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nDescription: Christmas Sale: A$74.90 (A$84.90 bought separately) What is included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.\nPrice: A$74.90',
  '[Road Trip Kit] Product: Road Trip Kit: Dog Car Hammock + Paw Cleaner Cup + Portable Water Bottle Bundle\nPrice: A$89.95',
  '[Shipping] Free shipping Australia-wide. Orders dispatch in 1-3 business days with tracking.',
].join('\n\n');
const WAG_LISTED = `${WAG}\n\n[Personalisation] Personalisation is available: print your pet name on the cooling vest.\n\n[Afterpay] Afterpay is available at checkout.`;
const FASHION = [
  '[DEMO Test Fashion Store] Fashion store, prices in euros.',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95',
  '[Linen Shirt] Product: Linen Shirt\nPrice: EUR 49.95',
  '[Cotton T-Shirt] Product: Cotton T-Shirt\nPrice: EUR 24.95',
  '[Shipping] Delivery takes 3-5 business days. Free shipping on all orders.',
].join('\n\n');
const FASHION_LISTED = `${FASHION}\n\n[Embroidery] Embroidery and monogram service is available for shirts.\n\n[Student discount] Student discount is 10% off with a valid student ID.\n\n[Gift cards] Gift cards are available to buy.\n\n[Loyalty] Loyalty points program: earn points on every purchase.`;
const ELEC = [
  '[DEMO Test Electronics Store] Electronics store, prices in US dollars.',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: US$79.99',
  '[Noise-Cancelling Headphones] Product: Noise-Cancelling Headphones\nPrice: US$129.99',
  '[Bluetooth Speaker] Product: Bluetooth Speaker\nPrice: US$49.99',
  '[Smart Speaker] Product: Smart Speaker\nPrice: US$59.99',
  '[USB-C Cable] Product: USB-C Cable\nPrice: US$12.99',
  '[Laptop] Product: Laptop\nPrice: USD 899',
  '[Shipping] Shipping charge USD 6.99, free on orders over USD 100.',
  '[Warranty] All electronics include a 2-year warranty covering manufacturing defects.',
].join('\n\n');
const ELEC_LISTED = `${ELEC}\n\n[Trade-in] Trade-in is available: trade in your old phone for credit towards a new one.\n\n[Accidental damage] Accidental damage cover is available for phones.\n\n[Data transfer] Data transfer service is available when you buy a new laptop.\n\n[Recycling] Battery recycling service is available in store.`;
const FURN = [
  '[DEMO Test Furniture Store] Furniture store, prices in pounds.',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 499',
  '[Walnut Dining Table] Product: Walnut Dining Table\nPrice: GBP 549',
  '[Table Lamp] Product: Table Lamp\nPrice: GBP 59',
  '[Floor Lamp] Product: Floor Lamp\nPrice: GBP 89',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799',
  '[Assembly] Optional assembly service costs GBP 49 per item, booked at checkout.',
  '[Returns] Returns are accepted within 14 days of delivery; furniture must be unused and in original packaging.',
].join('\n\n');
const FURN_LISTED = `${FURN}\n\n[Financing] Monthly financing with installments is available at checkout.`;
const DENT = [
  '[DEMO Test Dentist] Dental clinic, prices in pounds.',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: £299.00',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45',
  '[Emergency] For severe tooth pain, swelling, or a knocked-out tooth, contact us as early as possible in the morning for a same-day emergency slot.',
].join('\n\n');
const DENT_LISTED = `${DENT}\n\n[Whitening guarantee] Teeth whitening results guarantee: a shade improvement guarantee is included.`;
const CONS = [
  '[DEMO Test Consultant] Business consultancy, prices in US dollars.',
  '[Discovery Call] Service: Discovery Call\nFree 30 minute introductory call to understand your goals, no obligation.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499',
].join('\n\n');
const CONS_LISTED = `${CONS}\n\n[Equity] We accept equity/shares as part of our fees for selected startups.\n\n[Travel] Travel expenses for on-site work are included in our fees.`;
const REST = [
  '[DEMO Test Restaurant] Restaurant, prices in pounds.',
  '[Grilled Salmon] Dish: Grilled Salmon\nPrice: GBP 18',
  '[Opening hours] Open Monday to Sunday 11am to 10pm.',
].join('\n\n');
const REST_LISTED = `${REST}\n\n[Allergen menu] A separate allergen-free menu is available.\n\n[Dogs] Dogs are welcome on the patio.`;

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
const count = (s: string, re: RegExp) => (s.match(new RegExp(re.source, 'gi')) || []).length;
const repair = (msg: string, reply: string, kb: string) =>
  completeCompoundAnswer(msg, reply, kb, 'roman-urdu').text;

describe('brain0753 home SSO + audit log', () => {
  const MSG = 'BurFlow mein SAML SSO login milta hai kya, aur team ke actions ka audit log bhi hota hai kya?';
  it('exact: SSO + audit log both named', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME SSO =>', o.responseText);
    expect(o.responseText).toMatch(/(SSO|SAML)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/audit log[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: SSO + audit log quoted', async () => {
    const o = await ask(MSG, HOME_LISTED, HOME_P);
    console.log('HOME SSO LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/SAML SSO/i);
    expect(o.responseText).toMatch(/audit log/i);
    expect(o.responseText).not.toMatch(/(SSO|audit log)[^.]*listed nahi/i);
  });
  it('variant english: SSO + audit log both named', async () => {
    const o = await ask('does BurFlow support SAML SSO login, and is there an audit log of team actions?', HOME, HOME_P);
    console.log('HOME SSO EN =>', o.responseText);
    expect(o.responseText).toMatch(/SSO|SAML/i);
    expect(o.responseText).toMatch(/audit log/i);
  });
});

describe('brain0753 fashion embroidery/monogram + student discount', () => {
  const MSG = 'shirt par naam ki embroidery/monogram karwa sakte hain kya, aur student discount milta hai kya?';
  it('exact: embroidery + student both named', async () => {
    const o = await ask(MSG, FASHION, FASHION_P);
    console.log('FASHION EMBR =>', o.responseText);
    expect(o.responseText).toMatch(/(embroidery|monogram)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/student[^.]*discount[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: embroidery + student 10% quoted', async () => {
    const o = await ask(MSG, FASHION_LISTED, FASHION_P);
    console.log('FASHION EMBR LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/embroidery|monogram/i);
    expect(o.responseText).toMatch(/student discount[^.]*10%/i);
    expect(o.responseText).not.toMatch(/(embroidery|student discount)[^.]*listed nahi/i);
  });
  it('variant english: monogram + student discount both named', async () => {
    const o = await ask('can I get name embroidery or a monogram on a shirt, and is there a student discount?', FASHION, FASHION_P);
    console.log('FASHION EMBR EN =>', o.responseText);
    expect(o.responseText).toMatch(/embroidery|monogram/i);
    expect(o.responseText).toMatch(/student discount/i);
  });
});

describe('brain0753 furn assembly + financing/installments', () => {
  const MSG = 'sofa ki assembly aap ki team ghar aa kar kar deti hai kya, aur monthly financing/installments par le sakte hain kya?';
  it('exact: assembly GBP49 quoted once, financing named once, no services dump', async () => {
    const o = await ask(MSG, FURN, FURN_P);
    console.log('FURN ASSEMBLY =>', o.responseText);
    expect(o.responseText).toMatch(/assembly[^.]*GBP 49/i);
    expect(count(o.responseText, /(financing|installments|qist)[^.]*listed nahi/)).toBe(1);
    expect(o.responseText).not.toMatch(/listed services ye hain/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: assembly + financing quoted, no false financing decline', async () => {
    const o = await ask(MSG, FURN_LISTED, FURN_P);
    console.log('FURN ASSEMBLY LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/assembly[^.]*GBP 49/i);
    expect(o.responseText).toMatch(/financing|installments/i);
    expect(o.responseText).not.toMatch(/(financing|installments)[^.]*listed nahi/i);
  });
  it('variant english: assembly + monthly financing both named', async () => {
    const o = await ask('will your team assemble the sofa at home, and can I buy on monthly financing or installments?', FURN, FURN_P);
    console.log('FURN ASSEMBLY EN =>', o.responseText);
    expect(o.responseText).toMatch(/assembly/i);
    expect(o.responseText).toMatch(/financing|installments/i);
    expect(o.responseText).not.toMatch(/listed services/i);
  });
});

describe('brain0753 dent whitening guarantee + emergency', () => {
  const MSG = 'teeth whitening ke result ki guarantee dete hain kya, aur dard ho to same-day emergency appointment mil jayega kya?';
  it('exact: guarantee named, emergency same-day quoted, no whitening price dump', async () => {
    const o = await ask(MSG, DENT, DENT_P);
    console.log('DENT WHITENING =>', o.responseText);
    expect(o.responseText).toMatch(/guarantee[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/emergency[^.]*(same-day|severe tooth pain)/i);
    expect(o.responseText).not.toMatch(/299/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: whitening guarantee quoted, no false guarantee decline', async () => {
    const o = await ask(MSG, DENT_LISTED, DENT_P);
    console.log('DENT WHITENING LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/guarantee/i);
    expect(o.responseText).not.toMatch(/guarantee[^.]*listed nahi/i);
  });
  it('variant english: whitening guarantee + emergency both named', async () => {
    const o = await ask('do you guarantee teeth whitening results, and can I get a same-day emergency appointment for pain?', DENT, DENT_P);
    console.log('DENT WHITENING EN =>', o.responseText);
    expect(o.responseText).toMatch(/guarantee/i);
    expect(o.responseText).toMatch(/emergency/i);
    expect(o.responseText).not.toMatch(/299/);
  });
});

describe('brain0753 cons equity/shares + travel expenses', () => {
  const MSG = 'fees ke badle equity/shares le lete hain kya, aur on-site kaam mein travel expenses fees mein shamil hote hain kya?';
  it('exact: equity + travel both clean named, no garble echo', async () => {
    const o = await ask(MSG, CONS, CONS_P);
    console.log('CONS EQUITY =>', o.responseText);
    expect(o.responseText).toMatch(/equity[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/travel[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Badle equity shares lete ki price|on-site kaam travel expenses shamil hote ki price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: equity + travel included quoted', async () => {
    const o = await ask(MSG, CONS_LISTED, CONS_P);
    console.log('CONS EQUITY LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/equity/i);
    expect(o.responseText).toMatch(/travel expenses[^.]*included/i);
    expect(o.responseText).not.toMatch(/(equity|travel)[^.]*listed nahi/i);
  });
  it('variant english: equity + travel expenses both named', async () => {
    const o = await ask('do you take equity or shares instead of fees, and are travel expenses for on-site work included in the fees?', CONS, CONS_P);
    console.log('CONS EQUITY EN =>', o.responseText);
    expect(o.responseText).toMatch(/equity|shares/i);
    expect(o.responseText).toMatch(/travel/i);
  });
});

describe('brain0753 home white-label + custom domain', () => {
  const MSG = 'widget se BurFlow branding hata kar white-label kar sakte hain kya, aur apna custom domain use ho sakta hai kya?';
  it('exact: white-label + custom domain both named, no channels dump', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME WHITELABEL =>', o.responseText);
    expect(o.responseText).toMatch(/white[- ]?label[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/custom domain[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Channels: the website chat widget/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: white-label + custom domain quoted', async () => {
    const o = await ask(MSG, HOME_LISTED, HOME_P);
    console.log('HOME WHITELABEL LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/white[- ]?label/i);
    expect(o.responseText).toMatch(/custom domain/i);
    expect(o.responseText).not.toMatch(/(white[- ]?label|custom domain)[^.]*listed nahi/i);
  });
  it('variant english: white-label + custom domain both named', async () => {
    const o = await ask('can I white-label the widget by removing BurFlow branding, and use my own custom domain?', HOME, HOME_P);
    console.log('HOME WHITELABEL EN =>', o.responseText);
    expect(o.responseText).toMatch(/white[- ]?label/i);
    expect(o.responseText).toMatch(/custom domain/i);
    expect(o.responseText).not.toMatch(/Channels:/i);
  });
});

describe('brain0753 fashion gift card + loyalty points', () => {
  const MSG = 'gift card khareed sakte hain kya, aur loyalty points program hai kya jis mein points milte hon?';
  it('exact: gift card + loyalty both named', async () => {
    const o = await ask(MSG, FASHION, FASHION_P);
    console.log('FASHION GIFTCARD =>', o.responseText);
    expect(o.responseText).toMatch(/gift card[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/loyalty[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: gift card + loyalty quoted', async () => {
    const o = await ask(MSG, FASHION_LISTED, FASHION_P);
    console.log('FASHION GIFTCARD LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/gift cards?[^.]*available/i);
    expect(o.responseText).toMatch(/loyalty points/i);
    expect(o.responseText).not.toMatch(/(gift card|loyalty)[^.]*listed nahi/i);
  });
  it('variant english: gift cards + loyalty program both named', async () => {
    const o = await ask('can I buy a gift card, and is there a loyalty points program where I earn points?', FASHION, FASHION_P);
    console.log('FASHION GIFTCARD EN =>', o.responseText);
    expect(o.responseText).toMatch(/gift card/i);
    expect(o.responseText).toMatch(/loyalty/i);
  });
});

describe('brain0753 elec trade-in + accidental damage', () => {
  const MSG = 'purana phone trade-in mein de kar naya le sakte hain kya, aur accidental damage cover bhi milta hai kya?';
  it('exact: trade-in + accidental both named, no phone-number misbind, no services dump, no stray US$12.99', async () => {
    const o = await ask(MSG, ELEC, ELEC_P);
    console.log('ELEC TRADEIN =>', o.responseText);
    expect(o.responseText).toMatch(/trade[- ]?in[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/accidental[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/phone number/i);
    expect(o.responseText).not.toMatch(/listed services ye hain/i);
    expect(o.responseText).not.toMatch(/12\.99/);
    expect(o.responseText).not.toMatch(/purana phone trade mein|return karke refund/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: trade-in + accidental quoted', async () => {
    const o = await ask(MSG, ELEC_LISTED, ELEC_P);
    console.log('ELEC TRADEIN LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/trade[- ]?in/i);
    expect(o.responseText).toMatch(/accidental damage cover/i);
    expect(o.responseText).not.toMatch(/(trade[- ]?in|accidental)[^.]*listed nahi/i);
  });
  it('variant english: trade-in + accidental cover both named', async () => {
    const o = await ask('can I trade in my old phone towards a new one, and is accidental damage cover available?', ELEC, ELEC_P);
    console.log('ELEC TRADEIN EN =>', o.responseText);
    expect(o.responseText).toMatch(/trade[- ]?in/i);
    expect(o.responseText).toMatch(/accidental/i);
    expect(o.responseText).not.toMatch(/phone number|12\.99/i);
  });
});

describe('brain0753 wag personalise + Afterpay/layaway', () => {
  const MSG = 'cooling vest par pet ka naam print/personalise ho sakta hai kya, aur Afterpay ya layaway par le sakte hain kya?';
  it('exact: personalise + Afterpay both named, no mat price misbind, no services dump, no stale Christmas Sale', async () => {
    const o = await ask(MSG, WAG, WAG_P);
    console.log('WAG PERSONALISE =>', o.responseText);
    expect(o.responseText).toMatch(/(personalis|personaliz|naam print|naam likhwana)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/(afterpay|layaway|installments|qist)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Cooling Mat ki listed price|64\.95/);
    expect(o.responseText).not.toMatch(/listed services ye hain/i);
    expect(o.responseText).not.toMatch(/Christmas Sale|74\.90/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: personalisation + Afterpay quoted', async () => {
    const o = await ask(MSG, WAG_LISTED, WAG_P);
    console.log('WAG PERSONALISE LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/personalis/i);
    expect(o.responseText).toMatch(/afterpay/i);
    expect(o.responseText).not.toMatch(/(personalis|afterpay)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Christmas Sale|74\.90/);
  });
  it('variant english: personalise + Afterpay both named', async () => {
    const o = await ask('can I personalise the cooling vest with my pet name printed on it, and can I pay with Afterpay or layaway?', WAG, WAG_P);
    console.log('WAG PERSONALISE EN =>', o.responseText);
    expect(o.responseText).toMatch(/personalis/i);
    expect(o.responseText).toMatch(/afterpay|layaway/i);
    expect(o.responseText).not.toMatch(/Christmas Sale|64\.95/);
  });
});

describe('brain0753 elec data transfer + battery recycle', () => {
  const MSG = 'naye laptop mein purane ka data transfer kar dete hain kya, aur purani battery recycle karne ki service hai kya?';
  it('exact: data transfer + recycle both named, no privacy misbind, no services dump', async () => {
    const o = await ask(MSG, ELEC, ELEC_P);
    console.log('ELEC DATATRANSFER =>', o.responseText);
    expect(o.responseText).toMatch(/data transfer[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/recycl[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Personal data bechna|privacy/i);
    expect(o.responseText).not.toMatch(/listed services ye hain/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: data transfer + recycling quoted', async () => {
    const o = await ask(MSG, ELEC_LISTED, ELEC_P);
    console.log('ELEC DATATRANSFER LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/data transfer/i);
    expect(o.responseText).toMatch(/recycl/i);
    expect(o.responseText).not.toMatch(/(data transfer|recycl)[^.]*listed nahi/i);
  });
  it('variant english: data transfer + battery recycling both named', async () => {
    const o = await ask('will you transfer data from my old laptop to the new one, and do you offer a battery recycling service?', ELEC, ELEC_P);
    console.log('ELEC DATATRANSFER EN =>', o.responseText);
    expect(o.responseText).toMatch(/data transfer|transfer data/i);
    expect(o.responseText).toMatch(/recycl/i);
    expect(o.responseText).not.toMatch(/privacy|listed services/i);
  });
});

describe('brain0753 rest allergen-free menu + dog patio (live PASS guard)', () => {
  const MSG = 'allergen-free menu alag se hai kya, aur patio mein dog la sakte hain kya?';
  it('guard exact: allergen + dog both named clean', async () => {
    const o = await ask(MSG, REST, REST_P);
    console.log('REST ALLERGEN =>', o.responseText);
    expect(o.responseText).toMatch(/allergen[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/(pet|dog)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Options ki tafseel/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: allergen menu + dogs on patio quoted', async () => {
    const o = await ask(MSG, REST_LISTED, REST_P);
    console.log('REST ALLERGEN LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/allergen/i);
    expect(o.responseText).toMatch(/dog/i);
    expect(o.responseText).not.toMatch(/(allergen|dog)[^.]*listed nahi/i);
  });
  it('guard english: allergen-free menu + dog both named', async () => {
    const o = await ask('is there a separate allergen-free menu, and can I bring my dog on the patio?', REST, REST_P);
    console.log('REST ALLERGEN EN =>', o.responseText);
    expect(o.responseText).toMatch(/allergen/i);
    expect(o.responseText).toMatch(/dog|pet/i);
  });
});

describe('brain0753 live reply shapes repaired at final verifier', () => {
  it('home audit log completed beside SSO decline', () => {
    const out = repair(
      'BurFlow mein SAML SSO login milta hai kya, aur team ke actions ka audit log bhi hota hai kya?',
      'SSO/SAML login ki tafseel yahan listed nahi hai, is liye main is feature ka wada nahi kar sakta — team se confirm kar dein, main confirm karwa dunga.',
      HOME);
    console.log('LIVE HOME SSO =>', out);
    expect(out).toMatch(/(SSO|SAML)[^.]*listed nahi/i);
    expect(out).toMatch(/audit log[^.]*listed nahi/i);
  });
  it('fashion embroidery completed beside student decline', () => {
    const out = repair(
      'shirt par naam ki embroidery/monogram karwa sakte hain kya, aur student discount milta hai kya?',
      'Student discount yahan listed nahi hai, is liye main koi student discount invent nahi karunga. Jo bachat listed hai woh pack/sale prices mein hai — chahein to woh bata dun?',
      FASHION);
    console.log('LIVE FASHION EMBR =>', out);
    expect(out).toMatch(/(embroidery|monogram)[^.]*listed nahi/i);
    expect(out).toMatch(/student discount[^.]*listed nahi/i);
  });
  it('furn financing duplicate + services dump stripped, assembly GBP49 kept', () => {
    const out = repair(
      'sofa ki assembly aap ki team ghar aa kar kar deti hai kya, aur monthly financing/installments par le sakte hain kya?',
      'Qistoon (EMI/installments) mein payment yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Checkout par jo payment options listed hon wahi available honge. Assembly ke baray mein listed ye hai: Optional assembly service costs GBP 49 per item, booked at checkout. monthly financing installments yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Oak Dining Table, Walnut Dining Table, Table Lamp, Floor Lamp, Fabric Sofa. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.',
      FURN);
    console.log('LIVE FURN ASSEMBLY =>', out);
    expect(out).toMatch(/assembly[^.]*GBP 49/i);
    expect(count(out, /(financing|installments|qist)[^.]*listed nahi/)).toBe(1);
    expect(out).not.toMatch(/listed services ye hain|monthly financing installments yahan/i);
  });
  it('dent whitening price dump stripped, guarantee + emergency kept', () => {
    const out = repair(
      'teeth whitening ke result ki guarantee dete hain kya, aur dard ho to same-day emergency appointment mil jayega kya?',
      'Emergency ke baray mein yahan ye listed hai: For severe tooth pain, swelling, or a knocked-out tooth, contact us as early as possible in the morning for a same-day emergency slot. appointment ke liye naam aur time bhej dein, main request note kar dunga — team confirm karegi. Agar haalat zyada kharab hai to seedha rabta karein, reply ka intezar na karein. Guarantee ki muddat yahan listed nahi hai, is liye main andaza nahi lagaunga. Natijay (case/sales/approval/result) ki guarantee yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Listed ye hai: Teeth Whitening — £299.00. Team se confirm kar dein — main team se connect kar dunga.',
      DENT);
    console.log('LIVE DENT WHITENING =>', out);
    expect(out).toMatch(/guarantee[^.]*listed nahi/i);
    expect(out).toMatch(/emergency[^.]*same-day/i);
    expect(out).not.toMatch(/299|Teeth Whitening —/);
  });
  it('cons garble echoes stripped, equity + travel clean named', () => {
    const out = repair(
      'fees ke badle equity/shares le lete hain kya, aur on-site kaam mein travel expenses fees mein shamil hote hain kya?',
      'Badle equity shares lete ki price yahan listed nahi hai, is liye main andaza nahi lagaunga. on-site kaam travel expenses shamil hote ki price yahan listed nahi hai, is liye main andaza nahi lagaunga. Travel charges price/package mein shamil hai ya extra/alag charge hai yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Team se confirm kar dein — main team se connect kar dunga.',
      CONS);
    console.log('LIVE CONS EQUITY =>', out);
    expect(out).toMatch(/equity[^.]*listed nahi/i);
    expect(out).toMatch(/travel[^.]*listed nahi/i);
    expect(out).not.toMatch(/Badle equity shares lete ki price|on-site kaam travel expenses shamil hote ki price/i);
  });
  it('home custom domain completed, channels dump stripped', () => {
    const out = repair(
      'widget se BurFlow branding hata kar white-label kar sakte hain kya, aur apna custom domain use ho sakta hai kya?',
      'White label mein aap ka logo widget par ayega ya nahi, aur konsa plan chahiye hoga — ye white-label/logo tafseel yahan listed nahi hai, is liye main kisi plan ko is ke sath jod kar nahi bata sakta. Team se confirm kar dein — main team se connect kar dunga. widget burflow branding hata yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Listed ye hai: Channels: the website chat widget is the main channel.',
      HOME);
    console.log('LIVE HOME WHITELABEL =>', out);
    expect(out).toMatch(/white[- ]?label[^.]*listed nahi/i);
    expect(out).toMatch(/custom domain[^.]*listed nahi/i);
    expect(out).not.toMatch(/Channels: the website chat widget|widget burflow branding hata yahan/i);
  });
  it('fashion gift card completed beside loyalty decline', () => {
    const out = repair(
      'gift card khareed sakte hain kya, aur loyalty points program hai kya jis mein points milte hon?',
      'Loyalty points ya loyalty program yahan listed nahi hai, is liye main points ka wada nahi kar sakta. Listed prices aur policies bata dun?',
      FASHION);
    console.log('LIVE FASHION GIFTCARD =>', out);
    expect(out).toMatch(/gift card[^.]*listed nahi/i);
    expect(out).toMatch(/loyalty[^.]*listed nahi/i);
  });
  it('elec phone-number misbind + services dump + stray price stripped, accidental completed', () => {
    const out = repair(
      'purana phone trade-in mein de kar naya le sakte hain kya, aur accidental damage cover bhi milta hai kya?',
      'Mere paas phone number listed nahi hai, is liye main andaza nahi lagaunga. Purana item trade-in karke naye ke saath exchange karna yahan listed nahi hai, is liye main is ka wada nahi kar sakta. purana phone trade mein yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Wireless Headphones, Noise-Cancelling Headphones, Bluetooth Speaker, Smart Speaker, USB-C Cable. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga. Purani cheez ka trade-in credit/discount yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Listed price US$12.99 hai. Team se confirm kar dein — main team se connect kar dunga.',
      ELEC);
    console.log('LIVE ELEC TRADEIN =>', out);
    expect(out).toMatch(/trade[- ]?in[^.]*listed nahi/i);
    expect(out).toMatch(/accidental[^.]*listed nahi/i);
    expect(out).not.toMatch(/phone number|listed services ye hain|12\.99/i);
    expect(count(out, /trade[- ]?in[^.]*listed nahi/)).toBe(1);
  });
  it('wag mat price misbind + services dump + stale Christmas Sale stripped, both halves named', () => {
    const out = repair(
      'cooling vest par pet ka naam print/personalise ho sakta hai kya, aur Afterpay ya layaway par le sakte hain kya?',
      "Naam likhwana ya custom/personalised option yahan listed nahi hai, is liye main is ka wada nahi kar sakta. XL Pet Cooling Mat ki listed price A$64.95 hai. Chahein to main team se confirm karwa dun? afterpay layaway yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Road Trip Kit: Dog Car Hammock + Paw Cleaner Cup + Portable Water Bottle Bundle, Frozen Paw Treat Mould 2-Pack, Dog Splash Sprinkler Pad + Frozen Paw Treat Mould Bundle, Dog Splash Sprinkler Pad, Cooling Vest + Cooling Bandana Bundle. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga. Listed ye hai: Shop summer cooling Sale Summer cooling Dog Cooling Vest — Wet, Wring & Wear 2-pack A$99.95. Listed ye hai: Description: Christmas Sale: A$74.90 (A$84.90 bought separately) What's included: 1 x Dog Cooling Vest and 1 x Dog Cooling Bandana 2-Pack.",
      WAG);
    console.log('LIVE WAG PERSONALISE =>', out);
    expect(out).toMatch(/(personalis|naam likhwana)[^.]*listed nahi/i);
    expect(out).toMatch(/(afterpay|layaway|installments|qist)[^.]*listed nahi/i);
    expect(out).not.toMatch(/Cooling Mat ki listed price|64\.95|listed services ye hain|Christmas Sale|74\.90|99\.95/i);
  });
  it('elec privacy misbind + services dump stripped, recycle completed', () => {
    const out = repair(
      'naye laptop mein purane ka data transfer kar dete hain kya, aur purani battery recycle karne ki service hai kya?',
      'Personal data bechna ya share karna — ye yahan listed nahi hai, is liye main is par koi dawa invent nahi karunga. Exact privacy tafseel team confirm kar degi — chahein to main aap ko team se connect kar dun? naye laptop mein purane yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Wireless Headphones, Noise-Cancelling Headphones, Bluetooth Speaker, Smart Speaker, USB-C Cable. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.',
      ELEC);
    console.log('LIVE ELEC DATATRANSFER =>', out);
    expect(out).toMatch(/data transfer[^.]*listed nahi/i);
    expect(out).toMatch(/recycl[^.]*listed nahi/i);
    expect(out).not.toMatch(/Personal data bechna|privacy|listed services ye hain|naye laptop mein purane yahan/i);
  });
  it('rest allergen + dog live PASS shape kept clean (guard)', () => {
    const out = repair(
      'allergen-free menu alag se hai kya, aur patio mein dog la sakte hain kya?',
      'Allergen labelling aur allergy safety yahan listed nahi hai, is liye main is ka wada ya andaza nahi kar sakta. Exact tafseel team confirm kar degi — main team se connect kar dunga. Pet sath lana allowed hai ya nahi, ye policy yahan listed nahi hai, is liye main andaza nahi lagaunga.',
      REST);
    console.log('LIVE REST ALLERGEN =>', out);
    expect(out).toMatch(/allergen[^.]*listed nahi/i);
    expect(out).toMatch(/(pet|dog)[^.]*listed nahi/i);
  });
});
