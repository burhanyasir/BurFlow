// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

// Fast-track 2026-12-30 vs SiteGPT lead-form-gated handoff: email is
// optional — phone-only or message-only submits, empty errors.
let widget: ChatWidget | undefined;
let handoffBodies: any[] = [];

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  handoffBodies = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: any) => {
    if (String(url).includes('/api/widget/handoff')) {
      handoffBodies.push(JSON.parse(init.body));
      return { ok: true, json: async () => ({ success: true }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  }));
});
afterEach(() => {
  widget?.destroy?.(); widget = undefined;
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  vi.unstubAllGlobals();
});

async function openForm(sessionId: string) {
  widget = new ChatWidget({ apiUrl: 'http://test', sessionId, greeting: 'Hi!' });
  widget.mount(); widget.toggle();
  (widget as any).maybeShowHandoffForm({ explicit: true });
  await vi.waitFor(() => expect(document.querySelector('.cw-handoff-submit')).toBeTruthy());
}

describe('handoff no form blocking', () => {
  it('phone-only submits without email', async () => {
    await openForm('sess-phone-only');
    (document.querySelector('.cw-handoff-phone') as HTMLInputElement).value = '+92 300 1234567';
    (document.querySelector('.cw-handoff-submit') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(handoffBodies).toHaveLength(1));
    expect(handoffBodies[0].phone).toContain('300');
    expect(handoffBodies[0].visitorEmail).toBeUndefined();
  });
  it('completely empty form still errors and sends nothing', async () => {
    await openForm('sess-empty');
    (document.querySelector('.cw-handoff-submit') as HTMLButtonElement).click();
    await new Promise((r) => setTimeout(r, 50));
    expect(handoffBodies).toHaveLength(0);
    expect((document.querySelector('.cw-handoff-error') as HTMLElement).style.display).toBe('block');
  });
});
