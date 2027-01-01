import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Brain 10:53 PKT 2027-01-01 live defects (backend ab76f27,
 * live-probe-1053): dropped second halves / pet-template leak
 * on a human dentist / substitute dumps in compound asks.
 * Basket (6 vest) is compound1053, not here. Each half must
 * complete by name from this tenant's KB, or honestly decline
 * as not listed — never invented, never another facet's or
 * vertical's answer. Guards: REST dog/highchair and HOME
 * GDPR/delete mostly PASSed live — pinned.
 */
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites.',
  '[Widget customisation] Customize widget colours, logo, wording and positioning from the dashboard, and pick a brand colour with presets, hex or the RGB mixer in Widget settings.',
  '[Setup time] Most teams deploy in under 10 minutes — create a workspace, scan your website or add your documents, customize the widget, and paste the embed script on your site.',
  '[Data] Workspace owners can export their leads and conversations, delete individual leads and conversations, delete their whole workspace, or delete their entire account from dashboard settings. We do not sell personal data.',
].join('\n\n');
const HOME_LISTED = `${HOME}\n\n[White label] White-label branding is available on the Advanced plan.\n\n[WhatsApp] The agent can also run on WhatsApp for customer chats.\n\n[GDPR] BurFlow is GDPR compliant and customer data deletion is completed within 30 days.`;
const WAG = [
  '[WagBreeze] Australian pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: A$59.95',
  '[Shipping] Free shipping Australia-wide. Orders dispatch in 1-3 business days with tracking.',
].join('\n\n');
const WAG_LISTED = `${WAG}\n\n[Gift wrap] Gift wrapping is available at checkout.\n\n[Gift message] A gift message card can be added to your order.`;
const FASHION = [
  '[DEMO Test Fashion Store] Fashion store, prices in euros.',
  '[Denim Jacket] Product: Denim Jacket\nPrice: EUR 79.95',
  '[Linen Shirt] Product: Linen Shirt\nPrice: EUR 39.95',
  '[Shipping] Shipping charge EUR 4.95, free on orders over EUR 75.',
].join('\n\n');
const FASHION_LISTED = `${FASHION}\n\n[Price match] We offer a price match if you find the same item cheaper elsewhere.\n\n[Click and collect] Click and collect store pickup is available from our store.\n\n[Alterations] Alterations and hemming service is available in store, alteration charge EUR 12 per garment.`;
const ELEC = [
  '[DEMO Test Electronics Store] Electronics store, prices in US dollars.',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: US$89.99',
  '[Smartphone] Product: Smartphone\nPrice: US$499',
  '[Warranty] All electronics include a 2-year warranty covering manufacturing defects.',
  '[Returns] Returns are accepted within 30 days of delivery for a full refund.',
].join('\n\n');
const ELEC_LISTED = `${ELEC}\n\n[Extended warranty] Extended warranty is available to extend cover to 4 years.\n\n[Recycling] A recycling service is available — old devices are accepted for recycling in store.\n\n[Data transfer] Data transfer service is available to move data from your old phone to a new phone.\n\n[Screen protector] Screen protector fitting service is available in store.`;
const FURN = [
  '[DEMO Test Furniture Store] Furniture store, prices in pounds.',
  '[Oak Dining Table] Product: Oak Dining Table\nPrice: GBP 499',
  '[Fabric Sofa] Product: Fabric Sofa\nPrice: GBP 799',
  '[Assembly] Optional assembly service costs GBP 49 per item, booked at checkout.',
  '[Shipping] Shipping charge GBP 29.',
].join('\n\n');
const FURN_LISTED = `${FURN}\n\n[Room measurement] A room measurement service is available — we send someone to measure your room before delivery.`;
const DENT = [
  '[DEMO Test Dentist] Dental clinic, prices in pounds.',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: £299.00',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45',
].join('\n\n');
const DENT_LISTED = `${DENT}\n\n[Sedation] Sedation is available for anxious patients, including nitrous oxide.\n\n[Wheelchair access] The clinic is wheelchair accessible with step-free entry.`;
const CONS = [
  '[DEMO Test Consultant] Business consultancy, prices in US dollars.',
  '[Discovery Call] Service: Discovery Call\nFree 30 minute introductory call to understand your goals, no obligation.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150',
].join('\n\n');
const CONS_LISTED = `${CONS}\n\n[NDA] We sign an NDA before starting work on request.\n\n[Case studies] Case studies and client references are available on request.`;
const REST = [
  '[DEMO Test Restaurant] Restaurant, prices in pounds.',
  '[Grilled Salmon] Dish: Grilled Salmon\nPrice: GBP 18',
  '[Opening hours] Open Monday to Sunday 11am to 10pm.',
].join('\n\n');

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
const PET_LEAK = /anxious \/ aggressive dog|aggressive dog|muzzle/i;
const repair = (msg: string, reply: string, kb: string) =>
  completeCompoundAnswer(msg, reply, kb, 'roman-urdu').text;

