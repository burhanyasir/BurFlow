import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { sendWithRetry } from '../services/send-retry';
import {
  dispatchLeadNotifications, dispatchLeadAlerts,
} from '../services/lead-notifier';
import {
  getEmailService, setEmailProvider, withSendTimeout, EmailSendTimeoutError,
  ConsoleEmailProvider, type EmailPayload,
} from '../services/email';
import { runReminderDispatchForTenant } from '../services/reminder-dispatch';
import { MailerService, createResendTransport } from '@conversation-engine/saas-core';
import type { Lead, MailTransport, MailMessage } from '@conversation-engine/saas-core';

// Same safe-webhook seam as lead-notifier.test.ts: delegate to global
// fetch so payloads/statuses are assertable without DNS.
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

const flush = (ms = 60) => new Promise((r) => setTimeout(r, ms));

function makeLead(overrides: Partial<Lead> = {}): Lead {
  return {
    id: 'lead-1', tenantId: 'tenant-1', sessionId: 's1', conversationId: 'c1',
    email: 'jane@acme.com', phone: '555', name: 'Jane Doe', company: 'Acme',
    qualificationStatus: 'sales_qualified', leadScore: 85, buyingIntent: 'high',
    source: 'chat', metadata: {},
    createdAt: '2026-12-19T00:00:00.000Z', updatedAt: '2026-12-19T00:00:00.000Z',
    ...overrides,
  } as Lead;
}

describe('sendWithRetry (lead alert bounded retry)', () => {
  it('retries transient failures and delivers on a later attempt', async () => {
    let calls = 0;
    const ok = await sendWithRetry('slack', 'lead-1', async () => {
      calls += 1;
      if (calls < 3) throw Object.assign(new Error('Slack 503'), { status: 503 });
    }, { retryDelaysMs: [1, 1] });
    expect(ok).toBe(true);
    expect(calls).toBe(3);
  });

  it('terminal 4xx (revoked webhook) is not retried', async () => {
    let calls = 0;
    const ok = await sendWithRetry('slack', 'lead-1', async () => {
      calls += 1;
      throw Object.assign(new Error('Slack 404'), { status: 404 });
    }, { retryDelaysMs: [1, 1] });
    expect(ok).toBe(false);
    expect(calls).toBe(1);
  });

  it('SSRF-blocked target is terminal (retrying only probes the guard)', async () => {
    let calls = 0;
    const err = new Error('Local and private network addresses are not allowed');
    err.name = 'SsrfBlockedError';
    const ok = await sendWithRetry('custom_webhook', 'lead-1', async () => {
      calls += 1;
      throw err;
    }, { retryDelaysMs: [1, 1] });
    expect(ok).toBe(false);
    expect(calls).toBe(1);
  });

  it('429 is transient and retried; exhaustion resolves false, never throws', async () => {
    let calls = 0;
    const ok = await sendWithRetry('custom_webhook', 'lead-1', async () => {
      calls += 1;
      throw Object.assign(new Error('rate limited'), { status: 429 });
    }, { retryDelaysMs: [1, 1] });
    expect(ok).toBe(false);
    expect(calls).toBe(3);
  });
});

