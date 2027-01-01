import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain 04:53 PKT 2027-01-01 live defects (backend aa53923,
 * live-probe-0453): dropped halves / misbinds / dumps / garble in
 * compound asks. Item 9 (basket) is compound0453, not here. Each
 * half must complete by name from this tenant's KB, or honestly
 * decline as not listed — never invented, never another facet's
 * answer, never a dump.
 */
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites.',
  '[Pricing] Free plan $0/month. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
  '[Features] Features include API access, visitor analytics, lead capture and a website widget in 26 languages.',
  '[Widget customisation] Widget customisation: customize widget colours, logo, wording and positioning from the dashboard, and pick a brand colour with presets, hex or the RGB mixer in Widget settings.',
  '[Setup time] Setup time: most teams deploy in under 10 minutes — create a workspace, scan your website or add your documents, customize the widget, and paste the embed script on your site.',
].join('\n\n');
const HOME_LISTED = `${HOME}\n\n[Performance] The widget script is lightweight and does not slow down mobile pages.\n\n[Visitor tracking] The dashboard shows which page each visitor came from, which page they went to, and how long they stayed. Visitor tracking runs only after the visitor gives consent.`;
const WAG = [
  '[WagBreeze] Pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95',
  '[Dog Cooling Vest 2-Pack] Product: Dog Cooling Vest — 2-Pack\nPrice: AUD 99.95',
  '[Shipping] Free shipping Australia-wide. Orders are dispatched within 1-3 business days.',
  '[Exchange] Wrong-size exchange is available within 30 days of delivery. You pay the return postage, and we will send the replacement free of charge.',
].join('\n\n');
const WAG_LISTED = `${WAG}\n\n[Care] The cooling vest can be machine washed on a gentle cycle.\n\n[Wear] A dog can wear the cooling vest for up to 2 hours at a time.\n\n[Multi-dog] A multi-dog discount of 10% applies when you buy vests for 3 or more dogs.`;
const FASHION = [
  '[DEMO Test Fashion Store] Fashion store, prices in euros.',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95',
  '[Summer Dress] Product: Summer Dress\nPrice: EUR 49.95',
  '[Shipping] Free shipping is available on all orders. Shipping is available to delivery addresses in the European Union.',
  '[Exchange] Wrong-size exchange is available within 30 days of delivery. A free return label is included for EU orders. Items must be unworn with tags attached.',
].join('\n\n');
const FASHION_LISTED = `${FASHION}\n\n[Returns] Returns are accepted within 14 days of delivery. Refunds are paid back to the original payment method.\n\n[International] International shipping is available to the United Kingdom, Norway and Switzerland. Customs duty is paid by the customer.`;
const ELEC = [
  '[DEMO Test Electronics Store] Electronics store, prices in US dollars.',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: USD 79',
  '[Smartphone] Product: Smartphone\nPrice: USD 499',
  '[Warranty] All electronics include a 2-year warranty covering manufacturing defects.',
].join('\n\n');
const ELEC_LISTED = `${ELEC}\n\n[Extended warranty] An extended warranty option extends cover to 4 years.\n\n[Screen protector] A free screen protector is included with every phone.`;
const FURN = [
  '[DEMO Test Furniture Store] Furniture store, prices in pounds.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799',
  '[Assembly] Optional assembly service costs GBP 49 per item, booked at checkout.',
  '[Delivery] Delivery takes 7-10 days after dispatch. Shipping charge GBP 29.',
].join('\n\n');
const FURN_LISTED = `${FURN}\n\n[Removal] Old sofa removal is available for GBP 39 when your new sofa is delivered.`;
const DENT = [
  '[DEMO Test Dentist] Dental clinic, prices in pounds.',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45',
  '[Teeth Cleaning] Service: Teeth Cleaning\nPrice: GBP 65',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: GBP 299',
].join('\n\n');
const DENT_LISTED = `${DENT}\n\n[Parking] Free parking is available next to the clinic.\n\n[First visit] On your first visit please bring photo ID documents and your insurance card.`;
const CONS = [
  '[DEMO Test Consultant] Business consultancy, prices in US dollars.',
  '[Discovery Call] Service: Discovery Call\nFree 30 minute introductory call to understand your goals, no obligation.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499',
  '[Operations Review] Service: Operations Review\nPrice: USD 899',
  '[Monthly Advisory] Service: Monthly Advisory\nPrice: USD 1200',
].join('\n\n');
const CONS_LISTED = `${CONS}\n\n[NDA] We sign an NDA before work begins.\n\n[Workshop] Workshops can be held on-site or remote.`;
const REST = [
  '[DEMO Test Restaurant] Restaurant, prices in pounds.',
  '[Grilled Salmon] Dish: Grilled Salmon\nPrice: GBP 18',
  '[Opening hours] Open Monday to Sunday 11am to 10pm.',
].join('\n\n');
const REST_LISTED = `${REST}\n\n[Groups] Group bookings for up to 40 people are accepted.\n\n[Set menu] The set menu is GBP 25 per head.`;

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

