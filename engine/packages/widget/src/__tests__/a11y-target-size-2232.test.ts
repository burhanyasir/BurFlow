// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { t } from '../i18n';

// Team4 2026-12-25 22:32 PKT: widget/landing/demo target-size audit.
// The widget is the customer-facing surface on every tenant site
// (homepage, WagBreeze, 6 demo tenants). Parts of it already use a
// 44px target pattern (pre-open rows/escape, product-card ask, CTA,
// mobile send, bubble 48px), but the controls a visitor touches most
// sat below it: header human/restart/close 40px, send 40px desktop,
// composer min-height 40px (36px on mobile via CSS), starter/message
// chips 36px, pre-open close 40px, handoff close 36px / submit,
// dismiss and inputs 40px, action buttons 40px, Try again 36px.
// All are above WCAG 2.2 AA 2.5.8's 24px floor, so this is the
// widget's own 44px pattern applied consistently (WCAG 2.5.5 AAA /
// platform touch guidance), not a redesign: icon glyphs and layout
// structure are unchanged. jsdom style evidence only — no real
// touch/device claim.

let widget: ChatWidget | null = null;

function mount(config: Record<string, unknown> = {}): ChatWidget {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme Pets', ...config } as any);
  widget.mount();
  return widget;
}

function px(el: Element | null, prop: string): number {
  expect(el, `missing element for ${prop}`).not.toBeNull();
  const value = (el as HTMLElement).style.getPropertyValue(prop);
  const n = parseFloat(value);
  expect(Number.isNaN(n), `${prop}=${value}`).toBe(false);
  return n;
}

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

describe('widget interactive targets meet the 44px pattern (2232)', () => {
  it('header icon buttons, send and composer are 44px', () => {
    const w = mount();
    w.toggle();
    for (const sel of ['.cw-human', '.cw-restart', '.cw-close', '.cw-send']) {
      const el = document.querySelector(sel);
      expect(px(el, 'width'), sel).toBeGreaterThanOrEqual(44);
      expect(px(el, 'height'), sel).toBeGreaterThanOrEqual(44);
    }
    expect(px(document.querySelector('.cw-input'), 'min-height')).toBeGreaterThanOrEqual(44);
  });

  it('starter chips are 44px tall', () => {
    const w = mount();
    w.toggle();
    const chips = [...document.querySelectorAll('.cw-message-chips .cw-chip')];
    expect(chips.length).toBeGreaterThan(0);
    for (const chip of chips) {
      expect(px(chip, 'min-height')).toBeGreaterThanOrEqual(44);
    }
  });

  it('pre-open close is 44px and rows/escape stay 44px (guard)', () => {
    const w = mount();
    (w as any).renderPreOpenOptions(['Pricing']);
    const panel = document.querySelector('.cw-preopen-panel') as HTMLElement;
    const close = [...panel.querySelectorAll('button')].find(
      (b) => b.getAttribute('aria-label'),
    ) as HTMLElement;
    expect(px(close, 'width')).toBeGreaterThanOrEqual(44);
    expect(px(close, 'height')).toBeGreaterThanOrEqual(44);
    expect(px(panel.querySelector('.cw-preopen-option'), 'min-height')).toBeGreaterThanOrEqual(44);
    expect(px(panel.querySelector('.cw-preopen-escape'), 'min-height')).toBeGreaterThanOrEqual(44);
  });

  it('handoff close, submit, dismiss and inputs are 44px', () => {
    const w = mount();
    w.toggle();
    (w as any).showHandoffForm();
    expect(px(document.querySelector('.cw-handoff-submit'), 'min-height')).toBeGreaterThanOrEqual(44);
    expect(px(document.querySelector('.cw-handoff-email'), 'min-height')).toBeGreaterThanOrEqual(44);
    // Close/dismiss sizing lives in the injected stylesheet.
    const css = document.getElementById('cw-widget-styles')?.textContent || '';
    const closeRule = css.match(/\.cw-handoff-close\s*\{([^}]*)\}/)?.[1] || '';
    expect(closeRule).toMatch(/width:44px/);
    expect(closeRule).toMatch(/height:44px/);
    const dismissRule = css.match(/\.cw-handoff-dismiss\s*\{([^}]*)\}/)?.[1] || '';
    expect(dismissRule).toMatch(/min-height:44px/);
  });

  it('action buttons and Try again are 44px', () => {
    const w = mount() as any;
    w.toggle();
    const action = w.createActionButton({
      id: 'x', label: 'Book a demo', action: 'send_text', payload: 'demo', variant: 'primary',
    });
    expect(px(action, 'min-height')).toBeGreaterThanOrEqual(44);

    const msg = { id: 'm-2232', role: 'assistant', content: '', timestamp: Date.now() };
    w.renderMessage(msg);
    w.showUnavailable(msg, 'hello', t('error.unavailable', 'en'));
    const tryAgain = document.querySelector('.cw-try-again');
    expect(px(tryAgain, 'min-height')).toBeGreaterThanOrEqual(44);
  });

  it('injected CSS does not shrink composer or chips below 44px on mobile', () => {
    mount();
    const css = document.getElementById('cw-widget-styles')?.textContent || '';
    // No rule may set the composer/chip/send below the pattern; the
    // mobile send rule already raises it to 44px.
    expect(css).not.toMatch(/\.cw-input\s*\{[^}]*min-height:(?:[0-3]\d|4[0-3])px/);
    expect(css).not.toMatch(/\.cw-chip\s*\{[^}]*min-height:(?:[0-3]\d|4[0-3])px/);
    expect(css).toMatch(/\.cw-chip\s*\{[^}]*min-height:44px/);
  });

  it('RTL guard: dir=rtl still set on bubble, panel and container (ar)', () => {
    const w = mount({ locale: 'ar' });
    expect(document.querySelector('.cw-bubble')?.getAttribute('dir')).toBe('rtl');
    expect(document.querySelector('.cw-preopen-panel')?.getAttribute('dir')).toBe('rtl');
    w.toggle();
    expect(document.querySelector('.cw-container')?.getAttribute('dir')).toBe('rtl');
  });
});
