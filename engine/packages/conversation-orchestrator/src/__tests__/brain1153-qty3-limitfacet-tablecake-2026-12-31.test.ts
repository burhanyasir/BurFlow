import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain1153 (11:53 PKT 2026-12-31 live probe, backend aa53923):
 * 1. WAG "mujhe 3 car hammocks chahiye, total price aur buy link
 *    do" -> no total, no link, asked form/size + contact. Qty>=3
 *    of ONE product must total qty x listed unit price (pack-
 *    optimised where packs exist) + buy link.
 * 2. HOME "free plan mein kitni conversations milti hain aur
 *    limit khatam ho jaye tu kya hoga?" -> 100 exact, limit-
 *    exceeded facet dropped. Both facets from listed KB only;
 *    unlisted overage behaviour = honest decline for that facet.
 * 3. REST "8 logo ke liye table book karna hai kal raat, aur
 *    apna birthday cake la sakte hain kya?" -> booking started,
 *    cake facet dropped, party size/time not echoed. Booking
 *    flow must answer/decline side facet honestly while
 *    continuing capture, echoing party size + requested time.
 */
const WAG = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: M / 2-Pack | Price: AUD 99.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[Dog Car Hammock & Waterproof Seat Cover] Product: Dog Car Hammock & Waterproof Seat Cover\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-car-hammock',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 69.95\nVariant: Default | Price: AUD 69.95\nURL: https://wagbreeze.store/products/cat-window-hammock',
  '[Shipping policy] Shipping is free within Australia. Orders dispatched within 1-3 business days.',
].join('\n\n');
const WAG_P: any = { companyName: 'WagBreeze Australia', businessType: 'pet', industry: 'E-commerce' };

const HOME = [
  '[Pricing] Plans: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.',
  'Conversations per month: Free plan 100 conversations/month, Starter plan 3,000 conversations/month, Pro plan 10,000 conversations/month, Advanced plan 25,000 conversations/month.',
  '[Trial] Trial: there is no trial and no paid trial period — a new account starts on the Free plan at $0/month, and paid plans begin with an activation request, not a free trial.',
].join('\n');
const HOME_P: any = { companyName: 'BurFlow', businessType: 'saas', industry: 'Software' };

const REST = [
  '[Menu] Grilled salmon GBP 24. Mushroom risotto GBP 16.',
  '[Hours] Open daily 11am to 11pm. Kitchen closes 10pm.',
].join('\n');
const REST_P: any = { companyName: 'Demo Restaurant', businessType: 'restaurant', industry: 'Restaurant' };

function ask(message: string, kb: string, profile: any) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: profile,
  } as any) as Promise<any>;
}

