// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { streamChat } from '../stream-client';
import { ChatWidget } from '../chat-ui';

// Ops hunt 2053 (2026-12-28): owner kill-switch / domain allowlist
// refusals are coded terminal 403s (WIDGET_PAUSED,
// DOMAIN_NOT_ALLOWED, ALLOWLIST_NOT_CONFIGURED — saas-api
// middleware/auth evaluateOrigin + routes/widget widgetOriginGate).
// A fresh widget token cannot fix any of them, yet the ladder read
// 403 as "expired token": it burned a public-token mint (itself
// gated, so it fails too) and settled on generic "temporarily
// unavailable" + Try again — a retry that can never succeed.
// Surface honest terminal copy at once, one fetch, no mint.
// Plain 401/403 (no gate code) keeps the refresh ladder.
const GATE_MESSAGE =
  "This chat isn't available on this website right now. Please contact the business directly.";

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const gateErr = (code: string, error: string) => ({
  ok: false, status: 403, headers: { get: () => 'application/json' },
  json: async () => ({ error, code }),
});

describe('ops2053 widget gate terminal', () => {
  it.each([
    ['WIDGET_PAUSED', 'Widget is paused'],
    ['DOMAIN_NOT_ALLOWED', 'Domain not allowed'],
    ['ALLOWLIST_NOT_CONFIGURED', 'Domain not allowed'],
  ])('stream 403 %s: terminal, one fetch, no token mint, honest copy', async (code, error) => {
    const fetchMock = vi.fn(async () => gateErr(code, error));
    global.fetch = fetchMock as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    await streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(onComplete).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith(GATE_MESSAGE);
  });

  it('gate 403 on JSON fallback is also terminal (no refresh, no ladder)', async () => {
    vi.useFakeTimers();
    const urls: string[] = [];
    global.fetch = vi.fn(async (url: any) => {
      urls.push(String(url));
      if (String(url).endsWith('/api/chat/stream')) {
        return { ok: false, status: 502, headers: { get: () => 'application/json' },
          json: async () => ({ error: 'HTTP 502' }) };
      }
      return gateErr('WIDGET_PAUSED', 'Widget is paused');
    }) as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    await vi.advanceTimersByTimeAsync(1_500);
    await done;
    expect(urls).toHaveLength(2);
    expect(urls.some((u) => u.includes('public-token'))).toBe(false);
    expect(onError).toHaveBeenCalledWith(GATE_MESSAGE);
  });
});

describe('ops2053 gate copy in chat-ui (integrate-2053 fe+ops merge)', () => {
  it('gate refusal shows honest terminal copy with NO Try again', async () => {
    document.body.innerHTML = '';
    window.localStorage.clear();
    window.sessionStorage.clear();
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes('/api/chat/history')) return { ok: true, json: async () => ({ messages: [] }) };
      if (u.includes('/api/widget/config')) return { ok: true, json: async () => ({ companyName: 'BrandCo' }) };
      if (u.includes('/api/chat/stream')) return gateErr('WIDGET_PAUSED', 'Widget is paused');
      return { ok: false, status: 502, headers: { get: () => 'application/json' }, json: async () => ({ error: 'HTTP 502' }) };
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
        expect(widget.getMessages().some((m) => m.content === GATE_MESSAGE)).toBe(true);
      });
      // fe2053 made every failed turn offer Try again; terminal
      // gate copy must stay excluded — a retry can never succeed.
      expect(document.querySelector('.cw-try-again')).toBeNull();
    } finally {
      widget.destroy?.();
      document.body.innerHTML = '';
      document.head.querySelectorAll('style').forEach((s) => s.remove());
      document.documentElement.classList.remove('cw-widget-open');
    }
  });
});
