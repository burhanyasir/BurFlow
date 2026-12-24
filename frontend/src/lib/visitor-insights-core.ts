import { shouldShowBoughtRow, type BusinessKind } from './business-kind-core.ts';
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

export interface ProactiveHelpSummaryInput {
  shown: number;
  clicked: number;
  dismissed: number;
  clickRatePct?: number | null;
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
  const pct = serverPct ?? (whole > 0 ? Math.min(100, Math.round((part / whole) * 1000) / 10) : null);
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
  const rows = [
    { label: 'Help prompts shown', value: shown, display: String(shown) },
    {
      label: 'Visitors who opened it',
      value: clicked,
      display: pctLabel(clicked, shown, proactive.clickRatePct),
    },
    {
      label: 'Visitors who dismissed it',
      value: dismissed,
      display: pctLabel(dismissed, shown),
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
): string | null {
  if (!orderFeed || !shouldShowBoughtRow(kind, recordedPurchases)) return null;
  const parts = (orderFeed.revenueByCurrency || [])
    .filter((r) => r.amount > 0 && r.orders > 0)
    .map((r) => `${r.currency} ${r.amount.toFixed(2)} (${r.orders} order${r.orders === 1 ? '' : 's'})`);
  if (parts.length === 0) return null;
  return `Reported order revenue in the last 30 days: ${parts.join(' · ')}.`;
}
