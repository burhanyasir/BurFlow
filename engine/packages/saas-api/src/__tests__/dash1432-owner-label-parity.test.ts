import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
// @ts-ignore - frontend pure cores, no component-test harness in this repo
import { visitorSourceLabel, visitorPageLabel, visitorJourneyLabel, visitorDwellLabel } from '../../../../../frontend/src/lib/visitor-labels-core';
// @ts-ignore - frontend pure cores, no component-test harness in this repo
import { ownerVisitorSourceRows, ownerVisitorTopPathRows, ownerVisitorDetailSections } from '../../../../../frontend/src/lib/owner-powers-core';

/**
 * Team 2 dashboard bought/visitor gate (2026-12-22 14:32 PKT).
 * Residual gap noted in the 12:32 report, reproduced here: the tenant
 * VisitorInsights humanises visitor labels (direct -> "Typed the
 * address / bookmark", "/" -> "Home page") while the platform
 * OwnerPowers view rendered the raw source bucket and raw top path,
 * so the same business read differently on the two surfaces. Dwell
 * labels were also duplicated in both files (drift risk). One shared
 * label core now feeds both surfaces.
 */

const FRONTEND = join(__dirname, '../../../../../frontend/src');
const read = (rel: string) => readFileSync(join(FRONTEND, rel), 'utf8');

describe('shared visitor labels (tenant + platform owner parity)', () => {
  it('humanises known sources, passes unknown buckets through honestly', () => {
    expect(visitorSourceLabel('direct')).toBe('Typed the address / bookmark');
    expect(visitorSourceLabel('google')).toBe('Google');
    expect(visitorSourceLabel('unknown')).toBe('Not recorded');
    expect(visitorSourceLabel('some-new-channel')).toBe('some-new-channel');
    expect(visitorSourceLabel('')).toBe('Not recorded');
    expect(visitorSourceLabel(null)).toBe('Not recorded');
  });

  it('humanises home page and journeys, keeps real paths intact', () => {
    expect(visitorPageLabel('/')).toBe('Home page');
    expect(visitorPageLabel('')).toBe('Home page');
    expect(visitorPageLabel('/products/vest')).toBe('/products/vest');
    expect(visitorJourneyLabel('/ → /products/vest → /cart'))
      .toBe('Home page → /products/vest → /cart');
    expect(visitorJourneyLabel('/')).toBe('Home page');
  });

  it('humanises dwell buckets, passes unknown buckets through', () => {
    expect(visitorDwellLabel('<10s')).toBe('Under 10 seconds');
    expect(visitorDwellLabel('180s+')).toBe('Over 3 minutes');
    expect(visitorDwellLabel('999s')).toBe('999s');
  });
});

describe('platform owner source / top-path rows', () => {
  it('labels sources like the tenant view, drops zero rows, caps at 5', () => {
    const rows = ownerVisitorSourceRows({
      sources: [
        { source: 'direct', sessions: 40, sharePct: 50 },
        { source: 'google', sessions: 24, sharePct: 30 },
        { source: 'instagram', sessions: 0, sharePct: 0 },
        { source: 'mystery', sessions: 4, sharePct: null },
      ],
    });
    expect(rows).toEqual([
      { label: 'Typed the address / bookmark', value: 40, display: '40 · 50%' },
      { label: 'Google', value: 24, display: '24 · 30%' },
      { label: 'mystery', value: 4, display: '4' },
    ]);
    expect(ownerVisitorSourceRows(null)).toEqual([]);
    expect(ownerVisitorSourceRows({})).toEqual([]);
  });

  it('labels the home top path, keeps views/visits display, drops zero rows', () => {
    const rows = ownerVisitorTopPathRows({
      topPaths: [
        { path: '/', pageType: 'home', views: 90, sessions: 60 },
        { path: '/products/vest', pageType: 'product', views: 30, sessions: 22 },
        { path: '/gone', pageType: 'other', views: 0, sessions: 0 },
      ],
    });
    expect(rows).toEqual([
      { label: 'Home page', value: 90, display: '90 views · 60 visits' },
      { label: '/products/vest', value: 30, display: '30 views · 22 visits' },
    ]);
    expect(ownerVisitorTopPathRows(undefined)).toEqual([]);
  });

  it('detail sections humanise journey home segments too', () => {
    const sections = ownerVisitorDetailSections({
      topJourneys: [{ journey: '/ → /cart', sessions: 3 }],
    });
    expect(sections).toEqual([
      { title: 'Common journeys', rows: [{ label: 'Home page → /cart', value: 3, display: '3' }], path: true },
    ]);
  });
});

describe('both surfaces consume the shared core (no raw labels, no dup maps)', () => {
  it('OwnerPowers renders row helpers, never raw source/path labels', () => {
    const src = read('pages/admin/owner/OwnerPowers.tsx');
    expect(src).toContain('ownerVisitorSourceRows');
    expect(src).toContain('ownerVisitorTopPathRows');
    expect(src).not.toContain('label={s.source}');
    expect(src).not.toContain('label={t.path}');
  });

  it('VisitorInsights and owner core share one label map', () => {
    const tenant = read('components/dash/VisitorInsights.tsx');
    const owner = read('lib/owner-powers-core.ts');
    expect(tenant).toContain("from '../../lib/visitor-labels-core'");
    expect(owner).toContain("from './visitor-labels-core.ts'");
    // The duplicated literal maps are gone from both surfaces.
    expect(tenant).not.toContain("'Typed the address / bookmark'");
    expect(owner).not.toContain('OWNER_DWELL_LABELS');
  });
});
