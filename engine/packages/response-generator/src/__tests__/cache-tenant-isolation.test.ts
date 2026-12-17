import { describe, it, expect } from 'vitest';
import { ResponseCache } from '../cache';
import { GeneratorInput, GeneratorOutput } from '../types';

function makeInput(overrides: Partial<GeneratorInput> = {}): GeneratorInput {
  return {
    tenantId: 'tenant-a',
    message: 'What is the price?',
    conversationHistory: [],
    persona: 'unknown',
    intent: 'pricing',
    buyingIntent: { detected: false, confidence: 0 },
    leadScore: 0,
    conversationScore: 0,
    qualificationState: { completed: false, progress: 0, answeredQuestions: [] },
    sentiment: { polarity: 0, frustration: 'low', urgency: 'low', trend: 'stable' },
    trustSignals: [],
    recoveryState: { needsRecovery: false },
    abandonmentRisk: { level: 'low', score: 0 },
    contextStack: {},
    knowledgeResults: [{ title: 'Pricing', content: 'The vest is A$59.95.' }],
    currentCta: { primaryCTA: 'buy', label: 'Order now', link: 'https://tenant-a.example/order' },
    quickReplies: [],
    funnelStage: 'discovery',
    objections: [],
    topics: [],
    ...overrides,
  };
}

function makeOutput(response: string): GeneratorOutput {
  return {
    response,
    updatedCta: { primaryCTA: 'buy', label: 'Order now', link: 'https://tenant-a.example/order' },
    suggestedQuickReplies: [],
    confidence: 0.9,
    safetyFlags: [],
    reasoning: {
      tone: 'neutral', salesPressure: 'low', knowledgeReferenced: [],
      ctaTiming: 'now', followUpSupported: true,
    },
  };
}

describe('ResponseCache tenant isolation', () => {
  it('never serves tenant A cached answer to tenant B (identical input otherwise)', () => {
    const cache = new ResponseCache({ enabled: true, ttlMs: 60_000, maxEntries: 100 });
    const inputA = makeInput({ tenantId: 'tenant-a' });
    const inputB = makeInput({ tenantId: 'tenant-b' });
    cache.set(inputA, makeOutput('Tenant A answer: A$59.95'));
    expect(cache.get(inputB)).toBeNull();
    expect(cache.get(inputA)?.response).toBe('Tenant A answer: A$59.95');
  });

  it('keeps separate entries per tenant for the same question', () => {
    const cache = new ResponseCache({ enabled: true, ttlMs: 60_000, maxEntries: 100 });
    cache.set(makeInput({ tenantId: 'tenant-a' }), makeOutput('A answer'));
    cache.set(makeInput({ tenantId: 'tenant-b' }), makeOutput('B answer'));
    expect(cache.get(makeInput({ tenantId: 'tenant-a' }))?.response).toBe('A answer');
    expect(cache.get(makeInput({ tenantId: 'tenant-b' }))?.response).toBe('B answer');
    expect(cache.stats().size).toBe(2);
  });

  it('fail-closed: input without tenantId is never cached or served', () => {
    const cache = new ResponseCache({ enabled: true, ttlMs: 60_000, maxEntries: 100 });
    const unscoped = makeInput({ tenantId: undefined });
    cache.set(unscoped, makeOutput('unscoped answer'));
    expect(cache.stats().size).toBe(0);
    expect(cache.get(unscoped)).toBeNull();
    // And an unscoped lookup must not hit a scoped entry either.
    cache.set(makeInput({ tenantId: 'tenant-a' }), makeOutput('A answer'));
    expect(cache.get(unscoped)).toBeNull();
    expect(cache.get(makeInput({ tenantId: '  ' }))).toBeNull();
  });

  it('does not collide on long knowledge/history that share a prefix', () => {
    const cache = new ResponseCache({ enabled: true, ttlMs: 60_000, maxEntries: 100 });
    const prefix = 'x'.repeat(300);
    const one = makeInput({ knowledgeResults: [{ title: 'Doc', content: `${prefix} price A$10` }] });
    const two = makeInput({ knowledgeResults: [{ title: 'Doc', content: `${prefix} price A$99` }] });
    cache.set(one, makeOutput('A$10 answer'));
    expect(cache.get(two)).toBeNull();
    expect(cache.get(one)?.response).toBe('A$10 answer');
  });

  it('CTA links are part of the key (cached output echoes them)', () => {
    const cache = new ResponseCache({ enabled: true, ttlMs: 60_000, maxEntries: 100 });
    cache.set(makeInput(), makeOutput('answer'));
    const otherCta = makeInput({
      currentCta: { primaryCTA: 'buy', label: 'Order now', link: 'https://other.example/order' },
    });
    expect(cache.get(otherCta)).toBeNull();
  });
});
