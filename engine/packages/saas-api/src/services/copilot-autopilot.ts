import type { Conversation, ConversationMessageSummary, Lead, Message, WidgetConfig } from '@conversation-engine/saas-core';
import { computeConversationIntel, deriveFollowUpReason, isFollowUpExcluded, isClosedPipelineLead } from './conversation-intel';

/**
 * Batch 5: agent copilot drafts, SLA + presence, follow-up autopilot,
 * multi-channel hub and scheduled ROI reports.
 *
 * Honesty rules baked into every builder below:
 * - Drafts are suggestions for a human. Nothing here sends a message.
 * - Draft copy never invents a price, stock level, discount or promise;
 *   when the visitor asked about one of those, the draft says the team
 *   will confirm and flags the risk for the agent.
 * - Follow-ups queue for approval and only an explicit approval (with
 *   recorded consent) can send email. Opted-out and disqualified leads
 *   are excluded with a stated reason, never silently dropped.
 * - ROI money figures stay null until the tenant supplies a real deal
 *   value / close rate / cost. Counts always come from stored rows.
 */

export type ChannelId = 'website' | 'whatsapp' | 'email' | 'slack' | 'webhook';
export type PresenceStatus = 'available' | 'busy' | 'away' | 'offline';
export type DraftTone = 'professional' | 'friendly' | 'concise';

export interface SlaPolicy {
  firstResponseMinutes: number;
  resolutionMinutes: number;
}

export interface FollowupRules {
  enabled: boolean;
  /** Scheduler may queue due follow-ups on its own. Sending still needs approval. */
  autoQueue: boolean;
  maxTouches: number;
  cooldownDays: number;
  minLeadScore: number;
  channels: Array<'email' | 'whatsapp' | 'call_task'>;
}

export interface RoiSchedule {
  enabled: boolean;
  cadence: 'daily' | 'weekly' | 'monthly';
  hourUtc: number;
  weekday: number; // 0=Sunday, weekly only
  dayOfMonth: number; // 1-28, monthly only
  recipients: string[];
  periodDays: number;
  avgDealValue: number | null;
  closeRatePct: number | null;
  monthlyCost: number | null;
  currency: string;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastStatus: string | null;
}

export interface AutopilotConfig {
  sla: SlaPolicy;
  followup: FollowupRules;
  roi: RoiSchedule;
}

export const DEFAULT_AUTOPILOT_CONFIG: AutopilotConfig = {
  sla: { firstResponseMinutes: 15, resolutionMinutes: 240 },
  followup: {
    enabled: false,
    autoQueue: false,
    maxTouches: 3,
    cooldownDays: 2,
    minLeadScore: 30,
    channels: ['email', 'whatsapp', 'call_task'],
  },
  roi: {
    enabled: false,
    cadence: 'weekly',
    hourUtc: 8,
    weekday: 1,
    dayOfMonth: 1,
    recipients: [],
    periodDays: 7,
    avgDealValue: null,
    closeRatePct: null,
    monthlyCost: null,
    currency: 'USD',
    lastRunAt: null,
    nextRunAt: null,
    lastStatus: null,
  },
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}

function nullableMoney(value: unknown, max: number): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.min(max, Math.round(n * 100) / 100);
}

/**
 * Server-owned ROI schedule timestamps: only a short, parseable date
 * string survives. Anything else (non-date, oversized pre-fix stored
 * blob) becomes null so it is never echoed by GET /config forever and
 * NaN date math cannot wave a send through. Explicit null clears.
 */
function scheduleTimestamp(value: unknown, fallback: string | null): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64 || !Number.isFinite(Date.parse(trimmed))) return null;
  return trimmed;
}

/** Merge untrusted input over defaults, clamping every field to a sane range. */
export function sanitizeAutopilotConfig(input: unknown, base: AutopilotConfig = DEFAULT_AUTOPILOT_CONFIG): AutopilotConfig {
  const raw = (input && typeof input === 'object' ? input : {}) as Record<string, any>;
  const sla = (raw.sla && typeof raw.sla === 'object' ? raw.sla : {}) as Record<string, any>;
  const fu = (raw.followup && typeof raw.followup === 'object' ? raw.followup : {}) as Record<string, any>;
  const roi = (raw.roi && typeof raw.roi === 'object' ? raw.roi : {}) as Record<string, any>;

  const channels = Array.isArray(fu.channels)
    ? [...new Set(fu.channels.filter((c: unknown) => c === 'email' || c === 'whatsapp' || c === 'call_task'))]
    : base.followup.channels;

  const recipients = Array.isArray(roi.recipients)
    ? [...new Set(roi.recipients.filter((r: unknown) => typeof r === 'string' && EMAIL_RE.test(r.trim())).map((r: string) => r.trim().toLowerCase()))].slice(0, 10)
    : base.roi.recipients;

  return {
    sla: {
      firstResponseMinutes: clampInt(sla.firstResponseMinutes ?? base.sla.firstResponseMinutes, 1, 1440, base.sla.firstResponseMinutes),
      resolutionMinutes: clampInt(sla.resolutionMinutes ?? base.sla.resolutionMinutes, 5, 10080, base.sla.resolutionMinutes),
    },
    followup: {
      enabled: typeof fu.enabled === 'boolean' ? fu.enabled : base.followup.enabled,
      autoQueue: typeof fu.autoQueue === 'boolean' ? fu.autoQueue : base.followup.autoQueue,
      maxTouches: clampInt(fu.maxTouches ?? base.followup.maxTouches, 1, 6, base.followup.maxTouches),
      cooldownDays: clampInt(fu.cooldownDays ?? base.followup.cooldownDays, 0, 30, base.followup.cooldownDays),
      minLeadScore: clampInt(fu.minLeadScore ?? base.followup.minLeadScore, 0, 100, base.followup.minLeadScore),
      channels: channels.length ? channels : base.followup.channels,
    },
    roi: {
      enabled: typeof roi.enabled === 'boolean' ? roi.enabled : base.roi.enabled,
      cadence: roi.cadence === 'daily' || roi.cadence === 'monthly' ? roi.cadence : roi.cadence === 'weekly' ? 'weekly' : base.roi.cadence,
      hourUtc: clampInt(roi.hourUtc ?? base.roi.hourUtc, 0, 23, base.roi.hourUtc),
      weekday: clampInt(roi.weekday ?? base.roi.weekday, 0, 6, base.roi.weekday),
      dayOfMonth: clampInt(roi.dayOfMonth ?? base.roi.dayOfMonth, 1, 28, base.roi.dayOfMonth),
      recipients,
      periodDays: clampInt(roi.periodDays ?? base.roi.periodDays, 1, 90, base.roi.periodDays),
      avgDealValue: 'avgDealValue' in roi ? nullableMoney(roi.avgDealValue, 10_000_000) : base.roi.avgDealValue,
      closeRatePct: 'closeRatePct' in roi ? nullableMoney(roi.closeRatePct, 100) : base.roi.closeRatePct,
      monthlyCost: 'monthlyCost' in roi ? nullableMoney(roi.monthlyCost, 10_000_000) : base.roi.monthlyCost,
      currency: typeof roi.currency === 'string' && /^[A-Za-z]{3}$/.test(roi.currency.trim())
        ? roi.currency.trim().toUpperCase() : base.roi.currency,
      lastRunAt: scheduleTimestamp(roi.lastRunAt, base.roi.lastRunAt),
      nextRunAt: scheduleTimestamp(roi.nextRunAt, base.roi.nextRunAt),
      lastStatus: typeof roi.lastStatus === 'string' ? roi.lastStatus.slice(0, 200) : base.roi.lastStatus,
    },
  };
}

