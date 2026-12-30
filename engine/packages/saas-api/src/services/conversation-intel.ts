import { Conversation, Message, Lead } from '@conversation-engine/saas-core';
import { crmOf, type LeadCrm } from './lead-crm';
import { explainLeadScore, type LeadScoring } from './lead-scoring';
import { intentWordForKind, type BusinessKind } from './order-feed';

/**
 * Lightweight conversation-intelligence derivation for the SaaS API.
 *
 * The pipeline-orchestrator persists per-turn intelligence memory and derives
 * hasIntel/persona/funnelStage from it. The SaaS API stores raw conversations +
 * messages only, so these fields are derived on read from the stored transcript
 * (turn counts, buying-intent keywords, objection keywords) and from captured
 * leads (real leadScore / buyingIntent). Everything here is computed — nothing
 * is hardcoded, so the Analytics dashboard reflects actual tenant data.
 */

export interface ConversationIntel {
  turnCount: number;
  hasIntel: boolean;
  persona: string;
  funnelStage: string;
  buyingIntentDetected: boolean;
  buyingIntentReason: string | null;
  customerTemperature: string;
  trustLevel: string;
  objections: string[];
}

export interface EnrichedSession {
  sessionId: string;
  tenantId: string;
  createdAt: string;
  updatedAt: string;
  stateMachine: string;
  sequenceCounter: number;
  turnCount: number;
  persona: string;
  funnelStage: string;
  currentStage: string;
  customerTemperature: string;
  trustLevel: string;
  buyingIntentDetected: boolean;
  buyingIntentReason: string | null;
  hasIntel: boolean;
  status: string;
  owner: string | null;
  flagged: boolean;
  archived: boolean;
  tags: string[];
  objections: string[];
}

/** Ever handed to a human (dash1253): currently held, or handed
 *  back/closed after a takeover. Release clears takeoverAt, so
 *  lastTakeoverAt is the historical record; counting current-held
 *  only made owner handoff numbers drop as chats were handled. */
export function wasHandedToHuman(conversation: Conversation): boolean {
  return conversation.sessionState === 'human_takeover'
    || !!conversation.takeoverAt || !!conversation.lastTakeoverAt;
}

export interface AnalyticsEntry {
  conversation: Conversation;
  messages: Message[];
  lead: Lead | null;
}

export interface ObjectionStat {
  name: string;
  count: number;
  percentage: number;
}

export interface StageDist {
  stage: string;
  count: number;
  percentage: number;
}

/** Shape matches the frontend AnalyticsResponse contract. */
export interface TenantAnalyticsPayload {
  totalSessions: number;
  avgConversationScore: number;
  avgLeadScore: number;
  /** How many leads the average is over; 0 = not measured, show — not 0. */
  leadScoreCount: number;
  /** Not measured: always null until a sentiment signal exists. */
  avgSentiment: number | null;
  avgBuyingIntentRate: number;
  topObjections: ObjectionStat[];
  /** Distinct concern kinds before the top-5 cap (dash1153): the
   *  dashboard discloses "top 5 of M" instead of silently hiding
   *  the 6th concern kind. Equals topObjections.length when complete. */
  topObjectionsTotal: number;
  topCtaClicks: { name: string; count: number; percentage: number }[];
  /** Distinct tapped-button kinds before any cap; agrees with the list. */
  topCtaClicksTotal: number;
  mostCommonFunnelEntry: string;
  mostCommonFunnelExit: string;
  qualificationCompletionRate: number;
  avgTurns: number;
  escalationRate: number;
  handoffRate: number;
  stageDistribution: StageDist[];
}

const BUYING_INTENT_PATTERNS: { regex: RegExp; label: string }[] = [
  { regex: /\b(price|pricing|cost|quote|how much|expensive|afford|budget)\b/i, label: 'Pricing inquiry' },
  { regex: /\b(buy|purchase|order|sign ?up|subscribe|trial|demo|book|appointment|schedule|get started|start)\b/i, label: 'Purchase intent' },
  { regex: /\b(plan|package|subscription|monthly|annual|contract|enterprise)\b/i, label: 'Plan inquiry' },
];

