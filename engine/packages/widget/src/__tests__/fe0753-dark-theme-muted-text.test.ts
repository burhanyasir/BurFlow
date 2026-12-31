// @vitest-environment jsdom
// fe0753: dark theme (theme:'dark', or 'auto' on a dark OS) flips the
// panel/messages/input/pre-open backgrounds dark via !important rules,
// but the small muted/brand text on those surfaces carries inline
// light-theme colours that no dark rule overrides — and the one dark
// rule that exists (.cw-msg-time) lacks !important, so the inline
// colour wins anyway. Measured on the dark backgrounds: pre-open brand
// #111827 on #1F2937 = 1.21:1 (business name effectively invisible),
// pre-open escape (primary #006248) = 1.99:1, status/close/chevron,
// footer, char counter and timestamps #6B7280 = 3.0–3.7:1, citation
// links #0f766e = 3.26:1 — all below WCAG AA 4.5:1 for small text.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

const MUTED_DARK = 'rgb(156, 163, 175)'; // #9CA3AF — ≥5.78:1 on every dark surface
const BRAND_DARK = 'rgb(229, 231, 235)'; // #E5E7EB
const LINK_DARK = 'rgb(147, 197, 253)'; // #93C5FD — same as dark message links

describe('dark theme muted/brand text stays readable (fe0753)', () => {
  let widget: ChatWidget | null = null;
  beforeEach(() => {
    document.body.innerHTML = '';
    document.head.innerHTML = '';
    document.documentElement.removeAttribute('data-cw-theme');
    sessionStorage.clear();
    localStorage.clear();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
  });
  afterEach(() => {
    widget?.destroy();
    widget = null;
    vi.unstubAllGlobals();
  });

  function mount(theme: 'dark' | 'light') {
    widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme', theme } as any);
    widget.mount();
    (widget as any).toggle();
    return widget as any;
  }
  const colorOf = (sel: string) => {
    const el = document.querySelector(sel);
    expect(el, sel).toBeTruthy();
    return getComputedStyle(el as Element).color;
  };
  // Brand/status spans carry no class on base — find them by content so
  // the base failure shows the actual unreadable colour, not a missing
  // selector.
  const preOpenSpanColor = (text: string) => {
    const el = [...document.querySelectorAll('.cw-preopen-panel span')]
      .find((s) => s.textContent?.trim() === text);
    expect(el, `pre-open span "${text}"`).toBeTruthy();
    return getComputedStyle(el as Element).color;
  };

  it('pre-open brand/status/close/escape are readable on the dark panel', () => {
    mount('dark');
    expect(preOpenSpanColor('Acme')).toBe(BRAND_DARK);
    expect(document.querySelector('.cw-preopen-status')).toBeTruthy();
    expect(colorOf('.cw-preopen-status')).toBe(MUTED_DARK);
    expect(colorOf('.cw-preopen-close')).toBe(MUTED_DARK);
    expect(colorOf('.cw-preopen-escape')).toBe(LINK_DARK);
    expect(colorOf('.cw-preopen-chevron')).toBe(MUTED_DARK);
  });

  it('footer, char counter and message timestamp follow the dark surfaces', () => {
    mount('dark');
    expect(colorOf('.cw-footer span')).toBe(MUTED_DARK);
    expect(colorOf('.cw-char-counter')).toBe(MUTED_DARK);
    expect(colorOf('.cw-msg-time')).toBe(MUTED_DARK);
  });

  it('citation label and link are readable on the dark messages area', () => {
    const w = mount('dark');
    w.uiState = { citations: [{ label: 'Source page', url: 'https://example.com/x' }] };
    const msgEl = document.querySelector('.cw-message-assistant') as HTMLDivElement;
    w.renderProductCards(msgEl);
    expect(colorOf('.cw-citations')).toBe(MUTED_DARK);
    expect(colorOf('.cw-citations a')).toBe(LINK_DARK);
  });

  it('light theme keeps its original colours (guard)', () => {
    mount('light');
    expect(preOpenSpanColor('Acme')).toBe('rgb(17, 24, 39)'); // #111827
    expect(colorOf('.cw-msg-time')).toBe('rgb(107, 114, 128)'); // #6B7280
    // design-defects-0232: footer span darkened #6B7280 -> #4B5563
    // (11px powered-by readability); guard updated at integration 0253.
    expect(colorOf('.cw-footer span')).toBe('rgb(75, 85, 99)'); // #4B5563
  });
});
