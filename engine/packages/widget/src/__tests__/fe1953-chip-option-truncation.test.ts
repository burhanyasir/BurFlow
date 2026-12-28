// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

/** fe1953 hunt: in-chat suggested-option chips truncated the label to
 *  64 chars for display AND used that truncated label as the send
 *  payload, so a long option sent a mutilated question the visitor
 *  never saw (typed/pre-open paths send the full text — chip+typed
 *  parity break). Dedupe also keyed on the truncated label, collapsing
 *  distinct options that share a 64-char prefix into one chip.
 *  Fix contract: display may stay capped, but the payload and the
 *  dedupe key are the full trimmed option/chip text. */
let widget: ChatWidget | undefined;
let fetchMock: any;

function streamOf(events: any[]) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const e of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
      controller.enqueue(encoder.encode('data: [DONE]\n\n'));
      controller.close();
    },
  });
}

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  fetchMock = vi.fn(async (url: string) => {
    const u = String(url);
    if (u.includes('/api/chat/history')) return { ok: true, json: async () => ({ messages: [] }) };
    if (u.includes('/api/chat/stream')) {
      return { ok: true, headers: { get: () => 'text/event-stream' },
        body: streamOf([{ type: 'complete', fullContent: 'Answer.', turnId: 't1' }]) };
    }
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

const sentMessages = () => fetchMock.mock.calls
  .filter((c: any[]) => String(c[0]).includes('/api/chat/stream'))
  .map((c: any[]) => JSON.parse(c[1].body).message);

function renderChips(w: ChatWidget, chips: any[], options: string[]) {
  const msgEl = document.querySelector('.cw-message-assistant') as HTMLDivElement;
  (w as any).renderMessageChips(msgEl, chips, options);
  return [...msgEl.querySelectorAll('.cw-chip')] as HTMLButtonElement[];
}

describe('fe1953 chip option truncation', () => {
  it('long suggested option sends the full text, not the 64-char display cut', async () => {
    const w = mount();
    const option = 'Do you offer free shipping to Perth for two cooling vests and a hammock together?';
    expect(option.length).toBeGreaterThan(64);
    const [chip] = renderChips(w, [], [option]);
    chip.click();
    await vi.waitFor(() => expect(sentMessages()).toEqual([option]));
    expect(w.getMessages().filter((m) => m.role === 'user').map((m) => m.content))
      .toEqual([option]);
  });

  it('chip without payload sends its full label text', async () => {
    const w = mount();
    const label = 'Can I exchange the vest for a bigger size if my dog grows out of it this summer?';
    expect(label.length).toBeGreaterThan(64);
    const [chip] = renderChips(w, [{ label }], []);
    chip.click();
    await vi.waitFor(() => expect(sentMessages()).toEqual([label]));
  });

  it('distinct options sharing a 64-char prefix both render', () => {
    const w = mount();
    const prefix = 'What is the delivery time for an order placed today to regional ';
    expect(prefix.length).toBe(64);
    const chips = renderChips(w, [], [`${prefix}Queensland?`, `${prefix}Tasmania?`]);
    expect(chips).toHaveLength(2);
  });
});
