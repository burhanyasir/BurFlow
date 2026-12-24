import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain150 — live FAIL (13:53 PKT probe, repeat of 11:36):
 * compound "cooling vest ki price kya hai aur shipping free
 * hai ya nahi, exchange ho jayega kya?" on WagBreeze returned
 * only the handoff deflection "I want to get this right for
 * you. Would you like me to have someone from our team reach
 * out with the details?" — price, free shipping and exchange
 * are all listed in the tenant KB, yet none was answered.
 * Reproduced locally on base f667b6e0 before fixing.
 * Generic core, own-tenant KB only, nothing invented.
 */
const vestRec = (title: string) => [
  `[${title}] Product: ${title}`,
  'Price: AUD 59.95 - AUD 99.95',
  'Variant: XS / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: M / Single | Price: AUD 59.95 | Availability: In stock',
  'Variant: XS / 2-Pack | Price: AUD 99.95 | Availability: In stock',
  'URL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
].join('\n');
const WAG_KB = [
  vestRec('Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia'),
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95\nURL: https://wagbreeze-au.myshopify.com/products/cooling-mat',
  '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Returns] What if I ordered the wrong size? You can request a wrong-size exchange within 30 days of delivery. You pay the return postage, and we will send the replacement free of charge. If your item arrives faulty or damaged, send us a photo and we will offer a refund or replacement.',
].join('\n\n');

const LIVE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Christmas Sale now on. Free shipping Australia-wide.',
  vestRec('Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia'),
  '[Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia\nPrice: AUD 59.95 - AUD 119.90\nVariant: Yellow / Single | Price: AUD 59.95 | Availability: In stock\nVariant: Yellow / 2-Pack | Price: AUD 119.90 | Availability: In stock\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest-harness',
  '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95',
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90',
  '[Paw Cleaner Cup] Product: Paw Cleaner Cup\nPrice: AUD 24.95',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95',
  '[Cat Window Hammock] Product: Cat Window Hammock\nPrice: AUD 44.95',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
  '[Snuffle Mat Puzzle Feeder] Product: Snuffle Mat Puzzle Feeder\nPrice: AUD 54.95',
  '[Dog Car Hammock Seat Cover] Product: Dog Car Hammock Seat Cover\nPrice: AUD 79.95',
  '[Cat Litter Trapping Mat] Product: Cat Litter Trapping Mat\nPrice: AUD 49.95',
  '[Reusable Pet Hair Remover Roller] Product: Reusable Pet Hair Remover Roller\nPrice: AUD 24.95',
  '[Portable Dog Water Bottle & Collapsible Bowl] Product: Portable Dog Water Bottle & Collapsible Bowl\nPrice: AUD 29.95',
  '[Dog Splash Sprinkler Pad] Product: Dog Splash Sprinkler Pad\nPrice: AUD 49.95',
  '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Returns] What if I ordered the wrong size? You can request a wrong-size exchange within 30 days of delivery. You pay the return postage, and we will send the replacement free of charge. If your item arrives faulty or damaged, send us a photo and we will offer a refund or replacement.',
].join('\n\n');

const STORE: any = {
  companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
  description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.',
};
const DEFLECT = /I want to get this right for you|have someone from our team reach out/i;
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

function ask(message: string, kb = WAG_KB, profile: any = STORE) {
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

describe('brain150: compound price+free shipping+exchange answered, no deflection', () => {
  it('live exact RU compound: 59.95 + free shipping + 30-day exchange', async () => {
    const out = await ask('cooling vest ki price kya hai aur shipping free hai ya nahi, exchange ho jayega kya?');
    console.log('COMPOUND-RU:', out.responseText);
    expect(out.responseText).not.toMatch(DEFLECT);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/free shipping|shipping free|shipping.*free/i);
    expect(out.responseText).toMatch(/exchange/i);
    expect(out.responseText).toMatch(/30/);
  });
  it('EN compound same three halves', async () => {
    const out = await ask('What is the price of the cooling vest, is shipping free, and can I exchange it if the size is wrong?');
    console.log('COMPOUND-EN:', out.responseText);
    expect(out.responseText).not.toMatch(DEFLECT);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/free shipping|shipping is free/i);
    expect(out.responseText).toMatch(/exchange/i);
    expect(out.responseText).toMatch(/30/);
  });
  it('live-shape KB compound still answered', async () => {
    const out = await ask('cooling vest ki price kya hai aur shipping free hai ya nahi, exchange ho jayega kya?', LIVE_KB);
    console.log('COMPOUND-LIVEKB:', out.responseText);
    expect(out.responseText).not.toMatch(DEFLECT);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).toMatch(/exchange/i);
    expect(out.responseText).toMatch(/30/);
  });
  it('neighbour price alone still answered', async () => {
    const out = await ask('cooling vest ki price kya hai?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(DEFLECT);
  });
  it('neighbour shipping alone still answered', async () => {
    const out = await ask('shipping free hai ya nahi?');
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).not.toMatch(DEFLECT);
  });
  it('neighbour exchange alone still answered', async () => {
    const out = await ask('exchange ho jayega kya agar size galat aa gaya?');
    expect(out.responseText).toMatch(/exchange/i);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).not.toMatch(DEFLECT);
  });
});

