/**
 * Revenue attribution / ROI centre.
 *
 * Honesty rules:
 * - This report is lead-based: assisted revenue is only ever what the
 *   team (or their own system via the lead webhook) explicitly recorded
 *   on a lead as metadata.revenue { amount, currency }. Store orders
 *   reported to the order feed count in the visitor funnel's "Bought"
 *   row, not here, unless they also reference a lead with recorded
 *   revenue. Nothing is estimated from lead scores, prices mentioned
 *   in chat, or booking counts.
 * - Amounts in different currencies are never summed together.
 * - No ad/agent cost is recorded anywhere, so an ROI multiple cannot be
 *   computed; the report says so (roi: null) instead of inventing one.
 *   What it does show is recorded assisted revenue, coverage (how many
 *   leads carry a recorded value) and the funnel those values came from.
 */

export interface RecordedRevenue {
  amount: number;
  currency: string;
  source: 'manual' | 'webhook';
  recordedAt: string;
  recordedBy: string | null;
}

export interface AttributionLead {
  id: string;
  source?: string | null;
  qualificationStatus?: string | null;
  createdAt: string;
  metadata?: Record<string, unknown> | null;
}

export interface AttributionBooking {
  status: string;
  kind?: string | null;
  /** When the booking was requested (serializeBooking falls back to
   *  the lead's createdAt); period attribution keys off this. */
  requestedAt?: string | null;
  createdAt?: string | null;
}

const MAX_AMOUNT = 1_000_000_000;

/** Validate a revenue payload from the dashboard or webhook. */
export function validateRevenueInput(
  input: unknown,
): { revenue: { amount: number; currency: string } } | { error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { error: 'revenue must be an object with amount and currency' };
  }
  const { amount, currency } = input as Record<string, unknown>;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount > MAX_AMOUNT) {
    return { error: 'revenue.amount must be a number greater than 0' };
  }
  if (typeof currency !== 'string' || !/^[A-Za-z]{3}$/.test(currency.trim())) {
    return { error: 'revenue.currency must be a 3-letter currency code, e.g. USD' };
  }
  return {
    revenue: {
      amount: Math.round(amount * 100) / 100,
      currency: currency.trim().toUpperCase(),
    },
  };
}

/** Read a stored revenue record off lead metadata; malformed records count as none. */
export function recordedRevenue(lead: AttributionLead): RecordedRevenue | null {
  const raw = (lead.metadata as any)?.revenue;
  if (!raw || typeof raw !== 'object') return null;
  const checked = validateRevenueInput(raw);
  if ('error' in checked) return null;
  return {
    ...checked.revenue,
    source: raw.source === 'webhook' ? 'webhook' : 'manual',
    recordedAt: typeof raw.recordedAt === 'string' ? raw.recordedAt : lead.createdAt,
    recordedBy: typeof raw.recordedBy === 'string' ? raw.recordedBy : null,
  };
}

function round2(n: number): number { return Math.round(n * 100) / 100; }
function pct(part: number, whole: number): number | null {
  return whole > 0 ? Math.round((part / whole) * 1000) / 10 : null;
}

