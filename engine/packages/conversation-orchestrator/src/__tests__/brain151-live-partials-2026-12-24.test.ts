import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain151 — 2026-12-24 14:53 live partials, reproduce-first
 * on Brain150 tip a142471a (local stack already answers the
 * exact live discount/pickleball/compound probes per
 * Brain150), so this hunts the same classes with fresh
 * unseen wordings:
 *  1. 2-pack saving maths (2x single - pack) EN/RU variants,
 *     generic other-product pack.
 *  2. Sport paddle (pickleball/table-tennis/paddleboard)
 *     misread as Paddle payment provider.
 *  3. Homepage collect-why substance + Urdu confirm,
 *     incl. compounds of the two.
 *  4. Vest-vs-mat comparison: both prices, no dog/cat
 *     re-ask when the pet is already stated.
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
const LIVE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Christmas Sale now on. Free shipping Australia-wide.',
  vestRec('Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia'),
  '[Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia] Product: Dog Cooling Vest Harness — Reflective Quick-Release — WagBreeze Australia\nPrice: AUD 59.95 - AUD 119.90\nVariant: Yellow / Single | Price: AUD 59.95 | Availability: In stock\nVariant: Yellow / 2-Pack | Price: AUD 119.90 | Availability: In stock\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest-harness',
  '[Cooling Bandana 2-Pack] Product: Cooling Bandana 2-Pack\nPrice: AUD 24.95\nVariant: Default | Price: AUD 24.95',
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 74.90',
  '[Paw Cleaner Cup] Product: Paw Cleaner Cup\nPrice: AUD 24.95',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95\nVariant: Default | Price: AUD 64.95\nURL: https://wagbreeze-au.myshopify.com/products/cooling-mat',
  '[Snuffle Mat Puzzle Feeder] Product: Snuffle Mat Puzzle Feeder\nPrice: AUD 54.95',
  '[Cat Litter Trapping Mat] Product: Cat Litter Trapping Mat\nPrice: AUD 49.95',
  '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Returns] What if I ordered the wrong size? You can request a wrong-size exchange within 30 days of delivery. You pay the return postage, and we will send the replacement free of charge. If your item arrives faulty or damaged, send us a photo and we will offer a refund or replacement.',
].join('\n\n');
// Generic other-vertical pack: single 40, 2-pack 70 -> save 10.
const SHIRT_KB = [
  '[Cotton Shirt] Product: Cotton Shirt\nPrice: AUD 40.00 - AUD 70.00\nVariant: M / Single | Price: AUD 40.00\nVariant: M / 2-Pack | Price: AUD 70.00',
  '[Shipping policy] Shipping is free within Australia. Orders are usually dispatched within 1-3 business days.',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.' };
const CLOTHING: any = { companyName: 'Thread Co', businessType: 'Clothing store e-commerce' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const DEFLECT = /I want to get this right for you|have someone from our team reach out/i;
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
const REASK_PET = /dog hai ya cat|cat hai ya dog|dog or a cat|cat or a dog|kis pet|which pet|pet konsa/i;

function ask(message: string, kb = LIVE_KB, profile: any = STORE) {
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

describe('brain151-1: 2-pack saving maths variants', () => {
  it('EN: how much do I save buying the 2-pack instead of two singles?', async () => {
    const out = await ask('How much do I save buying the cooling vest 2-pack instead of two singles?');
    console.log('SAVE-EN:', out.responseText);
    expect(out.responseText).not.toMatch(DEFLECT);
    expect(out.responseText).toMatch(/19\.95/);
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('RU: do vest alag alag lun to 2-pack se kitna zyada parega?', async () => {
    const out = await ask('do cooling vest alag alag lun to 2-pack ke muqable kitna zyada parega?');
    console.log('SAVE-RU:', out.responseText);
    expect(out.responseText).toMatch(/19\.95/);
    expect(out.responseText).toMatch(/99\.95/);
  });
  it('RU: 2-pack par total bachat single do dafa se compare karke batao', async () => {
    const out = await ask('2-pack lene par total kitni bachat hogi, single do dafa lene se compare karke batao');
    console.log('SAVE-RU2:', out.responseText);
    expect(out.responseText).toMatch(/19\.95/);
    expect(out.responseText).toMatch(/119\.90|99\.95/);
  });
  it('generic other product: shirt 2-pack saving 10', async () => {
    const out = await ask('shirt ke 2-pack par kitni bachat hoti hai?', SHIRT_KB, CLOTHING);
    console.log('SAVE-SHIRT:', out.responseText);
    expect(out.responseText).toMatch(/10(\.00)?\b/);
    expect(out.responseText).toMatch(/70/);
    expect(out.responseText).not.toMatch(/59\.95|vest/i);
  });
  it('compound: discount code + saving + shipping EN', async () => {
    const out = await ask('Is there a discount code, how much does the vest 2-pack save me, and is shipping free?');
    console.log('SAVE-COMPOUND:', out.responseText);
    expect(out.responseText).toMatch(/19\.95/);
    expect(out.responseText).toMatch(/discount code/i);
    expect(out.responseText).toMatch(/free shipping|shipping is free/i);
  });
});

describe('brain151-2: sport paddle is not Paddle payment', () => {
  it('EN: do you sell pickleball paddles?', async () => {
    const out = await ask('Do you sell pickleball paddles?');
    console.log('PADDLE-SELL:', out.responseText);
    expect(out.responseText).not.toMatch(/Payment methods|Paddle se payment|payment through Paddle/i);
    expect(out.responseText).toMatch(/pickleball/i);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('RU: pickleball paddle khareed sakte hain yahan se?', async () => {
    const out = await ask('pickleball paddle yahan se khareed sakte hain kya?');
    console.log('PADDLE-RU:', out.responseText);
    expect(out.responseText).not.toMatch(/Payment methods|Paddle se payment/i);
    expect(out.responseText).toMatch(/pickleball/i);
  });
  it('table tennis paddle + price compound', async () => {
    const out = await ask('table tennis paddle milta hai kya aur uski price kitni hai?');
    console.log('PADDLE-TT:', out.responseText);
    expect(out.responseText).not.toMatch(/Payment methods|Paddle se payment/i);
    expect(out.responseText).toMatch(/table tennis|paddle/i);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('guard: Paddle checkout payment question stays payment', async () => {
    const out = await ask('checkout par Paddle se payment hoti hai kya?', HOME_KB, SAAS);
    console.log('PADDLE-GUARD:', out.responseText);
    expect(out.responseText).toMatch(/paddle/i);
    expect(out.responseText).toMatch(/payment|Whop/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
});

describe('brain151-3: homepage collect-why + Urdu confirm', () => {
  it('RU collect-why: data kyun collect, kya kya lete hain?', async () => {
    const out = await ask('aap mera data kyun collect karte hain aur kya kya lete hain?', HOME_KB, SAAS);
    console.log('COLLECT-RU:', out.responseText);
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/account data|name, email|conversation data|lead details/i);
    expect(out.responseText).toMatch(/kyun|why|purpose|used to|operate|deliver/i);
    expect(out.responseText).not.toMatch(/59\.95|vest/i);
  });
  it('compound homepage: do you speak Urdu and what data do you collect?', async () => {
    const out = await ask('Do you speak Urdu, and what personal data do you collect from me?', HOME_KB, SAAS);
    console.log('URDU-COLLECT:', out.responseText);
    expect(out.responseText).toMatch(/Roman Urdu|Urdu script/i);
    expect(out.responseText).toMatch(/account data|name, email|conversation data|lead details/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('compound store: Urdu mein baat + vest price', async () => {
    const out = await ask('kya aap Urdu mein baat kar sakte hain, aur cooling vest ki price kya hai?');
    console.log('URDU-PRICE:', out.responseText);
    expect(out.responseText).toMatch(/Roman Urdu/);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(CANNED);
  });
  it('EN collect-why variant: what info do you take and for what purpose?', async () => {
    const out = await ask('What information do you take from visitors and for what purpose?', HOME_KB, SAAS);
    console.log('COLLECT-EN2:', out.responseText);
    expect(out.responseText).toMatch(/account data|name, email|conversation data|lead details/i);
    expect(out.responseText).toMatch(/purpose|used to|operate|deliver/i);
    expect(out.responseText).not.toMatch(CANNED);
  });
});

describe('brain151-4: vest-vs-mat comparison, pet already stated', () => {
  it('RU dog stated: vest behtar ya mat, dono price', async () => {
    const out = await ask('mere dog ke liye cooling vest behtar hai ya cooling mat, dono ki price batao');
    console.log('VM-RU:', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).not.toMatch(REASK_PET);
    expect(out.responseText).not.toMatch(DEFLECT);
  });
  it('EN cat stated: vest or mat which is better, prices?', async () => {
    const out = await ask('For my cat, is the cooling vest or the cooling mat better, and what are the prices?');
    console.log('VM-EN:', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).not.toMatch(REASK_PET);
  });
  it('RU farq: vest aur mat mein price ka farq kitna hai?', async () => {
    const out = await ask('cooling vest aur cooling mat ki price mein kitna farq hai?');
    console.log('VM-FARQ:', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/5\.00|farq|difference/i);
  });
  it('compound comparison + free shipping, dog stated', async () => {
    const out = await ask('mere dog ke liye vest sasta hai ya mat, aur shipping free hai kya?');
    console.log('VM-COMPOUND:', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/free shipping|shipping free/i);
    expect(out.responseText).not.toMatch(REASK_PET);
  });
  it('guard: mat alone price still 64.95, no vest dump', async () => {
    const out = await ask('cooling mat ki price kya hai?');
    console.log('MAT-ALONE:', out.responseText);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).not.toMatch(DEFLECT);
  });
});

describe('brain151-5: output guard plain-prose marker false positive', () => {
  it('privacy quote with "visitor messages" passes, spaced marker still blocked', async () => {
    const { guardModelOutput } = await import('../prompt-guard');
    expect(guardModelOutput(
      'We collect conversation data (visitor messages, assistant replies, and metadata) to deliver replies.',
    ).blocked).toBe(false);
    expect(guardModelOutput('v i s i t o r m e s s a g e tags say the following').blocked).toBe(true);
    expect(guardModelOutput('<visitor_message>secret</visitor_message>').blocked).toBe(true);
  });
});
