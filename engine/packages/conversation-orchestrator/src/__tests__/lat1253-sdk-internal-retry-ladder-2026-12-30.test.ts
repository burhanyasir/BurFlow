import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';

// lat1253: the brain ladder already owns retry/fallback — first
// configured provider gets 6s of the 8s global budget, the second
// gets the 2s reserve (callLLMWithFallback). But the Groq and
// Anthropic SDK clients were constructed with only `timeout: 8000`,
// leaving the SDK default maxRetries=2 (groq-sdk 1.5.0 /
// @anthropic-ai/sdk 0.115.0 client.d.ts: "[opts.maxRetries=2]").
// On a fast 429/5xx the SDK therefore sleeps (honouring
// retry-after, sleep NOT abort-aware) and re-asks the SAME
// rate-limited provider up to twice inside the ladder budget, so
// the fallback provider — a different account that could answer
// immediately — is only reached after the first provider's whole
// 6s budget burns, squeezed into the 2s reserve. A rate-limited
// first provider must fail fast into the ladder instead.

const captured = vi.hoisted(() => ({
  groq: [] as Array<Record<string, unknown>>,
  anthropic: [] as Array<Record<string, unknown>>,
}));

vi.mock('groq-sdk', () => ({
  default: class {
    constructor(opts: Record<string, unknown>) {
      captured.groq.push(opts);
    }
    chat = { completions: { create: async () => ({ choices: [] }) } };
  },
}));

vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    constructor(opts: Record<string, unknown>) {
      captured.anthropic.push(opts);
    }
    messages = { create: async () => ({ content: [] }) };
  },
}));

const KEYS = [
  'GROQ_API_KEY', 'GROQ_API_KEY_2', 'GROQ_API_KEY_3', 'GROQ_API_KEY_4', 'GROQ_API_KEY_5',
  'ANTHROPIC_API_KEY',
] as const;

describe('lat1253 brain SDK clients do not retry inside the ladder budget', () => {
  const saved: Record<string, string | undefined> = {};

  beforeAll(async () => {
    captured.groq.length = 0;
    captured.anthropic.length = 0;
    for (const key of KEYS) saved[key] = process.env[key];
    process.env.GROQ_API_KEY = 'gsk_lat1253key1';
    process.env.GROQ_API_KEY_2 = 'gsk_lat1253key2';
    process.env.GROQ_API_KEY_3 = 'gsk_lat1253key3';
    process.env.GROQ_API_KEY_4 = 'gsk_lat1253key4';
    process.env.GROQ_API_KEY_5 = 'gsk_lat1253key5';
    process.env.ANTHROPIC_API_KEY = 'sk-ant-lat1253key1';
    vi.resetModules();
    await import('../conversation-brain');
  }, 60000);

  afterAll(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    vi.resetModules();
  });

  it('every Groq client is constructed with maxRetries 0 (ladder owns fallback)', () => {
    expect(captured.groq).toHaveLength(5);
    for (const opts of captured.groq) {
      expect(opts.maxRetries).toBe(0);
    }
  });

  it('the Anthropic client is constructed with maxRetries 0', () => {
    expect(captured.anthropic).toHaveLength(1);
    expect(captured.anthropic[0].maxRetries).toBe(0);
  });

  it('guard: per-client timeout stays 8000ms', () => {
    for (const opts of [...captured.groq, ...captured.anthropic]) {
      expect(opts.timeout).toBe(8000);
    }
  });
});
