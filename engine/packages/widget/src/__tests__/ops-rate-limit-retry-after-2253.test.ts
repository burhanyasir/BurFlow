// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { streamChat } from '../stream-client';
import { ChatWidget } from '../chat-ui';
import { t } from '../i18n';

// Ops hunt 2253 (2026-12-28): generic chat rate limit (20/min/IP,
// 60s fixed window) is the last uncoded chat refusal. The server
// honestly sends Retry-After (up to 60s) but only as a header CORS
// does not expose, and the widget ladder never read it anyway: it
// retried at 1.5s/4s/8s — all inside the same window, three doomed
// POSTs — then settled on generic "temporarily unavailable" +
// Try again, inviting an immediate tap the server just said would
// fail for up to a minute. Server now codes the 429 RATE_LIMITED
// with retryAfterSeconds in the body (CHAT_BUSY precedent); the
// ladder honours the wait when it fits, settles honest rate-limit
// copy at once when it cannot, and an exhausted generic 429 reads
// rate-limited, not unavailable. Month-terminal quota/spend codes
// and CHAT_BUSY keep their existing handling.
const RATE_LIMITED_MESSAGE =
  "You're sending messages a bit too fast — please wait a moment and tap Try again.";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const rateLimited = (retryAfterSeconds?: number) => ({
  ok: false, status: 429, headers: { get: () => 'application/json' },
  json: async () => ({
    error: 'Rate limit exceeded. Please wait a moment before sending another message.',
    code: 'RATE_LIMITED',
    ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
  }),
});

describe('ops2253 rate-limit Retry-After honesty', () => {
  it('stream 429 with 47s wait: settles at once, one fetch, honest copy', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => rateLimited(47));
    global.fetch = fetchMock as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(onComplete).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith(RATE_LIMITED_MESSAGE);
  });

  it('stream 429 with 3s wait: ladder waits the server wait, then lands', async () => {
    vi.useFakeTimers();
    const urls: string[] = [];
    global.fetch = vi.fn(async (url: any) => {
      urls.push(String(url));
      if (String(url).endsWith('/api/chat/stream')) return rateLimited(3);
      return { ok: true, status: 200, headers: { get: () => 'application/json' },
        json: async () => ({ response: 'Vest is A$59.95.', turnId: 'turn-1' }) };
    }) as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    // Old ladder retried at 1.5s, inside the window: still one fetch.
    await vi.advanceTimersByTimeAsync(1_500);
    expect(urls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    await done;
    expect(urls).toHaveLength(2);
    expect(onComplete).toHaveBeenCalledWith('Vest is A$59.95.', 'turn-1');
    expect(onError).not.toHaveBeenCalled();
  });

  it('JSON fallback 429 with 40s wait: no further ladder, honest copy', async () => {
    vi.useFakeTimers();
    const urls: string[] = [];
    global.fetch = vi.fn(async (url: any) => {
      urls.push(String(url));
      if (String(url).endsWith('/api/chat/stream')) {
        return { ok: false, status: 502, headers: { get: () => 'application/json' },
          json: async () => ({ error: 'HTTP 502' }) };
      }
      return rateLimited(40);
    }) as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(urls).toHaveLength(2);
    expect(onError).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith(RATE_LIMITED_MESSAGE);
  });

  it('generic 429 without wait info exhausted: rate-limit copy, not unavailable', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(async () => ({
      ok: false, status: 429, headers: { get: () => 'application/json' },
      json: async () => ({ error: 'Too many requests. Please try again later.' }),
    }));
    global.fetch = fetchMock as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    await vi.advanceTimersByTimeAsync(60_000);
    await done;
    expect(onError).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith(RATE_LIMITED_MESSAGE);
  });
});

describe('ops2253 rate-limit copy in chat-ui', () => {
  it('rate-limited shows localized copy WITH Try again (temporary)', async () => {
    document.body.innerHTML = '';
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes('/api/chat/history')) return { ok: true, json: async () => ({ messages: [] }) };
      if (u.includes('/api/widget/config')) return { ok: true, json: async () => ({ companyName: 'BrandCo' }) };
      if (u.includes('/api/chat/stream')) return rateLimited(47);
      return rateLimited(47);
    }));
    const widget = new ChatWidget({
      apiUrl: 'http://test', apiKey: 'key-1', greeting: 'Hi!',
      starterOptions: ['See pricing'],
    } as any);
    try {
      widget.mount();
      widget.toggle();
      const input = document.querySelector('textarea') as HTMLTextAreaElement;
      input.value = 'vest price?';
      input.dispatchEvent(new Event('input', { bubbles: true }));
      widget.send();
      await vi.waitFor(() => {
        expect(widget.getMessages().some(
          (m) => m.content === RATE_LIMITED_MESSAGE,
        )).toBe(true);
      });
      expect(t('error.rate_limited' as any, 'en')).toBe(RATE_LIMITED_MESSAGE);
      expect(document.querySelector('.cw-try-again')).not.toBeNull();
    } finally {
      widget.destroy?.();
      document.body.innerHTML = '';
      document.head.querySelectorAll('style').forEach((s) => s.remove());
      document.documentElement.classList.remove('cw-widget-open');
    }
  });
});
