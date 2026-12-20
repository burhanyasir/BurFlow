// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { streamChat, CHAT_BUSY_MESSAGE, CHAT_BUSY_CODE } from '../stream-client';
import { t } from '../i18n';

// Load-fix 2026-12-20: server in-flight cap returns 503 CHAT_BUSY.
// The retry ladder must give the turn real chances to land, and if
// every attempt is busy the visitor gets honest busy copy (chat-ui
// maps CHAT_BUSY_MESSAGE -> t('error.busy')), not 'unavailable'.
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const jsonOk = (response: string) => ({
  ok: true, status: 200, headers: { get: () => 'application/json' },
  json: async () => ({ response }),
});
const busy = () => ({
  ok: false, status: 503, headers: { get: () => 'application/json' },
  json: async () => ({ error: CHAT_BUSY_MESSAGE, code: CHAT_BUSY_CODE, message: CHAT_BUSY_MESSAGE }),
});

describe('CHAT_BUSY handling', () => {
  it('busy stream then free slot on JSON retry completes normally', async () => {
    vi.useFakeTimers();
    global.fetch = vi.fn(async (url: any) =>
      String(url).endsWith('/api/chat/stream') ? busy() : jsonOk('The vest is A$59.95.')) as any;
    const onComplete = vi.fn(); const onError = vi.fn();
    const done = streamChat({
      apiUrl: 'https://example.test', tenantId: 't1', message: 'price?',
      onToken: vi.fn(), onDone: vi.fn(), onComplete, onError,
    } as any);
    await vi.advanceTimersByTimeAsync(1_500);
    await done;
    expect(onComplete).toHaveBeenCalledWith('The vest is A$59.95.', '');
    expect(onError).not.toHaveBeenCalled();
  });

  it('busy on every attempt settles with the busy message, not unavailable', async () => {
    vi.useFakeTimers();
    global.fetch = vi.fn(async () => busy()) as any;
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
    expect(onError).toHaveBeenCalledWith(CHAT_BUSY_MESSAGE);
  });

  it('error.busy copy resolves (en, with fallback for other locales)', () => {
    expect(t('error.busy', 'en')).toContain('lot of chats');
    expect(t('error.busy', 'es')).toBeTruthy();
    expect(t('error.busy', 'en')).not.toBe(t('error.unavailable', 'en'));
  });
});
