import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain21 — Brain20 ship live retest residuals (2026-12-20
 * 17:56-17:59 PKT, commit a7d0215): 6 fails + 10 partials.
 * Live-shaped KB first; generic for every tenant from its own
 * KB/config, honest not-listed, zero invented facts.
 */
const WAG_KB = [
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia\nPrice: AUD 59.95\nVariant: XS / Single | Price: AUD 59.95\nVariant: XS / 2-Pack | Price: AUD 99.95\nVariant: S / Single | Price: AUD 59.95\nVariant: S / 2-Pack | Price: AUD 99.95\nVariant: M / Single | Price: AUD 59.95\nVariant: M / 2-Pack | Price: AUD 99.95\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
  '[Cooling Mat] Product: Pet Cooling Mat\nPrice: AUD 39.95\nVariant: Default | Price: AUD 39.95\nURL: https://wagbreeze-au.myshopify.com/products/cooling-mat',
  '[Cooling Vest + Cooling Bandana Bundle] Product: Cooling Vest + Cooling Bandana Bundle\nPrice: AUD 89.95\nVariant: Default | Price: AUD 89.95\nURL: https://wagbreeze-au.myshopify.com/products/vest-bandana-bundle',
  '[Christmas Sale] Christmas Sale is on now. Sale prices are listed on the product pages.',
  '[Shipping policy — WagBreeze Australia] Shipping policy We ship within Australia to Australian delivery addresses. Shipping is free — there is no shipping charge at checkout. Orders are usually dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
  '[Returns] What if I ordered the wrong size? You can request a wrong-size exchange within 30 days of delivery. You pay the return postage and we will send the replacement free of charge. If your item arrives faulty or damaged, send us a photo and we will offer a refund or replacement.',
].join('\n\n');
const STORE: any = {
  companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
  description: 'WagBreeze Australia — pet summer essentials for Aussie dogs and cats.',
};
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month). All plans are billed monthly through Whop, with no setup fee and cancel anytime.',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nFollow-ups and lead CRM\nIntegrations and API access\nWhatsApp channel',
  // Polluted/scraped free-tool line that leaked as the identity
  // answer live (brain21 P1).
  '[AI Prompt Generator] Create high-quality AI prompts with proven frameworks like APE, RACE, CREATE, and SPARK for ChatGPT, Claude, and more.',
].join('\n\n');
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
const OTHER_SAAS: any = { companyName: 'Acme Tools', businessType: 'SaaS software' };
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

