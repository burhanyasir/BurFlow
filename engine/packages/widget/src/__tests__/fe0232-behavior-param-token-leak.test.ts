import { describe, it, expect } from 'vitest';
import { sanitizeBehaviorPath } from '../behavior';

// Privacy (Team4 2026-12-27 02:32): widget twin of the ingest
// parameter-token leak — a credential carried as a parameter value
// inside a path segment (matrix ;jsessionid=, token=, encoded
// %3F/%23 query/fragment, token:<hex>) bypassed the whole-segment
// shape checks and was emitted to the server verbatim. Parameter
// tails must be dropped before emit; ordinary slugs stay intact.

const HEX = '9f2ac41bd807e6a35c19f04d72be881a';
const JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';

describe('fe0232 behavior parameter-token leak', () => {
  it('drops matrix / key=value / encoded query+fragment parameter tails', () => {
    expect(sanitizeBehaviorPath(`/account;jsessionid=${HEX}/orders`)).toBe('/account/orders');
    expect(sanitizeBehaviorPath(`/reset-password/token=${HEX}`)).not.toContain(HEX);
    expect(sanitizeBehaviorPath(`/products/vest%3Ftoken%3D${HEX}`)).toBe('/products/vest');
    expect(sanitizeBehaviorPath(`/magic%23access_token%3D${JWT}`)).toBe('/magic');
    expect(sanitizeBehaviorPath(`/account/;jsessionid=${HEX}`)).toBe('/account/:redacted');
  });

  it('redacts credential sub-runs behind any separator', () => {
    expect(sanitizeBehaviorPath(`/reset/token:${HEX}`)).toBe('/reset/:redacted');
    expect(sanitizeBehaviorPath(`/reset%2F${HEX}`)).toBe('/:redacted');
    expect(sanitizeBehaviorPath(`/reset/token:abc123short`)).not.toContain('abc123short');
  });

  it('leaves ordinary slugs untouched', () => {
    for (const path of [
      '/products/dog-cooling-vest-australia',
      '/collections/summer-sale-2026',
      '/products/vest-2-pack',
      '/cart',
    ]) {
      expect(sanitizeBehaviorPath(path)).toBe(path);
    }
    expect(sanitizeBehaviorPath('/products/vest;size=xl')).toBe('/products/vest');
  });
});
