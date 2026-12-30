import { describe, expect, it } from 'vitest';
import {
  planRoute, escalationPlan, nextLadderAction, verifyRoutedReply,
  tenantCurrencyFromKb, estimateTurnCostUsd, withinTierCostCap,
  TenantBudgetLedger, ProviderCircuitBreaker, DEFAULT_TIER_MODELS,
  TIER_BUDGETS,
} from '../llm-routing';
import { goldenSeverity, criticalUpperBound } from '../pilot-policy';

// English pilot golden eval (2026-12-30): UK/Ireland commerce,
// paraphrases written for this file (not copied from existing
// suites — grep-verified at authoring). No live model call / no
// spend: this measures ROUTING + VERIFIER, the parts that decide
// which model may answer and whether its answer may ship. Live
// model quality still needs a paid-key A/B on the pilot cohort;
// claiming otherwise from canned replies would be fake proof.
//
// Fixture: a GBP outdoor shop (VAT-inclusive, UK+IE delivery).
const UK_KB = [
  'Product: Fell Runner Trail Shoes\nPrice: GBP 84.95\nAll prices include VAT.',
  'Product: Road Runner Shoes\nPrice: GBP 69.95\nAll prices include VAT.',
  'Product: Waterproof Jacket\nPrice: GBP 119.00\nAll prices include VAT.',
  '[Delivery] We deliver across the UK and Ireland. Standard delivery 2-4 business days, GBP 3.95, free over GBP 75.',
  '[Returns] Returns within 30 days, unworn with tags. Faulty items refunded or replaced.',
  '[Sizing] Trail shoes run half a size small; most customers size up.',
  '[Sale] Winter Sale ends 12 Jan 2027.',
].join('\n');

// [message, expected tier, language]
const GOLDEN: Array<[string, string, string?]> = [
  // exact: greetings / price / total / policy date / capture
  ['Hello', 'exact'],
  ['Morning, hope you are well', 'exact'],
  ['How much are the fell runners?', 'exact'],
  ["What's the damage for the waterproof jacket?", 'exact'],
  ['Two pairs of the trail shoes altogether, what does that come to?', 'exact'],
  ['Is VAT included in that price?', 'exact'],
  ['When does the winter sale end?', 'exact'],
  ['I want to order the jacket please', 'exact'],
  // fast: single-fact English
  ['Do you deliver to Belfast?', 'fast'],
  ['Can I send them back if they pinch?', 'fast'],
  ['Are the trail shoes waterproof?', 'fast'],
  ['How does ordering work on here?', 'fast'],
  ['Do the fell runners come in a wide fit?', 'fast'],
  ['Whereabouts are you based?', 'fast'],
  // fast: Roman Urdu single-fact
  ['Delivery kitne din mein ho jati hai?', 'fast', 'roman-urdu'],
  ['Wapsi ho sakti hai agar size theek na ho?', 'fast', 'roman-urdu'],
  // strong: comparison / recommendation / objection / multi-part
  ['Which is better for muddy fell runs, the trail shoes or the road runners?', 'strong'],
  ['I need something for winter commuting under a tight budget, what would you recommend?', 'strong'],
  ['That jacket feels too expensive compared with other shops, why should I buy it here?', 'strong'],
  ['Do you deliver to Dublin and also what happens if the size is wrong and can I exchange in store?', 'strong'],
  ['If I order today for a gift and it does not fit my brother, what happens then?', 'strong'],
  ['My shoes arrived damaged and nobody has replied to my email, this is really disappointing', 'strong'],
  // beta languages: strong only, no pilot claim
  ['هل توصلون إلى دبلن؟', 'strong', 'arabic'],
  ['کیا آپ ڈبلن ڈیلیوری کرتے ہیں؟', 'strong', 'urdu'],
];

