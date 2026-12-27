import { describe, it, expect } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
} from '@conversation-engine/saas-core';
import { getVisitorFunnelSummary } from '../services/visitor-behavior';

// Privacy (Team4 hunt 0353): fe2232/fe0032/fe0232 redact credential
// and parameter-token paths at widget emit + ingest, but rows stored
// BEFORE those fixes still hold the raw path in analytics_events.
// getVisitorFunnelSummary returned the stored path verbatim in
// topPaths, entryPages, exitPages and topJourneys, so a pre-fix
// jsessionid / reset token / email segment kept surfacing in the
// owner dashboard (and owner-admin API) for the whole 30-90 day
// window despite the "sanitized paths only" privacy note. Read side
// must re-apply sanitizePath to every stored path it surfaces, and
// merge rows that redact to the same page (one raw group per token
// must not crowd the tenant's own pages out of topPaths either).

const HEX = '9f2ac41bd807e6a35c19f04d72be881a';
const HEX2 = '1b3d5f7092a4c6e8f0a2b4c6d8e0f1a3';
const HEX3 = 'aa11bb22cc33dd44ee55ff6600112233';
const JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';

function seed() {
  const db = createDatabase(':memory:');
  const users = new UserRepository(db);
  const tenants = new TenantRepository(db);
  const owner = users.create({ email: 'fe0353@example.com', password: 'password123', name: 'FE 0353' });
  const tenantId = tenants.create({ name: 'FE 0353', ownerId: owner.id }).id;
  let n = 0;
  const legacy = (event: string, path: string, sessionHash: string, seq: number, pageType = 'other') => {
    n += 1;
    db.prepare(
      'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
    ).run(
      `legacy-${n}`, tenantId, event,
      JSON.stringify({ path, sessionHash, seq, pageType }),
      new Date(Date.now() - (100 - n) * 1000).toISOString(),
    );
  };
  return { db, tenantId, legacy };
}

describe('fe0353 read-side stored-path redaction', () => {
  it('pre-fix stored token/email paths never surface in top/entry/exit/journey', () => {
    const { db, tenantId, legacy } = seed();
    try {
      // Matrix-param session id (pre-fe0232), then an ordinary slug.
      legacy('visitor_page_view', `/account;jsessionid=${HEX}/orders`, 'sess-a', 1);
      legacy('visitor_page_view', '/products/dog-cooling-vest-australia', 'sess-a', 2, 'product');
      legacy('visitor_page_exit', '/products/dog-cooling-vest-australia', 'sess-a', 3, 'product');
      // Separator-prefixed reset tokens (pre-fe0232), two visitors.
      legacy('visitor_page_view', `/reset/token:${HEX2}`, 'sess-b', 1);
      legacy('visitor_page_exit', `/reset/token:${HEX2}`, 'sess-b', 2);
      legacy('visitor_page_view', `/reset/token:${HEX3}`, 'sess-c', 1);
      // Email segment + whole-segment hex + magic JWT (pre-fe0032).
      legacy('visitor_page_view', '/account/jane.doe@example.com/orders', 'sess-d', 1);
      legacy('visitor_page_view', `/reset-password/${HEX}`, 'sess-e', 1);
      legacy('visitor_page_view', `/magic/${JWT}`, 'sess-f', 1);
      // Encoded query delimiter (pre-fe0232) + matrix variant.
      legacy('visitor_page_view', `/products/vest%3Ftoken%3D${HEX}`, 'sess-g', 1, 'product');
      legacy('visitor_page_view', '/products/vest;size=xl', 'sess-h', 1, 'product');

      const summary = getVisitorFunnelSummary(db, tenantId, 30);
      const blob = JSON.stringify(summary);
      for (const secret of [HEX, HEX2, HEX3, JWT, 'jane.doe@example.com', 'jsessionid']) {
        expect(blob).not.toContain(secret);
      }
      // Redacted forms read as the page, merged across token variants.
      expect(summary.topPaths).toContainEqual(
        expect.objectContaining({ path: '/reset/:redacted', views: 2, sessions: 2 }),
      );
      expect(summary.topPaths).toContainEqual(
        expect.objectContaining({ path: '/account/orders', views: 1 }),
      );
      expect(summary.topPaths).toContainEqual(
        expect.objectContaining({ path: '/products/vest', views: 2, sessions: 2 }),
      );
      expect(summary.topPaths).toContainEqual(
        expect.objectContaining({ path: '/products/dog-cooling-vest-australia', views: 1 }),
      );
      expect(summary.entryPages.map((p) => p.path)).toContain('/account/orders');
      expect(summary.entryPages.map((p) => p.path)).toContain('/reset/:redacted');
      expect(summary.exitPages.map((p) => p.path)).toContain('/reset/:redacted');
      expect(summary.topJourneys.map((j) => j.journey)).toContain(
        '/account/orders → /products/dog-cooling-vest-australia',
      );
    } finally {
      db.close?.();
    }
  });

  it('many distinct pre-fix token rows merge instead of crowding own pages out of topPaths', () => {
    const { db, tenantId, legacy } = seed();
    try {
      // 15 distinct magic-link tokens, 2 views each: raw groups would
      // fill the whole top-10 window and push /services out.
      for (let i = 0; i < 15; i += 1) {
        const token = `${HEX.slice(0, 28)}${String(i).padStart(4, '0')}`;
        legacy('visitor_page_view', `/magic/${token}`, `sess-t${i}`, 1);
        legacy('visitor_page_view', `/magic/${token}`, `sess-t${i}`, 2);
      }
      legacy('visitor_page_view', '/services', 'sess-own', 1);
      legacy('visitor_page_view', '/', 'sess-own', 2);

      const summary = getVisitorFunnelSummary(db, tenantId, 30);
      expect(JSON.stringify(summary)).not.toContain(HEX.slice(0, 28));
      expect(summary.topPaths).toContainEqual(
        expect.objectContaining({ path: '/magic/:redacted', views: 30, sessions: 15 }),
      );
      expect(summary.topPaths.map((p) => p.path)).toContain('/services');
      expect(summary.topPaths.map((p) => p.path)).toContain('/');
      expect(summary.topPaths.length).toBeLessThanOrEqual(10);
    } finally {
      db.close?.();
    }
  });
});
