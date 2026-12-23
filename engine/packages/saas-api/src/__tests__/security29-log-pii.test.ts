import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createConsoleMailTransport } from '../../../saas-core/src/services/mailer';

// security29: security26 redacted bearer credentials from logs, but
// visitor PII/content still reached production logs raw:
//  - conversation-brain console.warn printed the first 80 chars of the
//    visitor message (email/phone/health text + newline log injection)
//    on zero-knowledge and degraded turns;
//  - saas-core console mail transport logged recipient address(es) and
//    the full subject (lead name/phone ride in subjects), while the
//    saas-api ConsoleEmailProvider already masks both;
//  - Resend provider logger logged `to` + full `subject` raw;
//  - WhatsApp route logged `to: message.from` (visitor phone) raw.
// Peer patterns: chat TRACE logs message length only, maskEmailForLog
// keeps first char + domain, subject is logged as a char count.

const SRC = join(__dirname, '..');
const PACKAGES = join(__dirname, '..', '..', '..');

function read(...parts: string[]): string {
  return readFileSync(join(...parts), 'utf8');
}

afterEach(() => vi.restoreAllMocks());

describe('security29: visitor PII/content must not reach logs raw', () => {
  it('console mail transport masks recipients and redacts subject', async () => {
    const lines: string[] = [];
    vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    });
    const transport = createConsoleMailTransport();
    await transport.sendEmail({
      to: ['owner@tenant.example', 'second@tenant.example'],
      subject: 'New Lead: Jane Visitor +15551234567',
      html: '<p>secret body</p>',
      text: 'secret body',
    });
    const out = lines.join('\n');
    expect(out).not.toContain('owner@tenant.example');
    expect(out).not.toContain('second@tenant.example');
    expect(out).not.toContain('Jane Visitor');
    expect(out).not.toContain('+15551234567');
    expect(out).not.toContain('secret body');
    expect(out).toContain('o***@tenant.example');
    expect(out).toMatch(/Subject: \d+ chars \(redacted\)/);
  });

  it('conversation-brain never logs raw visitor message text', () => {
    const brain = read(PACKAGES, 'conversation-orchestrator', 'src', 'conversation-brain.ts');
    const logLines = brain.split('\n').filter((l) => /console\.(log|warn|error|info)/.test(l));
    const leaking = logLines.filter((l) => /message\.slice|input\.message(?!\.length)/.test(l));
    expect(leaking).toEqual([]);
    // Degradation signal stays, as a length (chat TRACE peer pattern).
    expect(brain).toContain('ZERO-KNOWLEDGE SHORT-CIRCUIT');
    expect(brain).toMatch(/ZERO-KNOWLEDGE SHORT-CIRCUIT[^\n]*message\.length/);
    expect(brain).toMatch(/DEGRADED TURN[^\n]*message\.length/);
  });

  it('resend provider logs masked recipient + subject length, not raw', () => {
    const resend = read(SRC, 'services', 'resend-email.ts');
    expect(resend).not.toMatch(/to: payload\.to/);
    expect(resend).not.toMatch(/subject: payload\.subject/);
    expect(resend).toContain('maskEmailForLog(payload.to)');
    expect(resend).toContain('subjectChars: payload.subject.length');
  });

  it('whatsapp route logs masked visitor phone, not message.from raw', () => {
    const wa = read(SRC, 'routes', 'whatsapp.ts');
    expect(wa).not.toMatch(/to: message\.from/);
    expect(wa).toContain('maskPhoneForLog(message.from)');
  });

  it('control: actual sends still use the real recipient/subject/phone', () => {
    const resend = read(SRC, 'services', 'resend-email.ts');
    expect(resend).toContain('to: [payload.to]');
    expect(resend).toContain('subject: sanitizeEmailSubject(payload.subject)');
    const wa = read(SRC, 'routes', 'whatsapp.ts');
    expect(wa).toContain('sendWhatsAppMessage(message.from');
  });
});
