import { describe, it, expect, vi, afterEach } from 'vitest';
import { MailerService } from '@conversation-engine/saas-core';
import { createLeadCapturedNotifier } from '../services/lead-notifier';

// Latency 2026-12-25 08:32 (Team 3): lead-turn residual sync class.
// Prod wiring passes notifyLeadCaptured, so chat.ts's
// getNotificationConfig branch is dead in prod — the real chain is
// inside notifyLeadCaptured (index.ts): widgetConfigRepo.get ->
// tenantRepo.findById -> teamMemberRepo.findByTenant ->
// userRepo.findById, four sequential sync-bridge (Atomics.wait) ops
// executed inside the visitor's lead/booking turn before the reply.
// A stalled op (3.5s watchdog + respawn init + retry in one block)
// freezes the event loop — same class as the 9009ms lag at 07:53.
// With the async pool present these reads must go through it and the
// notifier must return without waiting; sync fallback (no pool) and
// recipient/settings semantics must stay identical.

// Slack/custom webhook go through the SSRF-guarded poster; delegate to
// global fetch so the settings-parity test can assert the URL.
vi.mock('../services/safe-webhook', () => ({
  postWebhookJson: async (url: string, payload: unknown) => {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    return { ok: res.ok, status: res.status, bodyText: await res.text() };
  },
}));

const lead: any = {
  id: 'lead-0832', tenantId: 'tenant-0832', sessionId: 's-0832',
  conversationId: 'c-0832', email: 'jane@acme.com', name: 'Jane Doe',
  qualificationStatus: 'sales_qualified', leadScore: 90,
  buyingIntent: 'high', source: 'chat', metadata: {},
  createdAt: '2026-12-25T00:00:00.000Z', updatedAt: '2026-12-25T00:00:00.000Z',
};

function fakeMailer() {
  const sent: any[] = [];
  const transport: any = {
    configured: true,
    sendEmail: async (m: any) => { sent.push(m); },
  };
  const mailer = new MailerService({ transport, fromEmail: 'alerts@burflow.example' } as any);
  return { mailer, sent };
}

const tick = (ms = 30) => new Promise(r => setTimeout(r, ms));

afterEach(() => { vi.unstubAllGlobals(); });

describe('async lead-captured notifier (latency-0832)', () => {
  it('async pool: sync repos untouched, returns before reads resolve, alert still dispatched', async () => {
    const { mailer, sent } = fakeMailer();
    const boom = (n: string) => () => { throw new Error(`sync ${n} must not run when asyncDb present`); };
    let release!: (v: any) => void;
    const gate = new Promise<any>(r => { release = r; });
    const notify = createLeadCapturedNotifier({
      mailer,
      asyncDb: { dialect: 'postgres' } as any,
      widgetConfigRepo: {
        get: boom('widgetConfig.get'),
        getAsync: async () => gate,
      } as any,
      tenantRepo: {
        findById: boom('tenant.findById'),
        findByIdAsync: async () => ({
          id: 'tenant-0832', name: 'Acme', ownerId: 'owner-0832',
          notificationEmail: 'tenant-ops@acme.com', settings: {},
        }),
      } as any,
      teamMemberRepo: {
        findByTenant: boom('team.findByTenant'),
        findByTenantAsync: async () => [{ email: 'team@acme.com', role: 'admin' }],
      } as any,
      userRepo: {
        findById: boom('user.findById'),
        findByIdAsync: async () => ({ id: 'owner-0832', email: 'owner@acme.com' }),
      } as any,
    });

    notify(lead, { message: 'demo please' });
    // Returned immediately: the visitor turn is not held by the reads.
    await tick(10);
    expect(sent.length).toBe(0);

    release({ notificationEmail: 'ops@acme.com', notifyThreshold: 'all' });
    await tick(50);
    expect(sent.length).toBe(1);
    expect(sent[0].to).toEqual(['ops@acme.com']);
  });

  it('async pool: settings parity — emailLeadAlerts=false suppresses email, slack falls back to tenant settings', async () => {
    const { mailer, sent } = fakeMailer();
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, text: async () => 'ok' });
    vi.stubGlobal('fetch', fetchMock);
    const notify = createLeadCapturedNotifier({
      mailer,
      asyncDb: { dialect: 'postgres' } as any,
      widgetConfigRepo: { getAsync: async () => ({ notificationEmail: 'ops@acme.com' }) } as any,
      tenantRepo: {
        findByIdAsync: async () => ({
          id: 'tenant-0832', name: 'Acme', ownerId: null,
          settings: { emailLeadAlerts: false, slackWebhookUrl: 'https://hooks.slack.com/from-settings' },
        }),
      } as any,
      teamMemberRepo: { findByTenantAsync: async () => [] } as any,
      userRepo: { findByIdAsync: async () => null } as any,
    });
    notify(lead, { message: 'hi' });
    await tick(60);
    expect(sent.length).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain('hooks.slack.com/from-settings');
  });

  it('async pool failure: no throw into the turn, no alert, no unhandled rejection', async () => {
    const { mailer, sent } = fakeMailer();
    const notify = createLeadCapturedNotifier({
      mailer,
      asyncDb: { dialect: 'postgres' } as any,
      widgetConfigRepo: { getAsync: async () => { throw new Error('pool down'); } } as any,
      tenantRepo: { findByIdAsync: async () => null } as any,
      teamMemberRepo: { findByTenantAsync: async () => [] } as any,
      userRepo: { findByIdAsync: async () => null } as any,
    });
    expect(() => notify(lead, { message: 'hi' })).not.toThrow();
    await tick(50);
    expect(sent.length).toBe(0);
  });

  it('sync fallback (no pool): exact old behaviour, dispatched from sync reads', async () => {
    const { mailer, sent } = fakeMailer();
    const calls: string[] = [];
    const notify = createLeadCapturedNotifier({
      mailer,
      asyncDb: null,
      widgetConfigRepo: { get: () => { calls.push('widget'); return { notificationEmail: 'ops@acme.com' }; } } as any,
      tenantRepo: {
        findById: () => { calls.push('tenant'); return { id: 'tenant-0832', name: 'Acme', ownerId: 'owner-0832', settings: {} }; },
      } as any,
      teamMemberRepo: { findByTenant: () => { calls.push('team'); return []; } } as any,
      userRepo: { findById: () => { calls.push('user'); return { id: 'owner-0832', email: 'owner@acme.com' }; } } as any,
    });
    notify(lead, { message: 'hi' });
    // Sync path completes its reads in the same tick, as before.
    expect(calls).toEqual(['widget', 'tenant', 'team', 'user']);
    await tick(50);
    expect(sent.length).toBe(1);
    expect(sent[0].to).toEqual(['ops@acme.com']);
  });
});
