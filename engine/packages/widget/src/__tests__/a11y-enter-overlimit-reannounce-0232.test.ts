// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { t } from '../i18n';

// Team4 2026-12-23 02:32 PKT — attempted-send feedback (residual named
// in the 00:32 report). Past 2000 chars the reason is announced once at
// the threshold crossing and associated via aria-describedby, but
// pressing Enter to actually send was silently swallowed by send()'s
// early return: no message, no re-announced reason. A screen-reader
// user who missed (or forgot) the one-shot announcement pressed Enter
// and heard nothing happen. Fix: an attempted send past the limit
// re-announces the localized reason every attempt (user-initiated, so
// not keystroke spam), keeps the typed text, and sends nothing.
// Empty / whitespace Enter stays silent (nothing to explain), and a
// valid send is untouched. jsdom evidence only — no real SR claim.

let widget: ChatWidget | null = null;

function mount(config: Record<string, unknown> = {}): ChatWidget {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme Pets', ...config } as any);
  widget.mount();
  widget.toggle();
  return widget;
}

function input(): HTMLTextAreaElement {
  return document.querySelector('.cw-input') as HTMLTextAreaElement;
}

function type(w: ChatWidget, len: number): void {
  input().value = 'x'.repeat(len);
  (w as any).updateCharCounter();
}

function pressEnter(): void {
  input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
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

describe('attempted send past limit re-announces reason (0232)', () => {
  it('Enter past 2000 re-announces the reason after the one-shot crossing announcement is gone', () => {
    const w = mount();
    type(w, 2001);
    vi.advanceTimersByTime(100);
    expect(announcerText()).toBe(t('input.too_long', 'en'));
    // Simulate the one-shot announcement having passed / been replaced.
    const announcer = document.querySelector('.cw-sr-announcer') as HTMLElement;
    announcer.textContent = '';
    pressEnter();
    vi.advanceTimersByTime(100);
    expect(announcerText()).toBe(t('input.too_long', 'en'));
    // Nothing sent, typed text kept for shortening.
    expect(input().value).toHaveLength(2001);
    expect(document.querySelectorAll('.cw-message-user, .cw-msg-user').length).toBe(0);
  });

  it('every Enter attempt re-announces (clear-then-set, not a stale no-op)', () => {
    const w = mount();
    type(w, 2500);
    vi.advanceTimersByTime(100);
    for (let i = 0; i < 3; i++) {
      (document.querySelector('.cw-sr-announcer') as HTMLElement).textContent = '';
      pressEnter();
      vi.advanceTimersByTime(100);
      expect(announcerText()).toBe(t('input.too_long', 'en'));
    }
  });

  it('programmatic send() past the limit (no prior input event) announces and marks invalid + describedby', () => {
    const w = mount();
    // Value set without updateCharCounter — e.g. a chip/programmatic fill.
    input().value = 'x'.repeat(2001);
    w.send();
    vi.advanceTimersByTime(100);
    expect(announcerText()).toBe(t('input.too_long', 'en'));
    expect(input().getAttribute('aria-invalid')).toBe('true');
    const describedBy = input().getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy as string)?.textContent).toBe(t('input.too_long', 'en'));
    expect(input().value).toHaveLength(2001);
  });

  it('German visitor hears the re-announced reason in German', () => {
    const w = mount({ locale: 'de' });
    type(w, 2001);
    vi.advanceTimersByTime(100);
    (document.querySelector('.cw-sr-announcer') as HTMLElement).textContent = '';
    pressEnter();
    vi.advanceTimersByTime(100);
    expect(announcerText()).toBe(t('input.too_long', 'de'));
    expect(announcerText()).not.toBe(t('input.too_long', 'en'));
  });

  it('empty and whitespace-only Enter stay silent', () => {
    mount();
    pressEnter();
    vi.advanceTimersByTime(100);
    expect(announcerText()).toBe('');
    input().value = '   ';
    pressEnter();
    vi.advanceTimersByTime(100);
    expect(announcerText()).toBe('');
  });

  it('Shift+Enter past the limit is a newline, not a send attempt — no announcement', () => {
    const w = mount();
    type(w, 2001);
    vi.advanceTimersByTime(100);
    (document.querySelector('.cw-sr-announcer') as HTMLElement).textContent = '';
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', shiftKey: true, bubbles: true, cancelable: true }));
    vi.advanceTimersByTime(100);
    expect(announcerText()).toBe('');
  });
});
