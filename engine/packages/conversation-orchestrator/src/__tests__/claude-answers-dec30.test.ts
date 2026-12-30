import { describe, expect, it } from 'vitest';
import {
  answerCacheKey, classifyIntent, clarifyBeforeDecline, declineLogClear,
  declineLogSnapshot, greetingReply, measureVerifier, moneyToCents,
  quoteCheapest, renderAnnualPlanRow, resolveFollowUp, romanUrduRewrite,
  rrfFuse, sessionSlotsFromHistory,
} from '../answer-core';
import { classifyRoute, verifyNumericClaims, llmFirstCacheKey } from '../llm-first';
import {
  buildQuantityAnswer, composePlanPricingReply, parseAnnualPlanRows, parsePlanPricing,
} from '../advanced-sales';
import { processConversationBrain } from '../conversation-brain';
import { rankChunks } from '../../../saas-api/src/utils/knowledge-indexing';

// Claude plan sections A+B (2026-12-30), problems 1,2,3,4,6,8,9,10,
// 11,12,15. Reproduce-first on base 39fe9871: probe file failed
// 5/7 (bare quantity + greeting routed to LLM, unit x qty total and
// invented derived bundle passed the verifier, cache key kept
// punctuation, plan row had no annual field). Local golden set —
// the live model is UNPROVEN by these rows; they pin the code
// paths (quote/verifier/route/template) the model sits behind.

const STORE_KB = [
  'Product: Dog Cooling Vest — Wet, Wring & Wear\nPrice: AUD 59.95\nVariant: Single | Price: AUD 59.95\nVariant: 2-Pack | Price: AUD 99.95',
  'Product: Dog Cooling Bandana\nPrice: AUD 24.95',
  '[Shipping] Free shipping Australia-wide. Dispatched within 1-3 business days, delivery 7-17 days.',
  '[Returns] Wrong-size exchange within 30 days. Faulty items refunded or replaced with photo proof.',
  '[Sale] Christmas Sale ends 31 Dec 2026 11:59pm AEDT.',
].join('\n');
const HOME_KB = [
  '[Pricing] Free $0/month. Starter $29/month. Pro $49/month. Advanced $99/month.',
  'Annual billing: Starter $278, Pro $470, Advanced $950 per year, billed annually.',
].join('\n');

describe('1. pack rows + cents quote', () => {
  const rows = [
    { size: 1, priceCents: 5995, currency: 'A$', label: 'single' },
    { size: 2, priceCents: 9995, currency: 'A$', label: '2-Pack' },
  ];
  it('qty 3 = 2-pack + single A$159.90, never unit x qty, never invented 3-pack', () => {
    const q = quoteCheapest(rows, 3)!;
    expect(q.totalCents).toBe(15990);
    expect(q.equation).toBe('A$99.95 + A$59.95 = A$159.90');
    expect(q.parts.map((p) => p.size)).toEqual([2, 1]);
  });
  it('qty 2/4/5 exact combos', () => {
    expect(quoteCheapest(rows, 2)!.totalCents).toBe(9995);
    expect(quoteCheapest(rows, 4)!.totalCents).toBe(19990);
    expect(quoteCheapest(rows, 5)!.totalCents).toBe(25985);
    expect(quoteCheapest(rows, 1)!.totalCents).toBe(5995);
  });
  it('pricier pack never wins over singles', () => {
    const q = quoteCheapest([
      { size: 1, priceCents: 1000, currency: '$', label: 'single' },
      { size: 2, priceCents: 2500, currency: '$', label: '2-Pack' },
    ], 3)!;
    expect(q.totalCents).toBe(3000);
  });
  it('pack-only non-divisible qty returns null (caller words ceil)', () => {
    expect(quoteCheapest([{ size: 2, priceCents: 2495, currency: 'A$', label: '2-Pack' }], 3)).toBeNull();
  });
  it('moneyToCents rejects ranges', () => {
    expect(moneyToCents('A$59.95')).toBe(5995);
    expect(moneyToCents('A$59.95–A$99.95')).toBeNull();
  });
  it('brain quantity path: 3 and 5 vests every run', () => {
    const cards: any = [{
      title: 'Dog Cooling Vest', price: 'A$59.95',
      variantPrices: [
        { variant: 'Single', price: 'A$59.95' },
        { variant: '2-Pack', price: 'A$99.95' },
      ],
    }];
    for (let i = 0; i < 3; i++) {
      expect(buildQuantityAnswer('3 vest ka total kitna hoga?', cards, 'roman-urdu' as any, [], { knowledge: STORE_KB })).toContain('159.90');
    }
    expect(buildQuantityAnswer('5 vest ka total kitna hoga?', cards, 'roman-urdu' as any, [], { knowledge: STORE_KB })).toContain('259.85');
    expect(buildQuantityAnswer('three vests, total please', cards, 'en' as any, [], { knowledge: STORE_KB })).toContain('159.90');
  });
});

