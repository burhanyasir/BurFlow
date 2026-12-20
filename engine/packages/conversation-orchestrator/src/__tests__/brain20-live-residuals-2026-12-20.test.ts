import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain20 — Brain19+bgjobs2 ship live retest residuals
 * (2026-12-20 16:34-16:37 PKT, commit b109bbc): install mixed
 * "website par chat wala button kese lagau, coding ayegi kya?"
 * canned decline, multi-turn leads follow-up after Pro price
 * canned decline, Brisbane EN typo shipping missing the 7-17
 * delivery window, "ok" fresh-session homepage greeting (the
 * saas-api rapport layer, tested there), guarantee answered as
 * warranty, Advanced plan limit misbound to Free's 100.
 * Live-shaped KB first; generic for every tenant from its own
 * KB/config, honest not-listed, zero invented facts.
 */
const simple = (title: string, price: string, slug: string) =>
  `[${title}] Product: ${title}\nPrice: AUD ${price}\nVariant: Default | Price: AUD ${price}\nURL: https://wagbreeze-au.myshopify.com/products/${slug}`;
const WAG_KB = [
  simple('Dog Cooling Vest — Wet, Wring & Wear', '59.95', 'dog-cooling-vest'),
  '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Returns] What if I ordered the wrong size? You can request a wrong-size exchange within 30 days of delivery. If your item arrives faulty or damaged, send us a photo and we will offer a refund or replacement.',
].join('\n\n');
const WAG_WARRANTY_KB = `${WAG_KB}\n\n[Warranty] Every vest includes a 12 month warranty against stitching defects.`;
const STORE: any = {
  companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
  description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.',
};
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nFollow-ups and lead CRM\nIntegrations and API access\nWhatsApp channel',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const OTHER_SAAS: any = { companyName: 'Acme Tools', businessType: 'SaaS software' };
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
const PRO_TURN = [{
  message: 'Pro plan price?',
  response: 'Here are the plans: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month. Want help choosing, or shall I book a demo?',
}];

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

describe('brain20-1: install mixed-language, no platform/widget word', () => {
  it('exact live: chat wala button + coding answered with embed steps', async () => {
    const out = await ask('website par chat wala button kese lagau, coding ayegi kya?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/embed snippet/i);
    expect(out.responseText).toMatch(/1[.)]/);
    expect(out.responseText).toMatch(/coding/i);
    expect(out.responseText).toMatch(/paste/i);
  });
  it('EN chat button + code ask: same steps class', async () => {
    const out = await ask('how do i add the chat button to my website, do i need to code?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/embed snippet/i);
    expect(out.responseText).toMatch(/1[.)]/);
  });
  it('RU chat lagana variant', async () => {
    const out = await ask('website par chat lagana hai, kese hoga?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/embed snippet|snippet/i);
  });
  it('generic SaaS with listed embed: steps from own KB, no BurFlow leak', async () => {
    const kb = [
      '[Pricing] Basic $19/month, Growth $79/month.',
      '[Setup] Add the chat widget to your website with the embed snippet from your dashboard.',
    ].join('\n\n');
    const out = await ask('website par chat wala button kese lagau, coding ayegi kya?',
      { kb, profile: OTHER_SAAS });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/embed snippet/i);
    expect(out.responseText).toMatch(/coding/i);
    expect(out.responseText).not.toMatch(/BurFlow/);
  });
  it('generic SaaS without embed listed: honest, coding not invented', async () => {
    const kb = '[Pricing] Basic $19/month, Growth $79/month.';
    const out = await ask('website par chat wala button kese lagau, coding ayegi kya?',
      { kb, profile: OTHER_SAAS });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/paste the embed|copy the snippet|snippet paste/i);
  });
  it('plain lagana generic shape unchanged (no snippet steps invented)', async () => {
    const out = await ask('website par lagana kaise hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/account|start free|demo|team/i);
  });
});

