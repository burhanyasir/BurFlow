// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/** fe0253 hunt (cross-tab reset): Restart in tab A mints a fresh
 *  session, writes cw_session_<tenant>, removes the old transcript
 *  and stores a lone welcome under the new session. Tab B's storage
 *  handler only merged additions to its OWN session's transcript and
 *  ignored the session-key change (and the removal, whose newValue
 *  is null), so B kept showing — and sending on — the conversation
 *  the visitor had just reset, and B's next save resurrected the
 *  deleted transcript under the old session key. A reset must adopt
 *  across tabs: old turns gone, exactly one welcome, sends ride the
 *  new session, nothing resurrects. Malformed / expired / foreign
 *  session writes and host-provided sessionIds must be left alone. */
const streamChatMock = vi.hoisted(() => vi.fn());
vi.mock('../stream-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../stream-client')>();
  return { ...actual, streamChat: streamChatMock };
});

import { ChatWidget } from '../chat-ui';

let widgets: ChatWidget[] = [];
type Snapshot = Record<string, string>;

beforeEach(() => {
  document.body.innerHTML = '';
  window.localStorage.clear();
  window.sessionStorage.clear();
  streamChatMock.mockReset();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const u = String(url);
    if (u.includes('/api/chat/history')) return { ok: true, json: async () => ({ messages: [] }) };
    if (u.includes('/api/widget/config')) return { ok: true, json: async () => ({ companyName: 'BrandCo' }) };
    return { ok: false, status: 404, json: async () => ({}) };
  }));
});

afterEach(() => {
  widgets.forEach((w) => w.destroy?.());
  widgets = [];
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  document.documentElement.classList.remove('cw-widget-open');
  vi.unstubAllGlobals();
});

/** Mount one tab's widget the way autoinit does: tenant known, the
 *  session identity restored from (and persisted to) localStorage. */
function mountTab(extra: Record<string, unknown> = {}) {
  const widget = new ChatWidget({
    apiUrl: 'http://test', tenantId: 'tenant-xtab', apiKey: 'key-1',
    greeting: 'Hi!', ...extra,
  } as any);
  widgets.push(widget);
  widget.mount();
  widget.toggle();
  const inputs = document.querySelectorAll('.cw-input');
  return { widget, input: inputs[inputs.length - 1] as HTMLTextAreaElement };
}

function snapshotStorage(): Snapshot {
  const snap: Snapshot = {};
  for (let i = 0; i < window.localStorage.length; i++) {
    const key = window.localStorage.key(i);
    if (key) snap[key] = window.localStorage.getItem(key) || '';
  }
  return snap;
}

function teardownTab() {
  widgets.forEach((w) => w.destroy?.());
  widgets = [];
  document.body.innerHTML = '';
  document.head.querySelectorAll('style').forEach((s) => s.remove());
  document.documentElement.classList.remove('cw-widget-open');
}

function restoreStorage(snap: Snapshot) {
  window.localStorage.clear();
  Object.entries(snap).forEach(([k, v]) => window.localStorage.setItem(k, v));
}

/** Deliver tab A's writes to tab B as the browser would: storage
 *  already reflects each write when its event fires, removals carry
 *  newValue null. Session key first — the order resetConversation
 *  writes in, and the hardest for welcome de-duplication. */
function deliverWrites(from: Snapshot, to: Snapshot) {
  const keys = [...new Set([...Object.keys(from), ...Object.keys(to)])]
    .filter((k) => from[k] !== to[k])
    .sort((a, b) => Number(b.startsWith('cw_session_')) - Number(a.startsWith('cw_session_')));
  for (const key of keys) {
    const newValue = key in to ? to[key] : null;
    if (newValue === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent('storage', {
      key, newValue, oldValue: from[key] ?? null,
    }));
  }
}

const contents = (w: ChatWidget) => w.getMessages().map((m) => m.content);
const storedSessionId = (snap: Snapshot) =>
  JSON.parse(snap['cw_session_tenant-xtab']).sessionId as string;

