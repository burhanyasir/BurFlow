// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  BehaviorTracker, classifyBehaviorPath, proactivePromptFor,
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
  delete (window as any).BurFlowConsent;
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
    expect(body.consent).toBe('not_denied');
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
