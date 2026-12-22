// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { t, LOCALES } from '../i18n';

// Team4 2026-12-22 06:32 PKT — scrollable-region + active-card title class.
// 1. .cw-messages is the widget's main scroll region (role=log) but was not
//    keyboard-focusable: a keyboard-only visitor in a plain-text
//    conversation (no links/chips inside) had no way to scroll history
//    (WCAG 2.1.1, axe scrollable-region-focusable). The product-card row
//    already had tabindex=0; the messages log and the scrollable
//    .cw-active-card did not, and neither had a :focus-visible style.
// 2. The active-card title was the raw server card.type title-cased
//    ("Pricing", "Demo Booking", "Lead Form"...) shown in English to every
//    locale. Fix: localized card.active_* keys in all 24 locales, generic
//    localized title for unknown types (no raw English leak).
// jsdom evidence only — no real SR/device claim.

let widget: ChatWidget | null = null;

function mount(config: Record<string, unknown> = {}): ChatWidget {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme Pets', ...config } as any);
  widget.mount();
  widget.toggle();
  return widget;
}

beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  sessionStorage.clear();
  localStorage.clear();
  vi.useFakeTimers();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
});

afterEach(() => {
  widget?.destroy();
  widget = null;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const CARD_KEYS = [
  'card.active_pricing',
  'card.active_demo_booking',
  'card.active_lead_form',
  'card.active_code_snippet',
  'card.active_trust_summary',
  'card.active_default',
] as const;

describe('scrollable regions keyboard-focusable (0632)', () => {
  it('messages log is tabbable, named, and takes focus', () => {
    mount();
    const messages = document.querySelector('.cw-messages') as HTMLElement;
    expect(messages).toBeTruthy();
    expect(messages.getAttribute('role')).toBe('log');
    expect(messages.getAttribute('tabindex')).toBe('0');
    expect(messages.getAttribute('aria-label')).toBeTruthy();
    messages.focus();
    expect(document.activeElement).toBe(messages);
  });

  it('focus-visible style covers messages + active card scroll regions', () => {
    mount();
    const css = document.getElementById('cw-widget-styles')?.textContent || '';
    expect(css).toContain('.cw-messages:focus-visible');
    expect(css).toContain('.cw-active-card:focus-visible');
  });

  it('active card scroll region is tabbable and named by its title', () => {
    const w = mount({ locale: 'de' });
    const card = (w as any).createActiveCard({ type: 'pricing', data: { summary: 'Pro plan' } }) as HTMLElement;
    document.body.appendChild(card);
    expect(card.getAttribute('tabindex')).toBe('0');
    expect(card.getAttribute('role')).toBe('group');
    expect(card.getAttribute('aria-label')).toBe(t('card.active_pricing' as any, 'de'));
    card.focus();
    expect(document.activeElement).toBe(card);
  });
});

describe('active-card title localized (0632)', () => {
  it('German visitor sees a German card title, not raw "Pricing"', () => {
    const w = mount({ locale: 'de' });
    const card = (w as any).createActiveCard({ type: 'pricing', data: {} }) as HTMLElement;
    expect(card.textContent).toContain(t('card.active_pricing' as any, 'de'));
    expect(card.textContent).not.toContain('Pricing');
  });

  it('unknown card type falls back to localized generic title, no raw leak', () => {
    const w = mount({ locale: 'fr' });
    const card = (w as any).createActiveCard({ type: 'some_new_card', data: {} }) as HTMLElement;
    expect(card.textContent).toContain(t('card.active_default' as any, 'fr'));
    expect(card.textContent).not.toContain('Some New Card');
  });

  it('every locale has every card.active_* key, translated (not English copy)', () => {
    for (const key of CARD_KEYS) {
      const en = t(key as any, 'en');
      expect(en, `${key} en`).toBeTruthy();
      for (const locale of LOCALES) {
        const value = t(key as any, locale);
        expect(value, `${key} ${locale}`).toBeTruthy();
        if (locale !== 'en') expect(value, `${key} ${locale}`).not.toBe(en);
      }
    }
  });
});
