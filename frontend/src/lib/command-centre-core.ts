// Command Centre analytics (Burhan pick A, 2026-12-30): rich
// middle-ground owner home. Pure derivations from data the
// dashboard already fetches — every figure is measured or null
// ("not measured yet"), never invented. Per-vertical: a store
// sees revenue/bought/cart, booking kinds see bookings, SaaS
// sees demos; the other kind's signals never render.
//
// Design slice (2027-01-01, BurFlow_dashboards.pdf pp.1-3): the
// same derivations also shape the design panels — live-agent
// banner, Orders/Visitors/Chats/Leads/Conversion KPI cards,
// visitor behaviour (page from→to, stayed, signal), drop-off
// funnel, live chats, recent orders/bookings, knowledge gaps,
// alerts and orders/bookings per day. Aggregate visitor data has
// no per-visitor rows, so behaviour rows are the recorded
// journeys with their visitor share, and "stayed" is the dwell
// distribution — never a fabricated individual journey. There is
// no daily orders series in any existing API, so orders-per-day
// is derived only where real dated requests exist (bookings /
// demo requests); a store gets null ("not connected"), not a
// visits chart wearing an orders label.

import { visitorFunnelRows } from './visitor-insights-core.ts';
import { visitorJourneyLabel, visitorDwellLabel } from './visitor-labels-core.ts';
import type { BusinessKind } from './business-kind-core.ts';

export type CommandKind = 'store' | 'booking' | 'saas' | 'unknown' | string;

export interface CommandVisitorInput {
  totalSessions?: number;
  dailySessions?: { date: string; sessions: number; pageViews: number }[];
  stages?: { type: string; sessions?: number; events?: number; count?: number }[];
  sequentialFunnel?: {
    type: string;
    sessions: number;
    conversionFromPreviousPct: number | null;
    conversionFromFirstPct: number | null;
  }[];
  orderFeed?: {
    orders: number;
    linkedOrders?: number;
    linkedSessions?: number;
    revenueByCurrency: { currency: string; amount: number; orders: number }[];
  } | null;
  /** Recorded outcomes from the same summary payload VisitorInsights
   *  reads: 'booking' stage = booking/demo requests recorded on
   *  leads. Absent stage = not measured, never a fabricated zero. */
  engagementFunnel?: { stages: { type: string; count: number }[] } | null;
  topPaths?: { path: string; pageType: string; views: number; sessions?: number }[];
  sources?: { source: string; sessions: number; pageViews: number; sharePct: number | null }[];
  dwellBuckets?: { bucket: string; exits: number; sessions: number; sharePct: number | null }[];
  /** Recorded page from→to journeys (aggregate counts only). */
  topJourneys?: { journey: string; sessions: number }[];
  comparison?: {
    totalSessionsDeltaPct: number | null;
    previous: { totalSessions: number };
  } | null;
}

/** One live/recent chat row, shaped by the page from the existing
 *  conversations API. No customer name exists on that payload, so
 *  the label stays an honest "Visitor" unless a name was recorded. */
export interface CommandLiveChat {
  id: string;
  label: string;
  snippet: string | null;
  status: 'needs-you' | 'active' | 'ended';
  at: string;
  href: string;
}

/** One recent order/booking/demo row from existing lead/booking
 *  APIs. Amount/status are recorded values or null ("—"). */
export interface CommandRecentOutcome {
  id: string;
  label: string;
  detail: string | null;
  amountLabel: string | null;
  statusLabel: string | null;
  href: string;
}

export interface CommandKnowledgeGap {
  question: string;
  askedTimes: number | null;
}

export interface CommandInboxAlert {
  id: string;
  kind: 'handoff' | 'unanswered' | 'followup' | 'booking' | 'order';
  title: string;
  detail: string;
  href: string;
  createdAt: string;
}

export interface CommandAnalyticsInput {
  totalSessions?: number;
  avgLeadScore?: number;
  leadScoreCount?: number;
  avgSentiment?: number | null;
  avgBuyingIntentRate?: number;
  qualificationCompletionRate?: number;
  escalationRate?: number;
  handoffRate?: number;
  avgTurns?: number;
  topCtaClicks?: { name: string; count: number; percentage: number }[];
  topObjections?: { name: string; count: number; percentage: number }[];
}

export interface CommandSessionInput {
  createdAt: string;
  funnelStage?: string;
  buyingIntentDetected?: boolean;
}

