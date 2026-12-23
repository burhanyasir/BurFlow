// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { t } from '../i18n';

// Team4 2026-12-23 04:32 PKT — raw-vs-trimmed length consistency
// (residual named in the 02:32 report). send() trims before checking
// the 2000 limit and sends the trimmed text, but the char counter,
// threshold announcements, aria-invalid/describedby and the send
// button all measured the RAW value. So 1999 real chars plus trailing
// spaces showed "2005/2000" in red, marked the field invalid, disabled
// the send button and announced "too long" — yet pressing Enter sent
// the message fine. Contradictory feedback, worst for a screen-reader
// user told the message cannot be sent when it can. Fix: every length
// surface measures the same trimmed text send() will actually send.
// Internal whitespace still counts; only leading/trailing is ignored,
// exactly like send(). jsdom evidence only — no real SR claim.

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

function sendBtn(): HTMLButtonElement {
  return document.querySelector('.cw-send') as HTMLButtonElement;
}

function counter(): HTMLElement {
  return document.querySelector('.cw-char-counter') as HTMLElement;
}

function setValue(w: ChatWidget, value: string): void {
  input().value = value;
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

describe('raw-vs-trimmed length consistency (0432)', () => {
  it('trailing spaces past raw 2000 do not disable send or mark invalid when trimmed text fits', () => {
    const w = mount();
    setValue(w, 'x'.repeat(1999) + '      '); // raw 2005, trimmed 1999
    vi.advanceTimersByTime(100);
    expect(sendBtn().disabled).toBe(false);
    expect(input().getAttribute('aria-invalid')).toBeNull();
    expect(input().getAttribute('aria-describedby')).toBeNull();
    expect(announcerText()).not.toBe(t('input.too_long', 'en'));
    expect(counter().textContent).toBe('1999/2000');
  });

  it('leading spaces/newlines past raw 2000 likewise stay sendable', () => {
    const w = mount();
    setValue(w, '\n\n   ' + 'x'.repeat(2000)); // raw 2005, trimmed exactly 2000
    vi.advanceTimersByTime(100);
    expect(sendBtn().disabled).toBe(false);
    expect(input().getAttribute('aria-invalid')).toBeNull();
    expect(announcerText()).not.toBe(t('input.too_long', 'en'));
    expect(counter().textContent).toBe('2000/2000');
  });

  it('counter and remaining announcement count trimmed length, not raw', () => {
    const w = mount();
    setValue(w, 'x'.repeat(1501) + ' '.repeat(100)); // raw 1601, trimmed 1501
    vi.advanceTimersByTime(100);
    expect(counter().textContent).toBe('1501/2000');
    expect(announcerText()).toContain('499');
  });

  it('whitespace-only value over raw 2000 shows no counter, no invalid, no too-long announcement', () => {
    const w = mount();
    setValue(w, ' '.repeat(2500));
    vi.advanceTimersByTime(100);
    expect(counter().style.display).toBe('none');
    expect(input().getAttribute('aria-invalid')).toBeNull();
    expect(announcerText()).toBe('');
  });

  it('guard: trimmed text truly over 2000 still disables, marks invalid and announces (internal spaces count)', () => {
    const w = mount();
    // Internal whitespace is part of the sent text and must count.
    setValue(w, 'x'.repeat(1000) + ' '.repeat(10) + 'x'.repeat(1000) + '   ');
    vi.advanceTimersByTime(100);
    expect(sendBtn().disabled).toBe(true);
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(announcerText()).toBe(t('input.too_long', 'en'));
    expect(counter().textContent).toBe('2010/2000');
  });

  it('guard: updateSendButton alone (stream end / re-render) also uses trimmed length', () => {
    const w = mount();
    input().value = 'x'.repeat(1999) + '      ';
    (w as any).updateSendButton();
    expect(sendBtn().disabled).toBe(false);
    input().value = 'x'.repeat(2001);
    (w as any).updateSendButton();
    expect(sendBtn().disabled).toBe(true);
  });
});