/**
 * Pre-hijack plant check (security48): does `next` newly arm an
 * autopilot exfil/spam schedule relative to `current` — a NEW ROI
 * recipient, ROI schedule switched on, or followup/autoQueue switched
 * on? Round-tripping the stored config, disabling, removing
 * recipients, and unrelated edits (SLA, cadence, currency) are not
 * plants, so wholesale settings saves by an unverified owner stay open.
 */
export function isNewAutopilotPlant(current: AutopilotConfig, next: AutopilotConfig): boolean {
  const storedRecipients = new Set(current.roi.recipients);
  if (next.roi.recipients.some((r) => !storedRecipients.has(r))) return true;
  if (next.roi.enabled && !current.roi.enabled) return true;
  if (next.followup.enabled && !current.followup.enabled) return true;
  if (next.followup.autoQueue && !current.followup.autoQueue) return true;
  return false;
}

export function channelOfConversation(conversation: Conversation): 'website' | 'whatsapp' {
  return conversation.sessionId.startsWith('whatsapp:') ? 'whatsapp' : 'website';
}

// ─── Presence ────────────────────────────────────────────────────────────────

export interface PresenceEntry {
  agentId: string;
  name: string | null;
  status: PresenceStatus;
  lastSeenAt: string;
  activeConversations: number;
}

const PRESENCE_TTL_MS = 90_000;

/**
 * In-process presence registry fed by dashboard heartbeats. It is a live
 * view only — a restart forgets it, and the API says so instead of
 * pretending presence is durable.
 */
export class PresenceStore {
  private tenants = new Map<string, Map<string, PresenceEntry>>();

  heartbeat(tenantId: string, agentId: string, input: { name?: string | null; status?: PresenceStatus; activeConversations?: number }, now = new Date()): PresenceEntry {
    let agents = this.tenants.get(tenantId);
    if (!agents) { agents = new Map(); this.tenants.set(tenantId, agents); }
    const entry: PresenceEntry = {
      agentId,
      name: input.name?.slice(0, 80) || agents.get(agentId)?.name || null,
      status: input.status === 'busy' || input.status === 'away' ? input.status : 'available',
      lastSeenAt: now.toISOString(),
      activeConversations: Math.max(0, Math.min(200, Math.round(input.activeConversations || 0))),
    };
    agents.set(agentId, entry);
    return entry;
  }

  list(tenantId: string, now = new Date()): PresenceEntry[] {
    const agents = this.tenants.get(tenantId);
    if (!agents) return [];
    const out: PresenceEntry[] = [];
    for (const entry of agents.values()) {
      const age = now.getTime() - new Date(entry.lastSeenAt).getTime();
      if (age > PRESENCE_TTL_MS * 4) { agents.delete(entry.agentId); continue; }
      out.push(age > PRESENCE_TTL_MS ? { ...entry, status: 'offline' } : entry);
    }
    // hunt1753: online first (then agentId) so the routes' top-50
    // payload cap keeps the people available now instead of 50
    // offline rows that happen to sort first by agentId.
    return out.sort((a, b) =>
      Number(a.status === 'offline') - Number(b.status === 'offline')
      || a.agentId.localeCompare(b.agentId));
  }
}

// ─── Copilot drafts ──────────────────────────────────────────────────────────

export interface CopilotDraft {
  id: string;
  label: string;
  text: string;
  rationale: string;
}

export interface CopilotResult {
  conversationId: string;
  channel: 'website' | 'whatsapp';
  topic: string;
  waitingOn: 'visitor' | 'team' | 'nobody';
  nextBestAction: string;
  confidence: number;
  riskFlags: string[];
  drafts: CopilotDraft[];
  sources: string[];
}

const TOPIC_PATTERNS: Array<{ topic: string; re: RegExp; risk?: string }> = [
  { topic: 'pricing', re: /\b(price|pricing|cost|quote|discount|how much|budget|afford)\b/i, risk: 'Visitor asked about money — confirm the exact figure before sending; the draft deliberately quotes none.' },
  { topic: 'booking', re: /\b(book|appointment|demo|schedule|call|meeting|trial)\b/i },
  { topic: 'availability', re: /\b(stock|available|in stock|delivery|shipping|when will|lead time)\b/i, risk: 'Visitor asked about availability/delivery — verify before promising a date or stock level.' },
  { topic: 'integration', re: /\b(integrat|api|connect|migrat|setup|install|compatib)\b/i },
  { topic: 'support', re: /\b(broken|error|bug|not working|refund|cancel|complaint|angry)\b/i, risk: 'Support/complaint tone — a human should own this reply.' },
  { topic: 'human_request', re: /\b(human|real person|agent|representative|talk to someone)\b/i, risk: 'Visitor explicitly asked for a human — take over rather than sending a canned reply.' },
];

