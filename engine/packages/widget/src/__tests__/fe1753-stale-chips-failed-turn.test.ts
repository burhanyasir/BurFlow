// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

/** fe1753: message chips are turn-scoped ("only the latest turn's
 *  chips stay visible" — onComplete stale-chip removal), but the
 *  removal only ran on a successful complete. A typed follow-up
 *  whose turn then failed (error / empty / watchdog) left the
 *  PREVIOUS answer's chips rendered and clickable under that old
 *  bubble, next to the new unavailable bubble + Try again — the
 *  visitor could tap a suggestion for a question they had already
 *  moved past, sending its payload as a fresh turn. Chips must be
 *  cleared when the next turn starts, like product cards/CTA
 *  state already are in streamResponse. */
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

function chipsWith(label: string) {
  return [...document.querySelectorAll('.cw-message-chips .cw-chip')]
    .filter((el) => (el.textContent || '').includes(label));
}

async function firstTurnWithChips() {
  let call = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    call += 1;
    if (String(url).includes('/api/chat/stream') && call === 1) {
      return {
        ok: true,
        body: streamOf([
          { type: 'token', content: 'The vest is A$59.95.' },
          {
            type: 'complete', fullContent: 'The vest is A$59.95.', turnId: 't1',
            quickReplies: [
              { id: 'q1', label: 'Check sizes', payload: 'What sizes?', action: 'send_text' },
              { id: 'q2', label: 'Delivery time', payload: 'Delivery time?', action: 'send_text' },
            ],
          },
        ]),
      };
    }
    // Every later attempt (stream + JSON fallback) fails fast.
    return {
      ok: false, status: 400, headers: { get: () => 'application/json' },
      json: async () => ({ error: 'bad request' }),
    };
  }));
  widget = new ChatWidget({ apiUrl: 'http://test', sessionId: 'sess-fe1753', greeting: 'Hi!' } as any);
  widget.mount();
  widget.toggle();
  const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
  input.value = 'vest price?';
  widget.send();
  await vi.waitFor(() => { expect(chipsWith('Check sizes').length).toBe(1); });
  return input;
}

describe('fe1753 stale chips across turns', () => {
  it('failed follow-up turn does not leave previous chips clickable', async () => {
    const input = await firstTurnWithChips();
    input.value = 'and the hammock?';
    widget!.send();
    // Turn-scoped: cleared as soon as the new turn starts, not
    // only when it completes successfully.
    expect(chipsWith('Check sizes').length).toBe(0);
    expect(chipsWith('Delivery time').length).toBe(0);
    await vi.waitFor(() => {
      expect(document.querySelector('.cw-try-again')).toBeTruthy();
    }, { timeout: 10_000 });
    expect(document.querySelectorAll('.cw-message-chips').length).toBe(0);
  }, 15_000);

  it('successful follow-up with no chips still clears previous chips', async () => {
    const input = await firstTurnWithChips();
    // Swap fetch: second turn succeeds, sends no quick replies.
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('/api/chat/stream')) {
        return {
          ok: true,
          body: streamOf([
            { type: 'token', content: 'The hammock is A$79.95.' },
            { type: 'complete', fullContent: 'The hammock is A$79.95.', turnId: 't2' },
          ]),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }));
    input.value = 'and the hammock?';
    widget!.send();
    await vi.waitFor(() => {
      expect(document.body.textContent || '').toContain('hammock is A$79.95');
    });
    expect(document.querySelectorAll('.cw-message-chips').length).toBe(0);
  }, 15_000);
});