describe('fe0253 cross-tab reset sync', () => {
  it('reset in tab A clears tab B, rebinds its sends to the new session, and B cannot resurrect the old transcript', async () => {
    const sentSessionIds: string[] = [];
    streamChatMock.mockImplementation(async (opts: any) => {
      sentSessionIds.push(opts.sessionId);
      opts.onComplete(opts.message === 'thanks'
        ? 'You are welcome.' : 'The vest is A$59.95.', 't');
    });

    const tabA = mountTab();
    tabA.input.value = 'vest price?';
    tabA.widget.send();
    await vi.waitFor(() => expect(contents(tabA.widget)).toContain('The vest is A$59.95.'));
    const beforeReset = snapshotStorage();
    const oldSessionId = storedSessionId(beforeReset);

    tabA.widget.resetConversation();
    const afterReset = snapshotStorage();
    const newSessionId = storedSessionId(afterReset);
    expect(newSessionId).not.toBe(oldSessionId);
    expect(contents(tabA.widget)).toEqual(['Hi!']);

    // Tab B, opened before the reset, still shows the old turn.
    teardownTab();
    restoreStorage(beforeReset);
    const tabB = mountTab();
    expect(contents(tabB.widget)).toContain('vest price?');
    expect(contents(tabB.widget)).toContain('The vest is A$59.95.');

    deliverWrites(beforeReset, afterReset);
    expect(contents(tabB.widget), 'tab B must drop the reset conversation')
      .toEqual(['Hi!']);

    // B's next send rides the NEW session and its save must not
    // resurrect the deleted transcript under the old key.
    tabB.input.value = 'thanks';
    tabB.widget.send();
    await vi.waitFor(() => expect(contents(tabB.widget)).toContain('You are welcome.'));
    expect(sentSessionIds[sentSessionIds.length - 1]).toBe(newSessionId);
    expect(window.localStorage.getItem(`cw_msgs_${oldSessionId}`)).toBeNull();
    const storedNew = window.localStorage.getItem(`cw_msgs_${newSessionId}`) || '';
    expect(storedNew).not.toContain('vest price?');
    expect(storedNew.match(/Hi!/g)).toHaveLength(1);

    // A later reload sees only the fresh conversation.
    teardownTab();
    const reloaded = mountTab();
    expect(contents(reloaded.widget)).not.toContain('vest price?');
    expect(contents(reloaded.widget).filter((c) => c === 'Hi!')).toHaveLength(1);
  });

  it('reset arriving mid-stream in tab B drops the partial and its late settle cannot resurrect it', async () => {
    let streamOpts: any = null;
    streamChatMock.mockImplementation(async (opts: any) => {
      if (opts.message === 'vest price?') {
        opts.onComplete('The vest is A$59.95.', 't1');
        return;
      }
      streamOpts = opts;
      opts.onToken('Shipping is fr');
      // hangs: the turn is still streaming when the reset lands
    });

    const tabA = mountTab();
    tabA.input.value = 'vest price?';
    tabA.widget.send();
    await vi.waitFor(() => expect(contents(tabA.widget)).toContain('The vest is A$59.95.'));
    const beforeReset = snapshotStorage();
    tabA.widget.resetConversation();
    const afterReset = snapshotStorage();

    teardownTab();
    restoreStorage(beforeReset);
    const tabB = mountTab();
    tabB.input.value = 'shipping?';
    tabB.widget.send();
    await vi.waitFor(() => expect(contents(tabB.widget)).toContain('Shipping is fr'));

    deliverWrites(beforeReset, afterReset);
    expect(contents(tabB.widget)).toEqual(['Hi!']);

    // The abandoned stream settles late — into the void, not the
    // fresh conversation.
    streamOpts.onComplete('Shipping is free Australia-wide.', 't2');
    expect(contents(tabB.widget)).toEqual(['Hi!']);
  });

  it('malformed, expired and foreign-tenant session writes leave tab B untouched', async () => {
    streamChatMock.mockImplementation(async (opts: any) => {
      opts.onComplete('The vest is A$59.95.', 't1');
    });
    const tab = mountTab();
    tab.input.value = 'vest price?';
    tab.widget.send();
    await vi.waitFor(() => expect(contents(tab.widget)).toContain('The vest is A$59.95.'));
    const before = contents(tab.widget);
    const current = storedSessionId(snapshotStorage());

    const badWrites: Array<[string, string | null]> = [
      ['cw_session_tenant-xtab', 'not json'],
      ['cw_session_tenant-xtab', JSON.stringify({ sessionId: 'session_other', expiresAt: Date.now() - 1000 })],
      ['cw_session_tenant-xtab', JSON.stringify({ expiresAt: Date.now() + 60_000 })],
      ['cw_session_tenant-xtab', null],
      ['cw_session_someone-else', JSON.stringify({ sessionId: 'session_other', expiresAt: Date.now() + 60_000 })],
      // Same session re-written (legacy upgrade / expiry refresh): no-op.
      ['cw_session_tenant-xtab', JSON.stringify({ sessionId: current, expiresAt: Date.now() + 60_000 })],
    ];
    for (const [key, newValue] of badWrites) {
      window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
      expect(contents(tab.widget), `write ${key}=${newValue} must not reset the tab`)
        .toEqual(before);
    }
  });

  it('a host-provided sessionId is never rebound by another tab\u2019s session write', async () => {
    const sentSessionIds: string[] = [];
    streamChatMock.mockImplementation(async (opts: any) => {
      sentSessionIds.push(opts.sessionId);
      opts.onComplete('The vest is A$59.95.', 't1');
    });
    const tab = mountTab({ sessionId: 'host-session-1' });
    tab.input.value = 'vest price?';
    tab.widget.send();
    await vi.waitFor(() => expect(contents(tab.widget)).toContain('The vest is A$59.95.'));
    const before = contents(tab.widget);

    window.dispatchEvent(new StorageEvent('storage', {
      key: 'cw_session_tenant-xtab',
      newValue: JSON.stringify({ sessionId: 'session_other', expiresAt: Date.now() + 60_000 }),
    }));
    expect(contents(tab.widget)).toEqual(before);

    tab.input.value = 'again?';
    tab.widget.send();
    await vi.waitFor(() => expect(sentSessionIds).toHaveLength(2));
    expect(sentSessionIds[1]).toBe('host-session-1');
  });
});
