// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

// Live 2026-12-18 (WagBreeze screenshot): the follow-up form covered
// the widget with no close control and the chat input obscured.
let widget: ChatWidget | undefined;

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

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (String(url).includes('/api/chat/stream')) {
      return { ok: true, body: streamOf([{ type: 'complete', fullContent: 'Sure.', turnId: 't' }]) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  }));
});

afterEach(() => {
  widget?.destroy?.();
  widget = undefined;
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  vi.unstubAllGlobals();
});

async function openWithForm(sessionId: string) {
  widget = new ChatWidget({ apiUrl: 'http://test', sessionId, greeting: 'Hi!' });
  widget.mount();
  widget.toggle();
  const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
  input.value = 'Can I book a demo?';
  widget.send();
  await vi.waitFor(() => expect(document.querySelector('.cw-handoff-email')).toBeTruthy());
  return input;
}

describe('handoff form dismiss (2026-12-18)', () => {
  it('has a visible close X and continue-chatting dismiss; form sits above the input', async () => {
    const input = await openWithForm('sess-dismiss-1');
    const form = document.querySelector('.cw-handoff') as HTMLElement;
    const close = form.querySelector('.cw-handoff-close') as HTMLButtonElement;
    const dismiss = form.querySelector('.cw-handoff-dismiss') as HTMLButtonElement;
    expect(close).toBeTruthy();
    expect(close.getAttribute('aria-label')).toMatch(/close/i);
    expect(dismiss.textContent).toMatch(/continue chatting/i);
    // Input area comes after the form in the column, so it stays
    // reachable at the bottom; header close X still present.
    const container = document.querySelector('.cw-container') as HTMLElement;
    const kids = Array.from(container.children);
    expect(kids.indexOf(form)).toBeLessThan(kids.findIndex((k) => k.contains(input)));
    expect(document.querySelector('.cw-header')).toBeTruthy();
    const styles = Array.from(document.head.querySelectorAll('style')).map((s) => s.textContent).join('\n');
    expect(styles).toContain('max-height:min(38%,300px)');
    expect(styles).toContain('.cw-header { flex-shrink:0');
  });

  it('close X hides the form and returns focus; explicit re-ask reopens (P1-6, close is not forever)', async () => {
    const input = await openWithForm('sess-dismiss-2');
    (document.querySelector('.cw-handoff-close') as HTMLButtonElement).click();
    const form = document.querySelector('.cw-handoff') as HTMLElement;
    expect(form.style.display).toBe('none');
    expect(document.activeElement).toBe(input);
    // A non-intent message must not resurrect the form...
    input.value = 'what are your prices?';
    widget!.send();
    await new Promise((r) => setTimeout(r, 50));
    expect(document.querySelector('.cw-handoff-email')).toBeFalsy();
    expect(form.style.display).toBe('none');
    // ...but explicitly asking again reopens it (hunt P1-6: previously
    // close meant the form could never appear again in the session).
    input.value = 'Please book a demo for me';
    widget!.send();
    await vi.waitFor(() => expect(document.querySelector('.cw-handoff-email')).toBeTruthy());
  });

  it('continue-chatting dismiss suppresses auto re-open across instances; explicit ask reopens', async () => {
    await openWithForm('sess-dismiss-3');
    (document.querySelector('.cw-handoff-dismiss') as HTMLButtonElement).click();
    widget?.destroy?.();
    document.body.innerHTML = '';
    document.head.querySelectorAll('style').forEach((s) => s.remove());
    widget = new ChatWidget({ apiUrl: 'http://test', sessionId: 'sess-dismiss-3', greeting: 'Hi!' });
    widget.mount();
    widget.toggle();
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    input.value = 'what are your prices?';
    widget.send();
    await new Promise((r) => setTimeout(r, 50));
    expect(document.querySelector('.cw-handoff-email')).toBeFalsy();
    input.value = 'Can I book a demo?';
    widget.send();
    await vi.waitFor(() => expect(document.querySelector('.cw-handoff-email')).toBeTruthy());
  });
});