describe('brain1153 qty>=3 single product multi-buy', () => {
  it('exact live: 3 car hammocks = 3 x 79.95 = 239.85 + link', async () => {
    const out = await ask('mujhe 3 car hammocks chahiye, total price aur buy link do', WAG, WAG_P);
    console.log('3 HAMMOCKS =>', out.responseText);
    expect(out.responseText).toContain('A$239.85');
    expect(out.responseText).toContain('https://wagbreeze.store/products/dog-car-hammock');
    expect(out.responseText).not.toMatch(/konsa form\/option|apna naam aur contact/i);
    // Hammock lists no size variants: no pet-weight size check.
    expect(out.responseText).not.toMatch(/pet ka weight/i);
  });
  it('unseen qty 5 cat hammocks = 5 x 69.95 = 349.75 + link', async () => {
    const out = await ask('mujhe 5 cat hammocks chahiye, total aur buy link do', WAG, WAG_P);
    console.log('5 CAT HAMMOCKS =>', out.responseText);
    expect(out.responseText).toContain('A$349.75');
    expect(out.responseText).toContain('https://wagbreeze.store/products/cat-window-hammock');
  });
  it('unseen qty 3 vests pack-optimised = 2-pack 99.95 + single 59.95 = 159.90', async () => {
    const out = await ask('mujhe 3 cooling vests chahiye, total price aur buy link do', WAG, WAG_P);
    console.log('3 VESTS =>', out.responseText);
    expect(out.responseText).toContain('A$159.90');
    expect(out.responseText).toContain('https://wagbreeze.store/products/dog-cooling-vest');
  });
  it('unseen EN qty 4 car hammocks = 319.80', async () => {
    const out = await ask('I want 4 dog car hammocks, what is the total and the buy link?', WAG, WAG_P);
    console.log('EN 4 HAMMOCKS =>', out.responseText);
    expect(out.responseText).toContain('A$319.80');
    expect(out.responseText).toContain('https://wagbreeze.store/products/dog-car-hammock');
  });
  it('guard: qty of unlisted product never invents total', async () => {
    const out = await ask('mujhe 3 aquariums chahiye, total price aur buy link do', WAG, WAG_P);
    console.log('3 AQUARIUMS =>', out.responseText);
    expect(out.responseText).not.toMatch(/total A\$|aquarium[^.]*https?:\/\//i);
  });
});

describe('brain1153 free plan limit-exceeded facet', () => {
  it('exact live: 100 conversations + honest limit facet', async () => {
    const out = await ask('free plan mein kitni conversations milti hain aur limit khatam ho jaye tu kya hoga?', HOME, HOME_P);
    console.log('FREE LIMIT =>', out.responseText);
    expect(out.responseText).toContain('100');
    expect(out.responseText).toMatch(/limit/i);
    // overage behaviour is NOT in KB: honest decline, no invented stop/charge
    expect(out.responseText).toMatch(/listed nahi|not listed|confirm/i);
    expect(out.responseText).not.toMatch(/band ho jaye|ruk jaye|extra charge|auto.?upgrade|charge lage/i);
  });
  it('unseen EN: starter limit exceeded facet', async () => {
    const out = await ask('How many conversations does the Starter plan include, and what happens when I hit the limit?', HOME, HOME_P);
    console.log('EN STARTER LIMIT =>', out.responseText);
    expect(out.responseText).toContain('3,000');
    expect(out.responseText).toMatch(/limit/i);
    expect(out.responseText).toMatch(/not listed|listed nahi|confirm/i);
  });
  it('unseen: listed overage behaviour is quoted, not declined', async () => {
    const kb = HOME + '\n[Limits] When a plan conversation limit is reached, the widget pauses until the next month or an upgrade.';
    const out = await ask('free plan mein kitni conversations milti hain aur limit khatam ho jaye tu kya hoga?', kb, HOME_P);
    console.log('FREE LIMIT LISTED =>', out.responseText);
    expect(out.responseText).toContain('100');
    expect(out.responseText).toMatch(/pauses|upgrade/i);
  });
  it('guard: plain conversations ask still answers count', async () => {
    const out = await ask('free plan mein kitni conversations milti hain?', HOME, HOME_P);
    console.log('FREE CONV ONLY =>', out.responseText);
    expect(out.responseText).toContain('100');
  });
});

describe('brain1153 restaurant table booking compound', () => {
  it('exact live: party 8 + kal raat echoed, cake facet declined honestly, capture continues', async () => {
    const out = await ask('8 logo ke liye table book karna hai kal raat, aur apna birthday cake la sakte hain kya?', REST, REST_P);
    console.log('TABLE 8 CAKE =>', out.responseText);
    expect(out.responseText).toMatch(/\b8\b/);
    expect(out.responseText).toMatch(/kal raat|tomorrow/i);
    expect(out.responseText).toMatch(/cake/i);
    expect(out.responseText).toMatch(/listed nahi|not listed|confirm/i);
    expect(out.responseText).toMatch(/naam|name/i);
    expect(out.responseText).not.toMatch(/confirm ho gayi hai|is confirmed|booking confirmed/i);
  });
  it('unseen EN: table for 6 Friday evening + outside food facet', async () => {
    const out = await ask('I want to book a table for 6 people on Friday evening, and can we bring our own wine?', REST, REST_P);
    console.log('EN TABLE 6 WINE =>', out.responseText);
    expect(out.responseText).toMatch(/\b6\b/);
    expect(out.responseText).toMatch(/friday/i);
    expect(out.responseText).toMatch(/wine/i);
    expect(out.responseText).toMatch(/not listed|listed nahi|confirm/i);
  });
  it('unseen: listed cake policy quoted beside booking', async () => {
    const kb = REST + '\n[Policy] Guests may bring a birthday cake; a GBP 5 cakeage fee applies.';
    const out = await ask('8 logo ke liye table book karna hai kal raat, aur apna birthday cake la sakte hain kya?', kb, REST_P);
    console.log('TABLE CAKE LISTED =>', out.responseText);
    expect(out.responseText).toMatch(/cake/i);
    expect(out.responseText).toMatch(/5/);
    expect(out.responseText).toMatch(/\b8\b/);
  });
  it('guard: plain table booking still starts capture', async () => {
    const out = await ask('table book karna hai 4 logo ke liye', REST, REST_P);
    console.log('TABLE PLAIN =>', out.responseText);
    expect(out.responseText).toMatch(/naam|name/i);
  });
});