function firstName(lead: Lead | null): string | null {
  const name = lead?.name?.trim();
  return name ? name.split(/\s+/)[0] : null;
}

export function buildCopilotDrafts(
  conversation: Conversation,
  messages: Message[],
  lead: Lead | null,
  tone: DraftTone = 'friendly',
  options: {
    /** False for a known store: booking/demo is an appointment
     *  signal, so generic words ("call", "meeting", "trial") must
     *  not produce a booking topic or "booked in" draft. */
    includeBookingTopic?: boolean;
    /** False for a known booking/SaaS tenant: stock/shipping is a
     *  store signal. Generic availability words ("available",
     *  "when will") still match with a date-only draft/risk. */
    includeStoreAvailabilityTopic?: boolean;
  } = {},
): CopilotResult {
  const sorted = [...messages].sort((a, b) => a.sequenceNumber - b.sequenceNumber);
  const last = sorted[sorted.length - 1];
  const lastVisitor = [...sorted].reverse().find((m) => m.role === 'user');
  const intel = computeConversationIntel(conversation, sorted, lead);
  const patterns = TOPIC_PATTERNS.flatMap((p) => {
    if (p.topic === 'booking' && options.includeBookingTopic === false) return [];
    if (p.topic === 'availability' && options.includeStoreAvailabilityTopic === false) {
      return [{
        topic: p.topic,
        re: /\b(available|when will)\b/i,
        risk: 'Visitor asked about availability — verify before promising a date.',
      }];
    }
    return [p];
  });
  const matched = lastVisitor ? patterns.find((p) => p.re.test(lastVisitor.content)) : undefined;
  const topic = matched?.topic || 'general';
  const riskFlags: string[] = [];
  if (matched?.risk) riskFlags.push(matched.risk);
  if (intel.objections.length) riskFlags.push(`Objection on record: ${intel.objections.join(', ')}.`);
  if (!lastVisitor) riskFlags.push('No visitor message yet — drafts are an opening, not an answer.');

  const name = firstName(lead);
  const hello = tone === 'concise' ? '' : name ? `Hi ${name}, ` : 'Hi there, ';
  const waitingOn: CopilotResult['waitingOn'] = !last ? 'nobody' : last.role === 'user' ? 'team' : 'visitor';

  const topicLine: Record<string, string> = {
    pricing: 'thanks for asking about pricing. I want to give you the exact figure for what you need rather than a rough range — could you tell me which option you are looking at, and I will confirm it right away?',
    booking: 'happy to get that booked in. What day and time works best for you, and is email or phone the better way to confirm?',
    availability: 'let me check the current availability for you so I do not promise a date I cannot keep. I will confirm here as soon as I have it.',
    integration: 'good question on setup. Tell me what you are connecting it to and I will walk you through the exact steps for your case.',
    support: 'sorry you are hitting this — I am taking it over personally. Could you share what you see on screen, and I will stay on it until it is resolved?',
    human_request: 'you have a real person now — I have read the conversation so far, so you do not need to repeat yourself. How can I help?',
    general: 'thanks for your message. Could you tell me a little more about what you are trying to achieve, so I point you at the right option first time?',
  };

  const nextStep = lead?.qualificationStatus === 'sales_qualified' || (lead?.leadScore ?? 0) >= 60
    ? 'You look like a strong fit — would a short call this week help you decide faster?'
    : 'If it helps, I can also send a short summary you can share with your team.';

  const drafts: CopilotDraft[] = waitingOn === 'visitor'
    ? [
        {
          id: 'gentle-nudge', label: 'Gentle nudge',
          text: `${hello}just checking in — did my last message answer your question, or would a quick summary of the options help?`.trim(),
          rationale: 'The team replied last; a light nudge reopens without pressure.',
        },
        {
          id: 'value-recap', label: 'Value recap',
          text: `${hello}quick recap so you have it in one place: ${nextStep} No rush either way.`.trim(),
          rationale: 'Recaps the next step for a visitor who may have gone quiet.',
        },
        {
          id: 'close-loop', label: 'Close the loop',
          text: `${hello}I will close this thread for now so it does not sit open — reply here any time and it picks up right where we left off.`.trim(),
          rationale: 'Polite close that keeps the door open.',
        },
      ]
    : [
        {
          id: 'direct-answer', label: 'Direct answer',
          text: `${hello}${topicLine[topic]}`.trim(),
          rationale: `Matches the detected topic (${topic}) and asks only for what is missing.`,
        },
        {
          id: 'answer-plus-next-step', label: 'Answer + next step',
          text: `${hello}${topicLine[topic]} ${nextStep}`.trim(),
          rationale: 'Same answer, plus one clear next step while intent is warm.',
        },
        {
          id: 'concise', label: 'Concise',
          text: topic === 'human_request'
            ? 'You have a real person now — how can I help?'
            : topic === 'booking'
              ? 'Happy to book that in — what day and time suits you best?'
              : 'Thanks for that — could you share a bit more detail so I give you an exact answer?',
          rationale: 'Short variant for WhatsApp-style threads.',
        },
      ];

  const confidence = Math.min(95, 45 + (lastVisitor ? 20 : 0) + (lead ? 15 : 0) + (matched ? 10 : 0) + Math.min(5, intel.turnCount));
  return {
    conversationId: conversation.id,
    channel: channelOfConversation(conversation),
    topic,
    waitingOn,
    nextBestAction: topic === 'human_request' || conversation.sessionState === 'human_takeover'
      ? 'Human takeover — reply personally.'
      : waitingOn === 'team'
        ? 'Reply now; the visitor is waiting on the team.'
        : waitingOn === 'visitor'
          ? 'Wait, or send one gentle nudge if the SLA clock is running.'
          : 'Open the conversation with a greeting.',
    confidence,
    riskFlags,
    drafts,
    sources: ['conversation transcript', ...(lead ? ['captured lead record'] : [])],
  };
}

