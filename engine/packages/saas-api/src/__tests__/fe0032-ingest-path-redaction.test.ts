import { describe, it, expect } from 'vitest';
import { sanitizePath, validateVisitorBatch } from '../services/visitor-behavior';

// Privacy (Team4 2026-12-27 00:32): fe2232 redacts credential-shaped
// path segments in the widget before emit, but the server ingest twin
// sanitizePath only redacted email-like and long-digit segments. Any
// pre-fe2232 cached widget (or tampered client) still shipped a live
// /reset-password/<hex>, /checkout/<uuid> or /magic/<jwt> segment and
// the server stored it verbatim into analytics_events, where it
// surfaces in the owner dashboard top-paths/journey. The file header
// promises a tampered client cannot smuggle personal data into
// storage — ingest must apply the same redaction as the widget.
// Ordinary slugs (owner page-from/to) must pass untouched.

describe('fe0032 ingest-side behavior path redaction', () => {
  it('redacts reset hex token, checkout uuid and magic jwt at ingest', () => {
    const hex = '9f2ac41bd807e6a35c19f04d72be881a';
    expect(sanitizePath(`/reset-password/${hex}`)).toBe('/reset-password/:redacted');

    const uuid = '550e8400-e29b-41d4-a716-446655440000';
    expect(sanitizePath(`/checkout/${uuid}`)).toBe('/checkout/:redacted');

    const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    expect(sanitizePath(`/magic/${jwt}`)).toBe('/magic/:redacted');
  });

  it('redacts long mixed tokens (incl. percent-encoded) in a validated batch', () => {
    const token = 'Ab3dEf6hIj9kLm2nOp5qRs8tUv';
    const result = validateVisitorBatch({
      consent: 'not_denied',
      sessionKey: 'sess_abc12345',
      events: [
        { type: 'page_view', path: `/invite/${token}` },
        { type: 'page_view', path: '/reset-password/%39f2ac41bd807e6a35c19f04d72be881a' },
      ],
    }, 't1');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.batch.events[0].path).toBe('/invite/:redacted');
      expect(result.batch.events[1].path).toBe('/reset-password/:redacted');
      expect(JSON.stringify(result.batch)).not.toContain(token);
      expect(JSON.stringify(result.batch)).not.toContain('9f2ac41b');
    }
  });

  it('leaves ordinary slugs untouched (owner page-from/to intact)', () => {
    for (const path of [
      '/products/dog-cooling-vest-australia',
      '/collections/summer-sale-2026',
      '/products/vest-2-pack',
      '/products/dog-cooling-vest-australia-2026',
      '/cart',
      '/account/:redacted/orders',
    ]) {
      expect(sanitizePath(path)).toBe(path);
    }
  });
});
