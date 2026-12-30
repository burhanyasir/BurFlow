// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  streamChat,
  CHAT_FALLBACK_RESPONSE,
  UNAVAILABLE_WARMING_UP_MESSAGE,
  UNAVAILABLE_TIMEOUT_MESSAGE,
  UNAVAILABLE_GENERIC_MESSAGE,
  RATE_LIMITED_MESSAGE,
  safeUnavailableCode,
  isUnavailableFallback,
} from '../stream-client';
import { t } from '../i18n';

// Wiring team 2026-12-30: slice B adds code/unavailableReason/traceId
// to the server's always-200 fallback, but the widget rendered that
// payload as a normal answer — generic English bubble, no Try
// again, no local fallback, no retry. Decline-last: an unavailable
// fallback must run the retry ladder first, then settle on
// reason-aware localized copy (raw/internal codes never shown).
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const jsonRes = (data: any) => ({
  ok: true, status: 200, headers: { get: () => 'application/json' },
  json: async () => data,
});
const fallbackJson = (code: string) => jsonRes({
  response: CHAT_FALLBACK_RESPONSE, isFallback: true,
  strategy: 'error_fallback', code, unavailableReason: code, traceId: 'tr-1',
});
const sseRes = (events: any[]) => {
  const body = events.map((e) => `data: ${JSON.stringify(e)}\n`).join('');
  let sent = false;
  return {
    ok: true, status: 200,
    headers: { get: () => 'text/event-stream' },
    body: {
      getReader: () => ({
        read: async () => {
          if (sent) return { done: true, value: undefined };
          sent = true;
          return { done: false, value: new TextEncoder().encode(body) };
        },
        releaseLock: () => {},
      }),
    },
  };
};
const run = () => {
  const onComplete = vi.fn(); const onError = vi.fn(); const onToken = vi.fn();
  const done = streamChat({
    apiUrl: 'https://example.test', tenantId: 't1', message: 'vest price?',
    onToken, onDone: vi.fn(), onComplete, onError,
  } as any);
  return { done, onComplete, onError, onToken };
};
const exhaustLadder = async () => {
  await vi.advanceTimersByTimeAsync(1_500);
  await vi.advanceTimersByTimeAsync(4_000);
  await vi.advanceTimersByTimeAsync(8_000);
};

describe('unavailable reason-code wiring (widget live path)', () => {
  it('safe code allowlist: internal reasons never pass through raw', () => {
    expect(safeUnavailableCode('warming_up')).toBe('warming_up');
    expect(safeUnavailableCode('rate_limited')).toBe('rate_limited');
    expect(safeUnavailableCode('provider-429')).toBe('temporarily_unavailable');
    expect(safeUnavailableCode('database')).toBe('temporarily_unavailable');
    expect(safeUnavailableCode(undefined)).toBe('temporarily_unavailable');
    expect(safeUnavailableCode('postgres://secret@host')).toBe('temporarily_unavailable');
  });

  it('grounded degraded answer (isFallback, real text, no code) is NOT suppressed', () => {
    expect(isUnavailableFallback({
      isFallback: true, response: 'The vest is A$59.95 with free shipping.',
    })).toBe(false);
    expect(isUnavailableFallback({
      isFallback: true, response: CHAT_FALLBACK_RESPONSE,
    })).toBe(true);
    expect(isUnavailableFallback({
      isFallback: true, response: 'anything', code: 'timeout',
    })).toBe(true);
    expect(isUnavailableFallback({ response: CHAT_FALLBACK_RESPONSE })).toBe(false);
  });

  it('SSE fallback then real JSON retry answer completes (decline-last)', async () => {
    vi.useFakeTimers();
    global.fetch = vi.fn(async (url: any) => String(url).endsWith('/api/chat/stream')
      ? sseRes([
          { type: 'token', content: CHAT_FALLBACK_RESPONSE },
          { type: 'complete', fullContent: CHAT_FALLBACK_RESPONSE, isFallback: true, code: 'warming_up', unavailableReason: 'warming_up', traceId: 'tr-1' },
          { type: 'done', finishReason: 'stop' },
        ])
      : jsonRes({ response: 'The vest is A$59.95.' })) as any;
    const { done, onComplete, onError } = run();
    await vi.advanceTimersByTimeAsync(1_500);
    await done;
    expect(onComplete).toHaveBeenCalledWith('The vest is A$59.95.', '');
    expect(onError).not.toHaveBeenCalled();
  });

  it('fallback on every attempt settles warming-up copy, never the generic bubble as an answer', async () => {
    vi.useFakeTimers();
    global.fetch = vi.fn(async (url: any) => String(url).endsWith('/api/chat/stream')
      ? sseRes([
          { type: 'token', content: CHAT_FALLBACK_RESPONSE },
          { type: 'complete', fullContent: CHAT_FALLBACK_RESPONSE, isFallback: true, code: 'warming_up' },
        ])
      : fallbackJson('warming_up')) as any;
    const { done, onComplete, onError } = run();
    await exhaustLadder();
    await done;
    expect(onComplete).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(UNAVAILABLE_WARMING_UP_MESSAGE);
    expect(UNAVAILABLE_WARMING_UP_MESSAGE).not.toContain('warming_up');
  });

  it('timeout and rate_limited codes settle their own honest copy', async () => {
    for (const [code, msg] of [
      ['timeout', UNAVAILABLE_TIMEOUT_MESSAGE],
      ['rate_limited', RATE_LIMITED_MESSAGE],
      ['database', UNAVAILABLE_GENERIC_MESSAGE], // internal code bucketed
    ] as const) {
      vi.useFakeTimers();
      global.fetch = vi.fn(async () => fallbackJson(code)) as any;
      const { done, onComplete, onError } = run();
      await exhaustLadder();
      await done;
      expect(onComplete).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledWith(msg);
      expect(msg).not.toContain(code === 'rate_limited' ? 'rate_limited' : code);
      vi.useRealTimers();
    }
  });

  it('reason copy resolves in i18n (en + fallback locales), distinct from generic', () => {
    expect(t('error.warming_up', 'en')).toContain('starting up');
    expect(t('error.timeout', 'en')).toContain('longer than usual');
    expect(t('error.warming_up', 'ur')).toBeTruthy();
    expect(t('error.warming_up', 'en')).not.toBe(t('error.unavailable', 'en'));
  });
});
