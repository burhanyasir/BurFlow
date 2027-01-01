import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Brain 06:53 PKT 2027-01-01 live defects (backend aa53923,
 * live-probe-0653): dropped halves / garble / dumps in compound
 * asks. Basket item is compound0653, not here. Each half must
 * complete by name from this tenant's KB, or honestly decline
 * as not listed — never invented, never another facet's answer.
 */
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites.',
  '[Pricing] Free plan $0/month. Starter plan $29/month. Pro plan $49/month. Advanced plan $99/month.',
  '[Leads] Leads captured in chat appear in the dashboard, and workspace owners can export their leads from dashboard settings. Leads can be sent via signed webhooks or Slack alerts.',
  '[Data] We do not train models on customer data, and we do not sell personal data.',
].join('\n\n');
const HOME_LISTED = `${HOME}\n\n[CRM] BurFlow integrates with HubSpot CRM and Salesforce CRM.\n\n[Lead alerts] You get an email notification for every new lead.\n\n[Visitor tracking] Visitor tracking shows how many visitors came, which page they came from, which page they went to, how long they stayed, add-to-cart and purchases.`;
const WAG = [
  '[WagBreeze] Australian pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: A$59.95',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: A$54.95',
  '[Shipping] Free shipping Australia-wide. Orders dispatch in 1-3 business days with tracking.',
].join('\n\n');
const WAG_LISTED = `${WAG}\n\n[Bulk] Bulk discount: orders of 10 or more get 15% off.\n\n[Gift cards] Gift cards are available to buy.\n\n[Subscription] A subscription with monthly auto-ship is available.`;
const FASHION = [
  '[DEMO Test Fashion Store] Fashion store, prices in euros.',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95',
  '[Leather Jacket] Product: Leather Jacket\nPrice: EUR 149.95',
  '[Linen Shirt] Product: Linen Shirt\nPrice: EUR 49.95',
  '[Wool Coat] Product: Wool Coat\nPrice: EUR 129.95',
  '[Cotton T-Shirt] Product: Cotton T-Shirt\nPrice: EUR 24.95',
  '[Shipping] Delivery takes 3-5 business days. Free shipping on all orders.',
].join('\n\n');
const FASHION_LISTED = `${FASHION}\n\n[Alterations] Alterations and tailoring are available in store.\n\n[Same-day] Same-day delivery is available for orders placed before noon.\n\n[Click and collect] Click and collect from the store is available.\n\n[Reserve] You can reserve an item in store for 48 hours.`;
const ELEC = [
  '[DEMO Test Electronics Store] Electronics store, prices in US dollars.',
  '[Laptop] Product: Laptop\nPrice: USD 899',
  '[Laptop Stand] Product: Laptop Stand\nPrice: US$39.99',
  '[Shipping] Shipping charge USD 6.99, free on orders over USD 100.',
  '[Warranty] All electronics include a 2-year warranty covering manufacturing defects.',
].join('\n\n');
const ELEC_LISTED = `${ELEC}\n\n[Extended warranty] An extended warranty is available extending cover to 3 years.`;
const FURN = [
  '[DEMO Test Furniture Store] Furniture store, prices in pounds.',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799',
  '[Returns] Returns are accepted within 14 days of delivery; furniture must be unused and in original packaging.',
].join('\n\n');
const FURN_LISTED = `${FURN}\n\n[Removal] Old sofa removal and disposal is available when your new sofa is delivered.\n\n[Home trial] A home trial period of 30 days is included.`;
const DENT = [
  '[DEMO Test Dentist] Dental clinic, prices in pounds.',
  '[Dental Implant] Service: Dental Implant\nPrice: GBP 1200',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45',
].join('\n\n');
const DENT_LISTED = `${DENT}\n\n[Payment plan] A payment plan with monthly installments is available for implants.\n\n[Second opinion] A free consultation for a second opinion is available.`;
const CONS = [
  '[DEMO Test Consultant] Business consultancy, prices in US dollars.',
  '[Discovery Call] Service: Discovery Call\nFree 30 minute introductory call to understand your goals, no obligation.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150',
  '[Marketing Audit] Service: Marketing Audit\nPrice: USD 499',
  '[Operations Review] Service: Operations Review\nPrice: USD 899',
  '[Monthly Advisory] Service: Monthly Advisory\nPrice: USD 1200',
].join('\n\n');
const CONS_LISTED = `${CONS}\n\n[NDA] We sign an NDA before the engagement starts.\n\n[Workshop] Workshops can be held on-site at your office.`;
const REST = [
  '[DEMO Test Restaurant] Restaurant, prices in pounds.',
  '[Grilled Salmon] Dish: Grilled Salmon\nPrice: GBP 18',
  '[Opening hours] Open Monday to Sunday 11am to 10pm.',
].join('\n\n');
const REST_LISTED = `${REST}\n\n[Corkage] Corkage is GBP 15 per bottle and bringing your own wine is allowed.\n\n[Private dining] Private dining is available for up to 20 guests.`;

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