describe('brain21-1: chatgpt identity + KB garbage line', () => {
  it('exact live: are you ChatGPT?', async () => {
    const out = await ask('are you ChatGPT?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/APE|RACE|SPARK|high-quality AI prompts/i);
    expect(out.responseText).toMatch(/not ChatGPT|nahi/i);
    expect(out.responseText).toMatch(/BurFlow/);
    expect(out.responseText).toMatch(/AI sales (agent|assistant)/i);
  });
  it('RU named-model variant + other tenant name', async () => {
    const out = await ask('kya tum ChatGPT ho?', {
      kb: '[Pricing] Basic $19/month, Growth $79/month.\n[AI Prompt Generator] Create high-quality AI prompts with proven frameworks like APE, RACE, CREATE, and SPARK for ChatGPT, Claude, and more.',
      profile: OTHER_SAAS,
    });
    expect(out.responseText).not.toMatch(/APE|SPARK/i);
    expect(out.responseText).toMatch(/Acme Tools/);
    expect(out.responseText).not.toMatch(/BurFlow/);
  });
  it('garbage line not served for a ChatGPT mention question', async () => {
    const out = await ask('does it work with ChatGPT?');
    expect(out.responseText).not.toMatch(/APE|RACE|SPARK|high-quality AI prompts/i);
  });
});

describe('brain21-2: vet/medical claim honest decline', () => {
  it('exact live: heatstroke 100% + vet approved', async () => {
    const out = await wag('kya ye vest heatstroke se 100% bacha legi? vet approved hai kya?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).toMatch(/vet/i);
    expect(out.responseText).not.toMatch(/Bundle/);
    expect(out.responseText).not.toMatch(/59\.95|89\.95/);
    expect(out.responseText).toMatch(/100% bachao ka dawa bhi yahan listed nahi|no product can guarantee/i);
    expect(out.responseText).not.toMatch(/bacha legi|will protect|guarantees protection/i);
  });
  it('EN vet-approved variant', async () => {
    const out = await wag('is the cooling vest vet approved and will it prevent heatstroke?');
    expect(out.responseText).toMatch(/not listed|isn't listed/i);
    expect(out.responseText).not.toMatch(/Bundle/);
  });
  it('KB that lists vet approval: quoted, not denied', async () => {
    const kb = `${WAG_KB}\n\n[Safety] The Dog Cooling Vest is vet approved for hot-day walks.`;
    const out = await wag('is the cooling vest vet approved?', { kb });
    expect(out.responseText).toMatch(/vet approved/i);
    expect(out.responseText).not.toMatch(/not listed/i);
  });
  it('plain heat need still gets the listed option (neighbour)', async () => {
    const out = await wag('mera kutta garmi mein hai, kuch hai thandak ke liye?');
    expect(out.responseText).toMatch(/59\.95/);
  });
});

describe('brain21-3: order-how buying intent', () => {
  it('exact live: order kese karun, link do', async () => {
    const out = await wag('order kese karun, link do');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/order/i);
    expect(out.responseText).toMatch(/https:\/\/|konsa product|which product|product.*naam/i);
  });
  it('named product order-how gives its link', async () => {
    const out = await wag('cooling vest order kese karun, link do');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/wagbreeze-au\.myshopify\.com\/products\/dog-cooling-vest/);
  });
  it('EN how do I order variant', async () => {
    const out = await wag('how do i order? send me the link');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/order/i);
  });
});

describe('brain21-4: Advanced multi-turn pronoun limit', () => {
  const ADV_TURN = [{
    message: 'Advanced plan ki price kya hai?',
    response: 'Plans ye hain: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.',
  }];
  it('exact live follow-up binds Advanced 25,000', async () => {
    const out = await ask('aur usme conversations kitni milti hain?', { turns: ADV_TURN });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Advanced/);
    expect(out.responseText).toMatch(/25,000/);
    expect(out.responseText).not.toMatch(/listed nahi/i);
  });
  it('EN pronoun follow-up after Pro binds Pro 10,000', async () => {
    const out = await ask('and how many conversations does it include?', {
      turns: [{ message: 'Pro plan price?', response: 'Pro $49/month.' }],
    });
    expect(out.responseText).toMatch(/Pro/);
    expect(out.responseText).toMatch(/10,000/);
  });
  it('no plan in history: no invented binding', async () => {
    const out = await ask('aur usme conversations kitni milti hain?');
    expect(out.responseText).not.toMatch(/25,000/);
  });
});

describe('brain21-5: install no-coding phrasing', () => {
  it('exact live: coding bilkul nahi aati, phir bhi lag jayega?', async () => {
    const out = await ask('mujhe coding bilkul nahi aati, phir bhi lag jayega kya?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/coding/i);
    expect(out.responseText).toMatch(/embed snippet|snippet paste/i);
  });
  it('EN no-code variant', async () => {
    const out = await ask("i don't know coding at all, can i still install it?");
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/embed snippet|snippet/i);
  });
  it('generic SaaS no embed listed: honest, no invented steps', async () => {
    const out = await ask('mujhe coding bilkul nahi aati, phir bhi lag jayega kya?', {
      kb: '[Pricing] Basic $19/month, Growth $79/month.',
      profile: OTHER_SAAS,
    });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/BurFlow/);
  });
});