export interface CommandInput {
  kind: CommandKind;
  visitor?: CommandVisitorInput | null;
  analytics?: CommandAnalyticsInput | null;
  sessions?: CommandSessionInput[];
  /** State of the sessions list busy hours are derived from.
   *  Without it an empty list (still loading, or the read failed)
   *  rendered as "No chats yet" even when chats were recorded —
   *  a blank chart claiming zero (dash0153). */
  sessionsState?: 'loading' | 'error' | 'ready';
  groundedRate?: number | null;
  unanswered?: number | null;
  handoffWaiting?: number | null;
  /** Visitor summary load state, so panels say loading / could
   *  not load / no access instead of posing as zero traffic. */
  visitorState?: 'loading' | 'error' | 'ready' | 'no-access';
  /** Chat is installed on the website (onboarding dashboard).
   *  Null = not known yet; the banner never claims live on null. */
  widgetInstalled?: boolean | null;
  /** Chats with status=active right now (conversations API total).
   *  Null = could not be loaded. */
  activeChats?: number | null;
  liveChats?: CommandLiveChat[];
  liveChatsState?: 'loading' | 'error' | 'ready';
  recentOutcomes?: CommandRecentOutcome[];
  recentState?: 'loading' | 'error' | 'ready';
  knowledgeGapRows?: CommandKnowledgeGap[];
  knowledgeGapsState?: 'loading' | 'error' | 'ready' | 'no-access';
  inboxAlerts?: CommandInboxAlert[];
  inboxState?: 'loading' | 'error' | 'ready';
  /** Capped-count honesty note (booking/follow-up scan bound). */
  inboxTruncatedNote?: string | null;
  /** Dated booking/demo requests (requestedAt) for the per-day
   *  bars. Only booking/SaaS kinds pass these; a store has no
   *  dated order series, so its per-day panel stays unconnected. */
  outcomeDates?: string[];
  /** Total leads in the CRM (leads API), for the Leads card when
   *  the visitor window cannot supply the recorded-in-window count. */
  leadsTotal?: number | null;
  /** Chats in the last 7 days + whether that count is a floor
   *  (bounded session list), from the page's existing derivation. */
  chatsThisWeek?: number | null;
  chatsThisWeekIsFloor?: boolean;
  chatsPreviousWeek?: number | null;
  chatsWindowComplete?: boolean;
  dailyChats?: number[];
  /** Business-info readiness line for the knowledge panel footer. */
  knowledgeReadyLabel?: string | null;
  canTeach?: boolean;
}

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;
const pct = (part: number | null, whole: number | null): number | null =>
  part === null || whole === null || whole <= 0 ? null : Math.round((part / whole) * 1000) / 10;

export function outcomeLabel(kind: CommandKind): string {
  if (kind === 'store') return 'Bought';
  if (kind === 'saas') return 'Demo requests';
  if (kind === 'booking') return 'Bookings';
  return 'Outcomes';
}

/** Design KPI-card label for the outcome card (p.1 Orders,
 *  p.2 bookings for dentist/restaurant, leads for consultant).
 *  Unknown kind follows the recorded signal, like outcomeCount. */
export function outcomeCardLabel(kind: CommandKind, showRevenue: boolean): string {
  if (kind === 'store' || showRevenue) return 'Orders';
  if (kind === 'booking') return 'Bookings';
  if (kind === 'saas') return 'Demo requests';
  return 'Leads';
}

/** Intent wording per kind, mirroring business-kind-core
 *  intentLabel: a clinic/SaaS owner never reads "Buying intent". */
export function commandIntentLabel(kind: CommandKind): string {
  if (kind === 'booking') return 'Booking intent';
  if (kind === 'saas') return 'Demo intent';
  return 'Buying intent';
}

