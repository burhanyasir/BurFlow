// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

/**
 * Freeze/chip 0232 (2026-12-31): homepage pricing chip first
 * attempt failed with "Sorry, that did not go through..." plus a
 * connection-error toast overlapping the input (VM visual 01:55
 * PKT). Token-retry timing is covered in lat2032 (5s/15s/60s
 * ladder inside the queued chip's 25s watchdog); here: the toast
 * must not cover the composer while the chat is open.
 * Integration 0253: freeze slice anchored the fixed toast above
 * the composer; design slice (same banner) docks it in-flow
 * above the composer with pointer-events:none — in-flow docking
 * kept, freeze token-retry ladder kept. Assertions updated to
 * the in-flow placement, same intent (never over the input).
 */
let widget: ChatWidget | undefined;

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => ({
    ok: true, status: 200, json: async () => ({ messages: [] }),
  })));
});

afterEach(() => {
  widget?.destroy?.();
  widget = undefined;
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

describe('freeze-chip 0232 connection-error toast placement', () => {
  it('docks in-flow above the composer while open, bubble spot while closed', () => {
    widget = new ChatWidget({
      apiUrl: 'http://test', tenantId: 'brandco', greeting: 'Hi!',
      starterOptions: ['See pricing'],
    } as any);
    widget.mount();

    // Closed: bubble-adjacent fixed spot.
    widget.setConnectionError();
    const toast = document.querySelector('.cw-connection-error') as HTMLDivElement;
    expect(toast).toBeTruthy();
    expect(toast.style.bottom).toBe('80px');

    // Open: toast docks in-flow directly above the composer
    // (design placeNotice), not fixed over the input.
    widget.toggle();
    widget.setConnectionError();
    const container = document.querySelector('.cw-container') as HTMLElement;
    const inputArea = document.querySelector('.cw-input-area') as HTMLElement;
    expect(toast.parentNode).toBe(container);
    expect(toast.nextSibling).toBe(inputArea);
    expect(toast.style.position).not.toBe('fixed');
    expect(toast.style.pointerEvents).toBe('none');

    // Closing returns it to the bubble spot.
    widget.toggle();
    expect(toast.style.bottom).toBe('80px');
  });
});
