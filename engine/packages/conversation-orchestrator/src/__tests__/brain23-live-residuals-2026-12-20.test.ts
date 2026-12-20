import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain23 — 19:53 live-eval residuals NOT covered by Brain21/22
 * (2026-12-20, base Brain22 ffde209). Generic core, tenant KB only,
 * honest not-listed, never an invented URL/price/policy.
 */
const WAG_KB = [
  '[Dog Cooling Vest] Product: Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze\nPrice: AUD 59.95\nVariant: XS / Single | Price: AUD 59.95\nVariant: XS / 2-Pack | Price: AUD 99.95\nVariant: M / Single | Price: AUD 59.95\nVariant: M / 2-Pack | Price: AUD 99.95\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
  '[Cooling Vest Harness] Product: Cooling Vest Harness\nPrice: AUD 34.95\nVariant: Default | Price: AUD 34.95\nURL: https://wagbreeze-au.myshopify.com/products/cooling-vest-harness',
  '[Cooling Vest + Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 79.95\nVariant: Default | Price: AUD 79.95\nURL: https://wagbreeze-au.myshopify.com/products/vest-bandana-bundle',
  '[Cat Water Fountain] Product: Cat Water Fountain\nPrice: AUD 79.95\nVariant: Standard | Price: AUD 79.95\nVariant: Premium | Price: AUD 94.95\nURL: https://wagbreeze-au.myshopify.com/products/cat-water-fountain',
  '[Pet Cooling Mat] Product: Pet Cooling Mat\nPrice: AUD 49.95\nVariant: M | Price: AUD 49.95\nVariant: XL | Price: AUD 64.95\nURL: https://wagbreeze-au.myshopify.com/products/pet-cooling-mat',
  '[Road Trip Kit] Product: Road Trip Kit\nPrice: AUD 109.95\nVariant: Default | Price: AUD 109.95\nURL: https://wagbreeze-au.myshopify.com/products/road-trip-kit',
  '[Shipping policy] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Returns] What if I ordered the wrong size? You can request a wrong-size exchange within 30 days of delivery. You pay the return postage and we will send the replacement free of charge. If your item arrives faulty or damaged, send us a photo and we will offer a refund or replacement.',
].join('\n\n');
const STORE: any = {
  companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
  description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.',
};
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nFollow-ups and lead CRM',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;

function ask(message: string, opts: { kb?: string; profile?: any; turns?: any[] } = {}) {
  const kb = opts.kb ?? HOME_KB;
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns: opts.turns ?? [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message, responseText: '', legacyMemory: memory, tenantId: 't',
    knowledgeBaseProvider: provider, businessProfile: opts.profile ?? SAAS,
  } as any) as Promise<any>;
}
const wag = (message: string, opts: { kb?: string; turns?: any[] } = {}) =>
  ask(message, { kb: opts.kb ?? WAG_KB, profile: STORE, turns: opts.turns });

describe('brain23-1: buy-link named product, never which-product', () => {
  it('exact live RU: order karna hai, vest ka direct link de do', async () => {
    const out = await wag('order karna hai, vest ka direct link de do');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/vest/i);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/wagbreeze-au\.myshopify\.com\/products\/dog-cooling-vest/);
    expect(out.responseText).not.toMatch(/konsa product|which product/i);
    expect(out.responseText).not.toMatch(/34\.95/); // harness, not the vest
  });
  it('EN variant: send me the direct link to buy the vest', async () => {
    const out = await wag('send me the direct link to buy the vest please');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/dog-cooling-vest/);
    expect(out.responseText).not.toMatch(/which product/i);
  });
  it('other named product RU: fountain ka link de do, order karna hai', async () => {
    const out = await wag('fountain ka link de do, order karna hai');
    expect(out.responseText).toMatch(/cat-water-fountain/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).not.toMatch(/konsa product/i);
  });
  it('other named product EN: I want to order the cooling mat, link?', async () => {
    const out = await wag('i want to order the cooling mat, can you send the link?');
    expect(out.responseText).toMatch(/pet-cooling-mat/);
    expect(out.responseText).not.toMatch(/which product/i);
  });
  it('named product, no URL in KB: price + honest no-link, no invented URL', async () => {
    const kb = WAG_KB.replace(/URL: https:\/\/wagbreeze-au\.myshopify\.com\/products\/dog-cooling-vest\n?/, '');
    const out = await wag('order karna hai, vest ka direct link de do', { kb });
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/konsa product/i);
    expect(out.responseText).not.toMatch(/products\/dog-cooling-vest/);
    expect(out.responseText).toMatch(/listed nahi|not listed|direct.*link/i);
  });
  it('unnamed order still asks which product (neighbour)', async () => {
    const out = await wag('order karna hai');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/konsa product|which product|naam bata/i);
  });
});

