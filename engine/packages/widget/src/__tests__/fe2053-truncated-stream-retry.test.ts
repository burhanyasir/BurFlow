// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { streamChat } from '../stream-client';
import { ChatWidget } from '../chat-ui';

/** fe2053 hunt: a stream that ends after tokens but without the
 *  terminal complete/[DONE] event (proxy cut, instance restart
 *  mid-write) was finalized as if the partial text were the whole
 *  answer — no JSON replay ladder, no chips/cards from the lost
 *  complete event, no Try again. An explicit error event was
 *  worse: the reader kept consuming after fail(), so tokens after
 *  the error mutated the finalized bubble and a late complete
 *  could fire after onError. Both servers always send complete
 *  after tokens, so EOF/error without it is truncation, never a
 *  finished answer (retry/error-copy honesty, chip+typed parity:
 *  typed LLM turns stream longest, so they truncate most). */
const enc = new TextEncoder();
function sse(events: any[]) {
  return new ReadableStream({
    start(controller) {
      for (const e of events) {
        controller.enqueue(enc.encode(
          e === '[DONE]' ? 'data: [DONE]\n\n' : `data: ${JSON.stringify(e)}\n\n`));
      }
      controller.close();
    },
  });
}
const streamRes = (events: any[]) => ({
  ok: true, status: 200, headers: { get: () => 'text/event-stream' },
  body: sse(events), json: async () => ({}),
});
const jsonOk = (response: string, extra: any = {}) => ({
  ok: true, status: 200, headers: { get: () => 'application/json' },
  json: async () => ({ response, ...extra }),
});
const httpErr = (status: number) => ({
  ok: false, status, headers: { get: () => 'application/json' },
  json: async () => ({ error: `HTTP ${status}` }),
});

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('fe2053 truncated stream', () => {
  it('token then EOF without complete: JSON ladder replays the full answer', async () => {
    vi.useFakeTimers();
    const calls: string[] = [];
    global.fetch = vi.fn(async (url: any) => {
      calls.push(String(url));
      if (String(url).endsWith('/api/chat/stream')) {
        return streamRes([{ type: 'token', content: 'The vest is A$59' }]);
      }
      return jsonOk('The vest is A$59.95 with free shipping.', {
        suggestedOptions: ['See sizes'],
      });
    }) as any;
    const onToken = vi.fn(); const onComplete = vi.fn(); const onError = vi.fn();
    const onUiState = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken, onDone: vi.fn(), onComplete, onError, onUiState,
    } as any);
    await vi.advanceTimersByTimeAsync(1_500);
    await done;
    expect(calls).toEqual([
      'https://example.test/api/chat/stream',
      'https://example.test/api/chat',
    ]);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete).toHaveBeenCalledWith(
      'The vest is A$59.95 with free shipping.', '');
    expect(onUiState).toHaveBeenCalledWith(
      undefined, undefined, ['See sizes'], undefined, undefined, undefined);
    expect(onError).not.toHaveBeenCalled();
  });

  it('error event is terminal: later tokens/complete never mutate the settled turn', async () => {
    vi.useFakeTimers();
    global.fetch = vi.fn(async (url: any) => {
      if (String(url).endsWith('/api/chat/stream')) {
        return streamRes([
          { type: 'token', content: 'Partial ans' },
          { type: 'error', error: 'Stream write failed' },
          { type: 'token', content: 'wer that must not land' },
          { type: 'complete', fullContent: 'Late complete must not land' },
        ]);
      }
      return httpErr(502);
    }) as any;
    const onToken = vi.fn(); const onComplete = vi.fn(); const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken, onDone: vi.fn(), onComplete, onError,
    } as any);
    await vi.advanceTimersByTimeAsync(1_500);
    await vi.advanceTimersByTimeAsync(4_000);
    await vi.advanceTimersByTimeAsync(8_000);
    await done;
    expect(onToken.mock.calls).toEqual([['Partial ans']]);
    expect(onComplete).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('empty complete settles once: EOF after it does not re-fire onError', async () => {
    vi.useFakeTimers();
    global.fetch = vi.fn(async (url: any) => {
      if (String(url).endsWith('/api/chat/stream')) {
        return streamRes([{ type: 'complete', fullContent: '', turnId: 't1' }]);
      }
      return httpErr(502);
    }) as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    await vi.advanceTimersByTimeAsync(1_500);
    await vi.advanceTimersByTimeAsync(4_000);
    await vi.advanceTimersByTimeAsync(8_000);
    await done;
    expect(onComplete).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('tokens after complete are ignored', async () => {
    global.fetch = vi.fn(async () => streamRes([
      { type: 'token', content: 'Full answer.' },
      { type: 'complete', fullContent: 'Full answer.', turnId: 't1' },
      { type: 'token', content: ' trailing junk' },
    ])) as any;
    const onToken = vi.fn(); const onComplete = vi.fn(); const onError = vi.fn();
    await streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken, onDone: vi.fn(), onComplete, onError,
    } as any);
    expect(onToken.mock.calls).toEqual([['Full answer.']]);
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();
  });
});

