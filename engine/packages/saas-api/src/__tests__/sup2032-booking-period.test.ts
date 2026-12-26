import { describe, it, expect } from 'vitest';
import { buildRevenueAttribution } from '../services/revenue-attribution';
import { buildRoiReport } from '../services/copilot-autopilot';

/**
 * sup2032 — period booking counts used lead age / all-time, not the
 * booking's own requestedAt, so owner surfaces disagreed.
 *
 * The visitor funnel's booking stage already attributes a booking to
 * the window in which it was requested (requestedAt >= since, old
 * leads included via the updated_at scan). But:
 *  - revenue attribution filtered leads by period yet counted EVERY
 *    booking ever recorded in that period's funnel, so a January
 *    report showed last year's confirmed/declined bookings and a
 *    bookingConfirmPct from another period entirely;
 *  - the copilot ROI report ("Last N days") only looked at leads
 *    CREATED in the period, so a returning visitor (old lead) who
 *    booked yesterday was missing, while a booking requested before
 *    the period on a fresh/imported lead counted as this period's.
 *
 * Fix class: a booking belongs to the period it was requested in
 * (requestedAt, falling back to the lead's createdAt when the
 * request carries no timestamp — same fallback serializeBooking and
 * the visitor funnel use), on both surfaces. No period = all-time,
 * unchanged; the known-store gate is unchanged.
 */
describe('booking period attribution (sup2032)', () => {
  it('revenue funnel: only bookings requested inside the period count', () => {
    const report = buildRevenueAttribution([], [
      { status: 'confirmed', requestedAt: '2026-11-20T10:00:00Z' }, // before
      { status: 'confirmed', requestedAt: '2026-12-10T10:00:00Z' }, // inside
      { status: 'declined', requestedAt: '2026-12-12T10:00:00Z' }, // inside
      { status: 'requested', requestedAt: '2027-01-05T10:00:00Z' }, // after
    ] as any, { startDate: '2026-12-01', endDate: '2026-12-31' });
    expect(report.funnel.bookings).toEqual({ requested: 0, confirmed: 1, declined: 1 });
    expect(report.funnel.bookingConfirmPct).toBe(50);
  });

  it('revenue funnel: no period keeps all-time bookings, dateless legacy rows included', () => {
    const report = buildRevenueAttribution([], [
      { status: 'confirmed', requestedAt: '2025-01-01T10:00:00Z' },
      { status: 'declined' },
    ] as any);
    expect(report.funnel.bookings).toEqual({ requested: 0, confirmed: 1, declined: 1 });
    // Known-store gate unchanged even with a period set.
    const gated = buildRevenueAttribution([], [
      { status: 'confirmed', requestedAt: '2026-12-10T10:00:00Z' },
    ] as any, { startDate: '2026-12-01', endDate: '2026-12-31', includeBookings: false });
    expect(gated.funnel.bookings).toEqual({ requested: 0, confirmed: 0, declined: 0 });
  });

  const now = new Date('2026-12-26T12:00:00Z');
  const lead = (id: string, createdAt: string, booking: Record<string, unknown>) => ({
    id, tenantId: 't', sessionId: `s-${id}`, qualificationStatus: 'sales_qualified',
    leadScore: 90, buyingIntent: 'high', source: 'chat',
    metadata: { bookingRequests: [{ id: `bk-${id}`, kind: 'appointment', ...booking }] },
    createdAt, updatedAt: now.toISOString(),
  }) as any;
  const roi = (leads: any[]) => buildRoiReport({
    entries: [], leads, periodDays: 7,
    avgDealValue: null, closeRatePct: null, monthlyCost: null,
    currency: 'USD', now,
  });

  it('copilot ROI: returning visitor (old lead) who booked in the period counts', () => {
    const report = roi([
      lead('old', '2026-10-27T12:00:00Z', { status: 'confirmed', requestedAt: '2026-12-25T12:00:00Z' }),
    ]);
    expect(report.bookingRequests).toBe(1);
    // The lead itself is still a period-cohort count: not a new lead.
    expect(report.leads).toBe(0);
  });

  it('copilot ROI: booking requested before the period does not count as this period\'s', () => {
    const report = roi([
      lead('fresh', '2026-12-25T12:00:00Z', { status: 'confirmed', requestedAt: '2026-11-26T12:00:00Z' }),
    ]);
    expect(report.bookingRequests).toBe(0);
  });

  it('copilot ROI: booking without requestedAt falls back to lead creation', () => {
    const report = roi([
      lead('legacy', '2026-12-25T12:00:00Z', { status: 'completed' }),
      lead('legacy-old', '2026-10-27T12:00:00Z', { status: 'completed' }),
    ]);
    expect(report.bookingRequests).toBe(1);
  });
});
