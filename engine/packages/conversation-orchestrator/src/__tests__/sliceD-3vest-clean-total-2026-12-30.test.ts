import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Slice D (2026-12-30): 3-vest clean total on live-shaped KB.
 * Live PR #246: correct A$159.90 beside duplicate A$184.90;
 * later only single A$59.95; pack+single wrong amounts.
 * Hunt1253 collapsed the marketing-qualifier duplicate for the
 * plain quantity ask. Residual class reproduced on d9e08349:
 *  - same-title duplicate single (A$84.95) turned the
 *    pack+single basket into a A$159.90–A$184.90 RANGE;
 *  - stale pack card (A$119.90) beside the listed 2-pack
 *    variant (A$99.95) leaked as a price tail / pack binding;
 *  - unseen paraphrases (teenon mila kar, banay ga, kul
 *    qeemat, agar loon, "2-pack + 1 single = ?", pack wala
 *    aur ek alag, aik pack aur aik single) declined, quoted
 *    only the single, quoted pack-vs-singles saving instead
 *    of the total, or appended a bogus "X listed nahi hai"
 *    tail contradicting the total just given.
 * Rule: duplicate records of one form collapse to the
 * canonical (repeated, else cheapest credible) listed price;
 * pack+single is the cheapest exact combination of listed
 * forms (quoteCheapest), never an invented pack; RU grammar
 * words are never unlisted products.
 */
const rec = (t: string, p: string) =>
  `[${t}] Product: ${t}\nPrice: ${p}\nVariant: Default | Price: ${p} | Availability: In stock`;
const MAIN = '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Compare-at price: AUD 139.95 | Availability: In stock\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest';
const SHIP = '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days.';
const LIVE_KB = [MAIN, rec('Sale Dog Cooling Vest', 'AUD 84.95'),
  rec('Dog Cooling Vest 2-Pack', 'AUD 99.95'), SHIP].join('\n\n');
const SAME_TITLE_DUP = [MAIN, rec('Dog Cooling Vest', 'AUD 84.95'),
  rec('Dog Cooling Vest 2-Pack', 'AUD 99.95'), SHIP].join('\n\n');
const SAME_TITLE_DUP_FIRST = [rec('Dog Cooling Vest', 'AUD 84.95'),
  rec('Dog Cooling Vest 2-Pack', 'AUD 119.90'), MAIN, SHIP].join('\n\n');
const STALE_PACK = [MAIN, rec('Sale Dog Cooling Vest', 'AUD 84.95'),
  rec('Dog Cooling Vest 2-Pack', 'AUD 119.90'), SHIP].join('\n\n');
const CARDS_ONLY = [rec('Dog Cooling Vest', 'AUD 59.95'),
  rec('Sale Dog Cooling Vest', 'AUD 84.95'),
  rec('Dog Cooling Vest 2-Pack', 'AUD 99.95'), SHIP].join('\n\n');
const SINGLE_ONLY = [rec('Dog Cooling Vest', 'AUD 59.95'),
  rec('Dog Cooling Vest', 'AUD 84.95'), SHIP].join('\n\n');
const STORE: any = {
  companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
};
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
const CLARIFIER = /konsa wala|which one did you mean/i;
const DIRTY = /184\.90|84\.95|119\.90|listed nahi hai, is liye dono|ki price yahan listed nahi|ki tafseel yahan listed nahi/i;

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
const clean159 = (out: any, q: string) => {
  expect(out.responseText, q).toMatch(/159\.90/);
  expect(out.responseText, q).not.toMatch(CANNED);
  expect(out.responseText, q).not.toMatch(CLARIFIER);
  expect(out.responseText, q).not.toMatch(DIRTY);
};

describe('sliceD: unseen 3-vest paraphrases, live KB', () => {
  const QS = [
    'teenon vest ka mila kar kitna hoga?',
    'teen vest lenay hain, total kitna banay ga?',
    'mujhe 3 cooling vest chahiye, kul qeemat bata dein',
    'agar mein 3 vest loon to kitne paisay lagain gay?',
    '2-pack + 1 single vest = ?',
    'pack wala aur ek alag vest, dono ka total?',
    'aik pack aur aik single vest kitne ke paren ge?',
    'what would three vests cost altogether?',
    'one two-pack plus one extra vest, total please',
  ];
  for (const q of QS) {
    it(q, async () => clean159(await ask(q), q));
  }
  it('cards-only KB: bill / order paraphrases still total', async () => {
    for (const q of ['3 vests ka bill kitna aye ga?',
      'agar mein 3 vest loon to kitne paisay lagain gay?',
      '3 vest order karun to total amount kya hoga?']) {
      clean159(await ask(q, CARDS_ONLY), q);
    }
  });
});

