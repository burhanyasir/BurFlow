// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

// Visual retest 2026-12-24 20:07 PKT (PR #219 live): chip PASS
// first try, every typed question failed instantly with the
// unavailable bubble, Try again answered in seconds. Root cause:
// the send button had TWO click handlers — addEventListener at
// creation plus onclick assigned by updateSendButton(). After any
// completed turn onclick='send' exists; the next typed click ran
// listener send() first, which set isStreaming and replaced
// onclick with abort() DURING the same click dispatch, and the
// replaced handler then fired for that same click, aborting the
// turn it had just started (ERR_ABORTED). Chips never touch the
// send button and Try again calls send() directly, so both worked.
beforeEach(() => { document.body.innerHTML = ''; localStorage.clear(); });
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

function streamOk(answer: string) {
  const payload = `data: ${JSON.stringify({ type: 'complete', fullContent: answer, turnId: 't1' })}\n\ndata: [DONE]\n\n`;
  let sent = false;
  return {
    ok: true, status: 200,
    headers: { get: () => 'text/event-stream' },
    body: {
      getReader: () => ({
        read: async () => {
          if (sent) return { done: true, value: undefined };
          sent = true;
          return { done: false, value: new TextEncoder().encode(payload) };
        },
        releaseLock: () => {},
      }),
    },
  };
}

const settle = () => new Promise((r) => setTimeout(r, 300));

describe('typed send after a completed turn (brain158)', () => {
  it('send-button click does not abort the turn it just started', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(streamOk('Here are the plans: Pro $49/month.'))
      .mockResolvedValueOnce(streamOk('We do not train models on customer data. Pro is $49/month.'));
    vi.stubGlobal('fetch', fetchMock);
    const widget = new ChatWidget({ apiUrl: 'http://test', greeting: '' } as any);
    widget.mount();
    widget.toggle();

    // First turn (chip path): completes and leaves onclick wired.
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    input.value = 'What are your pricing plans?';
    widget.send();
    await settle();
    expect(document.body.textContent || '').toMatch(/Here are the plans/);

    // Typed turn via the actual send button, like a visitor.
    input.value = 'Is my data confidential and what does Pro cost?';
    (document.querySelector('.cw-send') as HTMLButtonElement).click();
    await settle();

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const secondSignal = fetchMock.mock.calls[1][1]?.signal as AbortSignal;
    expect(secondSignal.aborted).toBe(false);
    expect(document.body.textContent || '').toMatch(/do not train models/);
    expect(document.body.textContent || '').not.toMatch(/did not go through/);
  });

  it('stop click while streaming still aborts', async () => {
    let captured: AbortSignal | undefined;
    const fetchMock = vi.fn((_url: string, init: any) => {
      captured = init.signal;
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const err: any = new Error('aborted'); err.name = 'AbortError'; reject(err);
        });
      });
    });
    vi.stubGlobal('fetch', fetchMock);
    const widget = new ChatWidget({ apiUrl: 'http://test', greeting: '' } as any);
    widget.mount();
    widget.toggle();
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    input.value = 'hello there';
    widget.send();
    await settle();
    (document.querySelector('.cw-send') as HTMLButtonElement).click();
    await settle();
    expect(captured?.aborted).toBe(true);
  });

  it('Try again does not duplicate the user bubble', async () => {
    const bad = {
      ok: false, status: 400, headers: { get: () => 'application/json' },
      json: async () => ({ error: 'bad request' }),
    };
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(bad)
      .mockResolvedValueOnce(bad)
      .mockResolvedValue(streamOk('Recovered answer.'));
    vi.stubGlobal('fetch', fetchMock);
    const widget = new ChatWidget({ apiUrl: 'http://test', greeting: '' } as any);
    widget.mount();
    widget.toggle();
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    input.value = 'Is my data confidential?';
    widget.send();
    await new Promise((r) => setTimeout(r, 2_500));
    const btn = document.querySelector('.cw-try-again') as HTMLButtonElement;
    expect(btn).toBeTruthy();
    btn.click();
    await settle();
    const userBubbles = [...document.querySelectorAll('.cw-message-user')]
      .filter((el) => (el.textContent || '').includes('Is my data confidential?'));
    expect(userBubbles.length).toBe(1);
    expect(document.body.textContent || '').toMatch(/Recovered answer/);
  }, 15_000);
});
