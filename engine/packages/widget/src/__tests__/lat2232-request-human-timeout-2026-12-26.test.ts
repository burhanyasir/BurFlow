// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

/**
 * lat2232 — request-human had NO timeout.
 * Clicking "Talk to a human" claims the cross-tab send lock and
 * sets humanRequestInFlight, both released only in the fetch's
 * finally. A cold-wake socket that never answers left the fetch
 * unsettled forever: the streaming bubble never settled, no
 * honest error copy, humanRequestInFlight blocked every retry
 * for the whole session, and the send lock stayed in
 * localStorage blocking other tabs' sends until its 95s TTL.
 * The request must abort after a bounded wait and take the
 * existing network-error path, releasing both latches.
 */

let widget: ChatWidget | null = null;
function mount(): ChatWidget {
  widget = new ChatWidget({
    apiUrl: 'http://test', companyName: 'Acme Pets', sessionId: 'sess-1',
    widgetToken: 'tok-1', tenantId: 'tenant-1',
  } as any);
  widget.mount();
  widget.toggle();
  return widget;
}

/** A fetch that hangs until its AbortSignal fires, like a real
 *  fetch against a socket that never answers. No signal = hangs
 *  forever (the pre-fix behaviour). */
function hangUntilAbort(init: any): Promise<never> {
  return new Promise((_resolve, reject) => {
    const signal: AbortSignal | undefined = init?.signal;
    if (!signal) return; // never settles
    if (signal.aborted) { reject(new Error('aborted')); return; }
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  });
}

function humanCalls(fetchMock: any): any[] {
  return fetchMock.mock.calls.filter((c: any[]) => String(c[0]).includes('request-human'));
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

describe('lat2232 request-human timeout (cold-wake hung socket)', () => {
  it('aborts a hung request, shows network-error copy, releases latch + send lock, retry works', async () => {
    vi.useFakeTimers();
    let attempts = 0;
    const fetchMock = vi.fn((url: string, init: any) => {
      if (String(url).includes('request-human')) {
        attempts += 1;
        if (attempts === 1) return hangUntilAbort(init);
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();

    const pending = (w as any).requestHumanAgent();
    await vi.advanceTimersByTimeAsync(0);
    expect(humanCalls(fetchMock)).toHaveLength(1);
    expect((w as any).humanRequestInFlight).toBe(true);
    expect(localStorage.getItem('cw_send_lock_sess-1')).toBeTruthy();

    // Well past any sane bound, the hung request must have settled
    // into the honest network-error copy with both latches released.
    await vi.advanceTimersByTimeAsync(60_000);
    await pending;
    expect(document.querySelector('.cw-messages')!.textContent)
      .toContain('Connection error. Please try again.');
    expect((w as any).humanRequestInFlight).toBe(false);
    expect(localStorage.getItem('cw_send_lock_sess-1')).toBeNull();

    // Retry is no longer blocked by the latch and can succeed.
    await (w as any).requestHumanAgent();
    expect(humanCalls(fetchMock)).toHaveLength(2);
    expect(document.querySelector('.cw-messages')!.textContent)
      .toContain('request has been sent');
    expect((w as any).humanRequestInFlight).toBe(false);
  });

  it('a fast success carries a signal that is not aborted afterwards (timer cleared)', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((url: string) => {
      if (String(url).includes('request-human')) {
        return Promise.resolve({ ok: true, status: 200, json: async () => ({ ok: true }) });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();

    await (w as any).requestHumanAgent();
    expect(humanCalls(fetchMock)).toHaveLength(1);
    const signal: AbortSignal | undefined = humanCalls(fetchMock)[0][1]?.signal;
    expect(signal).toBeDefined();
    expect(document.querySelector('.cw-messages')!.textContent)
      .toContain('request has been sent');

    await vi.advanceTimersByTimeAsync(120_000);
    expect(signal!.aborted).toBe(false);
    expect(humanCalls(fetchMock)).toHaveLength(1); // no phantom retry
  });

  it('a fast HTTP failure still shows failure copy and releases the latch', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn((url: string) => {
      if (String(url).includes('request-human')) {
        return Promise.resolve({ ok: false, status: 500, json: async () => ({}) });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();

    await (w as any).requestHumanAgent();
    const signal: AbortSignal | undefined = humanCalls(fetchMock)[0][1]?.signal;
    expect(signal).toBeDefined();
    expect(document.querySelector('.cw-messages')!.textContent)
      .toContain("wasn't able to reach a human");
    expect((w as any).humanRequestInFlight).toBe(false);
    expect(localStorage.getItem('cw_send_lock_sess-1')).toBeNull();
  });
});
