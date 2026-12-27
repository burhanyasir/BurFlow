import { describe, it, expect, vi, afterEach } from 'vitest';
import { maybeTrigger } from '../services/lead-alert-service';

vi.mock('../services/email', () => ({
  getEmailService: () => ({ send: vi.fn().mockResolvedValue(true) }),
  tryConsumeLeadAlertEmail: (recipients: string[]) => recipients,
}));

// Delegate the SSRF-guarded poster to global fetch (same seam as
// lead-alert-service.test.ts) so payloads can be asserted.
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

afterEach(() => vi.restoreAllMocks());

const SLACK = 'https://hooks.slack.com/services/T1/B2/X3';

async function captureSlackText(
  summary: string,
  contact: { email?: string; phone?: string } | null,
  topics: string[],
  stage = 'qualification',
): Promise<string> {
  const fetchSpy = vi.spyOn(global as any, 'fetch');
  fetchSpy.mockResolvedValue({ ok: true, status: 200, text: async () => '' });
  await maybeTrigger('tenant-1', stage, contact, summary, topics, {
    config: { slackWebhookUrl: SLACK },
  });
  const call = fetchSpy.mock.calls.find(([url]) => url === SLACK) as any;
  expect(call).toBeTruthy();
  return JSON.parse(call[1].body).text as string;
}

describe('security28: lead-alert Slack mrkdwn injection', () => {
  it('escapes visitor summary so <!channel>/<url|label>/<@user> cannot fire', async () => {
    const text = await captureSlackText(
      '<!channel> deal <https://evil.example|click here> ping <@U12345> & more',
      null,
      [],
    );
    expect(text).not.toContain('<!channel>');
    expect(text).not.toContain('<https://evil.example|click here>');
    expect(text).not.toContain('<@U12345>');
    expect(text).toContain('&lt;!channel&gt;');
    expect(text).toContain('&lt;https://evil.example|click here&gt;');
    expect(text).toContain('&amp; more');
  });

  it('escapes contact email/phone and topics', async () => {
    const text = await captureSlackText(
      'Interested in pricing',
      { email: 'a<b>@example.com', phone: '<!here>+1555' },
      ['<!everyone>', 'pricing & demo'],
    );
    expect(text).not.toContain('<!here>');
    expect(text).not.toContain('<!everyone>');
    expect(text).toContain('a&lt;b&gt;@example.com');
    expect(text).toContain('&lt;!here&gt;+1555');
    expect(text).toContain('pricing &amp; demo');
  });

  it('control: plain alert text is unchanged and header bold stays', async () => {
    const text = await captureSlackText(
      'Visitor interested in pricing and demo',
      { email: 'lead@example.com' },
      ['pricing', 'demo'],
    );
    expect(text).toContain('*Qualified lead alert* (qualification)');
    expect(text).toContain('Email: lead@example.com');
    expect(text).toContain('Visitor interested in pricing and demo');
    expect(text).toContain('Topics: pricing, demo');
  });
});