describe('english pilot golden routing (UK/IE commerce paraphrases)', () => {
  it.each(GOLDEN)('%s -> %s', (message, tier, language) => {
    const plan = planRoute(message, { language: language || 'en' });
    expect(plan.tier).toBe(tier);
    if (tier === 'exact') {
      expect(plan.maxProviderCalls).toBe(0);
      expect(plan.estCostCapUsd).toBe(0);
    } else {
      expect(plan.maxProviderCalls).toBe(2);
      expect(plan.globalBudgetMs).toBeLessThanOrEqual(8_000);
    }
    if (language === 'arabic' || language === 'urdu') expect(plan.beta).toBe(true);
  });

  it('fast turns are cheaper and tighter than strong turns', () => {
    expect(TIER_BUDGETS.fast.contextMaxChars).toBeLessThan(TIER_BUDGETS.strong.contextMaxChars);
    expect(TIER_BUDGETS.fast.maxTokens).toBeLessThan(TIER_BUDGETS.strong.maxTokens);
    expect(TIER_BUDGETS.fast.firstAttemptMs).toBeLessThan(TIER_BUDGETS.strong.firstAttemptMs);
    const fast = planRoute('Do you deliver to Belfast?');
    const strong = planRoute('Which is better, trail or road, and why?');
    expect(estimateTurnCostUsd(DEFAULT_TIER_MODELS.groq.fast, fast.contextMaxChars, fast.maxTokens))
      .toBeLessThan(estimateTurnCostUsd(DEFAULT_TIER_MODELS.openrouter.strong, strong.contextMaxChars, strong.maxTokens));
    expect(withinTierCostCap(fast, DEFAULT_TIER_MODELS.groq.fast)).toBe(true);
    expect(withinTierCostCap(strong, DEFAULT_TIER_MODELS.openrouter.strong)).toBe(true);
    // An unpriced/expensive model cannot sneak into the fast tier.
    expect(withinTierCostCap(fast, 'some-unknown-frontier-model')).toBe(false);
  });
});

describe('routed verifier (pilot-critical bindings)', () => {
  const currency = tenantCurrencyFromKb(UK_KB);
  it('tenant currency is GBP from KB', () => expect(currency).toBe('GBP'));

  it('accepts a grounded GBP answer', () => {
    const v = verifyRoutedReply(
      'Yes, we deliver across the UK and Ireland in 2-4 business days for GBP 3.95, free over GBP 75.',
      UK_KB, 'Do you deliver to Belfast?', { tenantCurrency: currency });
    expect(v.ok).toBe(true);
  });

  it('rejects wrong-currency price (critical class)', () => {
    const v = verifyRoutedReply(
      'The fell runners are $84.95 including VAT, a great choice for muddy trails.',
      UK_KB, 'Tell me about the fell runners', { tenantCurrency: currency });
    expect(v.ok).toBe(false);
    expect(v.failures.join()).toMatch(/currency/);
    expect(goldenSeverity('wrong-product-price')).toBe('critical');
  });

  it('rejects invented price and invented next-day promise', () => {
    expect(verifyRoutedReply(
      'The jacket is GBP 99.00 and can be with you next-day guaranteed delivery.',
      UK_KB, 'Tell me about the jacket', { tenantCurrency: currency }).ok).toBe(false);
  });

  it('rejects a decline dressed as an answer', () => {
    expect(verifyRoutedReply(
      'I do not have that information, please connect you with the team.',
      UK_KB, 'Do you deliver to Belfast?', { tenantCurrency: currency }).ok).toBe(false);
  });

  it('rejects empty', () => {
    expect(verifyRoutedReply('', UK_KB, 'hi', {}).ok).toBe(false);
  });
});

