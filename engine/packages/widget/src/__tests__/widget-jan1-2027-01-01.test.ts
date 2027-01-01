// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

/**
 * Widget a11y/i18n/privacy slice 2027-01-01 (Team 4 + 18/19).
 * Live defects under test:
 *  1. language selector stayed "English" while replies/placeholder
 *     had switched to Roman Urdu from the visitor's typed message.
 *  2. consent banner inconsistent across tenants (characterization:
 *     per-tenant stored choice + Privacy choices path).
 *  3. restaurant header avatar showed white "A" (mount-time fallback
 *     title initial, never refreshed when remote config named the
 *     tenant and no logo exists).
 *  4. widget opened with prior same-profile history
 *     (characterization: per-tenant 24h session restore, intended).
 * Plus reproducible a11y gaps: consent footer link 32px target,
 * language selector aria-label hardcoded English.
 */
let widget: ChatWidget | undefined;

beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  delete (window as any).BurFlowConsent;
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
});
afterEach(() => {
  widget?.destroy?.(); widget = undefined;
  document.body.innerHTML = '';
  document.documentElement.classList.remove('cw-widget-open');
  vi.unstubAllGlobals();
});

function mount(extra: Record<string, unknown> = {}) {
  widget = new ChatWidget({
    apiUrl: 'http://test', tenantId: 'jan1-tenant', greeting: 'Hi!',
    locale: 'en', businessProfile: { businessType: 'ecommerce' },
    ...extra,
  } as any);
  widget.mount();
  return widget;
}
const select = () => document.querySelector('.cw-language') as HTMLSelectElement;

describe('jan1 language selector follows the visitor chat language', () => {
  it('Roman Urdu typed message moves the selector off English, English moves it back', () => {
    const w = mount();
    w.toggle();
    expect(select().value).toBe('en');
    (w as any).noteVisitorMessageLanguage('mujhe vest ki price batao, delivery kitne din mein milegi?');
    expect(select().value).toBe('ur-latn');
    // Display sync only: no explicit override is persisted.
    expect(window.localStorage.getItem('cw_locale_jan1-tenant')).toBeNull();
    (w as any).noteVisitorMessageLanguage('what is the price and how much does delivery cost please');
    expect(select().value).toBe('en');
  });

  it('an explicit selector pick is never clobbered by visitor-language detection', () => {
    const w = mount();
    w.toggle();
    select().value = 'ar';
    select().dispatchEvent(new Event('change'));
    (w as any).noteVisitorMessageLanguage('mujhe price batao, yeh chahiye hai');
    expect(select().value).toBe('ar');
  });

  it('selector aria-label is localized, not hardcoded English', () => {
    const w = mount({ locale: 'ar' });
    w.toggle();
    expect(select().getAttribute('aria-label')).toBe('اللغة');
    select().value = 'ur';
    select().dispatchEvent(new Event('change'));
    expect(select().getAttribute('aria-label')).toBe('زبان');
  });
});

describe('jan1 header monogram follows the tenant name', () => {
  it('remote config naming the tenant refreshes the mount-time "A" initial', () => {
    const w = mount({ businessProfile: { businessType: 'restaurant' } });
    w.toggle();
    const mono = () => document.querySelector('.cw-logo-monogram') as HTMLElement;
    expect(mono().textContent).toBe('A'); // fallback title at mount
    (w as any).applyRemoteConfig({ companyName: 'Olive Table' });
    expect(document.querySelector('.cw-header')?.textContent).toContain('Olive Table');
    expect(mono().textContent).toBe('O');
  });
});

describe('jan1 consent surface consistency', () => {
  it('fresh tenant gets the banner; decided tenant gets Privacy choices only; another tenant is fresh again', () => {
    const w = mount();
    const card = () => document.querySelector('.cw-consent-card') as HTMLElement | null;
    expect(card()).toBeTruthy();
    expect(card()!.style.display).not.toBe('none');

    (card()!.querySelector('.cw-consent-decline') as HTMLButtonElement).click();
    expect(card()!.style.display).toBe('none');

    // Same tenant, next visit: no re-ask, footer path remains.
    w.destroy(); widget = undefined;
    document.body.innerHTML = '';
    delete (window as any).BurFlowConsent;
    const w2 = mount();
    expect(card()?.style.display ?? 'none').toBe('none');
    w2.toggle();
    const link = document.querySelector('.cw-consent-link') as HTMLButtonElement;
    expect(link).toBeTruthy();
    expect(link.textContent).toContain('Privacy');
    // 44px touch target like every other widget control.
    expect(link.style.minHeight).toBe('44px');

    // Different tenant on the same profile: undecided, banner shows.
    w2.destroy(); widget = undefined;
    document.body.innerHTML = '';
    delete (window as any).BurFlowConsent;
    mount({ tenantId: 'jan1-other-tenant' });
    expect(card()).toBeTruthy();
    expect(card()!.style.display).not.toBe('none');
  });
});

describe('jan1 prior history restore is per-tenant', () => {
  it('same tenant restores its transcript; a different tenant does not see it', () => {
    const sessionId = 'session_jan1history1';
    window.localStorage.setItem('cw_session_jan1-tenant',
      JSON.stringify({ sessionId, expiresAt: Date.now() + 60_000 }));
    window.localStorage.setItem(`cw_msgs_${sessionId}`, JSON.stringify([
      { id: 'm1', role: 'user', content: 'table for two please', timestamp: Date.now() },
      { id: 'm2', role: 'assistant', content: 'Booked for 7pm.', timestamp: Date.now() },
    ]));
    const w = mount();
    w.toggle();
    expect(document.querySelector('.cw-messages')?.textContent).toContain('table for two please');

    w.destroy(); widget = undefined;
    document.body.innerHTML = '';
    const w2 = mount({ tenantId: 'jan1-other-tenant' });
    w2.toggle();
    expect(document.querySelector('.cw-messages')?.textContent).not.toContain('table for two please');
  });
});
