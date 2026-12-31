// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

/** 06:32 PKT 2026-12-31: the language selector shipped in the local
 *  batch sat in a single header row with three 44px icon buttons.
 *  In the 380px panel (300px on a 320px phone) that leaves the
 *  title/subtitle ~63px, so the AI-disclosure subtitle wraps into a
 *  narrow column and the selector reads as squeezed/clipped — the
 *  VM visual gate ("RTL selector NOT visible") in another shape.
 *  The header must wrap: identity row first, actions (language
 *  select + icons) on their own row, and the select needs the same
 *  visible keyboard focus ring as every other header control. */
let widget: ChatWidget | undefined;

beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  window.localStorage.clear();
  (window as any).BurFlowConsent = 'denied';
  window.sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
});
afterEach(() => {
  widget?.destroy?.(); widget = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('dash0632 header language selector stays visible', () => {
  it('header wraps identity and actions; select has a focus ring', () => {
    widget = new ChatWidget({
      apiUrl: 'http://test', tenantId: 'brandco-dash0632', greeting: 'Hi!',
      locale: 'en', businessProfile: { businessType: 'ecommerce' },
    } as any);
    widget.mount();
    widget.toggle();

    const header = document.querySelector('.cw-header') as HTMLElement;
    const info = header.querySelector('.cw-header-info') as HTMLElement;
    const actions = header.querySelector('.cw-header-actions') as HTMLElement;
    const select = header.querySelector('.cw-language') as HTMLSelectElement;
    expect(info).toBeTruthy();
    expect(actions).toBeTruthy();
    expect(actions.contains(select)).toBe(true);
    // Identity is not inside the actions row, so wrapping can give
    // the title/subtitle the full panel width.
    expect(actions.contains(info)).toBe(false);

    const css = [...document.head.querySelectorAll('style')]
      .map((s) => s.textContent || '').join('\n');
    expect(css).toMatch(/\.cw-header\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(css).toMatch(/\.cw-header-info\s*\{[^}]*flex:\s*1 1/);
    expect(css).toMatch(/\.cw-header-actions\s*\{[^}]*margin-inline-start:\s*auto/);
    // Keyboard focus on the select: white ring on the primary header,
    // like the header buttons (fe0853 pattern).
    expect(css).toMatch(/\.cw-header select:focus-visible/);
    expect(select.getAttribute('aria-label')).toBe('Language');
  });
});
