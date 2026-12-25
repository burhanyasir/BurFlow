// @vitest-environment jsdom
// Team4 2026-12-25 04:32 PKT: VM visual mein dono widgets (homepage +
// WagBreeze) ke header Restart icon box-glyph (tofu) dikha — icon
// U+21BB font glyph tha jo VM browser font mein maujood nahi. Same
// class: human button ka U+1F464 emoji (emoji font na ho to box).
// Header icons font-independent inline SVG honay chahiye, aria-label
// localized barkarar, SVG screen-reader se hidden.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

describe('header icons are font-independent SVG, not glyphs', () => {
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

  function mount(locale: string) {
    widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme', locale } as any);
    widget.mount();
    (widget as any).toggle();
    return widget as any;
  }

  it('restart button renders an inline SVG, no U+21BB glyph text', () => {
    mount('en');
    const btn = document.querySelector('button.cw-restart') as HTMLButtonElement;
    expect(btn).not.toBeNull();
    expect(btn.querySelector('svg')).not.toBeNull();
    expect(btn.textContent).not.toContain('↻');
    expect(btn.getAttribute('aria-label')).toBe('Restart conversation');
  });

  it('human button renders an inline SVG, no emoji glyph text', () => {
    mount('en');
    const btn = document.querySelector('button.cw-human') as HTMLButtonElement;
    expect(btn).not.toBeNull();
    expect(btn.querySelector('svg')).not.toBeNull();
    expect(btn.textContent).not.toContain('\u{1F464}');
    expect(btn.getAttribute('aria-label')).toBeTruthy();
  });

  it('header SVGs are decorative (aria-hidden, not focusable)', () => {
    mount('ar');
    for (const sel of ['button.cw-restart svg', 'button.cw-human svg']) {
      const svg = document.querySelector(sel) as SVGElement;
      expect(svg, sel).not.toBeNull();
      expect(svg.getAttribute('aria-hidden')).toBe('true');
      expect(svg.getAttribute('focusable')).toBe('false');
    }
    const restart = document.querySelector('button.cw-restart') as HTMLButtonElement;
    expect(restart.getAttribute('aria-label')).toBe('إعادة بدء المحادثة');
  });
});
