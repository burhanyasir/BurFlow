import { shouldShowBookingRow, shouldShowBoughtRow, shouldShowStoreRows, type BusinessKind } from './business-kind-core.ts';
import { visitorPageLabel, visitorJourneyLabel } from './visitor-labels-core.ts';

/**
 * Row shaping for the VisitorInsights panel (Home compact +
 * Analytics full), pure so it is unit-testable with `node --test`.
 *
 * Exit pages ("last page before leaving") and common journeys
 * (page from→to) are core visitor-behaviour signals, so they show
 * on compact Home too — compact only shortens the lists (top 3
 * instead of 5/4), it never hides the sections. Per-type safety is
 * server-side: the summary already filters/masks commerce paths
 * for known booking/SaaS kinds, so rendering these rows cannot
 * leak a cart/checkout page to a clinic/SaaS owner.
 */
export interface VisitorExitJourneySummary {
  exitPages?: { path: string; sessions: number }[] | null;
  topJourneys?: { journey: string; sessions: number }[] | null;
}

export function visitorExitJourneyRows(
  v: VisitorExitJourneySummary,
  compact: boolean,
): {
  exit: { label: string; value: number }[];
  journeys: { label: string; value: number }[];
} {
  return {
    exit: (v.exitPages || []).slice(0, compact ? 3 : 5)
      .map((p) => ({ label: visitorPageLabel(p.path), value: p.sessions })),
    journeys: (v.topJourneys || []).slice(0, compact ? 3 : 4)
      .map((j) => ({ label: visitorJourneyLabel(j.journey), value: j.sessions })),
  };
}

/**
 * Visitor window choices (dash-customer-dec30). The funnel API
 * clamps days to 1..90; the panel offers exactly these three so
 * every label can name the window it actually fetched. Anything
 * else normalizes to 30 — never a window labels did not agree on.
 */
export const VISITOR_WINDOW_DAYS = [7, 30, 90] as const;
export type VisitorWindowDays = (typeof VISITOR_WINDOW_DAYS)[number];

export function normalizeVisitorWindowDays(value: unknown): VisitorWindowDays {
  return value === 7 || value === 90 ? value : 30;
}

/**
 * Daily visitors chart window (dash0453-dec29). The summary API
 * ships every day the selected window touches (window+1 buckets,
 * dash1432) so the chart can account for the headline; panels
 * slice to the last 14 days for legibility — but never past the
 * selected window, or a 7-day title would sit over a 14-day chart.
 * That cut must be named in the heading — under a "visits in the
 * last 30 days" title an unlabelled 14-day chart silently sums to
 * less than the headline whenever a visit landed 15-30 days ago.
 * The heading names the days actually charted (a short legacy
 * series never claims 14), and an all-zero tail still returns a
 * chart: traffic that stopped is measured zero the owner must
 * see, not a section that vanishes. No daily data at all returns
 * null (no section).
 */
export function visitorDailyChart(
  dailySessions: { date: string; sessions: number; pageViews: number }[] | null | undefined,
  windowDays: number = 30,
): {
  days: { date: string; sessions: number; pageViews: number; label: string }[];
  heading: string;
} | null {
  if (!dailySessions || dailySessions.length === 0) return null;
  // Fasttrack: bare day numbers ("30, 31, 1, 2") hide the month
  // boundary — label the first bar and every month change.
  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const sliceDays = Math.min(14, Math.max(1, Math.floor(windowDays) || 30) + 1);
  const days = dailySessions.slice(-sliceDays).map((d, i, all) => {
    const day = String(Number(d.date.slice(8, 10)) || d.date.slice(8));
    const month = MONTHS[Number(d.date.slice(5, 7)) - 1];
    const label = month && (i === 0 || d.date.slice(0, 7) !== all[i - 1].date.slice(0, 7))
      ? `${day} ${month}` : day;
    return { ...d, label };
  });
  return {
    days,
    heading: `Visitors each day — last ${days.length} day${days.length === 1 ? '' : 's'}`,
  };
}

/**
 * Coverage note for a presentation-cut list (dash0953): the API
 * ships the top 10 entry/exit/most-viewed pages and top 8
 * journeys, the panel slices again to 5/3 (journeys 4/3), and the
 * headings ("First page they landed on", "Common journeys") read
 * as the complete list — the same silent cut sources already
 * disclose with "top N of M". With the shipped distinct total the
 * note names top N of M exactly; on a legacy payload without one
 * it says "at least" the shipped count rather than inventing an
 * exact M the backend cap may already have cut past. Nothing cut
 * (or nothing shown) renders nothing. Totals are computed server-
 * side after the per-kind commerce gate, so the note can never
 * count a gated cart/checkout page for a clinic/SaaS owner.
 *
 * dash0853-dec29: when the scan behind the total was truncated
 * (journeysTruncated for entry/exit/journeys, topPathsTruncated
 * for most-viewed), M itself is only a floor — it counts distinct
 * pages/journeys in the newest scanned activity, and older
 * activity can hold distinct entries it never saw. The note must
 * say "at least M" then, and must not go silent when shown == M:
 * a truncated scan cannot prove the list complete. The separate
 * truncation note ("counts may be lower") does not cure an exact
 * M printed under the list itself.
 */
export function visitorListCoverageNote(
  shown: number,
  shipped: number,
  total: number | null | undefined,
  noun: string,
  totalIsFloor?: boolean | null,
): string | null {
  if (!Number.isFinite(shown) || shown <= 0) return null;
  if (typeof total === 'number' && Number.isFinite(total) && total >= shipped) {
    if (totalIsFloor) {
      return `Showing the top ${shown} of at least ${total.toLocaleString('en-US')} ${noun}.`;
    }
    return total > shown
      ? `Showing the top ${shown} of ${total.toLocaleString('en-US')} ${noun}.`
      : null;
  }
  return shipped > shown || totalIsFloor
    ? `Showing the top ${shown} of at least ${Math.max(shipped, shown).toLocaleString('en-US')} ${noun}.`
    : null;
}

