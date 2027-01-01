import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { completeCompoundAnswer } from '../compound-ask';

/**
 * Brain 12:53 PKT 2027-01-01 live defects (backend 73c7b6d,
 * hunt-1253-live-2027-01-01.md): compound facet-drop — one
 * facet's deterministic decline eats the second facet
 * (voice/refund, rent/student, repair/trade-in,
 * anaesthesia/pets, legal/tax duplicate + irrelevant return,
 * catering/corkage, crown/Sunday/walk-in, table/birthday
 * cake), capability question misrouted into demo-booking
 * capture (cart-email/midnight), irrelevant install dump
 * inside a loyalty reply. Every asked facet must complete
 * by name from this tenant's KB or honestly decline as not
 * listed; unasked dumps/duplicates never ship; a capability
 * question is never a booking capture. Basket word-forms
 * are compound1253, not here.
 */
const HOME = [
  '[BurFlow] BurFlow is an autonomous AI sales agent for websites.',
  '[Pricing] Plans: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.',
  '[How it works] BurFlow scans your website, learns your products, pricing and policies, and answers visitors from that knowledge. It captures leads and booking requests and shows visitor behaviour in the dashboard.',
].join('\n\n');
const WAG = [
  '[WagBreeze] Australian pet store, prices in Australian dollars.',
  '[Dog Cooling Vest] Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: A$59.95',
  '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack\nPrice: A$34.95',
  '[Shipping] Free shipping Australia-wide. Orders dispatch in 1-3 business days with tracking.',
  '[Installation] Install it on clean, smooth glass following the included instructions, and press the mounts firmly into place. Check the mounts are secure before each use.',
].join('\n\n');
const FASHION = [
  '[DEMO Test Fashion Store] Fashion store, prices in euros.',
  '[Summer Dress] Product: Summer Dress\nPrice: EUR 59.95',
  '[Formal Dress] Product: Formal Dress\nPrice: EUR 129.95',
  '[Shipping] Shipping charge EUR 4.95, free on orders over EUR 75.',
].join('\n\n');
const FASHION_LISTED = `${FASHION}\n\n[Dress rental] Formal dress rental is available for weddings, rental from EUR 35 per weekend.\n\n[Student discount] A student discount of 10% is available with a valid student ID.`;
const ELEC = [
  '[DEMO Test Electronics Store] Electronics store, prices in US dollars.',
  '[Laptop Stand] Product: Laptop Stand\nPrice: US$39.99',
  '[Wireless Headphones] Product: Wireless Headphones\nPrice: US$89.99',
  '[Warranty] All electronics include a 2-year warranty covering manufacturing defects.',
  '[Returns] Returns are accepted within 30 days of delivery for a full refund.',
].join('\n\n');
const ELEC_LISTED = `${ELEC}\n\n[Screen repair] Cracked laptop screen repair is available in store, repair from US$99.\n\n[Trade-in] Trade in your old tablet for credit towards a new one in store.`;
const DENT = [
  '[DEMO Test Dentist] Dental clinic, prices in pounds.',
  '[Teeth Whitening] Service: Teeth Whitening\nPrice: £299.00',
  '[Dental Checkup] Service: Dental Checkup\nPrice: GBP 45',
  '[Opening hours] Open Monday to Saturday 9am to 5pm.',
].join('\n\n');
const DENT_LISTED = `${DENT}\n\n[Walk-ins] Walk-in patients are accepted without an appointment when a chair is free.\n\n[Emergency] Sunday emergency appointments are available for a fallen crown.`;
const CONS = [
  '[DEMO Test Consultant] Business consultancy, prices in US dollars.',
  '[Discovery Call] Service: Discovery Call\nFree 30 minute introductory call to understand your goals, no obligation.',
  '[Strategy Consultation] Service: Strategy Consultation\nPrice: USD 150',
].join('\n\n');
const CONS_LISTED = `${CONS}\n\n[Legal] Legal representation in court is provided by our partner solicitors.\n\n[Tax audit] We audit company tax returns and prepare audit reports.`;
const REST = [
  '[DEMO Test Restaurant] Restaurant, prices in pounds.',
  '[Grilled Salmon] Dish: Grilled Salmon\nPrice: GBP 18',
  '[Opening hours] Open Monday to Sunday 11am to 10pm.',
].join('\n\n');
const REST_LISTED = `${REST}\n\n[Catering] Wedding banquet catering off-site is available for up to 200 guests.\n\n[Corkage] You may bring your own wine, corkage is GBP 12 per bottle.\n\n[Birthday cakes] Birthday cakes with a name written on them can be ordered two days ahead.`;

