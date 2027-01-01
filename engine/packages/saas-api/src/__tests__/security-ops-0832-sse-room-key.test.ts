import { describe, it, expect } from 'vitest';
import { takeoverEvents, type TakeoverEvent } from '../services/takeover-events';
import { isValidSessionId } from '../middleware/validate';

/**
 * secops0832 — SSE room-join key class (Team 6/7, synthetic only).
 *
 * The visitor takeover stream subscribes to an in-process room keyed
 * by (tenantId, sessionId). sessionId is visitor-supplied and
 * SESSION_ID_RE explicitly allows ':' in it. The room key joined the
 * pair with ':' too, so the pair boundary was ambiguous:
 *   (tenant 'tenant-a',      session 'sess:1')
 *   (tenant 'tenant-a:sess', session '1')
 * produced the SAME room key — a subscriber of one pair received the
 * other pair's OPERATOR_MESSAGE payloads. Today's tenant ids
 * (UUID / tenant-<hex> / demo slugs) contain no ':', so no live
 * exploit path was proven; this is the latent cross-tenant footgun
 * class (cf. secops0432). Sibling code in agent-chat.ts
 * (pendingReleaseKey, agent stream key) already joins with '\n' for
 * exactly this reason — a character neither tenant ids nor valid
 * session ids can contain.
 */
describe('secops0832 takeover SSE room key tenant isolation', () => {
  function collect(tenantId: string, sessionId: string) {
    const received: TakeoverEvent[] = [];
    const unsubscribe = takeoverEvents.subscribe(tenantId, sessionId, (e) => received.push(e));
    return { received, unsubscribe };
  }

  it('session ids may contain a colon (the delimiter the old key used)', () => {
    expect(isValidSessionId('sess:1')).toBe(true);
  });

  it('colon-shifted (tenant, session) pairs do not share a room', () => {
    const a = collect('tenant-a', 'sess:1');
    const b = collect('tenant-a:sess', '1');
    try {
      takeoverEvents.emit({
        type: 'OPERATOR_MESSAGE',
        tenantId: 'tenant-a:sess',
        sessionId: '1',
        conversationId: 'conv-b',
        payload: { content: 'for tenant B only' },
      });
      expect(b.received).toHaveLength(1);
      expect(a.received).toHaveLength(0);

      takeoverEvents.emit({
        type: 'OPERATOR_MESSAGE',
        tenantId: 'tenant-a',
        sessionId: 'sess:1',
        conversationId: 'conv-a',
        payload: { content: 'for tenant A only' },
      });
      expect(a.received).toHaveLength(1);
      expect(b.received).toHaveLength(1);
    } finally {
      a.unsubscribe();
      b.unsubscribe();
    }
  });

  it('same session id under different tenants stays isolated (guard)', () => {
    const a = collect('tenant-a', 'shared-session');
    const b = collect('tenant-b', 'shared-session');
    try {
      takeoverEvents.emit({
        type: 'TAKEOVER_STARTED',
        tenantId: 'tenant-b',
        sessionId: 'shared-session',
        conversationId: 'conv-b',
      });
      expect(b.received).toHaveLength(1);
      expect(a.received).toHaveLength(0);
    } finally {
      a.unsubscribe();
      b.unsubscribe();
    }
  });

  it('a colon session id still receives its own tenant events (guard)', () => {
    const a = collect('tenant-a', 'sess:1:2');
    try {
      takeoverEvents.emit({
        type: 'TAKEOVER_ENDED',
        tenantId: 'tenant-a',
        sessionId: 'sess:1:2',
        conversationId: 'conv-a',
      });
      expect(a.received).toHaveLength(1);
      expect(a.received[0].conversationId).toBe('conv-a');
    } finally {
      a.unsubscribe();
    }
  });

  it('unsubscribe removes only that listener (guard)', () => {
    const a = collect('tenant-a', 'sess-x');
    const b = collect('tenant-a', 'sess-x');
    a.unsubscribe();
    try {
      takeoverEvents.emit({
        type: 'TAKEOVER_STARTED',
        tenantId: 'tenant-a',
        sessionId: 'sess-x',
        conversationId: 'conv-a',
      });
      expect(a.received).toHaveLength(0);
      expect(b.received).toHaveLength(1);
    } finally {
      b.unsubscribe();
    }
  });
});