// ─── SLA ─────────────────────────────────────────────────────────────────────

export interface SlaEntryInput {
  conversation: Conversation;
  messages: Message[];
  lead: Lead | null;
  /** security90: DB-side summary over the same first-500
   *  message window (MessageRepository.summarizeByConversations).
   *  When present, computeSla/buildChannelHub read it instead
   *  of `messages` byte-identically, so the overview/SLA/
   *  channels/ROI consumers need not batch-load up to 500 full
   *  messages per scanned conversation; absent (structural
   *  fakes) the message list is read exactly as before. */
  messageSummary?: ConversationMessageSummary;
}

export interface SlaRow {
  conversationId: string;
  sessionId: string;
  channel: 'website' | 'whatsapp';
  status: 'breached' | 'at_risk' | 'waiting' | 'answered' | 'closed';
  waitingMinutes: number | null;
  /** dash0153: when the current unanswered run began (first
   *  visitor message since the last reply); null when not
   *  waiting. waitingMinutes is measured from here. */
  waitingSinceAt: string | null;
  firstResponseMinutes: number | null;
  assignedAgentId: string | null;
  leadScore: number | null;
  lastVisitorMessageAt: string | null;
}

export function computeSla(entries: SlaEntryInput[], policy: SlaPolicy, now = new Date()) {
  const rows: SlaRow[] = entries.map(({ conversation, messages, lead, messageSummary }) => {
    const sorted = messageSummary
      ? []
      : [...messages].sort((a, b) => a.sequenceNumber - b.sequenceNumber);
    const firstVisitor = sorted.find((m) => m.role === 'user');
    const firstReply = firstVisitor
      ? sorted.find((m) => m.role !== 'user' && new Date(m.createdAt).getTime() >= new Date(firstVisitor.createdAt).getTime())
      : undefined;
    const firstVisitorAt = messageSummary ? messageSummary.firstVisitorAt : firstVisitor?.createdAt || null;
    const firstReplyAt = messageSummary ? messageSummary.firstReplyAt : firstReply?.createdAt || null;
    const firstResponseMinutes = firstVisitorAt && firstReplyAt
      ? Math.max(0, Math.round((new Date(firstReplyAt).getTime() - new Date(firstVisitorAt).getTime()) / 60000))
      : null;
    const last = sorted[sorted.length - 1];
    const lastVisitor = [...sorted].reverse().find((m) => m.role === 'user');
    const lastRole = messageSummary ? messageSummary.lastRole : last?.role || null;
    const lastVisitorAt = messageSummary ? messageSummary.lastVisitorAt : lastVisitor?.createdAt || null;
    const closed = conversation.sessionState === 'closed' || conversation.status === 'ended';
    const waiting = !closed && lastRole === 'user';
    // dash0153: the wait runs from the first message of the
    // current unanswered run, not the visitor's last ping — a
    // "?" after 2 unanswered hours read "waiting 1 min", lost
    // the breached status and sank in the longest-waiting
    // queue. Summary path carries waitingSinceAt from SQL;
    // a legacy summary without it falls back to lastVisitorAt
    // (the old behaviour) rather than inventing a start.
    let waitingSinceAt: string | null = null;
    if (waiting) {
      if (messageSummary) {
        waitingSinceAt = messageSummary.waitingSinceAt ?? lastVisitorAt;
      } else {
        for (let i = sorted.length - 1; i >= 0 && sorted[i].role === 'user'; i--) {
          waitingSinceAt = sorted[i].createdAt;
        }
      }
    }
    const waitingMinutes = waiting && waitingSinceAt
      ? Math.max(0, Math.round((now.getTime() - new Date(waitingSinceAt).getTime()) / 60000))
      : null;
    const status: SlaRow['status'] = closed
      ? 'closed'
      : !waiting
        ? 'answered'
        : (waitingMinutes ?? 0) > policy.firstResponseMinutes
          ? 'breached'
          : (waitingMinutes ?? 0) >= policy.firstResponseMinutes * 0.75
            ? 'at_risk'
            : 'waiting';
    return {
      conversationId: conversation.id,
      sessionId: conversation.sessionId,
      channel: channelOfConversation(conversation),
      status,
      waitingMinutes,
      waitingSinceAt,
      firstResponseMinutes,
      assignedAgentId: conversation.assignedAgentId || null,
      leadScore: lead?.leadScore ?? null,
      lastVisitorMessageAt: lastVisitorAt,
    };
  });

  const rank = { breached: 0, at_risk: 1, waiting: 2, answered: 3, closed: 4 } as const;
  rows.sort((a, b) => rank[a.status] - rank[b.status] || (b.waitingMinutes ?? 0) - (a.waitingMinutes ?? 0));
  const measured = rows.filter((r) => r.firstResponseMinutes !== null);
  return {
    policy,
    summary: {
      total: rows.length,
      breached: rows.filter((r) => r.status === 'breached').length,
      atRisk: rows.filter((r) => r.status === 'at_risk').length,
      waiting: rows.filter((r) => r.status === 'waiting').length,
      answered: rows.filter((r) => r.status === 'answered').length,
      unassignedWaiting: rows.filter((r) => r.status !== 'answered' && r.status !== 'closed' && !r.assignedAgentId).length,
      avgFirstResponseMinutes: measured.length
        ? Math.round((measured.reduce((s, r) => s + (r.firstResponseMinutes || 0), 0) / measured.length) * 10) / 10
        : null,
      firstResponseWithinTargetPct: measured.length
        ? Math.round((measured.filter((r) => (r.firstResponseMinutes || 0) <= policy.firstResponseMinutes).length / measured.length) * 100)
        : null,
    },
    rows,
  };
}

// ─── Follow-up autopilot ─────────────────────────────────────────────────────

