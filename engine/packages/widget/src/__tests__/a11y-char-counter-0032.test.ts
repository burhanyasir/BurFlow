// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { t, LOCALES } from '../i18n';

// Team4 2026-12-22 00:32 PKT — char-counter announcer class (residual
// named in the 22:32 report). The counter was aria-live="polite" and
// its text changed on every keystroke past 1500 chars, so a screen
// reader could speak "1501/2000, 1502/2000, ..." while typing; and
// past 2000 the send button silently disabled with no announced
// reason. Fix: counter is visual-only (aria-hidden, no live region),
// threshold crossings announce once via the body-level announcer,
// over-limit sets aria-invalid + announces the localized reason.
// jsdom evidence only — no real SR/device claim.

let widget: ChatWidget | null = null;

function mount(config: Record<string, unknown> = {}): ChatWidget {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme Pets', ...config } as any);
  widget.mount();
  widget.toggle();
  return widget;
}

function type(w: ChatWidget, len: number): void {
  const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
  input.value = 'x'.repeat(len);
  (w as any).updateCharCounter();
}

function announcerText(): string {
  return document.querySelector('.cw-sr-announcer')?.textContent || '';
}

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

describe('char counter announcer (0032)', () => {
  it('counter is visual-only: no live region, aria-hidden, still shown past 1500', () => {
    const w = mount();
    const counter = document.querySelector('.cw-char-counter') as HTMLElement;
    expect(counter.getAttribute('aria-live')).toBeNull();
    expect(counter.getAttribute('aria-hidden')).toBe('true');
    type(w, 1600);
    expect(counter.style.display).toBe('block');
    expect(counter.textContent).toBe('1600/2000');
    type(w, 100);
    expect(counter.style.display).toBe('none');
  });

  it('crossing 1500 announces remaining once; further keystrokes stay silent', () => {
    const w = mount();
    type(w, 1501);
    vi.advanceTimersByTime(100);
    expect(announcerText()).toContain('499');
    type(w, 1502);
    type(w, 1600);
    vi.advanceTimersByTime(100);
    // Still the first announcement — no per-keystroke spam.
    expect(announcerText()).toContain('499');
  });

  it('crossing 1900 announces again; dropping back below 1500 re-arms', () => {
    const w = mount();
    type(w, 1501);
    vi.advanceTimersByTime(100);
    type(w, 1901);
    vi.advanceTimersByTime(100);
    expect(announcerText()).toContain('99');
    type(w, 100);
    vi.advanceTimersByTime(100);
    type(w, 1501);
    vi.advanceTimersByTime(100);
    expect(announcerText()).toContain('499');
  });

  it('over 2000: aria-invalid, send disabled, localized reason announced once', () => {
    const w = mount();
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    const send = document.querySelector('.cw-send') as HTMLButtonElement;
    type(w, 2001);
    vi.advanceTimersByTime(100);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(send.disabled).toBe(true);
    expect(announcerText()).toBe(t('input.too_long', 'en'));
    // More keystrokes over the limit do not re-announce.
    type(w, 2100);
    vi.advanceTimersByTime(100);
    expect(announcerText()).toBe(t('input.too_long', 'en'));
    // Back under the limit clears invalid and re-arms the warning.
    type(w, 1999);
    expect(input.getAttribute('aria-invalid')).toBeNull();
    expect(send.disabled).toBe(false);
    type(w, 2001);
    vi.advanceTimersByTime(100);
    expect(announcerText()).toBe(t('input.too_long', 'en'));
  });

  it('pasting straight past 2000 announces the reason, not the remaining count', () => {
    const w = mount();
    type(w, 5000);
    vi.advanceTimersByTime(100);
    expect(announcerText()).toBe(t('input.too_long', 'en'));
  });

  it('both new keys are translated in every locale, warning keeps {remaining}', () => {
    const failures: string[] = [];
    for (const locale of LOCALES) {
      for (const key of ['input.limit_warning', 'input.too_long']) {
        const value = t(key, locale);
        if (!value) failures.push(`${locale}:${key} empty`);
        else if (locale !== 'en' && value === t(key, 'en')) failures.push(`${locale}:${key} English fallback`);
      }
      if (!t('input.limit_warning', locale).includes('{remaining}')) {
        failures.push(`${locale}:input.limit_warning missing {remaining}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('German visitor hears the over-limit reason in German', () => {
    const w = mount({ locale: 'de' });
    type(w, 2001);
    vi.advanceTimersByTime(100);
    expect(announcerText()).toBe(t('input.too_long', 'de'));
    expect(announcerText()).not.toBe(t('input.too_long', 'en'));
  });
});
