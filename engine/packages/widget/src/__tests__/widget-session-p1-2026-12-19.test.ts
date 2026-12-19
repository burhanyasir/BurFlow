// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

// Hunt 2026-12-19 session/memory P1-4 (operator duplicates on reload),
// P1-5 (cross-tab history wipe / double-send), P1-6 (lead form failure
// loses data, close = forever dismissed). Generic for every business type.
let widget: ChatWidget | undefined;
let fetchMock: any;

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

function baseFetch(extra?: (url: string, opts: any) => any) {
  return vi.fn(async (url: string, opts: any = {}) => {
    const u = String(url);
    const handled = extra?.(u, opts);
    if (handled) return handled;
    if (u.includes('/api/chat/history')) return { ok: true, json: async () => ({ messages: [] }) };
    if (u.includes('/api/chat/stream')) {
      return { ok: true, body: streamOf([{ type: 'complete', fullContent: 'Sure.', turnId: 't' }]) };
    }
    if (u.includes('/api/chat/events')) return { ok: false, status: 404, json: async () => ({}) };
    return { ok: false, status: 404, json: async () => ({}) };
  });
}

function mount(sessionId: string, extra: Record<string, unknown> = {}) {
  widget = new ChatWidget({ apiUrl: 'http://test', sessionId, greeting: 'Hi!', ...extra } as any);
  widget.mount();
  widget.toggle();
  return widget;
}

async function openWithForm(sessionId: string) {
  mount(sessionId, { tenantId: 'tenant-1', apiKey: 'key-1' });
  const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
  input.value = 'Can I book a demo?';
  widget!.send();
  await vi.waitFor(() => expect(document.querySelector('.cw-handoff-email')).toBeTruthy());
  return input;
}

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  fetchMock = baseFetch();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  widget?.destroy?.();
  widget = undefined;
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  vi.unstubAllGlobals();
});

describe('P1-4 operator message dedupe across reload', () => {
  it('restored operator seq/serverId: poll asks after=<seq> and does not duplicate', async () => {
    window.localStorage.setItem('cw_msgs_sess-op-1', JSON.stringify([
      { id: 'm1', role: 'user', content: 'hello?', timestamp: 1 },
      { id: 'm2', role: 'assistant', content: 'Operator here', timestamp: 2, sender: 'agent', sequenceNumber: 7, serverId: 'srv-7' },
    ]));
    const historyUrls: string[] = [];
    fetchMock = baseFetch((u) => {
      if (u.includes('/api/chat/history')) {
        historyUrls.push(u);
        // Server honouring after= would return nothing; even if it
        // returned the same row, the widget must dedupe it.
        return { ok: true, json: async () => ({ messages: [{ id: 'srv-7', content: 'Operator here', sequenceNumber: 7, createdAt: 'x' }] }) };
      }
      return undefined;
    });
    vi.stubGlobal('fetch', fetchMock);
    mount('sess-op-1', { apiKey: 'key-1' });
    await vi.waitFor(() => expect(historyUrls.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 30));
    expect(historyUrls[0]).toContain('after=7');
    const bubbles = Array.from(document.querySelectorAll('.cw-message-bubble'))
      .filter((b) => b.textContent?.includes('Operator here'));
    expect(bubbles).toHaveLength(1);
  });

  it('poll response with duplicate rows renders once and persists seq+serverId', async () => {
    fetchMock = baseFetch((u) => {
      if (u.includes('/api/chat/history')) {
        const row = { id: 'srv-5', content: 'Agent reply', sequenceNumber: 5, createdAt: 'x' };
        return { ok: true, json: async () => ({ messages: [row, { ...row }] }) };
      }
      return undefined;
    });
    vi.stubGlobal('fetch', fetchMock);
    mount('sess-op-2', { apiKey: 'key-1' });
    await vi.waitFor(() => {
      const bubbles = Array.from(document.querySelectorAll('.cw-message-bubble'))
        .filter((b) => b.textContent?.includes('Agent reply'));
      expect(bubbles).toHaveLength(1);
    });
    const stored = JSON.parse(window.localStorage.getItem('cw_msgs_sess-op-2') || '[]');
    const agent = stored.filter((m: any) => m.sender === 'agent');
    expect(agent).toHaveLength(1);
    expect(agent[0].sequenceNumber).toBe(5);
    expect(agent[0].serverId).toBe('srv-5');
  });

  it('legacy stored consecutive operator duplicates collapse on load', () => {
    window.localStorage.setItem('cw_msgs_sess-op-3', JSON.stringify([
      { id: 'm1', role: 'user', content: 'hi', timestamp: 1 },
      { id: 'm2', role: 'assistant', content: 'Operator here', timestamp: 2, sender: 'agent' },
      { id: 'm3', role: 'assistant', content: 'Operator here', timestamp: 3, sender: 'agent' },
    ]));
    mount('sess-op-3');
    const bubbles = Array.from(document.querySelectorAll('.cw-message-bubble'))
      .filter((b) => b.textContent?.includes('Operator here'));
    expect(bubbles).toHaveLength(1);
  });
});