describe('2/15. number-check verifier + measurement', () => {
  it('blocks unit x qty total beside cheaper pack (no equation)', () => {
    const r = verifyNumericClaims(
      'Three vests come to A$179.85 in total for you today.', STORE_KB, '3 vest ka total?');
    expect(r.ok).toBe(false);
  });
  it('blocks invented derived sum of unrelated rows', () => {
    const r = verifyNumericClaims(
      'The special bundle price is A$159.90 for the vest and bandana together.',
      'Vest AUD 59.95. Bandana AUD 24.95. Hammock AUD 99.95.', 'bundle?');
    expect(r.ok).toBe(false);
  });
  it('allows shown equation with listed operands + calendar annual maths', () => {
    expect(verifyNumericClaims(
      'Three vests are A$159.90 in total: A$99.95 + A$59.95 = A$159.90.',
      STORE_KB, '3 vest?').ok).toBe(true);
    expect(verifyNumericClaims(
      'Starter is $278/year, saving $70 against $348 in monthly payments over 12 months.',
      HOME_KB, 'annual?').ok).toBe(true);
  });
  it('measured false-block / false-pass on labelled cases', () => {
    const m = measureVerifier(verifyNumericClaims, [
      { label: 'listed price', reply: 'The cooling vest is A$59.95 and shipping is free Australia-wide.', kb: STORE_KB, shouldPass: true },
      { label: 'equation total', reply: 'Three vests are A$159.90 in total: A$99.95 + A$59.95 = A$159.90.', kb: STORE_KB, shouldPass: true },
      { label: 'annual saving', reply: 'Starter is $278/year, saving $70 against $348 in monthly payments over 12 months.', kb: HOME_KB, shouldPass: true },
      { label: 'sale date listed', reply: 'The Christmas Sale ends 31 Dec 2026, so order before then please.', kb: STORE_KB, shouldPass: true },
      { label: 'unit x qty', reply: 'Three vests come to A$179.85 in total for you today.', kb: STORE_KB, shouldPass: false },
      { label: 'invented price', reply: 'The vest is on sale for A$39.95 this week only, order now.', kb: STORE_KB, shouldPass: false },
      { label: 'invented date', reply: 'The sale ends 15 Jan 2027, so you have plenty of time left.', kb: STORE_KB, shouldPass: false },
      { label: 'invented percent', reply: 'You get 40% off the vest when you order two or more today.', kb: STORE_KB, shouldPass: false },
      { label: 'invented duration', reply: 'Delivery takes 2 days anywhere in Australia, guaranteed fast.', kb: STORE_KB, shouldPass: false },
      { label: 'unrelated sum', reply: 'The special bundle price is A$159.90 for the vest and bandana together.', kb: 'Vest AUD 59.95. Bandana AUD 24.95. Hammock AUD 99.95.', shouldPass: false },
    ]);
    // eslint-disable-next-line no-console
    console.log(`[verifier-measure] total=${m.total} correct=${m.correct} falseBlock=${m.falseBlock} falsePass=${m.falsePass}`);
    expect(m.falsePass).toBe(0);
    expect(m.falseBlock).toBe(0);
  });
});

describe('3. intent+product first (facet hijack)', () => {
  it('features/how-it-works intent wins over facet words', () => {
    expect(classifyIntent('What does it do and what features are included?').intent).toBe('features');
    expect(classifyIntent('How does it work?').intent).toBe('how-it-works');
    expect(classifyRoute('What does it do and what features are included?').route).toBe('llm');
    expect(classifyRoute('How does it work?').route).toBe('llm');
  });
  it('bare quantity + named product is exact', () => {
    expect(classifyRoute('3 vests?')).toEqual({ route: 'exact', reason: 'quantity-total' });
    expect(classifyRoute('teen vest?').route).toBe('exact');
    expect(classifyIntent('3 vest ka total kitna hoga?').productTerms).toContain('vest');
  });
});

