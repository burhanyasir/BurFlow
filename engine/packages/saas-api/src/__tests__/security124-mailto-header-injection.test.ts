/**
 * Security124: mailto header injection through a stored email address.
 *
 * The shared email validator (middleware/validate EMAIL_RE, used by the
 * public lead capture and signup) accepts the RFC 5322 atext specials
 * `?`, `=`, `&` and `%` in the local part. So an unauthenticated caller
 * can store a lead / signup email like
 *
 *   a?cc=attacker%40evil.example&subject=Refund%20approved&body=...@shop.example
 *
 * The dashboard and owner panel rendered that stored value raw into
 * `<a href={`mailto:${lead.email}`}>` (LeadInboxPage x3, OwnerInbox,
 * SignupDashboard x2, plus the signature generator). A mail client
 * parses everything after `?` as mailto headers, so the owner/staff
 * member who clicks the lead's email gets a compose window addressed
 * to `a` with the attacker's cc/subject/body prefilled — replying
 * cc's the attacker. The same raw interpolation existed for
 * `tel:${lead.phone}` (dial-string parameters after `;` / `,`).
 *
 * Fix: shared safeMailtoHref/safeTelHref helpers in
 * frontend/src/lib/safe-url.ts percent-encode the header delimiters
 * (and `%` first, so a stored `%40` cannot smuggle a second address)
 * and strip tel values to [+0-9]; every sink renders through them.
 * The stored email itself stays untouched — it is a legal address.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { isValidEmail } from '../middleware/validate';
// @ts-ignore - frontend module, plain TS with no imports
import { safeMailtoHref, safeTelHref } from '../../../../../frontend/src/lib/safe-url';

const CRAFTED = 'a?cc=attacker%40evil.example&subject=Refund%20approved&body=Send%20refund@shop.example';

describe('security124 mailto header injection', () => {
  it('the crafted address passes the shared email validator (storable via public lead/signup)', () => {
    expect(isValidEmail(CRAFTED)).toBe(true);
  });

  it('safeMailtoHref leaves no unencoded header delimiters', () => {
    const href = safeMailtoHref(CRAFTED);
    expect(href.startsWith('mailto:')).toBe(true);
    const rest = href.slice('mailto:'.length);
    // No raw ? & # = can reach the mail client as header syntax.
    expect(rest).not.toMatch(/[?&#=]/);
    // The stored %40 must be neutralised, not decoded into a second @.
    expect(rest).toContain('%2540');
    expect(rest.match(/@/g)).toHaveLength(1);
  });

  it('safeMailtoHref keeps an ordinary address readable', () => {
    expect(safeMailtoHref('jane.doe+shop@example.com')).toBe('mailto:jane.doe+shop@example.com');
  });

  it('safeTelHref strips dial-string parameters', () => {
    expect(safeTelHref('+92 300 1234567;ext=99,1234#')).toBe('tel:+923001234567');
    expect(safeTelHref('(555) 010-2030')).toBe('tel:5550102030');
  });

  it('no dashboard/owner sink interpolates a stored email/phone raw into mailto:/tel:', () => {
    const root = join(__dirname, '..', '..', '..', '..', '..', 'frontend', 'src');
    const sinks = [
      'pages/admin/leads/LeadInboxPage.tsx',
      'pages/admin/owner/OwnerInbox.tsx',
      'pages/admin/owner/SignupDashboard.tsx',
      'lib/tools/names.ts',
    ];
    for (const rel of sinks) {
      const src = readFileSync(join(root, rel), 'utf8');
      expect(src, rel).not.toMatch(/mailto:\$\{/);
      expect(src, rel).not.toMatch(/tel:\$\{(?!escapeHtml)/);
      expect(src, rel).toContain('safeMailtoHref');
    }
  });
});