describe('brain0653 home CRM + lead email notification', () => {
  const MSG = 'BurFlow leads HubSpot ya Salesforce CRM mein bhej sakta hai kya, aur nayi lead aaye to mujhe email notification milegi kya?';
  it('exact: CRM named decline + email notification named, no garble', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME CRM =>', o.responseText);
    expect(o.responseText).toMatch(/No native HubSpot|CRM[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/email notification[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Email alerts ke liye istemal hoti hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: HubSpot/Salesforce + email notification quoted', async () => {
    const o = await ask(MSG, HOME_LISTED, HOME_P);
    console.log('HOME CRM LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/HubSpot/i);
    expect(o.responseText).toMatch(/email notification/i);
    expect(o.responseText).not.toMatch(/(CRM|email notification)[^.]*listed nahi/i);
  });
  it('variant english: CRM + lead email alert both named', async () => {
    const o = await ask('does it send leads to HubSpot or Salesforce CRM, and will I get an email alert for each new lead?', HOME, HOME_P);
    console.log('HOME CRM EN =>', o.responseText);
    expect(o.responseText).toMatch(/(HubSpot|Salesforce|CRM)/i);
    expect(o.responseText).toMatch(/email (notification|alert)/i);
  });
});

describe('brain0653 wag price-match + bulk discount', () => {
  const MSG = 'agar cooling vest kahin aur sasta mile to price match kar dein ge kya, aur 10 vest ek saath lun to bulk discount milega kya?';
  it('exact: price-match + bulk both named, no shipping dump', async () => {
    const o = await ask(MSG, WAG, WAG_P);
    console.log('WAG BULK =>', o.responseText);
    expect(o.responseText).toMatch(/price match[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/bulk discount[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/shipping free hai|shipping charge nahi lagta/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: bulk 15% quoted, no false bulk decline', async () => {
    const o = await ask(MSG, WAG_LISTED, WAG_P);
    console.log('WAG BULK LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/bulk discount[^.]*15%|15%[^.]*bulk/i);
    expect(o.responseText).not.toMatch(/bulk discount[^.]*listed nahi/i);
  });
  it('variant english: price match + bulk discount both named', async () => {
    const o = await ask('will you price match if the cooling vest is cheaper elsewhere, and is there a bulk discount if I buy 10 vests?', WAG, WAG_P);
    console.log('WAG BULK EN =>', o.responseText);
    expect(o.responseText).toMatch(/price match/i);
    expect(o.responseText).toMatch(/bulk discount/i);
  });
});

describe('brain0653 fashion alteration + same-day delivery', () => {
  const MSG = 'dress ki alteration/tailoring aap kar dete hain kya, aur same-day delivery ka option hai kya?';
  it('exact: alteration + same-day both named, no Parso garble, no products-as-services dump', async () => {
    const o = await ask(MSG, FASHION, FASHION_P);
    console.log('FASHION ALT =>', o.responseText);
    expect(o.responseText).toMatch(/(alterations?|tailoring)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/same-day delivery[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Parso\/aaj/i);
    expect(o.responseText).not.toMatch(/listed services ye hain/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: alterations + same-day quoted', async () => {
    const o = await ask(MSG, FASHION_LISTED, FASHION_P);
    console.log('FASHION ALT LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/alterations?[^.]*available|tailoring[^.]*available/i);
    expect(o.responseText).toMatch(/same-day delivery[^.]*available/i);
    expect(o.responseText).not.toMatch(/(alterations?|same-day delivery)[^.]*listed nahi/i);
  });
  it('variant english: tailoring + same-day both named', async () => {
    const o = await ask('do you offer dress alterations or tailoring, and is same-day delivery available?', FASHION, FASHION_P);
    console.log('FASHION ALT EN =>', o.responseText);
    expect(o.responseText).toMatch(/alterations?|tailoring/i);
    expect(o.responseText).toMatch(/same-day delivery/i);
    expect(o.responseText).not.toMatch(/listed services/i);
  });
});

describe('brain0653 elec extended warranty + price match', () => {
  const MSG = 'laptop par extended warranty mil sakti hai kya, aur doosri store se sasta mile to price match hoga kya?';
  it('exact: extended warranty named + price match, no Laptop Stand price/shipping dump', async () => {
    const o = await ask(MSG, ELEC, ELEC_P);
    console.log('ELEC EXTW =>', o.responseText);
    expect(o.responseText).toMatch(/extended warranty[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/price match[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Laptop Stand|39\.99/);
    expect(o.responseText).not.toMatch(/shipping charge USD 6\.99/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: extended warranty 3 years quoted', async () => {
    const o = await ask(MSG, ELEC_LISTED, ELEC_P);
    console.log('ELEC EXTW LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/extended warranty[^.]*3 years/i);
    expect(o.responseText).not.toMatch(/extended warranty[^.]*listed nahi/i);
  });
  it('variant english: extended warranty + price matching both named', async () => {
    const o = await ask('can I get an extended warranty on the laptop, and do you price match other stores?', ELEC, ELEC_P);
    console.log('ELEC EXTW EN =>', o.responseText);
    expect(o.responseText).toMatch(/extended warranty/i);
    expect(o.responseText).toMatch(/price match/i);
    expect(o.responseText).not.toMatch(/39\.99/);
  });
});

describe('brain0653 furn old-sofa removal + home trial', () => {
  const MSG = 'naya sofa deliver karte waqt purana sofa utha le jate hain kya, aur ghar par trial period milta hai kya pasand na aye to wapas?';
  it('exact: removal + trial both named, returns quote not duplicated', async () => {
    const o = await ask(MSG, FURN, FURN_P);
    console.log('FURN REMOVAL =>', o.responseText);
    expect(o.responseText).toMatch(/(removal|purana (item|sofa) uthane)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/(home trial|trial)[^.]*listed nahi/i);
    expect(count(o.responseText, /Returns are accepted within 14 days/)).toBeLessThanOrEqual(1);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: removal + home trial quoted', async () => {
    const o = await ask(MSG, FURN_LISTED, FURN_P);
    console.log('FURN REMOVAL LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/removal[^.]*available/i);
    expect(o.responseText).toMatch(/home trial[^.]*30 days/i);
    expect(o.responseText).not.toMatch(/(removal|home trial)[^.]*listed nahi/i);
  });
  it('variant english: old sofa removal + home trial both named', async () => {
    const o = await ask('will you take away my old sofa when the new one is delivered, and is there a home trial period?', FURN, FURN_P);
    console.log('FURN REMOVAL EN =>', o.responseText);
    expect(o.responseText).toMatch(/removal/i);
    expect(o.responseText).toMatch(/home trial|trial/i);
  });
});

describe('brain0653 dent payment plan + second opinion', () => {
  const MSG = 'implant ke liye payment plan/installments ho sakti hain kya, aur second opinion ke liye free consultation milti hai kya?';
  it('exact: payment plan + second opinion both named, no pet insurance garble', async () => {
    const o = await ask(MSG, DENT, DENT_P);
    console.log('DENT SECOND =>', o.responseText);
    expect(o.responseText).toMatch(/(payment plan|installments)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/second opinion[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/pet insurance/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: payment plan + free second-opinion consultation quoted', async () => {
    const o = await ask(MSG, DENT_LISTED, DENT_P);
    console.log('DENT SECOND LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/payment plan[^.]*available/i);
    expect(o.responseText).toMatch(/second opinion/i);
    expect(o.responseText).not.toMatch(/(payment plan|second opinion)[^.]*listed nahi/i);
  });
  it('variant english: installments + second opinion both named', async () => {
    const o = await ask('can I pay for an implant in installments on a payment plan, and do you offer a free consultation for a second opinion?', DENT, DENT_P);
    console.log('DENT SECOND EN =>', o.responseText);
    expect(o.responseText).toMatch(/installments|payment plan/i);
    expect(o.responseText).toMatch(/second opinion/i);
    expect(o.responseText).not.toMatch(/pet insurance/i);
  });
});

describe('brain0653 cons NDA + on-site workshop', () => {
  const MSG = 'engagement se pehle NDA sign karte hain kya, aur workshop hamari office mein on-site ho sakti hai kya?';
  it('exact: clean NDA decline + on-site workshop named, no services dump, no echo garble', async () => {
    const o = await ask(MSG, CONS, CONS_P);
    console.log('CONS NDA =>', o.responseText);
    expect(o.responseText).toMatch(/NDA sign karna yahan listed nahi/i);
    expect(o.responseText).toMatch(/workshop[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Engagement pehle nda sign/i);
    expect(o.responseText).not.toMatch(/listed services ye hain/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: NDA + on-site workshop quoted', async () => {
    const o = await ask(MSG, CONS_LISTED, CONS_P);
    console.log('CONS NDA LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/sign an NDA/i);
    expect(o.responseText).toMatch(/workshops?[^.]*on-site/i);
    expect(o.responseText).not.toMatch(/(NDA|workshop)[^.]*listed nahi/i);
  });
  it('variant english: NDA + on-site workshop both named', async () => {
    const o = await ask('will you sign an NDA before the engagement, and can the workshop be held on-site at our office?', CONS, CONS_P);
    console.log('CONS NDA EN =>', o.responseText);
    expect(o.responseText).toMatch(/NDA/i);
    expect(o.responseText).toMatch(/workshop/i);
    expect(o.responseText).not.toMatch(/listed services/i);
  });
});

describe('brain0653 rest corkage + private dining', () => {
  const MSG = 'apni wine la sakte hain kya corkage fee kitni hogi, aur private dining room book ho sakta hai kya?';
  it('exact: corkage once clean + private dining named, no garble duplicate', async () => {
    const o = await ask(MSG, REST, REST_P);
    console.log('REST CORKAGE =>', o.responseText);
    expect(o.responseText).toMatch(/corkage[^.]*listed nahi/i);
    expect(count(o.responseText, /corkage[^.]*listed nahi/)).toBe(1);
    expect(o.responseText).toMatch(/private dining[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Apni wine sakte corkage hogi ki price/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: corkage GBP15 + private dining quoted', async () => {
    const o = await ask(MSG, REST_LISTED, REST_P);
    console.log('REST CORKAGE LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/corkage[^.]*15/i);
    expect(o.responseText).toMatch(/private dining[^.]*(20|available)/i);
    expect(o.responseText).not.toMatch(/(corkage|private dining)[^.]*listed nahi/i);
  });
  it('variant english: BYO corkage + private dining both named', async () => {
    const o = await ask('can we bring our own wine and what is the corkage fee, and can we book a private dining room?', REST, REST_P);
    console.log('REST CORKAGE EN =>', o.responseText);
    expect(o.responseText).toMatch(/corkage/i);
    expect(o.responseText).toMatch(/private dining/i);
  });
});

describe('brain0653 home visitor tracking + GDPR consent', () => {
  const MSG = 'BurFlow visitor tracking mein kya kya dikhata hai, aur GDPR consent ke baghair tracking hoti hai kya?';
  it('exact: visitor tracking named decline (unlisted) + GDPR decline kept', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME TRACKING =>', o.responseText);
    expect(o.responseText).toMatch(/visitor tracking[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/GDPR|consent ke baghair/i);
    expect(o.responseText).not.toMatch(/Is mein kya kya cover hota hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: tracking facts quoted, no false tracking decline', async () => {
    const o = await ask(MSG, HOME_LISTED, HOME_P);
    console.log('HOME TRACKING LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/visitor tracking[^.]*(which page|how long)/i);
    expect(o.responseText).not.toMatch(/visitor tracking[^.]*listed nahi/i);
  });
  it('variant english: what tracking shows + consent both named', async () => {
    const o = await ask('what does BurFlow visitor tracking show, and does tracking happen without GDPR consent?', HOME, HOME_P);
    console.log('HOME TRACKING EN =>', o.responseText);
    expect(o.responseText).toMatch(/visitor tracking/i);
    expect(o.responseText).toMatch(/GDPR|consent/i);
  });
});

describe('brain0653 fashion click-and-collect + reserve in store', () => {
  const MSG = 'online order karke store se click and collect kar sakta hoon kya, aur item store mein reserve kar sakte hain kya?';
  it('exact: click-collect + reserve both named, no reserve garble, no services dump', async () => {
    const o = await ask(MSG, FASHION, FASHION_P);
    console.log('FASHION RESERVE =>', o.responseText);
    expect(o.responseText).toMatch(/(click and collect|store pickup)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/reserve[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/item store mein reserve yahan listed nahi/i);
    expect(o.responseText).not.toMatch(/listed services ye hain/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: click-collect + reserve quoted', async () => {
    const o = await ask(MSG, FASHION_LISTED, FASHION_P);
    console.log('FASHION RESERVE LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/click and collect[^.]*available/i);
    expect(o.responseText).toMatch(/reserve[^.]*48 hours/i);
    expect(o.responseText).not.toMatch(/(click and collect|reserve)[^.]*listed nahi/i);
  });
  it('variant english: click and collect + reserve both named', async () => {
    const o = await ask('can I order online and click and collect from the store, and can you reserve an item in store for me?', FASHION, FASHION_P);
    console.log('FASHION RESERVE EN =>', o.responseText);
    expect(o.responseText).toMatch(/click and collect|store pickup/i);
    expect(o.responseText).toMatch(/reserve/i);
    expect(o.responseText).not.toMatch(/listed services/i);
  });
});

describe('brain0653 wag subscription + gift card', () => {
  const MSG = 'cooling vest subscription/autoship par mil sakta hai kya, aur gift card bhi bechte hain kya?';
  it('exact: subscription + gift card both named, no Honest shipping garble/dump', async () => {
    const o = await ask(MSG, WAG, WAG_P);
    console.log('WAG GIFTCARD =>', o.responseText);
    expect(o.responseText).toMatch(/subscription[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/gift card[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/Honest mein shipping/i);
    expect(o.responseText).not.toMatch(/shipping free hai/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard listed: subscription + gift card quoted', async () => {
    const o = await ask(MSG, WAG_LISTED, WAG_P);
    console.log('WAG GIFTCARD LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/subscription[^.]*(auto-ship|available)/i);
    expect(o.responseText).toMatch(/gift cards?[^.]*available/i);
    expect(o.responseText).not.toMatch(/(subscription|gift card)[^.]*listed nahi/i);
  });
  it('variant english: autoship subscription + gift cards both named', async () => {
    const o = await ask('can I get the cooling vest on a subscription autoship, and do you sell gift cards?', WAG, WAG_P);
    console.log('WAG GIFTCARD EN =>', o.responseText);
    expect(o.responseText).toMatch(/subscription/i);
    expect(o.responseText).toMatch(/gift cards?/i);
  });
});

describe('brain0653 live reply shapes repaired at final verifier', () => {
  it('home CRM garble stripped, CRM + email notification completed', () => {
    const out = repair(
      'BurFlow leads HubSpot ya Salesforce CRM mein bhej sakta hai kya, aur nayi lead aaye to mujhe email notification milegi kya?',
      'Leads chat se capture hote hain aur dashboard mein milte hain — dashboard settings se leads export bhi kar sakte hain. Email alerts ke liye istemal hoti hai, aur leads signed webhooks ya Slack alerts se bhi bheje ja sakte hain; har lead par email ka wada yahan listed nahi hai.',
      HOME);
    console.log('LIVE HOME CRM =>', out);
    expect(out).toMatch(/(HubSpot|Salesforce|CRM)[^.]*listed nahi/i);
    expect(out).toMatch(/email notification[^.]*listed nahi/i);
    expect(out).not.toMatch(/Email alerts ke liye istemal hoti hai/i);
  });
  it('wag bulk completed, shipping dump stripped beside price-match', () => {
    const out = repair(
      'agar cooling vest kahin aur sasta mile to price match kar dein ge kya, aur 10 vest ek saath lun to bulk discount milega kya?',
      'Price match yahan listed nahi hai, is liye main dusri jagah ki price match karne ka wada nahi kar sakta. Dog Cooling Vest — Wet, Wring & Wear ki listed price A$59.95 hai. Australia mein shipping free hai — checkout par koi shipping charge nahi lagta. Team se confirm kar dein — main team se connect kar dunga.',
      WAG);
    console.log('LIVE WAG BULK =>', out);
    expect(out).toMatch(/price match[^.]*listed nahi/i);
    expect(out).toMatch(/bulk discount[^.]*listed nahi/i);
    expect(out).not.toMatch(/Australia mein shipping free hai/i);
  });
  it('fashion Parso garble + services dump stripped, both halves named', () => {
    const out = repair(
      'dress ki alteration/tailoring aap kar dete hain kya, aur same-day delivery ka option hai kya?',
      'Parso/aaj tak delivery ka wada yahan listed nahi hai, is liye main itni jaldi ka wada nahi kar sakta. Listed delivery andaza product/shipping tafseel mein hai. Order karna hai to bata dein, main link de deta hoon. dress alteration tailoring yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Denim Jacket, Leather Jacket, Linen Shirt, Wool Coat, Cotton T-Shirt. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.',
      FASHION);
    console.log('LIVE FASHION ALT =>', out);
    expect(out).toMatch(/(alterations?|tailoring)[^.]*listed nahi/i);
    expect(out).toMatch(/same-day delivery[^.]*listed nahi/i);
    expect(out).not.toMatch(/Parso\/aaj|listed services ye hain|dress alteration tailoring yahan/i);
  });
  it('elec extended warranty completed, stand price + shipping dump stripped', () => {
    const out = repair(
      'laptop par extended warranty mil sakti hai kya, aur doosri store se sasta mile to price match hoga kya?',
      'Price match yahan listed nahi hai, is liye main dusri jagah ki price match karne ka wada nahi kar sakta. Laptop Stand ki listed price US$39.99 hai. Shipping charge USD 6.99 hai — USD 100 se zyada ke orders par shipping free hai. Team se confirm kar dein — main team se connect kar dunga. Warranty ke baray mein listed ye hai: All electronics include a 2-year warranty covering manufacturing defects.',
      ELEC);
    console.log('LIVE ELEC EXTW =>', out);
    expect(out).toMatch(/extended warranty[^.]*listed nahi/i);
    expect(out).toMatch(/price match[^.]*listed nahi/i);
    expect(out).not.toMatch(/Laptop Stand|39\.99|Shipping charge USD 6\.99/i);
  });
  it('furn removal + trial completed, duplicate returns deduped', () => {
    const out = repair(
      'naya sofa deliver karte waqt purana sofa utha le jate hain kya, aur ghar par trial period milta hai kya pasand na aye to wapas?',
      'Change of mind ke baray mein yahan ye listed hai: Returns are accepted within 14 days of delivery; furniture must be unused and in original packaging. Aur kuch janna hai to bata dein. Exchange/return ke baray mein listed ye hai: Returns are accepted within 14 days of delivery; furniture must be unused and in original packaging.',
      FURN);
    console.log('LIVE FURN REMOVAL =>', out);
    expect(out).toMatch(/(removal|purana (item|sofa) uthane)[^.]*listed nahi/i);
    expect(out).toMatch(/(home trial|trial)[^.]*listed nahi/i);
    expect(count(out, /Returns are accepted within 14 days/)).toBeLessThanOrEqual(1);
  });
  it('dent pet-insurance garble stripped, second opinion completed', () => {
    const out = repair(
      'implant ke liye payment plan/installments ho sakti hain kya, aur second opinion ke liye free consultation milti hai kya?',
      'Surgery estimate, payment plan aur pet insurance claim yahan listed nahi hai, is liye main is ka wada ya andaza nahi kar sakta. Exact tafseel team confirm kar degi — main team se connect kar dunga.',
      DENT);
    console.log('LIVE DENT SECOND =>', out);
    expect(out).toMatch(/(payment plan|installments)[^.]*listed nahi/i);
    expect(out).toMatch(/second opinion[^.]*listed nahi/i);
    expect(out).not.toMatch(/pet insurance|surgery estimate/i);
  });
  it('dent genuine listed pet-insurance quote kept when asked', () => {
    const kb = `${DENT}\n\n[Pet insurance] Pet insurance claims are accepted for registered pets.`;
    const out = repair(
      'pet insurance claim accept karte hain kya, aur implant ke liye payment plan ho sakta hai kya?',
      'Pet insurance claims are accepted for registered pets. Payment plan yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
      kb);
    console.log('LIVE DENT PET GUARD =>', out);
    expect(out).toMatch(/Pet insurance claims are accepted/i);
  });
  it('cons NDA garble cleaned, on-site completed, services dump stripped', () => {
    const out = repair(
      'engagement se pehle NDA sign karte hain kya, aur workshop hamari office mein on-site ho sakti hai kya?',
      'Engagement pehle nda sign yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Strategy Consultation USD 150, Discovery Call (free), Marketing Audit USD 499, Operations Review USD 899, Monthly Advisory USD 1200. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.',
      CONS);
    console.log('LIVE CONS NDA =>', out);
    expect(out).toMatch(/NDA sign karna yahan listed nahi/i);
    expect(out).toMatch(/workshop[^.]*listed nahi/i);
    expect(out).not.toMatch(/Engagement pehle nda sign|listed services ye hain/i);
  });
  it('rest corkage garble deduped, private dining completed', () => {
    const out = repair(
      'apni wine la sakte hain kya corkage fee kitni hogi, aur private dining room book ho sakta hai kya?',
      'Apni wine sakte corkage hogi ki price yahan listed nahi hai, is liye main andaza nahi lagaunga. Apni alcohol laana aur corkage fee yahan listed nahi hai, is liye main is ka wada ya andaza nahi kar sakta. Exact tafseel team confirm kar degi — main team se connect kar dunga.',
      REST);
    console.log('LIVE REST CORKAGE =>', out);
    expect(count(out, /corkage[^.]*listed nahi/)).toBe(1);
    expect(out).toMatch(/private dining[^.]*listed nahi/i);
    expect(out).not.toMatch(/Apni wine sakte corkage hogi ki price/i);
  });
  it('home visitor tracking completed, GDPR decline kept, generic garble stripped', () => {
    const out = repair(
      'BurFlow visitor tracking mein kya kya dikhata hai, aur GDPR consent ke baghair tracking hoti hai kya?',
      'Customer data kis country/region mein store hota hai (data residency) aur GDPR compliance, ye yahan listed nahi hai, is liye main GDPR compliant honay ka dawa nahi kar sakta. Data ke baray mein jo listed hai woh ye hai: We do not train models on customer data, and we do not sell personal data. Residency/GDPR ki tafseel team confirm kar degi. Is mein kya kya cover hota hai, ye tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga.',
      HOME);
    console.log('LIVE HOME TRACKING =>', out);
    expect(out).toMatch(/visitor tracking[^.]*listed nahi/i);
    expect(out).toMatch(/GDPR/i);
    expect(out).not.toMatch(/Is mein kya kya cover hota hai/i);
  });
  it('fashion reserve garble cleaned, services dump stripped', () => {
    const out = repair(
      'online order karke store se click and collect kar sakta hoon kya, aur item store mein reserve kar sakte hain kya?',
      'Store pickup yahan listed nahi hai, is liye main is ka wada nahi kar sakta — listed tareeqa delivery hai. Chahein to main team se confirm karwa dun? item store mein reserve yahan listed nahi hai, is liye main is ka wada nahi kar sakta. Yahan listed services ye hain: Denim Jacket, Leather Jacket, Linen Shirt, Wool Coat, Cotton T-Shirt. In mein se kisi ke baray mein poochein to main listed tafseel bata dunga.',
      FASHION);
    console.log('LIVE FASHION RESERVE =>', out);
    expect(out).toMatch(/(click and collect|store pickup)[^.]*listed nahi/i);
    expect(out).toMatch(/reserve[^.]*listed nahi/i);
    expect(out).not.toMatch(/item store mein reserve yahan listed nahi|listed services ye hain/i);
  });
  it('wag gift card completed, Honest shipping garble stripped', () => {
    const out = repair(
      'cooling vest subscription/autoship par mil sakta hai kya, aur gift card bhi bechte hain kya?',
      'Subscription par har mahine auto-ship yahan listed nahi hai, is liye main auto-ship ka wada nahi kar sakta. Jo listed hai woh ye hai: Honest mein shipping free hai — checkout par koi shipping charge nahi lagta. Order dispatch ke baad tracking bhi listed hai. Team se confirm kar dein ke subscription option hai ya nahi.',
      WAG);
    console.log('LIVE WAG GIFTCARD =>', out);
    expect(out).toMatch(/subscription[^.]*listed nahi/i);
    expect(out).toMatch(/gift card[^.]*listed nahi/i);
    expect(out).not.toMatch(/Honest mein shipping|shipping free hai/i);
  });
});
