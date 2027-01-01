// Command Centre analytics (Burhan pick A, 2026-12-30): rich
// middle-ground owner home. Pure derivations from data the
// dashboard already fetches — every figure is measured or null
// ("not measured yet"), never invented. Per-vertical: a store
// sees revenue/bought/cart, booking kinds see bookings, SaaS
// sees demos; the other kind's signals never render.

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
  };
}

export function hourLabel(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  if (h === 0) return '12am';
  if (h === 12) return '12pm';
  return h < 12 ? `${h}am` : `${h - 12}pm`;
}
