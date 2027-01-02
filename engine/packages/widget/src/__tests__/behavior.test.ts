// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  BehaviorTracker, classifyBehaviorPath, proactivePromptFor, assignProactiveVariant, behaviorSourceBucket,
} from '../behavior';

function mockFetchOk() {
  return vi.fn().mockResolvedValue({ ok: true, status: 202, json: async () => ({ recorded: 1 }) });
}

function sentEvents(fetchMock: any): any[] {
  return fetchMock.mock.calls.flatMap((call: any[]) => JSON.parse(call[1].body).events);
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

describe('classifyBehaviorPath + proactive copy', () => {
  it('classifies store paths', () => {
    expect(classifyBehaviorPath('/')).toBe('home');
    expect(classifyBehaviorPath('/products/vest')).toBe('product');
    expect(classifyBehaviorPath('/cart')).toBe('cart');
    expect(classifyBehaviorPath('/checkout')).toBe('checkout');
    expect(classifyBehaviorPath('/pricing')).toBe('pricing');
  });

  it('gives contextual cart/product/pricing prompts', () => {
    expect(proactivePromptFor('hesitation', 'cart').message).toContain('checkout');
    expect(proactivePromptFor('exit_intent', 'product').message).toContain('Before you go');
    expect(proactivePromptFor('hesitation', 'pricing').options.join(' ')).toContain('Compare plans');
  });
});

describe('BehaviorTracker', () => {
  it('emits page + product view with pathname only, no query', async () => {
    window.history.replaceState({}, '', '/products/cooling-vest?email=jane@example.com');
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const tracker = new BehaviorTracker({
      apiUrl: 'https://api.example', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => false, onProactive: vi.fn(),
    });
    tracker.start();
    await tracker.flush();
    const events = sentEvents(fetchMock);
    expect(events.map((e: any) => e.type)).toEqual(['page_view', 'product_view']);
    expect(fetchMock).toHaveBeenCalledTimes(1); // same-tick events batch into one request
    expect(events[0].path).toBe('/products/cooling-vest');
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain('jane');
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body.consent).toBe('granted');
    expect(body.sessionKey).toBeTruthy();
    tracker.stop();
  });

  it('queues until a token arrives, then flushes', async () => {
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    let token: string | undefined;
    const tracker = new BehaviorTracker({
      apiUrl: '', tenantId: 't1', getToken: () => token,
      isEngaged: () => false, onProactive: vi.fn(),
    });
    tracker.start();
    await tracker.flush();
    expect(fetchMock).not.toHaveBeenCalled();
    token = 'tok';
    await tracker.flush();
    expect(fetchMock).toHaveBeenCalled();
    tracker.stop();
  });

  it('records nothing when consent is denied or behavior is off', async () => {
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    for (const opts of [{ consent: 'denied' as const }, { behaviorEnabled: false }]) {
      const tracker = new BehaviorTracker({
        apiUrl: '', tenantId: 't1', getToken: () => 'tok',
        isEngaged: () => false, onProactive: vi.fn(), ...opts,
      });
      tracker.start();
      tracker.emit({ type: 'page_view', path: '/', pageType: 'home' });
      await tracker.flush();
      tracker.stop();
    }
    (window as any).BurFlowConsent = 'denied';
    const tracker = new BehaviorTracker({
      apiUrl: '', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => false, onProactive: vi.fn(),
    });
    tracker.start();
    await tracker.flush();
    tracker.stop();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('hesitation fires proactive once per session, even across trackers', async () => {
    vi.useFakeTimers();
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const onProactive = vi.fn();
    const make = () => new BehaviorTracker({
      apiUrl: '', tenantId: 't1', getToken: () => 'tok', hesitationMs: 1000,
      isEngaged: () => false, onProactive,
    });
    const first = make();
    first.start();
    await vi.advanceTimersByTimeAsync(1100);
    expect(onProactive).toHaveBeenCalledTimes(1);
    expect(onProactive.mock.calls[0][0]).toMatchObject({ trigger: 'hesitation', pageType: 'product' });
    first.stop();

    // New page load, same tab session: proactive must not fire again.
    const second = make();
    second.start();
    await vi.advanceTimersByTimeAsync(1100);
    expect(onProactive).toHaveBeenCalledTimes(1);
    second.stop();
  });

  it('exit intent fires once and respects engagement', async () => {
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const onProactive = vi.fn();
    let engaged = false;
    const tracker = new BehaviorTracker({
      apiUrl: '', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => engaged, onProactive,
    });
    tracker.start();
    document.dispatchEvent(new MouseEvent('mouseleave', { clientY: 0 } as any));
    document.dispatchEvent(new MouseEvent('mouseleave', { clientY: 0 } as any));
    await tracker.flush();
    expect(onProactive).toHaveBeenCalledTimes(1);
    expect(sentEvents(fetchMock).filter((e: any) => e.type === 'exit_intent')).toHaveLength(1);
    tracker.stop();

    window.sessionStorage.clear();
    engaged = true;
    const engagedTracker = new BehaviorTracker({
      apiUrl: '', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => engaged, onProactive,
    });
    engagedTracker.start();
    document.dispatchEvent(new MouseEvent('mouseleave', { clientY: 0 } as any));
    expect(onProactive).toHaveBeenCalledTimes(1);
    engagedTracker.stop();
  });

  it('detects add-to-cart clicks without sending the label', async () => {
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    document.body.innerHTML = '<button id="buy">Add to cart</button><button id="other">Read reviews</button>';
    const tracker = new BehaviorTracker({
      apiUrl: '', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => false, onProactive: vi.fn(),
    });
    tracker.start();
    document.getElementById('buy')!.click();
    document.getElementById('other')!.click();
    await tracker.flush();
    const events = sentEvents(fetchMock);
    expect(events.filter((e: any) => e.type === 'add_to_cart')).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain('Read reviews');
    tracker.stop();
  });
});

describe('behaviorSourceBucket', () => {
  it('buckets referrer domains by category, never returning the URL', () => {
    expect(behaviorSourceBucket('https://www.google.com/search?q=vest', '', 'shop.example')).toBe('google');
    expect(behaviorSourceBucket('https://l.instagram.com/?u=https://shop.example', '', 'shop.example')).toBe('instagram');
    expect(behaviorSourceBucket('https://www.pinterest.com/pin/1', '', 'shop.example')).toBe('social');
    expect(behaviorSourceBucket('https://search.yahoo.com/search', '', 'shop.example')).toBe('search');
    expect(behaviorSourceBucket('https://some-blog.example/post?email=jane@example.com', '', 'shop.example')).toBe('referral');
    expect(behaviorSourceBucket('https://notgoogle.com/', '', 'shop.example')).toBe('referral');
    expect(behaviorSourceBucket('', '', 'shop.example')).toBe('direct');
    expect(behaviorSourceBucket('https://shop.example/cart', '', 'shop.example')).toBe('direct');
    expect(behaviorSourceBucket('not a url', '', 'shop.example')).toBe('direct');
  });

  it('allowlisted utm_source wins; unlisted collapses to campaign', () => {
    expect(behaviorSourceBucket('https://www.google.com/', '?utm_source=Instagram', 'shop.example')).toBe('instagram');
    expect(behaviorSourceBucket('', '?utm_source=fb', 'shop.example')).toBe('facebook');
    expect(behaviorSourceBucket('', '?utm_source=jane@example.com', 'shop.example')).toBe('campaign');
    expect(behaviorSourceBucket('', '?utm_source=partner-42-secret', 'shop.example')).toBe('campaign');
  });
});

describe('journey signals: source, seq/ts, page_exit dwell', () => {
  function makeTracker(fetchMock: any, nowRef: { t: number }) {
    vi.stubGlobal('fetch', fetchMock);
    return new BehaviorTracker({
      apiUrl: '', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => false, onProactive: vi.fn(), now: () => nowRef.t,
    });
  }

  it('stamps monotonic seq + ts and attaches the source bucket to page_view only', async () => {
    window.history.replaceState({}, '', '/products/cooling-vest?utm_source=tiktok&email=jane@example.com');
    const fetchMock = mockFetchOk();
    const tracker = makeTracker(fetchMock, { t: 1_700_000_000_000 });
    tracker.start();
    await tracker.flush();
    const events = sentEvents(fetchMock);
    expect(events.map((e: any) => e.seq)).toEqual([1, 2]);
    expect(events.every((e: any) => e.ts === 1_700_000_000_000)).toBe(true);
    expect(events[0]).toMatchObject({ type: 'page_view', source: 'tiktok' });
    expect(events[1].source).toBeUndefined();
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain('jane');
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain('utm');
    tracker.stop();

    // Next page load in the same tab: seq continues, source is remembered
    // even though this page has no utm and a same-site referrer.
    window.history.replaceState({}, '', '/cart');
    const fetch2 = mockFetchOk();
    const second = makeTracker(fetch2, { t: 1_700_000_060_000 });
    second.start();
    await second.flush();
    const events2 = sentEvents(fetch2);
    expect(events2[0]).toMatchObject({ type: 'page_view', path: '/cart', source: 'tiktok', seq: 3 });
    second.stop();
  });

  it('emits page_exit with dwell on pagehide once, and on visibility hide/show cycles', async () => {
    const fetchMock = mockFetchOk();
    const nowRef = { t: 1_000_000 };
    const tracker = makeTracker(fetchMock, nowRef);
    tracker.start();
    await tracker.flush();
    fetchMock.mockClear();

    nowRef.t += 45_000;
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new Event('pagehide'));
    await tracker.flush();
    let exits = sentEvents(fetchMock).filter((e: any) => e.type === 'page_exit');
    expect(exits).toHaveLength(1);
    expect(exits[0]).toMatchObject({ path: '/products/cooling-vest', dwellMs: 45_000 });

    // Tab hidden again after returning: a fresh dwell segment is measured.
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    nowRef.t += 5_000;
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    await tracker.flush();
    // fe1832: flush verifies the ok JSON body before counting a
    // chunk sent, so the first flush is still in flight when the
    // second hide queues its page_exit; the flushAgain retry in
    // the finally sends it a tick after the awaited flush returns
    // (lat1832 pins flush() early-return while in flight).
    await new Promise((r) => setTimeout(r, 0));
    exits = sentEvents(fetchMock).filter((e: any) => e.type === 'page_exit');
    expect(exits).toHaveLength(2);
    expect(exits[1].dwellMs).toBe(5_000);
    tracker.stop();
  });

  it('emits page_exit for the previous page on SPA route change', async () => {
    const fetchMock = mockFetchOk();
    const nowRef = { t: 2_000_000 };
    const tracker = makeTracker(fetchMock, nowRef);
    tracker.start();
    await tracker.flush();
    fetchMock.mockClear();

    nowRef.t += 12_000;
    window.history.replaceState({}, '', '/cart');
    window.dispatchEvent(new Event('popstate'));
    await tracker.flush();
    const events = sentEvents(fetchMock);
    expect(events.map((e: any) => `${e.type}:${e.path}`)).toEqual([
      'page_exit:/products/cooling-vest',
      'page_view:/cart',
      'cart_view:/cart',
    ]);
    expect(events[0].dwellMs).toBe(12_000);
    expect(events.map((e: any) => e.seq)).toEqual([3, 4, 5]);
    tracker.stop();
  });
});


describe('proactive playbook A/B', () => {
  it('assigns variants deterministically and roughly evenly', () => {
    expect(assignProactiveVariant('t1:sess_abc')).toBe(assignProactiveVariant('t1:sess_abc'));
    let a = 0;
    for (let i = 0; i < 1000; i++) {
      if (assignProactiveVariant(`t1:sess_${i}`) === 'a') a += 1;
    }
    expect(a).toBeGreaterThan(350);
    expect(a).toBeLessThan(650);
  });

  it('variant B copy differs from control but keeps the same options', () => {
    for (const pageType of ['cart', 'product', 'pricing', 'other'] as const) {
      const control = proactivePromptFor('hesitation', pageType, 'a');
      const benefit = proactivePromptFor('hesitation', pageType, 'b');
      expect(benefit.variant).toBe('b');
      expect(benefit.message).not.toBe(control.message);
      expect(benefit.options).toEqual(control.options);
      // Neither variant may promise a discount or an outcome.
      expect(`${control.message} ${benefit.message}`).not.toMatch(/% off|discount|guarantee/i);
    }
    expect(proactivePromptFor('hesitation', 'cart').variant).toBe('a');
  });

  it('reports the session variant on shown and outcome events', async () => {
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
    const prompt = onProactive.mock.calls[0][0];
    expect(prompt.variant).toBe(tracker.proactiveVariant);
    expect(prompt.message).toBe(
      proactivePromptFor('hesitation', 'product', tracker.proactiveVariant).message,
    );
    tracker.recordProactiveOutcome('clicked', 'hesitation');
    await tracker.flush();
    const events = sentEvents(fetchMock);
    const shown = events.find((e: any) => e.type === 'proactive_shown');
    const clicked = events.find((e: any) => e.type === 'proactive_clicked');
    expect(shown.variant).toBe(tracker.proactiveVariant);
    expect(clicked.variant).toBe(tracker.proactiveVariant);
    // Non-proactive events never carry a variant.
    expect(events.filter((e: any) => !e.type.startsWith('proactive_'))
      .every((e: any) => e.variant === undefined)).toBe(true);
    tracker.stop();
  });

  it('emits widget_open and message_sent once per tab session, in order', async () => {
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    const tracker = new BehaviorTracker({
      apiUrl: 'https://api.example', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => false, onProactive: vi.fn(),
    });
    tracker.start();
    tracker.recordWidgetOpen();
    tracker.recordWidgetOpen();
    tracker.recordMessageSent();
    tracker.recordMessageSent();
    await tracker.flush();
    const types = sentEvents(fetchMock).map((e: any) => e.type);
    expect(types.filter((x: string) => x === 'widget_open')).toHaveLength(1);
    expect(types.filter((x: string) => x === 'message_sent')).toHaveLength(1);
    expect(types.indexOf('page_view')).toBeLessThan(types.indexOf('widget_open'));
    expect(types.indexOf('widget_open')).toBeLessThan(types.indexOf('message_sent'));
    tracker.stop();
  });
});

describe('bought attribution cart link (groupE jan2)', () => {
  function cartCalls(fetchMock: any): any[] {
    return fetchMock.mock.calls.filter((c: any[]) => String(c[0]).includes('/cart/update.js'));
  }

  it('Shopify /cart/add click stamps burflow_session = behavior sessionKey, once', async () => {
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    document.body.innerHTML = '<form action="/cart/add" method="post"><button id="buy" name="add">Add</button></form>';
    const tracker = new BehaviorTracker({
      apiUrl: 'https://api.example', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => false, onProactive: vi.fn(),
    });
    tracker.start();
    document.getElementById('buy')!.click();
    document.getElementById('buy')!.click();
    await tracker.flush();
    await Promise.resolve();
    const carts = cartCalls(fetchMock);
    expect(carts).toHaveLength(1);
    const behaviorBody = JSON.parse(fetchMock.mock.calls.find((c: any[]) => String(c[0]).includes('api.example'))[1].body);
    expect(JSON.parse(carts[0][1].body)).toEqual({ attributes: { burflow_session: behaviorBody.sessionKey } });
    tracker.stop();
  });

  it('label-only add (non-Shopify) and consent-denied never touch the cart', async () => {
    const fetchMock = mockFetchOk();
    vi.stubGlobal('fetch', fetchMock);
    document.body.innerHTML = '<button id="buy">Add to cart</button>';
    const tracker = new BehaviorTracker({
      apiUrl: '', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => false, onProactive: vi.fn(),
    });
    tracker.start();
    document.getElementById('buy')!.click();
    await tracker.flush();
    expect(cartCalls(fetchMock)).toHaveLength(0);
    tracker.stop();

    window.sessionStorage.clear();
    (window as any).BurFlowConsent = 'denied';
    document.body.innerHTML = '<form action="/cart/add"><button id="buy2" name="add">Add</button></form>';
    const denied = new BehaviorTracker({
      apiUrl: '', tenantId: 't1', getToken: () => 'tok',
      isEngaged: () => false, onProactive: vi.fn(),
    });
    denied.start();
    document.getElementById('buy2')!.click();
    await denied.flush();
    expect(cartCalls(fetchMock)).toHaveLength(0);
    denied.stop();
  });
});
