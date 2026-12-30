// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

// Slice B 2026-12-30 — duplicate greeting after the answer.
// Every tab/session that opened before adopting the stored transcript
// minted its own welcome bubble under a fresh id; merge-before-write
// and cross-tab sync deduped by id only, so both greetings persisted
// and history restore replayed the greeting after the answer.
// Fix class: welcome flag persisted + greeting dedupe on parse,
// save-merge and storage sync; legacy transcripts heal by exact
// greeting-text repeat.
let widget: ChatWidget | undefined;

function mountTenant(tenantId: string) {
  widget = new ChatWidget({ apiUrl: 'http://test', tenantId, greeting: 'Hi! How can I help?' } as any);
  widget.mount();
  return widget;
}

function seedSession(sessionId: string, messages: unknown[]) {
  window.localStorage.setItem('cw_session_tenant-x', JSON.stringify({
    sessionId, expiresAt: Date.now() + 12 * 60 * 60 * 1000,
  }));
  window.localStorage.setItem(`cw_msgs_${sessionId}`, JSON.stringify(messages));
}

const GREETING = 'Hi! How can I help?';

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })));
});

afterEach(() => {
  widget?.destroy?.();
  widget = undefined;
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  vi.unstubAllGlobals();
});

describe('greeting dedupe on history restore', () => {
  it('legacy transcript with greeting repeated after the answer restores one greeting', () => {
    const t = Date.now() - 60_000;
    seedSession('sess-1', [
      { id: 'g1', role: 'assistant', content: GREETING, timestamp: t },
      { id: 'u1', role: 'user', content: 'vest price?', timestamp: t + 1 },
      { id: 'a1', role: 'assistant', content: 'A$59.95.', timestamp: t + 2 },
      { id: 'g2', role: 'assistant', content: GREETING, timestamp: t + 3 },
    ]);
    const w = mountTenant('tenant-x');
    w.toggle();
    const contents = w.getMessages().map((m) => m.content);
    expect(contents).toEqual([GREETING, 'vest price?', 'A$59.95.']);
  });

  it('welcome-flagged duplicate with changed greeting copy is dropped', () => {
    const t = Date.now() - 60_000;
    seedSession('sess-1', [
      { id: 'g1', role: 'assistant', content: GREETING, timestamp: t, welcome: true },
      { id: 'u1', role: 'user', content: 'vest price?', timestamp: t + 1 },
      { id: 'a1', role: 'assistant', content: 'A$59.95.', timestamp: t + 2 },
      { id: 'g2', role: 'assistant', content: 'Welcome to WagBreeze!', timestamp: t + 3, welcome: true },
    ]);
    const w = mountTenant('tenant-x');
    w.toggle();
    expect(w.getMessages().map((m) => m.content)).toEqual([GREETING, 'vest price?', 'A$59.95.']);
  });

  it('guard: a real answer that is not the greeting survives, greeting kept once', () => {
    const t = Date.now() - 60_000;
    seedSession('sess-1', [
      { id: 'g1', role: 'assistant', content: GREETING, timestamp: t, welcome: true },
      { id: 'u1', role: 'user', content: 'hi', timestamp: t + 1 },
      { id: 'a1', role: 'assistant', content: 'Hi! The vest is A$59.95.', timestamp: t + 2 },
    ]);
    const w = mountTenant('tenant-x');
    w.toggle();
    expect(w.getMessages()).toHaveLength(3);
    expect((w as any).welcomeMessageId).toBe('g1');
  });

  it('cross-tab sync never appends a second greeting after the answer', () => {
    const t = Date.now() - 60_000;
    seedSession('sess-1', [
      { id: 'g1', role: 'assistant', content: GREETING, timestamp: t, welcome: true },
      { id: 'u1', role: 'user', content: 'vest price?', timestamp: t + 1 },
      { id: 'a1', role: 'assistant', content: 'A$59.95.', timestamp: t + 2 },
    ]);
    const w = mountTenant('tenant-x');
    w.toggle();
    const incoming = JSON.stringify([
      { id: 'g1', role: 'assistant', content: GREETING, timestamp: t, welcome: true },
      { id: 'u1', role: 'user', content: 'vest price?', timestamp: t + 1 },
      { id: 'a1', role: 'assistant', content: 'A$59.95.', timestamp: t + 2 },
      { id: 'g-other-tab', role: 'assistant', content: GREETING, timestamp: t + 3, welcome: true },
    ]);
    window.dispatchEvent(new StorageEvent('storage', {
      key: 'cw_msgs_sess-1', newValue: incoming,
    }));
    expect(w.getMessages().map((m) => m.content)).toEqual([GREETING, 'vest price?', 'A$59.95.']);
  });
});

describe('greeting dedupe returning visitor / restart (fasttrack)', () => {
  it('legacy leading greeting + newer flagged greeting with changed copy restores one', () => {
    const t = Date.now() - 60_000;
    seedSession('sess-1', [
      { id: 'g-old', role: 'assistant', content: 'Welcome to WagBreeze!', timestamp: t },
      { id: 'u1', role: 'user', content: 'vest price?', timestamp: t + 1 },
      { id: 'a1', role: 'assistant', content: 'A$59.95.', timestamp: t + 2 },
      { id: 'g-new', role: 'assistant', content: GREETING, timestamp: t + 3, welcome: true },
    ]);
    const w = mountTenant('tenant-x');
    w.toggle();
    expect(w.getMessages().map((m) => m.content)).toEqual(['Welcome to WagBreeze!', 'vest price?', 'A$59.95.']);
  });

  it('restart greeting appended after an answer with no earlier greeting is dropped', () => {
    const t = Date.now() - 60_000;
    seedSession('sess-1', [
      { id: 'u1', role: 'user', content: 'vest price?', timestamp: t },
      { id: 'a1', role: 'assistant', content: 'A$59.95.', timestamp: t + 1 },
      { id: 'g-restart', role: 'assistant', content: GREETING, timestamp: t + 2, welcome: true },
    ]);
    const w = mountTenant('tenant-x');
    w.toggle();
    expect(w.getMessages().map((m) => m.content)).toEqual(['vest price?', 'A$59.95.']);
  });
});
