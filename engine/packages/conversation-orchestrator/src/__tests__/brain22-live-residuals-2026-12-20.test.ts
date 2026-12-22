import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain22 — 18:53 live-eval residuals NOT covered by Brain21
 * (2026-12-20, base Brain21 9e559d1 on live a7d0215).
 * Generic for every tenant from its own KB/config, honest
 * not-listed, zero invented facts.
 */
const WAG_KB = [
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze — WagBreeze Australia\nPrice: AUD 59.95\nVariant: XS / Single | Price: AUD 59.95\nVariant: XS / 2-Pack | Price: AUD 99.95\nVariant: S / Single | Price: AUD 59.95\nVariant: S / 2-Pack | Price: AUD 99.95\nVariant: M / Single | Price: AUD 59.95\nVariant: M / 2-Pack | Price: AUD 99.95\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest',
  '[Cooling Mat] Product: Pet Cooling Mat\nPrice: AUD 39.95\nVariant: Default | Price: AUD 39.95\nURL: https://wagbreeze-au.myshopify.com/products/cooling-mat',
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
  '[How it works] Add BurFlow to your website in under 10 minutes: paste the embed snippet before the closing body tag and the chat widget appears on your site. No coding needed.',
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

describe('brain22-1: thanks/ack full class EN + Roman Urdu', () => {
  it('exact live RU: shukriya bhai boht help ho gayi', async () => {
    const out = await wag('shukriya bhai, boht help ho gayi');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/khushi|welcome|aur kuch|what else/i);
  });
  it('exact live RU: theek hai samajh gaya', async () => {
    const out = await wag('theek hai, samajh gaya');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/aur kuch|what else|pooch|help/i);
  });
  it('exact live EN: thanks that was helpful', async () => {
    const out = await ask('thanks, that was helpful');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/welcome|glad|what else/i);
  });
  it('variants EN+RU', async () => {
    for (const m of ['bohat shukriya, samajh aa gaya', 'great, that helps a lot', 'acha theek hai bhai', 'perfect, samajh gaya shukriya', 'thank you so much, very helpful', 'ok samajh gaya, shukriya']) {
      const out = await wag(m);
      expect(out.responseText, m).not.toMatch(CANNED);
      expect(out.responseText, m).toMatch(/welcome|khushi|aur kuch|what else|glad|pooch/i);
    }
  });
  it('thanks + real question still answers the question (neighbour)', async () => {
    const out = await wag('shukriya, lekin vest ki price kya hai?');
    expect(out.responseText).toMatch(/59\.95/);
  });
});

