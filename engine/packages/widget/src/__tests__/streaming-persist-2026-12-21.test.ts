// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

// Returning-visitor state 2026-12-21: saveMessages filtered only
// empty content, so any save triggered mid-stream (operator message
// arriving, cross-tab storage sync, welcome refresh) persisted the
// PARTIAL streaming reply. A reload then restored the truncated
// text as if it were the finished answer.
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
  vi.unstubAllGlobals();
});

describe('streaming placeholder persistence', () => {
  it('a save triggered mid-stream does not persist the partial reply', async () => {
    const encoder = new TextEncoder();
    let controllerRef: ReadableStreamDefaultController | undefined;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('/api/chat/stream')) {
        return {
          ok: true,
          body: new ReadableStream({
            start(controller) {
              controllerRef = controller;
              controller.enqueue(encoder.encode(
                `data: ${JSON.stringify({ type: 'token', content: 'Partial ans' })}\n\n`,
              ));
              // Stream stays open: the reply is still streaming.
            },
          }),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }));
    widget = new ChatWidget({ apiUrl: 'http://test', sessionId: 'sess-partial', greeting: 'Hi!' });
    widget.mount();
    widget.toggle();
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    input.value = 'What is the price?';
    widget.send();
    await vi.waitFor(() => {
      expect(widget!.getMessages().some((m) => m.content === 'Partial ans')).toBe(true);
    });

    // Cross-tab sync arrives mid-stream and re-saves the union.
    const otherTab = JSON.stringify([
      { id: 'agent-1', role: 'assistant', content: 'Operator note', timestamp: Date.now(), sender: 'agent', sequenceNumber: 1 },
    ]);
    window.dispatchEvent(new StorageEvent('storage', { key: 'cw_msgs_sess-partial', newValue: otherTab }));

    const saved = JSON.parse(window.localStorage.getItem('cw_msgs_sess-partial') || '[]');
    expect(saved.some((m: any) => m.content === 'Partial ans')).toBe(false);
    expect(saved.some((m: any) => m.content === 'Operator note')).toBe(true);
    expect(saved.some((m: any) => m.content === 'What is the price?')).toBe(true);

    // The finished reply still persists once streaming completes.
    controllerRef!.enqueue(encoder.encode(
      `data: ${JSON.stringify({ type: 'complete', fullContent: 'Partial answer, complete.', turnId: 't1' })}\n\n`,
    ));
    controllerRef!.enqueue(encoder.encode('data: [DONE]\n\n'));
    controllerRef!.close();
    await vi.waitFor(() => {
      const after = JSON.parse(window.localStorage.getItem('cw_msgs_sess-partial') || '[]');
      expect(after.some((m: any) => m.content === 'Partial answer, complete.')).toBe(true);
    });
  });
});
