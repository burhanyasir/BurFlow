import type { SqlDatabase } from '../db/types';

export interface AnalyticsTimeframe {
  startDate?: string;
  endDate?: string;
}

export interface SummaryMetrics {
  totalConversations: number;
  totalMessages: number;
  uniqueSessions: number;
  totalLeadsCaptured: number;
  qualifiedLeadsCount: number;
  conversionRatePercentage: number;
  averageLeadScore: number;
}

export interface TopicCount {
  topic: string;
  count: number;
  percentage: number;
}

export interface TopicBreakdown {
  total: number;
  topics: TopicCount[];
  /** True when only the most recent messages were scanned (bounded). */
  sampled?: boolean;
}

export interface StarterOptionStat {
  option: string;
  clicks: number;
  percentage: number;
}

export interface ResolutionAnalytics {
  totalConversations: number;
  resolvedConversations: number;
  openConversations: number;
  /** resolved / total, one decimal. 0 when there is nothing yet. */
  resolutionRatePercentage: number;
  aiResolved: number;
  humanResolved: number;
  /** Share of resolved chats the AI closed without a human stamp. */
  aiResolutionRatePercentage: number;
  medianResolutionMinutes: number | null;
  p90ResolutionMinutes: number | null;
  medianFirstResponseMinutes: number | null;
  backlog: { unassigned: number; snoozed: number; escalated: number; urgent: number };
  byPriority: Array<{ priority: string; open: number; resolved: number }>;
  byAssignee: Array<{ agentId: string; open: number; resolved: number }>;
  /** True when only the newest window was scanned (bounded). */
  sampled: boolean;
}

export interface StarterOptionStats {
  totalClicks: number;
  options: StarterOptionStat[];
}

export const VISITOR_INTENT_CATEGORIES = ['pricing', 'features', 'support', 'booking', 'general'] as const;
export type VisitorIntentCategory = typeof VISITOR_INTENT_CATEGORIES[number];

const TOPIC_KEYWORDS: Record<Exclude<VisitorIntentCategory, 'general'>, string[]> = {
  pricing: ['price', 'pricing', 'cost', 'plan', 'billing', 'subscription', 'invoice', 'refund', 'fee', 'cheap', 'cheaper', 'cheapest', 'expensive', 'pay', 'paid', 'trial', 'discount', 'quote'],
  features: ['feature', 'capabilities', 'what can', 'does it support', 'integration', 'api', 'sdk', 'functionality', 'roadmap', 'compare'],
  support: ['help', 'support', 'issue', 'error', 'problem', 'bug', 'broken', 'troubleshooting', 'not working', 'stuck', 'can\'t', 'cannot'],
  booking: ['book', 'booking', 'schedule', 'demo', 'consultation', 'appointment', 'meeting', 'call', 'sign up', 'signing up', 'signed up', 'talk to sales'],
};

/**
 * Keywords match as words, never as substrings of other words
 * (dash2153): raw `includes` classified "coffee" as pricing
 * ("fee"), "plants" as pricing ("plan"), "costumes" as pricing
 * ("cost"), "therapist" as features ("api"), "tissues" as support
 * ("issue"), "Facebook" as booking ("book"), "locally" as booking
 * ("call"), "buggies" as support ("bug") and "demolition" as
 * booking ("demo") in the owner topic aggregate. Common
 * inflections still count — prices, booked, scheduling (dropped
 * e), planned/bugged (doubled consonant), costly — and phrase
 * keywords accept hyphenation ("sign-up").
 */
function topicKeywordPattern(keyword: string): RegExp {
  const escaped = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/ /g, '[\\s-]+');
  const last = keyword.slice(-1);
  const doubled = /[bcdfghjklmnpqrstvwxz]/.test(last) ? `|${last}(?:ed|ing)` : '';
  const droppedE = last === 'e' ? `|${keyword.slice(0, -1).replace(/ /g, '[\\s-]+')}ing` : '';
  return new RegExp(`\\b(?:${escaped}(?:s|es|d|ed|ing|ly${doubled})?${droppedE})\\b`);
}

const TOPIC_PATTERNS: Record<Exclude<VisitorIntentCategory, 'general'>, RegExp[]> =
  Object.fromEntries(
    Object.entries(TOPIC_KEYWORDS).map(([category, keywords]) => [
      category,
      keywords.map(topicKeywordPattern),
    ]),
  ) as Record<Exclude<VisitorIntentCategory, 'general'>, RegExp[]>;

