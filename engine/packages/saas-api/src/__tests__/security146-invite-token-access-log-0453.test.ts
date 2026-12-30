import { describe, it, expect } from 'vitest';
import { redactSensitivePath } from '../middleware/structured-error';

/**
 * security146 (hunt 0453): the request access log in index.ts logged
 * req.path verbatim (structured field + message). The one route that
 * carries a bearer credential in its path —
 * POST /api/team/invitations/accept/:token — therefore wrote the live
 * invitation token into the application log on every accept attempt,
 * where log aggregation/retention keeps it long after the invitee's
 * browser is done with it. security20 made accept POST-only partly so
 * "log readers" could not replay it, and security26 redacts bearer
 * session ids from logs; the invite token in the access-log path was
 * the remaining variant. Accept also requires the invitee's verified
 * JWT, so this is defence-in-depth, not a standalone takeover — but a
 * bearer credential must not be persisted in logs.
 */
describe('security146 invite token never reaches the access log', () => {
  it('redacts the invitation accept token segment', () => {
    const token = 'inv_live_9f8e7d6c5b4a3210fedcba9876543210';
    const out = redactSensitivePath(`/api/team/invitations/accept/${token}`);
    expect(out).not.toContain(token);
    expect(out).toBe('/api/team/invitations/accept/[redacted]');
  });

  it('redacts values after token/secret path segments generically', () => {
    expect(redactSensitivePath('/api/things/token/abc123secretvalue'))
      .toBe('/api/things/token/[redacted]');
    expect(redactSensitivePath('/api/things/secret/abc123secretvalue/extra'))
      .toBe('/api/things/secret/[redacted]/extra');
  });

  it('leaves ordinary paths exact-unchanged', () => {
    for (const p of [
      '/api/leads/bookings/booking_123/calendar.ics',
      '/api/team/invitations/accept',
      '/api/widget/config/burflow-1e3aad',
      '/api/tenants/550e8400-e29b-41d4-a716-446655440000/members',
      '/health',
      '/',
    ]) {
      expect(redactSensitivePath(p)).toBe(p);
    }
  });
});
