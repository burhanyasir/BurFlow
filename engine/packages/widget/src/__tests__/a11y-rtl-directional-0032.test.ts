// @vitest-environment jsdom
// Team4 2026-12-25 00:32 PKT: RTL logical-direction audit (22:32 allotment).
// dir=rtl flips flex alignment, but physical directional chrome did not
// mirror: the send paper-plane still pointed right, the preopen chevron
// still pointed right and its pill hover slid right, and message-bubble
// tail corners stayed on the LTR side (user tail bottom-right even though
// the user bubble sits at inline-end = left in RTL).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

describe('RTL directional chrome mirrors', () => {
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
    return widget as any;
  }

  it('injected styles mirror send icon and preopen chevron under dir=rtl only', () => {
    mount('ar');
    const css = document.getElementById('cw-widget-styles')?.textContent || '';
    expect(css).toMatch(/\[dir=rtl\][^{]*\.cw-send svg[^{]*\{[^}]*scaleX\(-1\)/);
    expect(css).toMatch(/\[dir=rtl\][^{]*\.cw-preopen-chevron[^{]*\{[^}]*scaleX\(-1\)/);
    // LTR send icon must not be flipped by an unscoped rule.
    expect(css).not.toMatch(/(^|\})\s*\.cw-send svg\s*\{[^}]*scaleX\(-1\)/);
  });

  it('preopen chevron carries the mirrorable class', () => {
    const w = mount('ar');
    w.renderPreOpenOptions(['Pricing']);
    const chevron = document.querySelector('.cw-preopen-chevron');
    expect(chevron).not.toBeNull();
    // fe0632: inline SVG, not the '›' font glyph (fragmented live).
    expect(chevron?.querySelector('svg')).not.toBeNull();
    expect(chevron?.textContent).not.toContain('›');
    expect(chevron?.getAttribute('aria-hidden')).toBe('true');
  });

  it('preopen pill hover slides toward inline-end (left in RTL, right in LTR)', () => {
    const w = mount('ar');
    w.renderPreOpenOptions(['Pricing']);
    const row = document.querySelector('.cw-preopen-option') as HTMLElement;
    row.dispatchEvent(new MouseEvent('mouseenter'));
    const pill = row.querySelector('.cw-preopen-pill') as HTMLElement;
    expect(pill.style.transform).toBe('translateX(-3px)');
  });

  it('message bubble tails use logical corners so they follow alignment', () => {
    const w = mount('ar');
    w.toggle();
    w.addMessage({ role: 'user', content: 'hi' });
    w.addMessage({ role: 'assistant', content: 'hello' });
    const user = document.querySelector('.cw-message-user .cw-message-bubble') as HTMLElement;
    const asst = document.querySelector('.cw-message-assistant .cw-message-bubble') as HTMLElement;
    expect(user.style.cssText).toContain('border-end-end-radius: 6px');
    expect(user.style.cssText).not.toContain('border-bottom-right-radius');
    expect(asst.style.cssText).toContain('border-end-start-radius: 6px');
    expect(asst.style.cssText).not.toContain('border-bottom-left-radius');
  });
});
