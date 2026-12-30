// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

/** fe1653 hunt (2026-12-30): fe1953 made the chip payload/dedupe use
 *  the full label, but the DISPLAY cut stayed a bare slice(0, 64)
 *  with no ellipsis. Two distinct options sharing a 64-char prefix
 *  therefore render as two visually identical chips (and identical
 *  accessible names) that send different questions — the visitor
 *  cannot tell Queensland from Tasmania before tapping. The cut
 *  also splits surrogate pairs / grapheme clusters (emoji, Arabic
 *  combining marks) leaving a lone surrogate glyph, and AT reads
 *  the truncated text as the complete name of an action that sends
 *  unseen text. Fix contract: long labels display head…tail
 *  (grapheme-safe, ellipsis shown, tail keeps the distinguishing
 *  qualifier), accessible name + title carry the full label, short
 *  labels render byte-identical with no aria-label. */
let widget: ChatWidget | undefined;
let fetchMock: any;

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  fetchMock = vi.fn(async (url: string) => {
    const u = String(url);
    if (u.includes('/api/chat/history')) return { ok: true, json: async () => ({ messages: [] }) };
    if (u.includes('/api/widget/config')) return { ok: true, json: async () => ({ companyName: 'BrandCo' }) };
    return { ok: false, status: 404, json: async () => ({}) };
  });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  widget?.destroy?.(); widget = undefined;
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  document.documentElement.classList.remove('cw-widget-open');
  vi.unstubAllGlobals();
});

function mount() {
  widget = new ChatWidget({
    apiUrl: 'http://test', apiKey: 'key-1', greeting: 'Hi!',
    starterOptions: ['See pricing'],
  } as any);
  widget.mount();
  widget.toggle();
  return widget;
}

function renderChips(w: ChatWidget, chips: any[], options: string[]) {
  const msgEl = document.querySelector('.cw-message-assistant') as HTMLDivElement;
  (w as any).renderMessageChips(msgEl, chips, options);
  return [...msgEl.querySelectorAll('.cw-chip')] as HTMLButtonElement[];
}

describe('fe1653 chip display identity', () => {
  it('options sharing a 64-char prefix are visually distinguishable', () => {
    const w = mount();
    const prefix = 'What is the delivery time for an order placed today to regional ';
    expect(prefix.length).toBe(64);
    const chips = renderChips(w, [], [`${prefix}Queensland?`, `${prefix}Tasmania?`]);
    expect(chips).toHaveLength(2);
    expect(chips[0].textContent).not.toBe(chips[1].textContent);
    expect(chips[0].textContent).toContain('Queensland');
    expect(chips[1].textContent).toContain('Tasmania');
    expect(chips[0].textContent).toContain('…');
  });

  it('accessible name and title carry the full long label', () => {
    const w = mount();
    const option = 'Do you offer free shipping to Perth for two cooling vests and a hammock together?';
    const [chip] = renderChips(w, [], [option]);
    expect(chip.getAttribute('aria-label')).toBe(option);
    expect(chip.title).toBe(option);
  });

  it('display cut never splits a grapheme (emoji at the boundary)', () => {
    const w = mount();
    // 63 chars + dog emoji (surrogate pair) straddling char 64, then tail.
    const option = `${'a'.repeat(63)}🐶 and what about a second vest for my other dog at home?`;
    const [chip] = renderChips(w, [], [option]);
    expect(chip.textContent!.isWellFormed()).toBe(true);
    expect(chip.textContent).not.toContain('�');
  });

  it('short label renders unchanged with no aria-label (guard)', () => {
    const w = mount();
    const [chip] = renderChips(w, [], ['See pricing']);
    expect(chip.textContent).toBe('See pricing');
    expect(chip.getAttribute('aria-label')).toBeNull();
  });
});
