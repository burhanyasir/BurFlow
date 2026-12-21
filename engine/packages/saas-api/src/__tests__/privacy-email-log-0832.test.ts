// Team 4 2026-12-21 08:32 PKT: console email provider must not log PII
// (full recipient/reply-to addresses, subject with names) to server logs.
import { describe, expect, it, vi } from 'vitest';
import { ConsoleEmailProvider, maskEmailForLog } from '../services/email';

describe('privacy: email log masking 0832', () => {
  it('maskEmailForLog keeps only first char + domain', () => {
    expect(maskEmailForLog('burhan.yasir@example.com')).toBe('b***@example.com');
    expect(maskEmailForLog('not-an-email')).toBe('***');
    expect(maskEmailForLog('')).toBe('***');
  });

  it('console provider logs no full address or subject', async () => {
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const ok = await new ConsoleEmailProvider().send({
        to: 'visitor.secret@example.com',
        replyTo: 'owner.private@example.com',
        subject: 'Lead from Ahmed Khan +923001234567',
        text: 'body with reset link',
      } as any);
      expect(ok).toBe(true);
      const logged = spy.mock.calls.flat().join('\n');
      expect(logged).not.toContain('visitor.secret@example.com');
      expect(logged).not.toContain('owner.private@example.com');
      expect(logged).not.toContain('Ahmed Khan');
      expect(logged).not.toContain('+923001234567');
      expect(logged).toContain('v***@example.com');
    } finally { spy.mockRestore(); }
  });
});