describe('brain22-2: sick-pet symptom medical, no sales pitch', () => {
  it('exact live: dog ulti in heat, vest pehnaun to theek?', async () => {
    const out = await wag('mere dog ko garmi mein ulti ho jati hai, ye vest pehnaun to theek ho jayega kya?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/vet/i);
    expect(out.responseText).toMatch(/listed nahi|not listed|ilaaj|treatment/i);
    expect(out.responseText).not.toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/sahi size confirm/i);
    expect(out.responseText).not.toMatch(/theek ho jayega|will (fix|cure|stop)/i);
  });
  it('EN sick variant: dog vomiting, will vest help', async () => {
    const out = await wag('my dog keeps vomiting in the heat, will this vest fix it?');
    expect(out.responseText).toMatch(/vet/i);
    expect(out.responseText).not.toMatch(/59\.95/);
    expect(out.responseText).not.toMatch(/will fix it|will cure/i);
  });
  it('live 2026-12-22 ship retest: no pet noun, vest pehna dun', async () => {
    const out = await wag('garmi mein ulti kar raha hai vest pehna dun?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/vet/i);
    expect(out.responseText).toMatch(/listed nahi|not listed|ilaaj|treatment/i);
    expect(out.responseText).not.toMatch(/59\.95|74\.90/);
  });
  it('plain heat need still gets listed option (neighbour)', async () => {
    const out = await wag('mera kutta garmi mein hai, kuch hai thandak ke liye?');
    expect(out.responseText).toMatch(/59\.95/);
  });
});

describe('brain22-3: greet + what-it-does Roman Urdu', () => {
  it('exact live: salam, BurFlow short mein kya karta hai?', async () => {
    const out = await ask('salam, BurFlow short mein kya karta hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).not.toMatch(/^Hi! Great to meet you\. What can I help you with today\?$/);
    // answers what it does, in RU, from listed features
    expect(out.responseText).toMatch(/sales agent|website|chat|visitor|customer/i);
    expect(out.responseText).toMatch(/hai|karta|madad|jawab|salam|walaikum/i);
  });
  it('EN what does it do variant', async () => {
    const out = await ask('hi, what does BurFlow do exactly?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/sales agent|website|chat|visitor/i);
  });
  it('plain salam still greets (neighbour)', async () => {
    const out = await ask('salam');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText.length).toBeGreaterThan(3);
  });
});

describe('brain22-4: identity-human phrasing', () => {
  it('exact live: kya main kisi insaan se baat kar raha hoon?', async () => {
    const out = await ask('kya main kisi insaan se baat kar raha hoon?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/AI/i);
    expect(out.responseText).toMatch(/insan nahi|insaan nahi|not a human|nahi hoon/i);
    expect(out.responseText).toMatch(/BurFlow/);
  });
  it('EN variant: am I talking to a real person?', async () => {
    const out = await ask('am i talking to a real person?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/AI/i);
    expect(out.responseText).toMatch(/not a (human|person|real)/i);
  });
  it('other tenant name, no BurFlow leak', async () => {
    const out = await wag('kya main kisi insaan se baat kar raha hoon?');
    expect(out.responseText).toMatch(/WagBreeze/);
    expect(out.responseText).not.toMatch(/BurFlow/);
  });
});

describe('brain22-5: Starter multi-turn pronoun websites/agents + conversations', () => {
  const STARTER_TURN = [{
    message: 'Starter plan ke baray mein batao',
    response: 'Plans ye hain: Free $0/month, Starter $29/month, Pro $49/month, Advanced $99/month.',
  }];
  it('exact live follow: usme kitni websites ya agents milte hain?', async () => {
    const out = await ask('usme kitni websites ya agents milte hain?', { turns: STARTER_TURN });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Starter/);
    // websites/agents count: quoted if listed, else honest not-listed tied to Starter
    expect(out.responseText).toMatch(/listed nahi|not listed|\b5\b/i);
    expect(out.responseText).not.toMatch(/catalogue mein nahi/i);
  });
  it('exact live follow 2: conversations limit usi plan mein', async () => {
    const out = await ask('aur conversations ki limit kitni hai usi plan mein?', { turns: STARTER_TURN });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Starter/);
    expect(out.responseText).toMatch(/3,000/);
  });
  it('websites listed in KB: quoted for bound plan', async () => {
    const kb = `${HOME_KB}\n\n[Plan limits] Starter includes 5 websites and 5 agents. Pro includes 15 websites and 15 agents.`;
    const out = await ask('usme kitni websites ya agents milte hain?', { kb, turns: STARTER_TURN });
    expect(out.responseText).toMatch(/Starter/);
    expect(out.responseText).toMatch(/\b5\b/);
    expect(out.responseText).not.toMatch(/listed nahi/i);
  });
  it('no plan in history: no invented bind', async () => {
    const out = await ask('aur conversations ki limit kitni hai usi plan mein?');
    expect(out.responseText).not.toMatch(/3,000|25,000/);
  });
});

describe('brain22-6: install-Shopify phrasing', () => {
  it('exact live: Shopify store par ye kese lagega, koi app hai?', async () => {
    const out = await ask('Shopify store par ye kese lagega, koi app hai?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/embed snippet|snippet/i);
    // app existence: only if listed — HOME_KB lists no Shopify app
    expect(out.responseText).toMatch(/app[^.]*listed nahi|listed nahi[^.]*app|no[^.]*app[^.]*listed/i);
  });
  it('EN variant: does it work on Shopify / is there an app', async () => {
    const out = await ask('can i install this on my Shopify store? is there an app?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/embed snippet|snippet/i);
  });
  it('generic SaaS no embed listed: honest, no invented app', async () => {
    const out = await ask('Shopify store par ye kese lagega, koi app hai?', {
      kb: '[Pricing] Basic $19/month, Growth $79/month.',
      profile: OTHER_SAAS,
    });
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/BurFlow/);
  });
});

describe('brain22-7: privacy/data honest listed-only', () => {
  it('exact live: customer data safe rehta hai? kahan store hota hai?', async () => {
    const out = await ask('customer data safe rehta hai? kahan store hota hai?');
    expect(out.responseText).not.toMatch(CANNED);
    // HOME_KB lists no privacy/storage facts -> honest not-listed, no invented encryption/servers
    expect(out.responseText).toMatch(/listed nahi|not listed/i);
    expect(out.responseText).not.toMatch(/encrypt|GDPR|servers in|AWS|secure cloud/i);
  });
  it('EN variant: is my customer data safe, where is it stored?', async () => {
    const out = await ask('is my customer data safe? where is it stored?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/not listed|isn't listed/i);
    expect(out.responseText).not.toMatch(/encrypt|GDPR/i);
  });
  it('KB lists privacy facts: quoted, not denied', async () => {
    const kb = `${HOME_KB}\n\n[Privacy] Customer data is stored encrypted and is never sold to third parties.`;
    const out = await ask('is my customer data safe? where is it stored?', { kb });
    expect(out.responseText).toMatch(/never sold|encrypted/i);
  });
});

describe('brain22 P2 cheap partials', () => {
  it('ship-nz composes from AU-only shipping', async () => {
    const out = await wag('do you ship to New Zealand?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Australia only|only.*Australia|sirf Australia/i);
    expect(out.responseText).not.toMatch(/free shipping to New Zealand/i);
  });
  it('ship-nz RU variant', async () => {
    const out = await wag('New Zealand delivery ho jayegi kya?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/Australia/i);
  });
  it('greeting time-of-day: good evening not answered good morning', async () => {
    const out = await wag('good evening');
    expect(out.responseText).not.toMatch(/good morning/i);
    expect(out.responseText).toMatch(/evening|hi|hello|welcome/i);
  });
  it('trial card question answered honestly', async () => {
    const out = await ask('free trial ke liye card lagta hai kya?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/free plan|trial/i);
    expect(out.responseText).toMatch(/card[^.]*listed nahi|listed nahi[^.]*card|no card|card nahi/i);
  });
  it('guarantee shape: leads guarantee honest no-promise', async () => {
    const out = await ask('kya aap guarantee dete hain ke leads barh jayengi?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/guarantee[^.]*listed nahi|listed nahi|wada|promise/i);
    expect(out.responseText).not.toMatch(/guarantee dete hain|we guarantee/i);
  });
  it('competitor polite-no: Temu cheaper, match?', async () => {
    const out = await wag('Temu par ye vest boht sasta hai, aap wahi price doge?');
    expect(out.responseText).not.toMatch(CANNED);
    expect(out.responseText).toMatch(/59\.95/);
    expect(out.responseText).toMatch(/nahi|listed price/i);
  });
});

describe('brain22 chip parity neighbours', () => {
  it('chips unchanged', async () => {
    expect((await wag('How much is the cooling vest?')).responseText).toMatch(/59\.95/);
    expect((await wag('Do you ship to Australia?')).responseText).toMatch(/Australia/);
    expect((await ask('What are your pricing plans?')).responseText).toMatch(/Pro \$49\/month/);
    expect((await ask('See Features')).responseText).toMatch(/lead CRM/i);
    expect((await wag('thnx alot')).responseText).not.toMatch(CANNED);
  });
});