export interface AutopilotLeadState {
  status?: 'queued' | 'approved' | 'sent' | 'rejected' | 'ready_to_send';
  touchCount?: number;
  lastQueuedAt?: string | null;
  lastSentAt?: string | null;
  channel?: string | null;
  draft?: string | null;
  subject?: string | null;
  queuedBy?: string | null;
  approvedBy?: string | null;
}

export function autopilotStateOf(lead: Lead): AutopilotLeadState {
  const state = (lead.metadata as any)?.autopilot;
  return state && typeof state === 'object' ? state as AutopilotLeadState : {};
}

export function consentOf(lead: Lead): 'granted' | 'unknown' | 'opted_out' {
  const meta = (lead.metadata || {}) as Record<string, any>;
  if (meta.optOut === true || meta.autopilot?.optOut === true || meta.consent === false || meta.marketingConsent === false) return 'opted_out';
  if (meta.consent === true || meta.marketingConsent === true) return 'granted';
  return 'unknown';
}

const SEQUENCE_DELAY_DAYS = [0, 2, 5, 9, 14, 21];

export interface FollowupPlanItem {
  leadId: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  channel: 'email' | 'whatsapp' | 'call_task';
  touch: number;
  reason: string;
  leadScore: number;
  consent: 'granted' | 'unknown' | 'opted_out';
  requiresApproval: true;
  subject: string;
  draft: string;
  dueAt: string;
}

/**
 * Follow-up copy for a pending booking request, per kind. A request
 * is never a confirmed booking, so no line may promise confirmation,
 * a slot, a table, a seat or availability — the team still has to
 * check and reply. (The old generic line said "I can confirm a
 * slot", promising exactly what the booking flow refuses to.)
 */
export function bookingFollowupCopy(kind?: string | null): { subject: string; line: string } {
  switch (kind) {
    case 'demo':
      return {
        subject: 'Following up on your demo request',
        line: 'you sent a demo request — it is not confirmed yet, as the team still needs to check availability. Message us again with times that suit you and a real person will confirm or suggest another time.',
      };
    case 'appointment':
      return {
        subject: 'Following up on your appointment request',
        line: 'you sent an appointment request — it is not confirmed yet, as the team still needs to check availability. Message us again if your preferred time has changed, and a real person will confirm or suggest another time.',
      };
    case 'table':
      return {
        subject: 'Following up on your table reservation request',
        line: 'you sent a table reservation request — the table is not confirmed yet, as the team still needs to check availability. Message us again if your party size or preferred time has changed, and a real person will confirm or suggest another time.',
      };
    case 'viewing':
      return {
        subject: 'Following up on your viewing request',
        line: 'you sent a viewing request — it is not confirmed yet, and property availability is not confirmed here. Message us again if your preferred time has changed, and a real person will confirm or suggest another time.',
      };
    case 'counselling':
      return {
        subject: 'Following up on your counselling request',
        line: 'you sent a counselling request — it is not confirmed yet, and a seat and the exact fee are not confirmed here. Message us again if your preferred time has changed, and a real person will confirm or suggest another time.',
      };
    default:
      return {
        subject: 'Following up on your booking request',
        line: 'you sent a booking request — it is not confirmed yet, as the team still needs to check availability. Message us again if anything has changed, and a real person will confirm or suggest another time.',
      };
  }
}

function pendingBookingKind(lead: Lead): string | null {
  const metadata: any = lead.metadata || {};
  const requests: any[] = Array.isArray(metadata.bookingRequests) && metadata.bookingRequests.length
    ? metadata.bookingRequests
    : (metadata.booking ? [metadata.booking] : []);
  const pending = requests.find((b: any) => b?.status === 'requested');
  return typeof pending?.kind === 'string' ? pending.kind : null;
}

export function planFollowups(
  items: Array<{ lead: Lead; conversation: Conversation | null; messages: Message[] }>,
  rules: FollowupRules,
  now = new Date(),
): { due: FollowupPlanItem[]; excluded: Array<{ leadId: string; reason: string }> } {
  const due: FollowupPlanItem[] = [];
  const excluded: Array<{ leadId: string; reason: string }> = [];

  for (const { lead, conversation, messages } of items) {
    const skip = (reason: string) => excluded.push({ leadId: lead.id, reason });
    if (lead.qualificationStatus === 'disqualified') { skip('disqualified'); continue; }
    if (consentOf(lead) === 'opted_out') { skip('opted_out'); continue; }
    if (isFollowUpExcluded(lead, now)) { skip('followup_completed_or_snoozed'); continue; }
    // CRM-closed (won/lost) deals are not chased (dash0153, same
    // rule as the bell/queue); a pending booking request on such a
    // lead still plans, as a booking follow-up.
    if (isClosedPipelineLead(lead)) { skip('crm_closed'); continue; }
    if (lead.leadScore < rules.minLeadScore) { skip('below_min_lead_score'); continue; }

    const state = autopilotStateOf(lead);
    if (state.status === 'queued' || state.status === 'approved' || state.status === 'ready_to_send') { skip('already_queued'); continue; }
    const touchCount = state.touchCount || 0;
    if (touchCount >= rules.maxTouches) { skip('max_touches_reached'); continue; }

    const lastTouch = state.lastSentAt || state.lastQueuedAt;
    if (lastTouch && now.getTime() - new Date(lastTouch).getTime() < rules.cooldownDays * 86_400_000) {
      skip('in_cooldown'); continue;
    }
    const delayDays = SEQUENCE_DELAY_DAYS[Math.min(touchCount, SEQUENCE_DELAY_DAYS.length - 1)];
    const anchor = new Date(lastTouch || lead.updatedAt).getTime();
    const dueAt = new Date(anchor + delayDays * 86_400_000);
    if (dueAt.getTime() > now.getTime()) { skip('not_due_yet'); continue; }

    const preferWhatsApp = lead.source === 'whatsapp' || (lead.metadata as any)?.channel === 'whatsapp';
    let channel: FollowupPlanItem['channel'] | null = null;
    if (preferWhatsApp && lead.phone && rules.channels.includes('whatsapp')) channel = 'whatsapp';
    else if (lead.email && rules.channels.includes('email')) channel = 'email';
    else if (lead.phone && rules.channels.includes('whatsapp')) channel = 'whatsapp';
    else if (lead.phone && rules.channels.includes('call_task')) channel = 'call_task';
    if (!channel) { skip('no_reachable_channel'); continue; }

    const reason = deriveFollowUpReason(conversation, messages, lead, now);
    const name = firstName(lead);
    const hello = name ? `Hi ${name},` : 'Hi there,';
    const bookingCopy = reason === 'booking_requested'
      ? bookingFollowupCopy(pendingBookingKind(lead)) : null;
    const reasonLine: Record<string, string> = {
      booking_requested: bookingCopy?.line || bookingFollowupCopy(null).line,
      high_buying_intent: 'you were looking at options with us recently — happy to answer anything still open, or send a short summary.',
      purchase_intent: 'you got close to a decision last time — anything I can clarify to help you finish?',
      sales_qualified: 'you look like a strong fit for what we do — would a short call this week be useful?',
      stale_unassigned: 'sorry for the slow reply on our side — picking this up personally now. How can I help?',
      needs_followup: 'just following up on your earlier message — anything you would like me to check for you?',
    };
    due.push({
      leadId: lead.id,
      name: lead.name || null,
      email: lead.email || null,
      phone: lead.phone || null,
      channel,
      touch: touchCount + 1,
      reason,
      leadScore: lead.leadScore,
      consent: consentOf(lead),
      requiresApproval: true,
      subject: bookingCopy?.subject || 'Following up on your enquiry',
      // No "reply STOP": email replies had no inbound handling, so an
      // opt-out by reply was never recorded and follow-ups continued.
      // STOP is honoured in chat/WhatsApp (isStopMessage); say that.
      draft: `${hello} ${reasonLine[reason] || reasonLine.needs_followup}\n\nMessage us again and a real person will pick it up. If you would rather not hear from us, reply STOP in the chat and we will close this out.`,
      dueAt: dueAt.toISOString(),
    });
  }

  due.sort((a, b) => b.leadScore - a.leadScore);
  return { due, excluded };
}

