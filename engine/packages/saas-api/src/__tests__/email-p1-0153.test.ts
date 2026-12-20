import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  HandoffRequestRepository, LeadRepository, MailerService, Lead,
} from '@conversation-engine/saas-core';
import {
  ConsoleEmailProvider, firstValidEmail, isCustomerDeliverableSender,
  resolveReplyTo, setEmailProvider, EmailPayload,
} from '../services/email';
import { buildReminderEmail, buildVisitorNotification } from '../services/booking-lifecycle';
import { bookingFollowupCopy, planFollowups, DEFAULT_AUTOPILOT_CONFIG } from '../services/copilot-autopilot';
import {
  dispatchLeadAlerts, dispatchLeadNotifications, sendEmailNotification,
} from '../services/lead-notifier';
import { requestHandoff } from '../services/handoff-request';

const flush = () => new Promise((r) => setTimeout(r, 30));

function makeLead(overrides: Partial<Lead> = {}): Lead {
  return {
    id: 'lead-1', tenantId: 'tenant-1', sessionId: 'session-1',
    conversationId: 'conv-1', email: 'jane@acme.com', phone: '555-123-4567',
    name: 'Jane Doe', company: 'Acme Corp',
    qualificationStatus: 'marketing_qualified', leadScore: 45,
    buyingIntent: 'medium', source: 'chat', metadata: {},
    createdAt: '2026-08-08T00:00:00.000Z', updatedAt: '2026-08-08T00:00:00.000Z',
    ...overrides,
  } as Lead;
}

describe('email P1 — reply-to resolution + sender deliverability', () => {
  const saved = process.env.EMAIL_REPLY_TO;
  afterEach(() => {
    if (saved === undefined) delete process.env.EMAIL_REPLY_TO;
    else process.env.EMAIL_REPLY_TO = saved;
  });

  it('firstValidEmail takes the first valid address from lists, drops junk/injection', () => {
    expect(firstValidEmail('bad, ops@acme.com, sales@acme.com')).toBe('ops@acme.com');
    expect(firstValidEmail('a@b.com\r\nBcc: x@y.com')).toBeUndefined();
    expect(firstValidEmail('', null, undefined)).toBeUndefined();
    expect(firstValidEmail(['nope', 'team@acme.com'])).toBe('team@acme.com');
  });

  it('resolveReplyTo prefers tenant candidate, falls back to EMAIL_REPLY_TO env', () => {
    delete process.env.EMAIL_REPLY_TO;
    expect(resolveReplyTo('ops@acme.com')).toBe('ops@acme.com');
    expect(resolveReplyTo(undefined)).toBeUndefined();
    process.env.EMAIL_REPLY_TO = 'support@burflow.example';
    expect(resolveReplyTo(undefined)).toBe('support@burflow.example');
    expect(resolveReplyTo('ops@acme.com')).toBe('ops@acme.com');
  });

  it('resend.dev / unset / malformed sender is not customer-deliverable', () => {
    expect(isCustomerDeliverableSender('BurFlow <onboarding@resend.dev>')).toBe(false);
    expect(isCustomerDeliverableSender('')).toBe(false);
    expect(isCustomerDeliverableSender(undefined)).toBe(false);
    expect(isCustomerDeliverableSender('not-an-address')).toBe(false);
    expect(isCustomerDeliverableSender('BurFlow <hello@burflow.example>')).toBe(true);
    expect(isCustomerDeliverableSender('hello@burflow.example')).toBe(true);
  });
});

describe('email P1 — visitor templates only invite replies that land somewhere', () => {
  const saved = process.env.EMAIL_REPLY_TO;
  beforeEach(() => { delete process.env.EMAIL_REPLY_TO; });
  afterEach(() => {
    if (saved === undefined) delete process.env.EMAIL_REPLY_TO;
    else process.env.EMAIL_REPLY_TO = saved;
  });

  const booking = {
    id: 'b1', kind: 'appointment', status: 'confirmed', name: 'Jane',
    email: 'jane@acme.com', date: '2026-12-24', time: '10:00', timezone: 'Australia/Sydney',
  };

  it('with tenant Reply-To: header set and reply wording kept', () => {
    const payload = buildVisitorNotification(booking, 'Acme Clinic', { replyTo: 'ops@acme.com' });
    expect(payload?.replyTo).toBe('ops@acme.com');
    expect(payload?.text).toContain('reply to this email');
    const reminder = buildReminderEmail(booking, 'Acme Clinic', { replyTo: 'ops@acme.com' });
    expect(reminder?.replyTo).toBe('ops@acme.com');
    expect(reminder?.text).toContain('Reply to this email');
  });

  it('without any reply path: no reply instruction, no replyTo', () => {
    for (const status of ['confirmed', 'declined', 'cancelled']) {
      const payload = buildVisitorNotification({ ...booking, status }, 'Acme Clinic');
      expect(payload?.replyTo).toBeUndefined();
      expect(payload?.text.toLowerCase()).not.toContain('reply');
    }
    const reminder = buildReminderEmail(booking, 'Acme Clinic');
    expect(reminder?.replyTo).toBeUndefined();
    expect(reminder?.text.toLowerCase()).not.toContain('reply');
  });

  it('follow-up draft never promises reply-STOP opt-out by email', () => {
    const lead = makeLead({
      qualificationStatus: 'sales_qualified', leadScore: 90,
      metadata: { consent: true, consentScope: 'booking_and_followup' } as any,
      updatedAt: '2026-08-01T00:00:00.000Z',
    });
    const plan = planFollowups(
      [{ lead, conversation: null, messages: [] }],
      DEFAULT_AUTOPILOT_CONFIG.followup,
      new Date('2026-08-08T00:00:00.000Z'),
    );
    expect(plan.due.length).toBeGreaterThan(0);
    expect(plan.due[0].draft).not.toContain('reply STOP and we will close');
    expect(plan.due[0].draft).toContain('STOP in the chat');
    for (const kind of ['demo', 'appointment', 'table', 'viewing', 'counselling', null]) {
      expect(bookingFollowupCopy(kind).line).not.toMatch(/^.*Reply (here|with)/);
    }
  });
});

