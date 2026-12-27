// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

/**
 * lat0053 — operator-message history poll had NO per-attempt
 * timeout and NO single-flight guard. pollForAgentMessages used
 * the one long-lived agentPollController signal, and the
 * self-rescheduling tick awaits it before scheduling the next
 * poll — so a cold-wake / silently-dropped socket that never
 * answers killed operator-message polling for the whole session
 * (failure backoff never even engaged), with SSE as the only
 * cover. Worse, boundVisibilityPoll called pollForAgentMessages
 * directly, so every return to the tab stacked another
 * concurrent (potentially hung) history fetch onto the
 * connection pool. Same hung-socket class as lat0032 config
 * fetch, on the history channel: one attempt at a time, bounded
 * wait, abort on unmount.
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
 *  fetch against a socket that never answers. Tracks concurrency. */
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

function historyCalls(fetchMock: any): any[] {
  return fetchMock.mock.calls.filter((c: any[]) => String(c[0]).includes('/api/chat/history'));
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

describe('lat0053 history poll hung socket (operator messages)', () => {
  it('a hung history socket does not kill polling: bounded attempt, retries resume, concurrency one', async () => {
    vi.useFakeTimers();
    const { state, impl } = hangTracker();
    const fetchMock = vi.fn((url: string, init: any) => {
      if (String(url).includes('/api/chat/history')) return impl(init);
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
    mountWidget();

    await vi.advanceTimersByTimeAsync(0);
    expect(historyCalls(fetchMock)).toHaveLength(1);
    expect(historyCalls(fetchMock)[0][1]?.signal).toBeDefined();

    // Ten minutes against a socket that never answers. Pre-fix
    // the tick awaited the hung fetch forever: still exactly one
    // call, polling silently dead, backoff never engaged.
    // Post-fix each attempt is bounded, counts as a failure, and
    // the self-rescheduling loop keeps retrying — never more
    // than one history socket at a time.
    await vi.advanceTimersByTimeAsync(600_000);
    expect(historyCalls(fetchMock).length).toBeGreaterThan(1);
    expect(state.maxInFlight).toBe(1);
    for (const call of historyCalls(fetchMock)) {
      expect(call[1]?.signal).toBeDefined();
    }
  });

  it('returning to the tab joins the in-flight poll instead of stacking concurrent fetches', async () => {
    vi.useFakeTimers();
    const { state, impl } = hangTracker();
    const fetchMock = vi.fn((url: string, init: any) => {
      if (String(url).includes('/api/chat/history')) return impl(init);
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
    mountWidget();

    await vi.advanceTimersByTimeAsync(0);
    expect(historyCalls(fetchMock)).toHaveLength(1);

    // Visitor flips away and back several times while the first
    // history fetch is still hung. Pre-fix each visibilitychange
    // stacked another concurrent hung socket; post-fix they join
    // the one in-flight attempt.
    for (let i = 0; i < 5; i++) {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(historyCalls(fetchMock)).toHaveLength(1);
    expect(state.maxInFlight).toBe(1);
  });

  it('fast success still delivers operator messages and the signal is not aborted afterwards', async () => {
    vi.useFakeTimers();
    let served = 0;
    const fetchMock = vi.fn((url: string) => {
      if (String(url).includes('/api/chat/history')) {
        served += 1;
        return Promise.resolve({
          ok: true, status: 200,
          json: async () => (served === 1
            ? { messages: [{ id: 'm1', content: 'Operator hello', sequenceNumber: 1, createdAt: '' }] }
            : { messages: [] }),
        });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mountWidget();

    await vi.advanceTimersByTimeAsync(0);
    expect(historyCalls(fetchMock)).toHaveLength(1);
    expect((w as any).messages.some((m: any) => m.content === 'Operator hello' && m.sender === 'agent')).toBe(true);
    const signal: AbortSignal | undefined = historyCalls(fetchMock)[0][1]?.signal;
    expect(signal).toBeDefined();

    // Past the per-attempt bound: the settled attempt's timer was
    // cleared, so its signal never aborts late — and the poll
    // loop is still alive (a later tick fetched again).
    await vi.advanceTimersByTimeAsync(120_000);
    expect(signal!.aborted).toBe(false);
    expect(historyCalls(fetchMock).length).toBeGreaterThan(1);
  });

  it('unmount aborts the in-flight history fetch and nothing resurrects', async () => {
    vi.useFakeTimers();
    const { state, impl } = hangTracker();
    const fetchMock = vi.fn((url: string, init: any) => {
      if (String(url).includes('/api/chat/history')) return impl(init);
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mountWidget();

    await vi.advanceTimersByTimeAsync(0);
    expect(historyCalls(fetchMock)).toHaveLength(1);
    expect(state.inFlight).toBe(1);

    w.unmount();
    await vi.advanceTimersByTimeAsync(0);
    expect(state.inFlight).toBe(0);

    await vi.advanceTimersByTimeAsync(300_000);
    expect(historyCalls(fetchMock)).toHaveLength(1);
    widget = null; // already unmounted; afterEach destroy is a no-op guard
  });
});