const OBJECTION_PATTERNS: { regex: RegExp; name: string }[] = [
  { regex: /\b(price|cost|expensive|too much|pricing|afford|budget|overpriced)\b/i, name: 'Pricing / High Cost' },
  { regex: /\b(integrat|api|setup|migrat|compatib|connect|hook|onboard)\b/i, name: 'Integration Complexity' },
  { regex: /\b(slow|lag|latency|performance|speed|downtime|unreliable)\b/i, name: 'Performance Concerns' },
  { regex: /\b(bug|broken|error|crash|glitch|fault|issue|not working)\b/i, name: 'Reliability Concerns' },
  { regex: /\b(security|privacy|complian|gdpr|trust|safe|encrypt|confidential)\b/i, name: 'Security & Trust' },
  { regex: /\b(human|agent|person|representative|talk to someone|real person|support)\b/i, name: 'Wants Human Support' },
];

/** One "turn" is a visitor message + its assistant reply. */
export function computeTurnCount(messages: Message[]): number {
  return Math.floor(messages.length / 2);
}

/**
 * Funnel stage is not persisted by the SaaS API, so derive a coarse stage from
 * conversation depth. Uses the funnelLabel vocabulary the dashboard renders.
 */
export function deriveFunnelStage(turnCount: number): string {
  if (turnCount === 0) return 'greeting';
  if (turnCount <= 2) return 'discovery';
  if (turnCount <= 5) return 'evaluation';
  return 'purchase_intent';
}

function detectBuyingIntent(messages: Message[], lead: Lead | null, kind: BusinessKind = 'unknown'): { detected: boolean; reason: string | null } {
  // Captured leads carry real buying-intent signals — prefer them over keywords.
  if (lead) {
    if (lead.buyingIntent === 'high' || lead.leadScore >= 60) {
      return { detected: true, reason: `Lead ${lead.buyingIntent} ${intentWordForKind(kind)} intent (score ${lead.leadScore})` };
    }
    if (lead.buyingIntent === 'medium' || lead.leadScore >= 30) {
      return { detected: true, reason: `Lead ${lead.buyingIntent} ${intentWordForKind(kind)} intent (score ${lead.leadScore})` };
    }
  }
  for (const m of messages) {
    if (m.role !== 'user') continue;
    for (const p of BUYING_INTENT_PATTERNS) {
      const match = m.content.match(p.regex);
      if (match) {
        const label = p.label === 'Purchase intent' && kind !== 'store' && kind !== 'unknown'
          ? `${intentWordForKind(kind)[0].toUpperCase()}${intentWordForKind(kind).slice(1)} intent`
          : p.label;
        return { detected: true, reason: `${label} ("${match[0]}") in visitor message` };
      }
    }
  }
  return { detected: false, reason: null };
}

export function detectObjections(messages: Message[]): string[] {
  const found = new Set<string>();
  for (const m of messages) {
    if (m.role !== 'user') continue;
    for (const o of OBJECTION_PATTERNS) {
      if (o.regex.test(m.content)) found.add(o.name);
    }
  }
  return Array.from(found);
}

export function computeConversationIntel(conversation: Conversation | null, messages: Message[], lead: Lead | null, kind: BusinessKind = 'unknown'): ConversationIntel {
  const turnCount = computeTurnCount(messages);
  const buying = detectBuyingIntent(messages, lead, kind);
  return {
    turnCount,
    hasIntel: messages.length > 0,
    persona: 'unknown',
    funnelStage: deriveFunnelStage(turnCount),
    buyingIntentDetected: buying.detected,
    buyingIntentReason: buying.reason,
    customerTemperature: lead ? (lead.leadScore >= 60 ? 'hot' : lead.leadScore >= 30 ? 'warm' : 'cold') : 'cold',
    trustLevel: 'medium',
    objections: detectObjections(messages),
  };
}

/**
 * Builds the dashboard's SessionSummary. `sessionId` is set to the conversation
 * id — every dashboard detail link resolves through GET /admin/sessions/:id,
 * which looks conversations up by id.
 */
