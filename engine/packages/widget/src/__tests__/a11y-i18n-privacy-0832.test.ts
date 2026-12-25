// @vitest-environment jsdom
// Team 4 2026-12-21 08:32 PKT: reproduce-first for contrast (A7),
// hardcoded-English chrome (A12-5), RTL message direction, char-limit SR.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { t } from '../i18n';

let widget: ChatWidget | null = null;
beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  sessionStorage.clear();
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
});
afterEach(() => { widget?.destroy(); widget = null; vi.unstubAllGlobals(); });

function mount(config: Record<string, unknown> = {}): ChatWidget {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme Pets', ...config } as any);
  widget.mount();
  return widget;
}

describe('a11y/i18n 0832', () => {
  it('unread badge white-on-red meets 4.5:1 (not #EF4444 = 3.76:1)', () => {
    mount();
    const badge = document.querySelector('.cw-bubble-badge') as HTMLElement;
    expect(badge.style.background).not.toContain('239, 68, 68');
    expect(badge.style.background).toContain('220, 38, 38'); // #DC2626 = 4.83:1
  });

  it('injected CSS has no #9CA3AF small text (2.54:1) and welcome meta >=11px', () => {
    mount();
    const css = document.getElementById('cw-widget-styles')?.textContent || '';
    expect(css).not.toMatch(/\.cw-welcome-section-meta \{[^}]*#9CA3AF/i);
    expect(css).toMatch(/\.cw-welcome-section-meta \{ font-size:11px; color:#6B7280; \}/);
  });

  it('product-card chrome strings are localized, not hardcoded English', () => {
    expect(t('product.view', 'en')).toBe('View product'); // fe1032: arrow is SVG now, not a glyph
    expect(t('product.ask_order', 'en')).toBe('Ask to order');
    expect(t('product.source', 'en')).toBe('Source:');
    for (const loc of ['es', 'fr', 'de', 'nl', 'it', 'pt']) {
      expect(t('product.view', loc), loc).not.toBe('View product');
      expect(t('product.view', loc), loc).toBeTruthy();
    }
    // Team4 2032: bg (and every other locale) now has product.* translated.
    expect(t('product.view', 'bg')).toBe('Виж продукта');
    // Team4 0432: placeholder rotations are translated too — bg no
    // longer falls back to English for saas placeholders.
    expect(t('placeholder.saas_0', 'bg')).not.toBe(t('placeholder.saas_0', 'en'));
    expect(t('placeholder.saas_0', 'bg')).toBeTruthy();
  });

  it('message content and input carry dir=auto so Arabic/Urdu render RTL', () => {
    const w = mount();
    w.toggle();
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    expect(input.getAttribute('dir')).toBe('auto');
    expect(input.getAttribute('enterkeyhint')).toBe('send');
    (w as any).addMessage({ id: 'm1', role: 'user', content: 'قیمت کیا ہے؟', timestamp: Date.now() });
    const content = document.querySelector('.cw-message-content') as HTMLElement;
    expect(content?.getAttribute('dir')).toBe('auto');
  });

  it('char counter is visual-only (no live-region spam), colour passes contrast', () => {
    // 00:32 2026-12-22: aria-live counter spoke the count on every
    // keystroke past 1500; threshold announcements moved to the
    // body-level announcer (a11y-char-counter-0032.test.ts).
    const w = mount();
    w.toggle();
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    const counter = document.querySelector('.cw-char-counter') as HTMLElement;
    expect(counter.id).toBeTruthy();
    expect(counter.getAttribute('aria-live')).toBeNull();
    expect(counter.getAttribute('aria-hidden')).toBe('true');
    input.value = 'x'.repeat(1600);
    (w as any).updateCharCounter();
    expect(counter.style.color).not.toContain('156, 163, 175'); // #9CA3AF
  });
});
