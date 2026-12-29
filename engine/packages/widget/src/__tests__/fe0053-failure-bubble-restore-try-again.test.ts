// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/** fe0053 hunt (state restore): showUnavailable persists the failure
 *  bubble via updateMessageContent -> saveMessages, but the Try again
 *  button and its retry context (user text + idempotency key) were
 *  DOM-only. After a reload (or in a second tab via storage sync) the
 *  restored bubble rendered as an ordinary assistant message: a
 *  cut-off partial read as the complete answer (undoing the
 *  fe2053/2153/2253/2353 partial-finalize honesty chain) and the
 *  unavailable copy said "tap Try again" with no button to tap
 *  (Brain155 class, via restore). The retry context must persist
 *  with the bubble and re-render exactly one working Try again;
 *  complete answers and terminal quota copy must restore with none.
 *  Legacy stored unavailable bubbles (pre-fix, no retry context)
 *  heal from the preceding user message. */
const streamChatMock = vi.hoisted(() => vi.fn());
vi.mock('../stream-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stream-client')>();
  return { ...actual, streamChat: streamChatMock };
});

import { ChatWidget } from '../chat-ui';
import { CONVERSATION_QUOTA_MESSAGE } from '../stream-client';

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

function mount(sessionId: string) {
  widget = new ChatWidget({
    apiUrl: 'http://test', sessionId, apiKey: 'key-1', greeting: 'Hi!',
  } as any);
  widget.mount();
  widget.toggle();
}

async function sendOnce(sessionId: string) {
  mount(sessionId);
  (document.querySelector('.cw-input') as HTMLTextAreaElement).value = 'vest price?';
  widget!.send();
  await vi.waitFor(() => expect(streamChatMock).toHaveBeenCalled());
  await new Promise((r) => setTimeout(r, 50));
}

/** Simulate a page reload: same session, fresh widget + DOM. */
function reload(sessionId: string) {
  widget?.destroy?.();
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  mount(sessionId);
}

describe('fe0053 failure bubble restore', () => {
  it('partial failure: Try again survives reload and replays without duplicating the user bubble', async () => {
    let calls = 0;
    streamChatMock.mockImplementation(async (opts: any) => {
      calls += 1;
      if (calls === 1) { opts.onToken('The vest is A$59'); return; }
      opts.onComplete('The vest is A$59.95 with free shipping.', 't2');
    });
    await sendOnce('sess-restore-partial');
    expect(document.querySelectorAll('.cw-try-again')).toHaveLength(1);

    reload('sess-restore-partial');
    expect(widget!.getMessages().filter((m) => m.content === 'The vest is A$59')).toHaveLength(1);
    const btns = document.querySelectorAll('.cw-try-again');
    expect(btns, 'restored partial must offer Try again, not read as complete').toHaveLength(1);

    (btns[0] as HTMLButtonElement).click();
    await vi.waitFor(() => expect(widget!.getMessages().some(
      (m) => m.content === 'The vest is A$59.95 with free shipping.')).toBe(true));
    expect(widget!.getMessages().filter((m) => m.content === 'The vest is A$59')).toHaveLength(0);
    expect(widget!.getMessages().filter(
      (m) => m.role === 'user' && m.content === 'vest price?')).toHaveLength(1);
    expect(document.querySelectorAll('.cw-try-again')).toHaveLength(0);
  });

  it('empty failure: unavailable copy restores WITH its Try again button', async () => {
    let calls = 0;
    streamChatMock.mockImplementation(async (opts: any) => {
      calls += 1;
      if (calls === 1) return; // silent empty settle
      opts.onComplete('The vest is A$59.95.', 't2');
    });
    await sendOnce('sess-restore-empty');
    expect(document.querySelectorAll('.cw-try-again')).toHaveLength(1);

    reload('sess-restore-empty');
    const btns = document.querySelectorAll('.cw-try-again');
    expect(btns, 'restored unavailable bubble must not be a dead instruction').toHaveLength(1);
    (btns[0] as HTMLButtonElement).click();
    await vi.waitFor(() => expect(widget!.getMessages().some(
      (m) => m.content === 'The vest is A$59.95.')).toBe(true));
    expect(widget!.getMessages().filter(
      (m) => m.role === 'user' && m.content === 'vest price?')).toHaveLength(1);
  });

  it('complete answer restores with NO Try again', async () => {
    streamChatMock.mockImplementation(async (opts: any) => {
      opts.onToken('The vest is A$59.95 with free shipping.');
      opts.onComplete('The vest is A$59.95 with free shipping.', 't1');
    });
    await sendOnce('sess-restore-complete');
    reload('sess-restore-complete');
    expect(widget!.getMessages().some(
      (m) => m.content === 'The vest is A$59.95 with free shipping.')).toBe(true);
    expect(document.querySelectorAll('.cw-try-again')).toHaveLength(0);
  });

  it('terminal quota copy restores with NO Try again', async () => {
    streamChatMock.mockImplementation(async (opts: any) => {
      opts.onError(CONVERSATION_QUOTA_MESSAGE);
    });
    await sendOnce('sess-restore-quota');
    reload('sess-restore-quota');
    expect(document.querySelectorAll('.cw-try-again')).toHaveLength(0);
  });

  it('legacy stored unavailable bubble (no retry context) heals a Try again from the preceding user message', async () => {
    window.localStorage.setItem('cw_msgs_sess-legacy', JSON.stringify([
      { id: 'u1', role: 'user', content: 'vest price?', timestamp: 1 },
      {
        id: 'a1', role: 'assistant', timestamp: 2,
        content: 'Sorry, that did not go through. Ask me about prices, services or booking, tap Try again, or leave your email and the team will follow up with you.',
      },
    ]));
    streamChatMock.mockImplementation(async (opts: any) => {
      opts.onComplete('The vest is A$59.95.', 't2');
    });
    mount('sess-legacy');
    const btns = document.querySelectorAll('.cw-try-again');
    expect(btns, 'legacy unavailable bubble must heal its button').toHaveLength(1);
    (btns[0] as HTMLButtonElement).click();
    await vi.waitFor(() => expect(widget!.getMessages().some(
      (m) => m.content === 'The vest is A$59.95.')).toBe(true));
    expect(widget!.getMessages().filter(
      (m) => m.role === 'user' && m.content === 'vest price?')).toHaveLength(1);
  });
});
