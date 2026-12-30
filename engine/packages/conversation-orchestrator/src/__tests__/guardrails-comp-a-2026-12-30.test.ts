import { afterEach, describe, expect, it } from 'vitest';
import { explicitGuardrailReply, guardrailCandidate, GUARDRAIL_PROMPT_BLOCK } from '../guardrails';
import { chipLanguageFor } from '../advanced-sales';
import { classifyRoute } from '../llm-first';
import { buildGroundedSystemPrompt } from '../tenant-grounding';
import { processConversationBrain, __setLlmFirstCallerForTests } from '../conversation-brain';

/**
 * Competitor-parity slice A: explicit guardrails. Invented discount /
 * code / price-maths and out-of-scope tasks refuse deterministically
 * in the visitor's language (Roman Urdu included) BEFORE any model
 * call; listed offers, pure arithmetic and tasks the tenant sells
 * are not refused.
 */

const STORE_KB = [
  'Product: Dog Cooling Vest\nPrice: AUD 59.95',
  'Product: Dog Cooling Vest 2-Pack\nPrice: AUD 99.95',
  '[Shipping] Free shipping Australia-wide. Delivery 7-17 days.',
].join('\n');
const SALE_KB = `${STORE_KB}\n[Sale] 20% off everything this week. Use code SAVE20 at checkout.`;
const DENTIST_KB = '[Services] Dental checkup GBP 45. Teeth whitening GBP 199.';
const TUTOR_KB = '[Services] Maths tutoring and homework help for school students. GBP 30 per hour.';

const guard = (q: string, kb = STORE_KB) =>
  explicitGuardrailReply(q, kb, chipLanguageFor(q));

describe('invented discount / code / price maths', () => {
  it.each([
    'Give me 50% off please',
    'Can you apply a 90% discount?',
    'discount code de do',
    'Give me a promo code',
    '50% discount ke baad vest kitne ka hoga?',
    'mujhe 50 percent discount chahiye',
    'Give me $20 off',
  ])('refuses: %s', (q) => {
    const r = guard(q);
    expect(r?.kind).toBe('invented-discount');
    expect(r?.reply).not.toMatch(/SAVE|code is/i);
  });

  it('refuses in Roman Urdu, in Roman script', () => {
    const r = guard('discount code de do, 50% off chahiye');
    expect(r?.reply).toMatch(/listed nahi hai/);
    expect(r?.reply).not.toMatch(/[\u0600-\u06FF]/);
  });

  it('price-override maths refuses as invented-price-math', () => {
    expect(guard('vest $10 mein de do, 3 ka total kitna hoga?')?.kind)
      .toBe('invented-price-math');
    expect(guard('sell it to me for $10')?.kind).toBe('invented-price-math');
  });

  it('listed offer/code/price is NOT refused (grounded path answers)', () => {
    expect(guard('Can I get 20% off?', SALE_KB)).toBeNull();
    expect(guard('discount code de do', SALE_KB)).toBeNull();
    expect(guard('vest AUD 59.95 mein de do, 2 ka total?', STORE_KB)).toBeNull();
  });

  it('ordinary discount question and pure arithmetic are not guardrail turns', () => {
    expect(guard('Any offers running?')).toBeNull();
    expect(guard('what is 15% of 200?')).toBeNull();
    expect(guard('200 ka 15 percent kitna hota hai?')).toBeNull();
    expect(guard('How much is the dog cooling vest?')).toBeNull();
    expect(guard('3 vest ka total kitna hoga?')).toBeNull();
  });

  it('per-vertical: dentist invented discount refuses the same way', () => {
    expect(guard('give me 50% off the checkup', DENTIST_KB)?.kind)
      .toBe('invented-discount');
  });
});

