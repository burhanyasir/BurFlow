// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';

let widget: ChatWidget | null = null;

function mount(config: Record<string, unknown> = {}): ChatWidget {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme Pets', ...config } as any);
  widget.mount();
  return widget;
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
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('widget accessibility + mobile behaviour', () => {
  it('launcher exposes dialog state and the unread badge starts hidden', () => {
    mount();
    const bubble = document.querySelector('.cw-bubble') as HTMLElement;
    expect(bubble.getAttribute('aria-haspopup')).toBe('dialog');
    expect(bubble.getAttribute('aria-expanded')).toBe('false');
    const badge = document.querySelector('.cw-bubble-badge') as HTMLElement;
    // Regression: duplicate display:flex in cssText made an empty red
    // badge permanently visible.
    expect(badge.style.display).toBe('none');
    expect(badge.getAttribute('aria-hidden')).toBe('true');
  });

  it('open is a truthfully non-modal dialog, focuses input, Escape closes and restores focus to launcher', () => {
    const w = mount();
    const bubble = document.querySelector('.cw-bubble') as HTMLElement;
    bubble.focus();
    w.toggle();
    const container = document.querySelector('.cw-container') as HTMLElement;
    expect(container.getAttribute('role')).toBe('dialog');
    expect(container.getAttribute('aria-modal')).toBe('false');
    expect(container.getAttribute('aria-label')).toBe('Acme Pets');
    expect(bubble.getAttribute('aria-expanded')).toBe('true');
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    expect(document.activeElement).toBe(input);
    expect(input.getAttribute('aria-label')).toBeTruthy();

    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.querySelector('.cw-container')).toBeNull();
    expect(bubble.getAttribute('aria-expanded')).toBe('false');
    // Focus must return to the launcher, not drop to <body>.
    expect(document.activeElement).toBe(document.querySelector('.cw-bubble'));
  });

  it('every widget button is type=button so it cannot submit a host-page form', () => {
    const w = mount();
    w.toggle();
    (w as any).showHandoffForm();
    const buttons = [...document.querySelectorAll('.cw-container button, .cw-preopen-panel button')] as HTMLButtonElement[];
    expect(buttons.length).toBeGreaterThan(5);
    for (const b of buttons) expect(b.type).toBe('button');
  });

  it('pre-open options and escape are real buttons, and auto-dismiss never yanks focus', () => {
    const w = mount({ position: 'bottom-left' });
    const panel = document.querySelector('.cw-preopen-panel') as HTMLElement;
    expect(panel.classList.contains('cw-preopen-left')).toBe(true);
    const options = [...panel.querySelectorAll('.cw-preopen-option')];
    expect(options.length).toBeGreaterThan(0);
    for (const o of options) expect(o.tagName).toBe('BUTTON');
    expect(panel.querySelector('.cw-preopen-escape')?.tagName).toBe('BUTTON');

    panel.style.display = 'block';
    (options[0] as HTMLElement).focus();
    (w as any).dismissPreOpenPanel(); // timer path
    expect(panel.style.display).toBe('block');
    expect(document.activeElement).toBe(options[0]);
    (w as any).dismissPreOpenPanel(true); // explicit path
    expect(panel.style.display).toBe('none');
  });

  it('injected styles cover focus-visible, reduced motion and iOS-zoom-safe handoff inputs', () => {
    mount();
    const css = document.getElementById('cw-widget-styles')?.textContent || '';
    expect(css).toContain(':focus-visible');
    expect(css).toContain('prefers-reduced-motion: reduce');
    expect(css).toContain('.cw-handoff-input');
    expect(css).toContain('font-size:16px');
    expect(css).toContain('.cw-preopen-panel.cw-preopen-left');
  });

  it('auto-open does not steal focus from the visitor', () => {
    vi.useFakeTimers();
    mount({ autoOpen: true, autoOpenDelay: 0 });
    vi.advanceTimersByTime(10);
    expect(document.querySelector('.cw-container')).toBeTruthy();
    expect(document.activeElement).not.toBe(document.querySelector('.cw-input'));
  });

  it('sending via a starter chip moves focus to the input instead of dropping it', () => {
    vi.stubGlobal('fetch', vi.fn().mockReturnValue(new Promise(() => {})));
    const w = mount();
    w.toggle();
    const chip = document.querySelector('.cw-chip') as HTMLButtonElement;
    expect(chip).toBeTruthy();
    chip.focus();
    chip.click();
    expect(document.activeElement).toBe(document.querySelector('.cw-input'));
  });

  it('handoff form has real labels, autocomplete and an announced, focused error', async () => {
    const w = mount();
    w.toggle();
    (w as any).showHandoffForm();
    const email = document.querySelector('.cw-handoff-email') as HTMLInputElement;
    const label = document.querySelector(`label[for="${email.id}"]`);
    expect(email.id).toBeTruthy();
    expect(label?.textContent).toContain('Email');
    expect(email.getAttribute('autocomplete')).toBe('email');
    expect(document.querySelector('.cw-handoff-phone')?.getAttribute('autocomplete')).toBe('tel');
    expect(document.querySelector(`label[for="${(document.querySelector('.cw-handoff-phone') as HTMLElement).id}"]`)).toBeTruthy();

    email.value = 'not-an-email';
    await (w as any).submitHandoff();
    expect(email.getAttribute('aria-invalid')).toBe('true');
    const err = document.querySelector('.cw-handoff-error') as HTMLElement;
    expect(err.getAttribute('role')).toBe('alert');
    expect(err.textContent).toContain('valid email');
    expect(document.activeElement).toBe(email);
  });

  it('handoff success is announced and receives focus', async () => {
    // Real endpoint shape (saas-api routes/widget-handoff.ts):
    // res.json({ success: true, message, handoffId, created }).
    // A bare { ok: true } stub has no json() body, so readOkJson
    // (fe1832) rightly treats it as unverifiable — not success —
    // and the form stays up with an inline error instead.
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, message: 'Your request has been received. Someone will reach out shortly.', handoffId: 'h1', created: true }),
    }));
    const w = mount();
    w.toggle();
    (w as any).showHandoffForm();
    (document.querySelector('.cw-handoff-email') as HTMLInputElement).value = 'a@b.com';
    await (w as any).submitHandoff();
    const status = document.querySelector('.cw-handoff [role="status"]') as HTMLElement;
    expect(status).toBeTruthy();
    // Announced means real text, programmatically focusable, focused.
    expect(status.textContent).toContain('Request sent');
    expect(status.getAttribute('tabindex')).toBe('-1');
    expect(document.activeElement).toBe(status);
  });

  it('unread count is part of the launcher accessible name', () => {
    const w = mount();
    (w as any).unreadCount = 2;
    (w as any).updateBadge();
    expect(document.querySelector('.cw-bubble')?.getAttribute('aria-label')).toContain('2 unread messages');
    (w as any).unreadCount = 0;
    (w as any).updateBadge();
    expect(document.querySelector('.cw-bubble')?.getAttribute('aria-label')).not.toContain('unread');
  });
});
