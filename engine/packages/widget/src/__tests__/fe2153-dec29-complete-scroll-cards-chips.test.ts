// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

/** fe2153-dec29: onComplete scrolled the transcript to the bottom
 *  BEFORE rendering this turn's product cards + chips (and before
 *  the final renderUiState). Cards (~180px) and chips (~50px) then
 *  appended below the fold: a pinned visitor saw the answer text
 *  end with the buy cards / suggested replies hidden underneath,
 *  no scroll hint — the sales surface of the turn was off-screen
 *  until a manual scroll. Every other append path scrolls after
 *  appending (showUnavailable's Try again, renderInitialActions,
 *  operator messages, cross-tab sync); completion must too, while
 *  keeping fe0653 passive semantics for a scrolled-up visitor. */
let widget: ChatWidget | undefined;
beforeEach(() => { document.body.innerHTML = ''; window.localStorage.clear(); window.sessionStorage.clear(); });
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

/** jsdom has no layout: model scrollHeight as growing when the
 *  completion appends cards/chips, like a real browser. */
function mockScroll(el: HTMLDivElement) {
  Object.defineProperty(el, 'scrollHeight', {
    configurable: true,
    get() {
      let h = 1000;
      if (el.querySelector('.cw-product-cards')) h += 180;
      if (el.querySelector('.cw-message-chips')) h += 60;
      return h;
    },
  });
  Object.defineProperty(el, 'clientHeight', { value: 400, configurable: true });
}

async function turnWithCardsAndChips() {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (String(url).includes('/api/chat/stream')) {
      return {
        ok: true,
        body: streamOf([
          { type: 'token', content: 'The cooling vest is A$59.95.' },
          {
            type: 'complete', fullContent: 'The cooling vest is A$59.95.', turnId: 't1',
            productCards: [{ title: 'Cooling Vest', price: 'A$59.95', url: 'https://example.com/vest' }],
            quickReplies: [
              { id: 'q1', label: 'Check sizes', payload: 'What sizes?', action: 'send_text' },
            ],
          },
        ]),
      };
    }
    return {
      ok: false, status: 400, headers: { get: () => 'application/json' },
      json: async () => ({ error: 'bad request' }),
    };
  }));
  widget = new ChatWidget({ apiUrl: 'http://test', sessionId: 'sess-fe2153dec29', greeting: 'Hi!' } as any);
  widget.mount();
  widget.toggle();
  const el = document.querySelector('.cw-messages') as HTMLDivElement;
  mockScroll(el);
  const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
  input.value = 'vest price?';
  return { el, input };
}

describe('fe2153-dec29 completion scroll after cards/chips', () => {
  it('pinned visitor lands at the true bottom incl. cards + chips', async () => {
    const { el, input } = await turnWithCardsAndChips();
    widget!.send();
    await vi.waitFor(() => {
      expect(document.querySelector('.cw-product-cards')).toBeTruthy();
      expect(document.querySelector('.cw-message-chips')).toBeTruthy();
    });
    // True bottom is 1000 + 180 (cards) + 60 (chips); scrolling
    // before the appends stranded the view at 1000.
    expect(el.scrollTop).toBe(el.scrollHeight);
    expect(el.scrollTop).toBe(1240);
    expect(input.value).toBe('');
  });

  it('scrolled-up visitor is not yanked by completion appends (fe0653)', async () => {
    const { el } = await turnWithCardsAndChips();
    widget!.send();
    // Visitor scrolls up to re-read while the turn streams.
    el.scrollTop = 100;
    el.dispatchEvent(new Event('scroll'));
    await vi.waitFor(() => {
      expect(document.querySelector('.cw-product-cards')).toBeTruthy();
      expect(document.querySelector('.cw-message-chips')).toBeTruthy();
    });
    expect(el.scrollTop).toBe(100);
  });
});
