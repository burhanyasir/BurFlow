import { describe, it, expect, vi, afterEach } from 'vitest';
import { OpenAIAdapter } from '../providers/openai';
import { ResponseGenerator } from '../generator';
import { GeneratorInput } from '../types';

// lat1353: the OpenAI adapter ran its OWN retry loop (4 attempts, zero
// backoff — the 429/5xx branches `continue` past the sleep in the catch)
// INSIDE ResponseGenerator's retry loop (3 adapter calls, 500/1000ms
// backoff). One rate-limited turn therefore fired up to 12 fetches at the
// already-overloaded provider before the honest fallback served, while
// the Anthropic/OpenRouter/Local adapters fail fast and let the
// generator own retry. Retry ownership must live in ONE layer.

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
  } as GeneratorInput;
}

const config = { model: 'gpt-4o-mini', temperature: 0.7, maxTokens: 256, apiKey: 'test-key' };

function errorResponse(status: number) {
  return {
    ok: false,
    status,
    text: async () => 'overloaded',
    json: async () => ({}),
  } as unknown as Response;
}

function okResponse() {
  return {
    ok: true,
    status: 200,
    text: async () => '',
    json: async () => ({
      choices: [{ message: { content: JSON.stringify({ response: 'The vest is A$59.95.' }) } }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }),
  } as unknown as Response;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('lat1353 OpenAI adapter nested retry', () => {
  it('adapter fails fast on 429 (one fetch) with ERR_LLM_OVERLOADED for the generator layer', async () => {
    const fetchMock = vi.fn(async () => errorResponse(429));
    vi.stubGlobal('fetch', fetchMock);
    const adapter = new OpenAIAdapter('https://api.openai.com/v1');
    await expect(adapter.generate(makeInput(), config)).rejects.toMatchObject({
      code: 'ERR_LLM_OVERLOADED',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('adapter fails fast on 5xx (one fetch) with ERR_LLM_PROVIDER_UNAVAILABLE', async () => {
    const fetchMock = vi.fn(async () => errorResponse(503));
    vi.stubGlobal('fetch', fetchMock);
    const adapter = new OpenAIAdapter('https://api.openai.com/v1');
    await expect(adapter.generate(makeInput(), config)).rejects.toMatchObject({
      code: 'ERR_LLM_PROVIDER_UNAVAILABLE',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('generator still retries a transient 429 and succeeds (retry lives in one layer)', async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => (++calls === 1 ? errorResponse(429) : okResponse()));
    vi.stubGlobal('fetch', fetchMock);
    const generator = new ResponseGenerator({ cache: { enabled: false, ttlMs: 0, maxEntries: 0 } });
    const out = await generator.generate(makeInput());
    expect(out.response).toContain('A$59.95');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  }, 10000);

  it('guard: non-retryable 4xx still throws immediately, success path unchanged', async () => {
    const fetchMock = vi.fn(async () => errorResponse(400));
    vi.stubGlobal('fetch', fetchMock);
    const adapter = new OpenAIAdapter('https://api.openai.com/v1');
    await expect(adapter.generate(makeInput(), config)).rejects.toMatchObject({
      code: 'ERR_LLM_INFERENCE_FAILURE',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const okMock = vi.fn(async () => okResponse());
    vi.stubGlobal('fetch', okMock);
    const out = await adapter.generate(makeInput(), config);
    expect(out.response).toContain('A$59.95');
    expect(okMock).toHaveBeenCalledTimes(1);
  });
});