const QUALIFIED_STATUSES = ['marketing_qualified', 'sales_qualified'];

export function normalizeStartDate(value?: string): string | undefined {
  if (!value) return undefined;
  return value.length === 10 ? `${value}T00:00:00.000Z` : value;
}

export function normalizeEndDate(value?: string): string | undefined {
  if (!value) return undefined;
  return value.length === 10 ? `${value}T23:59:59.999Z` : value;
}

export function classifyMessageIntent(message: string): VisitorIntentCategory {
  // Mobile keyboards type a curly apostrophe: "can’t" is the same
  // support signal as "can't".
  const lower = message.toLowerCase().replace(/[‘’]/g, "'");
  let best: Exclude<VisitorIntentCategory, 'general'> | null = null;
  let bestScore = 0;
  for (const category of VISITOR_INTENT_CATEGORIES) {
    if (category === 'general') continue;
    const patterns = TOPIC_PATTERNS[category];
    const score = patterns.reduce((acc, pattern) => acc + (pattern.test(lower) ? 1 : 0), 0);
    if (score > bestScore) {
      bestScore = score;
      best = category;
    }
  }
  return best || 'general';
}

export class AnalyticsService {
  constructor(private db: SqlDatabase) {}

  getSummaryMetrics(tenantId: string, timeframe: AnalyticsTimeframe = {}): SummaryMetrics {
    const start = normalizeStartDate(timeframe.startDate);
    const end = normalizeEndDate(timeframe.endDate);
    const convWhere = ['tenant_id = ?'];
    const msgWhere = ['tenant_id = ?'];
    const leadWhere = ['tenant_id = ?'];
    const params: { conv: any[]; msg: any[]; lead: any[] } = { conv: [tenantId], msg: [tenantId], lead: [tenantId] };
    if (start) { convWhere.push('started_at >= ?'); params.conv.push(start); msgWhere.push('created_at >= ?'); params.msg.push(start); leadWhere.push('created_at >= ?'); params.lead.push(start); }
    if (end) { convWhere.push('started_at <= ?'); params.conv.push(end); msgWhere.push('created_at <= ?'); params.msg.push(end); leadWhere.push('created_at <= ?'); params.lead.push(end); }

    const totalConversations = (this.db.prepare(`SELECT COUNT(*) as c FROM conversations WHERE ${convWhere.join(' AND ')}`).get(...params.conv) as any).c;
    const totalMessages = (this.db.prepare(`SELECT COUNT(*) as c FROM messages WHERE ${msgWhere.join(' AND ')}`).get(...params.msg) as any).c;
    const uniqueSessions = (this.db.prepare(`SELECT COUNT(DISTINCT session_id) as c FROM conversations WHERE ${convWhere.join(' AND ')}`).get(...params.conv) as any).c;

    const leadWhereSql = leadWhere.join(' AND ');
    const totalLeadsCaptured = (this.db.prepare(`SELECT COUNT(*) as c FROM leads WHERE ${leadWhereSql}`).get(...params.lead) as any).c;
    const qualifiedLeadsCount = (this.db.prepare(
      `SELECT COUNT(*) as c FROM leads WHERE ${leadWhereSql} AND qualification_status IN (${QUALIFIED_STATUSES.map(() => '?').join(', ')})`,
    ).get(...params.lead, ...QUALIFIED_STATUSES) as any).c;
    const avgRow = this.db.prepare(`SELECT AVG(lead_score) as avg FROM leads WHERE ${leadWhereSql}`).get(...params.lead) as any;

    const averageLeadScore = totalLeadsCaptured > 0 ? Math.round((avgRow.avg || 0) * 10) / 10 : 0;
    const conversionRatePercentage = totalLeadsCaptured > 0
      ? Math.round((qualifiedLeadsCount / totalLeadsCaptured) * 1000) / 10
      : 0;

    return {
      totalConversations,
      totalMessages,
      uniqueSessions,
      totalLeadsCaptured,
      qualifiedLeadsCount,
      conversionRatePercentage,
      averageLeadScore,
    };
  }

