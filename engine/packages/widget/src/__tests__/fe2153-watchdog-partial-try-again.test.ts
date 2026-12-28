// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

/** fe2153 hunt (residual from fe2053): fe2053 made a truncated
 *  stream keep its partial text AND offer Try again, but the 90s
 *  UI watchdog partial-finalize branch still finalized the cut-off
 *  text silently — it read as the complete answer, with no retry,
 *  even though its own comment promised "Try again / a re-ask
 *  replays the same idempotency key". The watchdog path must match
 *  the truncated-stream behaviour: partial kept once, exactly one
 *  Try again (even when the aborted ladder then settles through
 *  onError), retry replays the turn without duplicating bubbles. */
let widget: ChatWidget | undefined;

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  widget?.destroy?.();
  widget = undefined;
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  document.documentElement.classList.remove('cw-widget-open');
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('fe2153 watchdog partial-finalize', () => {
  it('partial token then hang: watchdog keeps partial once and offers exactly one Try again that replays', async () => {
    vi.useFakeTimers();
    const encoder = new TextEncoder();
    let streamCalls = 0;
    let reads = 0;
    const reader = {
      read: () => new Promise((resolve, reject) => {
        reads += 1;
        if (reads === 1) {
          resolve({ done: false, value: encoder.encode(
            `data: ${JSON.stringify({ type: 'token', content: 'The vest is A$59' })}\n\n`) });
          return;
        }
        // Heartbeats keep the stream idle timer re-armed; the turn
        // never completes. Watchdog abort rejects like a real fetch.
        const timer = setTimeout(
          () => resolve({ done: false, value: encoder.encode(': ping\n\n') }), 10_000);
        (reader as any).abortSignal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        }, { once: true });
      }),
      releaseLock: () => {},
      abortSignal: undefined as AbortSignal | undefined,
    };
    const fetchMock = vi.fn(async (url: string, opts: any = {}) => {
      const u = String(url);
      if (u.includes('/api/chat/history')) return { ok: true, json: async () => ({ messages: [] }) };
      if (u.includes('/api/chat/stream')) {
        streamCalls += 1;
        if (streamCalls > 1) {
          // Try again replay: stored full answer lands.
          return { ok: true, headers: { get: () => 'text/event-stream' },
            body: new ReadableStream({
              start(controller) {
                controller.enqueue(encoder.encode(
                  `data: ${JSON.stringify({ type: 'complete', fullContent: 'The vest is A$59.95 with free shipping.', turnId: 't2' })}\n\n`));
                controller.enqueue(encoder.encode('data: [DONE]\n\n'));
                controller.close();
              },
            }) };
        }
        reader.abortSignal = opts?.signal;
        return { ok: true, headers: { get: () => 'text/event-stream' },
          body: { getReader: () => reader } };
      }
      if (u.endsWith('/api/chat')) {
        // JSON ladder after the watchdog abort: signal already
        // aborted, attempts fail fast and the ladder exhausts into
        // onError — the second settle must not duplicate anything.
        if (opts?.signal?.aborted) {
          throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        }
        return new Promise((_resolve, reject) => {
          opts?.signal?.addEventListener('abort', () => {
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          }, { once: true });
        });
      }
      if (u.includes('/api/widget/config')) return { ok: true, json: async () => ({ companyName: 'BrandCo' }) };
      return { ok: false, status: 404, json: async () => ({}) };
    });
    vi.stubGlobal('fetch', fetchMock);

    widget = new ChatWidget({
      apiUrl: 'http://test', sessionId: 'sess-watchdog-partial', apiKey: 'key-1', greeting: 'Hi!',
    } as any);
    widget.mount();
    widget.toggle();
    (document.querySelector('.cw-input') as HTMLTextAreaElement).value = 'vest price?';
    widget.send();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(widget.getMessages().some((m) => m.content.includes('A$59'))).toBe(true);

    // Past the 90s watchdog (+ ladder settle): partial kept, not
    // streaming, not replaced by unavailable, exactly one bubble
    // and exactly one Try again — same as fe2053 truncation.
    await vi.advanceTimersByTimeAsync(120_000);
    const partials = widget.getMessages().filter((m) => m.content === 'The vest is A$59');
    expect(partials).toHaveLength(1);
    expect(partials[0].streaming).toBeFalsy();
    expect(document.querySelector('.cw-container')?.textContent)
      .not.toContain('temporarily unavailable');
    const btns = document.querySelectorAll('.cw-try-again');
    expect(btns, 'watchdog partial must offer Try again').toHaveLength(1);
    expect(document.querySelector('.cw-send')?.getAttribute('aria-label')).toMatch(/send/i);

    // Try again replays the same turn: full answer lands, partial
    // bubble replaced, user bubble not duplicated, button gone.
    (btns[0] as HTMLButtonElement).click();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(widget.getMessages().some(
      (m) => m.content === 'The vest is A$59.95 with free shipping.')).toBe(true);
    expect(widget.getMessages().filter((m) => m.content === 'The vest is A$59')).toHaveLength(0);
    expect(widget.getMessages().filter(
      (m) => m.role === 'user' && m.content === 'vest price?')).toHaveLength(1);
    expect(document.querySelectorAll('.cw-try-again')).toHaveLength(0);
  });
});