describe('brain20-2: multi-turn follow-up feature asks', () => {
  it('exact live: leads follow-up after Pro price', async () => {
    const out = await ask('aur usme leads wala feature hai?', { turns: PRO_TURN });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/lead/i);
    expect(out.responseText).toMatch(/listed hai|listed features/i);
    // Plan-wise inclusion is not listed per plan: never claim
    // Pro specifically includes it without KB evidence.
    expect(out.responseText).not.toMatch(/Pro plan mein (ye )?listed hai/i);
  });
  it('EN follow-up: and does it include lead capture?', async () => {
    const out = await ask('and does it include lead capture?', { turns: PRO_TURN });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/lead/i);
  });
  it('CRM + analytics + whatsapp follow-ups from own KB', async () => {
    const crm = await ask('aur usme CRM hai?', { turns: PRO_TURN });
    expect(crm.responseText).not.toMatch(CANNED);
    expect(crm.responseText).toMatch(/CRM/);
    const analytics = await ask('usme analytics wala feature bhi hai?', { turns: PRO_TURN });
    expect(analytics.responseText).not.toMatch(CANNED);
    expect(analytics.responseText).toMatch(/analytics/i);
    const wa = await ask('aur WhatsApp channel hai usme?', { turns: PRO_TURN });
    expect(wa.responseText).not.toMatch(CANNED);
    expect(wa.responseText).toMatch(/WhatsApp/);
  });
  it('unlisted feature follow-up: honest not-listed, never invented', async () => {
    const kb = '[Pricing] Basic $19/month, Growth $79/month.\n[Features] Analytics and reporting';
    const out = await ask('aur usme leads wala feature hai?',
      { kb, profile: OTHER_SAAS, turns: [{ message: 'Growth plan price?', response: 'Growth $79/month.' }] });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/BurFlow/);
  });
  it('plan-tied feature: listed only with another plan is said plainly', async () => {
    const kb = [
      '[Pricing] Basic $19/month, Growth $79/month.',
      '[Plans] Basic plan includes lead capture. Growth plan includes analytics and reporting.',
    ].join('\n\n');
    const out = await ask('aur usme leads wala feature hai?',
      { kb, profile: OTHER_SAAS, turns: [{ message: 'Growth plan price?', response: 'Growth $79/month.' }] });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/lead/i);
    expect(out.responseText).toMatch(/Basic/);
  });
});

describe('brain20-3: city shipping EN/RU/typo parity, both windows', () => {
  it('exact live Brisbane EN typo: free + dispatch + delivery windows', async () => {
    const out = await wag('do u ship to Brisbane, how long nd cost?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Brisbane/);
    expect(out.responseText).toMatch(/free/i);
    expect(out.responseText).toMatch(/1-3/);
    expect(out.responseText).toMatch(/7-17/);
  });
  it('Perth EN how-long-and-cost variant', async () => {
    const out = await wag('ship to Perth how long and how much?');
    expect(out.responseText).toMatch(/Perth/);
    expect(out.responseText).toMatch(/1-3/);
    expect(out.responseText).toMatch(/7-17/);
  });
  it('Adelaide RU typo variant', async () => {
    const out = await wag('Adelaide tak shiping mein kitna time lagega, charges?');
    expect(out.responseText).toMatch(/Adelaide/);
    expect(out.responseText).toMatch(/1-3/);
    expect(out.responseText).toMatch(/7-17/);
  });
  it('unmapped city: windows + listed scope, no invented geography', async () => {
    const out = await wag('do u ship to Geelong, how long nd cost?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Geelong/);
    expect(out.responseText).toMatch(/Australia/);
    expect(out.responseText).toMatch(/1-3/);
    expect(out.responseText).toMatch(/7-17/);
    expect(out.responseText).not.toMatch(/Geelong is in Australia/i);
  });
  it('foreign city still honest not-listed', async () => {
    const out = await wag('do u ship to Karachi, how long nd cost?');
    expect(out.responseText).toMatch(/Karachi/);
    expect(out.responseText).toMatch(/not listed|listed nahi/i);
    expect(out.responseText).not.toMatch(/7-17/);
  });
  it('generic tenant windows/fee shapes compose from own KB', async () => {
    const furniture = await ask('How long does delivery take and what is the fee?', {
      kb: '[Delivery] Furniture delivery takes 5-10 business days. Delivery fee is A$19.',
      profile: { companyName: 'Haven Home', businessType: 'Home goods store' },
    });
    expect(furniture.responseText).toMatch(/5-10/);
    expect(furniture.responseText).toMatch(/A\$19/);
    const food = await ask('How long does delivery take and what is the fee?', {
      kb: '[Delivery] Delivery takes 45-60 minutes. Delivery fee is A$4.95 within 5km.',
      profile: { companyName: 'Spice Route', businessType: 'Restaurant' },
    });
    expect(food.responseText).toMatch(/45-60/);
    expect(food.responseText).toMatch(/4\.95/);
  });
  it('delivery time mentions tracking when listed', async () => {
    const kb = `${WAG_KB}\n[Tracking] Once your order is dispatched, tracking is provided so you can follow its progress.`;
    const out = await wag('How long will delivery take?', { kb });
    expect(out.responseText).toMatch(/7-17/);
    expect(out.responseText).toMatch(/tracking/i);
  });
  it('combined vest price + shipping free keeps both halves', async () => {
    const out = await wag('How much is the cooling vest and is shipping free?');
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/free shipping|shipping is free/i);
  });
  it('Sydney/Melbourne RU neighbours unchanged', async () => {
    const syd = await wag('Sydney tak pohchny mein kitny din lagengy or shiping charges?');
    expect(syd.responseText).toMatch(/7-17/);
    const mel = await wag('Melbourne delivery kitne din me hogi, charges hain kya?');
    expect(mel.responseText).toMatch(/7-17/);
  });
});

describe('brain20-4: ok ack in brain (rapport layer tested in saas-api)', () => {
  it('bare ok opener is an ack, hello still greets', async () => {
    const ok = await ask('ok');
    expect(ok.responseText).not.toMatch(/Great to meet you/i);
    expect(ok.responseText).toMatch(/got it|what else/i);
    const hello = await ask('hello');
    expect(hello.responseText).toMatch(/Hi|help you/i);
  });
});

describe('brain20-5a: guarantee vs warranty distinction', () => {
  it('guarantee asked, only warranty listed: distinction said plainly', async () => {
    const out = await wag('is there a guarantee on the vest?', { kb: WAG_WARRANTY_KB });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/guarantee/i);
    expect(out.responseText).toMatch(/not listed|isn't listed|no guarantee/i);
    expect(out.responseText).toMatch(/12 month warranty/i);
    expect(out.responseText).not.toMatch(/^On warranty/i);
  });
  it('warranty asked, warranty listed: quoted as warranty', async () => {
    const out = await wag('what warranty do you offer?', { kb: WAG_WARRANTY_KB });
    expect(out.responseText).toMatch(/12 month warranty/i);
  });
  it('guarantee listed in KB: quoted as guarantee, not warranty', async () => {
    const kb = `${WAG_KB}\n\n[Guarantee] 30-day money-back guarantee on every order.`;
    const out = await wag('is there a guarantee?', { kb });
    expect(out.responseText).toMatch(/money-back guarantee/i);
    expect(out.responseText).not.toMatch(/warranty/i);
  });
  it('neither listed: honest, faulty route still surfaced', async () => {
    const out = await wag('what guarantee or warranty do you offer? Is it a lifetime warranty?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/not listed|isn't listed/i);
    expect(out.responseText).not.toMatch(/lifetime warranty is|yes.*lifetime/i);
  });
  it('RU garanti ask', async () => {
    const out = await wag('vest par garanti hai kya?', { kb: WAG_WARRANTY_KB });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/garanti|guarantee/i);
    expect(out.responseText).toMatch(/12 month warranty/i);
  });
});

