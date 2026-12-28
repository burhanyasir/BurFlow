// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

/** fe1753: Talk-to-Human + handoff submit had no conversation guard
 *  (residual named in fe1653). Restart mints a new session while either
 *  request is still in flight, and the OLD request's late settle then
 *  acted on the NEW conversation:
 *  - human: finally released the send lock UNGUARDED — the lock key is
 *    session-scoped, so it deleted the new turn's lock (third
 *    concurrent turn could start) — and a late success popped the
 *    lead form into the fresh conversation unasked. The in-flight
 *    latch also blocked Talk-to-Human in the new session until the
 *    old request settled (dead control, busy notice only).
 *  - handoff: late success marked the NEW session submitted (form
 *    dead for the rest of that session), wiped a newly opened form's
 *    typed values + stole focus, late failure wrote a fake error
 *    into the new form, and the submitting latch silently ate
 *    submits in the new session. Dismissing mid-submit resurrected
 *    the success panel into the dismissed form.
 *  Fix contract: both requests capture the conversation generation
 *  (bumped by Restart/unmount) plus their own lock/latch ownership;
 *  a stale settle records only its own session's truth and never
 *  touches the new conversation's lock, latches, form, or focus. */
let widget: ChatWidget | undefined;
let fetchMock: any;

const encoder = new TextEncoder();
function sseResponse(text: string) {
  return {
    ok: true,
    headers: { get: () => 'text/event-stream' },
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(
          `data: ${JSON.stringify({ type: 'complete', fullContent: text, turnId: 't' })}\n\n`));
        controller.enqueue(encoder.encode('data: [DONE]\n\n'));
        controller.close();
      },
    }),
  };
}
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const okJson = () => ({ ok: true, status: 200, json: async () => ({ ok: true }) });
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};
const composer = () => document.querySelector('.cw-input') as HTMLTextAreaElement;
const sendBtn = () => document.querySelector('.cw-send') as HTMLButtonElement;
const handoffEl = () => document.querySelector('.cw-handoff') as HTMLDivElement;
const callsTo = (frag: string) =>
  fetchMock.mock.calls.filter((c: any[]) => String(c[0]).includes(frag));

