// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { streamChat } from '../stream-client';

// Live 2026-12-18: WagBreeze typed "book a demo" showed the
// unavailable message while the server answered the same question
// deterministically minutes later. One immediate fallback retry with
// the same (possibly expired) token was the whole ladder.
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const jsonOk = (response: string) => ({
  ok: true, status: 200, headers: { get: () => 'application/json' },
  json: async () => ({ response }),
});
const httpErr = (status: number) => ({
  ok: false, status, headers: { get: () => 'application/json' },
  json: async () => ({ error: `HTTP ${status}` }),
});

describe('streamChat retry ladder', () => {
  it('401 expired token: refreshes public token and retries with the fresh token', async () => {
    const seenTokens: Array<string | undefined> = [];
    const urls: string[] = [];
    global.fetch = vi.fn(async (url: any, opts: any) => {
      urls.push(String(url));
      seenTokens.push(opts?.headers?.['x-widget-token']);
      if (String(url).includes('/api/widget/public-token')) {
        return { ok: true, status: 200, headers: { get: () => 'application/json' },
          json: async () => ({ token: 'fresh-token', tenantId: 't1' }) };
      }
      if (String(url).endsWith('/api/chat/stream')) return httpErr(401);
      return jsonOk("Booking requests aren't taken here — this is a store.");
    }) as any;
    const onComplete = vi.fn(); const onError = vi.fn(); const onTokenRefreshed = vi.fn();
    await streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', widgetToken: 'expired-token',
      message: 'book a demo',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError, onTokenRefreshed,
    } as any);
    expect(urls).toEqual([
      'https://example.test/api/chat/stream',
      'https://example.test/api/widget/public-token?tenantId=t1',
      'https://example.test/api/chat',
    ]);
    expect(seenTokens[0]).toBe('expired-token');
    expect(seenTokens[2]).toBe('fresh-token');
    expect(onTokenRefreshed).toHaveBeenCalledWith('fresh-token');
    expect(onComplete).toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('502 then 200: backoff JSON retry completes', async () => {
    vi.useFakeTimers();
    let chatCalls = 0;
    global.fetch = vi.fn(async (url: any) => {
      if (String(url).endsWith('/api/chat/stream')) return httpErr(502);
      chatCalls += 1;
      return chatCalls === 1 ? httpErr(502) : jsonOk('The vest is A$59.95.');
    }) as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    await vi.advanceTimersByTimeAsync(1_500);
    await vi.advanceTimersByTimeAsync(4_000);
    await done;
    expect(chatCalls).toBe(2);
    expect(onComplete).toHaveBeenCalledWith('The vest is A$59.95.', '');
    expect(onError).not.toHaveBeenCalled();
  });

  it('429 rate limit: backoff retry completes instead of unavailable', async () => {
    vi.useFakeTimers();
    global.fetch = vi.fn(async (url: any) => {
      if (String(url).endsWith('/api/chat/stream')) return httpErr(429);
      return jsonOk('Yes, free shipping Australia-wide.');
    }) as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'shipping?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    await vi.advanceTimersByTimeAsync(1_500);
    await done;
    expect(onComplete).toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();
  });

  it('slow stream that answers inside the ceiling completes without fallback', async () => {
    vi.useFakeTimers();
    const encoder = new TextEncoder();
    const body = new ReadableStream({
      start(controller) {
        setTimeout(() => {
          controller.enqueue(encoder.encode(
            `data: ${JSON.stringify({ type: 'complete', fullContent: 'Slow but valid answer.' })}\n\n`));
          controller.close();
        }, 12_000);
      },
    });
    const calls: string[] = [];
    global.fetch = vi.fn(async (url: any) => {
      calls.push(String(url));
      return { ok: true, status: 200, body,
        headers: { get: () => 'text/event-stream' }, json: async () => ({}) };
    }) as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'Do you have this in stock?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    await vi.advanceTimersByTimeAsync(12_000);
    await done;
    expect(calls).toEqual(['https://example.test/api/chat/stream']);
    expect(onComplete).toHaveBeenCalledWith('Slow but valid answer.', '');
    expect(onError).not.toHaveBeenCalled();
  });

  it('same-session sequence book a demo -> stock: both complete', async () => {
    const answers = [
      "Booking requests aren't taken here — this is a store.",
      "I can't confirm live stock from here.",
    ];
    let i = 0;
    global.fetch = vi.fn(async (url: any) => {
      if (String(url).endsWith('/api/chat/stream')) return httpErr(502);
      return jsonOk(answers[i++]);
    }) as any;
    vi.useFakeTimers();
    for (const message of ['book a demo', 'Do you have this in stock?']) {
      const onComplete = vi.fn(); const onError = vi.fn();
      const done = streamChat({
        apiUrl: 'https://example.test', tenantId: 't1', sessionId: 'same-session',
        message, onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
      } as any);
      await vi.advanceTimersByTimeAsync(1_500);
      await done;
      expect(onComplete).toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
    }
  });

  it('fast 502s during a wake/restart window: third retry after 8s completes', async () => {
    vi.useFakeTimers();
    let chatCalls = 0;
    global.fetch = vi.fn(async (url: any) => {
      if (String(url).endsWith('/api/chat/stream')) return httpErr(502);
      chatCalls += 1;
      return chatCalls < 3 ? httpErr(502) : jsonOk('Awake now — the vest is A$59.95.');
    }) as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    await vi.advanceTimersByTimeAsync(1_500);
    await vi.advanceTimersByTimeAsync(4_000);
    await vi.advanceTimersByTimeAsync(8_000);
    await done;
    expect(chatCalls).toBe(3);
    expect(onComplete).toHaveBeenCalledWith('Awake now — the vest is A$59.95.', '');
    expect(onError).not.toHaveBeenCalled();
  });
});
