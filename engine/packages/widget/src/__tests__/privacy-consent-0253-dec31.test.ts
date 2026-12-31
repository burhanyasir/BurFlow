// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BehaviorTracker } from '../behavior';

/**
 * Privacy consent gate 2026-12-31: Burhan's delegated decision
 * (2026-12-30) is consent-only visitor tracking, but the widget
 * collected under an opt-out model — 'not_denied' (no signal at
 * all) recorded and sent page/product/cart/dwell signals. Now
 * only an explicit grant (embed config or site BurFlowConsent
 * flag) collects; not_denied / denied / DNT all send nothing,
 * and a later banner grant starts collection from that moment.
 */
function mockFetchOk() {
  return vi.fn().mockResolvedValue({ ok: true, status: 202, json: async () => ({ recorded: 1 }) });
}
function sentTypes(fetchMock: any): string[] {
  return fetchMock.mock.calls.flatMap((call: any[]) => JSON.parse(call[1].body).events)
    .map((e: any) => e.type);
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
});

describe('privacy-consent-0253 widget gate', () => {
  it('not_denied (no consent signal) sends nothing', async () => {
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const tracker = makeTracker();
    expect(tracker.consentState()).toBe('not_denied');
    tracker.start();
    expect(tracker.emit({ type: 'add_to_cart', path: '/products/cooling-vest', pageType: 'product' })).toBe(false);
    tracker.recordWidgetOpen();
    tracker.recordMessageSent();
    await tracker.flush();
    expect(fetchMock).not.toHaveBeenCalled();
    tracker.stop();
  });

  it('denied flag sends nothing', async () => {
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    (window as any).BurFlowConsent = 'denied';
    const tracker = makeTracker();
    tracker.start();
    await tracker.flush();
    expect(fetchMock).not.toHaveBeenCalled();
    tracker.stop();
  });

  it('explicit grant via embed config sends, body consent=granted', async () => {
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const tracker = makeTracker({ consent: 'granted' });
    tracker.start();
    await tracker.flush();
    expect(sentTypes(fetchMock)).toEqual(['page_view', 'product_view']);
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.consent).toBe('granted');
    tracker.stop();
  });

  it('banner grant after load starts collection; nothing before it', async () => {
    vi.useFakeTimers();
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const tracker = makeTracker();
    tracker.start(); // no signal yet: waits, measures nothing
    await vi.advanceTimersByTimeAsync(3000);
    expect(fetchMock).not.toHaveBeenCalled();

    (window as any).BurFlowConsent = 'granted';
    await vi.advanceTimersByTimeAsync(1000); // consent poll picks it up
    await tracker.flush();
    expect(sentTypes(fetchMock)).toEqual(['page_view', 'product_view']);
    tracker.stop();
  });

  it('revoking the grant mid-session stops further sends', async () => {
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    (window as any).BurFlowConsent = 'granted';
    const tracker = makeTracker();
    tracker.start();
    await tracker.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    (window as any).BurFlowConsent = 'denied';
    expect(tracker.emit({ type: 'add_to_cart', path: '/products/cooling-vest', pageType: 'product' })).toBe(false);
    await tracker.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    tracker.stop();
  });
});