describe('brain1053 home white-label + WhatsApp channel', () => {
  const MSG = 'BurFlow widget apni branding/white-label ke saath lag sakta hai kya, aur WhatsApp par bhi agent chal sakta hai kya?';
  it('exact: white-label + WhatsApp both named, no setup-time dump', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME WHATSAPP =>', o.responseText);
    expect(o.responseText).toMatch(/white[- ]?label[^.]*listed nahi/i);
    // WhatsApp named honestly: listed-nahi decline or the
    // operator-configured/not-self-serve caveat, never dropped.
    expect(o.responseText).toMatch(/whatsapp[^.]*(listed nahi|operator-configured|not self-serve)/i);
    expect(o.responseText).not.toMatch(/setup time|deploy in under 10 minutes/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: white-label + WhatsApp quoted, no setup dump', async () => {
    const o = await ask(MSG, HOME_LISTED, HOME_P);
    console.log('HOME WHATSAPP LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/white[- ]?label/i);
    expect(o.responseText).toMatch(/whatsapp/i);
    expect(o.responseText).not.toMatch(/(white[- ]?label|whatsapp)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/deploy in under 10 minutes/i);
  });
  it('variant reversed english: WhatsApp + white-label both named', async () => {
    const o = await ask('can the agent also run on WhatsApp, and can the widget be white-labelled with our own branding?', HOME, HOME_P);
    console.log('HOME WHATSAPP EN =>', o.responseText);
    expect(o.responseText).toMatch(/whatsapp/i);
    expect(o.responseText).toMatch(/white[- ]?label/i);
    expect(o.responseText).not.toMatch(/deploy in under 10 minutes/i);
  });
});

describe('brain1053 fashion price-match + click-and-collect', () => {
  const MSG = 'price match karte hain kya agar doosri jagah sasta mile, aur click and collect store se pickup ho sakta hai kya?';
  it('exact: price match + click-and-collect both named', async () => {
    const o = await ask(MSG, FASHION, FASHION_P);
    console.log('FASHION COLLECT =>', o.responseText);
    expect(o.responseText).toMatch(/price match[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/(click and collect|store pickup)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: price match + click-and-collect quoted', async () => {
    const o = await ask(MSG, FASHION_LISTED, FASHION_P);
    console.log('FASHION COLLECT LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/price match/i);
    expect(o.responseText).toMatch(/click and collect|store pickup/i);
    expect(o.responseText).not.toMatch(/(price match|click and collect|store pickup)[^.]*listed nahi/i);
  });
  it('variant reversed english: click-and-collect + price match both named', async () => {
    const o = await ask('can I use click and collect store pickup, and do you price match if it is cheaper elsewhere?', FASHION, FASHION_P);
    console.log('FASHION COLLECT EN =>', o.responseText);
    expect(o.responseText).toMatch(/click and collect|store pickup/i);
    expect(o.responseText).toMatch(/price match/i);
  });
});

describe('brain1053 elec extended-warranty + recycling', () => {
  const MSG = 'extended warranty milti hai kya products par, aur purana device recycling ke liye wapas lete hain kya?';
  it('exact: extended distinguished from standard 2yr + recycling named, no returns dump', async () => {
    const o = await ask(MSG, ELEC, ELEC_P);
    console.log('ELEC RECYCLE =>', o.responseText);
    expect(o.responseText).toMatch(/extended warranty[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/recycl[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/returns are accepted within 30 days/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: extended warranty + recycling quoted', async () => {
    const o = await ask(MSG, ELEC_LISTED, ELEC_P);
    console.log('ELEC RECYCLE LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/extended warranty/i);
    expect(o.responseText).toMatch(/recycl/i);
    expect(o.responseText).not.toMatch(/(extended warranty|recycl\w*)[^.]*listed nahi/i);
  });
  it('variant reversed english: recycling + extended warranty both named', async () => {
    const o = await ask('do you take old devices back for recycling, and is extended warranty available on products?', ELEC, ELEC_P);
    console.log('ELEC RECYCLE EN =>', o.responseText);
    expect(o.responseText).toMatch(/recycl/i);
    expect(o.responseText).toMatch(/extended warranty/i);
    expect(o.responseText).not.toMatch(/returns are accepted/i);
  });
});

describe('brain1053 furn assembly + room measurement', () => {
  const MSG = 'furniture ki assembly service ghar par kar dete hain kya, aur pehle room measurement ke liye banda bhejte hain kya?';
  it('exact: assembly GBP49 quoted + room measurement named decline', async () => {
    const o = await ask(MSG, FURN, FURN_P);
    console.log('FURN MEASURE =>', o.responseText);
    expect(o.responseText).toMatch(/assembly/i);
    expect(o.responseText).toMatch(/49/);
    expect(o.responseText).toMatch(/(room measurement|measurement)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: assembly + room measurement quoted', async () => {
    const o = await ask(MSG, FURN_LISTED, FURN_P);
    console.log('FURN MEASURE LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/assembly/i);
    expect(o.responseText).toMatch(/room measurement/i);
    expect(o.responseText).not.toMatch(/(room measurement|measurement service)[^.]*listed nahi/i);
  });
  it('variant reversed english: room measurement + assembly both named', async () => {
    const o = await ask('do you send someone for room measurement first, and do you offer a furniture assembly service at home?', FURN, FURN_P);
    console.log('FURN MEASURE EN =>', o.responseText);
    expect(o.responseText).toMatch(/room measurement|measurement/i);
    expect(o.responseText).toMatch(/assembly/i);
  });
});

describe('brain1053 dent sedation/nitrous + wheelchair access', () => {
  const MSG = 'sedation/nitrous gas wala ilaaj milta hai kya dar lagne walon ke liye, aur wheelchair access hai kya clinic mein?';
  it('exact: human sedation + wheelchair both named, NO pet template leak', async () => {
    const o = await ask(MSG, DENT, DENT_P);
    console.log('DENT SEDATION =>', o.responseText);
    expect(o.responseText).toMatch(/sedation[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/wheelchair[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(PET_LEAK);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: sedation + wheelchair quoted, no pet leak', async () => {
    const o = await ask(MSG, DENT_LISTED, DENT_P);
    console.log('DENT SEDATION LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/sedation/i);
    expect(o.responseText).toMatch(/wheelchair/i);
    expect(o.responseText).not.toMatch(/(sedation|wheelchair)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(PET_LEAK);
  });
  it('variant reversed english: wheelchair + sedation both named, no pet leak', async () => {
    const o = await ask('is there wheelchair access at the clinic, and do you offer sedation or nitrous gas for anxious patients?', DENT, DENT_P);
    console.log('DENT SEDATION EN =>', o.responseText);
    expect(o.responseText).toMatch(/wheelchair/i);
    expect(o.responseText).toMatch(/sedation/i);
    expect(o.responseText).not.toMatch(PET_LEAK);
  });
});

describe('brain1053 cons NDA + case studies/references', () => {
  const MSG = 'kaam shuru karne se pehle NDA sign karte hain kya, aur purane clients ke case studies ya references mil sakte hain kya?';
  it('exact: NDA + case studies/references both named', async () => {
    const o = await ask(MSG, CONS, CONS_P);
    console.log('CONS NDA =>', o.responseText);
    expect(o.responseText).toMatch(/NDA[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/(case stud\w*|references?)[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: NDA + case studies quoted', async () => {
    const o = await ask(MSG, CONS_LISTED, CONS_P);
    console.log('CONS NDA LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/NDA/i);
    expect(o.responseText).toMatch(/case stud\w*|references?/i);
    expect(o.responseText).not.toMatch(/(NDA|case stud\w*|references?)[^.]*listed nahi/i);
  });
  it('variant reversed english: references + NDA both named', async () => {
    const o = await ask('can we see case studies or references from past clients, and do you sign an NDA before starting work?', CONS, CONS_P);
    console.log('CONS NDA EN =>', o.responseText);
    expect(o.responseText).toMatch(/case stud\w*|references?/i);
    expect(o.responseText).toMatch(/NDA/i);
  });
});

describe('brain1053 wag gift wrap + gift message card', () => {
  const MSG = 'cooling vest gift wrap kar ke bhej sakte hain kya, aur saath gift message card bhi lag sakta hai kya?';
  it('exact: gift wrap + gift message both named, no direct-shipping substitute', async () => {
    const o = await ask(MSG, WAG, WAG_P);
    console.log('WAG GIFTMSG =>', o.responseText);
    expect(o.responseText).toMatch(/gift wrap\w*[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/gift message[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/seedha lene wale ke address|directly to the recipient/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: gift wrap + gift message quoted', async () => {
    const o = await ask(MSG, WAG_LISTED, WAG_P);
    console.log('WAG GIFTMSG LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/gift wrap/i);
    expect(o.responseText).toMatch(/gift message/i);
    expect(o.responseText).not.toMatch(/(gift wrap\w*|gift message)[^.]*listed nahi/i);
  });
  it('variant reversed english: gift message + gift wrap both named', async () => {
    const o = await ask('can a gift message card be added, and can the cooling vest be gift wrapped?', WAG, WAG_P);
    console.log('WAG GIFTMSG EN =>', o.responseText);
    expect(o.responseText).toMatch(/gift message/i);
    expect(o.responseText).toMatch(/gift wrap/i);
  });
});

describe('brain1053 fashion alteration/hemming + charges', () => {
  const MSG = 'kapron ki alteration/hemming service milti hai kya, aur us ki charges kitne hote hain?';
  it('exact: alteration/hemming + charge both named, no generic decline', async () => {
    const o = await ask(MSG, FASHION, FASHION_P);
    console.log('FASHION HEM =>', o.responseText);
    expect(o.responseText).toMatch(/(alteration|hemming)[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/(charge|charges)[^.]*listed nahi|listed nahi[^.]*(charge|charges)/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: alteration/hemming + EUR12 charge quoted', async () => {
    const o = await ask(MSG, FASHION_LISTED, FASHION_P);
    console.log('FASHION HEM LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/alteration|hemming/i);
    expect(o.responseText).toMatch(/12/);
    expect(o.responseText).not.toMatch(/(alteration|hemming)[^.]*listed nahi/i);
  });
  it('variant reversed english: hemming charges + alteration both named', async () => {
    const o = await ask('how much are the hemming charges, and do you offer an alteration service?', FASHION, FASHION_P);
    console.log('FASHION HEM EN =>', o.responseText);
    expect(o.responseText).toMatch(/hemming|alteration/i);
    expect(o.responseText).toMatch(/charge/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain1053 elec data transfer + screen protector fitting', () => {
  const MSG = 'naya phone lein to purane phone se data transfer kar dete hain kya, aur screen protector bhi laga dete hain kya?';
  it('exact: data transfer + screen protector both named, no privacy misroute/garble', async () => {
    const o = await ask(MSG, ELEC, ELEC_P);
    console.log('ELEC TRANSFER =>', o.responseText);
    expect(o.responseText).toMatch(/data transfer[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/screen protector[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(/personal data bechna|data bechna ya share|privacy tafseel/i);
    expect(o.responseText).not.toMatch(/naya phone lein purane[^.]*listed nahi/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: data transfer + screen protector quoted', async () => {
    const o = await ask(MSG, ELEC_LISTED, ELEC_P);
    console.log('ELEC TRANSFER LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/data transfer/i);
    expect(o.responseText).toMatch(/screen protector/i);
    expect(o.responseText).not.toMatch(/(data transfer|screen protector)[^.]*listed nahi/i);
  });
  it('variant reversed english: screen protector + data transfer both named', async () => {
    const o = await ask('can you fit a screen protector, and can you transfer data from my old phone to a new phone?', ELEC, ELEC_P);
    console.log('ELEC TRANSFER EN =>', o.responseText);
    expect(o.responseText).toMatch(/screen protector/i);
    expect(o.responseText).toMatch(/data transfer|transfer data/i);
    expect(o.responseText).not.toMatch(/sell personal data|privacy/i);
  });
});

describe('brain1053 guards already PASS live — pin them', () => {
  it('rest dog-friendly + high chair both named', async () => {
    const o = await ask('dog ko saath la sakte hain kya restaurant mein, aur bachon ke liye high chair milta hai kya?', REST, REST_P);
    console.log('GUARD REST DOG =>', o.responseText);
    expect(o.responseText).toMatch(/high chair[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/(pet|dog)[^.]*listed nahi/i);
  });
  it('home GDPR + data delete both named, delete quoted from KB', async () => {
    const o = await ask('BurFlow GDPR compliant hai kya, aur customer ka data delete karwana ho to kitne din mein delete hota hai?', HOME, HOME_P);
    console.log('GUARD HOME GDPR =>', o.responseText);
    expect(o.responseText).toMatch(/GDPR[^.]*listed nahi/i);
    expect(o.responseText).toMatch(/delete/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('home GDPR listed variant quoted', async () => {
    const o = await ask('BurFlow GDPR compliant hai kya, aur customer ka data delete karwana ho to kitne din mein delete hota hai?', HOME_LISTED, HOME_P);
    console.log('GUARD HOME GDPR LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/GDPR/i);
    expect(o.responseText).toMatch(/delete|deletion/i);
  });
});

describe('brain1053 guards: pet template / whatsapp number / clothing size', () => {
  it('pet template stripped on a human consultant ask too (not dent only)', () => {
    const out = repair(
      'kaam shuru karne se pehle NDA sign karte hain kya, aur purane clients ke case studies ya references mil sakte hain kya?',
      'Anxious / aggressive dog, muzzle aur sedation yahan listed nahi hai, is liye main is ka wada nahi kar sakta. NDA sign karna yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
      CONS);
    console.log('GUARD PET CONS =>', out);
    expect(out).not.toMatch(PET_LEAK);
    expect(out).toMatch(/NDA[^.]*listed nahi/i);
    expect(out).toMatch(/(case stud\w*|references?)[^.]*listed nahi/i);
  });
  it('genuine pet sedation ask keeps its pet path (no strip)', () => {
    const out = repair(
      'mere dog ki grooming ke liye sedation milta hai kya, aur muzzle lagana padta hai kya?',
      'Anxious / aggressive dog, muzzle aur sedation yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
      WAG);
    console.log('GUARD PET GENUINE =>', out);
    expect(out).toMatch(/dog|muzzle/i);
  });
  it('whatsapp NUMBER ask is contact, not channel facet', async () => {
    const o = await ask('aap ka WhatsApp number kya hai, aur email address bhi bata dein?', HOME, HOME_P);
    console.log('GUARD WA NUMBER =>', o.responseText);
    expect(o.responseText).not.toMatch(/whatsapp par agent|whatsapp channel[^.]*listed nahi/i);
  });
  it('clothing chest measurement is size, not room measurement', async () => {
    const o = await ask('meri chest measurement 100cm hai, konsa size loon, aur delivery kitne din mein hogi?', FASHION, FASHION_P);
    console.log('GUARD CHEST =>', o.responseText);
    expect(o.responseText).not.toMatch(/room measurement/i);
  });
});

describe('brain1053 live reply shapes repaired at final verifier', () => {
  it('home setup-time dump stripped, WhatsApp completed beside white-label', () => {
    const out = repair(
      'BurFlow widget apni branding/white-label ke saath lag sakta hai kya, aur WhatsApp par bhi agent chal sakta hai kya?',
      'White label (widget se product ka naam hatana) yahan listed nahi hai, is liye main naam hatane ka wada nahi kar sakta. Jo branding listed hai woh ye hai: Widget customisation: customize widget colours, logo, wording and positioning from the dashboard, and pick a brand colour with presets, hex or the RGB mixer in Widget settings. Team se confirm kar dein. Ji haan — listed ye hai: Setup time: most teams deploy in under 10 minutes — create a workspace, scan your website or add your documents, customize the widget, and paste the embed script on your site.',
      HOME);
    console.log('LIVE HOME WHATSAPP =>', out);
    expect(out).toMatch(/white[- ]?label[^.]*listed nahi/i);
    expect(out).toMatch(/whatsapp[^.]*listed nahi/i);
    expect(out).not.toMatch(/setup time|deploy in under 10 minutes/i);
  });
  it('fashion price-match-only completed with click-and-collect', () => {
    const out = repair(
      'price match karte hain kya agar doosri jagah sasta mile, aur click and collect store se pickup ho sakta hai kya?',
      'Price match yahan listed nahi hai, is liye main dusri jagah ki price match karne ka wada nahi kar sakta. Team se confirm kar dein — main team se connect kar dunga.',
      FASHION);
    console.log('LIVE FASHION COLLECT =>', out);
    expect(out).toMatch(/price match[^.]*listed nahi/i);
    expect(out).toMatch(/(click and collect|store pickup)[^.]*listed nahi/i);
  });
  it('elec standard-warranty + returns dump repaired to extended + recycling declines', () => {
    const out = repair(
      'extended warranty milti hai kya products par, aur purana device recycling ke liye wapas lete hain kya?',
      'Warranty ke baray mein yahan ye listed hai: All electronics include a 2-year warranty covering manufacturing defects. Exchange/return ke baray mein listed ye hai: Returns are accepted within 30 days of delivery for a full refund.',
      ELEC);
    console.log('LIVE ELEC RECYCLE =>', out);
    expect(out).toMatch(/extended warranty[^.]*listed nahi/i);
    expect(out).toMatch(/recycl[^.]*listed nahi/i);
    expect(out).not.toMatch(/returns are accepted within 30 days/i);
  });
  it('furn assembly-only completed with room measurement', () => {
    const out = repair(
      'furniture ki assembly service ghar par kar dete hain kya, aur pehle room measurement ke liye banda bhejte hain kya?',
      'Optional assembly service costs GBP 49 per item, booked at checkout. Team se confirm karwa dun?',
      FURN);
    console.log('LIVE FURN MEASURE =>', out);
    expect(out).toMatch(/assembly/i);
    expect(out).toMatch(/(room measurement|measurement)[^.]*listed nahi/i);
  });
  it('dent pet template stripped, sedation + wheelchair completed', () => {
    const out = repair(
      'sedation/nitrous gas wala ilaaj milta hai kya dar lagne walon ke liye, aur wheelchair access hai kya clinic mein?',
      'Anxious / aggressive dog, muzzle aur sedation yahan listed nahi hai, is liye main is ka wada ya andaza nahi kar sakta. Exact tafseel team confirm kar degi — main team se connect kar dunga.',
      DENT);
    console.log('LIVE DENT SEDATION =>', out);
    expect(out).toMatch(/sedation[^.]*listed nahi/i);
    expect(out).toMatch(/wheelchair[^.]*listed nahi/i);
    expect(out).not.toMatch(PET_LEAK);
  });
  it('cons NDA-only completed with case studies/references', () => {
    const out = repair(
      'kaam shuru karne se pehle NDA sign karte hain kya, aur purane clients ke case studies ya references mil sakte hain kya?',
      'NDA sign karna yahan listed nahi hai, is liye main is ka wada nahi kar sakta — team confirm kar degi.',
      CONS);
    console.log('LIVE CONS NDA =>', out);
    expect(out).toMatch(/NDA[^.]*listed nahi/i);
    expect(out).toMatch(/(case stud\w*|references?)[^.]*listed nahi/i);
  });
  it('wag gift-wrap-only + direct-shipping substitute completed with gift message', () => {
    const out = repair(
      'cooling vest gift wrap kar ke bhej sakte hain kya, aur saath gift message card bhi lag sakta hai kya?',
      'Shop the Cooling Vest ke liye gift wrapping yahan listed nahi hai, is liye main is ka wada nahi kar sakta — free ya paid, dono listed nahi. Gift seedha lene wale ke address par bhejna listed tareeqa hai — shipping Australia ke delivery addresses ke liye listed hai.',
      WAG);
    console.log('LIVE WAG GIFTMSG =>', out);
    expect(out).toMatch(/gift wrap\w*[^.]*listed nahi/i);
    expect(out).toMatch(/gift message[^.]*listed nahi/i);
    expect(out).not.toMatch(/seedha lene wale ke address/i);
  });
  it('fashion generic decline repaired to alteration/hemming + charges', () => {
    const out = repair(
      'kapron ki alteration/hemming service milti hai kya, aur us ki charges kitne hote hain?',
      'Ye tafseel mere paas yahan listed nahi hai, is liye main andaza nahi lagaunga. Prices, products ya policies ke baray mein poochein — ya main aap ko team se connect kar dunga.',
      FASHION);
    console.log('LIVE FASHION HEM =>', out);
    expect(out).toMatch(/(alteration|hemming)[^.]*listed nahi/i);
    expect(out).toMatch(/charge/i);
    expect(out).not.toMatch(CANNED);
  });
  it('elec privacy misroute + garble repaired to data transfer + screen protector', () => {
    const out = repair(
      'naya phone lein to purane phone se data transfer kar dete hain kya, aur screen protector bhi laga dete hain kya?',
      'Personal data bechna ya share karna — ye yahan listed nahi hai, is liye main is par koi dawa invent nahi karunga. Exact privacy tafseel team confirm kar degi — chahein to main aap ko team se connect kar dun? naya phone lein purane yahan listed nahi hai, is liye main is ka wada nahi kar sakta.',
      ELEC);
    console.log('LIVE ELEC TRANSFER =>', out);
    expect(out).toMatch(/data transfer[^.]*listed nahi/i);
    expect(out).toMatch(/screen protector[^.]*listed nahi/i);
    expect(out).not.toMatch(/personal data bechna|privacy tafseel/i);
    expect(out).not.toMatch(/naya phone lein purane[^.]*listed nahi/i);
  });
});
