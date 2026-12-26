// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { streamChat, CONVERSATION_QUOTA_MESSAGE } from '../stream-client';

// Live 2026-12-26 10:53 PKT: quota-dead demo tenants returned HTTP
// 429 CONVERSATION_QUOTA_EXCEEDED to every visitor. The widget treated
// it as a transient rate limit: full retry ladder (1.5s/4s/8s, three
// more doomed POSTs) then generic "temporarily unavailable". A quota
// 429 is terminal for the month — surface honest limit copy at once,
// no retries. Generic 429 (rate limit) keeps the ladder (neighbour
// stream-retry-ladder test).
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const quotaErr = () => ({
  ok: false, status: 429, headers: { get: () => 'application/json' },
  json: async () => ({
    error: 'Conversation limit reached for this billing period',
    code: 'CONVERSATION_QUOTA_EXCEEDED',
    limit: 100, used: 102, plan: 'free',
    message: 'This chat has reached its monthly conversation limit.',
  }),
});

describe('quota1153 widget quota message', () => {
  it('stream quota 429: terminal, one fetch, quota copy not unavailable', async () => {
    const fetchMock = vi.fn(async () => quotaErr());
    global.fetch = fetchMock as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    await streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(onComplete).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith(CONVERSATION_QUOTA_MESSAGE);
  });

  it('quota 429 on JSON fallback is also terminal (no further ladder)', async () => {
    vi.useFakeTimers();
    let calls = 0;
    global.fetch = vi.fn(async (url: any) => {
      calls += 1;
      if (String(url).endsWith('/api/chat/stream')) {
        return { ok: false, status: 502, headers: { get: () => 'application/json' },
          json: async () => ({ error: 'HTTP 502' }) };
      }
      return quotaErr();
    }) as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    await vi.advanceTimersByTimeAsync(1_500);
    await done;
    // stream attempt + exactly one JSON fallback, then stop.
    expect(calls).toBe(2);
    expect(onError).toHaveBeenCalledWith(CONVERSATION_QUOTA_MESSAGE);
  });
});
