// @vitest-environment jsdom
// Team4 2026-12-25 10:32 PKT: 0832 round ke baad baqi i18n-string
// glyphs — handoff.success ka ✓ (20 locales) aur →/← arrows
// (preopen.escape, welcome.escape, product.view, product.ask_order,
// kul 92) ab bhi font glyphs hain. Host/VM font mein ye blocks na
// hon to tofu box — wahi class jo Restart ↻/chevron/emoji mein fix
// hui. Glyph i18n string se nikle, render site par inline SVG aaye
// (aria-hidden, accessible name text hi rahe, RTL mein arrow mirror).
// … · — ؟ ۔ jaisi aam punctuation language text hai, chrome nahi —
// woh barkarar.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget, chromeIconSvg } from '../chat-ui';
import { LOCALES, t } from '../i18n';

const GLYPH = /[✓→←]/;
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

describe('fe1032 i18n glyph chrome to SVG', () => {
  it('no locale chrome string carries check/arrow glyphs', () => {
    for (const locale of LOCALES) {
      for (const key of ['handoff.success', 'preopen.escape', 'welcome.escape', 'product.view', 'product.ask_order']) {
        expect(t(key, locale), `${locale} ${key}`).not.toMatch(GLYPH);
        expect(t(key, locale).trim().length, `${locale} ${key}`).toBeGreaterThan(3);
      }
    }
  });

  it('chromeIconSvg has distinct check and arrow icons, decorative', () => {
    for (const name of ['check', 'arrow']) {
      const svg = chromeIconSvg(name, 14);
      expect(svg).toContain('<svg');
      expect(svg).toContain('aria-hidden="true"');
      expect(svg).not.toMatch(GLYPH);
    }
    expect(chromeIconSvg('check')).not.toBe(chromeIconSvg('arrow'));
    // Unknown names still fall back to sparkles, not to check/arrow.
    expect(chromeIconSvg('nope')).not.toBe(chromeIconSvg('check'));
  });

  it('preopen escape renders text + SVG arrow, no glyph (en + ar RTL mirror)', () => {
    for (const locale of ['en', 'ar']) {
      document.body.innerHTML = '';
      widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme', locale } as any);
      widget.mount();
      (widget as any).createPreOpenPanel();
      const btn = document.querySelector('.cw-preopen-escape') as HTMLElement;
      expect(btn, locale).not.toBeNull();
      expect(btn.textContent).not.toMatch(GLYPH);
      expect(btn.textContent).toContain(t('preopen.escape', locale).trim());
      const svg = btn.querySelector('svg');
      expect(svg, locale).not.toBeNull();
      expect(svg!.getAttribute('aria-hidden')).toBe('true');
      if (locale === 'ar') {
        // Arrow points inline-end: mirrored in RTL (class or transform).
        expect(btn.innerHTML + (btn.getAttribute('dir') || '')).toMatch(/scaleX\(-1\)|rtl/);
      }
      widget.destroy();
      widget = null;
    }
  });

  it('handoff success renders SVG check + status text, no glyph', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) }));
    widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme', locale: 'en' } as any);
    widget.mount();
    (widget as any).toggle();
    (widget as any).showHandoffForm();
    const email = document.querySelector('.cw-handoff-email') as HTMLInputElement;
    expect(email).not.toBeNull();
    email.value = 'visitor@example.com';
    const submit = document.querySelector('.cw-handoff-submit') as HTMLButtonElement;
    submit.click();
    await vi.waitFor(() => {
      expect(document.querySelector('.cw-handoff')?.textContent).toContain('Request sent');
    });
    const box = document.querySelector('.cw-handoff') as HTMLElement;
    expect(box.textContent).not.toMatch(GLYPH);
    const status = box.querySelector('[role="status"]') as HTMLElement;
    expect(status).not.toBeNull();
    expect(status.querySelector('svg')).not.toBeNull();
  });
});