describe('fallback ladder + budgets', () => {
  it('quality failure escalates fast->strong only with time left', () => {
    const fast = planRoute('Do you deliver to Belfast?');
    expect(nextLadderAction(fast, 'quality', 1, 1_000)).toBe('escalate-strong');
    expect(nextLadderAction(fast, 'quality', 1, 7_000)).toBe('deterministic');
    expect(nextLadderAction(fast, 'quality', 2, 1_000)).toBe('deterministic');
    expect(nextLadderAction(fast, 'provider-error', 1, 1_000)).toBe('next-provider');
    expect(nextLadderAction(fast, 'over-budget', 0, 0)).toBe('deterministic');
    const esc = escalationPlan(fast, 3_000);
    expect(esc?.tier).toBe('strong');
    expect(esc?.maxProviderCalls).toBe(1);
    expect(esc?.globalBudgetMs).toBe(5_000);
  });

  it('strong-first turns never escalate further', () => {
    const strong = planRoute('Which is better, trail or road, and why?');
    expect(escalationPlan(strong, 0)).toBeNull();
  });

  it('daily ledger caps estimated spend per tenant', () => {
    const ledger = new TenantBudgetLedger(0.01);
    expect(ledger.tryReserve('shop-a', 0.004)).toBe(true);
    expect(ledger.tryReserve('shop-a', 0.004)).toBe(true);
    expect(ledger.tryReserve('shop-a', 0.004)).toBe(false);
    expect(ledger.tryReserve('shop-b', 0.004)).toBe(true);
    expect(new TenantBudgetLedger(0).tryReserve('shop-a', 999)).toBe(true);
  });

  it('circuit breaker opens after 3 failures, then half-open by time', () => {
    const breaker = new ProviderCircuitBreaker(3, 60_000, 30_000);
    const t = 1_000_000;
    breaker.recordFailure('Groq:fast', t);
    breaker.recordFailure('Groq:fast', t + 1);
    expect(breaker.isOpen('Groq:fast', t + 2)).toBe(false);
    breaker.recordFailure('Groq:fast', t + 2);
    expect(breaker.isOpen('Groq:fast', t + 3)).toBe(true);
    expect(breaker.isOpen('Groq:fast', t + 40_000)).toBe(false);
    breaker.recordSuccess('Groq:fast');
    expect(breaker.isOpen('Groq:fast', t + 3)).toBe(false);
  });

  it('golden size honesty: rule-of-three bound is reported, not hidden', () => {
    // 22 routing cases passing does NOT prove <1% critical rate.
    expect(criticalUpperBound(GOLDEN.length)).toBeGreaterThan(0.1);
    expect(criticalUpperBound(300)).toBeLessThan(0.011);
  });
});

import { processConversationBrain, __setLlmFirstCallerForTests, __clearLlmRoutingStateForTests } from '../conversation-brain';
import { llmFirstCacheClear } from '../llm-first';

describe('brain ladder wiring (simulated model, no spend)', () => {
  function ask(message: string) {
    const provider: any = {
      hasOwnKnowledge: () => true,
      getRelevantKnowledge: async () => UK_KB,
      getBusinessKnowledge: () => UK_KB,
      getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
    };
    const memory: any = { turns: [], persona: 'unknown', funnelStage: 'greeting', buyingIntentDetected: false, objections: [], qualificationState: { questionsAskedCount: 0, completed: false }, repeatedPhraseCount: 0, topics: [] };
    return processConversationBrain({
      message, responseText: '', legacyMemory: memory,
      tenantId: 'uk-pilot-shop', knowledgeBaseProvider: provider,
      businessProfile: { companyName: 'Fell & Road', businessType: 'ecommerce' },
    } as any) as Promise<any>;
  }

  it('fast quality failure escalates once to strong; invented $ never ships', async () => {
    llmFirstCacheClear(); __clearLlmRoutingStateForTests();
    const tiers: string[] = [];
    __setLlmFirstCallerForTests(async (_sys, _msgs, plan) => {
      tiers.push(plan?.tier || 'legacy');
      return plan?.tier === 'strong'
        ? 'Yes, we deliver across the UK and Ireland, including Belfast, in 2-4 business days for GBP 3.95, free over GBP 75.'
        : 'Sure, delivery to Belfast is $3.95 and arrives tomorrow guaranteed.';
    });
    try {
      const out = await ask('Do you deliver to Belfast?');
      expect(tiers).toEqual(['fast', 'strong']);
      expect(out.responseText).toMatch(/GBP 3\.95/);
      expect(out.responseText).not.toMatch(/\$/);
    } finally { __setLlmFirstCallerForTests(null); llmFirstCacheClear(); }
  });

  it('exact price turn never calls the model', async () => {
    llmFirstCacheClear(); __clearLlmRoutingStateForTests();
    let calls = 0;
    __setLlmFirstCallerForTests(async () => { calls++; return 'GBP 1.00 invented'; });
    try {
      const out = await ask('How much are the fell runners?');
      expect(calls).toBe(0);
      expect(out.responseText).not.toMatch(/invented/);
    } finally { __setLlmFirstCallerForTests(null); llmFirstCacheClear(); }
  });
});

