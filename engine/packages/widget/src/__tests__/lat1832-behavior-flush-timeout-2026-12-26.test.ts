// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BehaviorTracker } from '../behavior';

/**
 * lat1832 — visitor-behavior flush had NO timeout.
 * Transient handling existed for a 503 / network throw (requeue,
 * bounded retries, server dedupes by session+type+seq), but a
 * cold-wake socket that simply never answers (proxy holds the
 * connection, no 502 yet) left `await fetch(...)` unsettled
 * forever: the `flushing` latch stayed set, every later flush()
 * only set flushAgain, and page_view / add_to_cart / bought
 * signals for the whole session never reached the owner
 * dashboard (Burhan's main product). The flush must abort after
 * a bounded wait, take the existing transient-requeue path, and
 * release the latch so the next trigger delivers the same events.
 */

function sentEvents(fetchMock: any): any[] {
  return fetchMock.mock.calls.flatMap((call: any[]) => JSON.parse(call[1].body).events);
}

/** A fetch that hangs until its AbortSignal fires, like a real
 *  fetch against a socket that never answers. No signal = hangs
 *  forever (the pre-fix behaviour). */
function hangingFetch() {
  return vi.fn((_url: string, init: any) => new Promise((_resolve, reject) => {
    const signal: AbortSignal | undefined = init?.signal;
    if (!signal) return; // never settles
    if (signal.aborted) { reject(new Error('aborted')); return; }
    signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
  }));
}

beforeEach(() => {
  document.body.innerHTML = '';
  window.sessionStorage.clear();
  // Consent-granted-only: these suites exercise collection, so grant.
  (window as any).BurFlowConsent = 'granted';
  window.history.replaceState({}, '', '/products/cooling-vest');
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('lat1832 behavior flush timeout (cold-wake hung socket)', () => {
  it('aborts a hung flush, requeues, and the next flush delivers the same events once', async () => {
    vi.useFakeTimers();
    const hang = hangingFetch();
    const fetchMock = vi.fn()
      .mockImplementationOnce(hang)
      .mockResolvedValue({ ok: true, status: 202, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);
    const tracker = new BehaviorTracker({
      apiUrl: 'https://api.example', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => false, onProactive: vi.fn(), hesitationMs: 10_000_000,
    });
    tracker.start(); // page_view + product_view queued
    let settled = false;
    const first = tracker.flush().then(() => { settled = true; });
    // Well past any sane bound, the hung flush must have settled.
    await vi.advanceTimersByTimeAsync(60_000);
    await first;
    expect(settled).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await tracker.flush(); // latch released: retry delivers, no loss, no dupes beyond replay
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const delivered = sentEvents(fetchMock).slice(2); // first batch was the hung attempt
    expect(delivered.map((e: any) => e.type)).toEqual(['page_view', 'product_view']);
    tracker.stop();
  });

  it('events emitted while a flush hangs are delivered after the timeout retry', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockImplementationOnce(hangingFetch())
      .mockResolvedValue({ ok: true, status: 202, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);
    const tracker = new BehaviorTracker({
      apiUrl: 'https://api.example', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => false, onProactive: vi.fn(), hesitationMs: 10_000_000,
    });
    tracker.start();
    const first = tracker.flush();
    tracker.emit({ type: 'add_to_cart', path: '/products/cooling-vest', pageType: 'product' });
    await tracker.flush(); // in-flight: only sets flushAgain
    await vi.advanceTimersByTimeAsync(60_000);
    await first;
    // flushAgain retry in the finally must have run and delivered
    // the requeued batch plus the add_to_cart, in seq order.
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    const delivered = sentEvents(fetchMock).slice(2);
    expect(delivered.map((e: any) => e.type)).toEqual(['page_view', 'product_view', 'add_to_cart']);
    const seqs = delivered.map((e: any) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a: number, b: number) => a - b));
    tracker.stop();
  });

  it('a fast success is not aborted afterwards (timer cleared)', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 202, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);
    const tracker = new BehaviorTracker({
      apiUrl: 'https://api.example', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => false, onProactive: vi.fn(), hesitationMs: 10_000_000,
    });
    tracker.start();
    await tracker.flush();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const signal: AbortSignal | undefined = fetchMock.mock.calls[0][1].signal;
    expect(signal).toBeDefined();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(signal!.aborted).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1); // no phantom retry
    tracker.stop();
  });
});
