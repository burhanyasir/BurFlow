// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/** fe0153 hunt (cross-tab staleness): fe0053 made the failure bubble +
 *  Try again restore in a second tab, but a removal never syncs.
 *  Tab A clicks Try again: the failure bubble is removed locally and
 *  dropped from the stored transcript, yet handleStorageSync only
 *  ADDS unknown messages — tab B keeps the cut-off partial and its
 *  stale Try again next to the completed answer, can replay the
 *  already-answered turn, and B's next saveMessages merge resurrects
 *  the removed bubble into storage for every later reload.
 *  Removals must sync across tabs and never resurrect; ordinary
 *  cross-tab additions and malformed/foreign storage writes must
 *  leave the transcript untouched. */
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

/** Mount one tab's widget; returns it plus its own composer element. */
function mountTab(sessionId: string) {
  const widget = new ChatWidget({
    apiUrl: 'http://test', sessionId, apiKey: 'key-1', greeting: 'Hi!',
  } as any);
  widgets.push(widget);
  widget.mount();
  widget.toggle();
  const inputs = document.querySelectorAll('.cw-input');
  return { widget, input: inputs[inputs.length - 1] as HTMLTextAreaElement };
}

/** Deliver, as the browser would to OTHER tabs, a storage event for
 *  every transcript key the acting tab has written. */
function snapshotStorage(): Snapshot {
  const snap: Snapshot = {};
  for (let i = 0; i < window.localStorage.length; i++) {
    const key = window.localStorage.key(i);
    if (key) snap[key] = window.localStorage.getItem(key) || '';
  }
  return snap;
}

/** One widget per page by design, so tabs are simulated by storage
 *  snapshots: act in tab A, capture its writes, remount tab B from
 *  the earlier snapshot, then apply A's writes + storage events
 *  exactly as the browser delivers them to other tabs. */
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

function deliverWrites(from: Snapshot, to: Snapshot) {
  Object.entries(to).forEach(([key, newValue]) => {
    if (!key.startsWith('cw_msgs') || from[key] === newValue) return;
    window.localStorage.setItem(key, newValue);
    window.dispatchEvent(new StorageEvent('storage', { key, newValue }));
  });
}

const contents = (w: ChatWidget) => w.getMessages().map((m) => m.content);

describe('fe0153 cross-tab retry removal sync', () => {
  it('retry in tab A removes the stale failure bubble + Try again in tab B, and B cannot resurrect it', async () => {
    let calls = 0;
    streamChatMock.mockImplementation(async (opts: any) => {
      calls += 1;
      if (calls === 1) { opts.onToken('The vest is A$59'); return; } // truncated
      if (calls === 2) { opts.onComplete('The vest is A$59.95 with free shipping.', 't2'); return; }
      opts.onComplete('You are welcome.', 't3');
    });

    const tabA = mountTab('sess-xtab-retry');
    tabA.input.value = 'vest price?';
    tabA.widget.send();
    await vi.waitFor(() => expect(document.querySelectorAll('.cw-try-again')).toHaveLength(1));
    const beforeRetry = snapshotStorage();

    // Tab A retries and the turn completes; capture its writes.
    (document.querySelectorAll('.cw-try-again')[0] as HTMLButtonElement).click();
    await vi.waitFor(() => expect(contents(tabA.widget))
      .toContain('The vest is A$59.95 with free shipping.'));
    expect(contents(tabA.widget)).not.toContain('The vest is A$59');
    const afterRetry = snapshotStorage();

    // Tab B, opened before the retry, restores the failure bubble.
    teardownTab();
    restoreStorage(beforeRetry);
    const tabB = mountTab('sess-xtab-retry');
    expect(contents(tabB.widget)).toContain('The vest is A$59');
    expect(document.querySelectorAll('.cw-try-again')).toHaveLength(1);

    // The browser delivers A's storage writes to B.
    deliverWrites(beforeRetry, afterRetry);
    expect(contents(tabB.widget), 'tab B must drop the removed partial')
      .not.toContain('The vest is A$59');
    expect(contents(tabB.widget).filter(
      (c) => c === 'The vest is A$59.95 with free shipping.')).toHaveLength(1);
    expect(contents(tabB.widget).filter((c) => c === 'vest price?')).toHaveLength(1);
    expect(document.querySelectorAll('.cw-try-again'),
      'no stale Try again may survive next to the completed answer').toHaveLength(0);

    // Tab B's next save must not resurrect the removed bubble.
    tabB.input.value = 'thanks';
    tabB.widget.send();
    await vi.waitFor(() => expect(contents(tabB.widget)).toContain('You are welcome.'));
    const stored = window.localStorage.getItem('cw_msgs_sess-xtab-retry') || '';
    expect(stored).not.toContain('The vest is A$59"');

    // A later reload sees the completed turn only.
    teardownTab();
    const reloaded = mountTab('sess-xtab-retry');
    expect(contents(reloaded.widget)).not.toContain('The vest is A$59');
    expect(contents(reloaded.widget)).toContain('The vest is A$59.95 with free shipping.');
    expect(document.querySelectorAll('.cw-try-again')).toHaveLength(0);
  });

  it('ordinary cross-tab turn still syncs into the other tab exactly once', async () => {
    streamChatMock.mockImplementation(async (opts: any) => {
      opts.onComplete('The vest is A$59.95.', 't1');
    });
    const tabB0 = mountTab('sess-xtab-add');
    expect(contents(tabB0.widget)).toContain('Hi!');
    const beforeTurn = snapshotStorage();
    teardownTab();
    restoreStorage(beforeTurn);
    const tabA = mountTab('sess-xtab-add');
    tabA.input.value = 'vest price?';
    tabA.widget.send();
    await vi.waitFor(() => expect(contents(tabA.widget)).toContain('The vest is A$59.95.'));
    const afterTurn = snapshotStorage();
    teardownTab();
    restoreStorage(beforeTurn);
    const tabB = mountTab('sess-xtab-add');
    deliverWrites(beforeTurn, afterTurn);
    expect(contents(tabB.widget).filter((c) => c === 'vest price?')).toHaveLength(1);
    expect(contents(tabB.widget).filter((c) => c === 'The vest is A$59.95.')).toHaveLength(1);
    expect(document.querySelectorAll('.cw-try-again')).toHaveLength(0);
  });

  it('malformed and foreign-session storage writes leave the transcript untouched', async () => {
    streamChatMock.mockImplementation(async (opts: any) => {
      opts.onComplete('The vest is A$59.95.', 't1');
    });
    const tab = mountTab('sess-xtab-guard');
    tab.input.value = 'vest price?';
    tab.widget.send();
    await vi.waitFor(() => expect(contents(tab.widget)).toContain('The vest is A$59.95.'));
    const before = contents(tab.widget);

    window.dispatchEvent(new StorageEvent('storage', {
      key: 'cw_msgs_sess-xtab-guard', newValue: 'not json',
    }));
    window.dispatchEvent(new StorageEvent('storage', {
      key: 'cw_msgs_some-other-session',
      newValue: JSON.stringify([{ id: 'x1', role: 'assistant', content: 'foreign', timestamp: 1 }]),
    }));
    expect(contents(tab.widget)).toEqual(before);
  });
});
