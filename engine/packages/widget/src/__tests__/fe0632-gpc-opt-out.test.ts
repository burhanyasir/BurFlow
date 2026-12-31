// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BehaviorTracker } from '../behavior';

/**
 * fe0632: Global Privacy Control is a browser-level opt-out signal
 * (navigator.globalPrivacyControl === true; Firefox / DuckDuckGo /
 * Brave and extensions send it, and several US state laws require
 * honouring it as an opt-out of tracking/sale/sharing). The tracker
 * honoured Do Not Track but never looked at GPC, so a visitor who
 * explicitly opted out in their browser still had page_view /
 * product_view / cart / dwell signals recorded and sent — while the
 * widget's own privacy rules claim opt-out is honoured before
 * anything is recorded.
 */

function mockFetchOk() {
  return vi.fn().mockResolvedValue({ ok: true, status: 202, json: async () => ({ recorded: 1 }) });
}

function setGpc(value: boolean | undefined) {
  Object.defineProperty(navigator, 'globalPrivacyControl', {
    value, configurable: true,
  });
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
  setGpc(undefined);
  window.history.replaceState({}, '', '/products/cooling-vest');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  setGpc(undefined);
  delete (window as any).BurFlowConsent;
});

describe('fe0632 Global Privacy Control opt-out', () => {
  it('records and sends nothing when GPC is on', async () => {
    setGpc(true);
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const tracker = makeTracker();
    expect(tracker.consentState()).toBe('denied');
    tracker.start();
    tracker.emit({ type: 'page_view', path: '/', pageType: 'home' });
    await tracker.flush();
    tracker.stop();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('GPC wins over a site/config granted flag, like Do Not Track', async () => {
    setGpc(true);
    (window as any).BurFlowConsent = 'granted';
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    for (const extra of [{}, { consent: 'granted' as const }]) {
      const tracker = makeTracker(extra);
      expect(tracker.consentState()).toBe('denied');
      tracker.start();
      await tracker.flush();
      tracker.stop();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('banner flip to granted later does not start a GPC visitor', async () => {
    vi.useFakeTimers();
    setGpc(true);
    (window as any).BurFlowConsent = 'denied';
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const tracker = makeTracker();
    tracker.start();
    // Visitor accepts the site banner; the browser opt-out still stands.
    (window as any).BurFlowConsent = 'granted';
    await vi.advanceTimersByTimeAsync(5000);
    await tracker.flush();
    tracker.stop();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('guard: GPC off/absent keeps normal recording', async () => {
    for (const gpc of [false, undefined]) {
      setGpc(gpc);
      window.sessionStorage.clear();
      delete (window as any).BurFlowConsent;
      const fetchMock = mockFetchOk();
      vi.stubGlobal('fetch', fetchMock);
      const tracker = makeTracker();
      expect(tracker.consentState()).toBe('not_denied');
      // Consent-granted-only: recording needs the explicit grant;
      // GPC off/absent must not block a granted visitor.
      (window as any).BurFlowConsent = 'granted';
      tracker.start();
      await tracker.flush();
      tracker.stop();
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const body = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(body.events.map((e: any) => e.type)).toEqual(['page_view', 'product_view']);
    }
  });

  it('guard: Do Not Track still denies', async () => {
    Object.defineProperty(navigator, 'doNotTrack', { value: '1', configurable: true });
    try {
      const fetchMock = mockFetchOk();
      vi.stubGlobal('fetch', fetchMock);
      const tracker = makeTracker();
      expect(tracker.consentState()).toBe('denied');
      tracker.start();
      await tracker.flush();
      tracker.stop();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(navigator, 'doNotTrack', { value: null, configurable: true });
    }
  });
});