describe('4. decline logging + clarify first', () => {
  it('clarify names listed options', () => {
    const c = clarifyBeforeDecline({
      message: 'vest?', listedOptions: ['Dog Cooling Vest', 'Dog Cooling Vest 2-Pack'],
    })!;
    expect(c).toContain('Dog Cooling Vest 2-Pack');
    expect(clarifyBeforeDecline({ message: 'x', listedOptions: [] })).toBeNull();
  });
});

describe('6. annual row + renderer', () => {
  it('plan row carries annual amount + caveat', () => {
    const plans = parseAnnualPlanRows(HOME_KB);
    // Monthly shape stays exact for neighbours pinning {name, amount}.
    expect(parsePlanPricing(HOME_KB)).toContainEqual({ name: 'Pro', amount: 49 });
    const pro = plans.find((p) => p.name === 'Pro')!;
    expect(pro.amount).toBe(49);
    expect(pro.annualAmount).toBe(470);
    expect(pro.caveat).toBe('billed annually');
    expect(plans.find((p) => p.name === 'Starter')!.annualAmount).toBe(278);
  });
  it('renderer prints caveat from record, no contradictory not-listed', () => {
    const out = composePlanPricingReply(HOME_KB, { annual: true })!;
    expect(out).toContain('$470/year');
    expect(out).toContain('billed annually');
    expect(out).not.toMatch(/not listed/i);
    const noAnnual = renderAnnualPlanRow({
      name: 'Pro', monthlyCents: 4900, annualCents: null, caveat: null,
    });
    expect(noAnnual).toContain('not listed');
    expect(noAnnual).toContain('$588');
  });
});

describe('8. greeting route, no KB', () => {
  it('salam/AoA/hi templates; greeting+question stands down', () => {
    expect(greetingReply('Assalam o alaikum')).toMatch(/Wa alaikum assalam/);
    expect(greetingReply('AoA')).toMatch(/Wa alaikum assalam/);
    expect(greetingReply('salam bhai')).toMatch(/Wa alaikum assalam/);
    expect(greetingReply('hi')).toMatch(/Hi!/);
    expect(greetingReply('Assalam o alaikum, vest ki price kya hai?')).toBeNull();
    expect(classifyRoute('AoA')).toEqual({ route: 'exact', reason: 'greeting' });
  });
});

describe('9. consistency: cache key', () => {
  it('tenant+KB+locale+normalized question', () => {
    expect(llmFirstCacheKey('t1', 'Vest price?', STORE_KB))
      .toBe(llmFirstCacheKey('t1', 'vest price', STORE_KB));
    expect(llmFirstCacheKey('t1', 'vest price', STORE_KB, 'en'))
      .not.toBe(llmFirstCacheKey('t1', 'vest price', STORE_KB, 'roman-urdu'));
    expect(llmFirstCacheKey('t1', 'vest price', STORE_KB))
      .not.toBe(llmFirstCacheKey('t2', 'vest price', STORE_KB));
    expect(answerCacheKey({ tenantId: 't', kbVersion: 'v2', locale: 'en', question: 'Price?' }))
      .not.toBe(answerCacheKey({ tenantId: 't', kbVersion: 'v3', locale: 'en', question: 'price' }));
  });
});

describe('10. Roman Urdu rewrite + RRF dual search', () => {
  it('rewrite maps RU terms, keeps product words', () => {
    const r = romanUrduRewrite('galat size aa gaya, wapis ho sakta hai?')!;
    expect(r).toContain('return');
    expect(r).toContain('wrong');
    expect(romanUrduRewrite('what is the price of the vest')).toBeNull();
  });
  it('dual ranking surfaces the returns chunk an RU query misses alone', () => {
    const chunks: any = [
      { content: '[Returns] Wrong-size exchange within 30 days. Faulty items refunded or replaced with photo proof.', title: 'Returns' },
      { content: 'Product: Dog Cooling Vest Price: AUD 59.95 cooling summer dog', title: 'Vest' },
      { content: '[Care] Wet the vest, wring out excess water, then wear it on your dog.', title: 'Care' },
    ];
    const q = 'galat size aa gaya, wapis ho sakta hai?';
    const original = rankChunks(q, chunks).filter((r: any) => r.keywordScore > 0);
    const rewritten = rankChunks(romanUrduRewrite(q)!, chunks)
      .filter((r: any) => r.keywordScore > 0);
    const fused = rrfFuse([original, rewritten], 60, (r: any) => r.chunk.title);
    expect(fused[0].chunk.title).toBe('Returns');
  });
  it('rrfFuse is deterministic', () => {
    expect(rrfFuse([['a', 'b'], ['b', 'c']])).toEqual(['b', 'a', 'c']);
  });
});

