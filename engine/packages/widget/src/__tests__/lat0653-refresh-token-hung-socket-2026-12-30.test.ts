// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { streamChat } from '../stream-client';

/**
 * Lat0653: streamChat's expired-token recovery (`refreshToken`)
 * fetched /api/widget/public-token with only the caller's outer
 * signal — no per-attempt bound. Every other ladder attempt is
 * bounded (stream idle/hard cap, JSON fallback 20s) and the
 * ladder math promises settle inside the 90s chat-ui watchdog,
 * but one hung cold-wake socket (or hung response body) on the
 * token exchange froze the ladder forever: no retry, no
 * onError, watchdog terminal "temporarily unavailable".
 * The exchange is now bounded like the JSON attempt (20s),
 * headers + body inside the bound, outer abort still honoured.
 */
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const httpErr = (status: number) => ({
  ok: false, status, headers: { get: () => 'application/json' },
  json: async () => ({ error: `HTTP ${status}` }),
});

// Fetch that never settles until its signal aborts (hung socket).
const hungUntilAbort = (opts: any) => new Promise((_resolve, reject) => {
  const sig = opts?.signal;
  if (!sig) return; // no signal at all: hangs forever (base defect)
  if (sig.aborted) { reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); return; }
  sig.addEventListener('abort', () => {
    reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
  }, { once: true });
});

describe('lat0653 refreshToken hung socket', () => {
  it('hung token exchange settles via onError instead of freezing the ladder', async () => {
    vi.useFakeTimers();
    global.fetch = vi.fn(async (url: any, opts: any) => {
      if (String(url).includes('/api/widget/public-token')) return hungUntilAbort(opts);
      return httpErr(401);
    }) as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', widgetToken: 'expired-token',
      message: 'book a demo',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    let settled = false;
    void done.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(settled).toBe(true);
    await done;
    expect(onComplete).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('hung token body (headers ok, json never lands) also settles', async () => {
    vi.useFakeTimers();
    global.fetch = vi.fn(async (url: any, opts: any) => {
      if (String(url).includes('/api/widget/public-token')) {
        return {
          ok: true, status: 200, headers: { get: () => 'application/json' },
          json: () => hungUntilAbort(opts),
        };
      }
      return httpErr(403);
    }) as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', widgetToken: 'expired-token',
      message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    let settled = false;
    void done.then(() => { settled = true; });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(settled).toBe(true);
    await done;
    expect(onComplete).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('fast token refresh still retries and completes (pin)', async () => {
    global.fetch = vi.fn(async (url: any) => {
      if (String(url).includes('/api/widget/public-token')) {
        return { ok: true, status: 200, headers: { get: () => 'application/json' },
          json: async () => ({ token: 'fresh-token', tenantId: 't1' }) };
      }
      if (String(url).endsWith('/api/chat/stream')) return httpErr(401);
      return { ok: true, status: 200, headers: { get: () => 'application/json' },
        json: async () => ({ response: 'The vest is A$59.95.' }) };
    }) as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    await streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', widgetToken: 'expired-token',
      message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    expect(onComplete).toHaveBeenCalledWith('The vest is A$59.95.', '');
    expect(onError).not.toHaveBeenCalled();
  });
});