// ─── Multi-channel hub ───────────────────────────────────────────────────────

export function buildChannelHub(input: {
  entries: SlaEntryInput[];
  leads: Lead[];
  /** security86: DB-side email-channel aggregates over the same
   *  scanned lead window (LeadRepository.channelLeadSummary).
   *  When present they replace the three lead-list reads below
   *  byte-identically, so the /channels consumer need not page
   *  50k leads into JS; absent (overview, structural fakes) the
   *  lead list is read exactly as before. */
  leadSummary?: {
    emailCount: number;
    queuedCount: number;
    lastUpdatedAt: string | null;
  };
  widgetConfig: WidgetConfig | null;
  whatsappConfigured: boolean;
  sla: ReturnType<typeof computeSla>;
  /** True when the caller's bounded scan did not read every
   *  conversation/lead, so channel counts cover only the newest
   *  scanned rows and must not pose as exact (hunt0353). */
  truncated?: boolean;
}) {
  const { entries, leads, widgetConfig, whatsappConfigured, sla } = input;
  const byChannel = (id: 'website' | 'whatsapp') => entries.filter((e) => channelOfConversation(e.conversation) === id);
  const lastActivity = (list: SlaEntryInput[]) => {
    const times = list.flatMap((e) => e.messageSummary
      ? (e.messageSummary.maxCreatedAt ? [e.messageSummary.maxCreatedAt] : [])
      : e.messages.map((m) => m.createdAt));
    return times.length ? times.sort().slice(-1)[0] : null;
  };
  const slaFor = (id: 'website' | 'whatsapp') => sla.rows.filter((r) => r.channel === id);

  const channels = [
    {
      id: 'website' as ChannelId, label: 'Website sales agent',
      status: 'live', configured: true,
      detail: 'Conversations from the installed website widget.',
      conversations: byChannel('website').length,
      waiting: slaFor('website').filter((r) => r.status === 'breached' || r.status === 'at_risk' || r.status === 'waiting').length,
      breached: slaFor('website').filter((r) => r.status === 'breached').length,
      lastActivityAt: lastActivity(byChannel('website')),
    },
    {
      id: 'whatsapp' as ChannelId, label: 'WhatsApp',
      status: whatsappConfigured ? 'live' : 'needs_setup', configured: whatsappConfigured,
      detail: whatsappConfigured
        ? 'Inbound WhatsApp threads land in the same inbox and SLA clock.'
        : 'WhatsApp is operator-configured for a single tenant (Meta credentials in server config), not self-serve per workspace. Nothing is faked until the operator enables it for this workspace.',
      conversations: byChannel('whatsapp').length,
      waiting: slaFor('whatsapp').filter((r) => r.status === 'breached' || r.status === 'at_risk' || r.status === 'waiting').length,
      breached: slaFor('whatsapp').filter((r) => r.status === 'breached').length,
      lastActivityAt: lastActivity(byChannel('whatsapp')),
    },
    {
      id: 'email' as ChannelId, label: 'Email follow-ups',
      status: widgetConfig?.notificationEmail || widgetConfig?.alertEmails ? 'live' : 'needs_setup',
      configured: !!(widgetConfig?.notificationEmail || widgetConfig?.alertEmails),
      detail: 'Approved follow-up drafts send by email; lead alerts use the configured notification address.',
      conversations: input.leadSummary
        ? input.leadSummary.emailCount
        : leads.filter((l) => !!l.email).length,
      waiting: input.leadSummary
        ? input.leadSummary.queuedCount
        : leads.filter((l) => autopilotStateOf(l).status === 'queued').length,
      breached: 0,
      lastActivityAt: input.leadSummary
        ? input.leadSummary.lastUpdatedAt
        : leads.map((l) => l.updatedAt).sort().slice(-1)[0] || null,
    },
    {
      id: 'slack' as ChannelId, label: 'Slack alerts',
      status: widgetConfig?.slackWebhookUrl ? 'live' : 'needs_setup',
      configured: !!widgetConfig?.slackWebhookUrl,
      detail: 'Qualified-lead alerts to Slack. The webhook URL itself is never shown here.',
      conversations: 0, waiting: 0, breached: 0, lastActivityAt: null,
    },
    {
      id: 'webhook' as ChannelId, label: 'Custom webhook / CRM',
      status: widgetConfig?.customWebhookUrl ? 'live' : 'needs_setup',
      configured: !!widgetConfig?.customWebhookUrl,
      detail: 'Lead events pushed to your CRM endpoint. The URL itself is never shown here.',
      conversations: 0, waiting: 0, breached: 0, lastActivityAt: null,
    },
  ];

  // dash1353: the inbox list is capped at the top 50 open rows,
  // but `truncated` only covers the caller's scan bound — inside
  // the scan, 60 open chats rendered as a complete-looking list
  // of 50 while the SLA cards counted all 60. inboxTotal is the
  // open-row count before the cap so the page can say
  // "Showing 50 of N"; closed rows never count toward it.
  const openRows = sla.rows.filter((r) => r.status !== 'closed');
  const inbox = openRows
    .slice(0, 50)
    .map((row) => {
      const entry = entries.find((e) => e.conversation.id === row.conversationId);
      const lastVisitor = entry && !entry.messageSummary
        ? [...entry.messages].reverse().find((m) => m.role === 'user') : undefined;
      return {
        ...row,
        visitorName: entry?.lead?.name || null,
        visitorEmail: entry?.lead?.email || null,
        preview: entry?.messageSummary
          ? (entry.messageSummary.lastVisitorPreview?.slice(0, 140) ?? null)
          : lastVisitor ? lastVisitor.content.slice(0, 140) : null,
      };
    });

  return { channels, inbox, inboxTotal: openRows.length, truncated: input.truncated === true };
}

