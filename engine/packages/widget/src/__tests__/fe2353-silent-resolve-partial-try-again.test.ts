// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/** fe2353 hunt (residual named in fe2253): the safety net at the
 *  tail of streamResponse only filled EMPTY bubbles. A streamChat
 *  that resolves silently after tokens — no onComplete, no
 *  onError, no throw (the silent-abort shape the safety net's own
 *  comment says it exists for) — left the partial bubble with
 *  streaming=true forever: cursor stuck, cut-off text reading as
 *  the complete answer, no Try again, and the reply excluded
 *  from persistence (saveMessages skips streaming messages), so
 *  it also vanished on reload. Unlike fe2053 truncation, fe2153
 *  watchdog and fe2253 catch, this last settle path never routed
 *  through showUnavailable. The streaming flag is the guard, as
 *  in fe2253: onComplete and showUnavailable both clear it, so a
 *  complete answer or terminal quota/gate copy settling silently
 *  must gain no Try again. */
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
  // Let the streamResponse promise settle through the safety net.
  await new Promise((r) => setTimeout(r, 50));
}

describe('fe2353 silent-resolve partial-finalize', () => {
  it('partial token then silent resolve: partial kept once, streaming cleared, exactly one Try again that replays', async () => {
    let calls = 0;
    streamChatMock.mockImplementation(async (opts: any) => {
      calls += 1;
      if (calls === 1) {
        opts.onToken('The vest is A$59');
        return; // silent settle: no onComplete/onError, no throw
      }
      opts.onComplete('The vest is A$59.95 with free shipping.', 't2');
    });
    await sendOnce('sess-silent-partial');

    const partials = widget!.getMessages().filter((m) => m.content === 'The vest is A$59');
    expect(partials).toHaveLength(1);
    expect(partials[0].streaming, 'silent partial must not stay streaming').toBeFalsy();
    expect(document.querySelector('.cw-container')?.textContent)
      .not.toContain('temporarily unavailable');
    const btns = document.querySelectorAll('.cw-try-again');
    expect(btns, 'silent partial must offer Try again').toHaveLength(1);

    (btns[0] as HTMLButtonElement).click();
    await vi.waitFor(() => expect(widget!.getMessages().some(
      (m) => m.content === 'The vest is A$59.95 with free shipping.')).toBe(true));
    expect(widget!.getMessages().filter((m) => m.content === 'The vest is A$59')).toHaveLength(0);
    expect(widget!.getMessages().filter(
      (m) => m.role === 'user' && m.content === 'vest price?')).toHaveLength(1);
    expect(document.querySelectorAll('.cw-try-again')).toHaveLength(0);
  });

  it('empty silent resolve: unavailable copy + exactly one Try again', async () => {
    streamChatMock.mockImplementation(async () => { /* silent, no tokens */ });
    await sendOnce('sess-silent-empty');

    expect(widget!.getMessages().some((m) => m.streaming)).toBe(false);
    expect(document.querySelectorAll('.cw-try-again')).toHaveLength(1);
  });

  it('silent resolve after onComplete: complete answer gets NO Try again', async () => {
    streamChatMock.mockImplementation(async (opts: any) => {
      opts.onToken('The vest is A$59.95 with free shipping.');
      opts.onComplete('The vest is A$59.95 with free shipping.', 't1');
    });
    await sendOnce('sess-silent-complete');

    expect(widget!.getMessages().some(
      (m) => m.content === 'The vest is A$59.95 with free shipping.')).toBe(true);
    expect(document.querySelectorAll('.cw-try-again')).toHaveLength(0);
  });

  it('silent resolve after terminal quota onError: terminal copy gets NO Try again', async () => {
    streamChatMock.mockImplementation(async (opts: any) => {
      opts.onError(CONVERSATION_QUOTA_MESSAGE);
    });
    await sendOnce('sess-silent-quota');

    expect(document.querySelectorAll('.cw-try-again')).toHaveLength(0);
    expect(widget!.getMessages().some((m) => m.streaming)).toBe(false);
  });

  it('silent resolve after widget-gate onError: terminal copy gets NO Try again', async () => {
    streamChatMock.mockImplementation(async (opts: any) => {
      opts.onError(WIDGET_GATE_MESSAGE);
    });
    await sendOnce('sess-silent-gate');

    expect(document.querySelectorAll('.cw-try-again')).toHaveLength(0);
    expect(widget!.getMessages().some((m) => m.streaming)).toBe(false);
  });

  it('partial then generic onError then silent resolve: exactly one Try again, no duplicate', async () => {
    streamChatMock.mockImplementation(async (opts: any) => {
      opts.onToken('The vest is A$59');
      opts.onError('Network error');
    });
    await sendOnce('sess-silent-generic-error');

    expect(widget!.getMessages().filter((m) => m.content === 'The vest is A$59')).toHaveLength(1);
    expect(document.querySelectorAll('.cw-try-again')).toHaveLength(1);
  });
});