describe('fe2053 truncated stream in chat-ui', () => {
  let widget: ChatWidget | undefined;
  let fetchMock: any;
  let streamCalls = 0;

  beforeEach(() => {
    document.body.innerHTML = '';
    window.localStorage.clear();
    window.sessionStorage.clear();
    streamCalls = 0;
    fetchMock = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes('/api/chat/history')) return { ok: true, json: async () => ({ messages: [] }) };
      if (u.includes('/api/chat/stream')) {
        streamCalls += 1;
        return streamCalls === 1
          ? streamRes([{ type: 'token', content: 'The vest is A$59' }])
          : streamRes([{ type: 'complete', fullContent: 'The vest is A$59.95.', turnId: 't2' }]);
      }
      if (u.includes('/api/widget/config')) return { ok: true, json: async () => ({ companyName: 'BrandCo' }) };
      return httpErr(502);
    });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    widget?.destroy?.(); widget = undefined;
    document.body.innerHTML = '';
    document.head.querySelectorAll('style').forEach((s) => s.remove());
    document.documentElement.classList.remove('cw-widget-open');
  });

  it('partial + exhausted ladder keeps the partial AND offers Try again, which replays the turn', async () => {
    vi.useFakeTimers();
    widget = new ChatWidget({
      apiUrl: 'http://test', apiKey: 'key-1', greeting: 'Hi!',
      starterOptions: ['See pricing'],
    } as any);
    widget.mount();
    widget.toggle();
    const input = document.querySelector('textarea') as HTMLTextAreaElement;
    input.value = 'vest price?';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    widget.send();
    // Stream truncates; ladder 1.5s + 4s + 8s of 502s, then settles.
    await vi.advanceTimersByTimeAsync(1_500);
    await vi.advanceTimersByTimeAsync(4_000);
    await vi.advanceTimersByTimeAsync(8_000);
    await vi.advanceTimersByTimeAsync(0);

    const partial = widget.getMessages().find((m) => m.content === 'The vest is A$59');
    expect(partial?.streaming).toBeFalsy();
    const btn = document.querySelector('.cw-try-again') as HTMLButtonElement | null;
    expect(btn, 'partial failure must offer Try again').not.toBeNull();

    btn!.click();
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => {
      expect(widget!.getMessages().some((m) => m.content === 'The vest is A$59.95.')).toBe(true);
    });
    // Retry replaced the partial bubble; user turn not duplicated.
    expect(widget.getMessages().filter((m) => m.content === 'The vest is A$59')).toHaveLength(0);
    expect(widget.getMessages().filter((m) => m.role === 'user' && m.content === 'vest price?')).toHaveLength(1);
  });
});
