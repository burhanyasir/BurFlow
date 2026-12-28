// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { streamChat, MONTHLY_SPEND_LIMIT_MESSAGE } from '../stream-client';

// Ops hunt 1953 (2026-12-28): spend-cap 429 is month-terminal like
// the conversation quota (quota1153) — retrying only burns three
// more doomed POSTs and ends in generic "temporarily unavailable".
// Surface honest limit copy at once, no ladder. Generic 429 (rate
// limit, no code) keeps the ladder (neighbour stream-retry-ladder).
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const spendErr = () => ({
  ok: false, status: 429, headers: { get: () => 'application/json' },
  json: async () => ({
    error: 'Monthly spend limit reached',
    code: 'MONTHLY_SPEND_LIMIT_REACHED',
    message: MONTHLY_SPEND_LIMIT_MESSAGE,
    response: MONTHLY_SPEND_LIMIT_MESSAGE,
  }),
});

describe('ops1953 widget spend-cap message', () => {
  it('stream spend-cap 429: terminal, one fetch, limit copy not unavailable', async () => {
    const fetchMock = vi.fn(async () => spendErr());
    global.fetch = fetchMock as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    await streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(onComplete).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith(MONTHLY_SPEND_LIMIT_MESSAGE);
  });

  it('spend-cap 429 on JSON fallback is also terminal (no further ladder)', async () => {
    vi.useFakeTimers();
    let calls = 0;
    global.fetch = vi.fn(async (url: any) => {
      calls += 1;
      if (String(url).endsWith('/api/chat/stream')) {
        return { ok: false, status: 502, headers: { get: () => 'application/json' },
          json: async () => ({ error: 'HTTP 502' }) };
      }
      return spendErr();
    }) as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    await vi.advanceTimersByTimeAsync(1_500);
    await done;
    expect(calls).toBe(2);
    expect(onError).toHaveBeenCalledWith(MONTHLY_SPEND_LIMIT_MESSAGE);
  });
});
