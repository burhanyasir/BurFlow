// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/** fe2253 hunt (residual from fe2153): the catch branch in
 *  streamResponse finalized a partial reply silently when
 *  streamChat threw after tokens had streamed — the cut-off text
 *  read as the complete answer with no Try again, unlike the
 *  fe2053 truncated-stream and fe2153 watchdog paths. It was left
 *  unguarded because a throw AFTER onComplete (complete answer)
 *  or after a terminal onError (quota / widget gate) must not
 *  gain a Try again. The streaming flag is the guard: onComplete
 *  and showUnavailable both clear it, so only a still-streaming
 *  partial is a cut-off that owes the visitor a retry. */
const streamChatMock = vi.hoisted(() => vi.fn());
vi.mock('../stream-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stream-client')>();
  return { ...actual, streamChat: streamChatMock };
});

import { ChatWidget } from '../chat-ui';
import { CONVERSATION_QUOTA_MESSAGE, WIDGET_GATE_MESSAGE } from '../stream-client';

let widget: ChatWidget | undefined;

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  streamChatMock.mockReset();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const u = String(url);
    if (u.includes('/api/chat/history')) return { ok: true, json: async () => ({ messages: [] }) };
    if (u.includes('/api/widget/config')) return { ok: true, json: async () => ({ companyName: 'BrandCo' }) };
    return { ok: false, status: 404, json: async () => ({}) };
  }));
});

afterEach(() => {
  widget?.destroy?.();
  widget = undefined;
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  document.documentElement.classList.remove('cw-widget-open');
  vi.unstubAllGlobals();
});

async function sendOnce(sessionId: string) {
  widget = new ChatWidget({
    apiUrl: 'http://test', sessionId, apiKey: 'key-1', greeting: 'Hi!',
  } as any);
  widget.mount();
  widget.toggle();
  (document.querySelector('.cw-input') as HTMLTextAreaElement).value = 'vest price?';
  widget.send();
  await vi.waitFor(() => expect(streamChatMock).toHaveBeenCalled());
  // Let the streamResponse promise settle through catch + safety net.
  await new Promise((r) => setTimeout(r, 50));
}

describe('fe2253 catch-branch partial-finalize', () => {
  it('partial token then throw: partial kept once, exactly one Try again that replays', async () => {
    let calls = 0;
    streamChatMock.mockImplementation(async (opts: any) => {
      calls += 1;
      if (calls === 1) {
        opts.onToken('The vest is A$59');
        throw new Error('unexpected stream failure');
      }
      opts.onComplete('The vest is A$59.95 with free shipping.', 't2');
    });
    await sendOnce('sess-catch-partial');

    const partials = widget!.getMessages().filter((m) => m.content === 'The vest is A$59');
    expect(partials).toHaveLength(1);
    expect(partials[0].streaming).toBeFalsy();
    expect(document.querySelector('.cw-container')?.textContent)
      .not.toContain('temporarily unavailable');
    const btns = document.querySelectorAll('.cw-try-again');
    expect(btns, 'catch partial must offer Try again').toHaveLength(1);

    (btns[0] as HTMLButtonElement).click();
    await vi.waitFor(() => expect(widget!.getMessages().some(
      (m) => m.content === 'The vest is A$59.95 with free shipping.')).toBe(true));
    expect(widget!.getMessages().filter((m) => m.content === 'The vest is A$59')).toHaveLength(0);
    expect(widget!.getMessages().filter(
      (m) => m.role === 'user' && m.content === 'vest price?')).toHaveLength(1);
    expect(document.querySelectorAll('.cw-try-again')).toHaveLength(0);
  });

  it('throw after onComplete: complete answer gets NO Try again', async () => {
    streamChatMock.mockImplementation(async (opts: any) => {
      opts.onToken('The vest is A$59.95 with free shipping.');
      opts.onComplete('The vest is A$59.95 with free shipping.', 't1');
      throw new Error('post-complete failure');
    });
    await sendOnce('sess-catch-complete');

    expect(widget!.getMessages().some(
      (m) => m.content === 'The vest is A$59.95 with free shipping.')).toBe(true);
    expect(document.querySelectorAll('.cw-try-again')).toHaveLength(0);
  });

  it('throw after terminal quota onError: terminal copy gets NO Try again', async () => {
    streamChatMock.mockImplementation(async (opts: any) => {
      opts.onError(CONVERSATION_QUOTA_MESSAGE);
      throw new Error('post-terminal failure');
    });
    await sendOnce('sess-catch-quota');

    expect(document.querySelectorAll('.cw-try-again')).toHaveLength(0);
    expect(widget!.getMessages().some((m) => m.streaming)).toBe(false);
  });

  it('throw after widget-gate onError: terminal copy gets NO Try again', async () => {
    streamChatMock.mockImplementation(async (opts: any) => {
      opts.onError(WIDGET_GATE_MESSAGE);
      throw new Error('post-gate failure');
    });
    await sendOnce('sess-catch-gate');

    expect(document.querySelectorAll('.cw-try-again')).toHaveLength(0);
    expect(widget!.getMessages().some((m) => m.streaming)).toBe(false);
  });
});