describe('brain23-2: refund-faulty policy + language match + timing honesty', () => {
  it('exact live RU: faulty nikle to refund kitne din mein?', async () => {
    const out = await wag('agar product faulty nikle to refund kitne din mein mil jata hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/photo/i);
    expect(out.responseText).toMatch(/refund ya replacement|refund or replacement/i);
    // timing: KB lists no refund-processing days -> honest, in RU
    expect(out.responseText).toMatch(/din[^.]*listed nahi|listed nahi[^.]*din|waqt listed nahi|muddat listed nahi/i);
    expect(out.responseText).not.toMatch(/I want to get this right|Would you like me to have someone/i);
    expect(out.responseText).not.toMatch(/\b(3|5|7|14) (din|days)\b[^.]*refund/i);
  });
  it('EN variant: if faulty, how many days for a refund?', async () => {
    const out = await wag('if the product is faulty, how many days does a refund take?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/photo/i);
    expect(out.responseText).toMatch(/refund or replacement/i);
    expect(out.responseText).toMatch(/not listed|isn't listed/i);
  });
  it('RU damaged variant without timing', async () => {
    const out = await wag('agar item damaged aye to kya hoga?');
    expect(out.responseText).toMatch(/photo/i);
    expect(out.responseText).toMatch(/refund ya replacement/i);
  });
  it('KB lists refund timing: quoted, not denied', async () => {
    const kb = `${WAG_KB}\n\n[Refund timing] Faulty refunds are processed within 5 business days after we receive your photo.`;
    const out = await wag('agar product faulty nikle to refund kitne din mein mil jata hai?', { kb });
    expect(out.responseText).toMatch(/photo/i);
    expect(out.responseText).toMatch(/\b5\b/);
    expect(out.responseText).not.toMatch(/listed nahi/i);
  });
  it('wrong-size returns still complete (neighbour, P2 process detail)', async () => {
    const out = await wag('size ghalat ho gaya to return ka process kya hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).toMatch(/postage/i);
    expect(out.responseText).toMatch(/replacement[^.]*free|free[^.]*replacement/i);
  });
});

describe('brain23-3: greeting + named product info', () => {
  it('exact live RU: assalam o alaikum, vest ke baray mein info chahiye', async () => {
    const out = await wag('assalam o alaikum, vest ke baray mein info chahiye');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/vest/i);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('EN variant: hello, tell me about the cooling mat', async () => {
    const out = await wag('hello, tell me about the cooling mat');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/mat/i);
    expect(out.responseText).toMatch(/49\.95|64\.95/);
  });
  it('RU variant other product: salam, fountain ki info chahiye', async () => {
    const out = await wag('salam, fountain ki info chahiye');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/fountain/i);
    expect(out.responseText).toMatch(/79\.95/);
  });
  it('RU details variant: hi bhai, road trip kit ke baray mein batao', async () => {
    const out = await wag('hi bhai, road trip kit ke baray mein batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/109\.95/);
  });
  it('plain greeting still greets (neighbour)', async () => {
    const out = await wag('assalam o alaikum');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/walaikum|main yahan|kya janna/i);
  });
});

describe('brain23-4: two named products total, range-aware', () => {
  it('XL mat + fountain RU: range total, never wrong single', async () => {
    const out = await wag('XL cooling mat aur cat water fountain dono ka total kitna hoga?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/64\.95/);
    expect(out.responseText).toMatch(/79\.95/);
    expect(out.responseText).toMatch(/94\.95/);
    // 64.95+79.95=144.90 low, 64.95+94.95=159.90 high
    expect(out.responseText).toMatch(/144\.90/);
    expect(out.responseText).toMatch(/159\.90/);
  });
  it('EN variant: total for XL mat and fountain', async () => {
    const out = await wag('what is the total for the XL cooling mat and the cat water fountain?');
    expect(out.responseText).toMatch(/144\.90/);
    expect(out.responseText).toMatch(/159\.90/);
  });
  it('follow-up shape: mat discussed, then fountain total', async () => {
    const turns = [{
      message: 'XL cooling mat ki price kya hai?',
      response: 'Pet Cooling Mat XL A$64.95 hai.',
    }];
    const out = await wag('aur cat water fountain bhi loon to total kitna hoga?', { turns });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/144\.90/);
    expect(out.responseText).toMatch(/159\.90/);
  });
  it('two single-price products exact total (neighbour)', async () => {
    const out = await wag('vest aur road trip kit dono ka total kitna hoga?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/109\.95/);
    expect(out.responseText).toMatch(/169\.90/);
  });
  it('quantity multi-item still works (neighbour)', async () => {
    const out = await wag('1 vest aur 1 road trip kit ka total kitna hoga?');
    expect(out.responseText).toMatch(/169\.90/);
  });
});

describe('brain23 P2: direct single-plan price', () => {
  it('Pro price direct, not only all-plans dump', async () => {
    const out = await ask('Pro plan ki price kya hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Pro \$49/);
  });
  it('EN: how much is the Starter plan?', async () => {
    const out = await ask('how much is the Starter plan?');
    expect(out.responseText).toMatch(/Starter \$29/);
  });
});

describe('brain23 chip parity neighbours', () => {
  it('chips unchanged', async () => {
    expect((await wag('How much is the cooling vest?')).responseText).toMatch(/59\.95/);
    expect((await wag('Do you ship to Australia?')).responseText).toMatch(/Australia/);
    expect((await ask('What are your pricing plans?')).responseText).toMatch(/Pro \$49\/month/);
    expect((await wag('shukriya bhai, boht help ho gayi')).responseText).not.toMatch(CANNED);
  });
});