// ─── ROI report ──────────────────────────────────────────────────────────────

export function buildRoiReport(input: {
  entries: SlaEntryInput[];
  leads: Lead[];
  periodDays: number;
  avgDealValue: number | null;
  closeRatePct: number | null;
  monthlyCost: number | null;
  currency: string;
  now?: Date;
  /** False for a known store: booking/demo counts are an
   *  appointment signal and must not leak into its ROI report or
   *  the emailed report text (same server gate as revenue
   *  attribution). Absent = recorded-data rescue. */
  includeBookings?: boolean;
  /** Owner words for the booking/demo count in the report text.
   *  A SaaS owner asked for demos, not bookings — the dashboard
   *  already labels it "Demo requests" (bookingRequestsLabel), so
   *  the dry-run/scheduled-email text must say the same. Absent =
   *  "Booking requests" (clinic/unknown recorded-data rescue). */
  bookingRequestsLabel?: string;
  /** True when the caller's bounded scan did not read every
   *  conversation/lead (hunt0353): period counts then cover only
   *  the newest scanned rows, so the report — dashboard, dry-run
   *  text and scheduled email alike — must say partial, never
   *  present the undercount as exact. */
  truncated?: boolean;
  /** security87: DB-side lead aggregates over the same scanned
   *  lead window (LeadRepository.roiLeadSummary), computed at
   *  this report's exact cutoff. When present they replace the
   *  lead-list reads below byte-identically, so the ROI
   *  consumers need not page 50k leads into JS; absent
   *  (overview, structural fakes) the lead list is read
   *  exactly as before. */
  leadSummary?: {
    periodLeads: number;
    qualifiedLeads: number;
    websiteLeads: number;
    whatsappLeads: number;
    bookingRequests: number;
    queuedCount: number;
    sentCount: number;
  };
}) {
  const now = input.now || new Date();
  const cutoff = now.getTime() - input.periodDays * 86_400_000;
  const entries = input.entries.filter((e) => new Date(e.conversation.startedAt).getTime() >= cutoff);
  const leads = input.leads.filter((l) => new Date(l.createdAt).getTime() >= cutoff);
  const qualified = leads.filter((l) => l.qualificationStatus === 'sales_qualified');
  const summary = input.leadSummary;
  const leadCount = summary ? summary.periodLeads : leads.length;
  const qualifiedCount = summary ? summary.qualifiedLeads : qualified.length;
  // A booking belongs to the period it was requested in (sup2032),
  // same attribution as the visitor funnel's booking stage — not
  // the period its lead was created in. Filtering by lead creation
  // dropped a returning visitor (old lead) who booked this period
  // from the "Last N days" report, and counted a pre-period booking
  // sitting on a fresh/imported lead as this period's. A request
  // with no timestamp falls back to the lead's creation, matching
  // serializeBooking and the visitor funnel. Lead/qualified counts
  // above stay period-cohort counts.
  const bookingRequested = input.leads.filter((l) => {
    const meta = (l.metadata || {}) as Record<string, any>;
    const requests = Array.isArray(meta.bookingRequests) ? meta.bookingRequests : meta.booking ? [meta.booking] : [];
    // Completed / no_show stood as confirmed bookings; counting only
    // requested/confirmed dropped them from the ROI report when the
    // owner closed them out, disagreeing with the visitor funnel
    // booking stage (dash2232) and the bookings list. Declined /
    // cancelled never count.
    return requests.some((b: any) => {
      if (!['requested', 'confirmed', 'completed', 'no_show'].includes(b?.status)) return false;
      const at = typeof b.requestedAt === 'string' && b.requestedAt ? b.requestedAt : l.createdAt;
      return new Date(at).getTime() >= cutoff;
    });
  });
  const handoffs = entries.filter((e) => e.conversation.sessionState === 'human_takeover' || e.conversation.takeoverAt);
  const sla = computeSla(entries, DEFAULT_AUTOPILOT_CONFIG.sla, now);
  const queued = summary ? summary.queuedCount
    : input.leads.filter((l) => autopilotStateOf(l).status === 'queued').length;
  const sent = summary ? summary.sentCount
    : input.leads.filter((l) => autopilotStateOf(l).lastSentAt && new Date(autopilotStateOf(l).lastSentAt!).getTime() >= cutoff).length;

  const missingInputs: string[] = [];
  if (!input.avgDealValue) missingInputs.push('avgDealValue');
  if (input.closeRatePct === null) missingInputs.push('closeRatePct');
  if (!input.monthlyCost) missingInputs.push('monthlyCost');

  const estimatedPipeline = input.avgDealValue ? Math.round(qualifiedCount * input.avgDealValue) : null;
  const expectedRevenue = estimatedPipeline !== null && input.closeRatePct !== null
    ? Math.round(estimatedPipeline * (input.closeRatePct / 100)) : null;
  const periodCost = input.monthlyCost ? Math.round(input.monthlyCost * (input.periodDays / 30)) : null;
  const roiPct = expectedRevenue !== null && periodCost
    ? Math.round(((expectedRevenue - periodCost) / periodCost) * 100) : null;

  const channelBreakdown = (['website', 'whatsapp'] as const).map((id) => ({
    channel: id,
    conversations: entries.filter((e) => channelOfConversation(e.conversation) === id).length,
    leads: summary
      ? (id === 'whatsapp' ? summary.whatsappLeads : summary.websiteLeads)
      : leads.filter((l) => (id === 'whatsapp' ? l.source === 'whatsapp' : l.source !== 'whatsapp')).length,
  }));

  return {
    periodDays: input.periodDays,
    generatedAt: now.toISOString(),
    currency: input.currency,
    conversations: entries.length,
    leads: leadCount,
    qualifiedLeads: qualifiedCount,
    bookingRequests: input.includeBookings === false ? null
      : summary ? summary.bookingRequests : bookingRequested.length,
    bookingRequestsLabel: input.bookingRequestsLabel || 'Booking requests',
    handoffs: handoffs.length,
    // Period leads are not a subset of period conversations:
    // demo-form, manual/webhook and returning-visitor leads are
    // created in the period with no conversation started in it, so
    // the ratio can exceed the base. Same honesty rule as the
    // visitor funnel — null, never a >100% "conversion".
    leadConversionPct: entries.length && leadCount <= entries.length
      ? Math.round((leadCount / entries.length) * 100)
      : null,
    qualifiedPct: leadCount ? Math.round((qualifiedCount / leadCount) * 100) : null,
    avgFirstResponseMinutes: sla.summary.avgFirstResponseMinutes,
    slaBreaches: sla.summary.breached,
    followupsQueued: queued,
    followupsSent: sent,
    channelBreakdown,
    estimatedPipeline,
    expectedRevenue,
    periodCost,
    roiPct,
    missingInputs,
    truncated: input.truncated === true,
    note: (missingInputs.length
      ? `Money figures need your real inputs (${missingInputs.join(', ')}) — counts above are measured, revenue is not invented.`
      : 'Revenue is an estimate from your supplied deal value and close rate, applied to measured qualified leads.')
      + (input.truncated === true
        ? ' Partial report: this workspace has more conversations/leads than one scan reads, so counts cover the newest scanned rows only and may undercount the period.'
        : ''),
  };
}

