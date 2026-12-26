import { describe, it, expect } from 'vitest';
import { buildRevenueAttribution } from '../services/revenue-attribution';
import { buildRoiReport } from '../services/copilot-autopilot';

/**
 * dash1753 — a booking the owner marked completed / no-show vanished
 * from the Results revenue funnel and the copilot ROI report.
 *
 * The lifecycle runs requested -> confirmed -> completed/no_show
 * (routes/leads PATCH transitions), and the visitor funnel's booking
 * stage already counts completed/no_show as bookings that stood
 * (dash2232), as does the bookings list. But revenue attribution
 * counted only status === 'confirmed' and the ROI report only
 * requested/confirmed, so the moment the owner closed a booking out,
 * "bookings confirmed" on Results dropped, bookingConfirmPct fell,
 * a completed-only tenant read as no bookings at all (the
 * nothing-yet / booking-row gates sum requested+confirmed+declined),
 * and the emailed ROI booking count lost the booking — owner
 * surfaces disagreed about the same recorded booking.
 *
 * Fix class: completed/no_show are confirmed bookings that stood, so
 * they count with confirmed everywhere a stood-booking count is
 * shown. Declined stays its own bucket; cancelled (visitor dropped
 * it) counts nowhere, matching the funnel stage.
 */
describe('stood booking counts (dash1753)', () => {
  it('revenue funnel: completed/no_show count as confirmed, confirm pct holds', () => {
    const report = buildRevenueAttribution([], [
      { status: 'requested' },
      { status: 'confirmed' },
      { status: 'completed' },
      { status: 'no_show' },
      { status: 'declined' },
      { status: 'cancelled' },
    ]);
    expect(report.funnel.bookings).toEqual({ requested: 1, confirmed: 3, declined: 1 });
    expect(report.funnel.bookingConfirmPct).toBe(75);
  });

  it('revenue funnel: completed-only tenant still shows bookings', () => {
    const report = buildRevenueAttribution([], [
      { status: 'completed' },
      { status: 'no_show' },
    ]);
    expect(report.funnel.bookings).toEqual({ requested: 0, confirmed: 2, declined: 0 });
    expect(report.funnel.bookingConfirmPct).toBe(100);
    // Known-store gate unchanged: no booking counts leak.
    const gated = buildRevenueAttribution([], [{ status: 'completed' }], { includeBookings: false });
    expect(gated.funnel.bookings).toEqual({ requested: 0, confirmed: 0, declined: 0 });
    expect(gated.funnel.bookingConfirmPct).toBeNull();
  });

  it('copilot ROI: completed/no_show bookings still count, declined/cancelled do not', () => {
    const now = new Date();
    const lead = (id: string, status: string) => ({
      id, tenantId: 't', sessionId: `s-${id}`, qualificationStatus: 'sales_qualified',
      leadScore: 90, buyingIntent: 'high', source: 'chat',
      metadata: { bookingRequests: [{ id: `bk-${id}`, kind: 'appointment', status }] },
      createdAt: now.toISOString(), updatedAt: now.toISOString(),
    }) as any;
    const report = buildRoiReport({
      entries: [],
      leads: [
        lead('req', 'requested'),
        lead('conf', 'confirmed'),
        lead('done', 'completed'),
        lead('noshow', 'no_show'),
        lead('decl', 'declined'),
        lead('canc', 'cancelled'),
      ],
      periodDays: 30, avgDealValue: null, closeRatePct: null, monthlyCost: null,
      currency: 'USD', now,
    });
    expect(report.bookingRequests).toBe(4);
    const gated = buildRoiReport({
      entries: [], leads: [lead('done', 'completed')],
      periodDays: 30, avgDealValue: null, closeRatePct: null, monthlyCost: null,
      currency: 'USD', now, includeBookings: false,
    });
    expect(gated.bookingRequests).toBeNull();
  });
});
