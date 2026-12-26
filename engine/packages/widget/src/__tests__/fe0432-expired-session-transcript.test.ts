// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ChatWidget } from '../chat-ui';

// Team4 04:32 2026-12-26 — persisted-conversation privacy.
// restoreSessionId expires the tenant session after 24h and mints a new
// sessionId, but the expired session's transcript (cw_msgs_<oldId>) was
// never removed: resetConversation cleans its orphan (P2-8 partial), the
// expiry path did not. Every return visit after expiry left another full
// transcript in localStorage forever (visitor questions, names/phones
// typed in chat) with no UI able to reach or delete it.
// Fix class: expiry/invalid session removes its transcript, and a sweep
// removes cw_msgs_* transcripts whose newest message is older than the
// 24h session lifetime (pre-fix orphans), while fresh transcripts —
// including another tenant's active one on the same origin — survive.
let widget: ChatWidget | undefined;
const HOUR = 60 * 60 * 1000;

function mountTenant(tenantId: string) {
  widget = new ChatWidget({ apiUrl: 'http://test', tenantId, greeting: 'Hi!' } as any);
  widget.mount();
  widget.toggle();
  return widget;
}

function msgs(ts: number, text = 'my phone is 0400 000 000') {
  return JSON.stringify([
    { id: 'm1', role: 'user', content: text, timestamp: ts },
    { id: 'm2', role: 'assistant', content: 'Noted.', timestamp: ts + 1 },
  ]);
}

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

describe('fe0432 expired-session transcript cleanup', () => {
  it('expired tenant session: new session minted AND old transcript removed', () => {
    window.localStorage.setItem('cw_session_tenant-x', JSON.stringify({
      sessionId: 'old-sess', expiresAt: Date.now() - HOUR,
    }));
    window.localStorage.setItem('cw_msgs_old-sess', msgs(Date.now() - 25 * HOUR));
    const w = mountTenant('tenant-x');
    expect((w as any).config.sessionId).not.toBe('old-sess');
    expect(window.localStorage.getItem('cw_msgs_old-sess')).toBeNull();
  });

  it('stored session without expiry: treated as ended, transcript removed', () => {
    window.localStorage.setItem('cw_session_tenant-x', JSON.stringify({ sessionId: 'noexpiry-sess' }));
    window.localStorage.setItem('cw_msgs_noexpiry-sess', msgs(Date.now() - HOUR));
    const w = mountTenant('tenant-x');
    expect((w as any).config.sessionId).not.toBe('noexpiry-sess');
    expect(window.localStorage.getItem('cw_msgs_noexpiry-sess')).toBeNull();
  });

  it('sweep removes pre-fix stale orphans, keeps fresh + live transcripts', () => {
    window.localStorage.setItem('cw_session_tenant-x', JSON.stringify({
      sessionId: 'live-sess', expiresAt: Date.now() + 12 * HOUR,
    }));
    window.localStorage.setItem('cw_msgs_live-sess', msgs(Date.now() - HOUR, 'live question'));
    window.localStorage.setItem('cw_msgs_orphan-old', msgs(Date.now() - 72 * HOUR, 'ancient orphan'));
    window.localStorage.setItem('cw_msgs_other-tenant-fresh', msgs(Date.now() - HOUR, 'other tenant active'));
    mountTenant('tenant-x');
    expect(window.localStorage.getItem('cw_msgs_orphan-old')).toBeNull();
    expect(window.localStorage.getItem('cw_msgs_other-tenant-fresh')).toBeTruthy();
    expect(window.localStorage.getItem('cw_msgs_live-sess')).toBeTruthy();
  });

  it('guard: valid unexpired session still restores its conversation', () => {
    window.localStorage.setItem('cw_session_tenant-x', JSON.stringify({
      sessionId: 'live-sess', expiresAt: Date.now() + 12 * HOUR,
    }));
    window.localStorage.setItem('cw_msgs_live-sess', msgs(Date.now() - HOUR, 'vest price kitni hai?'));
    const w = mountTenant('tenant-x');
    expect((w as any).config.sessionId).toBe('live-sess');
    expect(document.body.textContent).toContain('vest price kitni hai?');
  });
});