export function renderRoiReportText(report: ReturnType<typeof buildRoiReport>, tenantName: string): string {
  const money = (v: number | null) => (v === null ? 'not set' : `${report.currency} ${v.toLocaleString('en-US')}`);
  return [
    `BurFlow ROI report — ${tenantName}`,
    `Last ${report.periodDays} days, generated ${report.generatedAt}`,
    ...(report.truncated
      ? ['Partial report: counts cover the newest scanned conversations/leads only and may undercount the period.']
      : []),
    '',
    `Conversations: ${report.conversations}`,
    report.leadConversionPct === null
      ? `Leads captured: ${report.leads}`
      : `Leads captured: ${report.leads} (${report.leadConversionPct}% of conversations)`,
    `Sales-qualified leads: ${report.qualifiedLeads} (${report.qualifiedPct ?? '—'}% of leads)`,
    ...(report.bookingRequests === null ? [] : [`${report.bookingRequestsLabel}: ${report.bookingRequests}`]),
    `Human handoffs: ${report.handoffs}`,
    `Average first response: ${report.avgFirstResponseMinutes ?? '—'} min`,
    `Currently breaching SLA: ${report.slaBreaches}`,
    `Follow-ups queued: ${report.followupsQueued} · sent in period: ${report.followupsSent}`,
    '',
    `Estimated pipeline: ${money(report.estimatedPipeline)}`,
    `Expected revenue: ${money(report.expectedRevenue)}`,
    `Period cost: ${money(report.periodCost)}`,
    `Estimated ROI: ${report.roiPct === null ? 'not set' : `${report.roiPct}%`}`,
    '',
    report.note,
  ].join('\n');
}

/** Next scheduled run strictly after `from`, in UTC. */
export function nextReportRun(schedule: Pick<RoiSchedule, 'cadence' | 'hourUtc' | 'weekday' | 'dayOfMonth'>, from = new Date()): Date {
  const candidate = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate(), schedule.hourUtc, 0, 0, 0));
  if (schedule.cadence === 'daily') {
    if (candidate.getTime() <= from.getTime()) candidate.setUTCDate(candidate.getUTCDate() + 1);
    return candidate;
  }
  if (schedule.cadence === 'weekly') {
    let add = (schedule.weekday - candidate.getUTCDay() + 7) % 7;
    if (add === 0 && candidate.getTime() <= from.getTime()) add = 7;
    candidate.setUTCDate(candidate.getUTCDate() + add);
    return candidate;
  }
  candidate.setUTCDate(Math.min(schedule.dayOfMonth, 28));
  if (candidate.getTime() <= from.getTime()) {
    candidate.setUTCMonth(candidate.getUTCMonth() + 1);
    candidate.setUTCDate(Math.min(schedule.dayOfMonth, 28));
  }
  return candidate;
}