function mount() {
  widget = new ChatWidget({
    apiUrl: 'http://test', apiKey: 'key-1', greeting: 'Hi!',
    sessionId: 'sess-old', tenantId: 'tenant-1', widgetToken: 'tok-1',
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
function openHandoffWith(email: string) {
  (widget as any).maybeShowHandoffForm({ explicit: true });
  const input = document.querySelector('.cw-handoff-email') as HTMLInputElement;
  input.value = email;
  return input;
}

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  widget?.destroy?.(); widget = undefined;
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  document.documentElement.classList.remove('cw-widget-open');
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('fe1753 human/handoff late settle after Restart', () => {
  it('human in flight -> Restart -> typed turn: late success keeps new lock, no form pops', async () => {
    const human = deferred<any>();
    const stream = deferred<any>();
    fetchMock = vi.fn((url: string) => {
      const u = String(url);
      if (u.includes('request-human')) return human.promise;
      if (u.includes('/api/chat/stream')) return stream.promise;
      if (u.includes('/api/chat/history')) return Promise.resolve({ ok: true, json: async () => ({ messages: [] }) });
      return Promise.resolve({ ok: true, json: async () => ({ companyName: 'BrandCo' }) });
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();
    const pending = (w as any).requestHumanAgent();
    await flush();
    expect(callsTo('request-human')).toHaveLength(1);

    w.resetConversation();
    const newSession = (w as any).config.sessionId;
    expect(newSession).not.toBe('sess-old');
    typeAndSend(w, 'new session question?');
    await flush();
    expect(callsTo('/api/chat/stream')).toHaveLength(1);
    expect(sendBtn().getAttribute('aria-label')).toBe('Stop');
    expect(window.localStorage.getItem(`cw_send_lock_${newSession}`)).toBeTruthy();

    human.resolve(okJson());
    await pending;
    await flush();
    // New turn untouched: still streaming, its lock intact, no lead
    // form injected into the fresh conversation, no stale bubble.
    expect(sendBtn().getAttribute('aria-label')).toBe('Stop');
    expect(window.localStorage.getItem(`cw_send_lock_${newSession}`)).toBeTruthy();
    expect(handoffEl().style.display).toBe('none');
    expect(document.body.textContent).not.toContain('request has been sent');
    // Busy guard still holds: a third send cannot start concurrently.
    typeAndSend(w, 'third concurrent?');
    await flush();
    expect(callsTo('/api/chat/stream')).toHaveLength(1);

    stream.resolve(sseResponse('New session answer.'));
    await vi.waitFor(() => expect(document.body.textContent).toContain('New session answer.'));
    expect(sendBtn().getAttribute('aria-label')).toBe('Send message');
  });

  it('human in flight -> Restart: new Talk-to-Human works, old settle cannot clear its latch', async () => {
    const first = deferred<any>();
    const second = deferred<any>();
    let humanCall = 0;
    fetchMock = vi.fn((url: string) => {
      const u = String(url);
      if (u.includes('request-human')) return (++humanCall === 1 ? first : second).promise;
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();
    const p1 = (w as any).requestHumanAgent();
    await flush();
    w.resetConversation();
    const p2 = (w as any).requestHumanAgent();
    await flush();
    // Restart means fresh: the old latch must not dead-end the button.
    expect(callsTo('request-human')).toHaveLength(2);
    expect((w as any).humanRequestInFlight).toBe(true);

    first.resolve(okJson());
    await p1;
    await flush();
    // Old settle must not release the NEW request's latch/lock.
    expect((w as any).humanRequestInFlight).toBe(true);
    const newSession = (w as any).config.sessionId;
    expect(window.localStorage.getItem(`cw_send_lock_${newSession}`)).toBeTruthy();

    second.resolve(okJson());
    await p2;
    await flush();
    expect((w as any).humanRequestInFlight).toBe(false);
    expect(document.body.textContent).toContain('request has been sent');
    expect(handoffEl().style.display).toBe('block');
  });

  it('handoff in flight -> Restart -> new form submit: old success wipes nothing, marks only old session', async () => {
    const first = deferred<any>();
    const second = deferred<any>();
    let handoffCall = 0;
    fetchMock = vi.fn((url: string) => {
      const u = String(url);
      if (u.includes('/api/widget/handoff')) return (++handoffCall === 1 ? first : second).promise;
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();
    openHandoffWith('old@example.com');
    const p1 = (w as any).submitHandoff();
    await flush();
    expect(callsTo('/api/widget/handoff')).toHaveLength(1);

    w.resetConversation();
    const newSession = (w as any).config.sessionId;
    openHandoffWith('new@example.com');
    const p2 = (w as any).submitHandoff();
    await flush();
    // New session submit is not silently eaten by the old latch.
    expect(callsTo('/api/widget/handoff')).toHaveLength(2);
    expect(JSON.parse(callsTo('/api/widget/handoff')[1][1].body).sessionId).toBe(newSession);

    first.resolve(okJson());
    await p1;
    await flush();
    // Old success: new form + typed email intact, new session NOT
    // marked submitted, old session truthfully recorded.
    expect((document.querySelector('.cw-handoff-email') as HTMLInputElement).value)
      .toBe('new@example.com');
    expect(handoffEl().textContent).not.toContain('Request sent');
    expect(window.sessionStorage.getItem(`cw-handoff-submitted:tenant-1:${newSession}`)).toBeNull();
    expect(window.sessionStorage.getItem('cw-handoff-submitted:tenant-1:sess-old')).toBe('1');
    expect((w as any).handoffSubmitting).toBe(true);

    second.resolve(okJson());
    await p2;
    await flush();
    expect(handoffEl().textContent).toContain('Request sent');
    expect(window.sessionStorage.getItem(`cw-handoff-submitted:tenant-1:${newSession}`)).toBe('1');
    expect((w as any).handoffSubmitting).toBe(false);
  });

  it('handoff late failure after Restart writes no fake error into the new form', async () => {
    const first = deferred<any>();
    fetchMock = vi.fn((url: string) => {
      const u = String(url);
      if (u.includes('/api/widget/handoff')) return first.promise;
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();
    openHandoffWith('old@example.com');
    const p1 = (w as any).submitHandoff();
    await flush();
    w.resetConversation();
    openHandoffWith('new@example.com');
    first.resolve({ ok: false, status: 500, json: async () => ({}) });
    await p1;
    await flush();
    const errEl = document.querySelector('.cw-handoff-error') as HTMLElement;
    expect(errEl.textContent).toBe('');
    expect(errEl.style.display).toBe('none');
    expect((document.querySelector('.cw-handoff-email') as HTMLInputElement).value)
      .toBe('new@example.com');
  });

  it('dismiss mid-submit: late success stays dismissed, submitted still recorded', async () => {
    const first = deferred<any>();
    fetchMock = vi.fn((url: string) => {
      const u = String(url);
      if (u.includes('/api/widget/handoff')) return first.promise;
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();
    openHandoffWith('visitor@example.com');
    const p1 = (w as any).submitHandoff();
    await flush();
    (document.querySelector('.cw-handoff-dismiss') as HTMLButtonElement).click();
    expect(handoffEl().style.display).toBe('none');
    first.resolve(okJson());
    await p1;
    await flush();
    expect(handoffEl().style.display).toBe('none');
    expect(handoffEl().textContent).not.toContain('Request sent');
    expect(window.sessionStorage.getItem('cw-handoff-submitted:tenant-1:sess-old')).toBe('1');
  });

  it('guard: no Restart — human success and handoff success behave as before', async () => {
    fetchMock = vi.fn((url: string) => {
      const u = String(url);
      if (u.includes('request-human') || u.includes('/api/widget/handoff')) {
        return Promise.resolve(okJson());
      }
      return Promise.resolve({ ok: true, json: async () => ({}) });
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();
    await (w as any).requestHumanAgent();
    await flush();
    expect(document.body.textContent).toContain('request has been sent');
    expect(handoffEl().style.display).toBe('block');
    expect(window.localStorage.getItem('cw_send_lock_sess-old')).toBeNull();
    openHandoffWith('visitor@example.com');
    await (w as any).submitHandoff();
    await flush();
    expect(handoffEl().textContent).toContain('Request sent');
    expect(window.sessionStorage.getItem('cw-handoff-submitted:tenant-1:sess-old')).toBe('1');
  });
});
