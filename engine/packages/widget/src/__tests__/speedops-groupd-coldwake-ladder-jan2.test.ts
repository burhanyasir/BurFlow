// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { streamChat } from '../stream-client';

// Group D jan2 cold-wake ladder: free-plan spin-down + migration
// + Neon wake measured >30s first hit. The old ladder allowed one
// extra attempt (elapsed <45s), so fast 502s exhausted it by ~14s
// and the visitor got "temporarily unavailable" while the
// instance was still waking. Now: bounded extra attempts every 8s
// while one can finish inside the 90s UI watchdog.
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const jsonOk = (response: string) => ({
  ok: true, status: 200, headers: { get: () => 'application/json' },
  json: async () => ({ response }),
});
const httpErr = (status: number) => ({
  ok: false, status, headers: { get: () => 'application/json' },
  json: async () => ({ error: `HTTP ${status}` }),
});

describe('group D jan2 cold-wake retry ladder', () => {
  it('keeps retrying through a long wake and completes', async () => {
    vi.useFakeTimers();
    let chatCalls = 0;
    global.fetch = vi.fn(async (url: any) => {
      if (String(url).endsWith('/api/chat/stream')) return httpErr(502);
      chatCalls += 1;
      // Instance wakes on the 6th JSON attempt (~37s in).
      return chatCalls < 6 ? httpErr(502) : jsonOk('The vest is A$59.95.');
    }) as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    await vi.advanceTimersByTimeAsync(90_000);
    await done;
    expect(chatCalls).toBe(6);
    expect(onComplete).toHaveBeenCalledWith('The vest is A$59.95.', '');
    expect(onError).not.toHaveBeenCalled();
  });

  it('caps wake attempts and settles honestly inside the watchdog', async () => {
    vi.useFakeTimers();
    let chatCalls = 0;
    global.fetch = vi.fn(async (url: any) => {
      if (String(url).endsWith('/api/chat/stream')) return httpErr(502);
      chatCalls += 1;
      return httpErr(502);
    }) as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    await vi.advanceTimersByTimeAsync(90_000);
    await done;
    // 2 ladder attempts + at most 4 wake attempts: no retry storm
    // against the shared per-IP limiter.
    expect(chatCalls).toBeLessThanOrEqual(6);
    expect(onComplete).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
  });
});
