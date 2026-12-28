// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

/** fe1653: Stop / Restart during a streaming turn had no generation
 *  guard. abort() flipped isStreaming=false instantly, so the visitor
 *  could immediately send a new typed question (draft was already in
 *  the composer) or restart + send — and then the STOPPED turn's late
 *  settle ran its safety-net tail over the NEW turn: isStreaming=false
 *  (send button back to Send, busy guard defeated, a third concurrent
 *  turn could start), typing indicator hidden, and an empty stopped
 *  turn rendered "temporarily unavailable" + Try again even though
 *  the visitor stopped it on purpose. A partial stopped reply kept
 *  its blinking cursor + streaming=true forever (never persisted).
 *  Fix contract: every stream turn carries a generation; Stop/Restart
 *  invalidates the old generation so its callbacks/tail/watchdog can
 *  never touch shared state or a newer turn, and Stop finalizes its
 *  own bubble honestly (partial kept, empty placeholder removed, no
 *  fake unavailable). */
let widget: ChatWidget | undefined;
let fetchMock: any;

const encoder = new TextEncoder();
function sseResponse(events: any[]) {
  return {
    ok: true,
    headers: { get: () => 'text/event-stream' },
    body: new ReadableStream({
      start(controller) {
        for (const e of events) controller.enqueue(encoder.encode(`data: ${JSON.stringify(e)}\n\n`));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    }),
  };
}

/** A stream fetch that hangs until its abort signal fires (real fetch
 *  rejects AbortError, asynchronously), or until resolveWith() is
 *  called with a complete answer. */
function hangingStream() {
  let resolveFetch: (v: any) => void = () => {};
  const promise = new Promise<any>((resolve, reject) => {
    resolveFetch = resolve;
    hangingStream.lastReject = reject;
  });
  return {
    promise,
    resolveWith: (text: string) => resolveFetch(sseResponse([{ type: 'complete', fullContent: text, turnId: 't' }])),
  };
}
hangingStream.lastReject = (_e: any) => {};

function baseFetch(streamImpl: (call: number, opts: any) => any) {
  let streamCall = 0;
  return vi.fn(async (url: string, opts: any = {}) => {
    const u = String(url);
    if (u.includes('/api/chat/history')) return { ok: true, json: async () => ({ messages: [] }) };
    if (u.includes('/api/chat/stream')) return streamImpl(++streamCall, opts);
    if (u.includes('/api/widget/config')) return { ok: true, json: async () => ({ companyName: 'BrandCo' }) };
    return { ok: false, status: 404, json: async () => ({}) };
  });
}

/** Hanging fetch honouring abort like a real fetch body/headers wait. */
function abortableHang(opts: any) {
  return new Promise((_resolve, reject) => {
    const onAbort = () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    if (opts?.signal?.aborted) { onAbort(); return; }
    opts?.signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const streamCalls = () =>
  fetchMock.mock.calls.filter((c: any[]) => String(c[0]).includes('/api/chat/stream'));
const composer = () => document.querySelector('.cw-input') as HTMLTextAreaElement;
const sendBtn = () => document.querySelector('.cw-send') as HTMLButtonElement;
const flush = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); await new Promise((r) => setTimeout(r, 0)); };

function mount() {
  widget = new ChatWidget({
    apiUrl: 'http://test', apiKey: 'key-1', greeting: 'Hi!',
    starterOptions: ['See pricing'],
  } as any);
  widget.mount();
  widget.toggle();
  return widget;
}
function typeAndSend(w: ChatWidget, text: string) {
  composer().value = text;
  w.send();
}

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
});
afterEach(() => {
  widget?.destroy?.(); widget = undefined;
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  document.documentElement.classList.remove('cw-widget-open');
  vi.unstubAllGlobals();
});

