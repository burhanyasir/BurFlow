// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

// Live 2026-12-26: chip click in the live widget got no reply for
// ~2 minutes while a typed message afterwards worked. Chip and typed
// share send()/streamResponse(), so the difference is timing/state at
// click time, and every silent path below is one a chip (the fastest
// possible first action) hits while a later typed send does not:
//  1. Chip clicked before the public-token exchange lands: the send
//     queued with no placeholder, no typing indicator and NO watchdog.
//     A failed exchange retries in 60s, so the queued chip sat silent
//     for up to ~2min (30s exchange bound + 60s retry + exchange).
//  2. Hard refresh mid-turn: the cross-tab send lock (95s TTL) is
//     keyed by a per-instance random tabId, so the refreshed widget
//     treated its own previous lock as another tab's and silently
//     dropped the chip click; typed ~2min later worked.
//  3. A turn that streamed a partial token then hung: the 90s UI
//     watchdog only fired on an EMPTY bubble, so the ladder ran to
//     ~140s (75s hard cap + 1.5 + 30s JSON + 4 + 30s JSON) with
//     isStreaming stuck true and chips silently dead.
let widget: ChatWidget | undefined;
let fetchMock: any;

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

function baseFetch(extra?: (url: string, opts: any) => any) {
  return vi.fn(async (url: string, opts: any = {}) => {
    const u = String(url);
    const handled = extra?.(u, opts);
    if (handled) return handled;
    if (u.includes('/api/chat/history')) return { ok: true, json: async () => ({ messages: [] }) };
    if (u.includes('/api/chat/stream')) {
      return { ok: true, headers: { get: () => 'text/event-stream' },
        body: streamOf([{ type: 'complete', fullContent: 'Sure — here is the answer.', turnId: 't1' }]) };
    }
    if (u.includes('/api/widget/config')) return { ok: true, json: async () => ({ companyName: 'BrandCo' }) };
    return { ok: false, status: 404, json: async () => ({}) };
  });
}

