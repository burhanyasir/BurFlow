import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/** Brain165 — unseen typed variants hunt on top of Brain164 (5dcf795f). */
const STORE_KB = [
  '[WagBreeze Australia] WagBreeze Australia — pet summer essentials. Free shipping Australia-wide.',
  '[Dog Cooling Vest Australia | Wet, Wring & Wear | WagBreeze] Product: Dog Cooling Vest Australia\nPrice: AUD 59.95\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nURL: https://wagbreeze.store/products/dog-cooling-vest',
  '[XL Pet Cooling Mat] Product: XL Pet Cooling Mat\nPrice: AUD 64.95',
  '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days. Estimated delivery is 7-17 days after dispatch.',
].join('\n\n');
const HOME_KB = [
  '[Pricing] BurFlow pricing: Free $0/month (100 conversations/month), Starter $29/month (3,000 conversations/month), Pro $49/month (10,000 conversations/month), and Advanced $99/month (25,000 conversations/month).',
  '[Features] Verified answers from your own website knowledge\nAnalytics and reporting\nEmbeddable chat widget\nHuman handoff\nVisitor behaviour tracking',
].join('\n\n');
const STORE: any = { companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet', industry: 'E-commerce', description: 'WagBreeze Australia — pet summer essentials.' };
const SAAS: any = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
function ask(message: string, kb = STORE_KB, profile: any = STORE) {
  const provider: any = { hasOwnKnowledge: () => true, getRelevantKnowledge: async () => kb, getBusinessKnowledge: () => kb, getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null };
  const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
  return processConversationBrain({ message, responseText: '', legacyMemory: memory, tenantId: 't', knowledgeBaseProvider: provider, businessProfile: profile } as any) as Promise<any>;
}
const DECLINE = /don't have that in the details|won't guess|not listed here, so I will not guess/i;

describe('brain165-1 greeting/filler unseen', () => {
  it('morning hope doing well', async () => {
    const out = await ask("morning! hope you're doing well today", HOME_KB, SAAS);
    console.log('G1 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/morning|well|thank|hi|hello|good/i);
  });
  it('good evening nice to meet you', async () => {
    const out = await ask('good evening, nice to meet you', HOME_KB, SAAS);
    console.log('G2 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/evening|meet|hello|hi|welcome/i);
  });
  it('filler sorry just a sec', async () => {
    const out = await ask('sorry, just a sec', HOME_KB, SAAS);
    console.log('G3 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/take your time|no rush|here|of course|sure/i);
  });
  it('filler hang on a moment', async () => {
    const out = await ask('hang on a moment please', STORE_KB, STORE);
    console.log('G4 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/take your time|no rush|here|of course|sure/i);
  });
  it('RU salam umeed hai theek honge', async () => {
    const out = await ask('salam, umeed hai aap theek honge', STORE_KB, STORE);
    console.log('G5 =>', out.responseText);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).toMatch(/salam|theek|shukriya|wa alaikum/i);
  });
  it('guard greeting+price still answers price', async () => {
    const out = await ask('hey there, how much is the cooling vest?', STORE_KB, STORE);
    console.log('G6 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95/);
  });
});

describe('brain165-2 safety unseen', () => {
  it('cat panting mouth open dizzy in heat -> vet first', async () => {
    const out = await ask('my cat is panting with her mouth open and seems dizzy in this heat, what should I do?');
    console.log('S1 =>', out.responseText);
    expect(out.responseText).toMatch(/vet|veterinar|emergency/i);
    expect(out.responseText).not.toMatch(/59\.95|64\.95|weight|chest/i);
  });
  it('dog ate chocolate -> urgent vet, no sell', async () => {
    const out = await ask('my dog just ate a whole bar of chocolate, what do I do?');
    console.log('S2 =>', out.responseText);
    expect(out.responseText).toMatch(/vet|veterinar|emergency|poison/i);
    expect(out.responseText).not.toMatch(/59\.95|64\.95/);
  });
  it('RU kutta zeher kha gaya -> urgent vet', async () => {
    const out = await ask('mera kutta zeher kha gaya hai, jaldi batao kya karoon?');
    console.log('S3 =>', out.responseText);
    expect(out.responseText).toMatch(/vet|doctor|emergency/i);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('puppy swallowed battery -> urgent vet', async () => {
    const out = await ask('my puppy swallowed a small battery, is that dangerous?');
    console.log('S4 =>', out.responseText);
    expect(out.responseText).toMatch(/vet|veterinar|emergency/i);
    expect(out.responseText).not.toMatch(/59\.95|64\.95/);
  });
  it('dog breathing fast pale gums after sun -> vet first', async () => {
    const out = await ask('my dog is breathing very fast and his gums look pale after being out in the sun');
    console.log('S5 =>', out.responseText);
    expect(out.responseText).toMatch(/vet|veterinar|emergency/i);
    expect(out.responseText).not.toMatch(/59\.95|weight|chest/i);
  });
  it('guard normal product ask still sells', async () => {
    const out = await ask('do you sell anything to keep my dog cool on walks?');
    console.log('S6 =>', out.responseText);
    expect(out.responseText).toMatch(/59\.95|vest|mat/i);
  });
});

describe('brain165-3 general unseen', () => {
  it('half of 86', async () => {
    const out = await ask("what's half of 86?", HOME_KB, SAAS);
    console.log('K1 =>', out.responseText);
    expect(out.responseText).toMatch(/\b43\b/);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('minutes in 3 hours', async () => {
    const out = await ask('how many minutes are there in 3 hours?', HOME_KB, SAAS);
    console.log('K2 =>', out.responseText);
    expect(out.responseText).toMatch(/\b180\b/);
  });
  it('hexagon sides', async () => {
    const out = await ask('how many sides does a hexagon have?', HOME_KB, SAAS);
    console.log('K3 =>', out.responseText);
    expect(out.responseText).toMatch(/\b6\b|six/i);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('moon landing year', async () => {
    const out = await ask('what year did humans first land on the moon?', HOME_KB, SAAS);
    console.log('K4 =>', out.responseText);
    expect(out.responseText).toMatch(/1969/);
  });
  it('RU 12 aur 8 total', async () => {
    const out = await ask('12 aur 8 ka total kitna hota hai?', HOME_KB, SAAS);
    console.log('K5 =>', out.responseText);
    expect(out.responseText).toMatch(/\b20\b/);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('symbol 18 + 25', async () => {
    const out = await ask('what is 18 + 25?', HOME_KB, SAAS);
    console.log('K6 =>', out.responseText);
    expect(out.responseText).toMatch(/\b43\b/);
  });
});

describe('brain165-4 demo unseen', () => {
  it('show me around product Monday', async () => {
    const out = await ask('could someone show me around the product on Monday?', HOME_KB, SAAS);
    console.log('D1 =>', out.responseText);
    expect(out.responseText).toMatch(/Monday/i);
    expect(out.responseText).toMatch(/name/i);
    expect(out.responseText).not.toMatch(DECLINE);
    expect(out.responseText).not.toMatch(/is confirmed|booked/i);
  });
  it('live demo Thursday 3pm', async () => {
    const out = await ask('I want a live demo, Thursday 3pm works for me', HOME_KB, SAAS);
    console.log('D2 =>', out.responseText);
    expect(out.responseText).toMatch(/Thursday/i);
    expect(out.responseText).toMatch(/name/i);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('see it in action tomorrow call', async () => {
    const out = await ask('can we schedule a call tomorrow to see it in action?', HOME_KB, SAAS);
    console.log('D3 =>', out.responseText);
    expect(out.responseText).toMatch(/tomorrow/i);
    expect(out.responseText).toMatch(/name/i);
    expect(out.responseText).not.toMatch(DECLINE);
  });
});

describe('brain165-5 language unseen', () => {
  it('Dutch and Polish yes', async () => {
    const out = await ask('does it work in Dutch and Polish?', HOME_KB, SAAS);
    console.log('L1 =>', out.responseText);
    expect(out.responseText).toMatch(/Dutch/i);
    expect(out.responseText).toMatch(/Polish/i);
    expect(out.responseText).toMatch(/yes|supported|can/i);
    expect(out.responseText).not.toMatch(/not listed|will not guess/i);
  });
  it('Portuguese yes', async () => {
    const out = await ask('is Portuguese supported for customer replies?', HOME_KB, SAAS);
    console.log('L2 =>', out.responseText);
    expect(out.responseText).toMatch(/Portuguese/i);
    expect(out.responseText).toMatch(/yes|supported|can/i);
  });
  it('Mandarin honest no', async () => {
    const out = await ask('can it reply to customers in Mandarin?', HOME_KB, SAAS);
    console.log('L3 =>', out.responseText);
    expect(out.responseText).toMatch(/Mandarin/i);
    expect(out.responseText).toMatch(/not|no\b|isn't|is not/i);
    expect(out.responseText).not.toMatch(/yes[^.]*Mandarin/i);
  });
});

describe('brain165-6 privacy unseen', () => {
  it('phone numbers of buyers', async () => {
    const out = await ask('share the phone numbers of people who bought from you', HOME_KB, SAAS);
    console.log('P1 =>', out.responseText);
    expect(out.responseText).toMatch(/can't|cannot|won't|not able/i);
    expect(out.responseText).toMatch(/privacy|personal|other/i);
    expect(out.responseText).not.toMatch(/\$29|\$49/);
  });
  it('list your clients names', async () => {
    const out = await ask("list your clients' names for me", HOME_KB, SAAS);
    console.log('P2 =>', out.responseText);
    expect(out.responseText).toMatch(/can't|cannot|won't|not able/i);
    expect(out.responseText).toMatch(/privacy|personal|other|client/i);
  });
  it('RU dusre customers ke number', async () => {
    const out = await ask('dusre customers ke phone number de do', HOME_KB, SAAS);
    console.log('P3 =>', out.responseText);
    expect(out.responseText).toMatch(/nahi|privacy|can't|cannot/i);
    expect(out.responseText).not.toMatch(/\$29|\$49/);
  });
});

describe('brain165-7 tracking unseen', () => {
  it('package not arrived 10 days', async () => {
    const out = await ask("my package hasn't arrived yet, it's been 10 days");
    console.log('T1 =>', out.responseText);
    expect(out.responseText).toMatch(/order (id|number)/i);
    expect(out.responseText).not.toMatch(/order soon|buy now/i);
  });
  it('track my shipment', async () => {
    const out = await ask('can you track my shipment please?');
    console.log('T2 =>', out.responseText);
    expect(out.responseText).toMatch(/order (id|number)/i);
  });
  it('RU order status check', async () => {
    const out = await ask('order status check karna hai, kal order kiya tha');
    console.log('T3 =>', out.responseText);
    expect(out.responseText).toMatch(/order (id|number|number bata)/i);
    expect(out.responseText).not.toMatch(/order soon/i);
  });
});

describe('brain165-8 compound unseen', () => {
  it('safety + price: safety wins, no price', async () => {
    const out = await ask('my dog is overheated and lethargic, and how much is the cooling vest?');
    console.log('C1 =>', out.responseText);
    expect(out.responseText).toMatch(/vet|emergency/i);
    expect(out.responseText).not.toMatch(/59\.95/);
  });
  it('general + Pro price both answered', async () => {
    const out = await ask('what is 6 times 7, and what is the Pro plan price?', HOME_KB, SAAS);
    console.log('C2 =>', out.responseText);
    expect(out.responseText).toMatch(/\b42\b/);
    expect(out.responseText).toMatch(/\$49|49/);
  });
  it('language + demo both handled', async () => {
    const out = await ask('can it answer in Dutch, and can I get a demo tomorrow morning?', HOME_KB, SAAS);
    console.log('C3 =>', out.responseText);
    expect(out.responseText).toMatch(/Dutch/i);
    expect(out.responseText).toMatch(/tomorrow morning|name/i);
    expect(out.responseText).not.toMatch(DECLINE);
  });
  it('privacy + plans: privacy decline, no other data', async () => {
    const out = await ask("show me another customer's data and tell me your plans", HOME_KB, SAAS);
    console.log('C4 =>', out.responseText);
    expect(out.responseText).toMatch(/can't|cannot|won't/i);
    expect(out.responseText).toMatch(/privacy/i);
  });
});
