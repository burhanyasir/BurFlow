import { describe, it, expect } from 'vitest';
import { buildRevenueAttribution } from '../services/revenue-attribution';

/**
 * dash0353 — period revenue attribution keyed off lead creation,
 * not when the revenue was recorded.
 *
 * buildRevenueAttribution period-filtered leads by createdAt and
 * then counted every recorded revenue sitting on those leads, so:
 *  - a lead created in November whose sale was recorded in
 *    December was missing from the December report entirely
 *    (record-a-sale on an old lead is the normal owner flow), and
 *  - a lead created in December whose revenue was recorded in
 *    January (or before December, on an imported lead) inflated
 *    December's recorded deals / assisted revenue.
 * The booking counts in the same funnel were fixed to their own
 * requestedAt in sup2032, and the visitor funnel's Bought stage
 * attributes a recorded sale to its recordedAt window — this
 * surface disagreed with both. Lead / sales-qualified / by-source
 * lead counts stay period-cohort counts; recorded deals, revenue,
 * currencies and recent-recorded belong to the period the revenue
 * was recorded in. No period = all-time, unchanged.
 */
describe('revenue period attribution (dash0353)', () => {
  const lead = (id: string, createdAt: string, recordedAt: string, amount: number, source = 'widget') => ({
    id, source, qualificationStatus: 'sales_qualified', createdAt,
    metadata: { revenue: { amount, currency: 'USD', source: 'manual', recordedAt } },
  }) as any;
  const dec = { startDate: '2026-12-01', endDate: '2026-12-31' };

  it('counts a sale recorded in the period on an older lead, not a later-recorded sale on a period lead', () => {
    const report = buildRevenueAttribution([
      // Created before, sale recorded inside December: December's deal.
      lead('old-lead', '2026-11-10T09:00:00Z', '2026-12-15T09:00:00Z', 400),
      // Created inside, sale recorded in January: not December's.
      lead('jan-sale', '2026-12-05T09:00:00Z', '2027-01-03T09:00:00Z', 900),
      // Created and recorded inside: December's.
      lead('in-period', '2026-12-08T09:00:00Z', '2026-12-20T09:00:00Z', 100),
    ], [], dec);
    // Cohort counts stay creation-based.
    expect(report.funnel.leads).toBe(2);
    expect(report.funnel.salesQualified).toBe(2);
    // Recorded deals / revenue follow recordedAt.
    expect(report.funnel.recordedDeals).toBe(2);
    expect(report.currencies).toEqual([
      { currency: 'USD', assistedRevenue: 500, recordedDeals: 2, averageDeal: 250, largestDeal: 400 },
    ]);
    expect(report.recentRecorded.map((r) => r.leadId)).toEqual(['in-period', 'old-lead']);
    // By-source deals follow recordedAt too; the old lead's source
    // row must exist even though no period lead carries it.
    expect(report.bySource.find((s) => s.source === 'widget'))
      .toMatchObject({ leads: 2, recordedDeals: 2 });
  });

  it('refuses a coverage percent past the period cohort instead of printing >100%', () => {
    const report = buildRevenueAttribution([
      lead('old-1', '2026-11-01T09:00:00Z', '2026-12-02T09:00:00Z', 100),
      lead('old-2', '2026-11-02T09:00:00Z', '2026-12-03T09:00:00Z', 100),
      { id: 'fresh', source: 'widget', qualificationStatus: 'unqualified', createdAt: '2026-12-10T09:00:00Z', metadata: {} } as any,
    ], [], dec);
    expect(report.funnel.leads).toBe(1);
    expect(report.funnel.recordedDeals).toBe(2);
    // 2 deals recorded in December over a 1-lead December cohort is
    // not "200% of leads" — the rate is refused, counts stay exact.
    expect(report.funnel.revenueCoveragePct).toBeNull();
  });

  it('a garbage recordedAt is claimed by no period; no period stays all-time', () => {
    const leads = [
      lead('garbage', '2026-12-05T09:00:00Z', 'not-a-date', 700),
      lead('legacy', '2026-12-06T09:00:00Z', '2026-12-07T09:00:00Z', 50),
    ];
    const period = buildRevenueAttribution(leads, [], dec);
    expect(period.funnel.recordedDeals).toBe(1);
    expect(period.currencies[0]?.assistedRevenue).toBe(50);
    const allTime = buildRevenueAttribution(leads, []);
    expect(allTime.funnel.recordedDeals).toBe(2);
    expect(allTime.funnel.revenueCoveragePct).toBe(100);
  });
});
