/**
 * Security130: mailto recipient smuggling through a stored lead email
 * (the comma residual of security124, closed on the widget in
 * security127 but missed in the frontend mirror).
 *
 * security124 percent-encoded the mailto header delimiters (? & # = %)
 * in frontend safeMailtoHref, and security127's widget sanitizer also
 * encodes the comma because a mailto address list is comma-separated:
 * `mailto:a,attacker@evil.example` opens a compose window addressed to
 * TWO recipients. The frontend helper never encoded the comma.
 *
 * A comma-bearing "email" is storable: the LLM lead-capture path
 * (chat.ts / whatsapp.ts captureLeadFromTurn) feeds the model-extracted
 * address into LeadService, whose boundary check is the loose
 * /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/ — `a,attacker@evil.example` passes
 * and is stored verbatim. LeadInboxPage / OwnerInbox / SignupDashboard
 * then render it through safeMailtoHref, so staff clicking the lead's
 * email get the attacker added as a second recipient; replying leaks
 * the conversation to them.
 *
 * Same helper, second sink: the signature generator interpolates
 * safeMailtoHref into an HTML string (dangerouslySetInnerHTML preview
 * + copied signature) without attribute escaping, and the helper left
 * `"` / `<` / `>` raw — `a"><svg...@evil.example` breaks out of the
 * href attribute. The website/LinkedIn hrefs in the same builder are
 * escapeHtml'd; the email href was not.
 *
 * Fix: safeMailtoHref also percent-encodes `,`, `"`, `<`, `>` (none is
 * valid in an atext local part, so ordinary addresses stay readable).
 * Stored values untouched, mirroring security124/127.
 */
import { describe, it, expect } from 'vitest';
import { LeadService } from '@conversation-engine/saas-core';
// @ts-ignore - frontend module, plain TS with no imports
import { safeMailtoHref } from '../../../../../frontend/src/lib/safe-url';
// @ts-ignore - frontend module, imports only safe-url
import { buildSignatureHtml } from '../../../../../frontend/src/lib/tools/names';

const COMMA_EMAIL = 'a,attacker@evil.example';

describe('security130 mailto comma recipient smuggling', () => {
  it('a comma-bearing LLM-extracted email is stored verbatim by LeadService', () => {
    let stored: any = null;
    const fakeRepo: any = {
      upsertBySession: (data: any) => {
        stored = data;
        return {
          lead: { id: 'lead-1', ...data },
          isNew: true,
          qualificationChanged: false,
        };
      },
    };
    const service = new LeadService(fakeRepo);
    const result = service.upsertLead({
      tenantId: 'tenant-1',
      sessionId: 'session-1',
      email: COMMA_EMAIL,
      leadScore: 80,
      source: 'chat',
    });
    expect(result).not.toBeNull();
    expect(stored.email).toBe(COMMA_EMAIL);
  });

  it('safeMailtoHref leaves no raw comma to split the recipient list', () => {
    const href = safeMailtoHref(COMMA_EMAIL);
    expect(href.startsWith('mailto:')).toBe(true);
    const rest = href.slice('mailto:'.length);
    expect(rest).not.toContain(',');
    expect(rest).toContain('%2C');
    expect(rest.match(/@/g)).toHaveLength(1);
  });

  it('safeMailtoHref leaves no quote/angle for attribute breakout', () => {
    const href = safeMailtoHref('a"><svg@evil.example');
    const rest = href.slice('mailto:'.length);
    expect(rest).not.toMatch(/["<>]/);
  });

  it('signature HTML cannot break out of the email href attribute', () => {
    const html = buildSignatureHtml({
      name: 'Jane',
      role: '',
      company: '',
      email: 'a"><svg onload=alert(1)@evil.example',
      phone: '',
      website: '',
      linkedin: '',
      accentColor: '#3B82F6',
    });
    expect(html).not.toContain('"><svg');
    expect(html).not.toContain('<svg');
  });

  it('ordinary addresses stay readable and exact', () => {
    expect(safeMailtoHref('jane.doe+shop@example.com'))
      .toBe('mailto:jane.doe+shop@example.com');
    // security124 behaviour preserved.
    const href = safeMailtoHref('a?cc=attacker%40evil.example@shop.example');
    expect(href.slice('mailto:'.length)).not.toMatch(/[?&#=]/);
    expect(href).toContain('%2540');
  });
});