export function buildSessionSummary(conversation: Conversation, messages: Message[], lead: Lead | null, kind: BusinessKind = 'unknown'): EnrichedSession {
  const intel = computeConversationIntel(conversation, messages, lead, kind);
  return {
    sessionId: conversation.id,
    tenantId: conversation.tenantId,
    createdAt: conversation.startedAt,
    updatedAt: conversation.endedAt || conversation.startedAt,
    stateMachine: conversation.sessionState,
    sequenceCounter: conversation.messageCount,
    turnCount: intel.turnCount,
    persona: intel.persona,
    funnelStage: intel.funnelStage,
    currentStage: intel.funnelStage,
    customerTemperature: intel.customerTemperature,
    trustLevel: intel.trustLevel,
    buyingIntentDetected: intel.buyingIntentDetected,
    buyingIntentReason: intel.buyingIntentReason,
    hasIntel: intel.hasIntel,
    status: conversation.status,
    owner: conversation.assignedAgentId || null,
    flagged: conversation.flagged || false,
    archived: conversation.archived || false,
    tags: conversation.tags || [],
    objections: intel.objections,
  };
}

/**
 * Conversation quality on a 0-10 scale: prefer the captured lead score when
 * present, otherwise a composite of buying intent + conversation depth.
 */
export function deriveConversationScore(intel: ConversationIntel, lead: Lead | null): number {
  if (lead) return Math.round(lead.leadScore / 10);
  return Math.min(10, (intel.buyingIntentDetected ? 3 : 0) + Math.min(intel.turnCount * 2, 7));
}

/**
 * Builds the Lead Inbox summary. `sessionId` is the conversation id so the row
 * navigates to the working detail page and the inline status/owner actions hit
 * the right session. When no conversation exists for the lead yet, falls back
 * to the lead id so the row still renders.
 */
export function buildLeadSummary(conversation: Conversation | null, messages: Message[], lead: Lead, kind: BusinessKind = 'unknown'): EnrichedSession & { leadId: string; leadScore: number; conversationScore: number; email: string | null; name: string | null; phone: string | null; company: string | null; qualificationStatus: string; buyingIntent: string; crm: LeadCrm; scoring: LeadScoring } {
  const intel = computeConversationIntel(conversation, messages, lead, kind);
  const base = conversation ? buildSessionSummary(conversation, messages, lead, kind) : {
    sessionId: lead.conversationId || lead.id,
    tenantId: lead.tenantId,
    createdAt: lead.createdAt,
    updatedAt: lead.updatedAt,
    stateMachine: 'ai_managed',
    sequenceCounter: 0,
    turnCount: intel.turnCount,
    persona: intel.persona,
    funnelStage: intel.funnelStage,
    currentStage: intel.funnelStage,
    customerTemperature: intel.customerTemperature,
    trustLevel: intel.trustLevel,
    buyingIntentDetected: intel.buyingIntentDetected,
    buyingIntentReason: intel.buyingIntentReason,
    hasIntel: intel.hasIntel,
    status: 'new',
    owner: null,
    flagged: false,
    archived: false,
    tags: [],
    objections: intel.objections,
  };
  return {
    ...base,
    leadId: lead.id,
    leadScore: lead.leadScore,
    conversationScore: deriveConversationScore(intel, lead),
    // Preserve the captured lead's contact + qualification fields — the raw
    // lead payload was previously returned verbatim, so keep those accessible.
    email: lead.email || null,
    name: lead.name || null,
    phone: lead.phone || null,
    company: lead.company || null,
    qualificationStatus: lead.qualificationStatus,
    buyingIntent: lead.buyingIntent,
    crm: crmOf(lead),
    scoring: explainLeadScore(lead, new Date(), kind),
  };
}

/** Follow-up state the team sets from the queue, stored on lead metadata. */
export interface FollowUpState {
  status: 'completed' | 'snoozed' | 'open';
  completedAt?: string | null;
  snoozedUntil?: string | null;
  updatedAt?: string;
  by?: string | null;
}

export function followUpStateOf(lead: Lead): FollowUpState | null {
  const state = (lead.metadata as any)?.followUp;
  return state && typeof state === 'object' ? state as FollowUpState : null;
}