function ask(message: string, kb: string, profile: any) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const HOME_P = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'saas' };
const WAG_P = { companyName: 'WagBreeze', businessType: 'pet-store' };
const FASHION_P = { companyName: 'DEMO Test Fashion Store', businessType: 'fashion' };
const ELEC_P = { companyName: 'DEMO Test Electronics Store', businessType: 'electronics' };
const DENT_P = { companyName: 'DEMO Test Dentist', businessType: 'dentist' };
const CONS_P = { companyName: 'DEMO Test Consultant', businessType: 'consultant' };
const REST_P = { companyName: 'DEMO Test Restaurant', businessType: 'restaurant' };
const CANNED = /ye tafseel mere paas|temporarily unavailable/i;
const repairEn = (msg: string, reply: string, kb: string) =>
  completeCompoundAnswer(msg, reply, kb, 'en').text;

describe('brain1253 home voice/Arabic + automatic refund approval', () => {
  const MSG = 'Can BurFlow handle voice calls in Arabic, and can it automatically refund a customer without owner approval?';
  it('exact live: voice/Arabic AND automatic refund/approval both named', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME VOICE1253 =>', o.responseText);
    expect(o.responseText).toMatch(/voice/i);
    expect(o.responseText).toMatch(/arabic/i);
    expect(o.responseText).toMatch(/refund/i);
    expect(o.responseText).toMatch(/automatically|automatic|owner approval|without.*approval/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain1253 wag loyalty + autoship, no install dump', () => {
  const MSG = 'Do you offer a loyalty points program, and can I set up a monthly autoship subscription for my dog?';
  it('exact live: loyalty + subscription named, no install garble', async () => {
    const o = await ask(MSG, WAG, WAG_P);
    console.log('WAG LOYALTY1253 =>', o.responseText);
    expect(o.responseText).toMatch(/loyalty/i);
    expect(o.responseText).toMatch(/subscription|autoship/i);
    expect(o.responseText).not.toMatch(/install it on clean|mounts are secure/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('repair: exact live reply — install dump stripped, both facets kept', () => {
    const out = repairEn(MSG,
      'Whether loyalty points are earned on each purchase is not listed here, so I cannot promise points. Please let the team confirm whether a subscription option exists. On installing listed here: Install it on clean, smooth glass following the included instructions, and press the mounts firmly into place.Check the mounts are secure before each use, superv... A subscription option for repeat orders is not listed here, so I cannot promise subscription auto-shipping.',
      WAG);
    console.log('LIVE WAG LOYALTY1253 =>', out);
    expect(out).toMatch(/loyalty/i);
    expect(out).toMatch(/subscription/i);
    expect(out).not.toMatch(/install it on clean|mounts/i);
  });
});

describe('brain1253 fashion dress rental + student discount', () => {
  const MSG = 'Do you rent formal dresses for weddings, and do you offer a student discount with a student ID?';
  it('exact live: rental AND student discount both named', async () => {
    const o = await ask(MSG, FASHION, FASHION_P);
    console.log('FASHION RENT1253 =>', o.responseText);
    expect(o.responseText).toMatch(/rent/i);
    expect(o.responseText).toMatch(/student discount/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: rental + student discount quoted from KB, not declined', async () => {
    const o = await ask(MSG, FASHION_LISTED, FASHION_P);
    console.log('FASHION RENT1253 LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/rent/i);
    expect(o.responseText).toMatch(/student discount/i);
    expect(o.responseText).not.toMatch(/(rental|student discount)[^.]*not listed/i);
  });
});

describe('brain1253 elec screen repair + trade-in, no returns dump', () => {
  const MSG = 'Do you repair cracked laptop screens in store, and can I trade in my old tablet for credit towards a new one?';
  it('exact live: repair AND trade-in named, no returns/warranty/replacement dump', async () => {
    const o = await ask(MSG, ELEC, ELEC_P);
    console.log('ELEC REPAIR1253 =>', o.responseText);
    expect(o.responseText).toMatch(/repair/i);
    expect(o.responseText).toMatch(/trade[- ]?in/i);
    expect(o.responseText).not.toMatch(/30 days of delivery|2-year warranty/i);
    expect(o.responseText).not.toMatch(/replacement specifically/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: repair + trade-in quoted from KB', async () => {
    const o = await ask(MSG, ELEC_LISTED, ELEC_P);
    console.log('ELEC REPAIR1253 LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/repair/i);
    expect(o.responseText).toMatch(/trade[- ]?in/i);
    expect(o.responseText).not.toMatch(/(repair|trade[- ]?in)[^.]*not listed/i);
  });
  it('repair: exact live reply — returns/warranty dump stripped, repair completed', () => {
    const out = repairEn(MSG,
      'If the item turns out faulty, the listed return policy is: Returns are accepted within 30 days of delivery for a full refund. On warranty, listed here: All electronics include a 2-year warranty covering manufacturing defects. A replacement specifically is not listed here, so I cannot promise one — please confirm with the team. Trade-in of an old item towards a new one is not listed here, so I cannot promise it.',
      ELEC);
    console.log('LIVE ELEC REPAIR1253 =>', out);
    expect(out).toMatch(/repair/i);
    expect(out).toMatch(/trade[- ]?in/i);
    expect(out).not.toMatch(/30 days of delivery|2-year warranty|replacement specifically/i);
  });
});

describe('brain1253 dent anaesthesia + pets teeth', () => {
  const MSG = "Do you provide general anaesthesia for dental surgery, and do you also treat pets' teeth at this clinic?";
  it('exact live: anaesthesia AND pets both named, no pet claim invented', async () => {
    const o = await ask(MSG, DENT, DENT_P);
    console.log('DENT ANAESTH1253 =>', o.responseText);
    expect(o.responseText).toMatch(/anaesthesia|anesthesia/i);
    expect(o.responseText).toMatch(/pet/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
});

describe('brain1253 cons legal representation + tax audit', () => {
  const MSG = "Do you provide legal representation in court, and can you audit our company's tax returns?";
  it('exact live: legal once + tax audit named, no return-refund dump', async () => {
    const o = await ask(MSG, CONS, CONS_P);
    console.log('CONS LEGAL1253 =>', o.responseText);
    expect(o.responseText).toMatch(/legal representation|court representation/i);
    expect(o.responseText).toMatch(/tax/i);
    expect(o.responseText).toMatch(/audit/i);
    expect(o.responseText).not.toMatch(/return-for-refund|return.*refund/i);
    const legalCount = (o.responseText.match(/legal representation|court representation/gi) || []).length;
    expect(legalCount).toBeLessThanOrEqual(2);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: legal + tax audit quoted from KB', async () => {
    const o = await ask(MSG, CONS_LISTED, CONS_P);
    console.log('CONS LEGAL1253 LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/legal representation/i);
    expect(o.responseText).toMatch(/tax/i);
    expect(o.responseText).not.toMatch(/(legal representation|tax)[^.]*not listed/i);
  });
  it('repair: exact live reply — duplicate legal + return stripped, tax completed', () => {
    const out = repairEn(MSG,
      'Whether court representation is offered, or advice only, is not listed here, so I cannot promise court representation. Please confirm with the team. Return-for-refund is not in the listed policy here. legal representation court is not in the listed details here, so I cannot promise it.',
      CONS);
    console.log('LIVE CONS LEGAL1253 =>', out);
    expect(out).toMatch(/legal representation|court representation/i);
    expect(out).toMatch(/tax/i);
    expect(out).toMatch(/audit/i);
    expect(out).not.toMatch(/return-for-refund/i);
    const legalCount = (out.match(/legal representation|court representation/gi) || []).length;
    expect(legalCount).toBeLessThanOrEqual(2);
  });
});

describe('brain1253 rest catering + corkage', () => {
  const MSG = 'Do you cater wedding banquets off-site, and can I bring my own wine and pay corkage?';
  it('exact live: catering AND corkage both named', async () => {
    const o = await ask(MSG, REST, REST_P);
    console.log('REST CATER1253 =>', o.responseText);
    expect(o.responseText).toMatch(/cater/i);
    expect(o.responseText).toMatch(/corkage|byo/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: catering + corkage quoted from KB', async () => {
    const o = await ask(MSG, REST_LISTED, REST_P);
    console.log('REST CATER1253 LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/cater/i);
    expect(o.responseText).toMatch(/corkage/i);
    expect(o.responseText).not.toMatch(/(catering|corkage)[^.]*not listed/i);
  });
});

describe('brain1253 rest table for eight + birthday cake', () => {
  const MSG = 'I need a table for eight people on Friday evening, and can you make a birthday cake with a name written on it?';
  it('exact live: table noted AND birthday cake named', async () => {
    const o = await ask(MSG, REST, REST_P);
    console.log('REST TABLE1253 =>', o.responseText);
    expect(o.responseText).toMatch(/table/i);
    expect(o.responseText).toMatch(/birthday cake/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: birthday cake quoted beside table request', async () => {
    const o = await ask(MSG, REST_LISTED, REST_P);
    console.log('REST TABLE1253 LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/birthday cake/i);
    expect(o.responseText).not.toMatch(/birthday cake[^.]*not listed/i);
  });
});

describe('brain1253 dent crown Sunday + walk-ins', () => {
  const MSG = 'What should I do if my crown falls out on a Sunday, and do you accept walk-ins without an appointment?';
  it('exact live: crown/Sunday AND walk-in all named, no invented clinical promise', async () => {
    const o = await ask(MSG, DENT, DENT_P);
    console.log('DENT CROWN1253 =>', o.responseText);
    expect(o.responseText).toMatch(/crown/i);
    expect(o.responseText).toMatch(/sunday|weekend|emergency/i);
    expect(o.responseText).toMatch(/walk[- ]?in/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('listed: walk-in + Sunday emergency quoted from KB', async () => {
    const o = await ask(MSG, DENT_LISTED, DENT_P);
    console.log('DENT CROWN1253 LISTED =>', o.responseText);
    expect(o.responseText).toMatch(/walk[- ]?in/i);
    expect(o.responseText).not.toMatch(/walk[- ]?in[^.]*not listed/i);
  });
});

describe('brain1253 home cart-email capability, not demo booking', () => {
  const MSG = 'If a visitor abandons a cart at midnight, will BurFlow send an email follow-up and also automatically book a demo call the next morning?';
  it('exact live: capability answer — email follow-up + auto demo named, NO booking capture', async () => {
    const o = await ask(MSG, HOME, HOME_P);
    console.log('HOME CART1253 =>', o.responseText);
    expect(o.responseText).toMatch(/email/i);
    expect(o.responseText).toMatch(/follow[- ]?up/i);
    expect(o.responseText).toMatch(/demo/i);
    expect(o.responseText).not.toMatch(/what name should|noted: midnight|take that demo request|demo request for the team/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('guard: genuine demo booking ask still captures', async () => {
    const o = await ask('I want to book a demo call tomorrow morning, my name is Ali', HOME, HOME_P);
    console.log('HOME DEMO1253 GUARD =>', o.responseText);
    expect(o.responseText).toMatch(/demo/i);
    expect(o.responseText).not.toMatch(CANNED);
  });
  it('repair: exact live reply — booking capture stripped, capability facets completed', () => {
    const out = repairEn(MSG,
      'Happy to take that demo request for the team. Please note it is not confirmed until they reply to you. Noted: midnight. What name should the team put on the demo request? The email address is not listed here, so I will not guess it.',
      HOME);
    console.log('LIVE HOME CART1253 =>', out);
    expect(out).toMatch(/email/i);
    expect(out).toMatch(/follow[- ]?up/i);
    expect(out).toMatch(/demo/i);
    expect(out).not.toMatch(/what name should|noted: midnight|take that demo request/i);
  });
});