export interface CommandCentreView {
  outcomeLabel: string;
  /** The outcome KPI value for this kind: reported orders for a
   *  store, recorded booking/demo requests for booking/SaaS.
   *  Null = not measured (renders —), distinct from a real 0. */
  outcomeCount: number | null;
  intentLabel: string;
  showRevenue: boolean;
  revenue: { currency: string; amount: number; orders: number }[];
  revenuePerVisitor: { currency: string; amount: number } | null;
  linkedOrderSharePct: number | null;
  orders: number | null;
  visitors: number | null;
  chats: number | null;
  visitorToChatPct: number | null;
  chatToLeadPct: number | null;
  overallConversionPct: number | null;
  funnel: { type: string; sessions: number; fromPrevPct: number | null; fromFirstPct: number | null }[];
  biggestDrop: { from: string; to: string; dropPct: number } | null;
  agentAccuracyPct: number | null;
  resolvedWithoutHandoffPct: number | null;
  handoffRatePct: number | null;
  knowledgeGaps: number | null;
  topObjections: { name: string; count: number }[];
  cohorts: { source: string; sessions: number; sharePct: number | null }[];
  busyHours: { hour: number; chats: number }[];
  /** ready = bars from real timestamps; no-chats = measured zero;
   *  loading/unavailable = cannot tell yet — never pose as zero. */
  busyHoursState: 'ready' | 'no-chats' | 'loading' | 'unavailable';
  peakHour: number | null;
  productPerformance: { name: string; views: number }[];
  topCtas: { name: string; count: number }[];
  leadQuality: number | null;
  buyingIntentPct: number | null;
  sentiment: number | null;
  avgTurns: number | null;
  dwell: { bucket: string; sharePct: number | null }[];
  alerts: { level: 'action' | 'watch' | 'good'; text: string; href: string }[];
  // ── Design panels (pp.1-3) ──────────────────────────────
  outcomeCardLabel: string;
  /** Recorded leads inside the visitor window; null when the
   *  visitor summary is unavailable (card falls back to CRM total). */
  leadsRecorded: number | null;
  visitorsDeltaPct: number | null;
  /** Drop-off funnel with plain per-kind labels + share of visited. */
  designFunnel: { label: string; value: number; sharePct: number | null }[];
  /** Page from→to journeys with visitor count + share (signal). */
  journeys: { label: string; sessions: number; sharePct: number | null }[];
  /** Stayed distribution with plain bucket labels. */
  dwellRows: { label: string; exits: number; sharePct: number | null }[];
  liveChats: CommandLiveChat[];
  recentOutcomes: CommandRecentOutcome[];
  knowledgeGapRows: CommandKnowledgeGap[];
  /** Needs-you first: handoff, then unanswered (lost sales),
   *  then order/booking/follow-up. */
  inboxAlerts: CommandInboxAlert[];
  /** Last-7-days bars for bookings/demo requests; null for a
   *  store (no dated order series exists — not connected). */
  outcomePerDay: { label: string; count: number }[] | null;
  /** Daily visitor counts for the KPI sparkline (real series). */
  dailyVisitors: number[];
}