describe('lead alert dispatch retries instead of silent loss', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    setEmailProvider(new ConsoleEmailProvider());
  });

  it('Slack 500 then 200: alert still delivered', async () => {
    fetchMock
      .mockResolvedValueOnce({ ok: false, status: 500, text: async () => 'boom' })
      .mockResolvedValue({ ok: true, status: 200, text: async () => 'ok' });
    const n = dispatchLeadNotifications(
      { slackWebhookUrl: 'https://hooks.slack.com/x' }, makeLead(),
      { retryDelaysMs: [1, 1] });
    expect(n).toBe(1);
    await flush();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('email provider rejects once then accepts; same idempotency key on retry', async () => {
    const sent: EmailPayload[] = [];
    let calls = 0;
    setEmailProvider({
      async send(p: EmailPayload) {
        calls += 1;
        sent.push(p);
        return calls > 1;
      },
    });
    dispatchLeadNotifications(
      { notificationEmail: 'ops@acme.com' }, makeLead(), { retryDelaysMs: [1, 1] });
    await flush();
    expect(calls).toBe(2);
    expect(sent[0].idempotencyKey).toBeTruthy();
    expect(sent[1].idempotencyKey).toBe(sent[0].idempotencyKey);
  });

  it('MailerService path (dispatchLeadAlerts) retries a failed alert email', async () => {
    const delivered: MailMessage[] = [];
    let calls = 0;
    const transport: MailTransport = {
      async sendEmail(message: MailMessage) {
        calls += 1;
        if (calls === 1) throw new Error('Resend 503');
        delivered.push(message);
      },
    };
    const mailer = new MailerService({ transport, fromEmail: 'noreply@example.com' });
    const n = dispatchLeadAlerts(mailer, {
      config: { notificationEmail: 'ops@acme.com' },
      lead: makeLead(),
      retryDelaysMs: [1, 1],
    });
    expect(n).toBe(1);
    await flush();
    expect(calls).toBe(2);
    expect(delivered).toHaveLength(1);
    expect(delivered[0].idempotencyKey).toContain('lead-alert:lead-1:');
  });
});