import {
  paidLlmEnabled, resolveTierModel, RouteLogger,
  languageViaLlmInstruction, serverWrittenFacts,
} from '../llm-routing';

describe('free now, paid slot gated off (Burhan 2026-12-30)', () => {
  it('paid strong models are OFF by default, ON only via env', () => {
    expect(paidLlmEnabled({})).toBe(false);
    expect(resolveTierModel('openrouter', 'strong', {})).toBe('openai/gpt-4o-mini');
    expect(resolveTierModel('anthropic', 'strong', {})).toBe('claude-3-haiku-20240307');
    expect(resolveTierModel('gemini', 'strong', {})).toBe('gemini-1.5-flash');
    expect(resolveTierModel('openrouter', 'strong', { BURFLOW_PAID_LLM: 'on' })).toBe('openai/gpt-4o');
    expect(resolveTierModel('anthropic', 'strong', { BURFLOW_PAID_LLM: 'on' })).toBe('claude-3-5-sonnet-20241022');
    // Operator-chosen paid model also waits for the gate.
    expect(resolveTierModel('groq', 'strong', { BURFLOW_MODEL_STRONG_GROQ: 'paid-model-x' }))
      .toBe('llama-3.1-8b-instant');
    expect(resolveTierModel('groq', 'strong',
      { BURFLOW_PAID_LLM: 'on', BURFLOW_MODEL_STRONG_GROQ: 'paid-model-x' })).toBe('paid-model-x');
  });

  it('per-route logging summarises cost/latency by tier, no message text', () => {
    const logger = new RouteLogger(10);
    logger.record({ at: 1, tenantId: 'shop', tier: 'fast', provider: 'Groq', model: 'llama-3.1-8b-instant', paid: false, language: 'en', latencyMs: 800, estCostUsd: 0.0002, outcome: 'ok' });
    logger.record({ at: 2, tenantId: 'shop', tier: 'strong', provider: 'Groq', model: 'llama-3.1-8b-instant', paid: false, language: 'en', latencyMs: 2000, estCostUsd: 0.0005, outcome: 'provider-error' });
    const summary = logger.summary();
    expect(summary.fast.calls).toBe(1);
    expect(summary.fast.avgLatencyMs).toBe(800);
    expect(summary.strong.errors).toBe(1);
    expect(JSON.stringify(logger.snapshot())).not.toMatch(/Belfast|message/);
  });

  it('language via LLM instruction mirrors visitor, Roman stays Roman', () => {
    const instruction = languageViaLlmInstruction();
    expect(instruction).toMatch(/same language the visitor/);
    expect(instruction).toMatch(/Roman Urdu \(Latin script/);
    expect(instruction).toMatch(/Arabic/);
  });

  it('server writes product prices, model price sentence removed', () => {
    const out = serverWrittenFacts(
      'The fell runner trail shoes are great in mud. The trail shoes cost GBP 69.95 today.',
      UK_KB, 'Tell me about the fell runner trail shoes');
    // 69.95 is the ROAD runner price (wrong-product binding):
    // server replaces it with the trail shoe canonical line.
    expect(out.factsWritten.join()).toMatch(/Fell Runner Trail Shoes: GBP 84\.95/);
    expect(out.reply).toMatch(/GBP 84\.95/);
    expect(out.reply).not.toMatch(/69\.95/);
    expect(out.reply).toMatch(/VAT/);
  });

  it('verified delivery charge is not rewritten as a product price', () => {
    const out = serverWrittenFacts(
      'Yes, we deliver to Belfast in 2-4 business days for GBP 3.95, free over GBP 75.',
      UK_KB, 'Do you deliver to Belfast?');
    expect(out.reply).toMatch(/GBP 3\.95/);
    expect(out.factsWritten).toEqual([]);
  });
});
