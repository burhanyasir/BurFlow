// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { consentChoiceKey } from '../consent';

/**
 * Consent banner 2026-12-31: the consent-granted-only gate
 * (3b519737) left sites without owner consent wiring with zero
 * visitor signals — no grant path existed inside the widget. The
 * built-in prompt appears once per visitor, Accept starts behaviour
 * sends, Decline sends nothing and is never re-asked, DNT/GPC get
 * no prompt and no tracking, and the footer privacy link lets the
 * visitor withdraw or grant later. Chat works regardless.
 */
const TENANT = 't-consent';
let widget: ChatWidget | undefined;
let fetchMock: any;

function behaviorCalls(): any[] {
  return fetchMock.mock.calls.filter((call: any[]) =>
    String(call[0]).includes('/api/widget/behavior'));
}
function sentTypes(): string[] {
  return behaviorCalls().flatMap((call: any[]) =>
    JSON.parse(call[1].body).events.map((e: any) => e.type));
}
function card(): HTMLElement | null {
  return document.querySelector('.cw-consent-card');
}
function cardVisible(): boolean {
  const el = card();
  return Boolean(el && el.style.display !== 'none');
}
function mount(extra: Record<string, unknown> = {}) {
  widget = new ChatWidget({
    apiUrl: 'http://test', tenantId: TENANT, widgetToken: 'tok',
    sessionId: `s-${Math.random()}`, greeting: 'Hi!', ...extra,
  } as any);
  widget.mount();
  return widget;
}
/** Simulate a fresh page load: flag gone, localStorage kept. */
function remount(extra: Record<string, unknown> = {}) {
  widget?.destroy();
  widget = undefined;
  document.body.innerHTML = '';
  delete (window as any).BurFlowConsent;
  return mount(extra);
}

