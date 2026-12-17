import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { Lead } from '@conversation-engine/saas-core';
import { MailerService, type MailMessage } from '@conversation-engine/saas-core';
import {
  buildSlackBlocks, cleanRecipients, dispatchLeadNotifications,
  resolveLeadNotificationRecipients, sendEmailNotification, toLeadAlertData,
} from '../services/lead-notifier';
import { setEmailProvider, sanitizeEmailSubject, type EmailPayload } from '../services/email';
import { validateDateRange } from '../services/date-range';

function makeLead(overrides: Partial<Lead> = {}): Lead {
  return {
    id: 'lead-1', tenantId: 'tenant-1', sessionId: 's1', conversationId: 'conv 1/x',
    email: 'jane@acme.com', phone: '555', name: 'Jane Doe', company: 'Acme',
    qualificationStatus: 'marketing_qualified', leadScore: 45,
    buyingIntent: 'medium', source: 'chat', metadata: {},
    createdAt: '2026-08-08T00:00:00.000Z', updatedAt: '2026-08-08T00:00:00.000Z',
    ...overrides,
  } as Lead;
}

const sent: EmailPayload[] = [];
beforeEach(() => {
  sent.length = 0;
  setEmailProvider({ async send(p: EmailPayload) { sent.push(p); return true; } });
});
afterEach(() => { delete process.env.APP_URL; });

describe('hunt O — lead email dispatch', () => {
  it('emailLeadAlerts=false suppresses email on dispatchLeadNotifications too', async () => {
    const n = dispatchLeadNotifications(
      { notificationEmail: 'a@x.com', emailLeadAlerts: false }, makeLead());
    expect(n).toBe(0);
    await new Promise((r) => setTimeout(r, 10));
    expect(sent).toHaveLength(0);
  });

  it('still sends when the toggle is on/absent', async () => {
    const n = dispatchLeadNotifications({ notificationEmail: 'a@x.com' }, makeLead());
    expect(n).toBe(1);
    await new Promise((r) => setTimeout(r, 10));
    expect(sent).toHaveLength(1);
  });

  it('session link uses frontend base (not API host / localhost) and encodes id', () => {
    process.env.APP_URL = 'https://burflow.onrender.com';
    expect(toLeadAlertData(makeLead()).url)
      .toBe('https://bur-flow.vercel.app/admin/conversations/conv%201%2Fx');
    delete process.env.APP_URL;
    expect(toLeadAlertData(makeLead()).url).not.toContain('localhost');
  });

  it('subject strips CR/LF from visitor-supplied name', async () => {
    await sendEmailNotification('a@x.com', makeLead({ name: 'Eve\r\nBcc: victim@x.com' }));
    expect(sent[0].subject).not.toMatch(/[\r\n]/);
    expect(sanitizeEmailSubject('a\nb')).toBe('a b');
  });

  it('Slack fields escape mrkdwn link/broadcast injection', () => {
    const payload = buildSlackBlocks(makeLead({ name: '<!channel> <https://evil.example|click>' }));
    const fields = (payload.blocks as any[])[1].fields.map((f: any) => f.text).join(' ');
    expect(fields).not.toContain('<!channel>');
    expect(fields).toContain('&lt;!channel&gt;');
  });

  it('recipients: invalid dropped, case-variant duplicates merged', () => {
    expect(cleanRecipients([' A@x.com ', 'a@X.com', 'not-an-email', 'b@y.co', '']))
      .toEqual(['A@x.com', 'b@y.co']);
    expect(resolveLeadNotificationRecipients({
      notificationEmail: 'a@x.com, broken', alertEmails: 'A@x.com,c@z.io',
    })).toEqual(['a@x.com', 'c@z.io']);
  });

  it('MailerService sanitizes subject and drops invalid recipients', async () => {
    const messages: MailMessage[] = [];
    const mailer = new MailerService({
      transport: { async sendEmail(m: MailMessage) { messages.push(m); } },
      fromEmail: 'BurFlow <x@y.co>',
    });
    await mailer.sendLeadAlert(['good@x.com', 'broken'], {
      tenantName: 'Acme', lead: { name: 'Eve\nBcc: v@x.com', leadScore: 10 },
    });
    expect(messages).toHaveLength(1);
    expect(messages[0].to).toEqual(['good@x.com']);
    expect(messages[0].subject).not.toMatch(/[\r\n]/);
    await mailer.sendLeadAlert(['broken'], { tenantName: 'Acme', lead: {} });
    expect(messages).toHaveLength(1);
  });
});

describe('hunt P — date range validation', () => {
  it('rejects garbage, impossible dates and reversed ranges', () => {
    expect(validateDateRange('garbage')?.field).toBe('startDate');
    expect(validateDateRange('2026-13-99')?.error).toContain('real calendar date');
    expect(validateDateRange('2026-02-30')?.error).toContain('real calendar date');
    expect(validateDateRange('2026-12-10', '2026-12-01')?.error).toContain('on or before');
    expect(validateDateRange('2026-12-01', '2026-12-10')).toBeNull();
    expect(validateDateRange(undefined, undefined)).toBeNull();
  });
});
