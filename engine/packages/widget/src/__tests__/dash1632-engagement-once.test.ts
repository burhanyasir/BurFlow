// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BehaviorTracker } from '../behavior';

/**
 * Supervisor 1632 Team2 — engagement once-flag must only be spent
 * by an event that actually emitted.
 *
 * recordEngagementOnce set its sessionStorage flag BEFORE emit(),
 * and emit() silently drops when consent is denied or the
 * 30-event cap is full. Chat itself still works in both states,
 * so a visitor who opened the chat while behavior consent was
 * denied (then accepted the site's consent banner), or who first
 * opened it after a long SPA browse filled the cap (then loaded
 * another page, resetting the in-memory cap), had the once-flag
 * spent on a dropped event: widget_open / message_sent never
 * reached the server for the whole tab session, and the owner
 * funnel read "Opened the chat 0 · Sent a message 1" (or both 0)
 * for a visitor who demonstrably chatted — every business type,
 * since engagement rows are kind-neutral.
 */
function mockFetchOk() {
  return vi.fn().mockResolvedValue({ ok: true, status: 202, json: async () => ({ recorded: 1 }) });
}
function sentTypes(fetchMock: any): string[] {
  return fetchMock.mock.calls.flatMap((call: any[]) => JSON.parse(call[1].body).events)
    .map((e: any) => e.type);
}
function makeTracker() {
  return new BehaviorTracker({
    apiUrl: 'https://api.example', tenantId: 't1', getToken: () => 'tok',
    isEngaged: () => false, onProactive: vi.fn(),
  });
}

beforeEach(() => {
  document.body.innerHTML = '';
  window.sessionStorage.clear();
  // Consent-granted-only: these suites exercise collection, so grant.
  (window as any).BurFlowConsent = 'granted';
  window.history.replaceState({}, '', '/products/cooling-vest');
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('dash1632 engagement once-flag', () => {
  it('consent denied at first open does not spend the flag; granted later emits once', async () => {
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    (window as any).BurFlowConsent = 'denied';
    const tracker = makeTracker();
    tracker.start(); // denied: nothing recorded, chat still usable
    tracker.recordWidgetOpen();
    tracker.recordMessageSent();
    await tracker.flush();
    expect(fetchMock).not.toHaveBeenCalled();

    // Visitor accepts the site consent banner, reopens and sends.
    (window as any).BurFlowConsent = 'granted';
    tracker.recordWidgetOpen();
    tracker.recordWidgetOpen();
    tracker.recordMessageSent();
    tracker.recordMessageSent();
    await tracker.flush();
    const types = sentTypes(fetchMock);
    expect(types.filter((t) => t === 'widget_open')).toHaveLength(1);
    expect(types.filter((t) => t === 'message_sent')).toHaveLength(1);
    expect(types.indexOf('widget_open')).toBeLessThan(types.indexOf('message_sent'));
    tracker.stop();
  });

  it('cap-full first open does not spend the flag; next page load emits once', async () => {
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const first = makeTracker();
    first.start(); // page_view + product_view
    for (let i = 0; i < 28; i += 1) {
      first.emit({ type: 'page_exit', path: '/products/cooling-vest', pageType: 'product' });
    }
    first.recordWidgetOpen(); // 30-event cap full: emit drops it
    await first.flush();
    expect(sentTypes(fetchMock).filter((t) => t === 'widget_open')).toHaveLength(0);
    first.stop();

    // Full page load, same tab session: in-memory cap resets,
    // sessionStorage (session key + once-flags) persists.
    const second = makeTracker();
    second.start();
    second.recordWidgetOpen();
    second.recordWidgetOpen();
    await second.flush();
    expect(sentTypes(fetchMock).filter((t) => t === 'widget_open')).toHaveLength(1);
    second.stop();
  });
});