/**
 * A completed follow-up leaves the queue for good; a snoozed one leaves
 * until its snooze expires, then it resurfaces on its own.
 */
export function isFollowUpExcluded(lead: Lead, now = new Date()): boolean {
  const state = followUpStateOf(lead);
  if (!state) return false;
  if (state.status === 'completed') return true;
  if (state.status === 'snoozed' && state.snoozedUntil) {
    return new Date(state.snoozedUntil).getTime() > now.getTime();
  }
  return false;
}

/** A booking request still awaiting a team decision (requested). */
export function hasPendingBookingRequest(lead: Lead): boolean {
  const metadata: any = lead.metadata || {};
  const requests: any[] = Array.isArray(metadata.bookingRequests) && metadata.bookingRequests.length
    ? metadata.bookingRequests
    : (metadata.booking ? [metadata.booking] : []);
  return requests.some((b: any) => b?.status === 'requested');
}

/**
 * A lead the team closed in the CRM pipeline (stage won/lost) has
 * no open follow-up: the bell (sup0032), pipeline open/overdue
 * counts and lead scoring all treat won/lost as closed, so the
 * follow-up queue and the autopilot planner must not keep chasing
 * a decided deal (dash0153). The one exception mirrors the bell —
 * a pending booking request on a closed lead still awaits a team
 * decision and stays in the workflow as a booking, not a chase.
 */
export function isClosedPipelineLead(lead: Lead): boolean {
  const stage = crmOf(lead).stage;
  if (stage !== 'won' && stage !== 'lost') return false;
  return !hasPendingBookingRequest(lead);
}

/**
 * Urgency order for the follow-up queue, applied BEFORE pagination
 * (dash0053): the page promises "most urgent first" and groups rows
 * Overdue / Due today / Upcoming / No due date, but it can only group
 * the page it received — paginating newest-created first buried an
 * overdue lead behind 20 fresh no-date rows on page 2+. Dated
 * follow-ups sort by due date ascending (most overdue first, then
 * due today, then upcoming — the page's group order without needing
 * the owner's timezone); the due date is the same one the page
 * reads (CRM nextFollowUpAt, else an expired snooze's snoozedUntil).
 * No-date leads follow, oldest activity first, as that group's hint
 * states. Ties break on last activity, then id, so pages are stable.
 */
