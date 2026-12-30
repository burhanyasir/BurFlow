import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { OpenAIEmbeddingProvider } from '../embeddings/openai-embedder';

// lat1453: the embedder honoured a provider Retry-After with NO bound.
// A 429 carrying `retry-after: 3600` slept a full hour per attempt
// (retryCount 3 => up to 3h) inside embed()/embedQuery() — holding the
// knowledge queue worker (every later tenant document behind it) or a
// retrieval turn, with no error surfaced. A wait longer than the retry
// budget can only fail again if slept partially, and stalls everything
// if slept fully: fail fast with the provider error instead, so callers
// degrade (BM25-only retrieval) or mark the document failed visibly.

function rateLimited(retryAfterSeconds: string) {
  return {
    ok: false,
    status: 429,
    statusText: 'Too Many Requests',
    headers: new Headers({ 'retry-after': retryAfterSeconds }),
  } as unknown as Response;
}

function okEmbedding() {
  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    headers: new Headers(),
    json: async () => ({ data: [{ index: 0, embedding: [0.1, 0.2] }] }),
  } as unknown as Response;
}

describe('lat1453 embedder Retry-After bound', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

  it('fails fast instead of sleeping an hour-long Retry-After', async () => {
    const fetchMock = vi.fn(async () => rateLimited('3600'));
    vi.stubGlobal('fetch', fetchMock);
    const provider = new OpenAIEmbeddingProvider('test-key');

    const settled = provider.embedQuery('hello').then(
      () => 'resolved',
      (err: any) => `rejected:${err?.status}`,
    );
    // Advance only a minute of fake time: on the old code the promise
    // is still asleep (3600s), so this race reports 'pending'.
    await vi.advanceTimersByTimeAsync(60_000);
    const outcome = await Promise.race([settled, Promise.resolve('pending')]);
    expect(outcome).toBe('rejected:429');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('still honours a short Retry-After and then succeeds', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(rateLimited('1'))
      .mockResolvedValueOnce(okEmbedding());
    vi.stubGlobal('fetch', fetchMock);
    const provider = new OpenAIEmbeddingProvider('test-key');

    const promise = provider.embedQuery('hello');
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(promise).resolves.toEqual([0.1, 0.2]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('still retries a headerless 500 on the exponential ladder', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({
        ok: false, status: 500, statusText: 'Server Error', headers: new Headers(),
      } as unknown as Response)
      .mockResolvedValueOnce(okEmbedding());
    vi.stubGlobal('fetch', fetchMock);
    const provider = new OpenAIEmbeddingProvider('test-key');

    const promise = provider.embedQuery('hello');
    await vi.advanceTimersByTimeAsync(200);
    await expect(promise).resolves.toEqual([0.1, 0.2]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