const streamCalls = () =>
  fetchMock.mock.calls.filter((c: any[]) => String(c[0]).includes('/api/chat/stream'));

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  fetchMock = baseFetch();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  widget?.destroy?.();
  widget = undefined;
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('chip click no reply (2026-12-26)', () => {
  it('chip clicked before token lands: typing shown, bounded unavailable + Try again, late token does not auto-send', async () => {
    vi.useFakeTimers();
    // Tenant embed, token exchange still in flight (cold wake).
    widget = new ChatWidget({
      apiUrl: 'http://test', tenantId: 'brandco', greeting: 'Hi!',
      starterOptions: ['See pricing'],
    } as any);
    widget.mount();
    widget.toggle();
    const chip = document.querySelector('.cw-chip') as HTMLButtonElement;
    expect(chip?.textContent).toContain('See pricing');
    chip.click();

    // Visitor message visible, nothing on the network yet, and the
    // wait is VISIBLE (typing indicator), never a silent dead end.
    expect(widget.getMessages().filter((m) => m.role === 'user').map((m) => m.content))
      .toEqual(['See pricing']);
    expect(streamCalls()).toHaveLength(0);
    expect(document.querySelector('.cw-container')?.textContent).toContain('Thinking');

    // Token still has not landed after the queue bound: honest
    // unavailable bubble with Try again, not 2min of silence.
    await vi.advanceTimersByTimeAsync(26_000);
    expect(document.querySelector('.cw-try-again')).toBeTruthy();
    expect(widget.getMessages().some((m) => m.role === 'assistant'
      && /did not go through/.test(m.content))).toBe(true);

    // The token finally lands: the expired queued chip must NOT
    // auto-send behind the unavailable bubble.
    (widget as any).fetchTokenInBackground('fresh-token', 'brandco');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(streamCalls()).toHaveLength(0);

    // Try again now sends for real and the reply lands.
    (document.querySelector('.cw-try-again') as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(streamCalls()).toHaveLength(1);
    expect(widget.getMessages().some((m) => m.content.includes('here is the answer'))).toBe(true);
  });

  it('chip queued pre-token flushes normally when the token lands inside the bound', async () => {
    vi.useFakeTimers();
    widget = new ChatWidget({
      apiUrl: 'http://test', tenantId: 'brandco', greeting: 'Hi!',
      starterOptions: ['See pricing'],
    } as any);
    widget.mount();
    widget.toggle();
    (document.querySelector('.cw-chip') as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(3_000);
    (widget as any).fetchTokenInBackground('fresh-token', 'brandco');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(streamCalls()).toHaveLength(1);
    // Exactly one assistant answer — the queued placeholder is reused,
    // not duplicated next to the streamed reply.
    const answers = widget.getMessages().filter((m) => m.role === 'assistant'
      && m.content.includes('here is the answer'));
    expect(answers).toHaveLength(1);
    expect(document.querySelector('.cw-try-again')).toBeFalsy();
  });

  it('hard refresh mid-turn: refreshed widget reclaims its own send lock instead of silently dropping the chip', async () => {
    // First instance starts a turn whose stream hangs; it claims the
    // cross-tab lock (95s TTL) under its tabId.
    fetchMock = baseFetch((u) => {
      if (u.includes('/api/chat/stream')) {
        return new Promise((_resolve, reject) => {
          // never resolves until aborted
          setTimeout(() => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), 60_000);
        });
      }
      return undefined;
    });
    vi.stubGlobal('fetch', fetchMock);
    const first = new ChatWidget({
      apiUrl: 'http://test', sessionId: 'sess-refresh', apiKey: 'key-1', greeting: 'Hi!',
    } as any);
    first.mount();
    first.toggle();
    (document.querySelector('.cw-input') as HTMLTextAreaElement).value = 'price?';
    first.send();
    expect(streamCalls()).toHaveLength(1);
    expect(window.localStorage.getItem('cw_send_lock_sess-refresh')).toBeTruthy();

    // Hard refresh: page DOM is rebuilt, localStorage/sessionStorage
    // survive, the old instance is gone without releasing the lock.
    document.body.innerHTML = '';
    fetchMock = baseFetch();
    vi.stubGlobal('fetch', fetchMock);
    widget = new ChatWidget({
      apiUrl: 'http://test', sessionId: 'sess-refresh', apiKey: 'key-1', greeting: 'Hi!',
      starterOptions: ['See pricing'],
    } as any);
    widget.mount();
    widget.toggle();
    const chip = [...document.querySelectorAll('.cw-chip')]
      .find((el) => el.textContent?.includes('See pricing')) as HTMLButtonElement;
    expect(chip).toBeTruthy();
    chip.click();
    await vi.waitFor(() => expect(streamCalls()).toHaveLength(1));
    await vi.waitFor(() => expect(
      widget!.getMessages().some((m) => m.content.includes('here is the answer')),
    ).toBe(true));
  });

  it('genuine other-tab lock: chip click is announced busy, never silently swallowed', async () => {
    vi.useFakeTimers();
    widget = new ChatWidget({
      apiUrl: 'http://test', sessionId: 'sess-other-tab', apiKey: 'key-1', greeting: 'Hi!',
      starterOptions: ['See pricing'],
    } as any);
    widget.mount();
    widget.toggle();
    window.localStorage.setItem('cw_send_lock_sess-other-tab', JSON.stringify({
      owner: 'some-other-tab', expiresAt: Date.now() + 60_000,
      idempotencyKey: 'w-other', textHash: '6:price?',
    }));
    (document.querySelector('.cw-chip') as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(200);
    expect(streamCalls()).toHaveLength(0);
    // Payload stays in the composer (not lost) AND the visitor is told.
    expect((document.querySelector('.cw-input') as HTMLTextAreaElement).value).toBe('See pricing');
    expect(document.querySelector('.cw-sr-announcer')?.textContent).toMatch(/handling a lot of chats/);
  });

  it('partial token then hang: 90s watchdog finalizes the partial reply and frees the widget', async () => {
    vi.useFakeTimers();
    const encoder = new TextEncoder();
    let reads = 0;
    const reader = {
      read: () => new Promise((resolve, reject) => {
        reads += 1;
        if (reads === 1) {
          resolve({ done: false, value: encoder.encode(
            `data: ${JSON.stringify({ type: 'token', content: 'The vest is A$59.95' })}\n\n`) });
          return;
        }
        // Heartbeat pings keep the idle timer re-armed; the turn
        // itself never completes. Abort rejects like a real fetch.
        const timer = setTimeout(() => resolve({ done: false, value: encoder.encode(': ping\n\n') }), 10_000);
        (reader as any).abortSignal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        }, { once: true });
      }),
      releaseLock: () => {},
      abortSignal: undefined as AbortSignal | undefined,
    };
    fetchMock = baseFetch((u, opts) => {
      if (u.includes('/api/chat/stream')) {
        reader.abortSignal = opts?.signal;
        return { ok: true, headers: { get: () => 'text/event-stream' }, body: { getReader: () => reader } };
      }
      if (u.endsWith('/api/chat')) {
        // JSON fallback hangs too (same wedged backend): each attempt
        // burns its full 30s abort bound, stretching the ladder to
        // ~140s unless the watchdog finalizes the partial reply.
        return new Promise((_resolve, reject) => {
          opts?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          }, { once: true });
        });
      }
      return undefined;
    });
    vi.stubGlobal('fetch', fetchMock);
    widget = new ChatWidget({
      apiUrl: 'http://test', sessionId: 'sess-partial', apiKey: 'key-1', greeting: 'Hi!',
    } as any);
    widget.mount();
    widget.toggle();
    (document.querySelector('.cw-input') as HTMLTextAreaElement).value = 'price?';
    widget.send();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(widget.getMessages().some((m) => m.content.includes('A$59.95'))).toBe(true);

    // Past the 90s watchdog the partial answer is finalized (not
    // replaced by unavailable, not left streaming to ~140s) and the
    // send button is Send again, so chips/typed work immediately.
    await vi.advanceTimersByTimeAsync(95_000);
    const reply = widget.getMessages().find((m) => m.content.includes('A$59.95'));
    expect(reply?.streaming).toBeFalsy();
    expect(document.querySelector('.cw-send')?.getAttribute('aria-label')).toMatch(/send/i);
    expect(document.querySelector('.cw-container')?.textContent).not.toContain('Thinking');
  });
});