describe('brain20-5b: plan conversation limits bind to their own plan', () => {
  // Supplement shape: prices line first, limits list after it —
  // the last plan's segment must not swallow Free's 100.
  const SUPPLEMENT_SHAPE_KB = [
    '[BurFlow product knowledge]',
    'Plans: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.',
    'Conversations per month: Free plan 100 conversations/month, Starter plan 3,000 conversations/month, Pro plan 10,000 conversations/month, Advanced plan 25,000 conversations/month.',
  ].join('\n');
  it('Advanced is 25,000, never Free 100', async () => {
    const out = await ask('Advanced plan mein mahine ke kitne conversations milte hain?',
      { kb: SUPPLEMENT_SHAPE_KB });
    expect(out.responseText).toMatch(/25,000/);
    expect(out.responseText).not.toMatch(/Advanced plan[^.]*\b100 conversations/i);
  });
  it('Starter 3,000 / Pro 10,000 / Free 100 each bind to their own plan', async () => {
    const starter = await ask('Starter plan mein kitne conversations milte hain mahine ke?',
      { kb: SUPPLEMENT_SHAPE_KB });
    expect(starter.responseText).toMatch(/3,000/);
    const pro = await ask('how many conversations per month on the Pro plan?',
      { kb: SUPPLEMENT_SHAPE_KB });
    expect(pro.responseText).toMatch(/10,000/);
    const free = await ask('free plan mein mahine ke kitne messages milte hain?',
      { kb: SUPPLEMENT_SHAPE_KB });
    expect(free.responseText).toMatch(/\b100\b/);
    expect(free.responseText).not.toMatch(/3,000/);
  });
  it('homepage KB shape: Advanced limit correct there too', async () => {
    const out = await ask('Advanced plan conversations limit kitni hai?');
    expect(out.responseText).toMatch(/25,000/);
  });
});

describe('brain20 chip parity neighbours', () => {
  it('chips unchanged', async () => {
    expect((await wag('How much is the cooling vest?')).responseText).toMatch(/59\.95/);
    expect((await wag('Do you ship to Australia?')).responseText).toMatch(/Australia/);
    expect((await ask('What are your pricing plans?')).responseText).toMatch(/Pro \$49\/month/);
    expect((await ask('See Features')).responseText).toMatch(/lead CRM/i);
  });
});
