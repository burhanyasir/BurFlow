// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

/** fe1853: the operator (takeover) channel did not follow session
 *  identity. Restart mints a new sessionId, but the SSE subscription
 *  stayed bound to the OLD session (x-session-id header captured at
 *  subscribe time, start-once guard blocked any resubscribe) and an
 *  in-flight history poll for the old session settled into the fresh
 *  conversation:
 *  - an operator reply from the abandoned conversation rendered in
 *    the new one (cross-session leak), while the new session's own
 *    operator messages never arrived over SSE;
 *  - sseConnected stayed true off the old stream, so the history
 *    poll idled at the 20s SSE-fallback cadence for a session whose
 *    SSE was actually the wrong one;
 *  - a late old-session poll added its operator messages and bumped
 *    lastAgentSeq past the new session's sequence space, so the new
 *    session's poll asked after=<old seq> and skipped its own early
 *    operator messages;
 *  - the same applied when fetchTokenInBackground upgraded an
 *    ephemeral session to the persisted tenant session while the
 *    channel was already running under the ephemeral id.
 *  Fix contract: whenever sessionId changes under a live widget, the
 *  old SSE stream is aborted, buffered old-session frames and late
 *  old-session poll results are dropped, and the channel resubscribes
 *  under the new session. */
let widget: ChatWidget | undefined;
let fetchMock: any;

const encoder = new TextEncoder();
function deferred<T>() {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};
const callsTo = (frag: string) =>
  fetchMock.mock.calls.filter((c: any[]) => String(c[0]).includes(frag));
const contents = (w: ChatWidget) => (w as any).messages.map((m: any) => m.content);

/** Controllable SSE endpoint: each subscription gets its own stream
 *  controller so a test can push frames on the old vs new stream. */
