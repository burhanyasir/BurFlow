// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

/** Brain164 visual: WagBreeze product cards clipped; reopening an
 *  old (restored) conversation showed no chips. */
let widget: ChatWidget | undefined;
beforeEach(() => { document.body.innerHTML = ''; window.localStorage.clear(); });
afterEach(() => {
  widget?.destroy?.(); widget = undefined;
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  vi.unstubAllGlobals();
});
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

describe('brain164 widget visual', () => {
  it('reopening a restored conversation re-offers chips', () => {
    const msgs = [
      { id: 'm1', role: 'assistant', content: 'Hi! How can I help?', timestamp: Date.now() - 3000 },
      { id: 'm2', role: 'user', content: 'vest price?', timestamp: Date.now() - 2000 },
      { id: 'm3', role: 'assistant', content: 'The vest is A$59.95.', timestamp: Date.now() - 1000 },
    ];
    window.localStorage.setItem('cw_msgs_sess164', JSON.stringify(msgs));
    widget = new ChatWidget({ apiUrl: 'http://test', sessionId: 'sess164', greeting: 'Hi!' } as any);
    widget.mount();
    widget.toggle();
    const chips = document.querySelectorAll('.cw-message-chips .cw-chip, .cw-message-chips button');
    expect(chips.length).toBeGreaterThan(0);
    // Chips sit under the latest assistant message, not the welcome.
    const lastAssistant = [...document.querySelectorAll('.cw-message-assistant')].pop();
    expect(lastAssistant?.querySelector('.cw-message-chips')).toBeTruthy();
    // Close + reopen does not duplicate chips.
    widget.toggle(); widget.toggle();
    expect(document.querySelectorAll('.cw-message-chips').length).toBe(1);
  });

  it('product card row cannot overflow/clip the panel', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('/api/chat/stream')) {
        return {
          ok: true,
          body: streamOf([
            { type: 'token', content: 'Here are the cooling options.' },
            {
              type: 'complete', fullContent: 'Here are the cooling options.', turnId: 't164',
              uiState: {
                productCards: [
                  { title: 'Dog Cooling Vest Australia | Wet, Wring & Wear', price: 'A$59.95', url: 'https://wagbreeze.store/products/vest' },
                  { title: 'XL Pet Cooling Mat', price: 'A$64.95', url: 'https://wagbreeze.store/products/mat' },
                  { title: 'Dog Car Hammock', price: 'A$79.95', url: 'https://wagbreeze.store/products/hammock' },
                ],
              },
            },
          ]),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }));
    widget = new ChatWidget({ apiUrl: 'http://test', sessionId: 'sess-cards164', greeting: 'Hi!' } as any);
    widget.mount();
    widget.toggle();
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    input.value = 'show cooling products';
    widget.send();
    await vi.waitFor(() => {
      expect(document.querySelector('.cw-product-cards')).toBeTruthy();
    });
    const wrap = document.querySelector('.cw-product-cards') as HTMLElement;
    expect(wrap.style.minWidth).toBe('0px');
    expect(wrap.style.maxWidth).toBe('100%');
    expect(wrap.style.overflowX).toBe('auto');
    const card = wrap.children[0] as HTMLElement;
    expect(card.style.width).toBe('148px');
    expect(card.style.maxWidth).toBe('72%');
  });
});
