import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import {
  sanitizePath, classifyPageType, validateVisitorBatch,
  getVisitorFunnelSummary,
} from '../services/visitor-behavior';

// Team4 sup0432 — Arabic/RTL (and accented EU) slug stored form.
// The widget twin kept the raw percent-encoded segment, but ingest
// sanitizePath decoded it and then replaced every non-ASCII
// character with '-', so /السلة stored as /----- : unreadable in
// the owner dashboard and every distinct Arabic page of the same
// length collided into one topPaths/journey row. The classify
// fallback in validateVisitorBatch also ran on that dash-collapsed
// path, so a legacy/tampered event with no pageType for an Arabic
// cart/checkout classified 'other' instead of cart/checkout.
// One canonical stored form for both twins: the decoded Unicode
// slug (NFC), unsafe characters dashed, credential shapes still
// redacted — including Arabic-Indic digit phone runs, which the
// ASCII-only \d checks never saw.

const HEX = '9f2ac41bd807e6a35c19f04d72be881a';

describe('fe0432 ingest RTL slug stored form', () => {
  it('percent-encoded and raw Arabic slugs store as one readable form', () => {
    expect(sanitizePath(encodeURI('/السلة'))).toBe('/السلة');
    expect(sanitizePath('/السلة')).toBe('/السلة');
    expect(sanitizePath(encodeURI('/إتمام-الشراء'))).toBe('/إتمام-الشراء');
    expect(sanitizePath(encodeURI('/منتج/سترة-التبريد'))).toBe('/منتج/سترة-التبريد');
  });

  it('equal-length distinct Arabic pages no longer collide', () => {
    // Both 6 letters: dash-collapse stored both as /------.
    expect(sanitizePath(encodeURI('/منتجات'))).toBe('/منتجات');
    expect(sanitizePath(encodeURI('/الكلاب'))).toBe('/الكلاب');
    expect(sanitizePath(encodeURI('/منتجات')))
      .not.toBe(sanitizePath(encodeURI('/الكلاب')));
    // Both 5 letters.
    expect(sanitizePath(encodeURI('/السلة')))
      .not.toBe(sanitizePath(encodeURI('/القطط')));
  });

  it('accented EU slugs keep their letters, NFC and NFD converge', () => {
    expect(sanitizePath(encodeURI('/zamówienie'))).toBe('/zamówienie');
    expect(sanitizePath(encodeURI('/preços'))).toBe('/preços');
    const nfd = '/zamówienie'.normalize('NFD');
    expect(sanitizePath(encodeURI(nfd))).toBe('/zamówienie');
    expect(sanitizePath(nfd)).toBe('/zamówienie');
  });

  it('classify fallback sees the Arabic slug, not dashes', () => {
    const batch = (path: string) => validateVisitorBatch({
      consent: 'not_denied',
      sessionKey: 'fe0432-session-key',
      events: [{ type: 'page_view', path }],
    }, 'tenant-fe0432');
    const cart = batch(encodeURI('/السلة'));
    expect(cart.ok).toBe(true);
    if (cart.ok) {
      expect(cart.batch.events[0].path).toBe('/السلة');
      expect(cart.batch.events[0].pageType).toBe('cart');
    }
    const checkout = batch(encodeURI('/إتمام-الشراء'));
    expect(checkout.ok).toBe(true);
    if (checkout.ok) expect(checkout.batch.events[0].pageType).toBe('checkout');
    expect(classifyPageType('/zamówienie'.normalize('NFD'))).toBe('checkout');
    expect(classifyPageType(encodeURI('/السلة'))).toBe('cart');
  });

  it('credential and identity shapes in/around Arabic segments still redact', () => {
    expect(sanitizePath(encodeURI(`/السلة/${HEX}`))).toBe('/السلة/:redacted');
    expect(sanitizePath(`/reset/token:${HEX}`)).toBe('/reset/:redacted');
    // Arabic-Indic digit phone run (٠١٢٣٤٥٦٧٨٩) is a long digit
    // run in the visitor's own script; ASCII \d never matched it.
    expect(sanitizePath(encodeURI('/اتصل/٠١٢٣٤٥٦٧٨٩'))).toBe('/اتصل/:redacted');
    expect(sanitizePath('/account/jane.doe@example.com/orders'))
      .toBe('/account/:redacted/orders');
  });

  it('bidi override controls never reach storage', () => {
    const spoof = `/السلة\u202Ecart`;
    const stored = sanitizePath(encodeURI(spoof));
    expect(stored).not.toContain('\u202E');
    expect(stored).toBe('/السلة-cart');
  });

  it('ordinary English slugs pass untouched', () => {
    expect(sanitizePath('/products/dog-cooling-vest-australia'))
      .toBe('/products/dog-cooling-vest-australia');
    expect(sanitizePath('/products/vest-2-pack')).toBe('/products/vest-2-pack');
    expect(sanitizePath('/')).toBe('/');
  });

  it('legacy percent-encoded stored rows surface decoded and merge with new rows', () => {
    const db = createDatabase(':memory:');
    try {
      const users = new UserRepository(db);
      const tenants = new TenantRepository(db);
      const owner = users.create({ email: 'fe0432@example.com', password: 'password123', name: 'FE 0432' });
      const tenantId = tenants.create({ name: 'FE 0432', ownerId: owner.id }).id;
      let n = 0;
      const legacy = (path: string, sessionHash: string, seq: number, pageType = 'other') => {
        n += 1;
        db.prepare(
          'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
        ).run(
          `legacy-${n}`, tenantId, 'visitor_page_view',
          JSON.stringify({ path, sessionHash, seq, pageType }),
          new Date(Date.now() - (100 - n) * 1000).toISOString(),
        );
      };
      // Stored before this fix by a path that kept the encoded form,
      // plus a post-fix decoded row for the same page: one row.
      legacy(encodeURI('/السلة'), 'sess-a', 1, 'cart');
      legacy('/السلة', 'sess-b', 1, 'cart');
      legacy(encodeURI('/القطط'), 'sess-c', 1);

      const summary = getVisitorFunnelSummary(db, tenantId, 30);
      expect(summary.topPaths).toContainEqual(
        expect.objectContaining({ path: '/السلة', views: 2, sessions: 2 }),
      );
      expect(summary.topPaths).toContainEqual(
        expect.objectContaining({ path: '/القطط', views: 1 }),
      );
      expect(JSON.stringify(summary)).not.toContain('%D8');
      expect(summary.topPaths.map((p) => p.path)).not.toContain('/-----');
    } finally {
      db.close?.();
    }
  });
});
