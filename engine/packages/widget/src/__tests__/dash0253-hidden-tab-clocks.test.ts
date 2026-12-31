// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BehaviorTracker } from '../behavior';

/**
 * dash0253 — tracker clocks ran while the tab was hidden.
 *
 * A product page opened in a background tab (ctrl/cmd-click, the
 * normal way shoppers compare) starts the tracker hidden: the
 * 25s hesitation timer fired unseen, so the dashboard counted a
 * proactive_shown nobody saw (click rate deflated, A/B split
 * polluted) and the prompt sat stale until the visitor arrived.
 * The dwell clock also started at load, so a tab first viewed
 * after 30 minutes in the background reported a 180s+ "time
 * stayed" for a 5-second look — and a tab closed without ever
 * being viewed reported its whole background life as dwell.
 * Same class mid-visit: hiding the tab before the hesitation
 * delay elapsed still fired hesitation/proactive into the
 * hidden tab.
 *
 * Hesitation and dwell must measure visible time only: no
 * hesitation/proactive while hidden (it arms when the tab is
 * actually seen), and a dwell segment starts when the page
 * becomes visible.
 */

function mockFetchOk() {
  return vi.fn().mockResolvedValue({ ok: true, status: 202, json: async () => ({ recorded: 1 }) });
}

function sentEvents(fetchMock: any): any[] {
  return fetchMock.mock.calls.flatMap((call: any[]) => JSON.parse(call[1].body).events);
}

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  Object.defineProperty(document, 'hidden', { value: state === 'hidden', configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

function presetVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  Object.defineProperty(document, 'hidden', { value: state === 'hidden', configurable: true });
}

beforeEach(() => {
  document.body.innerHTML = '';
  window.sessionStorage.clear();
  // Consent-granted-only: these suites exercise collection, so grant.
  (window as any).BurFlowConsent = 'granted';
  window.history.replaceState({}, '', '/products/cooling-vest');
  presetVisibility('visible');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  presetVisibility('visible');
});

describe('hidden-tab tracker clocks (dash0253)', () => {
  it('background-open tab: no hesitation/proactive until actually viewed', async () => {
    vi.useFakeTimers();
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const onProactive = vi.fn();
    presetVisibility('hidden');
    const tracker = new BehaviorTracker({
      apiUrl: '', tenantId: 't1', getToken: () => 'tok', hesitationMs: 1000,
      isEngaged: () => false, onProactive,
    });
    tracker.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onProactive).not.toHaveBeenCalled();
    await tracker.flush();
    const types = sentEvents(fetchMock).map((e: any) => e.type);
    expect(types).not.toContain('hesitation');
    expect(types).not.toContain('proactive_shown');

    // Visitor finally switches to the tab: hesitation measures
    // visible time from here and fires once.
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(1100);
    expect(onProactive).toHaveBeenCalledTimes(1);
    expect(onProactive.mock.calls[0][0]).toMatchObject({ trigger: 'hesitation', pageType: 'product' });
    tracker.stop();
  });

  it('hiding before the hesitation delay does not fire into the hidden tab', async () => {
    vi.useFakeTimers();
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const onProactive = vi.fn();
    const tracker = new BehaviorTracker({
      apiUrl: '', tenantId: 't1', getToken: () => 'tok', hesitationMs: 1000,
      isEngaged: () => false, onProactive,
    });
    tracker.start();
    await vi.advanceTimersByTimeAsync(500);
    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(onProactive).not.toHaveBeenCalled();

    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(1100);
    expect(onProactive).toHaveBeenCalledTimes(1);
    tracker.stop();
  });

  it('dwell measures visible time only for a background-open tab', async () => {
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const nowRef = { t: 1_000_000 };
    presetVisibility('hidden');
    const tracker = new BehaviorTracker({
      apiUrl: '', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => false, onProactive: vi.fn(), now: () => nowRef.t,
    });
    tracker.start();
    await tracker.flush();
    fetchMock.mockClear();

    nowRef.t += 30 * 60_000; // half an hour in the background
    setVisibility('visible');
    nowRef.t += 5_000; // actually looked for 5 seconds
    setVisibility('hidden');
    await tracker.flush();
    await new Promise((r) => setTimeout(r, 0));
    const exits = [...new Map(sentEvents(fetchMock).filter((e: any) => e.type === 'page_exit' && e.ts === nowRef.t).map((e: any) => [e.seq, e])).values()];
    expect(exits).toHaveLength(1);
    expect(exits[0].dwellMs).toBe(5_000);
    tracker.stop();
  });

  it('a tab closed without ever being viewed reports no dwell', async () => {
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const nowRef = { t: 2_000_000 };
    presetVisibility('hidden');
    const tracker = new BehaviorTracker({
      apiUrl: '', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => false, onProactive: vi.fn(), now: () => nowRef.t,
    });
    tracker.start();
    await tracker.flush();
    fetchMock.mockClear();

    nowRef.t += 10 * 60_000;
    window.dispatchEvent(new Event('pagehide'));
    await tracker.flush();
    const exits = [...new Map(sentEvents(fetchMock).filter((e: any) => e.type === 'page_exit' && e.ts === nowRef.t).map((e: any) => [e.seq, e])).values()];
    expect(exits).toHaveLength(1);
    expect(exits[0].dwellMs).toBe(0);
    tracker.stop();
  });

  it('guard: visible hesitation and dwell are unchanged', async () => {
    vi.useFakeTimers();
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const onProactive = vi.fn();
    const tracker = new BehaviorTracker({
      apiUrl: '', tenantId: 't1', getToken: () => 'tok', hesitationMs: 1000,
      isEngaged: () => false, onProactive,
    });
    tracker.start();
    await vi.advanceTimersByTimeAsync(1100);
    expect(onProactive).toHaveBeenCalledTimes(1);
    tracker.stop();
  });
});
