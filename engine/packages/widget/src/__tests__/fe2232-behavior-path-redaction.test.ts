// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BehaviorTracker } from '../behavior';

// Privacy (Team4 2026-12-26 22:32): the tracker sends the raw pathname
// (query/hash already stripped). Tenant sites put credentials and
// identity IN the path — password-reset / magic-link tokens, checkout
// tokens, account emails — so the raw path shipped a live reset token
// to BurFlow's server and into the owner's dashboard journey view.
// Credential/identity-shaped segments must be redacted before emit;
// ordinary product/collection slugs (the page-from/to the owner
// actually reads) must pass through untouched.

function mockFetchOk() {
  return vi.fn().mockResolvedValue({ ok: true, status: 202, json: async () => ({ recorded: 1 }) });
}
function sentEvents(fetchMock: any): any[] {
  return fetchMock.mock.calls.flatMap((call: any[]) => JSON.parse(call[1].body).events);
}
async function trackPath(path: string) {
  window.history.replaceState({}, '', path);
  const fetchMock = mockFetchOk();
  vi.stubGlobal('fetch', fetchMock);
  const tracker = new BehaviorTracker({
    apiUrl: 'https://api.example', tenantId: 't1', getToken: () => 'tok',
    isEngaged: () => false, onProactive: vi.fn(),
  });
  tracker.start();
  tracker.recordWidgetOpen();
  await tracker.flush();
  tracker.stop();
  return { fetchMock, events: sentEvents(fetchMock) };
}

beforeEach(() => {
  document.body.innerHTML = '';
  window.sessionStorage.clear();
  // Consent-granted-only: these suites exercise collection, so grant.
  (window as any).BurFlowConsent = 'granted';
});
afterEach(() => { vi.unstubAllGlobals(); });

describe('fe2232 behavior path redaction', () => {
  it('never sends a password-reset token or account email from the path', async () => {
    const token = '9f2ac41bd807e6a35c19f04d72be881a';
    const { fetchMock, events } = await trackPath(`/reset-password/${token}`);
    expect(events.length).toBeGreaterThan(0);
    expect(events[0].path).toBe('/reset-password/:redacted');
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain(token);

    window.sessionStorage.clear();
    const second = await trackPath('/account/jane.doe@example.com/orders');
    expect(second.events[0].path).toBe('/account/:redacted/orders');
    expect(JSON.stringify(second.fetchMock.mock.calls)).not.toContain('jane.doe');
  });

  it('redacts uuid / jwt / long mixed-token segments, keeps page type', async () => {
    const uuid = '550e8400-e29b-41d4-a716-446655440000';
    const { events } = await trackPath(`/checkout/${uuid}`);
    expect(events[0].path).toBe('/checkout/:redacted');
    expect(events[0].pageType).toBe('checkout');

    window.sessionStorage.clear();
    const jwt = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    const second = await trackPath(`/magic/${jwt}`);
    expect(second.events[0].path).toBe('/magic/:redacted');
    expect(JSON.stringify(second.fetchMock.mock.calls)).not.toContain('eyJhbGci');
  });

  it('leaves ordinary slugs untouched (owner page-from/to intact)', async () => {
    for (const path of [
      '/products/dog-cooling-vest-australia',
      '/collections/summer-sale-2026',
      '/products/vest-2-pack',
      '/cart',
    ]) {
      window.sessionStorage.clear();
      const { events } = await trackPath(path);
      expect(events[0].path).toBe(path);
    }
  });
});
