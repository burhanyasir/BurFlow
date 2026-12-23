import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { stripConsentInternals, enqueueWebhookEvent } from '../services/webhook-dispatcher';

/**
 * Security27: the visitor session id is a bearer credential inside the
 * tenant (security26: whoever holds it can read operator messages,
 * subscribe to takeover events and continue the conversation incl.
 * booking draft contact details). Security26 stopped it reaching logs,
 * but it still left the building: lead.captured/lead.qualified webhook
 * payloads carried sessionId verbatim to tenant-configured receivers
 * (CRM/Zapier-style endpoints), and the human-handoff alert email body
 * embedded `[Session: <id>]` in the conversation summary. Anyone with
 * access to the receiving system or a forwarded alert could mint a
 * widget token from the public slug and impersonate the visitor.
 */
describe('security27 — bearer session id never leaves in outbound payloads', () => {
  it('stripConsentInternals removes sessionId/session_id recursively, keeps lead fields', () => {
    const out: any = stripConsentInternals({
      id: 'lead-1',
      sessionId: 'session_secret-bearer',
      conversationId: 'conv-1',
      email: 'visitor@example.com',
      metadata: { session_id: 'session_secret-bearer', message: 'hi', booking: { sessionId: 'x', date: '2026-12-24' } },
      history: [{ sessionId: 'y', note: 'keep' }],
    });
    const body = JSON.stringify(out);
    expect(body).not.toContain('session_secret-bearer');
    expect(out.sessionId).toBeUndefined();
    expect(out.metadata.session_id).toBeUndefined();
    expect(out.metadata.booking.sessionId).toBeUndefined();
    expect(out.history[0].sessionId).toBeUndefined();
    // Legitimate integration fields survive.
    expect(out.id).toBe('lead-1');
    expect(out.conversationId).toBe('conv-1');
    expect(out.email).toBe('visitor@example.com');
    expect(out.metadata.message).toBe('hi');
    expect(out.metadata.booking.date).toBe('2026-12-24');
    expect(out.history[0].note).toBe('keep');
  });

  it('enqueued webhook delivery body carries no session id', () => {
    const bodies: string[] = [];
    const webhookRepo: any = {
      listByTenant: () => [{ id: 'wh-1', isActive: true, events: ['lead.captured'] }],
    };
    const deliveryRepo: any = {
      create: (_id: string, _tenant: string, _event: string, body: string) => { bodies.push(body); },
    };
    const n = enqueueWebhookEvent(webhookRepo, deliveryRepo, 'tenant-1', 'lead.captured', {
      event: 'lead.captured',
      data: { id: 'lead-1', sessionId: 'session_secret-bearer', email: 'visitor@example.com' },
    });
    expect(n).toBe(1);
    expect(bodies[0]).not.toContain('session_secret-bearer');
    expect(bodies[0]).toContain('visitor@example.com');
  });

  it('human-handoff alert summary does not embed the session id', () => {
    const src = readFileSync(join(__dirname, '..', 'routes', 'support.ts'), 'utf8');
    expect(src).not.toContain('[Session: ${sessionId}]');
  });
});
