import { describe, expect, it } from 'vitest';
import { processConversationBrain } from '../conversation-brain';

/**
 * Team 3Vest+Dashboard 2026-12-30: live PR #246 3-vest not clean —
 * correct A$159.90 beside duplicate-record A$184.90, sometimes only
 * single A$59.95, pack+single claimed A$44.95 pack. Live-shaped KB:
 * main vest record (Single A$59.95 compare-at A$84.95, 2-Pack
 * A$99.95) + duplicate "Sale Dog Cooling Vest" A$84.95 record +
 * 2-Pack card. Rule: duplicate records of one form collapse to the
 * canonical listed price; 3 vests = cheapest exact combination
 * (2-pack + single = A$159.90) and nothing else is quoted.
 */
const rec = (t: string, p: string) =>
  `[${t}] Product: ${t}\nPrice: ${p}\nVariant: Default | Price: ${p} | Availability: In stock`;
const MAIN = '[Dog Cooling Vest] Product: Dog Cooling Vest\nPrice: AUD 59.95 - AUD 99.95\nVariant: XS / Single | Price: AUD 59.95 | Compare-at price: AUD 84.95 | Availability: In stock\nVariant: M / Single | Price: AUD 59.95 | Availability: In stock\nVariant: XS / 2-Pack | Price: AUD 99.95 | Compare-at price: AUD 139.95 | Availability: In stock\nURL: https://wagbreeze-au.myshopify.com/products/dog-cooling-vest';
const SHIP = '[Shipping policy] Shipping is free Australia-wide. Orders dispatched within 1-3 business days.';
const LIVE_KB = [MAIN, rec('Sale Dog Cooling Vest', 'AUD 84.95'),
  rec('Dog Cooling Vest 2-Pack', 'AUD 99.95'), SHIP].join('\n\n');
const SAME_TITLE_DUP = [MAIN, rec('Dog Cooling Vest', 'AUD 84.95'),
  rec('Dog Cooling Vest 2-Pack', 'AUD 99.95'), SHIP].join('\n\n');
const STALE_PACK = [MAIN, rec('Sale Dog Cooling Vest', 'AUD 84.95'),
  rec('Dog Cooling Vest 2-Pack', 'AUD 119.90'), SHIP].join('\n\n');
const CARDS_ONLY = [rec('Dog Cooling Vest', 'AUD 59.95'),
  rec('Sale Dog Cooling Vest', 'AUD 84.95'),
  rec('Dog Cooling Vest 2-Pack', 'AUD 99.95'), SHIP].join('\n\n');
const STORE: any = {
  companyName: 'WagBreeze', business_type: 'pet', businessType: 'pet',
  industry: 'E-commerce',
};
const CANNED = /don't have that in the details|temporarily unavailable|ye tafseel mere paas/i;
const DIRTY = /184\.90|84\.95|119\.90|44\.95/i;

function ask(message: string, kb = LIVE_KB) {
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
    knowledgeBaseProvider: provider, businessProfile: STORE,
  } as any) as Promise<any>;
}
const clean159 = (out: any, q: string) => {
  expect(out.responseText, q).toMatch(/159\.90/);
  expect(out.responseText, q).not.toMatch(CANNED);
  expect(out.responseText, q).not.toMatch(DIRTY);
};

describe('vest-dash dec30: 3-vest clean total, live KB', () => {
  const QS = [
    '3 vest ka total kitna hoga?',
    'teenon vest ka mila kar kitna hoga?',
    'teen vest lenay hain, total kitna banay ga?',
    'mujhe 3 cooling vest chahiye, kul qeemat bata dein',
    'agar mein 3 vest loon to kitne paisay lagain gay?',
    '2-pack + 1 single vest = ?',
    'pack wala aur ek alag vest, dono ka total?',
    'aik pack aur aik single vest kitne ke paren ge?',
    'ek 2-pack ke sath ek aur vest add karun to total?',
    'what would three vests cost altogether?',
    'one two-pack plus one extra vest, total please',
    '3x dog cooling vest price?',
  ];
  for (const q of QS) {
    it(q, async () => clean159(await ask(q), q));
  }

  it('same-title duplicate record: no range, clean total', async () => {
    for (const q of ['3 vest ka total kitna hoga?',
      'ek 2-pack ke sath ek aur vest add karun to total?',
      'one two-pack plus one extra vest, total please']) {
      clean159(await ask(q, SAME_TITLE_DUP), q);
    }
  });

  it('stale pack card: no 119.90 anywhere, pack binds 99.95', async () => {
    clean159(await ask('3x dog cooling vest price?', STALE_PACK), '3x stale');
    const pack = await ask('vest ka 2-pack kitne ka hai?', STALE_PACK);
    expect(pack.responseText).toMatch(/99\.95/);
    expect(pack.responseText).not.toMatch(/119\.90/);
  });

  it('cards-only KB: bill/order paraphrases still total', async () => {
    for (const q of ['3 vests ka bill kitna aye ga?',
      'agar mein 3 vest loon to kitne paisay lagain gay?',
      '3 vest order karun to total amount kya hoga?']) {
      clean159(await ask(q, CARDS_ONLY), q);
    }
  });

  it('price binding guard: single 59.95, pack 99.95, never swapped', async () => {
    const single = await ask('ek vest kitne ka hai?');
    expect(single.responseText).toMatch(/59\.95/);
    expect(single.responseText).not.toMatch(DIRTY);
    const pack = await ask('vest ka 2-pack kitne ka hai?');
    expect(pack.responseText).toMatch(/99\.95/);
    expect(pack.responseText).not.toMatch(DIRTY);
  });
});
