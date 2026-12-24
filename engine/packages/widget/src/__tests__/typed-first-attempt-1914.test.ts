// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { streamChat } from '../stream-client';
import { ChatWidget } from '../chat-ui';

// Visual retest 2026-12-24 19:12 PKT: homepage widget chip PASS first
// try, but all three typed questions showed unavailable on the first
// attempt and only answered after Try again. Typed turns run the slow
// LLM path; the stream client killed the attempt on a fixed 25s total
// timer even while the server was still working, and the fallback
// ladder gave up while the same idempotency key was still in flight
// server-side (429 CHAT_TURN_IN_PROGRESS), so the visitor had to tap
// Try again to collect an answer the server had already produced.
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); document.body.innerHTML = ''; });

const jsonOk = (response: string) => ({
  ok: true, status: 200, headers: { get: () => 'application/json' },
  json: async () => ({ response }),
});
const httpErrCode = (status: number, code: string) => ({
  ok: false, status, headers: { get: () => 'application/json' },
  json: async () => ({ error: code, code }),
});

describe('typed first attempt (brain157)', () => {
  it('CHAT_TURN_IN_PROGRESS: polls the same key until the turn lands', async () => {
    vi.useFakeTimers();
    let chatCalls = 0;
    global.fetch = vi.fn(async (url: any) => {
      if (String(url).endsWith('/api/chat/stream')) return httpErrCode(429, 'CHAT_TURN_IN_PROGRESS');
      chatCalls += 1;
      return chatCalls <= 4
        ? httpErrCode(429, 'CHAT_TURN_IN_PROGRESS')
        : jsonOk('Pro is $49/month and your data is not sold.');
    }) as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1',
      message: 'Is my data confidential and what does Pro cost?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    await vi.advanceTimersByTimeAsync(120_000);
    await done;
    expect(onComplete).toHaveBeenCalledWith('Pro is $49/month and your data is not sold.', '');
    expect(onError).not.toHaveBeenCalled();
  });

  it('slow stream with heartbeat pings is not killed at 25s total', async () => {
    vi.useFakeTimers();
    const enc = new TextEncoder();
    const chunks = [
      ': connected\n\n',
      ': ping\n\n',
      ': ping\n\n',
      'data: {"type":"token","content":"Pro is $49/month."}\n\n',
      'data: {"type":"complete","fullContent":"Pro is $49/month.","turnId":"t9"}\n\n',
      'data: [DONE]\n\n',
    ];
    let i = 0;
    let abortSignal: AbortSignal | undefined;
    const reader = {
      read: () => new Promise((resolve, reject) => {
        // One chunk every 10s: total ~60s, never idle for 25s.
        // A real fetch body rejects the pending read on abort.
        const timer = setTimeout(() => {
          if (i < chunks.length) resolve({ done: false, value: enc.encode(chunks[i++]) });
          else resolve({ done: true, value: undefined });
        }, 10_000);
        abortSignal?.addEventListener('abort', () => {
          clearTimeout(timer);
          reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
        }, { once: true });
      }),
      releaseLock: () => {},
    };
    global.fetch = vi.fn(async (url: any, opts: any) => {
      if (String(url).endsWith('/api/chat/stream')) {
        // Honour the abort signal like a real fetch would.
        return new Promise((resolve, reject) => {
          const sig = opts?.signal;
          abortSignal = sig;
          if (sig?.aborted) { reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); return; }
          sig?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
          resolve({
            ok: true, status: 200,
            headers: { get: () => 'text/event-stream' },
            body: { getReader: () => reader },
          });
        });
      }
      return jsonOk('fallback should not be needed');
    }) as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1',
      message: 'Why do you collect visitor data and how do you sell for me?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    await vi.advanceTimersByTimeAsync(90_000);
    await done;
    expect(onComplete).toHaveBeenCalledWith('Pro is $49/month.', 't9');
    expect(onError).not.toHaveBeenCalled();
  });

  it('Arabic answer wraps the price in a bidi isolate', async () => {
    const widget = new ChatWidget({ apiUrl: 'http://test', greeting: '', locale: 'ar' } as any);
    widget.mount();
    const html = (widget as any).renderMarkdown('سعر خطة Pro هو $49/month. هل تريد معرفة شيء آخر؟');
    expect(html).toContain('<bdi>$49/month</bdi>');
  });
});