describe('brain0453 home branding logo/colours + mobile slow', () => {
  const MSG = 'widget par apna logo aur brand colours laga sakta hoon kya, aur mobile par widget site ko slow to nahi karega?';
  it('exact: logo/colours quoted without leading white-label decline, mobile performance named not setup-time misbind', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME BRANDING =>', o.responseText);
    expect(o.responseText).toMatch(/logo/i);
    expect(o.responseText).toMatch(/colours|brand colour/i);
    expect(o.responseText).not.toMatch(/white[- ]?label/i);
    expect(o.responseText).toMatch(/(mobile|slow|performance)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Setup time|under 10 minutes/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: mobile performance quoted, no false decline', async () => {
    const o = await ask(MSG, HOME_LISTED, HOME_P);
    console.log('HOME BRANDING LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/logo/i);
    expect(o.responseText).toMatch(/does not slow|lightweight/i);
    expect(o.responseText).not.toMatch(/(mobile|slow|performance)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/white[- ]?label/i);
  });
});

describe('brain0453 wag vest wash method + wear duration', () => {
  const MSG = 'cooling vest ko wash kaise karoon machine mein dal sakta hoon kya, aur ek dafa mein dog ko kitni dair pehnaya ja sakta hai?';
  it('exact: wash named, wear duration named as wear not cooling-duration, no price dump', async () => {
    const o = await ask(MSG, WAG, WAG_P);
    console.log('WAG WASH WEAR =>', o.responseText);
    expect(o.responseText).toMatch(/(machine wash|wash)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/(pehnaya|pehna|wear)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/thanda rakhta hai|cooling duration/i);
    expect(o.responseText).not.toMatch(/59\.95|99\.95/);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: machine wash + wear 2 hours quoted, no false decline, no price', async () => {
    const o = await ask(MSG, WAG_LISTED, WAG_P);
    console.log('WAG WASH WEAR LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/machine washed|machine wash/i);
    expect(o.responseText).toMatch(/wear[^.]*2 hours|2 hours[^.]*wear/i);
    expect(o.responseText).not.toMatch(/(wash|pehnaya|wear)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/59\.95/);
  });
});

describe('brain0453 fashion return window days + refund method', () => {
  const MSG = 'return kitne din ke andar ho sakta hai, aur refund original payment method par aata hai ya store credit milta hai?';
  it('exact: return window named, refund method named, not refund-timing misbind', async () => {
    const o = await ask(MSG, FASHION, FASHION_P);
    console.log('FASHION RETURN =>', o.responseText);
    expect(o.responseText).toMatch(/(return[^.]*din|return window|kitne din)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/(original payment|store credit|refund[^.]*method)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/pakki date|order number bhej/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: 14-day returns + original payment quoted, no false decline', async () => {
    const o = await ask(MSG, FASHION_LISTED, FASHION_P);
    console.log('FASHION RETURN LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/14 days|14 din/i);
    expect(o.responseText).toMatch(/original payment/i);
    expect(o.responseText).not.toMatch(/(return|refund)[^.]*listed nahi/i);
  });
  it('variant english: return window + refund method both named', async () => {
    const o = await ask('how many days do I have to return an item, and is the refund paid to the original payment method or as store credit?', FASHION, FASHION_P);
    console.log('FASHION RETURN EN =>', o.responseText);
    expect(o.responseText).toMatch(/return/i);
    expect(o.responseText).toMatch(/original payment|store credit/i);
    expect(o.responseText).not.toMatch(/pakki date/i);
  });
});

describe('brain0453 elec warranty extension + screen protector free', () => {
  const MSG = 'warranty extend karne ka option hai kya aur kitne saal tak, aur phone ke saath screen protector free milta hai kya?';
  it('exact: extension named (2yr base ok), screen protector named specifically, no garble', async () => {
    const o = await ask(MSG, ELEC, ELEC_P);
    console.log('ELEC WARRANTY =>', o.responseText);
    expect(o.responseText).toMatch(/(warranty extend|extended warranty|extension)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/screen protector[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/saal tak ki price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: extension to 4 years + free screen protector quoted', async () => {
    const o = await ask(MSG, ELEC_LISTED, ELEC_P);
    console.log('ELEC WARRANTY LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/extended warranty|4 years/i);
    expect(o.responseText).toMatch(/screen protector/i);
    expect(o.responseText).not.toMatch(/(extended warranty|screen protector)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/saal tak ki price/i);
  });
});

describe('brain0453 furn assembly + old sofa removal', () => {
  const MSG = 'sofa ki assembly delivery team kar deti hai kya, aur purana sofa uthane ki service bhi hai kya?';
  it('exact: assembly GBP49 kept, removal half named', async () => {
    const o = await ask(MSG, FURN, FURN_P);
    console.log('FURN ASSEMBLY =>', o.responseText);
    expect(o.responseText).toMatch(/assembly/i);
    expect(o.responseText).toMatch(/49/);
    expect(o.responseText).toMatch(/(purana sofa|old[- ]?item removal|removal)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: removal GBP39 quoted, no false decline', async () => {
    const o = await ask(MSG, FURN_LISTED, FURN_P);
    console.log('FURN ASSEMBLY LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/49/);
    expect(o.responseText).toMatch(/removal[^.]*39|39[^.]*removal/i);
    expect(o.responseText).not.toMatch(/removal[^.]*listed nahi/i);
  });
});

describe('brain0453 dent parking + first-visit documents/insurance', () => {
  const MSG = 'clinic ke paas parking available hai kya, aur pehli visit par koi documents ya insurance card lana hoga?';
  it('exact: parking named, documents/insurance half named', async () => {
    const o = await ask(MSG, DENT, DENT_P);
    console.log('DENT PARKING =>', o.responseText);
    expect(o.responseText).toMatch(/parking[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/(documents|insurance card|pehli visit|first visit)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/live stock|insurance claim ke papers/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: parking + bring ID/insurance quoted', async () => {
    const o = await ask(MSG, DENT_LISTED, DENT_P);
    console.log('DENT PARKING LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/parking/i);
    expect(o.responseText).toMatch(/insurance card|photo ID/i);
    expect(o.responseText).not.toMatch(/(parking|documents|insurance)[^.]*listed nahi/i);
  });
});

describe('brain0453 cons NDA + workshop on-site/remote', () => {
  const MSG = 'kaam shuru karne se pehle NDA sign karte hain kya, aur workshop on-site hoti hai ya remote bhi ho sakti hai?';
  it('exact: NDA named, workshop mode named, no service dump, no unnamed garble', async () => {
    const o = await ask(MSG, CONS, CONS_P);
    console.log('CONS NDA =>', o.responseText);
    expect(o.responseText).toMatch(/NDA[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/(workshop)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/on-site|remote/i);
    expect(o.responseText).not.toMatch(/listed services ye hain|Strategy Consultation|Marketing Audit/i);
    expect(o.responseText).not.toMatch(/Kaam shuru karne pehle yahan listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: NDA + on-site/remote workshop quoted', async () => {
    const o = await ask(MSG, CONS_LISTED, CONS_P);
    console.log('CONS NDA LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/NDA/i);
    expect(o.responseText).toMatch(/workshop[^.]*(on-site|remote)/i);
    expect(o.responseText).not.toMatch(/(NDA|workshop)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/listed services ye hain/i);
  });
});

describe('brain0453 rest group 20 + set menu per head', () => {
  const MSG = '20 logon ki group booking ho sakti hai kya, aur set menu per head kitne ka padta hai?';
  it('exact: group named, set-menu half named', async () => {
    const o = await ask(MSG, REST, REST_P);
    console.log('REST GROUP =>', o.responseText);
    expect(o.responseText).toMatch(/(group|logon)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/set menu[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: group up to 40 + set menu GBP25 quoted', async () => {
    const o = await ask(MSG, REST_LISTED, REST_P);
    console.log('REST GROUP LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/40/);
    expect(o.responseText).toMatch(/set menu[^.]*25|25[^.]*per head/i);
    expect(o.responseText).not.toMatch(/(group|set menu)[^.]*listed nahi/i);
  });
});

describe('brain0453 home visitor tracking page/time + consent', () => {
  const MSG = 'dashboard mein visitors kis page se aaye aur kitni dair ruke ye dikhta hai kya, aur tracking ke liye visitor ki consent li jati hai kya?';
  it('exact: tracking named, consent named, no plans dump, no duration garble', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME TRACKING =>', o.responseText);
    expect(o.responseText).toMatch(/(visitor tracking|visitors?[^.]*(page|dair ruke|time)|tracking)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/consent/i);
    expect(o.responseText).not.toMatch(/Plans ye hain|Starter \$29|Advanced \$99/i);
    expect(o.responseText).not.toMatch(/kitna time lagta hai, ye duration/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: page from/to + time stayed + consent-only quoted, no plans dump', async () => {
    const o = await ask(MSG, HOME_LISTED, HOME_P);
    console.log('HOME TRACKING LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/which page|page[^.]*from|how long they stayed/i);
    expect(o.responseText).toMatch(/consent/i);
    expect(o.responseText).not.toMatch(/(tracking|consent)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Plans ye hain|Starter \$29/i);
  });
  it('variant english: visitor tracking + consent both named, no plans dump', async () => {
    const o = await ask('does the dashboard show which page visitors came from and how long they stayed, and is visitor consent taken for tracking?', HOME, HOME_P);
    console.log('HOME TRACKING EN =>', o.responseText);
    expect(o.responseText).toMatch(/visitor|tracking/i);
    expect(o.responseText).toMatch(/consent/i);
    expect(o.responseText).not.toMatch(/Plans ye hain|Starter \$29/i);
  });
});

describe('brain0453 fashion international shipping countries + customs duty', () => {
  const MSG = 'international shipping kin countries mein hai, aur customs duty customer ko deni padti hai ya price mein shamil hai?';
  it('exact: countries named, customs named, no Denim Jacket price/free-shipping dump', async () => {
    const o = await ask(MSG, FASHION, FASHION_P);
    console.log('FASHION INTL =>', o.responseText);
    expect(o.responseText).toMatch(/European Union|countries[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/countries[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/customs[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Denim Jacket|79\.95/i);
    expect(o.responseText).not.toMatch(/Delivery muft hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: countries + customs paid by customer quoted', async () => {
    const o = await ask(MSG, FASHION_LISTED, FASHION_P);
    console.log('FASHION INTL LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/United Kingdom|Norway|Switzerland/i);
    expect(o.responseText).toMatch(/customs duty[^.]*customer/i);
    expect(o.responseText).not.toMatch(/(international|customs)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Denim Jacket/i);
  });
});

describe('brain0453 wag multi-dog discount + subscription', () => {
  const MSG = 'agar 3 dogs ke liye vest loon to koi multi-dog discount hai kya, aur repeat order ke liye subscription option hai kya?';
  it('exact: multi-dog discount named specifically, subscription decline kept, no options/shipping/tracking dump, no garble prices', async () => {
    const o = await ask(MSG, WAG, WAG_P);
    console.log('WAG MULTIDOG =>', o.responseText);
    expect(o.responseText).toMatch(/multi-dog[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/subscription[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Listed options ye hain|49\.98|tracking bhi listed/i);
    expect(o.responseText).not.toMatch(/shipping free hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: multi-dog 10% quoted, subscription still named decline, no dump', async () => {
    const o = await ask(MSG, WAG_LISTED, WAG_P);
    console.log('WAG MULTIDOG LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/multi-dog[^.]*10%|10%[^.]*multi-dog/i);
    expect(o.responseText).toMatch(/subscription[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Listed options ye hain|49\.98/i);
  });
});
