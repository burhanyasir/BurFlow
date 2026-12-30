// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatWidget } from '../chat-ui';
import { t } from '../i18n';

// fe2253: activating "Try again" removed the failure bubble that
// contains the focused button, dropping keyboard/SR focus to <body>
// on the host page — the visitor's next Tab restarted from the top
// of the tenant page instead of the composer. Every sibling removal
// already captures focusInside first and refocuses the composer
// (stale chips at stream start/completion, action-panel clear,
// cross-tab tombstone, restart); the Try again click was the
// outlier, and it is the only recovery path after a failed turn.

let widget: ChatWidget | null = null;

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

function mountWithFailure(): { tryAgain: HTMLButtonElement; input: HTMLTextAreaElement } {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (String(url).includes('/api/chat/stream')) {
      return {
        ok: true,
        body: streamOf([{ type: 'complete', fullContent: 'The cooling vest is A$59.95.' }]),
      };
    }
    return {
      ok: false, status: 400, headers: { get: () => 'application/json' },
      json: async () => ({ error: 'bad request' }),
    };
  }));
  widget = new ChatWidget({
    apiUrl: 'http://test', companyName: 'Acme Pets', sessionId: 'sess-fe2253',
  } as any);
  widget.mount();
  widget.toggle();
  const w = widget as any;
  const msg = { id: 'm-fe2253', role: 'assistant', content: '', timestamp: Date.now() };
  w.renderMessage(msg);
  w.showUnavailable(msg, 'vest price?', t('error.unavailable', 'en'));
  const tryAgain = document.querySelector('.cw-try-again') as HTMLButtonElement;
  expect(tryAgain).not.toBeNull();
  return { tryAgain, input: document.querySelector('.cw-input') as HTMLTextAreaElement };
}

beforeEach(() => {
  document.body.innerHTML = '';
  document.head.innerHTML = '';
  sessionStorage.clear();
  localStorage.clear();
});

afterEach(() => {
  widget?.destroy();
  widget = null;
  vi.unstubAllGlobals();
});

describe('Try again keeps keyboard focus in the widget (fe2253)', () => {
  it('focused Try again lands focus on the composer, not <body>', () => {
    const { tryAgain, input } = mountWithFailure();
    tryAgain.focus();
    expect(document.activeElement).toBe(tryAgain);
    tryAgain.click();
    // The failure bubble is gone (retry replays the same turn)…
    expect(document.querySelector('.cw-try-again')).toBeNull();
    // …and focus must land on the composer, not drop to <body>.
    expect(document.activeElement).toBe(input);
  });

  it('guard: focus on the host page is never stolen by a retry', () => {
    const host = document.createElement('button');
    host.textContent = 'Checkout';
    document.body.appendChild(host);
    const { tryAgain } = mountWithFailure();
    host.focus();
    expect(document.activeElement).toBe(host);
    tryAgain.click();
    expect(document.querySelector('.cw-try-again')).toBeNull();
    expect(document.activeElement).toBe(host);
  });
});