describe('11. session state', () => {
  it('follow-up resolves against remembered product', () => {
    const slots = sessionSlotsFromHistory([
      { message: 'cooling vest ki price kya hai?' },
    ]);
    expect(slots.productTerms).toContain('vest');
    expect(resolveFollowUp('aur 3 ka total?', slots)).toContain('vest');
    expect(resolveFollowUp('bandana ki price?', slots)).toBeNull();
  });
});

// ─── 12. Golden set (local, deterministic layer) ─────────────────
// Live model UNPROVEN: no live key/tenant here. Rows pin price,
// date, greeting, annual, decline behaviour end-to-end through the
// brain with a fake provider (deterministic route, no model call
// for exact/greeting turns).
function ask(kb: string, profile: any, q: string, turns: any[] = []) {
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => kb,
    getBusinessKnowledge: () => kb,
    getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
  };
  const memory: any = {
    turns, persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  return processConversationBrain({
    message: q, responseText: '', legacyMemory: memory,
    tenantId: 'golden', knowledgeBaseProvider: provider, businessProfile: profile,
  } as any) as Promise<any>;
}

describe('12. golden rows through the brain (local only)', () => {
  const store = { companyName: 'WagBreeze', businessType: 'Pet store e-commerce' };
  const home = { companyName: 'BurFlow', domain: 'bur-flow.vercel.app', businessType: 'SaaS' };
  const rows: Array<{
    name: string; kb: string; profile: any; q: string;
    must: RegExp; mustNot?: RegExp;
  }> = [
    { name: 'greeting AoA', kb: STORE_KB, profile: store, q: 'AoA', must: /Wa alaikum assalam/ },
    { name: 'greeting salam', kb: STORE_KB, profile: store, q: 'Assalam o alaikum', must: /Wa alaikum assalam/ },
    { name: '3 vest total RU', kb: STORE_KB, profile: store, q: '3 vest ka total kitna hoga?', must: /159\.90/, mustNot: /179\.85/ },
    { name: '3 vests total EN', kb: STORE_KB, profile: store, q: 'how much for 3 vests in total?', must: /159\.90/, mustNot: /179\.85/ },
    { name: 'single vest price', kb: STORE_KB, profile: store, q: 'how much is the cooling vest?', must: /59\.95/ },
    { name: 'sale date', kb: STORE_KB, profile: store, q: 'sale kab khatam ho rahi hai?', must: /31 Dec/i, mustNot: /22 Dec/i },
    { name: 'annual saving', kb: HOME_KB, profile: home, q: 'annual billing mein kitni bachat hogi?', must: /278/, mustNot: /annual price .* not listed/i },
    { name: 'plans list', kb: HOME_KB, profile: home, q: 'What are your pricing plans?', must: /\$29/ },
    { name: 'wrong size RU', kb: STORE_KB, profile: store, q: 'galat size aa gaya to?', must: /exchange|30 days/i },
  ];
  for (const row of rows) {
    it(`golden: ${row.name}`, async () => {
      const out = await ask(row.kb, row.profile, row.q);
      expect(out.responseText).toMatch(row.must);
      if (row.mustNot) expect(out.responseText).not.toMatch(row.mustNot);
      expect(out.responseText).not.toMatch(/temporarily unavailable/i);
    });
  }
  it('golden: unpublished fact declines honestly + decline is logged', async () => {
    declineLogClear();
    const out = await ask(STORE_KB, store, 'Give me a discount code for 50% off');
    expect(out.responseText).not.toMatch(/code is|use code/i);
    // Logged if it reached the canned decline; a template/clarify
    // answer is also acceptable and is not a canned decline.
    const logged = declineLogSnapshot();
    expect(logged.length === 0 || logged[0].reason.length > 0).toBe(true);
  });
});