  getTopicBreakdown(
    tenantId: string,
    timeframe: AnalyticsTimeframe = {},
    opts: { includeBookingTopic?: boolean } = {},
  ): TopicBreakdown {
    const start = normalizeStartDate(timeframe.startDate);
    const end = normalizeEndDate(timeframe.endDate);
    const where = ['tenant_id = ?', "role = 'user'"];
    const params: any[] = [tenantId];
    if (start) { where.push('created_at >= ?'); params.push(start); }
    if (end) { where.push('created_at <= ?'); params.push(end); }

    // Bounded scan: classify at most the 5,000 most recent user messages
    // instead of loading every message the tenant has ever received.
    const TOPIC_SCAN_LIMIT = 5000;
    // Fetch one extra row so `sampled` is only true when messages were
    // actually left out — exactly 5,000 messages is a complete scan.
    const fetched = this.db.prepare(
      `SELECT content FROM messages WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT ${TOPIC_SCAN_LIMIT + 1}`,
    ).all(...params) as any[];
    const sampled = fetched.length > TOPIC_SCAN_LIMIT;
    const rows = sampled ? fetched.slice(0, TOPIC_SCAN_LIMIT) : fetched;
    const counts = new Map<VisitorIntentCategory, number>();
    for (const row of rows) {
      let intent = classifyMessageIntent(row.content);
      // Per-type gate: "booking" is an appointment/demo signal. A
      // known store must not get a booking topic count in this
      // aggregate report from generic keywords ("call", "sign up",
      // "talk to sales") when no booking exists — same server gate
      // as the copilot ROI booking count. The message still counts,
      // as general, so total/percentages stay honest. Absent =
      // unknown kind = recorded-data rescue, never a guessed gate.
      if (intent === 'booking' && opts.includeBookingTopic === false) intent = 'general';
      counts.set(intent, (counts.get(intent) || 0) + 1);
    }
    const total = rows.length;
    const topics: TopicCount[] = Array.from(counts.entries())
      .map(([topic, count]) => ({
        topic,
        count,
        percentage: total > 0 ? Math.round((count / total) * 1000) / 10 : 0,
      }))
      .sort((a, b) => b.count - a.count || VISITOR_INTENT_CATEGORIES.indexOf(a.topic as VisitorIntentCategory) - VISITOR_INTENT_CATEGORIES.indexOf(b.topic as VisitorIntentCategory))
      .slice(0, 10);
    return { total, topics, sampled };
  }