/**
 * dash1353: monthly usage history is capped at the newest 12 months
 * server-side (UsageRepository.listByTenant limit 12, period DESC).
 * Both billing and owner payloads now ship the full month total
 * beside the page; disclose the cut exactly, stay silent when the
 * history is complete, and never invent a total on a legacy/corrupt
 * payload (missing, non-integer, or total below shown).
 */
export function usageHistoryCoverageNote(
  shown: number,
  total: number | null | undefined,
): string | null {
  if (!Number.isInteger(shown) || shown <= 0) return null;
  if (typeof total !== 'number' || !Number.isInteger(total)) return null;
  return total > shown
    ? `Showing the newest ${shown} of ${total.toLocaleString('en-US')} months. Older months are not shown.`
    : null;
}

/**
 * dash1453: the limit in force in a past month is recorded nowhere
 * (no per-period plan is stored), so a usage-history row may only
 * show quota / percent / status when it IS the current period the
 * payload names — a quota stamped on any other month is today's
 * plan re-judging history after an upgrade or downgrade. Legacy
 * payloads without currentPeriod prove no basis, so they show
 * conversations only; corrupt quota/percent render nothing rather
 * than NaN%. Status thresholds preserve the page's existing
 * labels/tones for the current month.
 */
export interface UsageHistoryQuotaView {
  quotaLabel: string | null;
  percentLabel: string | null;
  statusLabel: string | null;
  statusTone: 'success' | 'warning' | 'error' | null;
}

export function usageHistoryQuotaView(
  item: {
    month?: unknown;
    quota?: number | null;
    percent?: number | null;
  } | null | undefined,
  currentPeriod: string | null | undefined,
): UsageHistoryQuotaView {
  const none: UsageHistoryQuotaView = {
    quotaLabel: null, percentLabel: null, statusLabel: null, statusTone: null,
  };
  if (!item || typeof currentPeriod !== 'string' || item.month !== currentPeriod) {
    return none;
  }
  const { quota, percent } = item;
  if (typeof quota !== 'number' || !Number.isFinite(quota) || quota <= 0) return none;
  if (typeof percent !== 'number' || !Number.isFinite(percent) || percent < 0) return none;
  return {
    quotaLabel: quota.toLocaleString('en-US'),
    percentLabel: `${percent.toFixed(1)}%`,
    statusLabel: percent >= 100 ? 'Over limit' : percent >= 80 ? 'Near limit' : 'Within limit',
    statusTone: percent >= 90 ? 'error' : percent >= 80 ? 'warning' : 'success',
  };
}

/**
 * dash0653-dec29: payment history is capped at the newest 20
 * invoices + 20 payments server-side (findByTenant limit 20,
 * created_at DESC). The route now ships both full totals beside the
 * page; name each cut separately, stay silent when a side is
 * complete, and never invent a total on a legacy/corrupt payload
 * (missing, non-integer, or total below shown).
 */
export function paymentHistoryCoverageNote(
  invoicesShown: number,
  invoicesTotal: number | null | undefined,
  paymentsShown: number,
  paymentsTotal: number | null | undefined,
): string | null {
  const cut = (shown: number, total: number | null | undefined, noun: string) =>
    Number.isInteger(shown) && shown > 0
    && typeof total === 'number' && Number.isInteger(total) && total > shown
      ? `the newest ${shown} of ${total.toLocaleString('en-US')} ${noun}`
      : null;
  const parts = [
    cut(invoicesShown, invoicesTotal, 'invoices'),
    cut(paymentsShown, paymentsTotal, 'payments'),
  ].filter((p): p is string => p !== null);
  return parts.length > 0
    ? `Showing ${parts.join(' and ')}. Older records are not shown.`
    : null;
}

/**
 * dash1053-dec29: revenue attribution loads only the newest
 * 10,000 leads server-side (searchLeads created_at DESC) and
 * ships truncated past it, but Results rendered that flag only
 * under the sales-by-source section — absent exactly when no
 * loaded lead had a recorded deal, so the leads/revenue tiles
 * read as exact totals with older leads silently excluded.
 * The route now ships scanned/total leads beside the flag;
 * name the cut exactly, stay honest without numbers on a
 * legacy payload, silent when complete. Amounts are positive
 * by validation, so capped lead/deal/revenue counts are floors.
 */
export function revenueScanCoverageNote(
  revenue: {
    truncated?: boolean | null;
    scannedLeads?: number | null;
    totalLeads?: number | null;
  } | null | undefined,
): string | null {
  if (!revenue) return null;
  const scanned = revenue.scannedLeads;
  const total = revenue.totalLeads;
  if (typeof scanned === 'number' && Number.isInteger(scanned) && scanned > 0
    && typeof total === 'number' && Number.isInteger(total) && total > scanned) {
    return `Lead and recorded-revenue numbers below cover your newest ${scanned.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} leads only — older leads are not included, so they may be lower than the real totals.`;
  }
  if (revenue.truncated === true) {
    return 'Lead and recorded-revenue numbers below cover your newest leads only — older leads are not included, so they may be lower than the real totals.';
  }
  return null;
}

