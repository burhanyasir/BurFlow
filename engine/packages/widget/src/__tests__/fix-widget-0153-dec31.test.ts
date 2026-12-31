// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget, formatMessageTime } from '../chat-ui';
import { t } from '../i18n';

/** VM visual 2026-12-31 00:56 PKT (aa53923) widget defects:
 *  1. no RTL/language selector visible in the widget
 *  2. placeholder stayed English rotating after a Roman Urdu switch
 *  3. auto-open popup collapsed, blocking the first chip click
 *  4. pre-seeded 12:00 AM conversation on open */
let widget: ChatWidget | undefined;

beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  window.localStorage.clear();
  // Consent already decided (site flag): these suites test the teaser,
  // which now yields the launcher corner to the undecided consent prompt.
  (window as any).BurFlowConsent = 'denied';
  window.sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
});
afterEach(() => {
  widget?.destroy?.(); widget = undefined;
  document.body.innerHTML = '';
  document.documentElement.classList.remove('cw-widget-open');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function mount(extra: Record<string, unknown> = {}) {
  widget = new ChatWidget({
    apiUrl: 'http://test', tenantId: 'brandco-fix0153', greeting: 'Hi!',
    locale: 'en', businessProfile: { businessType: 'ecommerce' },
    ...extra,
  } as any);
  widget.mount();
  return widget;
}

const input = () => document.querySelector('.cw-input') as HTMLTextAreaElement;
const panel = () => document.querySelector('.cw-preopen-panel') as HTMLElement;

describe('fix0153 placeholder follows the visitor language', () => {
  it('Roman Urdu typed message switches the rotating placeholder', () => {
    const w = mount();
    w.toggle();
    expect(input().placeholder).toBe(t('placeholder.ecommerce_0', 'en'));

    (w as any).noteVisitorMessageLanguage('mujhe vest ki price batao, delivery kitne din mein milegi?');
    const rotation: string[] = (w as any).placeholders;
    expect(rotation[0]).toBe(t('placeholder.ecommerce_0', 'ur-latn'));
    expect(rotation[0]).not.toBe(t('placeholder.ecommerce_0', 'en'));
    for (const p of rotation) {
      expect(p).not.toMatch(/Ask about|How fast|return policy|in stock/);
    }
    // Empty composer repaints immediately, not on the next 3s tick.
    expect(input().placeholder).toBe(rotation[0]);
  });

  it('clear English hands the placeholder back to the configured locale', () => {
    const w = mount();
    w.toggle();
    (w as any).noteVisitorMessageLanguage('mujhe price batao, yeh chahiye hai');
    expect((w as any).visitorLocale).toBe('ur-latn');
    (w as any).noteVisitorMessageLanguage('what is the price and how much does delivery cost please');
    expect((w as any).visitorLocale).toBeNull();
    expect((w as any).placeholders[0]).toBe(t('placeholder.ecommerce_0', 'en'));
  });

  it('ambiguous short message changes nothing', () => {
    const w = mount();
    w.toggle();
    (w as any).noteVisitorMessageLanguage('mujhe price batao, yeh chahiye hai');
    (w as any).noteVisitorMessageLanguage('ok');
    expect((w as any).visitorLocale).toBe('ur-latn');
  });
});

describe('fix0153 visible language / RTL selector', () => {
  it('header carries a selector with ar/ur/Roman Urdu; picking ar flips dir', () => {
    const w = mount();
    w.toggle();
    const select = document.querySelector('.cw-language') as HTMLSelectElement;
    expect(select).toBeTruthy();
    const values = [...select.options].map((o) => o.value);
    expect(values).toContain('ar');
    expect(values).toContain('ur');
    expect(values).toContain('ur-latn');

    select.value = 'ar';
    select.dispatchEvent(new Event('change'));
    const container = document.querySelector('.cw-container') as HTMLElement;
    expect(container.getAttribute('dir')).toBe('rtl');
    expect(container.getAttribute('lang')).toBe('ar');
    expect((w as any).placeholders[0]).toBe(t('placeholder.ecommerce_0', 'ar'));
  });

  it('the pick survives a remote-config poll and a remount', () => {
    const w = mount();
    w.toggle();
    const select = document.querySelector('.cw-language') as HTMLSelectElement;
    select.value = 'ur';
    select.dispatchEvent(new Event('change'));
    expect(document.querySelector('.cw-container')?.getAttribute('dir')).toBe('rtl');

    // Tenant locale lands again on the next poll: visitor pick wins.
    (w as any).applyRemoteConfig({ locale: 'en' });
    expect((w as any).config.locale).toBe('ur');
    expect(document.querySelector('.cw-container')?.getAttribute('dir')).toBe('rtl');

    w.destroy(); widget = undefined;
    document.body.innerHTML = '';
    const w2 = mount();
    expect((w2 as any).config.locale).toBe('ur');
  });
});

describe('fix0153 pre-open popup does not collapse under the pointer', () => {
  it('hovering the panel defers auto-dismiss; leaving lets it land', async () => {
    vi.useFakeTimers();
    mount();
    await vi.advanceTimersByTimeAsync(2_100);
    expect(panel().style.getPropertyValue('display')).toBe('flex');

    panel().dispatchEvent(new Event('pointerenter'));
    // Well past the 10s visible window: still up under the cursor.
    await vi.advanceTimersByTimeAsync(15_000);
    expect(panel().style.getPropertyValue('display')).toBe('flex');

    panel().dispatchEvent(new Event('pointerleave'));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(panel().style.getPropertyValue('display')).toBe('none');
  });

  it('pointer press on a chip defers collapse until release', async () => {
    vi.useFakeTimers();
    mount();
    await vi.advanceTimersByTimeAsync(2_100);
    const option = panel().querySelector('.cw-preopen-option') as HTMLElement;
    option.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(panel().style.getPropertyValue('display')).toBe('flex');
    option.dispatchEvent(new Event('pointerup', { bubbles: true }));
    panel().dispatchEvent(new Event('pointerleave'));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(panel().style.getPropertyValue('display')).toBe('none');
  });

  it('guard: untouched teaser still auto-dismisses', async () => {
    vi.useFakeTimers();
    mount();
    await vi.advanceTimersByTimeAsync(2_100);
    expect(panel().style.getPropertyValue('display')).toBe('flex');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(panel().style.getPropertyValue('display')).toBe('none');
  });
});

describe('fix0153 no pre-seeded 12:00 AM conversation', () => {
  it('lone restored welcome is re-stamped to this visit', () => {
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    // Seed a session + lone welcome from midnight, as a returning
    // visitor's storage would hold it.
    window.localStorage.setItem('cw_session_brandco-fix0153', JSON.stringify({
      sessionId: 'session_fix0153seed', expiresAt: Date.now() + 60_000,
    }));
    window.localStorage.setItem('cw_msgs_session_fix0153seed', JSON.stringify([
      { id: 'w1', role: 'assistant', content: 'Hi!', timestamp: midnight.getTime() },
    ]));
    const w = mount();
    const msgs = (w as any).messages;
    expect(msgs).toHaveLength(1);
    expect(msgs[0].timestamp).toBeGreaterThan(midnight.getTime());
    expect(Date.now() - msgs[0].timestamp).toBeLessThan(60_000);
  });

  it('epoch/invalid stored stamps heal instead of rendering 12:00 AM', () => {
    window.localStorage.setItem('cw_session_brandco-fix0153', JSON.stringify({
      sessionId: 'session_fix0153seed', expiresAt: Date.now() + 60_000,
    }));
    window.localStorage.setItem('cw_msgs_session_fix0153seed', JSON.stringify([
      { id: 'u1', role: 'user', content: 'hello', timestamp: 0 },
      { id: 'a1', role: 'assistant', content: 'hi there', timestamp: 'junk' },
    ]));
    const w = mount();
    for (const m of (w as any).messages) {
      expect(m.timestamp).toBeGreaterThan(0);
      expect(Date.now() - m.timestamp).toBeLessThan(60_000);
    }
  });

  it('a message from an earlier day shows its date, today does not', () => {
    const yesterday = Date.now() - 26 * 60 * 60 * 1000;
    const dated = formatMessageTime(yesterday, 'en');
    const today = formatMessageTime(Date.now(), 'en');
    expect(dated).toContain(',');
    expect(dated.length).toBeGreaterThan(today.length);
    expect(today).not.toContain(',');
    // Invalid stamp never renders the epoch.
    expect(formatMessageTime(0, 'en')).toBe(today);
  });
});