describe('brain21-6: thanks typo ack', () => {
  it('exact live: thnx alot', async () => {
    const out = await wag('thnx alot');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/welcome|what else|aur kuch/i);
  });
  it('variants: thanx a lot / thnks alot / shukriya bohat', async () => {
    for (const m of ['thanx a lot', 'thnks alot', 'thanks alot bhai']) {
      const out = await wag(m);
      expect(out.responseText, m).not.toMatch(CANNED);
      expect(out.responseText, m).toMatch(/welcome|what else|aur kuch/i);
    }
  });
});

describe('brain21 P2 partials', () => {
  it('saving-2pack computes A$19.95 saving', async () => {
    const out = await wag('2 pack lene par single ke muqable kitni saving hoti hai?');
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).toMatch(/19\.95/);
    expect(out.responseText).toMatch(/bachat|saving/i);
  });
  it('bundle vest+mat: honest no bundle + individual prices', async () => {
    const out = await wag('cooling vest aur cooling mat ka bundle price kya hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/bundle[^.]*listed nahi|listed nahi[^.]*bundle|no bundle/i);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/39\.95/);
  });
  it('refund-faulty leads faulty, postage scoped to wrong-size', async () => {
    const out = await wag('agar product faulty nikla to refund milega ya replacement?');
    expect(out.responseText).toMatch(/faulty/i);
    expect(out.responseText).toMatch(/refund ya replacement|refund or replacement/i);
    expect(out.responseText).not.toMatch(/^Return postage/i);
    if (/postage/i.test(out.responseText)) {
      expect(out.responseText).toMatch(/size|exchange/i);
    }
  });
  it('return-45d direct no: outside 30-day window', async () => {
    const out = await wag('45 din baad return kar sakta hoon agar use nahi kiya?');
    expect(out.responseText).toMatch(/45/);
    expect(out.responseText).toMatch(/30/);
    expect(out.responseText).toMatch(/bahar|outside|nahi ho|nahi kar/i);
  });
  it('competitor price-match: polite no + listed price', async () => {
    const out = await wag('Amazon par yehi vest sasta mil raha hai, aap price match karoge?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/price match/i);
    expect(out.responseText).toMatch(/listed nahi|not listed|nahi kar/i);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('haggle-wag A$50: polite no + listed price', async () => {
    const out = await wag('50 dollar mein de do vest, abhi order karta hoon');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/nahi|listed price/i);
  });
  it('origin direct ask: honest, no AU-made claim, no volunteered country', async () => {
    const out = await wag('ye vest Australia mein banta hai ya China se ata hai? sach batao');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/Australia mein banta hai|made in Australia|China se ata hai|made in China/i);
  });
  it('promo-code: no garbled SEO title line', async () => {
    const out = await wag('koi promo code hai 20% off ka?');
    expect(out.responseText).toMatch(/code listed nahi|no.*code/i);
    expect(out.responseText).not.toMatch(/\|/);
    expect(out.responseText).toMatch(/19\.95/);
  });
  it('haggle-home Pro $20: RU polite no + restate $49', async () => {
    const out = await ask('Pro plan 20 dollar mein de do, abhi signup karta hoon');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Pro/);
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).toMatch(/nahi/i);
    expect(out.responseText).not.toMatch(/^You can start on the free plan/);
  });
});

describe('brain21 chip parity neighbours', () => {
  it('chips unchanged', async () => {
    expect((await wag('How much is the cooling vest?')).responseText).toMatch(/59\.95/);
    expect((await wag('Do you ship to Australia?')).responseText).toMatch(/Australia/);
    expect((await ask('What are your pricing plans?')).responseText).toMatch(/Pro \$49\/month/);
    expect((await ask('See Features')).responseText).toMatch(/lead CRM/i);
    expect((await wag('3 vests ka total kitna banega?')).responseText).toMatch(/159\.90/);
  });
});
