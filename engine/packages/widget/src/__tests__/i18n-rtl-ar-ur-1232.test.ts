// @vitest-environment jsdom
// Team4 2026-12-24 12:32 PKT: Arabic/Urdu widget locale + RTL chrome.
// Before this fix LOCALES held only the 24 EU languages, detectLocale('ar')
// fell back to English, no dir=rtl was ever set on widget chrome, and a
// region-tagged config locale (ar-EG / ur-PK / es-ES) also fell to English.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { t, detectLocale, dirForLocale, isRtlLocale, LOCALES } from '../i18n';

const ARABIC_SCRIPT = /[\u0600-\u06FF]/;

describe('Arabic/Urdu locales', () => {
  it('LOCALES includes ar and ur alongside the 24 EU locales', () => {
    expect(LOCALES).toContain('ar');
    expect(LOCALES).toContain('ur');
    expect(LOCALES).toHaveLength(26);
  });

  it('detectLocale accepts ar/ur and region-tagged config locales', () => {
    expect(detectLocale('ar')).toBe('ar');
    expect(detectLocale('ur')).toBe('ur');
    expect(detectLocale('ar-EG')).toBe('ar');
    expect(detectLocale('ur-PK')).toBe('ur');
    expect(detectLocale('es-ES')).toBe('es');
    expect(detectLocale('xx')).toBe('en');
  });

  it('chrome keys are translated into Arabic script, not English fallback', () => {
    const keys = [
      'bubble.label', 'bubble.aria', 'header.subtitle', 'header.close',
      'input.send', 'input.label', 'input.stop', 'header.restart',
      'chat.messages', 'chat.try_again', 'handoff.submit', 'handoff.success',
      'error.unavailable', 'error.busy', 'welcome.title', 'greeting.default',
      'cta.book_demo', 'cta.contact_sales', 'placeholder.default_0',
      'starter.default_0', 'human.button', 'product.view',
    ];
    for (const locale of ['ar', 'ur']) {
      for (const key of keys) {
        const value = t(key, locale);
        expect(value, `${locale}:${key}`).toBeTruthy();
        expect(value, `${locale}:${key}`).not.toBe(t(key, 'en'));
        expect(value, `${locale}:${key}`).toMatch(ARABIC_SCRIPT);
      }
    }
  });

  it('placeholders survive translation', () => {
    for (const locale of ['ar', 'ur']) {
      expect(t('bubble.unread_one', locale)).toContain('{count}');
      expect(t('bubble.unread_many', locale)).toContain('{count}');
      expect(t('input.limit_warning', locale)).toContain('{remaining}');
      expect(t('greeting.hospitality', locale)).toContain('{company}');
      expect(t('card.pricing_title', locale)).toContain('{company}');
      expect(t('unknown.low', locale)).toContain('{topic}');
    }
  });

  it('dirForLocale/isRtlLocale mark only ar/ur as RTL', () => {
    expect(isRtlLocale('ar')).toBe(true);
    expect(isRtlLocale('ur-PK')).toBe(true);
    expect(isRtlLocale('en')).toBe(false);
    expect(isRtlLocale(undefined)).toBe(false);
    expect(dirForLocale('ar')).toBe('rtl');
    expect(dirForLocale('de')).toBe('ltr');
  });
});

describe('RTL chrome wiring', () => {
  let widget: ChatWidget | null = null;
  beforeEach(() => {
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    sessionStorage.clear();
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  });
  afterEach(() => {
    widget?.destroy();
    widget = null;
    vi.unstubAllGlobals();
  });

  it('Arabic widget bubble carries lang=ar dir=rtl and Arabic label', () => {
    widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme', locale: 'ar' } as any);
    widget.mount();
    const bubble = document.querySelector('.cw-bubble');
    expect(bubble?.getAttribute('lang')).toBe('ar');
    expect(bubble?.getAttribute('dir')).toBe('rtl');
    expect(bubble?.getAttribute('aria-label') || '').toMatch(ARABIC_SCRIPT);
  });

  it('Urdu (region-tagged) widget bubble carries dir=rtl', () => {
    widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme', locale: 'ur-PK' } as any);
    widget.mount();
    const bubble = document.querySelector('.cw-bubble');
    expect(bubble?.getAttribute('dir')).toBe('rtl');
    expect(bubble?.getAttribute('aria-label') || '').toMatch(ARABIC_SCRIPT);
  });

  it('English widget stays LTR (no dir=rtl regression)', () => {
    widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme', locale: 'en' } as any);
    widget.mount();
    const bubble = document.querySelector('.cw-bubble');
    expect(bubble?.getAttribute('dir')).not.toBe('rtl');
  });
});