function sseHarness() {
  const streams: Array<{ push: (event: any) => void }> = [];
  const handler = () => {
    let controller!: ReadableStreamDefaultController;
    const body = new ReadableStream({ start(c) { controller = c; } });
    streams.push({
      push: (event: any) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`));
        } catch { /* stream already closed/aborted in the mock */ }
      },
    });
    return Promise.resolve({ ok: true, status: 200, body });
  };
  return { streams, handler };
}
const operatorFrame = (content: string, seq: number, id: string) => ({
  type: 'OPERATOR_MESSAGE',
  payload: { content, sequenceNumber: seq, id },
});

function mount(extra: Record<string, unknown> = {}) {
  widget = new ChatWidget({
    apiUrl: 'http://test', apiKey: 'key-1', greeting: 'Hi!',
    sessionId: 'sess-old', tenantId: 'tenant-1', widgetToken: 'tok-1',
    starterOptions: ['See pricing'],
    ...extra,
  } as any);
  widget.mount();
  widget.toggle();
  return widget;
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

describe('fe1853 takeover channel follows session identity', () => {
  it('Restart aborts the old SSE stream, resubscribes under the new session, drops buffered old frames', async () => {
    const sse = sseHarness();
    fetchMock = vi.fn((url: string) => {
      const u = String(url);
      if (u.includes('/api/chat/events')) return sse.handler();
      if (u.includes('/api/chat/history')) {
        return Promise.resolve({ ok: true, json: async () => ({ messages: [] }) });
      }
      return Promise.resolve({ ok: true, json: async () => ({ companyName: 'BrandCo' }) });
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();
    await flush();
    expect(callsTo('/api/chat/events')).toHaveLength(1);
    expect(callsTo('/api/chat/events')[0][1].headers['x-session-id']).toBe('sess-old');
    sse.streams[0].push(operatorFrame('Old operator here', 1, 'op-old-1'));
    await flush();
    expect(contents(w)).toContain('Old operator here');

    w.resetConversation();
    await flush();
    const newSession = (w as any).config.sessionId;
    expect(newSession).not.toBe('sess-old');
    // Old stream aborted, a fresh subscription carries the new id.
    expect(callsTo('/api/chat/events')[0][1].signal.aborted).toBe(true);
    expect(callsTo('/api/chat/events')).toHaveLength(2);
    expect(callsTo('/api/chat/events')[1][1].headers['x-session-id']).toBe(newSession);
    expect(contents(w)).not.toContain('Old operator here');

    // A frame already buffered on the old stream must not leak into
    // the fresh conversation even if the reader still delivers it.
    sse.streams[0].push(operatorFrame('Stale operator leak', 2, 'op-old-2'));
    await flush();
    expect(contents(w)).not.toContain('Stale operator leak');

    // The new session's own operator message arrives over its stream.
    sse.streams[1].push(operatorFrame('New operator here', 1, 'op-new-1'));
    await flush();
    expect(contents(w)).toContain('New operator here');
  });

  it('in-flight old-session history poll settling after Restart adds nothing and keeps lastAgentSeq at 0', async () => {
    const sse = sseHarness();
    const historyQueue: Array<ReturnType<typeof deferred<any>>> = [];
    fetchMock = vi.fn((url: string) => {
      const u = String(url);
      if (u.includes('/api/chat/events')) return sse.handler();
      if (u.includes('/api/chat/history')) {
        const d = deferred<any>();
        historyQueue.push(d);
        return d.promise;
      }
      return Promise.resolve({ ok: true, json: async () => ({ companyName: 'BrandCo' }) });
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();
    await flush();
    // Mount poll settles empty; start a second poll and hold it open.
    historyQueue[0].resolve({ ok: true, json: async () => ({ messages: [] }) });
    await flush();
    const pending = (w as any).pollForAgentMessages();
    await flush();
    expect(historyQueue).toHaveLength(2);
    expect(callsTo('/api/chat/history')[1][1].headers['x-session-id']).toBe('sess-old');

    w.resetConversation();
    await flush();
    const newSession = (w as any).config.sessionId;
    // The old attempt is aborted/detached: a poll for the new session
    // starts immediately instead of joining the dying old attempt.
    const nextPoll = (w as any).pollForAgentMessages();
    await flush();
    expect(historyQueue).toHaveLength(3);
    expect(callsTo('/api/chat/history')[2][1].headers['x-session-id']).toBe(newSession);
    expect(String(callsTo('/api/chat/history')[2][0])).toContain('after=0');

    // Old poll settles late with an operator message at seq 7 (mock
    // fetch ignores the abort signal, like a buffered response).
    historyQueue[1].resolve({
      ok: true,
      json: async () => ({
        messages: [{ id: 'op-old-7', content: 'Late old operator', sequenceNumber: 7, createdAt: '' }],
      }),
    });
    await pending;
    await flush();
    expect(contents(w)).not.toContain('Late old operator');
    expect((w as any).lastAgentSeq).toBe(0);

    // New session's first operator message (seq 1) is not skipped.
    historyQueue[2].resolve({
      ok: true,
      json: async () => ({
        messages: [{ id: 'op-new-1', content: 'New session operator', sequenceNumber: 1, createdAt: '' }],
      }),
    });
    await nextPoll;
    await flush();
    expect(contents(w)).toContain('New session operator');
    expect((w as any).lastAgentSeq).toBe(1);
  });

  it('token arrival upgrading ephemeral -> persisted session rebinds the channel', async () => {
    const sse = sseHarness();
    fetchMock = vi.fn((url: string) => {
      const u = String(url);
      if (u.includes('/api/chat/events')) return sse.handler();
      if (u.includes('/api/chat/history')) {
        return Promise.resolve({ ok: true, json: async () => ({ messages: [] }) });
      }
      return Promise.resolve({ ok: true, json: async () => ({ companyName: 'BrandCo' }) });
    });
    vi.stubGlobal('fetch', fetchMock);
    // apiKey embed: channel starts at mount under the ephemeral id,
    // tenant (and its persisted session) arrives with the token.
    const w = mount({ tenantId: undefined, widgetToken: undefined, sessionId: 'sess-ephemeral' });
    await flush();
    expect(callsTo('/api/chat/events')).toHaveLength(1);
    expect(callsTo('/api/chat/events')[0][1].headers['x-session-id']).toBe('sess-ephemeral');

    w.fetchTokenInBackground('tok-9', 'tenant-9');
    await flush();
    const session = (w as any).config.sessionId;
    expect(session).not.toBe('sess-ephemeral');
    expect(callsTo('/api/chat/events')[0][1].signal.aborted).toBe(true);
    expect(callsTo('/api/chat/events')).toHaveLength(2);
    expect(callsTo('/api/chat/events')[1][1].headers['x-session-id']).toBe(session);

    sse.streams[0].push(operatorFrame('Ephemeral operator leak', 1, 'op-eph-1'));
    await flush();
    expect(contents(w)).not.toContain('Ephemeral operator leak');
    sse.streams[1].push(operatorFrame('Persisted operator', 1, 'op-per-1'));
    await flush();
    expect(contents(w)).toContain('Persisted operator');
  });

  it('guard: without a session change, SSE + poll still deliver each operator message once', async () => {
    const sse = sseHarness();
    let historyServed = 0;
    fetchMock = vi.fn((url: string) => {
      const u = String(url);
      if (u.includes('/api/chat/events')) return sse.handler();
      if (u.includes('/api/chat/history')) {
        historyServed += 1;
        return Promise.resolve({
          ok: true,
          json: async () => (historyServed === 1
            ? { messages: [] }
            : { messages: [{ id: 'op-1', content: 'Operator hello', sequenceNumber: 1, createdAt: '' }] }),
        });
      }
      return Promise.resolve({ ok: true, json: async () => ({ companyName: 'BrandCo' }) });
    });
    vi.stubGlobal('fetch', fetchMock);
    const w = mount();
    await flush();
    sse.streams[0].push(operatorFrame('Operator hello', 1, 'op-1'));
    await flush();
    await (w as any).pollForAgentMessages();
    await flush();
    expect(contents(w).filter((c: string) => c === 'Operator hello')).toHaveLength(1);
    expect(callsTo('/api/chat/events')).toHaveLength(1);
  });
});
