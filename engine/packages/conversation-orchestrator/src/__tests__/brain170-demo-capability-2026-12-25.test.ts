import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Brain170 (supervisor 06:32 PKT 2026-12-25, from 05:53 probe +
 * VM visual) — demo-capability asks without a booking verb
 * ("can you give me a demo?", "do you offer a demo?", "demo for
 * my bakery?", "kya aap demo de sakte hain?", "demo mil sakta
 * hai?") canned-declined on the SaaS tenant, and filler+intent
 * compounds ("haha nice, demo for my bakery?") ignored the demo
 * intent. "book a demo" / time-stated asks already captured.
 * Demo ask = capture-not-confirm (name + phone/email, team
 * confirms), visitor's language, core-generic: a store honestly
 * takes no demo bookings. Negations, cancel and pricing
 * compounds keep their existing paths.
 */
const STORE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet store, pet summer essentials. Shop now, add to cart. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Wrong-size exchange within 30 days.',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month).',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
function ask(message: string, kb = HOME_KB, profile: any = SAAS) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const DECLINE = /don't have that in the details|won't guess|not listed here|don't have demo listed|tafseel mere paas|listed nahi hai, is liye/i;
const CAPTURE_EN = /note your demo request|start your demo request|book a demo/i;
const CAPTURE_RU = /demo (ki )?request|demo book/i;
const ASK_CONTACT = /name|naam/i;

describe('brain170 demo capability EN (SaaS)', () => {
  for (const msg of [
    'can you give me a demo?',
    'do you offer a demo?',
    'can I get a demo for my bakery?',
    'demo for my bakery?',
    'I want a demo',
    'is there a demo?',
    'can I see a demo?',
    'would you give me a demo?',
    'demo for my shop please',
  ]) {
    it(`saas EN: "${msg}" capture-not-confirm`, async () => {
      const out = await ask(msg);
      console.log(`EN "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).toMatch(CAPTURE_EN);
      expect(out.responseText).toMatch(ASK_CONTACT);
      expect(out.responseText).toMatch(/not confirmed|team will confirm|confirm/i);
      expect(out.responseText).not.toMatch(/\$49|\$29|\$99/);
    });
  }
});

describe('brain170 demo capability RU (SaaS)', () => {
  for (const msg of [
    'kya aap demo de sakte hain?',
    'demo mil sakta hai?',
    'demo de sakte ho?',
    'kya demo available hai?',
    'demo available hai kya aap ke paas?',
    'walkthrough mil sakta hai?',
  ]) {
    it(`saas RU: "${msg}" capture-not-confirm in RU`, async () => {
      const out = await ask(msg);
      console.log(`RU "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).toMatch(CAPTURE_RU);
      expect(out.responseText).toMatch(ASK_CONTACT);
      expect(out.responseText).toMatch(/confirm/i);
      expect(out.responseText).not.toMatch(/\$49|\$29|\$99/);
    });
  }
});

describe('brain170 filler+demo compound answers demo intent', () => {
  for (const msg of ['haha nice, demo for my bakery?', 'lol, can I see a demo?', 'okay then, demo for my shop?']) {
    it(`saas filler EN: "${msg}"`, async () => {
      const out = await ask(msg);
      console.log(`FILLER-EN "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).toMatch(CAPTURE_EN);
      expect(out.responseText).toMatch(ASK_CONTACT);
    });
  }
  for (const msg of ['acha, demo mil sakta hai?', 'haha, kya demo de sakte hain?']) {
    it(`saas filler RU: "${msg}"`, async () => {
      const out = await ask(msg);
      console.log(`FILLER-RU "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).toMatch(CAPTURE_RU);
      expect(out.responseText).toMatch(ASK_CONTACT);
    });
  }
});

describe('brain170 demo definition/free asks (SaaS)', () => {
  for (const msg of ['what is a demo?', 'how does the demo work?', 'is the demo free?']) {
    it(`saas def EN: "${msg}" explained + capture offer, no free claim`, async () => {
      const out = await ask(msg);
      console.log(`DEF "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).toMatch(/demo/i);
      expect(out.responseText).toMatch(ASK_CONTACT);
      expect(out.responseText).not.toMatch(/demo is free|free demo/i);
    });
  }
  it('saas def RU: "demo kya hai?"', async () => {
    const out = await ask('demo kya hai?');
    console.log('DEF-RU =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/demo/i);
    expect(out.responseText).toMatch(ASK_CONTACT);
  });
});

describe('brain170 store tenant honest no-demo', () => {
  for (const msg of ['can you give me a demo?', 'haha nice, demo for my bakery?']) {
    it(`store EN: "${msg}"`, async () => {
      const out = await ask(msg, STORE_KB, STORE);
      console.log(`STORE-EN "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).toMatch(/store/i);
      expect(out.responseText).not.toMatch(/\$49|BurFlow/);
    });
  }
  for (const msg of ['kya aap demo de sakte hain?', 'demo mil sakta hai?']) {
    it(`store RU: "${msg}"`, async () => {
      const out = await ask(msg, STORE_KB, STORE);
      console.log(`STORE-RU "${msg}" =>`, out.responseText);
      expect(out.responseText).not.toMatch(DECLINE);
      expect(out.responseText).toMatch(/store/i);
      expect(out.responseText).not.toMatch(/\$49|BurFlow/);
    });
  }
});

describe('brain170 guards (existing paths unchanged)', () => {
  it('guard: book a demo still captures', async () => {
    const out = await ask('book a demo');
    expect(out.responseText).toMatch(/demo request/i);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('guard: demo tomorrow at 10am keeps stated time', async () => {
    const out = await ask('demo tomorrow at 10am?');
    expect(out.responseText).toMatch(/tomorrow at 10am/i);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('guard: mujhe demo chahiye still captures RU', async () => {
    const out = await ask('mujhe demo chahiye');
    expect(out.responseText).toMatch(CAPTURE_RU);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('guard: no demo please, Pro price answers price only', async () => {
    const out = await ask('no demo please, how much is the Pro plan?');
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).not.toMatch(/note your demo request/i);
  });
  it('guard: demo nahi chahiye, pricing batao lists plans RU', async () => {
    const out = await ask('demo nahi chahiye, pricing batao');
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).not.toMatch(/request note|note kar/i);
  });
  it('guard: cancel my demo stays cancellation', async () => {
    const out = await ask('cancel my demo');
    expect(out.responseText).toMatch(/cancellation/i);
  });
  it('guard: demo+pricing compound answers pricing', async () => {
    const out = await ask('can I get a demo and what does Pro cost?');
    expect(out.responseText).toMatch(/\$49/);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('guard: vest price plain (store)', async () => {
    const out = await ask('how much is the cooling vest?', STORE_KB, STORE);
    expect(out.responseText).toMatch(/59\.95/);
  });
  it('guard: Pro price plain (SaaS)', async () => {
    const out = await ask('how much is the Pro plan?');
    expect(out.responseText).toMatch(/\$49/);
  });
});