  getStarterOptionStats(tenantId: string): StarterOptionStats {
    // `properties` is JSON-as-TEXT on both backends; PostgreSQL needs an
    // explicit cast to jsonb before `->>` (SQLite uses json_extract).
    const optionExpr = this.db.dialect === 'postgres'
      ? "CAST(properties AS jsonb)->>'option'"
      : "json_extract(properties, '$.option')";
    const rows = this.db.prepare(`
      SELECT ${optionExpr} as option, COUNT(*) as clicks
      FROM analytics_events
      WHERE tenant_id = ? AND event = 'starter_chip_click'
      GROUP BY option
      ORDER BY clicks DESC, option ASC
    `).all(tenantId) as any[];
    const totalClicks = rows.reduce((acc, r) => acc + Number(r.clicks || 0), 0);
    return {
      totalClicks,
      options: rows.map(r => ({
        option: r.option || '(unknown)',
        clicks: Number(r.clicks || 0),
        percentage: totalClicks > 0 ? Math.round((r.clicks / totalClicks) * 1000) / 10 : 0,
      })),
    };
  }
  /**
   * Intercom-style resolution analytics over conversations started in
   * the timeframe. A chat counts resolved only with an explicit
   * resolved_at stamp (inbox resolve / workflow), never merely
   * because it went quiet — ended-without-stamp stays unresolved so
   * the rate cannot inflate itself. Durations are computed in JS
   * over a bounded newest-first window (sampled=true past the cap),
   * same honesty pattern as getTopicBreakdown. First response =
   * first assistant message after the first visitor message.
   */
  getResolutionAnalytics(tenantId: string, timeframe: AnalyticsTimeframe = {}): ResolutionAnalytics {
    const start = normalizeStartDate(timeframe.startDate);
    const end = normalizeEndDate(timeframe.endDate);
    const where = ['tenant_id = ?'];
    const params: any[] = [tenantId];
    if (start) { where.push('started_at >= ?'); params.push(start); }
    if (end) { where.push('started_at <= ?'); params.push(end); }
    const SCAN_LIMIT = 5000;
    const fetched = this.db.prepare(
      `SELECT id, started_at, status, session_state, assigned_agent_id,
              priority, snoozed_until, resolved_at, resolution
       FROM conversations WHERE ${where.join(' AND ')}
       ORDER BY started_at DESC LIMIT ${SCAN_LIMIT + 1}`,
    ).all(...params) as any[];
    const sampled = fetched.length > SCAN_LIMIT;
    const rows = sampled ? fetched.slice(0, SCAN_LIMIT) : fetched;
    const now = Date.now();
    const resolutionMinutes: number[] = [];
    let resolved = 0, aiResolved = 0, humanResolved = 0;
    const backlog = { unassigned: 0, snoozed: 0, escalated: 0, urgent: 0 };
    const priorityMap = new Map<string, { priority: string; open: number; resolved: number }>();
    const assigneeMap = new Map<string, { agentId: string; open: number; resolved: number }>();
    for (const r of rows) {
      const priority = ['low', 'normal', 'high', 'urgent'].includes(r.priority) ? r.priority : 'normal';
      const p = priorityMap.get(priority) || { priority, open: 0, resolved: 0 };
      priorityMap.set(priority, p);
      const isResolved = !!r.resolved_at;
      if (isResolved) {
        resolved += 1; p.resolved += 1;
        if (r.resolution === 'human') humanResolved += 1; else aiResolved += 1;
        const mins = (Date.parse(r.resolved_at) - Date.parse(r.started_at)) / 60000;
        if (Number.isFinite(mins) && mins >= 0) resolutionMinutes.push(mins);
      } else {
        p.open += 1;
        if (!r.assigned_agent_id) backlog.unassigned += 1;
        if (r.snoozed_until && Date.parse(r.snoozed_until) > now) backlog.snoozed += 1;
        if (r.status === 'escalated') backlog.escalated += 1;
        if (priority === 'urgent') backlog.urgent += 1;
      }
      if (r.assigned_agent_id) {
        const a = assigneeMap.get(r.assigned_agent_id)
          || { agentId: r.assigned_agent_id, open: 0, resolved: 0 };
        if (isResolved) a.resolved += 1; else a.open += 1;
        assigneeMap.set(r.assigned_agent_id, a);
      }
    }
    // First-response durations for the same window, one bounded query.
    const firstResponseMinutes: number[] = [];
    if (rows.length > 0) {
      const ids = rows.map((r) => r.id);
      const msgRows = this.db.prepare(
        `SELECT conversation_id, role, MIN(created_at) AS first_at
         FROM messages
         WHERE tenant_id = ? AND conversation_id IN (${ids.map(() => '?').join(', ')})
           AND role IN ('user', 'assistant')
         GROUP BY conversation_id, role`,
      ).all(tenantId, ...ids) as any[];
      const first = new Map<string, { user?: string; assistant?: string }>();
      for (const m of msgRows) {
        const entry = first.get(m.conversation_id) || {};
        if (m.role === 'user') entry.user = m.first_at; else entry.assistant = m.first_at;
        first.set(m.conversation_id, entry);
      }
      for (const entry of first.values()) {
        if (!entry.user || !entry.assistant) continue;
        const mins = (Date.parse(entry.assistant) - Date.parse(entry.user)) / 60000;
        if (Number.isFinite(mins) && mins >= 0) firstResponseMinutes.push(mins);
      }
    }
    const percentile = (values: number[], q: number): number | null => {
      if (values.length === 0) return null;
      const sorted = [...values].sort((a, b) => a - b);
      const idx = Math.min(sorted.length - 1, Math.floor(q * sorted.length));
      return Math.round(sorted[idx] * 10) / 10;
    };
    const total = rows.length;
    return {
      totalConversations: total,
      resolvedConversations: resolved,
      openConversations: total - resolved,
      resolutionRatePercentage: total > 0 ? Math.round((resolved / total) * 1000) / 10 : 0,
      aiResolved,
      humanResolved,
      aiResolutionRatePercentage: resolved > 0 ? Math.round((aiResolved / resolved) * 1000) / 10 : 0,
      medianResolutionMinutes: percentile(resolutionMinutes, 0.5),
      p90ResolutionMinutes: percentile(resolutionMinutes, 0.9),
      medianFirstResponseMinutes: percentile(firstResponseMinutes, 0.5),
      backlog,
      byPriority: ['urgent', 'high', 'normal', 'low']
        .map((priority) => priorityMap.get(priority) || { priority, open: 0, resolved: 0 }),
      byAssignee: [...assigneeMap.values()]
        .sort((a, b) => (b.open + b.resolved) - (a.open + a.resolved)).slice(0, 20),
      sampled,
    };
  }
}