export function commandCentreView(input: CommandInput): CommandCentreView {
  const kind = input.kind || 'unknown';
  const v = input.visitor ?? null;
  const a = input.analytics ?? null;
  const sessions = input.sessions ?? [];
  const showRevenue = kind === 'store' || (kind === 'unknown' && !!v?.orderFeed);
  const revenue = showRevenue ? (v?.orderFeed?.revenueByCurrency ?? []) : [];
  const orders = showRevenue ? num(v?.orderFeed?.orders) : null;
  // Outcome KPI per kind (custdash Jan 1): booking/SaaS owners read
  // "Bookings/Demo requests —" forever because the KPI value was
  // the store orders count, nulled off-store, while the recorded
  // booking count sat unused in engagementFunnel. A known
  // booking/SaaS kind never falls back to orders (cross-type leak
  // in reverse); a store never counts the booking stage; unknown
  // follows whichever signal was actually recorded, orders first
  // when a feed exists (same rule as showRevenue).
  const bookingStage = v?.engagementFunnel?.stages.find((s) => s.type === 'booking');
  const recordedBookings = bookingStage ? num(bookingStage.count) : null;
  // dash0432: the store twin of the custdash booking fix. The
  // server purchase stage is feed orders PLUS lead-recorded sales
  // no feed order references (deduped) — the same count
  // VisitorInsights shows as Bought. Reading feed orders alone
  // left a store with only lead-recorded sales (no order feed
  // connected) at "Bought —"/0 while the panel below showed the
  // sale, and undercounted every mixed store. Legacy payload
  // without the stage falls back to feed orders.
  const purchaseStage = v?.engagementFunnel?.stages.find((s) => s.type === 'purchase');
  const recordedPurchases = purchaseStage ? num(purchaseStage.count) : null;
  const outcomeCount = kind === 'booking' || kind === 'saas'
    ? recordedBookings
    : kind === 'store' || showRevenue
      ? recordedPurchases ?? orders
      : (recordedPurchases ?? 0) > 0 && !((recordedBookings ?? 0) > 0)
        ? recordedPurchases
        : recordedBookings;
  const visitors = num(v?.totalSessions)
    ?? (v?.dailySessions ? v.dailySessions.reduce((s, d) => s + (num(d.sessions) ?? 0), 0) : null);
  const chats = num(a?.totalSessions) ?? (sessions.length ? sessions.length : null);

  const funnel = (v?.sequentialFunnel ?? []).map((s) => ({
    type: s.type,
    sessions: s.sessions,
    fromPrevPct: num(s.conversionFromPreviousPct),
    fromFirstPct: num(s.conversionFromFirstPct),
  }));
  let biggestDrop: CommandCentreView['biggestDrop'] = null;
  for (let i = 1; i < funnel.length; i++) {
    const p = funnel[i].fromPrevPct;
    if (p !== null && funnel[i - 1].sessions > 0) {
      const drop = Math.round((100 - p) * 10) / 10;
      if (!biggestDrop || drop > biggestDrop.dropPct) {
        biggestDrop = { from: funnel[i - 1].type, to: funnel[i].type, dropPct: drop };
      }
    }
  }

  const busy = Array.from({ length: 24 }, (_, hour) => ({ hour, chats: 0 }));
  let busySample = 0;
  for (const s of sessions) {
    const t = new Date(s.createdAt);
    if (!Number.isNaN(t.getTime())) { busy[t.getHours()].chats += 1; busySample += 1; }
  }
  const peak = busy.reduce((best, b) => (b.chats > best.chats ? b : best), busy[0]);
  // Empty bars are only a measured zero when the sessions read
  // actually succeeded AND no other signal says chats exist.
  // Sessions present but every timestamp unparseable, analytics
  // counting chats the list does not hold, or a failed/pending
  // read all mean "cannot tell", not "no chats yet".
  const busyHoursState: CommandCentreView['busyHoursState'] = busySample > 0
    ? 'ready'
    : input.sessionsState === 'loading'
      ? 'loading'
      : input.sessionsState === 'error' || sessions.length > 0 || (chats ?? 0) > 0
        ? 'unavailable'
        : 'no-chats';

  const escalation = num(a?.escalationRate);
  const handoff = num(a?.handoffRate);
  const leadQuality = a && (num(a.leadScoreCount) ?? 0) > 0 ? num(a.avgLeadScore) : null;

  const alerts: CommandCentreView['alerts'] = [];
  if ((input.handoffWaiting ?? 0) > 0) {
    alerts.push({ level: 'action', text: `${input.handoffWaiting} visitor${input.handoffWaiting === 1 ? '' : 's'} waiting for a human reply`, href: '/agent' });
  }
  if ((input.unanswered ?? 0) > 0) {
    alerts.push({ level: 'action', text: `${input.unanswered} question${input.unanswered === 1 ? '' : 's'} your agent could not answer — teach it once, it answers forever`, href: '/dashboard/unanswered' });
  }
  if (biggestDrop && biggestDrop.dropPct >= 60) {
    alerts.push({ level: 'watch', text: `Biggest drop: ${biggestDrop.dropPct}% leave between ${biggestDrop.from} and ${biggestDrop.to}`, href: '/dashboard/analytics' });
  }
  if (showRevenue && orders !== null && orders > 0 && (v?.orderFeed?.linkedOrders ?? 0) === 0) {
    alerts.push({ level: 'watch', text: 'Orders are recorded but none link back to a visitor yet — attribution will fill in as linked orders arrive', href: '/dashboard/analytics' });
  }
  if (input.groundedRate !== null && input.groundedRate !== undefined && input.groundedRate < 80 && (chats ?? 0) > 0) {
    alerts.push({ level: 'watch', text: `Agent accuracy is ${Math.round(input.groundedRate)}% — adding business info usually lifts it`, href: '/dashboard/knowledge' });
  }
  if (alerts.length === 0 && (chats ?? 0) > 0) {
    alerts.push({ level: 'good', text: 'Nothing needs you — agent is handling chats and no gaps are waiting', href: '/dashboard/conversations' });
  }

  // ── Design panels ───────────────────────────────────────
  const leadStage = v?.engagementFunnel?.stages.find((s) => s.type === 'lead');
  const leadsRecorded = v ? num(leadStage?.count) : null;
  const visitorsDeltaPct = num(v?.comparison?.totalSessionsDeltaPct);

  // Plain design labels over the shared per-kind funnel rows, so
  // cart/bought can never leak to a clinic and booking wording
  // never reaches a store (visitorFunnelRows owns that gating).
  const FUNNEL_LABELS: Record<string, string> = {
    'Visited your website': 'Visited',
    'Looked at a product': 'Viewed product',
    'Added to cart': 'Added to cart',
    'Looked at their cart': 'Viewed cart',
    'Reached checkout': 'Reached checkout',
    'Opened the chat': 'Opened chat',
    'Sent a message': 'Chatted',
    'Left their details / signed up': 'Shared details',
    'Shared their details': 'Shared details',
    'Asked to book': 'Asked to book',
    'Asked for a demo': 'Asked for a demo',
    'Bought (orders reported)': 'Bought',
    'Bought (sale recorded)': 'Bought',
  };
  const rawFunnel = v && (v.stages || v.engagementFunnel)
    ? visitorFunnelRows(
        {
          totalSessions: v.totalSessions,
          stages: (v.stages ?? []).map((st) => ({ type: st.type, sessions: st.sessions ?? st.events ?? st.count ?? 0 })),
          sequentialFunnel: v.sequentialFunnel,
          engagementFunnel: v.engagementFunnel,
          orderFeed: v.orderFeed,
        },
        (kind === 'store' || kind === 'booking' || kind === 'saas' ? kind : 'unknown') as BusinessKind,
      )
    : [];
  // Design funnel is five plain steps: visited → viewed → chatted
  // → intent (cart / shared details) → outcome. The full step list
  // stays on Analytics; here cart-view/checkout/opened-chat rows
  // would bury the drop-off story.
  const DESIGN_FUNNEL_KEEP = new Set([
    'Visited', 'Viewed product', 'Chatted', 'Added to cart',
    'Shared details', 'Asked to book', 'Asked for a demo', 'Bought',
  ]);
  const FUNNEL_ORDER = ['Visited', 'Viewed product', 'Chatted', 'Added to cart', 'Shared details', 'Asked to book', 'Asked for a demo', 'Bought'];
  const designFunnelAll = rawFunnel
    .map((r) => ({ label: FUNNEL_LABELS[r.label] ?? r.label, value: r.value }))
    .filter((r) => DESIGN_FUNNEL_KEEP.has(r.label))
    .sort((a, b) => FUNNEL_ORDER.indexOf(a.label) - FUNNEL_ORDER.indexOf(b.label));
  const funnelFirst = designFunnelAll[0]?.value ?? 0;
  const designFunnel = designFunnelAll.map((r) => ({
    ...r,
    sharePct: funnelFirst > 0 ? Math.round((r.value / funnelFirst) * 1000) / 10 : null,
  }));

  const journeys = (v?.topJourneys ?? []).slice(0, 5).map((j) => ({
    label: visitorJourneyLabel(j.journey),
    sessions: j.sessions,
    sharePct: pct(j.sessions, visitors),
  }));
  const dwellRows = (v?.dwellBuckets ?? [])
    .filter((d) => d.exits > 0)
    .map((d) => ({ label: visitorDwellLabel(d.bucket), exits: d.exits, sharePct: num(d.sharePct) }));

  const liveChats = [...(input.liveChats ?? [])]
    .sort((a, b) => {
      const rank = (s: CommandLiveChat['status']) => (s === 'needs-you' ? 0 : s === 'active' ? 1 : 2);
      return rank(a.status) - rank(b.status)
        || new Date(b.at).getTime() - new Date(a.at).getTime();
    })
    .slice(0, 4);
  const recentOutcomes = (input.recentOutcomes ?? []).slice(0, 4);
  const knowledgeGapRows = [...(input.knowledgeGapRows ?? [])]
    .sort((a, b) => (b.askedTimes ?? 0) - (a.askedTimes ?? 0))
    .slice(0, 3);

  const ALERT_RANK: Record<CommandInboxAlert['kind'], number> = {
    handoff: 0, unanswered: 1, order: 2, booking: 2, followup: 3,
  };
  // Per-kind honesty, same rule as the bell: a store never sees a
  // booking alert; booking/SaaS kinds never see an order alert.
  const inboxAlerts = (input.inboxAlerts ?? [])
    .filter((a) => (kind === 'store' ? a.kind !== 'booking'
      : kind === 'booking' || kind === 'saas' ? a.kind !== 'order' : true))
    .sort((a, b) => ALERT_RANK[a.kind] - ALERT_RANK[b.kind]
      || new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
    .slice(0, 5);

  // Bookings/demo requests per day from real request dates. A
  // store (or unknown kind with a feed) has no dated order series
  // in any existing API — null renders "not connected", never a
  // visits series relabelled as orders.
  let outcomePerDay: CommandCentreView['outcomePerDay'] = null;
  if ((kind === 'booking' || kind === 'saas') && input.outcomeDates) {
    const days: { label: string; count: number; key: string }[] = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setHours(0, 0, 0, 0);
      d.setDate(d.getDate() - i);
      days.push({
        label: d.toLocaleDateString(undefined, { weekday: 'short' }),
        count: 0,
        key: d.toDateString(),
      });
    }
    for (const iso of input.outcomeDates) {
      const t = new Date(iso);
      if (Number.isNaN(t.getTime())) continue;
      const slot = days.find((d) => d.key === t.toDateString());
      if (slot) slot.count += 1;
    }
    outcomePerDay = days.map(({ label, count }) => ({ label, count }));
  }

  const dailyVisitors = (v?.dailySessions ?? []).slice(-7).map((d) => d.sessions);

  return {
    outcomeLabel: outcomeLabel(kind),
    outcomeCount,
    intentLabel: commandIntentLabel(kind),
    showRevenue,
    revenue,
    revenuePerVisitor: revenue.length === 1 && visitors
      ? { currency: revenue[0].currency, amount: Math.round((revenue[0].amount / visitors) * 100) / 100 }
      : null,
    linkedOrderSharePct: pct(num(v?.orderFeed?.linkedOrders), orders),
    orders,
    visitors,
    chats,
    visitorToChatPct: pct(chats, visitors),
    chatToLeadPct: a && (num(a.totalSessions) ?? 0) > 0 ? num(a.qualificationCompletionRate) : null,
    overallConversionPct: funnel.length
      ? funnel[funnel.length - 1].fromFirstPct
      : pct(outcomeCount, visitors),
    funnel,
    biggestDrop,
    agentAccuracyPct: num(input.groundedRate),
    resolvedWithoutHandoffPct: escalation === null || (num(a?.totalSessions) ?? 0) === 0
      ? null
      : Math.max(0, Math.min(100, Math.round((100 - escalation) * 10) / 10)),
    handoffRatePct: handoff,
    knowledgeGaps: num(input.unanswered),
    topObjections: (a?.topObjections ?? []).slice(0, 5).map((o) => ({ name: o.name, count: o.count })),
    cohorts: (v?.sources ?? []).slice(0, 6).map((s) => ({ source: s.source, sessions: s.sessions, sharePct: num(s.sharePct) })),
    busyHours: busy,
    busyHoursState,
    peakHour: peak.chats > 0 ? peak.hour : null,
    productPerformance: (v?.topPaths ?? [])
      .filter((p) => /product|service|menu|listing/i.test(p.pageType) || /product|service|menu/i.test(p.path))
      .slice(0, 5)
      .map((p) => ({ name: p.path, views: p.views })),
    topCtas: (a?.topCtaClicks ?? []).slice(0, 5).map((c) => ({ name: c.name, count: c.count })),
    leadQuality,
    buyingIntentPct: a && (num(a.totalSessions) ?? 0) > 0 ? num(a.avgBuyingIntentRate) : null,
    sentiment: num(a?.avgSentiment),
    avgTurns: a && (num(a.totalSessions) ?? 0) > 0 ? num(a.avgTurns) : null,
    dwell: (v?.dwellBuckets ?? []).map((d) => ({ bucket: d.bucket, sharePct: num(d.sharePct) })),
    alerts,
    outcomeCardLabel: outcomeCardLabel(kind, showRevenue),
    leadsRecorded,
    visitorsDeltaPct,
    designFunnel,
    journeys,
    dwellRows,
    liveChats,
    recentOutcomes,
    knowledgeGapRows,
    inboxAlerts,
    outcomePerDay,
    dailyVisitors,
  };
}

export function hourLabel(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  if (h === 0) return '12am';
  if (h === 12) return '12pm';
  return h < 12 ? `${h}am` : `${h - 12}pm`;
}
