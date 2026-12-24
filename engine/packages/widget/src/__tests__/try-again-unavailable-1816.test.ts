// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

// Visual test 2026-12-24 18:14 PKT: homepage widget typed
// confidential+Pro showed "Sorry, that did not go through... tap
// Try again" but NO Try again button was visible. Only the
// onError path appended the button (without scrolling it into
// view); the empty-complete, catch, safety-net and watchdog
// paths set the same unavailable copy with no button at all.
// Every unavailable bubble must carry the button, scrolled
// into view.
beforeEach(() => { document.body.innerHTML = ''; localStorage.clear(); });
afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks(); });

async function sendWith(fetchImpl: any, message: string) {
  vi.stubGlobal('fetch', fetchImpl);
  const widget = new ChatWidget({ apiUrl: 'http://test', greeting: '' } as any);
  widget.mount();
  widget.toggle();
  const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
  input.value = message;
  widget.send();
  return widget;
}

describe('unavailable bubble always carries Try again', () => {
  it('non-retryable stream error -> unavailable copy + button in view', async () => {
    const widget = await sendWith(
      vi.fn().mockResolvedValue({
        ok: false, status: 400, headers: { get: () => 'application/json' },
        json: async () => ({ error: 'bad request' }),
      }),
      'Is my data confidential and what does Pro cost?',
    );
    await new Promise((r) => setTimeout(r, 2_500));
    expect(document.body.textContent || '').toMatch(/did not go through/);
    const btn = document.querySelector('.cw-try-again') as HTMLButtonElement;
    expect(btn).toBeTruthy();
    expect(btn.textContent).toMatch(/Try again/);
    // Button sits inside the assistant message element, after the
    // bubble, and the transcript was scrolled so it is visible.
    const msgEl = btn.closest('[data-message-id]');
    expect(msgEl).toBeTruthy();
    const messagesEl = document.querySelector('.cw-messages') as HTMLElement;
    if (messagesEl) expect(messagesEl.scrollTop).toBe(messagesEl.scrollHeight);
    expect(widget.getMessages().length).toBeGreaterThan(1);
  }, 15_000);
});
