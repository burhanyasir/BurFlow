import { describe, expect, it } from 'vitest';
import {
  classifyModelTask, planModelAttempts, ModelHealth,
  verifierRepairInstruction, type ModelCandidate,
} from '../model-router';

/**
 * Multi-model routing (2026-12-30 pivot): English pilot quality —
 * simple general questions go to the fast/cheap model, complex /
 * comparison / Arabic-beta questions to the quality model, a
 * rate-limited account cools down instead of burning every turn's
 * reserve, and a verifier failure repairs on a different model.
 */
const CANDS: ModelCandidate[] = [
  { id: 'groq-1:fast', provider: 'groq', account: 'groq-1', model: 'llama-3.1-8b-instant', tier: 'fast', costUnits: 1, latencyClassMs: 1200, quality: 0.78 },
  { id: 'groq-1:quality', provider: 'groq', account: 'groq-1', model: 'groq-quality-x', tier: 'quality', costUnits: 4, latencyClassMs: 2160, quality: 0.90 },
  { id: 'openrouter-1:fast', provider: 'openrouter', account: 'openrouter-1', model: 'openai/gpt-4o-mini', tier: 'fast', costUnits: 2, latencyClassMs: 1800, quality: 0.86 },
  { id: 'openrouter-1:quality', provider: 'openrouter', account: 'openrouter-1', model: 'or-quality-x', tier: 'quality', costUnits: 8, latencyClassMs: 3240, quality: 0.97 },
  { id: 'anthropic-1:fast', provider: 'anthropic', account: 'anthropic-1', model: 'claude-haiku', tier: 'fast', costUnits: 3, latencyClassMs: 2000, quality: 0.88 },
];

describe('classifyModelTask', () => {
  it('simple English general question is general (fast/cheap)', () => {
    expect(classifyModelTask({ message: 'How does delivery work?' }).task).toBe('general');
    expect(classifyModelTask({ message: 'Do you ship to Ireland?' }).task).toBe('general');
  });
  it('comparison / recommendation / multi-part is complex', () => {
    expect(classifyModelTask({ message: 'Which is better, the vest or the mat?' }).task).toBe('complex');
    expect(classifyModelTask({ message: 'Compare the two hammocks. And also, how long is delivery?' }).task).toBe('complex');
    expect(classifyModelTask({ message: 'What size should I get? Is it washable?' }).task).toBe('complex');
  });
  it('large context and Arabic beta are complex', () => {
    expect(classifyModelTask({ message: 'Tell me about this', contextChars: 9000 }).task).toBe('complex');
    expect(classifyModelTask({ message: 'ما سعر سترة التبريد؟', language: 'arabic' }).task).toBe('complex');
  });
  it('Roman Urdu simple stays general', () => {
    expect(classifyModelTask({ message: 'delivery kaise hoti hai?', language: 'roman-urdu' }).task).toBe('general');
  });
});

describe('planModelAttempts', () => {
  it('general: cheapest/fastest first, one per account, cap 2', () => {
    const plan = planModelAttempts(CANDS, 'general');
    expect(plan.map((p) => p.id)).toEqual(['groq-1:fast', 'openrouter-1:fast']);
  });
  it('complex: quality model first', () => {
    const plan = planModelAttempts(CANDS, 'complex');
    expect(plan[0].tier).toBe('quality');
    expect(plan[0].id).toBe('groq-1:quality'); // quality tier, cheaper/faster of the two quality models
    expect(plan).toHaveLength(2);
  });
  it('operator pin wins, others remain as fallback', () => {
    const plan = planModelAttempts(CANDS, 'general', { pin: 'anthropic' });
    expect(plan[0].provider).toBe('anthropic');
    expect(plan[1].provider).not.toBe('anthropic');
  });
  it('429 cooldown sinks the account below healthy ones', () => {
    const health = new ModelHealth();
    health.recordFailure('groq-1', 429, 1000);
    const plan = planModelAttempts(CANDS, 'general', { health, now: 2000 });
    expect(plan[0].account).not.toBe('groq-1');
    // After cooldown expiry it returns.
    const later = planModelAttempts(CANDS, 'general', { health, now: 1000 + 61_000 });
    expect(later[0].id).toBe('groq-1:fast');
  });
  it('cooldown never removes the only account', () => {
    const health = new ModelHealth();
    health.recordFailure('groq-1', 429, 1000);
    const plan = planModelAttempts(CANDS.slice(0, 2), 'general', { health, now: 2000 });
    expect(plan).toHaveLength(1);
    expect(plan[0].account).toBe('groq-1');
  });
  it('observed slow latency sinks a provider', () => {
    const health = new ModelHealth();
    health.recordSuccess('groq-1', 9000);
    health.recordSuccess('openrouter-1', 900);
    const plan = planModelAttempts(CANDS, 'general', { health });
    expect(plan[0].account).toBe('openrouter-1');
  });
  it('verifier repair: third attempt may reuse account with quality model', () => {
    const plan = planModelAttempts(CANDS.slice(0, 2), 'general', {
      maxAttempts: 3, allowSameAccountRetry: true,
    });
    expect(plan.map((p) => p.id)).toEqual(['groq-1:fast', 'groq-1:quality']);
  });
  it('no same-model repeat in repair plan', () => {
    const same: ModelCandidate[] = [
      CANDS[0],
      { ...CANDS[0], id: 'groq-1:quality', tier: 'quality' },
    ];
    const plan = planModelAttempts(same, 'general', {
      maxAttempts: 3, allowSameAccountRetry: true,
    });
    expect(plan).toHaveLength(1);
  });
});

describe('ModelHealth', () => {
  it('two non-429 failures cool down, success resets', () => {
    const h = new ModelHealth();
    h.recordFailure('a', 500, 0);
    expect(h.isCoolingDown('a', 1000)).toBe(false);
    h.recordFailure('a', 500, 0);
    expect(h.isCoolingDown('a', 1000)).toBe(true);
    h.recordSuccess('a', 800);
    expect(h.isCoolingDown('a', 1000)).toBe(false);
    expect(h.observedLatencyMs('a')).toBe(800);
  });
});

describe('verifierRepairInstruction', () => {
  it('names unverified claims, bounded', () => {
    const note = verifierRepairInstruction(['A$179.85', '20%']);
    expect(note).toContain('A$179.85');
    expect(note).toMatch(/not in the business knowledge/);
  });
});