describe('P1-5 cross-tab sync', () => {
  it('storage event from another tab merges new turns without wiping local ones', async () => {
    mount('sess-tab-1', { apiKey: 'key-1' });
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    input.value = 'vest price?';
    widget!.send();
    await vi.waitFor(() => expect(document.body.textContent).toContain('Sure.'));
    const mine = JSON.parse(window.localStorage.getItem('cw_msgs_sess-tab-1') || '[]');
    const otherTab = [...mine,
      { id: 'other-1', role: 'user', content: 'from other tab', timestamp: Date.now() + 1000 },
      { id: 'other-2', role: 'assistant', content: 'other tab answer', timestamp: Date.now() + 1001 }];
    window.localStorage.setItem('cw_msgs_sess-tab-1', JSON.stringify(otherTab));
    window.dispatchEvent(new window.StorageEvent('storage', {
      key: 'cw_msgs_sess-tab-1', newValue: JSON.stringify(otherTab),
    }));
    await vi.waitFor(() => expect(document.body.textContent).toContain('other tab answer'));
    expect(document.body.textContent).toContain('vest price?');
    // A later local save must keep the other tab's turns.
    input.value = 'aur 3 ka?';
    widget!.send();
    await vi.waitFor(() => {
      const stored = JSON.parse(window.localStorage.getItem('cw_msgs_sess-tab-1') || '[]');
      expect(stored.some((m: any) => m.id === 'other-2')).toBe(true);
      expect(stored.some((m: any) => m.content === 'aur 3 ka?')).toBe(true);
    });
  });

  it('stale tab save merges stored turns instead of overwriting them', async () => {
    mount('sess-tab-2', { apiKey: 'key-1' });
    // Another tab wrote a turn this tab has not seen (no storage event).
    window.localStorage.setItem('cw_msgs_sess-tab-2', JSON.stringify([
      { id: 'other-1', role: 'user', content: 'other tab question', timestamp: 10 },
      { id: 'other-2', role: 'assistant', content: 'other tab answer', timestamp: 11 },
    ]));
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    input.value = 'my question';
    widget!.send();
    await vi.waitFor(() => {
      const stored = JSON.parse(window.localStorage.getItem('cw_msgs_sess-tab-2') || '[]');
      expect(stored.some((m: any) => m.id === 'other-2')).toBe(true);
      expect(stored.some((m: any) => m.content === 'my question')).toBe(true);
    });
  });

  it('fresh send-lock from another tab blocks double-send and keeps typed text; expired lock does not', async () => {
    mount('sess-tab-3', { apiKey: 'key-1' });
    window.localStorage.setItem('cw_send_lock_sess-tab-3', JSON.stringify({
      owner: 'other-tab', expiresAt: Date.now() + 60_000,
    }));
    const input = document.querySelector('.cw-input') as HTMLTextAreaElement;
    input.value = 'book a demo';
    widget!.send();
    await new Promise((r) => setTimeout(r, 30));
    expect(fetchMock.mock.calls.some((c: any[]) => String(c[0]).includes('/api/chat/stream'))).toBe(false);
    expect(input.value).toBe('book a demo');

    window.localStorage.setItem('cw_send_lock_sess-tab-3', JSON.stringify({
      owner: 'other-tab', expiresAt: Date.now() - 1000,
    }));
    widget!.send();
    await vi.waitFor(() => expect(
      fetchMock.mock.calls.some((c: any[]) => String(c[0]).includes('/api/chat/stream')),
    ).toBe(true));
  });
});