/**
 * Recorded-deal money for the Results tiles (dash1153). The owner
 * records an exact amount and the API sums it to the cent, so the
 * tile must reconcile with the deals recorded: whole-unit rounding
 * read A$59.95 as "A$60", A$159.90 as "A$160" (breaking the capped
 * floor '+' — rounding up claims more loaded than was), and a
 * sub-0.50 deal as "A$0" beside "1 recorded deal". Cents show when
 * present, whole amounts stay clean (no invented ".00"), and
 * zero-decimal currencies keep Intl's own fraction digits.
 * Non-finite amounts read unavailable, never a made-up number.
 */
export function formatRecordedMoney(amount: number, currency: string): string {
  if (!Number.isFinite(amount)) return '—';
  try {
    // Pad cents to the currency's own digits when present
    // (159.90, 0.40 — never a bare 159.9 beside recorded deals);
    // whole amounts and zero-decimal currencies stay whole.
    const digits = new Intl.NumberFormat(undefined, { style: 'currency', currency })
      .resolvedOptions().maximumFractionDigits ?? 2;
    return new Intl.NumberFormat(undefined, {
      style: 'currency', currency,
      minimumFractionDigits: Number.isInteger(amount) ? 0 : digits,
      maximumFractionDigits: digits,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
  }
}

/** Scan-coverage fields the analytics/insights APIs ship beside
 *  their aggregates (sup0432): the backend scans the newest 5,000
 *  chats (conversation-scan.ts), so past that bound every rate and
 *  count covers scannedConversations of totalConversations only. */
export interface ConversationScanCoverage {
  scannedConversations?: number | null;
  totalConversations?: number | null;
  sampled?: boolean | null;
  truncated?: boolean | null;
  /** dash1232: scanned chats longer than the per-conversation
   *  message window; only their first messages were counted. */
  messageCappedConversations?: number | null;
  perConversationMessageLimit?: number | null;
}

/**
 * Coverage note for the bounded conversation scan (dash1032).
 * Only the Results page rendered the shipped scanned/total; Home
 * and Executive overview showed the same capped aggregates (lead
 * rate, stage funnel, qualification/confidence/handoff KPIs) as
 * exact, and Insights bannered a vague "newest chats only" with
 * no numbers. With usable counts the note names newest N of M
 * (the numbers alone prove the cut, flags or not); with only the
 * sampled/truncated flag it stays honest without inventing — or
 * blanking — counts. A complete scan (including exactly at the
 * bound) renders nothing.
 */
export function conversationScanCoverageNote(
  scan: ConversationScanCoverage | null | undefined,
  subject: string,
): string | null {
  if (!scan) return null;
  const scanned = scan.scannedConversations;
  const total = scan.totalConversations;
  const countsUsable =
    typeof scanned === 'number' && Number.isFinite(scanned) && scanned >= 0 &&
    typeof total === 'number' && Number.isFinite(total) && total >= scanned;
  // dash1232: per-conversation message window. Only a usable
  // capped count with its shipped limit prints — legacy/corrupt
  // payloads invent nothing, and capped can never exceed scanned.
  const capped = scan.messageCappedConversations;
  const limit = scan.perConversationMessageLimit;
  const cappedUsable =
    typeof capped === 'number' && Number.isInteger(capped) && capped > 0 &&
    typeof limit === 'number' && Number.isInteger(limit) && limit > 0 &&
    (!countsUsable || capped <= (scanned as number));
  const cappedClause = cappedUsable
    ? `only the first ${(limit as number).toLocaleString('en-US')} messages of ${(capped as number).toLocaleString('en-US')} very long chat${capped === 1 ? '' : 's'} — later messages in those chats are not included`
    : null;
  if (countsUsable && (total as number) > (scanned as number)) {
    const base = `${subject} cover your newest ${(scanned as number).toLocaleString('en-US')} of ${(total as number).toLocaleString('en-US')} chats only — older chats are not included`;
    return cappedClause
      ? `${base}, and count ${cappedClause}, so the numbers are not full totals.`
      : `${base}, so the numbers are not full totals.`;
  }
  if (scan.truncated === true || scan.sampled === true) {
    const base = `${subject} cover your newest chats only — older chats are not included`;
    return cappedClause
      ? `${base}, and count ${cappedClause}, so the numbers are not full totals.`
      : `${base}, so the numbers are not full totals.`;
  }
  if (cappedClause) {
    return `${subject} count ${cappedClause}, so the numbers are not full totals.`;
  }
  return null;
}

export interface ProactiveHelpSummaryInput {
  shown: number;
  clicked: number;
  dismissed: number;
  clickRatePct?: number | null;
  dismissRatePct?: number | null;
  /** Distinct visitors behind the prompt events (dash2053);
   *  absent on legacy payloads, which label events as prompts. */
  shownSessions?: number | null;
  clickedSessions?: number | null;
  dismissedSessions?: number | null;
  clickVisitorRatePct?: number | null;
  dismissVisitorRatePct?: number | null;
  variants?: {
    variant: 'a' | 'b' | 'unassigned';
    shown: number;
    clicked: number;
    dismissed: number;
    clickRatePct: number | null;
    dismissRatePct: number | null;
  }[] | null;
  leadingVariant?: 'a' | 'b' | null;
  minShownForLeader?: number;
}

function pctLabel(part: number, whole: number, serverPct?: number | null): string {
  // dash1953: an explicit server null is a refused rate (opened/
  // dismissed past shown in-window), not a missing value to
  // recompute — `??` resurrected it as a capped 100%. Only an
  // absent field (legacy payload) computes locally, and that
  // computation refuses part > whole the same way.
  const pct = serverPct !== undefined
    ? serverPct
    : (whole > 0 && part <= whole ? Math.round((part / whole) * 1000) / 10 : null);
  if (pct == null) return String(part);
  const rounded = Math.min(100, Math.max(0, pct));
  return `${part} · ${Number.isInteger(rounded) ? rounded : rounded.toFixed(1)}%`;
}

/**
 * Proactive help-prompt results (shown / opened / dismissed) from
 * the aggregate the API already returns. Kind-neutral wording, so
 * the same section is honest for a store, clinic and SaaS owner —
 * no buy/book/demo signal crosses types. Compact Home keeps the
 * totals; the A/B split is a full-report extra, and a leader is
 * named only when the server named one (its minimum-shown gate),
 * never inferred here from a handful of clicks. Nothing recorded
 * renders nothing — a fake "0 prompts" would read as measured.
 */
export function proactiveHelpSummary(
  proactive: ProactiveHelpSummaryInput | null | undefined,
  compact: boolean,
): {
  rows: { label: string; value: number; display: string }[];
  variantNote: string | null;
} | null {
  if (!proactive) return null;
  const { shown, clicked, dismissed } = proactive;
  if (shown <= 0 && clicked <= 0 && dismissed <= 0) return null;
  // dash2053: shown/clicked/dismissed are prompt EVENTS — one
  // visitor shown the prompt on three pages read as three
  // "Visitors who opened it". Only the server's distinct-session
  // counts earn the visitors label (with a "Visitors who saw it"
  // row so the visitor-rate denominator is visible); a legacy
  // payload without them, all-zero sessions beside real events
  // (session hash missing on stored rows — distinct unknown, not
  // zero), or corrupt counts past their event totals fall back to
  // honest prompt-event labels. Counts exact either way.
  const distinct = (sessions: number | null | undefined, events: number) =>
    typeof sessions === 'number' && Number.isInteger(sessions)
    && sessions >= 0 && sessions <= events
      ? sessions
      : null;
  const shownVisitors = distinct(proactive.shownSessions, shown);
  const clickedVisitors = distinct(proactive.clickedSessions, clicked);
  const dismissedVisitors = distinct(proactive.dismissedSessions, dismissed);
  const hasVisitors = shownVisitors !== null && clickedVisitors !== null
    && dismissedVisitors !== null
    && shownVisitors + clickedVisitors + dismissedVisitors > 0;
  const rows = hasVisitors
    ? [
        { label: 'Help prompts shown', value: shown, display: String(shown) },
        { label: 'Visitors who saw it', value: shownVisitors, display: String(shownVisitors) },
        {
          label: 'Visitors who opened it',
          value: clickedVisitors,
          display: pctLabel(clickedVisitors, shownVisitors, proactive.clickVisitorRatePct),
        },
        {
          label: 'Visitors who dismissed it',
          value: dismissedVisitors,
          display: pctLabel(dismissedVisitors, shownVisitors, proactive.dismissVisitorRatePct),
        },
      ]
    : [
        { label: 'Help prompts shown', value: shown, display: String(shown) },
        {
          label: 'Help prompts opened',
          value: clicked,
          display: pctLabel(clicked, shown, proactive.clickRatePct),
        },
        {
          label: 'Help prompts dismissed',
          value: dismissed,
          display: pctLabel(dismissed, shown, proactive.dismissRatePct),
        },
      ];
  if (compact) return { rows, variantNote: null };
  const parts = (proactive.variants || [])
    .filter((v) => v.shown > 0 || v.clicked > 0 || v.dismissed > 0)
    .map((v) => {
      const name = v.variant === 'unassigned'
        ? 'Earlier prompts'
        : `Version ${v.variant.toUpperCase()}`;
      const opened = v.clickRatePct != null ? ` (${pctLabel(v.clicked, v.shown, v.clickRatePct).split(' · ')[1]})` : '';
      const dismissedPct = v.dismissRatePct != null ? ` (${pctLabel(v.dismissed, v.shown, v.dismissRatePct).split(' · ')[1]})` : '';
      return `${name}: ${v.shown} shown · ${v.clicked} opened${opened} · ${v.dismissed} dismissed${dismissedPct}`;
    });
  if (parts.length === 0) return { rows, variantNote: null };
  const hasVersions = (proactive.variants || []).some(
    (v) => v.variant !== 'unassigned' && v.shown > 0,
  );
  const leader = proactive.leadingVariant
    ? ` Version ${proactive.leadingVariant.toUpperCase()} is getting more opens so far.`
    : hasVersions
      ? ' Not enough prompts yet to say which version works better.'
      : '';
  return { rows, variantNote: `${parts.join(' · ')}.${leader}` };
}

export interface OrderFeedRevenueSummary {
  orders: number;
  revenueByCurrency?: { currency: string; amount: number; orders: number }[] | null;
}

/**
 * Reported order revenue line, from the order-feed aggregate the
 * API already returns. Follows the Bought row gate exactly: a
 * store always may see it, unknown kind only with a recorded
 * sale, booking/SaaS never. Amounts are shown per currency as
 * recorded (code + 2dp, no invented symbol or FX conversion), and
 * nothing renders when no positive revenue was reported — a fake
 * "AUD 0.00" would read as measured zero sales.
 */
export function orderFeedRevenueLabel(
  orderFeed: OrderFeedRevenueSummary | null | undefined,
  kind: BusinessKind,
  recordedPurchases: number,
  windowDays: number = 30,
): string | null {
  if (!orderFeed || !shouldShowBoughtRow(kind, recordedPurchases)) return null;
  const parts = (orderFeed.revenueByCurrency || [])
    .filter((r) => r.amount > 0 && r.orders > 0)
    .map((r) => `${r.currency} ${r.amount.toFixed(2)} (${r.orders} order${r.orders === 1 ? '' : 's'})`);
  if (parts.length === 0) return null;
  return `Reported order revenue in the last ${normalizeVisitorWindowDays(windowDays)} days: ${parts.join(' · ')}.`;
}

export interface VisitorActivitySummary {
  totalSessions?: number | null;
  dailySessions?: { sessions: number; pageViews: number }[] | null;
  stages?: { type: string; sessions: number }[] | null;
  engagementFunnel?: { stages: { type: string; count: number }[] } | null;
  orderFeed?: {
    orders: number;
    revenueByCurrency?: { amount: number; orders: number }[] | null;
  } | null;
  proactive?: { shown: number; clicked: number; dismissed: number } | null;
  comparison?: { previous: { totalSessions: number } } | null;
}

/**
 * Any real recorded visitor/bought activity in the summary, for
 * empty-state gates. Home/Results used to decide "nothing yet"
 * from chats (+ docs/visits) only, so a store whose order feed
 * already reported bought/revenue — or a site with recorded
 * leads/bookings/help prompts but no chats yet — was shown a
 * fresh-start screen and the visitor panel (the only place
 * bought, revenue and the order-feed connect panel live) never
 * rendered. Previous-window visits count too: an all-quiet
 * current window after a busy one is a decline the trend panel
 * must show, not "no results". This only decides whether the
 * panel renders; per-type row gates inside it are unchanged, so
 * a stray commerce count can never surface a bought/cart row to
 * a booking/SaaS owner.
 */
export function visitorHasRecordedActivity(
  v: VisitorActivitySummary | null | undefined,
): boolean {
  if (!v) return false;
  if ((v.totalSessions ?? 0) > 0) return true;
  if ((v.dailySessions || []).some((d) => d.sessions > 0 || d.pageViews > 0)) return true;
  if ((v.stages || []).some((s) => s.sessions > 0)) return true;
  if ((v.engagementFunnel?.stages || []).some((s) => s.count > 0)) return true;
  if ((v.orderFeed?.orders ?? 0) > 0) return true;
  if ((v.orderFeed?.revenueByCurrency || []).some((r) => r.amount > 0 && r.orders > 0)) return true;
  const p = v.proactive;
  if (p && (p.shown > 0 || p.clicked > 0 || p.dismissed > 0)) return true;
  if ((v.comparison?.previous.totalSessions ?? 0) > 0) return true;
  return false;
}

export interface RevenueActivitySummary {
  funnel: {
    leads: number;
    recordedDeals: number;
    bookings: { requested: number; confirmed: number; declined: number };
  };
  currencies?: { assistedRevenue: number; recordedDeals: number }[] | null;
  bySource?: { leads: number; recordedDeals: number }[] | null;
}

/**
 * Results-page "No results yet" gate: true only when every source
 * the page shows has loaded successfully and recorded nothing —
 * chats, visitor/bought activity and revenue attribution. A
 * loading or failed source never claims nothing-yet (the claim
 * would flip, or hide real bought/leads, once it lands).
 */
export function analyticsNothingYet(input: {
  totalChats: number;
  visitorLoading: boolean;
  visitorError: boolean;
  visitor: VisitorActivitySummary | null | undefined;
  revenue: RevenueActivitySummary | null | undefined;
  revenueError: boolean;
}): boolean {
  if (input.totalChats > 0) return false;
  if (input.visitorLoading || input.visitorError) return false;
  if (visitorHasRecordedActivity(input.visitor)) return false;
  // Revenue still loading or failed: never claim nothing-yet —
  // the full page shows its loading/error + retry instead.
  if (!input.revenue) return false;
  const f = input.revenue.funnel;
  if (f.leads > 0 || f.recordedDeals > 0) return false;
  if (f.bookings.requested > 0 || f.bookings.confirmed > 0 || f.bookings.declined > 0) return false;
  if ((input.revenue.currencies || []).some((c) => c.assistedRevenue > 0 || c.recordedDeals > 0)) return false;
  if ((input.revenue.bySource || []).some((s) => s.leads > 0 || s.recordedDeals > 0)) return false;
  return true;
}

export interface RecordedOutcomeSummary {
  engagementFunnel?: { stages: { type: string; count: number }[] } | null;
  orderFeed?: { orders: number } | null;
}

/**
 * Recorded outcomes (leads / bookings / bought) for the panel's
 * zero-visit branch. These counts come from leads + the order feed,
 * independent of visitor sessions, so a store with lead-recorded
 * sales, a clinic with bookings, or any site with leads can have
 * real outcomes while totalSessions is still 0 — the branch used
 * to show only "No visits recorded yet" and hide every one of them
 * (the revenue line covers feed orders with positive amounts only).
 * Labels and per-kind gates match funnelRows exactly: booking/SaaS
 * never get a bought row, a store never gets a booking row, and
 * unknown kind is rescued only by an actually recorded outcome.
 * Zero counts render no row — nothing here invents activity.
 */
export function recordedOutcomeRows(
  v: RecordedOutcomeSummary | null | undefined,
  kind: BusinessKind,
): { label: string; value: number }[] {
  if (!v) return [];
  const recorded = (type: string) =>
    v.engagementFunnel?.stages.find((s) => s.type === type)?.count ?? 0;
  const rows: { label: string; value: number }[] = [];
  if (recorded('lead') > 0) {
    rows.push({
      label: kind === 'store' ? 'Left their details / signed up' : 'Shared their details',
      value: recorded('lead'),
    });
  }
  if (recorded('booking') > 0 && shouldShowBookingRow(kind, recorded('booking'))) {
    rows.push({
      label: kind === 'saas' ? 'Asked for a demo' : 'Asked to book',
      value: recorded('booking'),
    });
  }
  if (recorded('purchase') > 0 && shouldShowBoughtRow(kind, recorded('purchase'))) {
    rows.push({
      label: (v.orderFeed?.orders ?? 0) > 0
        ? 'Bought (orders reported)'
        : 'Bought (sale recorded)',
      value: recorded('purchase'),
    });
  }
  return rows;
}

export interface VisitorTrendComparison {
  days: number;
  current: { totalSessions: number; stages: { type: string; sessions: number }[] };
  previous: { totalSessions: number; stages: { type: string; sessions: number }[] };
  stageDeltas: { type: string; sessionsDelta: number; sessionsDeltaPct: number | null }[];
  totalSessionsDelta: number;
  totalSessionsDeltaPct: number | null;
}

const TREND_STAGE_LABELS: Record<string, string> = {
  page_view: 'Visited your website',
  product_view: 'Looked at a product',
  add_to_cart: 'Added to cart',
  checkout_view: 'Reached checkout',
  widget_open: 'Opened the chat',
  message_sent: 'Sent a message',
};
const TREND_COMMERCE_STAGES = new Set(['product_view', 'add_to_cart', 'checkout_view']);

function signed(n: number): string {
  return n > 0 ? `+${n}` : n < 0 ? `−${Math.abs(n)}` : '0';
}
function signedPct(pct: number): string {
  const abs = Math.abs(pct);
  const text = Number.isInteger(abs) ? String(abs) : abs.toFixed(1);
  return pct > 0 ? `+${text}%` : pct < 0 ? `−${text}%` : '0%';
}

/**
 * Change vs the previous equal-length window, from the comparison
 * the API already returns (it previously rendered only the old
 * total, so up/down was invisible). Compact Home gets the visits
 * headline; the full report adds per-stage change. Commerce
 * stages follow the exact store-rows gate — a known booking/SaaS
 * owner never sees product/cart/checkout trend rows even if a
 * stray API payload carried them, unknown kind only with recorded
 * store events. No baseline (previous window empty) states that
 * plainly instead of inventing a percentage; nothing in either
 * window renders nothing. Bought/revenue are not visitor stages
 * and never appear here.
 */
export function visitorTrendSummary(
  comparison: VisitorTrendComparison | null | undefined,
  kind: BusinessKind,
  recordedStoreEvents: number,
  compact: boolean,
): { headline: string; rows: { label: string; display: string }[] } | null {
  if (!comparison) return null;
  const { current, previous, totalSessionsDelta: delta, totalSessionsDeltaPct: deltaPct } = comparison;
  if (current.totalSessions <= 0 && previous.totalSessions <= 0) return null;
  const window = `the ${comparison.days} days before`;
  const headline = previous.totalSessions <= 0
    ? `No visits in ${window}, so there is nothing to compare yet.`
    : delta === 0
      ? `Visits are the same as ${window}.`
      : `Visits are ${delta > 0 ? 'up' : 'down'} ${Math.abs(delta)}`
        + `${deltaPct != null ? ` (${signedPct(deltaPct)})` : ''} on ${window}.`;
  if (compact) return { headline, rows: [] };
  const store = shouldShowStoreRows(kind, recordedStoreEvents);
  const sessionsOf = (w: { stages: { type: string; sessions: number }[] }, type: string) =>
    w.stages.find((s) => s.type === type)?.sessions ?? 0;
  const rows = Object.keys(TREND_STAGE_LABELS)
    .filter((type) => store || !TREND_COMMERCE_STAGES.has(type))
    .map((type) => {
      const now = sessionsOf(current, type);
      const was = sessionsOf(previous, type);
      const d = comparison.stageDeltas.find((s) => s.type === type);
      const change = now === was
        ? 'no change'
        : `${signed(d?.sessionsDelta ?? now - was)}`
          + `${d?.sessionsDeltaPct != null ? ` · ${signedPct(d.sessionsDeltaPct)}` : ''}`;
      return { label: TREND_STAGE_LABELS[type], display: `${now} (was ${was}, ${change})`, now, was };
    })
    .filter((r) => r.now > 0 || r.was > 0)
    .map(({ label, display }) => ({ label, display }));
  return { headline, rows };
}

export interface VisitorFunnelRowsSummary {
  totalSessions?: number | null;
  stages: { type: string; sessions: number }[];
  sequentialFunnel?: { type: string; sessions: number }[] | null;
  engagementFunnel?: { stages: { type: string; count: number }[] } | null;
  orderFeed?: { orders: number } | null;
}

/** Recorded product/cart/checkout sessions in the window. */
export function visitorStoreEventTotal(v: VisitorFunnelRowsSummary): number {
  const stage = (type: string) => v.stages.find((s) => s.type === type)?.sessions ?? 0;
  return stage('product_view') + stage('add_to_cart')
    + stage('cart_view') + stage('checkout_view');
}

/**
 * The VisitorInsights "how far visitors got" rows, pure so the
 * per-kind gating is unit-testable (it previously lived untested
 * inside the component). Unknown kind still shows the cart rows
 * when store events were actually recorded — symmetric with the
 * booking-row rescue. Known booking/saas kinds never show cart or
 * bought rows, even if a stray payload carried commerce/purchase
 * counts (defence in depth behind the server-side gate); a store
 * never shows the booking row. Sequential milestone counts win for
 * product/cart/checkout (a milestone after a visit counts even when
 * an earlier one was skipped — quick-add / buy-now); cart_view is
 * not a sequential stage
 * (requiring a cart-page view before checkout would drop
 * direct-to-checkout sessions), so that row counts sessions that
 * viewed their cart, from the stage totals. Feed orders are named
 * as orders, not generic sales.
 */
export function visitorFunnelRows(
  v: VisitorFunnelRowsSummary,
  kind: BusinessKind,
): { label: string; value: number; note?: string }[] {
  const store = shouldShowStoreRows(kind, visitorStoreEventTotal(v));
  const stage = (type: string) => v.stages.find((s) => s.type === type)?.sessions ?? 0;
  const recorded = (type: string) =>
    v.engagementFunnel?.stages.find((s) => s.type === type)?.count ?? 0;
  const rows: { label: string; value: number; note?: string }[] = [
    { label: 'Visited your website', value: stage('page_view') || v.totalSessions || 0 },
  ];
  if (store) {
    const seq = (type: string) => v.sequentialFunnel?.find((s) => s.type === type)?.sessions;
    rows.push(
      { label: 'Looked at a product', value: seq('product_view') ?? stage('product_view') },
      { label: 'Added to cart', value: seq('add_to_cart') ?? stage('add_to_cart') },
      { label: 'Looked at their cart', value: stage('cart_view') },
      { label: 'Reached checkout', value: seq('checkout_view') ?? stage('checkout_view') },
    );
  }
  rows.push(
    { label: 'Opened the chat', value: stage('widget_open') },
    { label: 'Sent a message', value: stage('message_sent') },
    { label: store ? 'Left their details / signed up' : 'Shared their details', value: recorded('lead'), note: 'recorded' },
  );
  if (shouldShowBookingRow(kind, recorded('booking'))) {
    rows.push({ label: kind === 'saas' ? 'Asked for a demo' : 'Asked to book', value: recorded('booking'), note: 'recorded' });
  }
  if (shouldShowBoughtRow(kind, recorded('purchase'))) {
    const feedOrders = v.orderFeed?.orders ?? 0;
    rows.push({
      label: feedOrders > 0 ? 'Bought (orders reported)' : 'Bought (sale recorded)',
      value: recorded('purchase'),
      note: 'recorded',
    });
  }
  return rows;
}

export interface VisitorTruncationSummary {
  sequentialTruncated?: boolean | null;
  sequentialScannedEvents?: number | null;
  sequentialTotalEvents?: number | null;
  journeysTruncated?: boolean | null;
  journeysScannedEvents?: number | null;
  journeysTotalEvents?: number | null;
  topPathsTruncated?: boolean | null;
  topPathsScannedGroups?: number | null;
  topPathsTotalGroups?: number | null;
  sourcesTruncated?: boolean | null;
  sourcesScannedGroups?: number | null;
  sourcesTotalGroups?: number | null;
  engagementFunnel?: {
    recordedTruncated?: boolean | null;
    recordedScannedLeads?: number | null;
    recordedTotalLeads?: number | null;
    sequentialTruncated?: boolean | null;
    sequentialScannedEvents?: number | null;
    sequentialTotalEvents?: number | null;
  } | null;
  orderFeed?: {
    truncated?: boolean | null;
    scannedEvents?: number | null;
    totalEvents?: number | null;
    preWindowScannedEvents?: number | null;
    preWindowTotalEvents?: number | null;
  } | null;
}

/**
 * Honest partial-count note for every bounded scan behind the
 * visitor summary (dash0753), shared by the tenant panel and the
 * owner-powers surface so the two can never drift. The recorded
 * lead scan ships scanned/total, so the note names exactly how
 * much was covered — the old line ("may undercount slightly") was
 * false at scale and implied even the exact lead count was
 * partial. A legacy payload without numbers stays honest without
 * inventing any. The order-feed scans ship scanned/total too
 * (sup0832, in-window and pre-window named separately), as do the
 * sequential step scan and the journey scan (hunt0953, named
 * separately so the owner can tell step counts from entry/exit/
 * journey counts; a visit spanning the journey cut is left out
 * rather than shown from the middle, hunt0753), and the bounded
 * most-viewed-pages aggregate
 * (sup1032, scanned/total page entries), and the bounded
 * visitor-source aggregate (sup0832-dash, scanned/total source
 * groups; shown shares are of all page-view visits, so past the
 * cap they do not add up to the whole mix). Order-feed
 * truncation names orders only when the
 * payload carries an order feed (store/unknown server-side), so no
 * commerce wording reaches a booking/SaaS owner. Complete data
 * renders nothing.
 */
export function visitorTruncationNote(
  v: VisitorTruncationSummary | null | undefined,
): string | null {
  if (!v) return null;
  const parts: string[] = [];
  const funnel = v.engagementFunnel;
  if (funnel?.recordedTruncated) {
    const scanned = funnel.recordedScannedLeads;
    const total = funnel.recordedTotalLeads;
    if (typeof scanned === 'number' && typeof total === 'number'
      && scanned > 0 && total > scanned) {
      parts.push(
        `Busy period — some recorded counts cover only the newest ${scanned.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} leads active in this period, so they may be lower than the real totals. The lead count itself is exact.`,
      );
    } else {
      parts.push(
        'Busy period — some recorded counts cover only the newest leads active in this period, so they may be lower than the real totals.',
      );
    }
  }
  if (v.orderFeed?.truncated) {
    // sup0832: both bounded order scans ship scanned/total. Name
    // whichever actually cut events off; a legacy payload without
    // numbers stays honest without inventing any.
    const feed = v.orderFeed;
    const scanned = feed.scannedEvents;
    const total = feed.totalEvents;
    const preScanned = feed.preWindowScannedEvents;
    const preTotal = feed.preWindowTotalEvents;
    let named = false;
    if (typeof scanned === 'number' && typeof total === 'number'
      && scanned > 0 && total > scanned) {
      parts.push(
        `Reported order counts cover only the newest ${scanned.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} reported order events in this period, so they may be lower than the real totals.`,
      );
      named = true;
    }
    if (typeof preScanned === 'number' && typeof preTotal === 'number'
      && preScanned > 0 && preTotal > preScanned) {
      parts.push(
        `Order history before this period covers only the newest ${preScanned.toLocaleString('en-US')} of ${preTotal.toLocaleString('en-US')} earlier reported order events, so an order already counted before this period may be counted again here.`,
      );
      named = true;
    }
    if (!named) {
      parts.push(
        'Reported order counts cover only the newest reported orders, so they may be lower than the real totals.',
      );
    }
  }
  if (v.sequentialTruncated || funnel?.sequentialTruncated) {
    // hunt0953: the sequential scan ships scanned/total (top level,
    // repeated on the engagement funnel). Name the coverage; a
    // legacy payload without numbers stays honest without
    // inventing any.
    const scanned = v.sequentialScannedEvents ?? funnel?.sequentialScannedEvents;
    const total = v.sequentialTotalEvents ?? funnel?.sequentialTotalEvents;
    if (typeof scanned === 'number' && typeof total === 'number'
      && scanned > 0 && total > scanned) {
      parts.push(
        `Busy period — visitor step counts cover only the newest ${scanned.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} visitor step events in this period, so they may be lower than the real totals.`,
      );
    } else {
      parts.push(
        'Busy period — visitor step counts cover only the newest visitor activity in this period, so they may be lower than the real totals.',
      );
    }
  }
  if (v.journeysTruncated) {
    const scanned = v.journeysScannedEvents;
    const total = v.journeysTotalEvents;
    if (typeof scanned === 'number' && typeof total === 'number'
      && scanned > 0 && total > scanned) {
      parts.push(
        `Entry, exit and journey counts cover only the newest ${scanned.toLocaleString('en-US')} of ${total.toLocaleString('en-US')} page view and exit events in this period. A visit that started before that cut is left out rather than shown from the middle, so these counts may be lower than the real totals.`,
      );
    } else {
      parts.push(
        'Entry, exit and journey counts cover only the newest page views and exits in this period. A visit that started before that cut is left out rather than shown from the middle, so these counts may be lower than the real totals.',
      );
    }
  }
  if (v.topPathsTruncated) {
    // sup1032: the most-viewed ranking is built from the 1,000
    // most-viewed raw page entries before address variants merge,
    // so past the cap a variant-split page may undercount or miss
    // the ranking. Name the coverage; a legacy payload without
    // numbers stays honest without inventing any.
    const scanned = v.topPathsScannedGroups;
    const total = v.topPathsTotalGroups;
    if (typeof scanned === 'number' && typeof total === 'number'
      && scanned > 0 && total > scanned) {
      parts.push(
        `Most-viewed pages are ranked from the ${scanned.toLocaleString('en-US')} most-viewed of ${total.toLocaleString('en-US')} page entries in this period, so a page outside that set is missing from the ranking and a page reached through many address variants may show fewer views than it really got.`,
      );
    } else {
      parts.push(
        'Most-viewed pages are ranked from only the most-viewed page entries in this period, so a less-viewed page may be missing from the ranking.',
      );
    }
  }
  if (v.sourcesTruncated) {
    // sup0832-dash: the source list is built from the 20
    // most-visited raw source groups, while each share is of all
    // page-view visits — past the cap the shown shares silently
    // summed below the whole mix. Name the coverage; a legacy
    // payload without numbers stays honest without inventing any.
    const scanned = v.sourcesScannedGroups;
    const total = v.sourcesTotalGroups;
    if (typeof scanned === 'number' && typeof total === 'number'
      && scanned > 0 && total > scanned) {
      parts.push(
        `Visitor sources show the ${scanned.toLocaleString('en-US')} most-visited of ${total.toLocaleString('en-US')} source groups in this period, so a less-visited source is missing from the list and the shown shares do not add up to the whole mix.`,
      );
    } else {
      parts.push(
        'Visitor sources show only the most-visited source groups in this period, so a less-visited source may be missing from the list.',
      );
    }
  }
  return parts.length > 0 ? parts.join(' ') : null;
}

/**
 * Insight trend-table labelling (dash1353). Each compared period
 * is half the requested window (15d vs 15d at the default 30),
 * but the table said only "this period / previous" beside 30-day
 * notes its counts could never reconcile with; the intent-rate
 * row is a percent rendered as a bare count; and every increase
 * rendered green, so more human handoffs read as good news. The
 * API now ships the window lengths and each row's unit/polarity;
 * these helpers label from that payload only — a legacy payload
 * without them invents no window and keeps the bare value.
 */
export function insightTrendPeriodLabel(
  currentDays: number | null | undefined,
  previousDays: number | null | undefined,
): string | null {
  const usable = (d: number | null | undefined): d is number =>
    typeof d === 'number' && Number.isInteger(d) && d > 0;
  if (!usable(currentDays) || !usable(previousDays)) return null;
  const days = (d: number) => `${d} day${d === 1 ? '' : 's'}`;
  return `Last ${days(currentDays)} compared with the ${days(previousDays)} before.`;
}

export function insightTrendValueLabel(
  value: number,
  unit: 'count' | 'percent' | 'average' | null | undefined,
): string {
  const text = value.toLocaleString('en-US');
  return unit === 'percent' ? `${text}%` : text;
}

/** Change-cell tone: null is the refused zero-base percent,
 *  rendered "New" — good news only when up is good. */
export function insightTrendChangeTone(
  change: number | null,
  lowerIsBetter: boolean | null | undefined,
): 'success' | 'error' | 'muted' {
  if (change === 0) return 'muted';
  const up = change === null || change > 0;
  return up !== (lowerIsBetter === true) ? 'success' : 'error';
}