describe('brain150: same-class live partials', () => {
  it('discount code + 2-pack bachat computed 19.95, code honest', async () => {
    const out = await ask('discount code hai kya, 2-pack par kitni bachat hoti hai?', LIVE_KB);
    console.log('DISCOUNT:', out.responseText);
    expect(out.responseText).not.toMatch(DEFLECT);
    expect(out.responseText).toMatch(/19\.95/);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).toMatch(/discount code.*listed nahi|no discount code|discount code.*not listed/i);
  });
  it('pickleball paddle hire not misread as Paddle payment', async () => {
    const out = await ask('pickleball court booking milti hai kya, paddle hire milta hai kya?', LIVE_KB);
    console.log('PICKLE:', out.responseText);
    expect(out.responseText).not.toMatch(/Payment methods|Paddle se payment/i);
    expect(out.responseText).toMatch(/pickleball/i);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('neighbour: real Paddle payment question still payment facet', async () => {
    const out = await ask('kya aap Paddle se payment lete hain?', LIVE_KB);
    console.log('PADDLE-PAY:', out.responseText);
    expect(out.responseText).toMatch(/payment/i);
  });
});

describe('brain150: compound variants that dropped halves on base', () => {
  it('EN return-if-not-fit half kept (not-fit is not negation)', async () => {
    const out = await ask('how much is the vest and is delivery free and can I return it if it does not fit?', LIVE_KB);
    console.log('EN-RETURN:', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).toMatch(/exchange|return/i);
    expect(out.responseText).toMatch(/30/);
  });
  it('plus-separated price + shipping charges + return policy', async () => {
    const out = await ask('cooling vest price + shipping charges + return policy batao', LIVE_KB);
    console.log('PLUS:', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/free shipping|shipping.*free/i);
    expect(out.responseText).toMatch(/exchange|return/i);
    expect(out.responseText).toMatch(/30/);
  });
  it('multi-question price? shipping alag? exchange policy?', async () => {
    const out = await ask('price kya hai is vest ki? shipping alag se lagegi? exchange policy kya hai?', LIVE_KB);
    console.log('MULTIQ:', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).toMatch(/exchange/i);
    expect(out.responseText).toMatch(/30/);
  });
  it('qeemat + shipping kharcha + wapas: shipping half not false-covered by return postage', async () => {
    const out = await ask('vest ki qeemat, shipping ka kharcha aur wapas karne ka tareeqa bata dein', LIVE_KB);
    console.log('QEEMAT:', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/shipping free|free shipping|shipping.*free hai/i);
    expect(out.responseText).toMatch(/exchange|wapas|return/i);
  });
  it('mat compound: price + free shipping + exchange all three', async () => {
    const out = await ask('cooling mat ki price kya hai aur shipping free hai ya nahi, exchange ho jayega kya?', LIVE_KB);
    console.log('MAT:', out.responseText);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/shipping free|free shipping/i);
    expect(out.responseText).toMatch(/exchange/i);
    expect(out.responseText).toMatch(/30/);
  });
  it('guard: negated shipping topic stays dropped', async () => {
    const out = await ask('shipping nahi pooch raha, sirf cooling vest ki price batao', LIVE_KB);
    console.log('NEGSHIP:', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/free shipping|shipping free/i);
  });
  it('guard: single price question unchanged, no policy dump', async () => {
    const out = await ask('cooling vest ki price kya hai?', LIVE_KB);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/exchange/i);
  });
});