beforeEach(() => {
  vi.useFakeTimers();
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  delete (window as any).BurFlowConsent;
  window.history.replaceState({}, '', '/products/cooling-vest');
  fetchMock = vi.fn(async (url: string) => {
    if (String(url).includes('/api/widget/behavior')) {
      return { ok: true, status: 202, json: async () => ({ recorded: 1 }) };
    }
    if (String(url).includes('/api/chat/history')) {
      return { ok: true, status: 200, json: async () => ({ messages: [] }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  widget?.destroy();
  widget = undefined;
  delete (window as any).BurFlowConsent;
  delete (window.navigator as any).doNotTrack;
  delete (window.navigator as any).globalPrivacyControl;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('consent banner 0253', () => {
  it('shows once with honest wording and equal Accept/Decline; teaser suppressed', async () => {
    mount();
    expect(cardVisible()).toBe(true);
    expect(card()!.textContent).toContain('pages viewed');
    expect(card()!.textContent).toContain('aggregate only');
    expect(card()!.textContent).toContain('nothing is collected unless you accept');
    const accept = card()!.querySelector('.cw-consent-accept') as HTMLElement;
    const decline = card()!.querySelector('.cw-consent-decline') as HTMLElement;
    expect(accept.textContent).toBe('Accept');
    expect(decline.textContent).toBe('Decline');
    // Equal prominence: same flex share, height, size and weight.
    for (const prop of ['flex', 'minHeight', 'fontSize', 'fontWeight'] as const) {
      expect(accept.style[prop]).toBe(decline.style[prop]);
    }
    expect(accept.style.minHeight).toBe('44px');
    // Mobile-safe width cap.
    expect(card()!.style.maxWidth).toBe('320px');
    // Nothing collected while undecided, and the marketing teaser
    // does not stack over the consent decision.
    await vi.advanceTimersByTimeAsync(2500);
    expect(behaviorCalls()).toHaveLength(0);
    const teaser = document.querySelector('.cw-preopen-panel') as HTMLElement;
    expect(teaser.style.display).not.toBe('flex');
  });

  it('accept starts behaviour sends and persists; no prompt on return', async () => {
    mount();
    (card()!.querySelector('.cw-consent-accept') as HTMLElement).click();
    expect(cardVisible()).toBe(false);
    expect(window.localStorage.getItem(consentChoiceKey(TENANT))).toBe('granted');
    await vi.advanceTimersByTimeAsync(1100); // tracker consent poll
    await (widget as any).behaviorTracker.flush();
    expect(sentTypes()).toEqual(['page_view', 'product_view']);
    expect(JSON.parse(behaviorCalls()[0][1].body).consent).toBe('granted');

    remount();
    expect(cardVisible()).toBe(false);
    await (widget as any).behaviorTracker.flush();
    expect(sentTypes()).toContain('page_view');
  });

  it('decline sends nothing, persists, and never re-prompts; chat still works', async () => {
    const w = mount();
    (card()!.querySelector('.cw-consent-decline') as HTMLElement).click();
    expect(cardVisible()).toBe(false);
    expect(window.localStorage.getItem(consentChoiceKey(TENANT))).toBe('denied');
    await vi.advanceTimersByTimeAsync(3000);
    await (w as any).behaviorTracker.flush();
    expect(behaviorCalls()).toHaveLength(0);

    // Chat is not blocked by declining.
    w.toggle();
    expect((w as any).isOpen).toBe(true);
    w.toggle();

    remount();
    expect(cardVisible()).toBe(false);
    await vi.advanceTimersByTimeAsync(2000);
    expect(behaviorCalls()).toHaveLength(0);
  });

  it('chat opens while the prompt is still undecided', () => {
    const w = mount();
    expect(cardVisible()).toBe(true);
    w.toggle();
    expect((w as any).isOpen).toBe(true);
    w.toggle();
    expect((w as any).isOpen).toBe(false);
    expect(cardVisible()).toBe(true); // returns undecided, not decided for them
  });

  it('DNT and GPC: no prompt, no tracking, no privacy link', async () => {
    Object.defineProperty(window.navigator, 'doNotTrack', { value: '1', configurable: true });
    const w = mount();
    expect(card()).toBeNull();
    w.toggle(); // container (and footer row) attach on open
    const row = document.querySelector('.cw-consent-row') as HTMLElement;
    expect(row.style.display).toBe('none');
    await vi.advanceTimersByTimeAsync(2000);
    expect(behaviorCalls()).toHaveLength(0);

    delete (window.navigator as any).doNotTrack;
    Object.defineProperty(window.navigator, 'globalPrivacyControl', { value: true, configurable: true });
    remount();
    expect(card()).toBeNull();
    await vi.advanceTimersByTimeAsync(2000);
    expect(behaviorCalls()).toHaveLength(0);
  });

  it('footer privacy link withdraws consent and stops sends, dropping queued events', async () => {
    const w = mount();
    (card()!.querySelector('.cw-consent-accept') as HTMLElement).click();
    await vi.advanceTimersByTimeAsync(1100);
    await (w as any).behaviorTracker.flush();
    expect(behaviorCalls()).toHaveLength(1);

    // Queue an event, then withdraw before its microtask flush runs:
    // revoked signals must not be sent on a later re-grant either.
    (w as any).behaviorTracker.emit({ type: 'add_to_cart', path: '/products/cooling-vest', pageType: 'product' });
    w.toggle();
    (document.querySelector('.cw-consent-link') as HTMLElement).click();
    const panel = document.querySelector('.cw-consent-panel') as HTMLElement;
    expect(panel.style.display).toBe('block');
    expect(panel.textContent).toContain('currently on');
    (panel.querySelector('.cw-consent-decline') as HTMLElement).click();
    expect(panel.style.display).toBe('none');
    expect(window.localStorage.getItem(consentChoiceKey(TENANT))).toBe('denied');

    await vi.advanceTimersByTimeAsync(2000);
    await (w as any).behaviorTracker.flush();
    expect(behaviorCalls()).toHaveLength(1);
    expect(sentTypes()).not.toContain('add_to_cart');
    expect((w as any).behaviorTracker.emit(
      { type: 'add_to_cart', path: '/products/cooling-vest', pageType: 'product' },
    )).toBe(false);
  });

  it('footer privacy link can grant later after a decline', async () => {
    const w = mount();
    (card()!.querySelector('.cw-consent-decline') as HTMLElement).click();
    await vi.advanceTimersByTimeAsync(1500);
    expect(behaviorCalls()).toHaveLength(0);

    w.toggle();
    (document.querySelector('.cw-consent-link') as HTMLElement).click();
    const panel = document.querySelector('.cw-consent-panel') as HTMLElement;
    expect(panel.textContent).toContain('currently off');
    (panel.querySelector('.cw-consent-accept') as HTMLElement).click();
    expect(window.localStorage.getItem(consentChoiceKey(TENANT))).toBe('granted');
    await vi.advanceTimersByTimeAsync(1100);
    await (w as any).behaviorTracker.flush();
    expect(sentTypes()).toEqual(['page_view', 'product_view']);
  });

  it('no prompt when consent already asserted by embed config or site flag', async () => {
    mount({ behaviorConsent: 'granted' });
    expect(card()).toBeNull();
    await (widget as any).behaviorTracker.flush();
    expect(sentTypes()).toEqual(['page_view', 'product_view']);

    (window as any).BurFlowConsent = 'granted';
    remount();
    // remount clears the flag (fresh load); set it as a site banner would
    // before mount instead:
    widget?.destroy();
    document.body.innerHTML = '';
    (window as any).BurFlowConsent = 'denied';
    mount();
    expect(card()).toBeNull();
  });

  it('owner can disable the prompt (own banner) and behavior-off shows nothing', async () => {
    const w = mount({ consentPromptEnabled: false });
    expect(card()).toBeNull();
    w.toggle();
    expect((document.querySelector('.cw-consent-row') as HTMLElement).style.display).toBe('none');
    await vi.advanceTimersByTimeAsync(2000);
    expect(behaviorCalls()).toHaveLength(0);

    const w2 = remount({ behaviorEnabled: false });
    expect(card()).toBeNull();
    w2.toggle();
    expect((document.querySelector('.cw-consent-row') as HTMLElement).style.display).toBe('none');
  });

  it('privacy link survives white-label hideBranding', () => {
    const w = mount({ hideBranding: true });
    w.toggle();
    expect((document.querySelector('.cw-footer') as HTMLElement).style.display).toBe('none');
    expect((document.querySelector('.cw-consent-row') as HTMLElement).style.display).toBe('block');
    expect(document.querySelector('.cw-consent-link')!.textContent).toBe('Privacy choices');
  });

  it('Arabic prompt is RTL with Arabic strings; Roman Urdu stays LTR', () => {
    mount({ locale: 'ar' });
    expect(card()!.getAttribute('dir')).toBe('rtl');
    expect(card()!.getAttribute('lang')).toBe('ar');
    expect(card()!.querySelector('.cw-consent-accept')!.textContent).toBe('قبول');
    expect(card()!.querySelector('.cw-consent-decline')!.textContent).toBe('رفض');

    remount({ locale: 'ur-latn' });
    expect(card()!.getAttribute('dir')).toBe('ltr');
    expect(card()!.querySelector('.cw-consent-accept')!.textContent).toBe('Qabool karein');
    expect(card()!.querySelector('.cw-consent-decline')!.textContent).toBe('Inkar karein');
  });
});
