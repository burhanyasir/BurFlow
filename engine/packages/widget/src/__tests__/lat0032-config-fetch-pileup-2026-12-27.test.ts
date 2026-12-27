// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

/**
 * lat0032 — remote-config fetch had NO timeout and NO in-flight
 * guard. startConfigPolling ticks every ~45-75s (visible tab)
 * and calls fetchRemoteConfig unconditionally, and
 * fetchTokenInBackground can start another one on top of the
 * mount fetch. Against a cold-wake socket that never answers,
 * every tick piled another hung GET /api/widget/config onto the
 * browser's per-host connection pool — enough hung sockets
 * starve the visitor's actual chat/history requests queued
 * behind them, and configLoadPromise never settled. One config
 * fetch at a time, bounded wait, abort on unmount.
 */

let widget: ChatWidget | null = null;
function mountWidget(): ChatWidget {
  widget = new ChatWidget({
    apiUrl: 'http://test', companyName: 'Acme Pets', sessionId: 'sess-1',
    widgetToken: 'tok-1', tenantId: 'tenant-1',
  } as any);
  widget.mount();
  return widget;
}

/** A fetch that hangs until its AbortSignal fires, like a real
 *  fetch against a socket that never answers. No signal = hangs
 *  forever (the pre-fix behaviour). Tracks concurrency. */
function hangTracker() {
  const state = { inFlight: 0, maxInFlight: 0, calls: [] as any[] };
  const impl = (init: any) => {
    state.calls.push(init);
    state.inFlight += 1;
    state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
    return new Promise((_resolve, reject) => {
      const signal: AbortSignal | undefined = init?.signal;
      if (!signal) return; // never settles, inFlight never drops
      const onAbort = () => { state.inFlight -= 1; reject(new Error('aborted')); };
      if (signal.aborted) { onAbort(); return; }
      signal.addEventListener('abort', onAbort, { once: true });
    });
  };
  return { state, impl };
}

function configCalls(fetchMock: any): any[] {
  return fetchMock.mock.calls.filter((c: any[]) => String(c[0]).includes('/api/widget/config'));
}

beforeEach(() => {
  document.body.innerHTML = ''; document.head.innerHTML = '';
  localStorage.clear(); sessionStorage.clear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  widget?.destroy(); widget = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('lat0032 config fetch pile-up (cold-wake hung socket)', () => {
  it('never piles up: one hung config fetch at a time across poll ticks, each bounded', async () => {
    vi.useFakeTimers();
    const { state, impl } = hangTracker();
    const fetchMock = vi.fn((url: string, init: any) => {
      if (String(url).includes('/api/widget/config')) return impl(init);
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mountWidget();

    await vi.advanceTimersByTimeAsync(0);
    expect(configCalls(fetchMock)).toHaveLength(1);
    expect(configCalls(fetchMock)[0][1]?.signal).toBeDefined();

    // Token refresh landing on top of the hung mount fetch must
    // not start a second concurrent config request.
    (w as any).fetchTokenInBackground('tok-2', 'tenant-1');
    await vi.advanceTimersByTimeAsync(0);
    expect(configCalls(fetchMock)).toHaveLength(1);

    // Ten minutes of visible-tab poll ticks against a socket
    // that never answers: retries may happen after each bounded
    // wait, but concurrency must stay at one — no pile-up
    // starving chat requests behind hung config sockets.
    await vi.advanceTimersByTimeAsync(600_000);
    expect(state.maxInFlight).toBe(1);
    expect(configCalls(fetchMock).length).toBeGreaterThan(1); // poll still retries
    for (const call of configCalls(fetchMock)) {
      expect(call[1]?.signal).toBeDefined();
    }
  });

  it('a fast success carries a signal that is not aborted afterwards (timer cleared)', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((url: string) => {
      if (String(url).includes('/api/widget/config')) {
        return Promise.resolve({
          ok: true, status: 200,
          json: async () => ({ greeting: 'Hello from config' }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
    mountWidget();

    await vi.advanceTimersByTimeAsync(0);
    expect(configCalls(fetchMock)).toHaveLength(1);
    const signal: AbortSignal | undefined = configCalls(fetchMock)[0][1]?.signal;
    expect(signal).toBeDefined();

    // Past the timeout bound but before the earliest next poll
    // tick (45s): no abort, no phantom refetch.
    await vi.advanceTimersByTimeAsync(40_000);
    expect(signal!.aborted).toBe(false);
    expect(configCalls(fetchMock)).toHaveLength(1);
  });

  it('unmount aborts the in-flight config fetch instead of leaving it hung', async () => {
    vi.useFakeTimers();
    const { state, impl } = hangTracker();
    const fetchMock = vi.fn((url: string, init: any) => {
      if (String(url).includes('/api/widget/config')) return impl(init);
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mountWidget();

    await vi.advanceTimersByTimeAsync(0);
    expect(configCalls(fetchMock)).toHaveLength(1);
    const signal: AbortSignal | undefined = configCalls(fetchMock)[0][1]?.signal;
    expect(signal).toBeDefined();
    expect(state.inFlight).toBe(1);

    w.destroy();
    widget = null;
    await vi.advanceTimersByTimeAsync(0);
    expect(signal!.aborted).toBe(true);
    expect(state.inFlight).toBe(0);

    // No poll resurrects a config fetch after teardown.
    await vi.advanceTimersByTimeAsync(300_000);
    expect(configCalls(fetchMock)).toHaveLength(1);
  });
});
