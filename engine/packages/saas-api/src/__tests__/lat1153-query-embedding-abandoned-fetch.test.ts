import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';
import { embeddingProviderFromEnv } from '../utils/knowledge-indexing';

// lat1153: embedQuery raced the provider fetch at 800ms but never
// aborted it — the abandoned fetch kept its socket (and provider
// quota) for the full 30s indexing timeout, and its result was
// discarded uncached. There was also no single-flight and no
// negative cache, so concurrent identical questions each fired a
// provider fetch, and while the provider was slow/down EVERY chat
// turn paid the full 800ms wait before keyword ranking answered,
// plus a console.error per turn.

const repoStub = { findByTenant: () => [] } as any;
const ENV_KEYS = ['OPENROUTER_API_KEY', 'OPENAI_API_KEY', 'EMBEDDING_MODEL'] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k]; }
  process.env.OPENROUTER_API_KEY = 'sk-or-lat1153-test-key';
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
  vi.unstubAllGlobals();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function makeEmbedQuery() {
  const provider = new DbKnowledgeBaseProvider(repoStub, undefined, undefined, undefined, null);
  return (provider as any).embedQuery.bind(provider) as (q: string) => Promise<number[] | null>;
}

const okResponse = (vector: number[]) => ({
  ok: true,
  status: 200,
  json: async () => ({ data: [{ index: 0, embedding: vector }] }),
});

describe('lat1153 query-embedding timeout ladder', () => {
  it('timeout aborts the provider fetch instead of abandoning it for 30s', async () => {
    vi.useFakeTimers();
    const signals: AbortSignal[] = [];
    vi.stubGlobal('fetch', vi.fn((_url: string, init: any) => {
      signals.push(init.signal);
      // Hung provider socket: settles only if aborted.
      return new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => {
          const err = new Error('aborted'); err.name = 'AbortError'; reject(err);
        });
      });
    }));
    const embedQuery = makeEmbedQuery();
    const pending = embedQuery('cooling vest price?');
    await vi.advanceTimersByTimeAsync(800);
    await expect(pending).resolves.toBeNull();
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(true);
  });

  it('a failed query embed is negative-cached briefly, then retries', async () => {
    vi.useFakeTimers();
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => {
      calls++;
      return { ok: false, status: 503, json: async () => ({}) };
    }));
    const embedQuery = makeEmbedQuery();
    await expect(embedQuery('delivery time?')).resolves.toBeNull();
    expect(calls).toBe(1);
    // Repeat turns inside the negative window answer keyword-only
    // immediately — no second provider fetch, no 800ms wait.
    await expect(embedQuery('delivery time?')).resolves.toBeNull();
    await expect(embedQuery('delivery time?')).resolves.toBeNull();
    expect(calls).toBe(1);
    // A different question is not blocked by this one's failure.
    await expect(embedQuery('size chart?')).resolves.toBeNull();
    expect(calls).toBe(2);
    // After the window the provider is retried (recovery is seen).
    await vi.advanceTimersByTimeAsync(31_000);
    await expect(embedQuery('delivery time?')).resolves.toBeNull();
    expect(calls).toBe(3);
  });

  it('concurrent identical questions join one provider fetch', async () => {
    let calls = 0;
    let release!: (v: any) => void;
    vi.stubGlobal('fetch', vi.fn(() => {
      calls++;
      return new Promise((resolve) => { release = resolve; });
    }));
    const embedQuery = makeEmbedQuery();
    const all = Promise.all([
      embedQuery('price?'), embedQuery('price?'), embedQuery('price?'),
    ]);
    release(okResponse([0.1, 0.2, 0.3]));
    await expect(all).resolves.toEqual([[0.1, 0.2, 0.3], [0.1, 0.2, 0.3], [0.1, 0.2, 0.3]]);
    expect(calls).toBe(1);
  });

  it('guard: success still caches and distinct queries embed separately', async () => {
    let calls = 0;
    vi.stubGlobal('fetch', vi.fn(async () => { calls++; return okResponse([1, 0]); }));
    const embedQuery = makeEmbedQuery();
    await expect(embedQuery('cats')).resolves.toEqual([1, 0]);
    await expect(embedQuery('cats')).resolves.toEqual([1, 0]);
    await expect(embedQuery('dogs')).resolves.toEqual([1, 0]);
    expect(calls).toBe(2);
  });

  it('guard: indexing embed without a caller signal still bounds at 30s and returns vectors', async () => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: any) => {
      signals.push(init.signal);
      return okResponse([0.5]);
    }));
    const embed = embeddingProviderFromEnv();
    expect(embed).not.toBeNull();
    await expect(embed!(['chunk text'])).resolves.toEqual([[0.5]]);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(signals[0].aborted).toBe(false);
  });
});