describe('email send timeout + provider contract', () => {
  afterEach(() => setEmailProvider(new ConsoleEmailProvider()));

  it('withSendTimeout rejects a hung send', async () => {
    await expect(withSendTimeout(
      () => new Promise<boolean>(() => { /* never settles */ }), 20,
    )).rejects.toBeInstanceOf(EmailSendTimeoutError);
  });

  it('getEmailService resolves false (never throws) when the provider throws', async () => {
    setEmailProvider({ async send() { throw new Error('provider down'); } });
    await expect(getEmailService().send(
      { to: 'a@x.com', subject: 's', text: 't' })).resolves.toBe(false);
  });

  it('Resend transport forwards the idempotency key header', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true, status: 200, text: async () => '',
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const transport = createResendTransport({ apiKey: 'test-key' });
      await transport.sendEmail({
        to: 'ops@acme.com', subject: 's', html: '<p>x</p>',
        idempotencyKey: 'lead-alert:lead-1:ops@acme.com:t',
      });
      const headers = fetchMock.mock.calls[0][1].headers;
      expect(headers['Idempotency-Key']).toBe('lead-alert:lead-1:ops@acme.com:t');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

// ─── Reminder retry ─────────────────────────────────────────

const dueReminder = (over: any = {}) => ({
  id: 'b1:reminder:1440', bookingId: 'b1', offsetMinutes: 1440,
  dueLocal: '2026-12-19T10:00', dueAtUtc: '2026-12-19T10:00:00.000Z',
  timezone: 'Asia/Karachi', channel: 'email', recipient: 'ali@example.com',
  status: 'queued', delivery: 'not_sent', createdAt: '2026-12-18T10:00:00.000Z',
  ...over,
});
const booking = (over: any = {}) => ({
  id: 'b1', kind: 'appointment', status: 'confirmed', name: 'Ali',
  email: 'ali@example.com', date: '2026-12-20', time: '10:00',
  timezone: 'Asia/Karachi', reminders: [dueReminder()],
  ...over,
});
function fakeRepo(leads: any[]) {
  const store = new Map(leads.map((l) => [l.id, structuredClone(l)]));
  return {
    store,
    searchLeads: (tenantId: string) => {
      const found = [...store.values()].filter((l) => l.tenantId === tenantId);
      return { leads: structuredClone(found), total: found.length };
    },
    updateLead: (id: string, tenantId: string, updates: any) => {
      const lead = store.get(id);
      if (!lead || lead.tenantId !== tenantId) return null;
      if (updates.metadata !== undefined) lead.metadata = structuredClone(updates.metadata);
      return structuredClone(lead);
    },
  };
}
const leadWith = (metadata: any) => ({
  id: 'lead1', tenantId: 't1', email: 'ali@example.com', name: 'Ali', metadata,
});
const stored = (repo: any) => repo.store.get('lead1').metadata.bookingRequests[0].reminders[0];
const at = (iso: string) => () => new Date(iso);

describe('reminder dispatch: bounded retry inside grace', () => {
  it('transient failure re-queues, then delivers at nextAttemptAt with the same idempotency key', async () => {
    const repo = fakeRepo([leadWith({ consent: true, bookingRequests: [booking()] })]);
    const payloads: EmailPayload[] = [];
    let calls = 0;
    const send = async (p: EmailPayload) => {
      calls += 1;
      payloads.push(p);
      return calls > 1;
    };
    const r1 = await runReminderDispatchForTenant(
      { leadRepo: repo as any, emailConfigured: true, now: at('2026-12-19T10:30:00.000Z'), send }, 't1');
    expect(r1).toMatchObject({ sent: 0, failed: 0, retryScheduled: 1 });
    expect(stored(repo)).toMatchObject({ status: 'queued', attempts: 1 });

    // Inside backoff: no send even on a manual run.
    const r2 = await runReminderDispatchForTenant(
      { leadRepo: repo as any, emailConfigured: true, now: at('2026-12-19T10:40:00.000Z'), send }, 't1');
    expect(r2.sent).toBe(0);
    expect(calls).toBe(1);

    const r3 = await runReminderDispatchForTenant(
      { leadRepo: repo as any, emailConfigured: true, now: at('2026-12-19T10:46:00.000Z'), send }, 't1');
    expect(r3.sent).toBe(1);
    expect(stored(repo)).toMatchObject({ status: 'sent', delivery: 'sent', attempts: 2 });
    expect(payloads[0].idempotencyKey).toBe('reminder:b1:reminder:1440:2026-12-19T10:00:00.000Z');
    expect(payloads[1].idempotencyKey).toBe(payloads[0].idempotencyKey);
  });

  it('exhausted attempts end terminally failed (visible, not lost)', async () => {
    const repo = fakeRepo([leadWith({ consent: true, bookingRequests: [booking()] })]);
    const send = async () => false;
    for (const iso of ['2026-12-19T10:30:00.000Z', '2026-12-19T10:46:00.000Z']) {
      const r = await runReminderDispatchForTenant(
        { leadRepo: repo as any, emailConfigured: true, now: at(iso), send }, 't1');
      expect(r.retryScheduled).toBe(1);
    }
    const r3 = await runReminderDispatchForTenant(
      { leadRepo: repo as any, emailConfigured: true, now: at('2026-12-19T11:02:00.000Z'), send }, 't1');
    expect(r3).toMatchObject({ failed: 1, retryScheduled: 0 });
    expect(stored(repo)).toMatchObject({
      status: 'failed', delivery: 'failed', attempts: 3, lastError: 'provider_rejected',
    });
  });

  it('retry that would land after the slot is terminal, not queued zombie', async () => {
    // 1h reminder due 10:00, slot 11:00; failing at 10:50 leaves no
    // room for a +15m retry before the slot.
    const repo = fakeRepo([leadWith({
      consent: true,
      bookingRequests: [booking({
        reminders: [dueReminder({ id: 'b1:reminder:60', offsetMinutes: 60 })],
      })],
    })]);
    const r = await runReminderDispatchForTenant({
      leadRepo: repo as any, emailConfigured: true,
      now: at('2026-12-19T10:50:00.000Z'), send: async () => false,
    }, 't1');
    expect(r).toMatchObject({ failed: 1, retryScheduled: 0 });
    expect(stored(repo).status).toBe('failed');
  });

  it('hung provider send times out and re-queues instead of stalling the chain', async () => {
    const repo = fakeRepo([leadWith({ consent: true, bookingRequests: [booking()] })]);
    const r = await runReminderDispatchForTenant({
      leadRepo: repo as any, emailConfigured: true,
      now: at('2026-12-19T10:30:00.000Z'),
      send: () => new Promise<boolean>(() => { /* hung provider */ }),
      sendTimeoutMs: 20,
    }, 't1');
    expect(r).toMatchObject({ sent: 0, failed: 0, retryScheduled: 1 });
    expect(stored(repo)).toMatchObject({ status: 'queued', lastError: 'send_timeout' });
  });
});
