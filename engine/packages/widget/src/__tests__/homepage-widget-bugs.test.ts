// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

// Homepage widget bugs reported 2026-12-17: empty assistant bubble on
// "Can I book a demo?" (+ blank bubbles recurring in restored history),
// ecommerce placeholders on the SaaS tenant, no starter chips, clipped
// timestamps, lead form collapsing the message pane.
let widget: ChatWidget | undefined;

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
});

afterEach(() => {
  widget?.destroy?.();
  widget = undefined;
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  vi.unstubAllGlobals();
});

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

describe('homepage widget bugs 2026-12-17', () => {
  it('SaaS tenant gets SaaS placeholders even with store-flavoured starters', () => {
    widget = new ChatWidget({
      apiUrl: 'http://test',
      greeting: 'Ask about orders, delivery and returns',
      starterOptions: ['How fast is delivery?', 'What is your return policy?'],
      businessProfile: { businessType: 'ecommerce', industry: 'SaaS' } as any,
    });
    widget.mount();
    widget.toggle();
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    expect(input.placeholder).toContain('pricing or plans');
    expect(input.placeholder).not.toContain('delivery');
  });

  it('booking turn reply is visible and persisted (no empty bubble in history)', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('/api/chat/stream')) {
        return {
          ok: true,
          body: streamOf([
            { type: 'token', content: 'Happy to help you book a demo. What is your name?' },
            { type: 'complete', fullContent: 'Happy to help you book a demo. What is your name?', turnId: 't1' },
          ]),
        };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }));
    widget = new ChatWidget({ apiUrl: 'http://test', sessionId: 'sess-book', greeting: 'Hi!' });
    widget.mount();
    widget.toggle();
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    input.value = 'Can I book a demo?';
    widget.send();
    await vi.waitFor(() => {
      expect(widget!.getMessages().some((m) => m.content.includes('book a demo. What is your name'))).toBe(true);
    });
    const saved = JSON.parse(window.localStorage.getItem('cw_msgs_sess-book') || '[]');
    expect(saved.length).toBeGreaterThan(0);
    expect(saved.every((m: any) => m.content.trim().length > 0)).toBe(true);
    expect(saved.some((m: any) => m.content.includes('What is your name'))).toBe(true);
  });

  it('silent stream settle still fills the assistant bubble', async () => {
    // Fetch rejects with AbortError: stream-client returns without
    // onComplete/onError — the bubble must not stay empty.
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('/api/chat/stream')) {
        const err: any = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }));
    widget = new ChatWidget({ apiUrl: 'http://test', sessionId: 'sess-abort', greeting: 'Hi!' });
    widget.mount();
    widget.toggle();
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    input.value = 'Can I book a demo?';
    widget.send();
    await vi.waitFor(() => {
      const msgs = widget!.getMessages();
      expect(msgs[msgs.length - 1].content.trim().length).toBeGreaterThan(0);
    });
  });

  it('restored history drops legacy empty bubbles and shows starter chips', () => {
    window.localStorage.setItem('cw_msgs_sess-legacy', JSON.stringify([
      { id: '1', role: 'assistant', content: 'Welcome!', timestamp: Date.now() },
      { id: '2', role: 'assistant', content: '', timestamp: Date.now() },
    ]));
    widget = new ChatWidget({
      apiUrl: 'http://test', sessionId: 'sess-legacy', greeting: 'Welcome!',
      starterOptions: ['See pricing', 'Book a demo'],
    });
    widget.mount();
    widget.toggle();
    expect(widget.getMessages().every((m) => m.content.trim().length > 0)).toBe(true);
    const chips = Array.from(document.querySelectorAll('.cw-chip')).map((el) => el.textContent);
    expect(chips).toContain('See pricing');
  });

  it('user timestamp sits below the bubble and handoff form is height-capped', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (String(url).includes('/api/chat/stream')) {
        return { ok: true, body: streamOf([{ type: 'complete', fullContent: 'Sure.', turnId: 't' }]) };
      }
      return { ok: false, status: 404, json: async () => ({}) };
    }));
    widget = new ChatWidget({ apiUrl: 'http://test', sessionId: 'sess-ts', greeting: 'Hi!' });
    widget.mount();
    widget.toggle();
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    input.value = 'Can I book a demo?';
    widget.send();
    await vi.waitFor(() => expect(document.querySelector('.cw-handoff')).toBeTruthy());
    const userRow = document.querySelector('.cw-message-user') as HTMLElement;
    expect(userRow.style.flexDirection).toBe('column');
    expect(userRow.querySelector('.cw-msg-time')).toBeTruthy();
    const styles = Array.from(document.head.querySelectorAll('style')).map((s) => s.textContent).join('\n');
    expect(styles).toContain('.cw-handoff { flex-shrink:1');
    expect(styles).toContain('max-height:min(38%,300px)');
  });
  it('placeholders are vertical-aware across tenants (pet store / clinic / SaaS)', () => {
    const cases = [
      { profile: { businessType: 'ecommerce', industry: 'pet supplies' }, want: /product|delivery|return|stock/i, forbid: /demo|pricing or plans/i },
      { profile: { businessType: 'clinic', industry: 'healthcare' }, want: /services|appointment|hours|insurance/i, forbid: /delivery|return policy|demo/i },
      { profile: { businessType: 'ecommerce', industry: 'SaaS' }, want: /pricing or plans/i, forbid: /delivery|return policy/i },
    ];
    for (const c of cases) {
      document.body.innerHTML = '';
      window.localStorage.clear();
      widget = new ChatWidget({ apiUrl: 'http://test', greeting: 'Hi!', businessProfile: c.profile as any });
      widget.mount();
      widget.toggle();
      const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
      expect(input.placeholder).toMatch(c.want);
      expect(input.placeholder).not.toMatch(c.forbid);
      widget.destroy?.();
      widget = undefined;
    }
  });
});