export function sortFollowUpQueue(leads: Lead[]): Lead[] {
  const dueMs = (lead: Lead): number | null => {
    const raw = crmOf(lead).nextFollowUpAt || followUpStateOf(lead)?.snoozedUntil || null;
    if (!raw) return null;
    const ms = new Date(raw).getTime();
    return Number.isNaN(ms) ? null : ms;
  };
  const activityMs = (lead: Lead): number => {
    const ms = new Date(lead.updatedAt || lead.createdAt).getTime();
    return Number.isNaN(ms) ? 0 : ms;
  };
  return [...leads].sort((a, b) => {
    const dueA = dueMs(a);
    const dueB = dueMs(b);
    if (dueA !== null && dueB !== null && dueA !== dueB) return dueA - dueB;
    if (dueA !== null && dueB === null) return -1;
    if (dueA === null && dueB !== null) return 1;
    const byActivity = activityMs(a) - activityMs(b);
    if (byActivity !== 0) return byActivity;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

/**
 * Why this lead is in the follow-up queue, derived from real signals —
 * a pending booking request first, then buying intent / qualification,
 * then staleness. Never a constant placeholder.
 */
export function deriveFollowUpReason(
  conversation: Conversation | null,
  messages: Message[],
  lead: Lead,
  now = new Date(),
): string {
  if (hasPendingBookingRequest(lead)) return 'booking_requested';
  const intel = computeConversationIntel(conversation, messages, lead);
  if (lead.buyingIntent === 'high' || lead.leadScore >= 60) return 'high_buying_intent';
  if (intel.funnelStage === 'purchase_intent') return 'purchase_intent';
  if (lead.qualificationStatus === 'sales_qualified') return 'sales_qualified';
  const owner = conversation?.assignedAgentId || null;
  const staleMs = now.getTime() - new Date(lead.updatedAt).getTime();
  if (!owner && staleMs > 3 * 86_400_000) return 'stale_unassigned';
  return 'needs_followup';
}

export function buildFollowUpSummary(conversation: Conversation | null, messages: Message[], lead: Lead, kind: BusinessKind = 'unknown') {
  return {
    ...buildLeadSummary(conversation, messages, lead, kind),
    followUpReason: deriveFollowUpReason(conversation, messages, lead),
    followUp: followUpStateOf(lead),
  };
}

export interface InsightItem {
  id: string;
  type: string;
  severity: 'info' | 'warning' | 'critical' | 'success';
  text: string;
  dateGenerated: string;
}

export interface InsightTrend {
  metric: string;
  currentPeriod: number;
  previousPeriod: number;
  /**
   * Percentage change between periods (may be negative), or null
   * when the previous period is zero and the current is not:
   * growth from zero is undefined, never a fabricated +100%
   * (dash0053; the visitor-funnel comparison refuses it the same
   * way). Both periods zero is an honest 0.
   */
  change: number | null;
  /**
   * What currentPeriod/previousPeriod measure (dash1353): the
   * intent-rate row is a percent (50 = 50%) and avg turns an
   * average, but the table rendered every row as a bare count
   * beside real counts. The unit ships with the row so the page
   * never has to guess it from the metric name.
   */
  unit: 'count' | 'percent' | 'average';
  /**
   * True when an increase is bad news (dash1353): human handoffs
   * rising rendered green like every other row, so the one row
   * where up is bad read as good news.
   */
  lowerIsBetter: boolean;
}

/**
 * The two windows computeInsightTrends actually compares
 * (dash1353): each period is half the requested window — 15d vs
 * 15d at the default days=30, uneven halves on odd windows — but
 * the page called them only "this period / previous" beside
 * 30-day notes the counts could never reconcile with. Shared by
 * the computation and the route payload so the shipped label can
 * never drift from the split.
 */
export function insightTrendWindows(days: number): { currentDays: number; previousDays: number } {
  const currentDays = Math.floor(days / 2);
  return { currentDays, previousDays: days - currentDays };
}

function pctChange(cur: number, prev: number): number | null {
  if (prev === 0) return cur > 0 ? null : 0;
  return Math.round(((cur - prev) / prev) * 1000) / 10;
}

/**
 * Generates the InsightsDashboard "Conversation Insights" list. Computed from
 * real conversations/messages — never hardcoded — so the section renders data
 * for any tenant that has had conversations.
 */
export function computeInsightOverview(entries: AnalyticsEntry[], days = 30, kind: BusinessKind = 'unknown'): InsightItem[] {
  const cutoff = Date.now() - days * 86_400_000;
  const window = entries.filter(e => new Date(e.conversation.startedAt).getTime() >= cutoff);
  const total = window.length;

  let messages = 0;
  let turns = 0;
  let intent = 0;
  let handoffs = 0;
  const stageCounts: Record<string, number> = {};
  const objectionCounts: Record<string, number> = {};
  for (const e of window) {
    const intel = computeConversationIntel(e.conversation, e.messages, e.lead);
    messages += e.messages.length;
    turns += intel.turnCount;
    if (intel.buyingIntentDetected) intent += 1;
    if (wasHandedToHuman(e.conversation)) handoffs += 1;
    stageCounts[intel.funnelStage] = (stageCounts[intel.funnelStage] || 0) + 1;
    for (const o of intel.objections) objectionCounts[o] = (objectionCounts[o] || 0) + 1;
  }
  const topStage = Object.entries(stageCounts).sort((a, b) => b[1] - a[1])[0];
  const topObjection = Object.entries(objectionCounts).sort((a, b) => b[1] - a[1])[0];
  const pct = (n: number): number => (total > 0 ? Math.round((n / total) * 100) : 0);
  const avgTurns = total > 0 ? Math.round((turns / total) * 10) / 10 : 0;
  const now = new Date().toISOString();
  const items: InsightItem[] = [];

  if (total === 0) {
    items.push({
      id: 'no-conversations',
      type: 'SUMMARY',
      severity: 'info',
      text: 'No conversations in the last ' + days + ' days. Install the widget and engage your first visitors to start generating insights.',
      dateGenerated: now,
    });
    return items;
  }

  items.push({
    id: 'volume',
    type: 'SUMMARY',
    severity: 'info',
    text: `${total} conversations in the last ${days} days — ${messages} messages, ~${avgTurns} turns each.`,
    dateGenerated: now,
  });
  if (intent > 0) {
    items.push({
      id: 'buying-intent',
      type: 'INTENT',
      severity: 'success',
      text: `${intentWordForKind(kind)[0].toUpperCase()}${intentWordForKind(kind).slice(1)} intent detected in ${pct(intent)}% of conversations — prioritize follow-up on these.`,
      dateGenerated: now,
    });
  }
  if (handoffs > 0) {
    items.push({
      id: 'handoffs',
      type: 'HANDOFF',
      severity: handoffs / total > 0.2 ? 'warning' : 'info',
      text: `${pct(handoffs)}% of conversations (${handoffs}) were handed to a human agent.`,
      dateGenerated: now,
    });
  }
  if (topObjection) {
    items.push({
      id: 'objection',
      type: 'OBJECTION',
      severity: 'warning',
      text: `Top objection: "${topObjection[0]}" surfaced in ${topObjection[1]} conversation${topObjection[1] === 1 ? '' : 's'}.`,
      dateGenerated: now,
    });
  }
  if (topStage) {
    items.push({
      id: 'funnel',
      type: 'FUNNEL',
      severity: 'success',
      text: `Most conversations reach the "${topStage[0]}" funnel stage (${topStage[1]} of ${total}).`,
      dateGenerated: now,
    });
  }
  if (avgTurns < 2) {
    items.push({
      id: 'engagement',
      type: 'ENGAGEMENT',
      severity: 'warning',
      text: 'Conversations average under 2 turns — visitors disengage quickly. Review starter prompts and knowledge coverage.',
      dateGenerated: now,
    });
  }
  return items;
}

/**
 * Builds the InsightsDashboard "Insight Trends" table: current vs previous
 * half of the window, per metric, matching the TrendItem frontend contract.
 */
export function computeInsightTrends(entries: AnalyticsEntry[], days = 30, kind: BusinessKind = 'unknown'): InsightTrend[] {
  const now = Date.now();
  const currentStart = now - insightTrendWindows(days).currentDays * 86_400_000;
  const previousStart = now - days * 86_400_000;
  const split = (pred: (t: number) => boolean) => entries.filter(e => pred(new Date(e.conversation.startedAt).getTime()));
  const current = split(t => t >= currentStart && t <= now);
  const previous = split(t => t >= previousStart && t < currentStart);

  const totals = (list: AnalyticsEntry[]) => {
    let messages = 0;
    let turns = 0;
    let intent = 0;
    let handoffs = 0;
    for (const e of list) {
      const intel = computeConversationIntel(e.conversation, e.messages, e.lead);
      messages += e.messages.length;
      turns += intel.turnCount;
      if (intel.buyingIntentDetected) intent += 1;
      if (wasHandedToHuman(e.conversation)) handoffs += 1;
    }
    return { n: list.length, messages, turns, intent, handoffs };
  };
  const c = totals(current);
  const p = totals(previous);
  const avg = (t: number, n: number): number => (n > 0 ? Math.round((t / n) * 10) / 10 : 0);
  const pct = (t: number, n: number): number => (n > 0 ? Math.round((t / n) * 1000) / 10 : 0);

  const cAvgTurns = avg(c.turns, c.n);
  const pAvgTurns = avg(p.turns, p.n);
  const cIntent = pct(c.intent, c.n);
  const pIntent = pct(p.intent, p.n);

  return [
    { metric: 'Conversations', currentPeriod: c.n, previousPeriod: p.n, change: pctChange(c.n, p.n), unit: 'count', lowerIsBetter: false },
    { metric: 'Messages', currentPeriod: c.messages, previousPeriod: p.messages, change: pctChange(c.messages, p.messages), unit: 'count', lowerIsBetter: false },
    { metric: 'Avg turns per conversation', currentPeriod: cAvgTurns, previousPeriod: pAvgTurns, change: pctChange(cAvgTurns, pAvgTurns), unit: 'average', lowerIsBetter: false },
    { metric: `${intentWordForKind(kind)[0].toUpperCase()}${intentWordForKind(kind).slice(1)} intent rate`, currentPeriod: cIntent, previousPeriod: pIntent, change: pctChange(cIntent, pIntent), unit: 'percent', lowerIsBetter: false },
    { metric: 'Human handoffs', currentPeriod: c.handoffs, previousPeriod: p.handoffs, change: pctChange(c.handoffs, p.handoffs), unit: 'count', lowerIsBetter: true },
  ];
}

/** Aggregates tenant-wide conversation intelligence into the AnalyticsResponse contract. */
export function aggregateAnalytics(entries: AnalyticsEntry[]): TenantAnalyticsPayload {
  const totalSessions = entries.length;

  let totalTurns = 0;
  let buyingIntentCount = 0;
  let handoffCount = 0;
  let escalationCount = 0;
  let qualifiedCount = 0;
  const leadScores: number[] = [];
  const stageCounts: Record<string, number> = {};
  const objectionCounts: Record<string, number> = {};

  for (const { conversation, messages, lead } of entries) {
    const intel = computeConversationIntel(conversation, messages, lead);
    totalTurns += intel.turnCount;
    if (intel.buyingIntentDetected) buyingIntentCount++;
    if (wasHandedToHuman(conversation)) handoffCount++;
    if (conversation.status === 'escalated') escalationCount++;
    // Qualified needs evidence: a lead with contact details or a
    // qualified status/score, or a substantive multi-turn flow. A
    // hollow lead row (no email/phone, no score) is not qualified.
    const leadQualified = !!lead && (
      Boolean(lead.email || lead.phone)
      || ['qualified', 'sales_qualified', 'marketing_qualified'].includes(String((lead as any).qualificationStatus || ''))
      || lead.leadScore >= 30
    );
    if (leadQualified || intel.turnCount >= 3) qualifiedCount++;
    if (lead) leadScores.push(lead.leadScore);
    stageCounts[intel.funnelStage] = (stageCounts[intel.funnelStage] || 0) + 1;
    for (const obj of intel.objections) {
      objectionCounts[obj] = (objectionCounts[obj] || 0) + 1;
    }
  }

  const pct = (n: number): number => (totalSessions > 0 ? Math.round((n / totalSessions) * 1000) / 10 : 0);

  const allObjections: ObjectionStat[] = Object.entries(objectionCounts)
    .map(([name, count]) => ({ name, count, percentage: pct(count) }))
    .sort((a, b) => b.count - a.count);
  const topObjections = allObjections.slice(0, 5);

  const stageDistribution: StageDist[] = Object.entries(stageCounts)
    .map(([stage, count]) => ({ stage, count, percentage: pct(count) }))
    .sort((a, b) => b.count - a.count);

  const avgLeadScore = leadScores.length > 0
    ? Math.round((leadScores.reduce((sum, v) => sum + v, 0) / leadScores.length) * 10) / 10
    : 0;

  return {
    totalSessions,
    // avgConversationScore is the average LEAD score (legacy field name);
    // it is not satisfaction/CSAT and must not be labelled as such.
    avgConversationScore: avgLeadScore,
    avgLeadScore,
    leadScoreCount: leadScores.length,
    avgSentiment: null,
    avgBuyingIntentRate: pct(buyingIntentCount),
    topObjections,
    topObjectionsTotal: allObjections.length,
    topCtaClicks: [],
    topCtaClicksTotal: 0,
    mostCommonFunnelEntry: stageDistribution[0]?.stage ?? 'unknown',
    mostCommonFunnelExit: 'unknown',
    qualificationCompletionRate: pct(qualifiedCount),
    avgTurns: totalSessions > 0 ? Math.round((totalTurns / totalSessions) * 10) / 10 : 0,
    escalationRate: pct(escalationCount),
    handoffRate: pct(handoffCount),
    stageDistribution,
  };
}