describe('fe1653 stop/restart: stale turn never clobbers the next turn', () => {
  it('Stop on an empty turn: no fake unavailable/Try again, placeholder removed, next send works', async () => {
    fetchMock = baseFetch((call, opts) => call === 1
      ? abortableHang(opts)
      : sseResponse([{ type: 'complete', fullContent: 'Second answer.', turnId: 't2' }]));
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();
    typeAndSend(w, 'first question?');
    expect(sendBtn().getAttribute('aria-label')).toBe('Stop');
    sendBtn().click(); // Stop
    await flush();
    expect(document.body.textContent).not.toMatch(/temporarily unavailable/i);
    expect(document.querySelector('.cw-try-again')).toBeNull();
    // Empty stopped placeholder is gone; user bubble stays.
    expect(w.getMessages().map((m) => `${m.role}:${m.content}`))
      .toEqual(['assistant:Hi!', 'user:first question?']);
    expect(sendBtn().getAttribute('aria-label')).toBe('Send message');
    typeAndSend(w, 'second question?');
    await vi.waitFor(() => expect(document.body.textContent).toContain('Second answer.'));
    expect(streamCalls()).toHaveLength(2);
  });

  it('Stop then immediate typed send: old settle cannot un-stream the new turn', async () => {
    const second = hangingStream();
    fetchMock = baseFetch((call, opts) => {
      if (call === 1) return abortableHang(opts);
      // Second turn hangs until the test completes it; honour abort too.
      opts?.signal?.addEventListener('abort', () =>
        hangingStream.lastReject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
      return second.promise;
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();
    typeAndSend(w, 'first question?');
    composer().value = 'second question?'; // draft typed while streaming
    sendBtn().click(); // Stop — old turn settles asynchronously
    w.send(); // immediate typed send, before the old settle lands
    expect(streamCalls()).toHaveLength(2);
    expect(sendBtn().getAttribute('aria-label')).toBe('Stop');
    await flush(); // old turn's tail runs here
    // New turn is still the live turn: Stop stays, typing stays, no
    // unavailable bubble from the stopped turn.
    expect(sendBtn().getAttribute('aria-label')).toBe('Stop');
    expect(document.querySelector('.cw-messages')?.getAttribute('aria-busy')).toBe('true');
    expect(document.querySelector('.cw-action-panel')?.textContent).toMatch(/Thinking/);
    expect(document.body.textContent).not.toMatch(/temporarily unavailable/i);
    expect(document.querySelector('.cw-try-again')).toBeNull();
    // Busy guard intact: a third typed attempt cannot start a
    // concurrent turn while the second is streaming.
    composer().value = 'third question?';
    w.send();
    await flush();
    expect(streamCalls()).toHaveLength(2);
    expect(document.querySelector('.cw-busy-notice')).toBeTruthy();
    // And the second turn completes normally.
    second.resolveWith('Second answer.');
    await vi.waitFor(() => expect(document.body.textContent).toContain('Second answer.'));
    expect(sendBtn().getAttribute('aria-label')).toBe('Send message');
  });

  it('Stop with a partial reply: partial kept, cursor/streaming finalized, no unavailable', async () => {
    fetchMock = baseFetch((_call, opts) => {
      let read = 0;
      return {
        ok: true,
        headers: { get: () => 'text/event-stream' },
        body: {
          getReader: () => ({
            read: () => {
              read += 1;
              if (read === 1) {
                return Promise.resolve({
                  done: false,
                  value: encoder.encode(`data: ${JSON.stringify({ type: 'token', content: 'Partial ans' })}\n\n`),
                });
              }
              return new Promise((_res, reject) => {
                opts?.signal?.addEventListener('abort', () =>
                  reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
              });
            },
            releaseLock: () => {},
          }),
        },
      };
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();
    typeAndSend(w, 'price?');
    await vi.waitFor(() => expect(document.body.textContent).toContain('Partial ans'));
    sendBtn().click(); // Stop mid-reply
    await flush();
    expect(document.body.textContent).toContain('Partial ans');
    expect(document.body.textContent).not.toMatch(/temporarily unavailable/i);
    expect(document.querySelector('.cw-try-again')).toBeNull();
    expect(document.querySelector('.cw-cursor')).toBeNull();
    const partial = w.getMessages().find((m) => m.content === 'Partial ans');
    expect(partial?.streaming).toBeFalsy();
    expect(sendBtn().getAttribute('aria-label')).toBe('Send message');
  });

  it('Restart mid-stream then immediate typed send: old settle cannot touch the new session', async () => {
    const second = hangingStream();
    fetchMock = baseFetch((call, opts) => {
      if (call === 1) return abortableHang(opts);
      opts?.signal?.addEventListener('abort', () =>
        hangingStream.lastReject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
      return second.promise;
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();
    typeAndSend(w, 'old session question?');
    (document.querySelector('.cw-restart') as HTMLButtonElement).click();
    typeAndSend(w, 'new session question?');
    expect(streamCalls()).toHaveLength(2);
    await flush(); // old turn settles into the new session here
    expect(sendBtn().getAttribute('aria-label')).toBe('Stop');
    expect(document.body.textContent).not.toContain('old session question?');
    expect(document.body.textContent).not.toMatch(/temporarily unavailable/i);
    expect(document.querySelector('.cw-try-again')).toBeNull();
    second.resolveWith('New session answer.');
    await vi.waitFor(() => expect(document.body.textContent).toContain('New session answer.'));
    expect(w.getMessages().filter((m) => m.role === 'user').map((m) => m.content))
      .toEqual(['new session question?']);
  });

  it('guard: a normal turn completes and the next typed turn still sends', async () => {
    fetchMock = baseFetch((call) => sseResponse([
      { type: 'complete', fullContent: `Answer ${call}.`, turnId: `t${call}` },
    ]));
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();
    typeAndSend(w, 'one?');
    await vi.waitFor(() => expect(document.body.textContent).toContain('Answer 1.'));
    expect(sendBtn().getAttribute('aria-label')).toBe('Send message');
    typeAndSend(w, 'two?');
    await vi.waitFor(() => expect(document.body.textContent).toContain('Answer 2.'));
    expect(streamCalls()).toHaveLength(2);
  });
});