describe('sliceD: duplicate collapse, every composer', () => {
  it('same-title duplicate: pack+single basket is clean, no range', async () => {
    for (const q of ['ek 2-pack ke sath ek aur vest add karun to total?',
      'one two-pack plus one extra vest, total please',
      '3 vest ka total kitna hoga?']) {
      clean159(await ask(q, SAME_TITLE_DUP), q);
    }
  });
  it('duplicate records first: quantity + basket still canonical', async () => {
    for (const q of ['3 vest ka total kitna hoga?',
      'ek 2-pack ke sath ek aur vest add karun to total?']) {
      clean159(await ask(q, SAME_TITLE_DUP_FIRST), q);
    }
  });
  it('stale pack card: no 119.90 tail on 3x, pack binds 99.95', async () => {
    clean159(await ask('3x dog cooling vest price?', STALE_PACK), '3x');
    const pack = await ask('vest ka 2-pack kitne ka hai?', STALE_PACK);
    expect(pack.responseText).toMatch(/99\.95/);
    expect(pack.responseText).not.toMatch(/119\.90/);
  });
  it('price binding: single 59.95, pack 99.95, never swapped', async () => {
    const single = await ask('vest single kitne ka hai?');
    expect(single.responseText).toMatch(/59\.95/);
    expect(single.responseText).not.toMatch(/99\.95|84\.95/);
    const pack = await ask('price for a pack of two vests?');
    expect(pack.responseText).toMatch(/99\.95/);
    expect(pack.responseText).not.toMatch(/84\.95/);
  });
  it('generic tenant: duplicate kurta pack+single collapses', async () => {
    const kb = [
      '[Cotton Kurta] Product: Cotton Kurta\nPrice: PKR 2999 - PKR 5499\nVariant: M / Single | Price: PKR 2999\nVariant: M / 2-Pack | Price: PKR 5499',
      rec('Cotton Kurta', 'PKR 3999'),
      rec('Cotton Kurta 2-Pack', 'PKR 5499'),
    ].join('\n\n');
    const profile = { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' };
    for (const q of ['teenon cotton kurta ka mila kar kitna hoga?',
      'aik pack aur aik single kurta kitne ke paren ge?']) {
      const out = await ask(q, kb, profile);
      expect(out.responseText, q).toMatch(/8498/);
      expect(out.responseText, q).not.toMatch(/3999|11997/);
      expect(out.responseText, q).not.toMatch(CLARIFIER);
    }
  });
});

describe('sliceD guards: no invented pack, real asks stand', () => {
  it('single-only KB: 3 total is 3 singles, no invented pack', async () => {
    const out = await ask('3 vest ka total kitna hoga?', SINGLE_ONLY);
    expect(out.responseText).toMatch(/179\.85/);
    expect(out.responseText).not.toMatch(/159\.90|99\.95/);
  });
  it('single-only KB: 2-pack ask prices 2 singles honestly', async () => {
    const out = await ask('vest ka 2-pack kitne ka hai?', SINGLE_ONLY);
    expect(out.responseText).toMatch(/119\.90/);
    expect(out.responseText).not.toMatch(/99\.95/);
  });
  it('mixed sizes inside one pack stays honest, not a total', async () => {
    const out = await ask('vest 2 pack mein dono size alag alag le sakte hain?');
    expect(out.responseText).toMatch(/mixed pack|alag size/i);
    expect(out.responseText).not.toMatch(/159\.90/);
  });
  it('pack vs singles comparison keeps the saving verdict', async () => {
    const out = await ask('2-pack behtar hai ya 2 single?');
    expect(out.responseText).toMatch(/99\.95/);
    expect(out.responseText).toMatch(/119\.90|bachat|saving/i);
  });
  it('premium variant stays an options list', async () => {
    const kb = [rec('Cotton Kurta', 'PKR 2999'), rec('Premium Cotton Kurta', 'PKR 3999')]
      .join('\n\n');
    const out = await ask('kurta ki price kitni hai?', kb,
      { companyName: 'Kurta Co', businessType: 'Clothing store e-commerce' });
    expect(out.responseText).toMatch(/2999/);
    expect(out.responseText).toMatch(/3999/);
    expect(out.responseText).toMatch(CLARIFIER);
  });
});
