import { describe, it, expect } from 'vitest';
import { sanitizePath, validateVisitorBatch } from '../services/visitor-behavior';

// Privacy (Team4 2026-12-27 02:32): fe2232/fe0032 redact a credential
// that IS a whole path segment, but a credential carried as a
// parameter value inside a segment bypassed every shape check —
// matrix params (/account;jsessionid=<hex>), key=value segments
// (/reset/token=<hex>), encoded query/fragment delimiters
// (/vest%3Ftoken%3D<hex>, /magic%23access_token%3D<jwt>) and
// separator-prefixed tokens (/reset/token:<hex>, /reset%2F<hex>)
// were stored verbatim in analytics_events and shown in the owner
// dashboard top-paths/journey, despite the header promise that
// query/hash and credentials never reach storage. Parameter tails
// must be dropped and credential-shaped sub-runs redacted, while
// ordinary product/collection slugs stay intact.

const HEX = '9f2ac41bd807e6a35c19f04d72be881a';
const JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';

describe('fe0232 ingest parameter-token leak', () => {
  it('drops matrix / key=value / encoded query+fragment parameter tails', () => {
    expect(sanitizePath(`/account;jsessionid=${HEX}/orders`)).toBe('/account/orders');
    expect(sanitizePath(`/reset-password/token=${HEX}`)).not.toContain(HEX);
    expect(sanitizePath(`/products/vest%3Ftoken%3D${HEX}`)).toBe('/products/vest');
    expect(sanitizePath(`/magic%23access_token%3D${JWT}`)).toBe('/magic');
    expect(sanitizePath(`/products/vest%26email%3Djane.doe`)).toBe('/products/vest');
    expect(sanitizePath(`/account/;jsessionid=${HEX}`)).toBe('/account/:redacted');
  });

  it('redacts credential sub-runs behind any separator', () => {
    expect(sanitizePath(`/reset/token:${HEX}`)).toBe('/reset/:redacted');
    expect(sanitizePath(`/reset%2F${HEX}`)).toBe('/:redacted');
    expect(sanitizePath(`/reset/token~${HEX}`)).toBe('/reset/:redacted');
    expect(sanitizePath(`/reset/token:abc123short`)).not.toContain('abc123short');
  });

  it('never stores the token through validateVisitorBatch; slugs intact', () => {
    const result = validateVisitorBatch({
      consent: 'not_denied',
      sessionKey: 'session-key-123',
      events: [{ type: 'page_view', path: `/account;jsessionid=${HEX}/orders` }],
    }, 'tenant-1');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.batch.events[0].path).toBe('/account/orders');
      expect(JSON.stringify(result.batch)).not.toContain(HEX);
    }
    for (const path of [
      '/products/dog-cooling-vest-australia',
      '/collections/summer-sale-2026',
      '/products/vest-2-pack',
      '/cart',
    ]) {
      expect(sanitizePath(path)).toBe(path);
    }
    // Matrix variant params are parameters, not page identity.
    expect(sanitizePath('/products/vest;size=xl')).toBe('/products/vest');
  });
});