describe('email P1 — one stack: no silent console success', () => {
  it('MailerService.fromEnv honours SENDGRID_API_KEY fallback like auth mail', () => {
    const mailer = MailerService.fromEnv({ SENDGRID_API_KEY: 're_legacy' } as any);
    expect(mailer.isConfigured).toBe(true);
    const resend = MailerService.fromEnv({ RESEND_API_KEY: 're_key' } as any);
    expect(resend.isConfigured).toBe(true);
    const consoleMailer = MailerService.fromEnv({} as any);
    expect(consoleMailer.isConfigured).toBe(false);
  });

  it('dispatchLeadAlerts does not count console-mailer email as dispatched', async () => {
    const consoleMailer = MailerService.fromEnv({} as any);
    const dispatched = dispatchLeadAlerts(consoleMailer, {
      config: { notificationEmail: 'ops@acme.com', notifyThreshold: 'all' },
      lead: makeLead(),
    });
    await flush();
    expect(dispatched).toBe(0);
  });

  it('dispatchLeadNotifications does not count console-provider email as dispatched', async () => {
    setEmailProvider(new ConsoleEmailProvider());
    const dispatched = dispatchLeadNotifications(
      { notificationEmail: 'ops@acme.com' }, makeLead());
    await flush();
    expect(dispatched).toBe(0);
  });

  it('lead alert email Reply-To is the visitor address', async () => {
    const sent: EmailPayload[] = [];
    setEmailProvider({ async send(p: EmailPayload) { sent.push(p); return true; } });
    await sendEmailNotification('ops@acme.com', makeLead());
    expect(sent).toHaveLength(1);
    expect(sent[0].replyTo).toBe('jane@acme.com');
  });

  it('MailerService lead alert Reply-To defaults to the visitor', async () => {
    const messages: any[] = [];
    const mailer = new MailerService({
      transport: { async sendEmail(m: any) { messages.push(m); } },
      fromEmail: 'BurFlow <hello@burflow.example>',
    });
    await mailer.sendLeadAlert(['ops@acme.com'], {
      tenantName: 'Acme', lead: { name: 'Jane', email: 'jane@acme.com' },
    });
    expect(messages[0].replyTo).toBe('jane@acme.com');
  });
});

describe('email P1 — handoff alerts reach the owner', () => {
  it('bypassThreshold: handoff alert fires despite sales_qualified_only', async () => {
    const messages: any[] = [];
    const mailer = new MailerService({
      transport: { async sendEmail(m: any) { messages.push(m); } },
      fromEmail: 'BurFlow <hello@burflow.example>',
    });
    const handoffLead = makeLead({
      email: undefined, name: 'Website Visitor (human requested)',
      qualificationStatus: undefined, leadScore: undefined,
    } as any);
    const suppressed = dispatchLeadAlerts(mailer, {
      config: { notificationEmail: 'ops@acme.com', notifyThreshold: 'sales_qualified_only' },
      lead: handoffLead,
    });
    expect(suppressed).toBe(0);
    const dispatched = dispatchLeadAlerts(mailer, {
      config: { notificationEmail: 'ops@acme.com', notifyThreshold: 'sales_qualified_only' },
      lead: handoffLead, bypassThreshold: true,
    });
    await flush();
    expect(dispatched).toBe(1);
    expect(messages).toHaveLength(1);
    // Honest alert body: no invented visitor email or 100/100 score.
    expect(messages[0].html).not.toContain('visitor</td>');
    expect(messages[0].html).not.toContain('100/100');
    expect(messages[0].html).not.toContain('undefined');
  });

  describe('requestHandoff with an existing lead', () => {
    let db: any; let tenantId: string;
    beforeEach(() => {
      db = createDatabase(':memory:');
      const user = new UserRepository(db).create({ email: 'p1@test.com', password: 'password123', name: 'Owner' });
      tenantId = new TenantRepository(db).create({ name: 'P1', ownerId: user.id }).id;
    });
    afterEach(() => { try { db.close(); } catch { /* closed */ } });

    it('alerts when a known visitor then requests a human; repeat does not re-alert', () => {
      const conversationRepo = new ConversationRepository(db);
      const handoffRepo = new HandoffRequestRepository(db);
      const leadRepo = new LeadRepository(db);
      // Visitor left contact details earlier in the chat: lead exists.
      leadRepo.upsertBySession({
        tenantId, sessionId: 'sess-9', email: 'jane@example.com',
        qualificationStatus: 'marketing_qualified', leadScore: 40,
        buyingIntent: 'medium', source: 'chat',
      } as any);
      const alerts: string[] = [];
      const deps = {
        conversationRepo, handoffRepo, leadRepo,
        onLeadCaptured: (lead: any) => alerts.push(lead.id),
      };
      const first = requestHandoff(deps, {
        tenantId, sessionId: 'sess-9', email: 'jane@example.com', message: 'Human please',
      });
      expect(first.created).toBe(true);
      expect(alerts).toHaveLength(1);
      const repeat = requestHandoff(deps, {
        tenantId, sessionId: 'sess-9', email: 'jane@example.com', message: 'Human please',
      });
      expect(repeat.created).toBe(false);
      expect(alerts).toHaveLength(1);
    });
  });
});
