// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BehaviorTracker } from '../behavior';

/**
 * Deny-by-default consent banner (the EU pattern): the site sets
 * window.BurFlowConsent = 'denied' before the widget loads and
 * flips it to 'granted' when the visitor accepts. start() used to
 * return early on denied and nothing ever restarted the tracker,
 * so the whole page load recorded no page_view / product / cart /
 * dwell / journey even after acceptance — the owner funnel read
 * zero visits for a visitor who consented and browsed (only a
 * later widget_open could emit, with no page_view before it).
 */
function mockFetchOk() {
  return vi.fn().mockResolvedValue({ ok: true, status: 202, json: async () => ({ recorded: 1 }) });
}
function sentEvents(fetchMock: any): any[] {
  return fetchMock.mock.calls.flatMap((call: any[]) => JSON.parse(call[1].body).events);
}
function makeTracker(extra: Record<string, unknown> = {}) {
  return new BehaviorTracker({
    apiUrl: 'https://api.example', tenantId: 't1', getToken: () => 'tok',
    isEngaged: () => false, onProactive: vi.fn(), ...extra,
  } as any);
}

beforeEach(() => {
  document.body.innerHTML = '';
  window.sessionStorage.clear();
  delete (window as any).BurFlowConsent;
  window.history.replaceState({}, '', '/products/cooling-vest');
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (window as any).BurFlowConsent;
});

describe('dash1832 consent granted after load starts visitor tracking', () => {
  it('records nothing while denied, then page+product view once the banner is accepted', async () => {
    vi.useFakeTimers();
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    (window as any).BurFlowConsent = 'denied';
    const tracker = makeTracker();
    tracker.start();
    await vi.advanceTimersByTimeAsync(3000);
    await tracker.flush();
    expect(fetchMock).not.toHaveBeenCalled();

    (window as any).BurFlowConsent = 'granted';
    await vi.advanceTimersByTimeAsync(2100);
    await tracker.flush();
    const events = sentEvents(fetchMock);
    expect(events.map((e: any) => e.type)).toEqual(['page_view', 'product_view']);
    expect(events[0].path).toBe('/products/cooling-vest');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).consent).toBe('granted');
    tracker.stop();
  });

  it('starts on the page the visitor is on at grant time, not the denied landing page', async () => {
    vi.useFakeTimers();
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    (window as any).BurFlowConsent = 'denied';
    const tracker = makeTracker();
    tracker.start();
    // SPA navigation while consent is still denied: nothing measured.
    window.history.replaceState({}, '', '/cart');
    await vi.advanceTimersByTimeAsync(2100);
    expect(fetchMock).not.toHaveBeenCalled();

    (window as any).BurFlowConsent = 'granted';
    await vi.advanceTimersByTimeAsync(2100);
    await tracker.flush();
    const events = sentEvents(fetchMock);
    expect(events.map((e: any) => e.type)).toEqual(['page_view', 'cart_view']);
    expect(events.every((e: any) => e.path === '/cart')).toBe(true);
    tracker.stop();
  });

  it('stop() while waiting for consent leaves no zombie tracker', async () => {
    vi.useFakeTimers();
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    (window as any).BurFlowConsent = 'denied';
    const tracker = makeTracker();
    tracker.start();
    tracker.stop();
    (window as any).BurFlowConsent = 'granted';
    await vi.advanceTimersByTimeAsync(5000);
    await tracker.flush();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('static denial (behavior off / config denied) never starts on a site grant', async () => {
    vi.useFakeTimers();
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    for (const extra of [{ behaviorEnabled: false }, { consent: 'denied' }]) {
      (window as any).BurFlowConsent = 'denied';
      const tracker = makeTracker(extra);
      tracker.start();
      (window as any).BurFlowConsent = 'granted';
      await vi.advanceTimersByTimeAsync(5000);
      await tracker.flush();
      tracker.stop();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
