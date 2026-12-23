// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { t } from '../i18n';

// Team4 2026-12-23 00:32 PKT — over-limit reason association.
// Char-counter announcer class shipped 2026-12-22 (visual-only counter,
// threshold announce once, aria-invalid past 2000). Remaining hole: the
// reason was announce-once only and the counter is aria-hidden, so an SR
// user tabbing away and back heard "invalid" with no stated reason.
// Fix: visually-hidden limit-error node carrying the localized reason,
// wired via aria-describedby exactly while over the limit.
// jsdom evidence only — no real SR/device claim.

let widget: ChatWidget | null = null;

function mount(): ChatWidget {
  widget = new ChatWidget({ apiUrl: 'http://test', companyName: 'Acme Pets' } as any);
  widget.mount();
  widget.toggle();
  return widget;
}

function type(w: ChatWidget, len: number): void {
  const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
  input.value = 'x'.repeat(len);
  (w as any).updateCharCounter();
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

describe('over-limit error association (0032)', () => {
  it('past 2000: input describedby points at node with localized reason', () => {
    const w = mount();
    type(w, 2001);
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    expect(input.getAttribute('aria-invalid')).toBe('true');
    const describedBy = input.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    const node = document.getElementById(describedBy as string);
    expect(node).not.toBeNull();
    expect(node?.textContent).toBe(t('input.too_long', undefined as any));
    // Visually hidden, not display:none (would leave the a11y tree).
    expect((node as HTMLElement).style.display).not.toBe('none');
  });

  it('back under limit: invalid + describedby + reason text all clear', () => {
    const w = mount();
    type(w, 2001);
    type(w, 100);
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    expect(input.getAttribute('aria-invalid')).toBeNull();
    expect(input.getAttribute('aria-describedby')).toBeNull();
    const node = document.querySelector('.cw-input-limit-error') as HTMLElement;
    expect(node.textContent).toBe('');
  });

  it('warning band (1500-2000) does not mark invalid or describedby', () => {
    const w = mount();
    type(w, 1901);
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    expect(input.getAttribute('aria-invalid')).toBeNull();
    expect(input.getAttribute('aria-describedby')).toBeNull();
  });
});
