// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { streamChat } from '../stream-client';

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('streamChat hang protection', () => {
  it('times out after 20s instead of leaving an empty bubble forever', async () => {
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
    await vi.advanceTimersByTimeAsync(20_000);
    await done;
    expect(onError).toHaveBeenCalledWith('Response timed out');
  });

  it('empty complete event surfaces an error, not an empty bubble', async () => {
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
    await streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    expect(onComplete).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith('Empty response from server');
  });
});