export function buildRevenueAttribution(
  leads: AttributionLead[],
  bookings: AttributionBooking[],
  options: {
    startDate?: string; endDate?: string; truncated?: boolean;
    /** dash1053-dec29: leads actually loaded vs the tenant's full
     *  lead total, so the dashboard can name the newest-N-of-M cut
     *  instead of a bare truncated flag it rendered only under the
     *  sales-by-source section. */
    scannedLeads?: number; totalLeads?: number;
    /** False for a known store: booking/demo counts are an
     *  appointment signal and must not leak into its ROI funnel
     *  (same server gate as the engagement funnel booking stage).
     *  Recorded lead revenue itself is generic CRM value and stays. */
    includeBookings?: boolean;
  } = {},
) {
  const inPeriod = (iso: string) =>
    (!options.startDate || iso.slice(0, 10) >= options.startDate) &&
    (!options.endDate || iso.slice(0, 10) <= options.endDate);
  const periodLeads = leads.filter((lead) => inPeriod(lead.createdAt));

  // A recorded sale belongs to the period it was recorded in
  // (dash0353), same attribution as bookings above (sup2032) and
  // the visitor funnel's Bought stage: filtering revenue by lead
  // creation dropped a December sale recorded on a November lead
  // (the normal record-an-outcome flow) from December entirely,
  // and counted a January-recorded sale on a December lead as
  // December's. Lead / qualified counts stay period-cohort counts.
  // Legacy revenue without recordedAt falls back to lead creation
  // (recordedRevenue); a garbage recordedAt is claimed by no
  // period — lexicographic compare would sort 'not-a-date' after
  // every ISO start date (sup0032-dash). No period = all-time.
  const revenueInPeriod = (recordedAt: string) => {
    if (!options.startDate && !options.endDate) return true;
    if (!/^\d{4}-\d{2}-\d{2}/.test(recordedAt) || !Number.isFinite(Date.parse(recordedAt))) return false;
    return inPeriod(recordedAt);
  };
  const entries = leads
    .map((lead) => ({ lead, revenue: recordedRevenue(lead) }))
    .filter((e): e is { lead: AttributionLead; revenue: RecordedRevenue } =>
      e.revenue !== null && revenueInPeriod(e.revenue.recordedAt));

  const byCurrency = new Map<string, number[]>();
  for (const { revenue } of entries) {
    const list = byCurrency.get(revenue.currency) || [];
    list.push(revenue.amount);
    byCurrency.set(revenue.currency, list);
  }
  const currencies = [...byCurrency.entries()]
    .map(([currency, amounts]) => ({
      currency,
      assistedRevenue: round2(amounts.reduce((a, b) => a + b, 0)),
      recordedDeals: amounts.length,
      averageDeal: round2(amounts.reduce((a, b) => a + b, 0) / amounts.length),
      largestDeal: round2(Math.max(...amounts)),
    }))
    .sort((a, b) => b.assistedRevenue - a.assistedRevenue);

  const bySourceMap = new Map<string, { source: string; leads: number; recordedDeals: number; totals: Map<string, number> }>();
  for (const lead of periodLeads) {
    const source = lead.source || 'unknown';
    const row = bySourceMap.get(source) || { source, leads: 0, recordedDeals: 0, totals: new Map() };
    row.leads += 1;
    bySourceMap.set(source, row);
  }
  for (const { lead, revenue } of entries) {
    // dash0353: a deal recorded in the period can sit on a lead
    // created before it, whose source may have no period-cohort
    // row yet — create it (leads: 0 for this period) instead of
    // crashing or dropping the deal from its source.
    const source = lead.source || 'unknown';
    const row = bySourceMap.get(source)
      || { source, leads: 0, recordedDeals: 0, totals: new Map<string, number>() };
    bySourceMap.set(source, row);
    row.recordedDeals += 1;
    row.totals.set(revenue.currency, round2((row.totals.get(revenue.currency) || 0) + revenue.amount));
  }
  const bySource = [...bySourceMap.values()]
    .map((row) => ({
      source: row.source,
      leads: row.leads,
      recordedDeals: row.recordedDeals,
      assistedRevenueByCurrency: [...row.totals.entries()].map(([currency, amount]) => ({ currency, amount })),
    }))
    .sort((a, b) => b.leads - a.leads);

  const qualified = periodLeads.filter((l) => l.qualificationStatus === 'sales_qualified').length;
  // A booking belongs to the period it was requested in (sup2032),
  // same attribution as the visitor funnel's booking stage: leads
  // were period-filtered but bookings counted all-time, so a period
  // report showed another period's confirmed/declined bookings and
  // confirm %. No period set = all-time, dateless legacy rows
  // included; with a period, a booking with no timestamp cannot be
  // claimed for it. The route always supplies requestedAt (falling
  // back to lead creation), so real bookings are never dateless.
  const visibleBookings = options.includeBookings === false
    ? []
    : bookings.filter((b) => inPeriod(b.requestedAt || b.createdAt || ''));
  // Completed / no_show are confirmed bookings that stood (the
  // lifecycle closes confirmed -> completed/no_show): counting only
  // status === 'confirmed' made a booking vanish from this funnel
  // the moment the owner closed it out, while the visitor funnel's
  // booking stage (dash2232) and the bookings list still showed it.
  // Cancelled counts nowhere, matching that stage.
  const bookingCounts = {
    requested: visibleBookings.filter((b) => b.status === 'requested').length,
    confirmed: visibleBookings.filter(
      (b) => b.status === 'confirmed' || b.status === 'completed' || b.status === 'no_show',
    ).length,
    declined: visibleBookings.filter((b) => b.status === 'declined').length,
  };

  return {
    period: { startDate: options.startDate || null, endDate: options.endDate || null },
    truncated: options.truncated === true,
    // Only a usable pair ships; anything else is null so the
    // dashboard falls back to the flag wording, never invents.
    scannedLeads: Number.isInteger(options.scannedLeads) && (options.scannedLeads as number) >= 0
      && Number.isInteger(options.totalLeads)
      && (options.totalLeads as number) >= (options.scannedLeads as number)
      ? options.scannedLeads
      : null,
    totalLeads: Number.isInteger(options.scannedLeads) && (options.scannedLeads as number) >= 0
      && Number.isInteger(options.totalLeads)
      && (options.totalLeads as number) >= (options.scannedLeads as number)
      ? options.totalLeads
      : null,
    funnel: {
      leads: periodLeads.length,
      salesQualified: qualified,
      salesQualifiedPct: pct(qualified, periodLeads.length),
      bookings: bookingCounts,
      bookingConfirmPct: pct(bookingCounts.confirmed, bookingCounts.confirmed + bookingCounts.declined),
      recordedDeals: entries.length,
      // Deals recorded in the period are not a subset of leads
      // created in it (dash0353): past the cohort the ratio is
      // not a coverage percent — refuse it, never print >100%.
      revenueCoveragePct: entries.length <= periodLeads.length
        ? pct(entries.length, periodLeads.length)
        : null,
    },
    currencies,
    bySource,
    recentRecorded: entries
      .slice()
      .sort((a, b) => b.revenue.recordedAt.localeCompare(a.revenue.recordedAt))
      .slice(0, 20)
      .map(({ lead, revenue }) => ({
        leadId: lead.id,
        amount: revenue.amount,
        currency: revenue.currency,
        source: revenue.source,
        recordedAt: revenue.recordedAt,
      })),
    roi: null,
    roiNote:
      'Assisted revenue counts only values your team recorded on leads (or sent via the lead webhook); ' +
      'orders reported to the store order feed count in the visitor funnel, and unrecorded sales are not estimated. ' +
      'An ROI multiple needs a recorded cost, which is not tracked yet, so none is shown.',
  };
}
