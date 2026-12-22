// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { t, LOCALES } from '../i18n';

// Team4 2026-12-22 04:32 PKT — placeholder starter-copy i18n class, the
// largest residual from 02:32. The saas/restaurant/education/realestate/
// services placeholder rotations (20 keys) existed only in English, so a
// German restaurant visitor's input rotated English questions while the
// rest of the chrome was German; the handoff phone/message placeholders
// were English in every locale too (missing in 12, English copy in 11).
// 506 strings. Fix: translate all 22 keys in all 23 non-English locales.
// Native-speaker review still pending — jsdom evidence only, no real
// SR/device claim.

const KEYS = [
  ...['saas', 'restaurant', 'education', 'realestate', 'services'].flatMap((v) =>
    [0, 1, 2, 3].map((i) => `placeholder.${v}_${i}`),
  ),
  'handoff.phone_placeholder',
  'handoff.message_placeholder',
];

let widget: ChatWidget | null = null;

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

describe('placeholder copy i18n (0432)', () => {
  it('every placeholder/handoff key is translated in all 23 non-English locales', () => {
    const englishFallback: string[] = [];
    for (const locale of LOCALES) {
      if (locale === 'en') continue;
      for (const key of KEYS) {
        const value = t(key as any, locale);
        if (!value || value === t(key as any, 'en')) englishFallback.push(`${locale}:${key}`);
      }
    }
    expect(englishFallback).toEqual([]);
  });

  it('spot checks read as the locale, not English', () => {
    expect(t('placeholder.restaurant_0' as any, 'de')).toMatch(/Speisekarte|Menü/);
    expect(t('placeholder.saas_2' as any, 'es')).toMatch(/demo/i);
    expect(t('placeholder.saas_2' as any, 'es')).not.toBe(t('placeholder.saas_2' as any, 'en'));
    expect(t('handoff.phone_placeholder' as any, 'fr')).toMatch(/téléphone/i);
    expect(t('handoff.message_placeholder' as any, 'bg')).not.toBe('Additional notes');
  });

  it('a German restaurant widget rotates German placeholders, never English', () => {
    widget = new ChatWidget({
      apiUrl: 'http://test',
      companyName: 'Gasthaus',
      locale: 'de',
      businessProfile: { businessType: 'restaurant' },
    } as any);
    widget.mount();
    widget.toggle();
    const rotation: string[] = (widget as any).placeholders;
    expect(rotation).toHaveLength(4);
    for (const p of rotation) {
      expect(p).not.toMatch(/menu|reservation|opening hours|vegetarian options/i);
    }
    expect(rotation.join(' ')).toMatch(/Speisekarte|Menü|Reservierung|Öffnungszeiten|vegetarisch/);
  });

  it('English placeholders are unchanged', () => {
    expect(t('placeholder.saas_0' as any, 'en')).toBe('Ask about pricing or plans...');
    expect(t('placeholder.restaurant_3' as any, 'en')).toBe('Do you have vegetarian options?');
    expect(t('handoff.phone_placeholder' as any, 'en')).toBe('Phone number');
  });
});
