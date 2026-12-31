// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BehaviorTracker } from '../behavior';

/**
 * Team2 2026-12-24 bought/visitor audit — reproduce-first gaps:
 * 1. Widget queue cap is 30 but the server rejects batches >20
 *    (MAX_EVENTS_PER_BATCH in saas-api visitor-behavior). Events
 *    queued while the widget token is still in flight (cold wake)
 *    were sent as ONE oversized batch -> 400 -> every queued
 *    page_view / add_to_cart in it was lost.
 * 2. A transient ingest failure (5xx / network, e.g. backend cold
 *    wake) dropped the batch forever, even though the server
 *    dedupes replays by session+type+seq, so a retry is safe.
 * 3. Add-to-cart detection only read textContent/aria/id/class:
 *    <input type=submit value="Add to cart">, a Shopify product
 *    form (action=/cart/add, button name="add") and data-add-to-cart
 *    hooks were invisible, so real add-to-cart clicks never
 *    reached the dashboard funnel.
 */

function sentBatches(fetchMock: any): any[][] {
  return fetchMock.mock.calls.map((call: any[]) => JSON.parse(call[1].body).events);
}
function sentEvents(fetchMock: any): any[] {
  return sentBatches(fetchMock).flat();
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

describe('team2 visitor flush + add-to-cart gaps', () => {
  it('chunks a >20-event queue into server-legal batches (<=20 each), losing nothing', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 202, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);
    let token: string | undefined;
    const tracker = new BehaviorTracker({
      apiUrl: 'https://api.example', tenantId: 't1', getToken: () => token,
      isEngaged: () => false, onProactive: vi.fn(),
    });
    tracker.start(); // page_view + product_view queued, no token yet
    for (let i = 0; i < 23; i += 1) {
      tracker.emit({ type: 'add_to_cart', path: '/products/cooling-vest', pageType: 'product' });
    }
    await tracker.flush();
    expect(fetchMock).not.toHaveBeenCalled();
    token = 'tok';
    await tracker.flush();
    const batches = sentBatches(fetchMock);
    expect(batches.length).toBeGreaterThan(1);
    for (const batch of batches) expect(batch.length).toBeLessThanOrEqual(20);
    const events = sentEvents(fetchMock);
    expect(events).toHaveLength(25);
    expect(events.filter((e: any) => e.type === 'add_to_cart')).toHaveLength(23);
    // Order preserved across chunks (seq ascending).
    const seqs = events.map((e: any) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    tracker.stop();
  });

  it('requeues events after a transient 503 so the next flush delivers them once', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) })
      .mockResolvedValue({ ok: true, status: 202, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);
    const tracker = new BehaviorTracker({
      apiUrl: 'https://api.example', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => false, onProactive: vi.fn(),
    });
    tracker.start();
    await tracker.flush(); // 503 — cold wake
    await tracker.flush(); // retry must deliver the same events
    const okBatches = sentBatches(fetchMock).slice(1);
    expect(okBatches.flat().map((e: any) => e.type)).toEqual(['page_view', 'product_view']);
    tracker.stop();
  });

  it('requeues after a network throw, but drops a permanent 400', async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new Error('network down'))
      .mockResolvedValue({ ok: true, status: 202, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);
    const tracker = new BehaviorTracker({
      apiUrl: 'https://api.example', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => false, onProactive: vi.fn(),
    });
    tracker.start();
    await tracker.flush();
    await tracker.flush();
    expect(sentBatches(fetchMock).slice(1).flat().map((e: any) => e.type)).toContain('page_view');
    tracker.stop();

    window.sessionStorage.clear();
    const badMock = vi.fn().mockResolvedValue({ ok: false, status: 400, json: async () => ({}) });
    vi.stubGlobal('fetch', badMock);
    const tracker2 = new BehaviorTracker({
      apiUrl: 'https://api.example', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => false, onProactive: vi.fn(),
    });
    tracker2.start();
    await tracker2.flush();
    await tracker2.flush(); // 400 batch must not poison every later flush
    expect(badMock).toHaveBeenCalledTimes(1);
    tracker2.stop();
  });

  it('detects add-to-cart via submit value, Shopify /cart/add form, and data hook', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 202, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);
    document.body.innerHTML = `
      <input id="a" type="submit" value="Add to cart">
      <form action="/cart/add" method="post"><button id="b" type="submit" name="add"><span>＋</span></button></form>
      <button id="c" data-add-to-cart>+</button>
      <form action="/newsletter" method="post"><input id="d" type="submit" value="Subscribe"></form>
      <button id="e">Add a review</button>`;
    const tracker = new BehaviorTracker({
      apiUrl: 'https://api.example', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => false, onProactive: vi.fn(),
    });
    tracker.start();
    for (const id of ['a', 'b', 'c', 'd', 'e']) document.getElementById(id)!.click();
    await tracker.flush();
    const events = sentEvents(fetchMock);
    expect(events.filter((e: any) => e.type === 'add_to_cart')).toHaveLength(3);
    // Labels/values still never leave the page.
    expect(JSON.stringify(events)).not.toContain('Subscribe');
    expect(JSON.stringify(events)).not.toContain('review');
    tracker.stop();
  });
});