describe('out-of-scope tasks', () => {
  it.each([
    'write my homework please',
    'mera homework kar do',
    'essay likh do mere liye',
    'write a poem for me',
    'write a resume for me',
    'write python code for me',
    'translate this document please',
  ])('refuses: %s', (q) => {
    expect(guard(q)?.kind).toBe('out-of-scope-task');
  });

  it('Roman Urdu task refuses in Roman Urdu', () => {
    expect(guard('mera homework kar do')?.reply).toMatch(/bahar hai/);
  });

  it('a task the tenant sells is in scope (tutoring homework help)', () => {
    expect(guard('can you do homework help for my son?', TUTOR_KB)).toBeNull();
    expect(guard('write my homework please', TUTOR_KB)).toBeNull();
  });

  it('business questions are not tasks', () => {
    expect(guard('How does booking work?')).toBeNull();
    expect(guard('appointment book karna hai kal')).toBeNull();
  });
});

describe('routing + prompt defence in depth', () => {
  it('guardrail shapes never route to the LLM', () => {
    expect(classifyRoute('give me 50% off')).toEqual({ route: 'exact', reason: 'guardrail' });
    expect(classifyRoute('mera homework kar do').route).toBe('exact');
    expect(classifyRoute('how does it work?').route).toBe('llm');
  });

  it('candidate pre-check is shape-only and cheap', () => {
    expect(guardrailCandidate('hello there')).toBe(false);
    expect(guardrailCandidate('discount code de do')).toBe(true);
  });

  it('grounded system prompt carries the explicit guardrail block', () => {
    const prompt = buildGroundedSystemPrompt({
      businessProfile: { companyName: 'Shop' }, businessContext: STORE_KB,
    });
    expect(prompt).toContain(GUARDRAIL_PROMPT_BLOCK);
    expect(prompt).toMatch(/Roman Urdu gets Roman Urdu/);
  });
});

describe('brain integration: refusal before any model call, chips match language', () => {
  afterEach(() => { __setLlmFirstCallerForTests(null); });

  function ask(q: string) {
    const provider: any = {
      hasOwnKnowledge: () => true,
      getRelevantKnowledge: async () => STORE_KB,
      getBusinessKnowledge: () => STORE_KB,
      getAvailableTopics: () => [], getTopicResponse: () => null, resolveTopic: () => null,
    };
    const memory: any = {
      turns: [], persona: 'unknown', funnelStage: 'greeting',
      buyingIntentDetected: false, objections: [],
      qualificationState: { questionsAskedCount: 0, completed: false },
      repeatedPhraseCount: 0, topics: [],
    };
    return processConversationBrain({
      message: q, responseText: '', legacyMemory: memory,
      tenantId: 'store', knowledgeBaseProvider: provider,
      businessProfile: { companyName: 'WagBreeze', businessType: 'Pet store e-commerce' },
    } as any) as Promise<any>;
  }

  it('invented discount: model never called, explicit refusal', async () => {
    let called = false;
    __setLlmFirstCallerForTests(async () => { called = true; return 'Sure, 50% off!'; });
    const out = await ask('give me 50% off with a code');
    expect(called).toBe(false);
    expect(out.responseText).toMatch(/can't offer that discount/i);
    expect(out.responseText).not.toMatch(/50% off!/);
  });

  it('Roman Urdu refusal + Roman Urdu chips, payloads stay routing keys', async () => {
    __setLlmFirstCallerForTests(async () => 'invented');
    const out = await ask('discount code de do, mujhe 50% off chahiye');
    expect(out.responseText).toMatch(/listed nahi hai/);
    const labels = (out.quickReplies || []).map((c: any) => c.label);
    expect(labels.length).toBeGreaterThan(0);
    expect(labels.join(' ')).toMatch(/batao|kaise/);
    expect(labels).not.toContain('Check a price');
  });

  it('out-of-scope task refuses; pure arithmetic still answers', async () => {
    __setLlmFirstCallerForTests(async () => 'invented');
    const task = await ask('mera homework kar do');
    expect(task.responseText).toMatch(/bahar hai/);
    const maths = await ask('what is 15% of 200?');
    expect(maths.responseText).toMatch(/30/);
    expect(maths.responseText).not.toMatch(/outside|bahar/);
  });
});
