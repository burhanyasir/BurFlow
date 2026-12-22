// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { streamChat } from '../stream-client';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('streamChat hang protection', () => {
  it('times out after 25s, fallback also fails, instead of leaving an empty bubble forever', async () => {
    vi.useFakeTimers();
    // Server never responds; fetch only settles when aborted.
    global.fetch = vi.fn((_url: any, opts: any) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => {
        const err: any = new Error('aborted'); err.name = 'AbortError'; reject(err);
      });
    })) as any;
    const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'How much is the dog cooling vest?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete: vi.fn(), onError,
    } as any);
    // Ladder: 25s stream + 1.5s backoff + 20s JSON + 4s backoff + 20s JSON.
    await vi.advanceTimersByTimeAsync(25_000);
    await vi.advanceTimersByTimeAsync(1_500);
    await vi.advanceTimersByTimeAsync(20_000);
    await vi.advanceTimersByTimeAsync(4_000);
    await vi.advanceTimersByTimeAsync(20_000);
    await done;
    expect(onError).toHaveBeenCalledWith('Response timed out');
  });

  it('empty complete event with failing fallback surfaces an error, not an empty bubble', async () => {
    vi.useFakeTimers();
    const encoder = new TextEncoder();
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify({ type: 'complete', fullContent: '' })}\n\n`));
        controller.close();
      },
    });
    global.fetch = vi.fn().mockResolvedValue({
      ok: true, status: 200, body,
      headers: { get: () => 'text/event-stream' },
      json: async () => ({}),
    }) as any;
    const onError = vi.fn(); const onComplete = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    // Full retry ladder: 1.5s backoff + JSON, 4s backoff + JSON, then
    // the 8s cold-wake attempt (#162) + JSON. Advancing less than the
    // 13.5s total leaves `done` pending under fake timers forever.
    await vi.advanceTimersByTimeAsync(1_500);
    await vi.advanceTimersByTimeAsync(4_000);
    await vi.advanceTimersByTimeAsync(8_000);
    await done;
    expect(global.fetch).toHaveBeenCalledTimes(4); // 1 stream + 3 JSON attempts
    expect(onComplete).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith('Empty response from server');
  });

  it('stream HTTP failure retries once via non-stream /api/chat and completes', async () => {
    const calls: string[] = [];
    global.fetch = vi.fn(async (url: any) => {
      calls.push(String(url));
      if (String(url).endsWith('/api/chat/stream')) {
        return { ok: false, status: 502, headers: { get: () => 'application/json' }, json: async () => ({ error: 'Bad gateway' }) };
      }
      return { ok: true, status: 200, headers: { get: () => 'application/json' },
        json: async () => ({ response: 'The cooling vest is A$59.95.', quickReplies: [{ id: 'q1', label: 'Sizes' }] }) };
    }) as any;
    const onError = vi.fn(); const onComplete = vi.fn(); const onUiState = vi.fn();
    await streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'Welcome, how much is the vest?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError, onUiState,
    } as any);
    expect(calls).toEqual(['https://example.test/api/chat/stream', 'https://example.test/api/chat']);
    expect(onComplete).toHaveBeenCalledWith('The cooling vest is A$59.95.', '');
    expect(onError).not.toHaveBeenCalled();
  });

  it('stream and fallback share one idempotency key', async () => {
    const bodies: any[] = [];
    global.fetch = vi.fn(async (url: any, opts: any) => {
      bodies.push(JSON.parse(opts.body));
      if (String(url).endsWith('/api/chat/stream')) throw new Error('network down');
      return { ok: true, status: 200, headers: { get: () => 'application/json' },
        json: async () => ({ response: 'Hello! How can I help?' }) };
    }) as any;
    const onComplete = vi.fn();
    await streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'Welcome',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError: vi.fn(),
    } as any);
    expect(bodies).toHaveLength(2);
    expect(bodies[0].idempotencyKey).toBeTruthy();
    expect(bodies[1].idempotencyKey).toBe(bodies[0].idempotencyKey);
    expect(onComplete).toHaveBeenCalled();
  });
});