describe('P1-6 lead form failure / close', () => {
  it('failed submit keeps form + typed data, shows error, retry succeeds with full auth headers', async () => {
    let attempts = 0;
    const handoffCalls: any[] = [];
    fetchMock = baseFetch((u, opts) => {
      if (u.includes('/api/widget/handoff')) {
        attempts += 1;
        handoffCalls.push(opts);
        return attempts === 1
          ? { ok: false, status: 500, json: async () => ({}) }
          : { ok: true, status: 200, json: async () => ({}) };
      }
      return undefined;
    });
    vi.stubGlobal('fetch', fetchMock);
    await openWithForm('sess-lead-1');
    (document.querySelector('.cw-handoff-email') as HTMLInputElement).value = 'ali@example.com';
    (document.querySelector('.cw-handoff-phone') as HTMLInputElement).value = '+61 400 000 000';
    (document.querySelector('.cw-handoff-message') as HTMLTextAreaElement).value = 'Saturday please';
    (document.querySelector('.cw-handoff-submit') as HTMLButtonElement).click();
    await vi.waitFor(() => {
      const err = document.querySelector('.cw-handoff-error') as HTMLElement;
      expect(err?.style.display).toBe('block');
      expect(err?.textContent?.trim().length).toBeGreaterThan(0);
    });
    expect((document.querySelector('.cw-handoff-email') as HTMLInputElement).value).toBe('ali@example.com');
    expect((document.querySelector('.cw-handoff-phone') as HTMLInputElement).value).toBe('+61 400 000 000');
    expect((document.querySelector('.cw-handoff-message') as HTMLTextAreaElement).value).toBe('Saturday please');
    (document.querySelector('.cw-handoff-submit') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(attempts).toBe(2));
    await vi.waitFor(() => expect(document.querySelector('.cw-handoff-email')).toBeFalsy());
    expect(JSON.parse(handoffCalls[1].body).visitorEmail).toBe('ali@example.com');
    expect(handoffCalls[0].headers['x-api-key']).toBe('key-1');
    expect(handoffCalls[0].headers['x-tenant-id']).toBe('tenant-1');
  });

  it('double-click submit sends only one handoff request', async () => {
    let release: (v: any) => void = () => {};
    const pending = new Promise((r) => { release = r; });
    let attempts = 0;
    fetchMock = baseFetch((u) => {
      if (u.includes('/api/widget/handoff')) { attempts += 1; return pending; }
      return undefined;
    });
    vi.stubGlobal('fetch', fetchMock);
    await openWithForm('sess-lead-2');
    (document.querySelector('.cw-handoff-email') as HTMLInputElement).value = 'ali@example.com';
    const btn = document.querySelector('.cw-handoff-submit') as HTMLButtonElement;
    btn.click(); btn.click();
    await new Promise((r) => setTimeout(r, 30));
    expect(attempts).toBe(1);
    release({ ok: true, status: 200, json: async () => ({}) });
  });

  it('close is not forever: explicit book-a-demo reopens with draft restored', async () => {
    const input = await openWithForm('sess-lead-3');
    (document.querySelector('.cw-handoff-email') as HTMLInputElement).value = 'ali@example.com';
    (document.querySelector('.cw-handoff-close') as HTMLButtonElement).click();
    expect((document.querySelector('.cw-handoff') as HTMLElement).style.display).toBe('none');
    input.value = 'Please book a demo for me';
    widget!.send();
    await vi.waitFor(() => expect(document.querySelector('.cw-handoff-email')).toBeTruthy());
    expect((document.querySelector('.cw-handoff-email') as HTMLInputElement).value).toBe('ali@example.com');
  });

  it('submitted lead is not re-asked on a later explicit request', async () => {
    fetchMock = baseFetch((u) => {
      if (u.includes('/api/widget/handoff')) return { ok: true, status: 200, json: async () => ({}) };
      return undefined;
    });
    vi.stubGlobal('fetch', fetchMock);
    const input = await openWithForm('sess-lead-4');
    (document.querySelector('.cw-handoff-email') as HTMLInputElement).value = 'ali@example.com';
    (document.querySelector('.cw-handoff-submit') as HTMLButtonElement).click();
    await vi.waitFor(() => expect(document.querySelector('.cw-handoff-email')).toBeFalsy());
    (document.querySelector('.cw-handoff-close') as HTMLButtonElement).click();
    input.value = 'book a demo again';
    widget!.send();
    await new Promise((r) => setTimeout(r, 60));
    expect(document.querySelector('.cw-handoff-email')).toBeFalsy();
  });
});
