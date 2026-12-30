import { Router, Request, Response } from 'express';
import {
  TenantRepository, ConversationRepository, MessageRepository, LeadRepository,
  WidgetConfigRepository, Lead, UserRepository, ConversationMessageSummary,
  UnansweredQuestionClusterRepository,
} from '@conversation-engine/saas-core';
import {
  buildKnowledgeGapDigest, renderKnowledgeGapDigestText,
} from '../services/weekly-digest';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { staffOrAbove, adminOrOwner } from '../middleware/roles';
import type { AsyncSqlDatabase } from '@conversation-engine/saas-core';
import { createRateLimit } from '../middleware/rate-limit';
import { requireJsonObject, validateUUID } from '../middleware/validate';
import { getEmailService, EmailPayload, claimFollowupEmail, claimRoiEmail } from '../services/email';
import { mergeLeadMetadata } from '../services/lead-metadata-merge';
import { claimHeavyScan } from '../services/heavy-scan-budget';
import { resolveTenantBusinessKind } from '../services/order-feed';
import { recordBackgroundJobTick } from '../utils/background-jobs';
import {
  AutopilotConfig, DEFAULT_AUTOPILOT_CONFIG, FollowupRules, PresenceStore, SlaEntryInput,
  autopilotStateOf, buildChannelHub, buildCopilotDrafts, buildRoiReport,
  computeSla, consentOf, nextReportRun, planFollowups, renderRoiReportText,
  sanitizeAutopilotConfig, isNewAutopilotPlant, DraftTone,
} from '../services/copilot-autopilot';

const logger = createLogger('saas-api:copilot-autopilot');
// Bounded paged scan (hunt0353, following the sup0232 follow-up-queue
// pattern): loadEntries used to read only page 1 at 500 conversations /
// 500 leads, newest-first, discarding the repo totals — so plan, ROI,
// SLA and channel counts silently covered the newest 500 with no
// truncated flag, dropping exactly the oldest due follow-ups and
// breached SLA rows. Leads are rows only, so they scan to the same
// 50k bound as the follow-up queue; conversations carry messages, so
// their bound is lower and messages load batched per page. Past
// either bound, truncated + scanned/total say so on every surface.
const CONVERSATION_PAGE = 500;
const MAX_CONVERSATION_SCAN = 5000;
const LEAD_PAGE = 1000;
const MAX_LEAD_SCAN = 50_000;
// hunt1553: plan/run shipped the whole follow-up plan (every due
// draft text + every excluded row, up to the 50k lead scan bound)
// while overview already capped due/queuedItems at the top 50
// (sup1432). Same cap here, with the pre-cap total and an explicit
// capped flag per list so a capped list never poses as complete.
// The queue action itself is never capped — only its response.
// hunt1753: the presence team list likewise shipped whole on
// overview + POST/GET /presence (the POST is the hub's 30s poll)
// with no total; same helper caps it, with the pre-cap online
// count alongside so "Team online" never reads the capped list.
// PresenceStore.list sorts online-first, so the kept rows are the
// people available now.
// sup1632: GET /sla likewise spread computeSla whole (every row
// up to the 5k conversation scan bound) while overview capped
// sla.rows at 50 + rowsTotal; same helper caps it too.
const PAYLOAD_LIST_CAP = 50;
function capPayloadList<T>(items: T[]): { items: T[]; total: number; capped: boolean } {
  return {
    items: items.slice(0, PAYLOAD_LIST_CAP),
    total: items.length,
    capped: items.length > PAYLOAD_LIST_CAP,
  };
}

export interface AutopilotDeps {
  tenantRepo: TenantRepository;
  conversationRepo: ConversationRepository;
  messageRepo: MessageRepository;
  leadRepo: LeadRepository;
  widgetConfigRepo: WidgetConfigRepository;
  presenceStore?: PresenceStore;
  /** Optional raw db for the per-type business-kind gate (ROI
   *  booking count). Absent = unknown kind = recorded-data rescue,
   *  never a guessed gate. */
  db?: any;
  /** Pre-hijack plant gate (security48); production wires it. */
  userRepo?: UserRepository;
  /** Knowledge-gap clusters for the weekly digest section of the
   *  scheduled report email. Absent = report text unchanged. */
  clusterRepo?: UnansweredQuestionClusterRepository;
  sendEmail?: (payload: EmailPayload) => Promise<boolean | void>;
  whatsappConfiguredFor?: (tenantId: string) => boolean;
  asyncDb?: AsyncSqlDatabase | null;
}

function settingsOf(tenantRepo: TenantRepository, tenantId: string): Record<string, any> {
  const tenant = tenantRepo.findById(tenantId);
  const settings = (tenant as any)?.settings;
  return settings && typeof settings === 'object' ? settings : {};
}

/** Booking/demo is an appointment signal: a known store gets no
 *  booking count in its ROI report (overview, /reports/roi, dry-run
 *  and the scheduled email all build through here). */
function includeBookingsFor(deps: AutopilotDeps, tenantId: string): boolean {
  return !deps.db || resolveTenantBusinessKind(deps.db, tenantId) !== 'store';
}

/** Owner words for the ROI booking/demo count, per kind — the
 *  report text (dry-run + scheduled email) must match the
 *  dashboard's bookingRequestsLabel, not call SaaS demos bookings. */
function bookingRequestsLabelFor(deps: AutopilotDeps, tenantId: string): string {
  return deps.db && resolveTenantBusinessKind(deps.db, tenantId) === 'saas'
    ? 'Demo requests' : 'Booking requests';
}

export function getAutopilotConfig(deps: AutopilotDeps, tenantId: string): AutopilotConfig {
  return sanitizeAutopilotConfig(settingsOf(deps.tenantRepo, tenantId).autopilot || {}, DEFAULT_AUTOPILOT_CONFIG);
}

export function saveAutopilotConfig(deps: AutopilotDeps, tenantId: string, config: AutopilotConfig): AutopilotConfig {
  const settings = settingsOf(deps.tenantRepo, tenantId);
  deps.tenantRepo.update(tenantId, { settings: { ...settings, autopilot: config } as any });
  return config;
}

/**
 * CAS-merge the autopilot config inside fresh tenant settings
 * (bg-jobs P1-4): `mutate` sees the current config and returns the
 * next one, or null to abort (guard failed — e.g. ROI no longer due
 * because a concurrent tick/manual run already claimed it). Exactly
 * one concurrent caller sees applied=true. Falls back to plain
 * read-modify-write only for structural repo fakes without CAS.
 */
export function mergeAutopilotConfig(
  deps: AutopilotDeps,
  tenantId: string,
  mutate: (fresh: AutopilotConfig) => AutopilotConfig | null,
): { applied: boolean; config: AutopilotConfig } {
  const repo: any = deps.tenantRepo;
  if (typeof repo.mergeTenantSettings === 'function') {
    let seen: AutopilotConfig = getAutopilotConfig(deps, tenantId);
    const { applied } = repo.mergeTenantSettings(tenantId, (settings: Record<string, any>) => {
      const fresh = sanitizeAutopilotConfig(settings.autopilot || {}, DEFAULT_AUTOPILOT_CONFIG);
      seen = fresh;
      const next = mutate(fresh);
      if (next === null) return null;
      seen = next;
      return { ...settings, autopilot: next };
    });
    return { applied, config: seen };
  }
  const fresh = getAutopilotConfig(deps, tenantId);
  const next = mutate(fresh);
  if (next === null) return { applied: false, config: fresh };
  saveAutopilotConfig(deps, tenantId, next);
  return { applied: true, config: next };
}

export interface AutopilotScan {
  truncated: boolean;
  conversationsTruncated: boolean;
  leadsTruncated: boolean;
  scannedConversations: number;
  totalConversations: number;
  scannedLeads: number;
  totalLeads: number;
}

/**
 * hunt1553: loadEntries paged up to 5,000 conversations + 50,000
 * leads + batched summaries/messages sync on the Atomics.wait
 * bridge on every hub load and hourly scheduler tick, though prod
 * wires asyncDb into autopilotDeps (only the role gates used it).
 * The scan rides the pool only when it is complete (asyncDb
 * get+query AND every async twin); otherwise the exact sync arms
 * below run (partial pool included). A pool error propagates to
 * the handler 500 / scheduler per-tenant catch — never a sync
 * retry, never a partial scan posing as complete.
 */
function autopilotPool(deps: AutopilotDeps): AsyncSqlDatabase | null {
  const db: any = deps.asyncDb;
  if (!db || typeof db.get !== 'function' || typeof db.query !== 'function') return null;
  const twins = [
    deps.conversationRepo.listByTenantAsync,
    deps.conversationRepo.listPeriodInWindowAsync,
    deps.leadRepo.findByTenantAsync,
    deps.leadRepo.findCandidatesForConversationsAsync,
    deps.leadRepo.channelLeadSummaryAsync,
    deps.leadRepo.roiLeadSummaryAsync,
    deps.messageRepo.summarizeByConversationsAsync,
    deps.messageRepo.listByConversationsAsync,
  ];
  return twins.every((fn) => typeof fn === 'function') ? db : null;
}

/**
 * hunt0153: copilot lead-metadata merge writes were the residual named
 * by lat1553 + lat1632 — queueDueFollowups (once per due lead on the
 * hourly scheduler tick + manual run), approve claim/outcome, reject
 * and opt-out all ran the sync CAS (read + CAS update + re-read, up to
 * 3 attempts) on the Atomics.wait bridge though prod wires asyncDb
 * into autopilotDeps and mergeLeadMetadataAsync exists since lat1632.
 * A queue run with N due leads froze the event loop behind N bridge
 * round-trips for concurrent visitor chats during a Neon stall.
 * Pool complete (asyncDb get+run AND the merge twin, the lat1632
 * reminder completeness rule) rides the pool; otherwise the exact
 * sync merge arm (partial pool included). A pool error propagates to
 * the handler 500 / scheduler per-tenant catch — never a sync retry,
 * and a failed approve claim sends nothing. Mutate guards, consent
 * and statuses are the callers' unchanged closures.
 */
async function mergeAutopilotLeadMetadata(
  deps: AutopilotDeps,
  leadId: string,
  tenantId: string,
  mutate: (metadata: Record<string, any>) => Record<string, any> | null,
): Promise<{ lead: Lead | null; applied: boolean }> {
  const db: any = deps.asyncDb;
  if (db && typeof db.get === 'function' && typeof db.run === 'function'
    && typeof deps.leadRepo.mergeLeadMetadataAsync === 'function') {
    return deps.leadRepo.mergeLeadMetadataAsync(db, leadId, tenantId, mutate);
  }
  return mergeLeadMetadata(deps.leadRepo as any, leadId, tenantId, mutate);
}

async function loadEntries(
  deps: AutopilotDeps, tenantId: string,
  opts?: {
    attachmentOnlyLeads?: boolean; conversationCutoffIso?: string;
    skipMessages?: boolean; messageSummaries?: boolean;
  },
): Promise<{ entries: SlaEntryInput[]; leads: Lead[]; scan: AutopilotScan }> {
  const pool = autopilotPool(deps);
  // security88: the ROI consumers read entries only for
  // conversations started in the report period
  // (buildRoiReport filters on startedAt first), so they
  // candidate-narrow DB-side like the lead arms
  // (security85/86/87): only period-started conversations
  // from the same newest-MAX_CONVERSATION_SCAN window cross
  // into JS, and messages load only for them. Scan
  // scanned/total/truncated stay identical (scanned is the
  // window size considered). Overview/plan/queue/SLA/
  // channels read waiting/inbox/follow-up state over every
  // scanned row and keep the full scan. Structural fakes
  // without the window method keep paging.
  const narrowConversations = typeof opts?.conversationCutoffIso === 'string'
    && typeof deps.conversationRepo.listPeriodInWindow === 'function';
  const conversations: ReturnType<ConversationRepository['listByTenant']>['conversations'] = [];
  let totalConversations = 0;
  let scannedConversations = 0;
  if (narrowConversations) {
    const result = pool
      ? await deps.conversationRepo.listPeriodInWindowAsync(
        pool, tenantId, MAX_CONVERSATION_SCAN, opts!.conversationCutoffIso!,
      )
      : deps.conversationRepo.listPeriodInWindow(
        tenantId, MAX_CONVERSATION_SCAN, opts!.conversationCutoffIso!,
      );
    conversations.push(...result.conversations);
    totalConversations = result.total;
    scannedConversations = result.scanned;
  } else {
    for (let page = 1; conversations.length < MAX_CONVERSATION_SCAN; page++) {
      // security91: entries never read lastMessage (message facts
      // come from summaries / the due-only loader), so the scan
      // does not drag 5,000 fat last-message bodies into JS.
      const result = pool
        ? await deps.conversationRepo.listByTenantAsync(
          pool, tenantId, page, CONVERSATION_PAGE, undefined, undefined,
          { includeLastMessage: false },
        )
        : deps.conversationRepo.listByTenant(
          tenantId, page, CONVERSATION_PAGE, undefined, undefined,
          { includeLastMessage: false },
        );
      totalConversations = result.total;
      conversations.push(...result.conversations);
      if (!result.conversations.length || conversations.length >= totalConversations) break;
    }
    scannedConversations = conversations.length;
  }
  // security85: the /sla consumer discards the lead list — only
  // the lead attached to each scanned conversation is read (its
  // score). Candidate-narrow that one consumer DB-side: only
  // leads attachable to a scanned conversation (conversation_id
  // or session_id), drawn from the same newest-MAX_LEAD_SCAN
  // window the paged scan read, cross into JS. Attachment winner,
  // scan scanned/total/truncated stay identical; scannedLeads is
  // the window size the attachment considered, exactly what the
  // paged scan reported. Every other consumer reads the lead
  // list (plan/ROI/queue; /channels narrows separately,
  // security86) and keeps the full scan.
  // Structural fakes without the candidate method keep paging.
  const narrowLeads = opts?.attachmentOnlyLeads === true
    && typeof deps.leadRepo.findCandidatesForConversations === 'function';
  let leads: Lead[] = [];
  let totalLeads = 0;
  let scannedLeads = 0;
  if (narrowLeads) {
    const result = pool
      ? await deps.leadRepo.findCandidatesForConversationsAsync(
        pool,
        tenantId,
        conversations.map((c) => c.id),
        conversations.map((c) => c.sessionId),
        MAX_LEAD_SCAN,
      )
      : deps.leadRepo.findCandidatesForConversations(
        tenantId,
        conversations.map((c) => c.id),
        conversations.map((c) => c.sessionId),
        MAX_LEAD_SCAN,
      );
    leads = result.leads;
    totalLeads = result.total;
    scannedLeads = Math.min(totalLeads, MAX_LEAD_SCAN);
  } else {
    for (let page = 1; leads.length < MAX_LEAD_SCAN; page++) {
      const result = pool
        ? await deps.leadRepo.findByTenantAsync(pool, tenantId, page, LEAD_PAGE)
        : deps.leadRepo.findByTenant(tenantId, page, LEAD_PAGE);
      totalLeads = result.total;
      leads.push(...result.leads);
      if (!result.leads.length || leads.length >= totalLeads) break;
    }
    scannedLeads = leads.length;
  }
  const scan: AutopilotScan = {
    conversationsTruncated: totalConversations > scannedConversations,
    leadsTruncated: totalLeads > scannedLeads,
    truncated: totalConversations > scannedConversations || totalLeads > scannedLeads,
    scannedConversations,
    totalConversations,
    scannedLeads,
    totalLeads,
  };
  const leadByConversation = new Map<string, Lead>();
  const leadBySession = new Map<string, Lead>();
  for (const lead of leads) {
    if (lead.conversationId) leadByConversation.set(lead.conversationId, lead);
    leadBySession.set(lead.sessionId, lead);
  }
  // Batched message load, chunked at the repo's own 500-id cap;
  // structural fakes without the batch method keep the per-row read.
  // security89: the plan/queue consumers skip this entirely and
  // load messages only for due leads' conversations afterwards
  // (planFollowupsNarrowed below) — up to 500 messages for each
  // of 5,000 scanned conversations was pure burn there, since
  // eligibility never reads messages.
  // security90: overview/SLA/channels/ROI read only summary
  // facts per conversation (first-visitor/first-reply/last/
  // last-visitor+preview/max time), so they load one summary
  // row per conversation over the same first-500 window
  // instead of the full messages; overview's plan goes
  // through planFollowupsNarrowed like plan/queue. Structural
  // fakes without the summary method keep the full load.
  const summarize = opts?.messageSummaries === true && !opts?.skipMessages
    && typeof deps.messageRepo.summarizeByConversations === 'function';
  const summariesByConversation = new Map<string, ConversationMessageSummary>();
  if (summarize) {
    for (let i = 0; i < conversations.length; i += CONVERSATION_PAGE) {
      const chunk = conversations.slice(i, i + CONVERSATION_PAGE);
      const summaries = pool
        ? await deps.messageRepo.summarizeByConversationsAsync(pool, tenantId, chunk.map((c) => c.id), 500)
        : deps.messageRepo.summarizeByConversations(tenantId, chunk.map((c) => c.id), 500);
      for (const [id, summary] of summaries) {
        summariesByConversation.set(id, summary);
      }
    }
  }
  const messagesByConversation = new Map<string, ReturnType<MessageRepository['listByConversation']>['messages']>();
  const batchMessages = typeof deps.messageRepo.listByConversations === 'function';
  if (batchMessages && !opts?.skipMessages && !summarize) {
    for (let i = 0; i < conversations.length; i += CONVERSATION_PAGE) {
      const chunk = conversations.slice(i, i + CONVERSATION_PAGE);
      const batch = pool
        ? await deps.messageRepo.listByConversationsAsync(pool, chunk.map((c) => c.id), 500, tenantId)
        : deps.messageRepo.listByConversations(chunk.map((c) => c.id), 500, tenantId);
      for (const [id, messages] of batch) {
        messagesByConversation.set(id, messages);
      }
    }
  }
  const entries = conversations.map((conversation) => ({
    conversation,
    messages: opts?.skipMessages || summarize
      ? []
      : batchMessages
        ? (messagesByConversation.get(conversation.id) || [])
        : deps.messageRepo.listByConversation(conversation.id, 1, 500, tenantId).messages
            .filter((m) => m.tenantId === tenantId),
    lead: leadByConversation.get(conversation.id) || leadBySession.get(conversation.sessionId) || null,
    ...(summarize
      ? {
          messageSummary: summariesByConversation.get(conversation.id) || {
            messageCount: 0, firstVisitorAt: null, firstReplyAt: null,
            lastRole: null, lastVisitorAt: null, lastVisitorPreview: null,
            maxCreatedAt: null, waitingSinceAt: null,
          },
        }
      : {}),
  }));
  return { entries, leads, scan };
}

/**
 * security89: plan/queue message candidate narrowing. The
 * plan/queue consumers read messages only through
 * deriveFollowUpReason, which planFollowups reaches only
 * after every eligibility skip — eligibility is decided from
 * the lead + rules alone, never from messages. So plan once
 * with no messages to find the due set, batch-load messages
 * only for the due leads' attached conversations (the same
 * first-500 window the full scan read, chunked at the repo's
 * 500-id cap; structural fakes without the batch method keep
 * the per-row read), then plan again at the same `now` for
 * the exact reasons. The due/excluded sets cannot differ
 * between passes (messages feed only the reason label), so
 * due/excluded/reason/draft output is byte-identical to the
 * full-scan plan, while cold and excluded conversations'
 * messages never cross into JS. Conversation ids come from
 * this tenant's scanned entries only. Overview plans through
 * here too since security90 (its SLA/hub/ROI panels read
 * message summaries) and must agree.
 *
 * security92: ids alone did not isolate tenants — the batch
 * load matched conversation_id only, so a planted
 * cross-tenant message row inside this tenant's conversation
 * fed deriveFollowUpReason (turn-count reason flip). The
 * loader is tenant-scoped now (batch SQL tenant_id, per-row
 * structural-fake fallback filtered in JS), matching
 * security90's summaries and security91's last_message.
 */
async function planFollowupsNarrowed(
  deps: AutopilotDeps,
  tenantId: string,
  entries: SlaEntryInput[],
  leads: Lead[],
  rules: FollowupRules,
  now: Date,
) {
  const byLead = new Map(entries.filter((e) => e.lead).map((e) => [e.lead!.id, e]));
  const items = (messagesByConversation: Map<string, SlaEntryInput['messages']>) =>
    leads.map((lead) => {
      const entry = byLead.get(lead.id);
      return {
        lead,
        conversation: entry?.conversation || null,
        messages: entry ? (messagesByConversation.get(entry.conversation.id) || []) : [],
      };
    });
  const firstPass = planFollowups(items(new Map()), rules, now);
  if (!firstPass.due.length) return firstPass;
  const dueConversationIds = [...new Set(
    firstPass.due
      .map((item) => byLead.get(item.leadId)?.conversation.id)
      .filter((id): id is string => Boolean(id)),
  )];
  const messagesByConversation = new Map<string, SlaEntryInput['messages']>();
  const pool = autopilotPool(deps);
  if (typeof deps.messageRepo.listByConversations === 'function') {
    for (let i = 0; i < dueConversationIds.length; i += CONVERSATION_PAGE) {
      const chunk = dueConversationIds.slice(i, i + CONVERSATION_PAGE);
      const batch = pool
        ? await deps.messageRepo.listByConversationsAsync(pool, chunk, 500, tenantId)
        : deps.messageRepo.listByConversations(chunk, 500, tenantId);
      for (const [id, messages] of batch) {
        messagesByConversation.set(id, messages);
      }
    }
  } else {
    for (const id of dueConversationIds) {
      messagesByConversation.set(id, deps.messageRepo.listByConversation(id, 1, 500, tenantId).messages
        .filter((m) => m.tenantId === tenantId));
    }
  }
  return planFollowups(items(messagesByConversation), rules, now);
}

async function queueDueFollowups(deps: AutopilotDeps, tenantId: string, actor: string, now = new Date()) {
  const config = getAutopilotConfig(deps, tenantId);
  // security89: messages load only for due leads' conversations.
  const { entries, leads, scan } = await loadEntries(deps, tenantId, { skipMessages: true });
  const plan = await planFollowupsNarrowed(deps, tenantId, entries, leads, config.followup, now);
  // Merge-guarded queueing (bg-jobs P1-5): write only the autopilot
  // slice into FRESH metadata, aborting if the lead opted out or was
  // already queued/sent since the tick snapshot was loaded. The old
  // whole-blob write from the stale snapshot could resurrect an
  // opt-out or revert a booking recorded during the tick.
  const queued: typeof plan.due = [];
  for (const item of plan.due) {
    const { applied } = await mergeAutopilotLeadMetadata(deps, item.leadId, tenantId, (metadata) => {
      if (consentOf({ metadata } as Lead) === 'opted_out') return null;
      const previous = (metadata.autopilot && typeof metadata.autopilot === 'object')
        ? metadata.autopilot : {};
      if (['queued', 'sending', 'ready_to_send'].includes(previous.status)) return null;
      metadata.autopilot = {
        ...previous,
        status: 'queued',
        channel: item.channel,
        draft: item.draft,
        subject: item.subject,
        pendingTouch: item.touch,
        reason: item.reason,
        lastQueuedAt: now.toISOString(),
        queuedBy: actor,
      };
      return metadata;
    });
    if (applied) queued.push(item);
  }
  return { queued, excluded: plan.excluded, scan };
}

/**
 * security87: ROI consumers read the lead list only for
 * period-cohort counts + booking/queued/sent metadata arms
 * over the scanned window, so they candidate-narrow DB-side
 * like /sla (security85) and /channels (security86):
 * attachment candidates for entries + roiLeadSummary at the
 * report's exact cutoff — report/scan output byte-identical,
 * budget claims at the callers stay. Overview/plan/queue read
 * every lead and keep the full scan. Structural fakes
 * without either method keep paging.
 *
 * security88: the conversation side narrows the same way —
 * buildRoiReport filters entries to period-started
 * conversations first, so only those (from the same newest
 * window, at the same exact cutoff) and their messages cross
 * into JS. The two narrowings are independent: a fake
 * missing one method keeps paging that side only.
 */
async function loadRoiEntries(deps: AutopilotDeps, tenantId: string, periodDays: number, now: Date) {
  const cutoffIso = new Date(now.getTime() - periodDays * 86_400_000).toISOString();
  const narrow = typeof deps.leadRepo.findCandidatesForConversations === 'function'
    && typeof deps.leadRepo.roiLeadSummary === 'function';
  const { entries, leads, scan } = await loadEntries(deps, tenantId, {
    ...(narrow ? { attachmentOnlyLeads: true } : {}),
    conversationCutoffIso: cutoffIso,
    // security90: the report reads messages only through
    // computeSla's summary facts.
    messageSummaries: true,
  });
  const pool = autopilotPool(deps);
  const leadSummary = narrow
    ? pool
      ? await deps.leadRepo.roiLeadSummaryAsync(pool, tenantId, MAX_LEAD_SCAN, cutoffIso)
      : deps.leadRepo.roiLeadSummary(tenantId, MAX_LEAD_SCAN, cutoffIso)
    : undefined;
  return { entries, leads, scan, leadSummary };
}

/** Flood-ceiling refusal carrying the exact window wait (ops0253),
 *  so the manual route can answer a coded 429 with
 *  retryAfterSeconds instead of a bare "try again later". */
class RoiEmailRateLimitError extends Error {
  constructor(readonly retryAfterSeconds?: number) {
    super('ROI report email rate limit reached; try again later');
    this.name = 'RoiEmailRateLimitError';
  }
}

async function sendRoiReport(deps: AutopilotDeps, tenantId: string, now = new Date(), idempotencyScope?: string) {
  const config = getAutopilotConfig(deps, tenantId);
  const tenant = deps.tenantRepo.findById(tenantId);
  const { entries, leads, scan, leadSummary } = await loadRoiEntries(deps, tenantId, config.roi.periodDays, now);
  const report = buildRoiReport({
    entries, leads, leadSummary,
    periodDays: config.roi.periodDays,
    avgDealValue: config.roi.avgDealValue,
    closeRatePct: config.roi.closeRatePct,
    monthlyCost: config.roi.monthlyCost,
    currency: config.roi.currency,
    now,
    includeBookings: includeBookingsFor(deps, tenantId), bookingRequestsLabel: bookingRequestsLabelFor(deps, tenantId),
    truncated: scan.truncated,
  });
  let text = renderRoiReportText(report, tenant?.name || 'your workspace');
  // Weekly digest (comp-b): the scheduled report carries the
  // knowledge gaps the agent could not answer, clustered, so the
  // owner fixes them without opening the dashboard. A gap-read
  // failure must not lose the report itself — log and send the
  // measured ROI section alone.
  if (deps.clusterRepo) {
    try {
      const period = config.roi.periodDays <= 1 ? 'today'
        : config.roi.periodDays <= 7 ? 'week' : 'month';
      const clusters = deps.clusterRepo.listByTenant(tenantId, 50, 0, period);
      const digest = buildKnowledgeGapDigest(clusters, {
        truncated: clusters.length >= 50,
      });
      text += `\n${renderKnowledgeGapDigestText(digest, config.roi.periodDays)}`;
    } catch (err) {
      createContextLogger(logger).error(
        { err, tenantId }, 'Knowledge-gap digest section failed; sending report without it');
    }
  }
  // Flood ceiling (security77): manual runs cap per tenant
  // (security60) and scheduled runs are cadence-gated, but minted
  // tenants multiply both against admin-chosen recipients. Claim
  // per-recipient + global slots all-or-nothing before any send —
  // no arbitrary subset of a report is mailed; past the ceiling the
  // run fails honestly (manual 502 / scheduled lastStatus) and a
  // later run inside the window slide still sends.
  const roiClaim = claimRoiEmail(config.roi.recipients);
  if (!roiClaim.ok) {
    throw new RoiEmailRateLimitError(roiClaim.retryAfterSeconds);
  }
  const send = deps.sendEmail || ((payload: EmailPayload) => getEmailService().send(payload));
  for (const to of config.roi.recipients) {
    const sent = await send({
      to, subject: `BurFlow ROI report — last ${config.roi.periodDays} days`, text,
      // Per-period, per-recipient key: a retry/duplicate run for the
      // same due period cannot email the same recipient twice.
      ...(idempotencyScope ? { idempotencyKey: `roi:${tenantId}:${idempotencyScope}:${to}` } : {}),
    });
    if (sent === false) throw new Error(`Email provider rejected the ROI report to ${to}`);
  }
  return { report, text, recipients: config.roi.recipients };
}

/**
 * One scheduler tick for a tenant: queue due follow-ups when auto-queue is
 * on (approval still required to send), and email the ROI report when its
 * schedule is due. The next run is claimed before sending so a slow send
 * cannot double-fire inside this process.
 */
export async function runDueAutopilotForTenant(deps: AutopilotDeps, tenantId: string, now = new Date()) {
  const config = getAutopilotConfig(deps, tenantId);
  const result: Record<string, unknown> = { tenantId, followupsQueued: 0, roiSent: false, roiSkipped: null as string | null };

  if (config.followup.enabled && config.followup.autoQueue) {
    const queued = await queueDueFollowups(deps, tenantId, 'scheduler', now);
    result.followupsQueued = queued.queued.length;
    result.truncated = queued.scan.truncated;
    result.scan = queued.scan;
  }

  if (!config.roi.enabled) {
    result.roiSkipped = 'schedule_disabled';
    return result;
  }
  if (!config.roi.recipients.length) {
    result.roiSkipped = 'no_recipients';
    return result;
  }
  const dueAt = config.roi.nextRunAt ? new Date(config.roi.nextRunAt).getTime() : 0;
  if (dueAt > now.getTime()) {
    result.roiSkipped = 'not_due';
    return result;
  }

  // Atomic claim (bg-jobs P1-4): advance nextRunAt inside a CAS on
  // tenant settings, re-checking due-ness on the fresh config. Two
  // concurrent ticks / manual run-due / instances: exactly one wins,
  // the loser sees already_claimed and sends nothing.
  const dueScope = config.roi.nextRunAt || 'initial';
  let claimedNextRunAt: string | null = null;
  const claim = mergeAutopilotConfig(deps, tenantId, (fresh) => {
    if (!fresh.roi.enabled || !fresh.roi.recipients.length) return null;
    const freshDueAt = fresh.roi.nextRunAt ? new Date(fresh.roi.nextRunAt).getTime() : 0;
    if (freshDueAt > now.getTime()) return null;
    claimedNextRunAt = nextReportRun(fresh.roi, now).toISOString();
    return {
      ...fresh,
      roi: { ...fresh.roi, nextRunAt: claimedNextRunAt, lastRunAt: now.toISOString(), lastStatus: 'sending' },
    };
  });
  if (!claim.applied) {
    result.roiSkipped = 'already_claimed';
    return result;
  }
  const recordOutcome = (lastStatus: string) => {
    // Only the claim owner records the outcome; if the schedule was
    // changed meanwhile (nextRunAt moved), newer config wins.
    mergeAutopilotConfig(deps, tenantId, (fresh) =>
      fresh.roi.nextRunAt === claimedNextRunAt
        ? { ...fresh, roi: { ...fresh.roi, lastStatus } }
        : null);
  };
  try {
    await sendRoiReport(deps, tenantId, now, dueScope);
    recordOutcome('sent');
    result.roiSent = true;
  } catch (err: any) {
    recordOutcome(`failed: ${String(err?.message || err).slice(0, 160)}`);
    result.roiSkipped = 'send_failed';
    createContextLogger(logger).error({ err, tenantId }, 'Scheduled ROI report failed');
  }
  return result;
}

/** Hourly in-process scheduler. Disable with AUTOPILOT_SCHEDULER=off.
 *  Tenant enumeration rides the async pool when the caller wires
 *  listTenantIdsAsync (latency-1653: the hourly tick's inline sync
 *  SELECT froze visitors on the bridge before any per-tenant work);
 *  absent seam = exact sync enumeration. An enumeration error is
 *  caught and logged by the tick (ops 1353) — never a sync retry,
 *  never an unhandled rejection escaping the timer. */
export function startAutopilotScheduler(
  deps: AutopilotDeps & {
    listTenantIds: () => string[];
    listTenantIdsAsync?: () => Promise<string[]>;
  },
  intervalMs = 60 * 60 * 1000,
): NodeJS.Timeout | null {
  if ((process.env.AUTOPILOT_SCHEDULER || '').trim().toLowerCase() === 'off') return null;
  let ticking = false;
  const tick = async () => {
    if (ticking) return; // a slow tick must not overlap the next hour
    ticking = true;
    try {
      const tenantIds = deps.listTenantIdsAsync
        ? await deps.listTenantIdsAsync()
        : deps.listTenantIds();
      // Tick heartbeat (ops 0632, narrowed ops 1353): only once
      // enumeration has succeeded, and again on completion — a
      // begin/finally heartbeat refreshed lastTickAt every hour
      // while enumeration threw before any tenant was scanned, so
      // staleJobs never named autopilot and health read healthy
      // behind a dead loop (no backlog probe contradicts it). A
      // failed tick leaves the seed/last-success stamp to age into
      // stale; the overlap skip above records nothing either.
      recordBackgroundJobTick('autopilot');
      for (const tenantId of tenantIds) {
        try {
          await runDueAutopilotForTenant(deps, tenantId);
        } catch (err) {
          createContextLogger(logger).error({ err, tenantId }, 'Autopilot scheduler tick failed');
        }
      }
      recordBackgroundJobTick('autopilot');
    } catch (err) {
      // Enumeration failure (ops 1353): log and retry next interval,
      // like the reminder scheduler's caught tick (ops 1253) —
      // previously this escaped as an hourly unhandled rejection.
      createContextLogger(logger).error({ err }, 'Autopilot scheduler enumeration failed');
    } finally {
      ticking = false;
    }
  };
  // Seed heartbeat (ops 0632): first tick is an interval out; a first
  // tick that wedges or fails enumeration must still age into stale.
  recordBackgroundJobTick('autopilot');
  const timer = setInterval(() => { void tick(); }, intervalMs);
  if (timer.unref) timer.unref();
  return timer;
}

export function createCopilotAutopilotRoutes(deps: AutopilotDeps): Router {
  const router = Router();
  const presence = deps.presenceStore || new PresenceStore();
  const staff = staffOrAbove(deps.tenantRepo, deps.asyncDb);
  const admin = adminOrOwner(deps.tenantRepo, deps.asyncDb);

  // security60: a manual ROI report run emails up to 10
  // admin-chosen recipients from BurFlow's own mailer on every
  // call — the send claim only blocks while a send is in flight
  // and each run mints a fresh idempotency scope
  // (manual:<timestamp>), so a completed run repeats immediately.
  // It had no per-tenant bound — only per-IP limiters, which IP
  // rotation bypasses — so one free admin could loop the run to
  // flood victim inboxes from BurFlow's sender and burn the shared
  // email quota/reputation (email twin of the security59 replay
  // class). Manual sends are occasional; 10/hour per tenant is
  // generous. Mounted after admin so only admins consume the
  // budget; dry-run previews send nothing and stay exempt. The
  // scheduled run-due path is cadence-gated and untouched.
  const reportRunTenantLimit = createRateLimit({
    windowMs: 3600000,
    max: 10,
    keyFn: (req: Request) => `roi-report-run-tenant:${req.tenantId || req.user?.tenantId || req.ip || 'unknown'}`,
    skip: (req: Request) => (req.body as any)?.dryRun === true,
    message: 'Too many manual ROI report sends from this workspace. Please try again later.',
  });
  const whatsappConfigured = (tenantId: string) =>
    deps.whatsappConfiguredFor ? deps.whatsappConfiguredFor(tenantId) : (process.env.WHATSAPP_TENANT_ID || '').trim() === tenantId;

  router.get('/overview', staff, async (req: Request, res: Response) => {
    try {
      const tenantId = req.tenantId!;
      const config = getAutopilotConfig(deps, tenantId);
      // security84: loadEntries pages 5k conversations + 50k leads
      // + batched messages; pay the shared heavy-scan budget
      // (security82) after role, before the scan. Overview is
      // loaded once per hub visit/action, not polled (only the
      // cheap presence heartbeat polls), so the bound cannot
      // break a legit owner. Same claim on every scan route below.
      if (!claimHeavyScan(req, res)) return;
      // security90: SLA/hub/ROI panels read summary facts only;
      // the follow-up plan loads messages only for due leads
      // (planFollowupsNarrowed, security89) — no full message
      // scan on the hub load.
      const { entries, leads, scan } = await loadEntries(deps, tenantId, { messageSummaries: true });
      const sla = computeSla(entries, config.sla);
      const hub = buildChannelHub({
        entries, leads,
        widgetConfig: deps.widgetConfigRepo.get(tenantId),
        whatsappConfigured: whatsappConfigured(tenantId),
        sla,
        truncated: scan.truncated,
      });
      const plan = await planFollowupsNarrowed(deps, tenantId, entries, leads, config.followup, new Date());
      const presenceList = presence.list(tenantId);
      const cappedPresence = capPayloadList(presenceList);
      res.json({
        config,
        truncated: scan.truncated,
        scan,
        presence: cappedPresence.items,
        presenceTotal: cappedPresence.total,
        presenceOnlineTotal: presenceList.filter((p) => p.status !== 'offline').length,
        presenceCapped: cappedPresence.capped,
        presenceNote: 'Presence is live heartbeat data; it resets when the API restarts.',
        // dash1353: rows/inbox are top-50 capped lists; rowsTotal/
        // inboxTotal carry the pre-cap counts so the caps never
        // pose as complete (scan `truncated` is a separate bound).
        sla: { policy: sla.policy, summary: sla.summary, rows: sla.rows.slice(0, 50), rowsTotal: sla.rows.length, rowsCapped: sla.rows.length > 50, truncated: scan.truncated, scan },
        channels: hub.channels,
        inbox: hub.inbox,
        inboxTotal: hub.inboxTotal,
        followups: {
          truncated: scan.truncated,
          scan,
          // sup1432: due/queuedItems shipped every draft on each
          // hub load (scan bound is 50k leads) and the page rendered
          // every queued card; it only reads the due count. Cap both
          // lists at the top 50 like inbox/SLA rows (dash1353);
          // dueTotal/queued carry the pre-cap counts so the caps
          // never pose as complete. Approving/rejecting the shown
          // drafts and refreshing surfaces the next ones.
          due: plan.due.slice(0, 50),
          dueTotal: plan.due.length,
          excludedCount: plan.excluded.length,
          queued: leads.filter((l) => autopilotStateOf(l).status === 'queued').length,
          queuedItems: leads
            .filter((l) => autopilotStateOf(l).status === 'queued')
            .slice(0, 50)
            .map((l) => ({
              leadId: l.id, name: l.name || null, email: l.email || null, phone: l.phone || null,
              leadScore: l.leadScore, consent: consentOf(l),
              channel: autopilotStateOf(l).channel || null,
              draft: autopilotStateOf(l).draft || null,
              subject: autopilotStateOf(l).subject || null,
            })),
        },
        roi: buildRoiReport({
          entries, leads, periodDays: config.roi.periodDays,
          avgDealValue: config.roi.avgDealValue, closeRatePct: config.roi.closeRatePct,
          monthlyCost: config.roi.monthlyCost, currency: config.roi.currency,
          includeBookings: includeBookingsFor(deps, tenantId), bookingRequestsLabel: bookingRequestsLabelFor(deps, tenantId),
          truncated: scan.truncated,
        }),
      });
    } catch (err) {
      createContextLogger(logger).error({ err }, 'Autopilot overview failed');
      res.status(500).json({ error: 'Failed to load autopilot overview' });
    }
  });

  router.get('/config', staff, (req: Request, res: Response) => {
    res.json({ config: getAutopilotConfig(deps, req.tenantId!) });
  });

  router.put('/config', admin, requireJsonObject, (req: Request, res: Response) => {
    const tenantId = req.tenantId!;
    const current = getAutopilotConfig(deps, tenantId);
    const next = sanitizeAutopilotConfig(req.body, current);
    // lastRunAt/nextRunAt/lastStatus are server-owned schedule state:
    // the dashboard only round-trips the config it read and never
    // edits them, so a client value is either that round-trip or
    // tampering (nextRunAt in the past firing a report outside the
    // cadence, forged 'sending' blocking sends). Always keep the
    // server's own values; the schedule logic below may still move
    // nextRunAt when the schedule itself changes.
    next.roi.lastRunAt = current.roi.lastRunAt;
    next.roi.nextRunAt = current.roi.nextRunAt;
    next.roi.lastStatus = current.roi.lastStatus;
    // Pre-hijack gate (security48): an unverified account (possibly a
    // squatter) must not newly arm ROI recipients/schedule or followup
    // auto-queue. Round-trip/disable/SLA-only saves stay open.
    if (deps.userRepo && isNewAutopilotPlant(current, next)) {
      let verified = false;
      try { verified = Boolean(deps.userRepo.findById(req.user!.sub)?.emailVerified); } catch { verified = false; }
      if (!verified) {
        return res.status(403).json({
          error: 'Verify your email address before setting autopilot report recipients or follow-up schedules. Check your inbox for the verification link.',
          code: 'EMAIL_NOT_VERIFIED',
        });
      }
    }
    if (next.roi.enabled && !next.roi.recipients.length) {
      return res.status(400).json({ error: 'Add at least one report recipient before enabling the schedule' });
    }
    if (next.roi.enabled) {
      const scheduleChanged = JSON.stringify({ ...next.roi, lastRunAt: null, nextRunAt: null, lastStatus: null })
        !== JSON.stringify({ ...current.roi, lastRunAt: null, nextRunAt: null, lastStatus: null });
      if (scheduleChanged || !next.roi.nextRunAt) {
        next.roi.nextRunAt = nextReportRun(next.roi).toISOString();
      }
    } else {
      next.roi.nextRunAt = null;
    }
    saveAutopilotConfig(deps, tenantId, next);
    res.json({ config: next });
  });

  router.post('/presence', staff, requireJsonObject, (req: Request, res: Response) => {
    const tenantId = req.tenantId!;
    const entry = presence.heartbeat(tenantId, req.user!.sub, {
      name: (req.user as any)?.name || null,
      status: req.body.status,
      activeConversations: req.body.activeConversations,
    });
    const teamList = presence.list(tenantId);
    const cappedTeam = capPayloadList(teamList);
    res.json({
      presence: entry,
      team: cappedTeam.items,
      teamTotal: cappedTeam.total,
      teamOnlineTotal: teamList.filter((p) => p.status !== 'offline').length,
      teamCapped: cappedTeam.capped,
    });
  });

  router.get('/presence', staff, (req: Request, res: Response) => {
    const teamList = presence.list(req.tenantId!);
    const cappedTeam = capPayloadList(teamList);
    res.json({
      team: cappedTeam.items,
      teamTotal: cappedTeam.total,
      teamOnlineTotal: teamList.filter((p) => p.status !== 'offline').length,
      teamCapped: cappedTeam.capped,
    });
  });

  router.get('/sla', staff, async (req: Request, res: Response) => {
    try {
    const tenantId = req.tenantId!;
    const config = getAutopilotConfig(deps, tenantId);
    if (!claimHeavyScan(req, res)) return;
    // security85: SLA reads only the attached lead's score, so
    // leads candidate-narrow DB-side (budget claim above stays).
    // security90: messages narrow to per-conversation summaries.
    const { entries, scan } = await loadEntries(deps, tenantId, {
      attachmentOnlyLeads: true, messageSummaries: true,
    });
    // sup1632: rows shipped whole up to the 5k conversation scan
    // bound while overview caps at the top 50 + rowsTotal. Same
    // cap + total + capped flag; computeSla sorts breached/
    // at-risk/longest-waiting first so the kept rows are the most
    // urgent, and summary/scan honesty stay pre-cap. No frontend
    // consumer calls /sla (hub reads overview sla.summary only).
    const sla = computeSla(entries, config.sla);
    const rows = capPayloadList(sla.rows);
    res.json({
      policy: sla.policy, summary: sla.summary,
      rows: rows.items, rowsTotal: rows.total, rowsCapped: rows.capped,
      truncated: scan.truncated, scan,
    });
    } catch (err) {
      createContextLogger(logger).error({ err }, 'Autopilot SLA failed');
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  router.post('/copilot/:conversationId', staff, requireJsonObject, (req: Request, res: Response) => {
    const err = validateUUID(req.params.conversationId, 'conversationId');
    if (err) return res.status(400).json({ error: err.message, field: err.field });
    const conversation = deps.conversationRepo.findById(req.params.conversationId, req.tenantId);
    if (!conversation || conversation.tenantId !== req.tenantId) {
      return res.status(404).json({ error: 'Conversation not found' });
    }
    const tone: DraftTone = req.body.tone === 'professional' || req.body.tone === 'concise' ? req.body.tone : 'friendly';
    // sup1432: page 1 at 500 is the OLDEST window (sequence ASC),
    // so past 500 messages topic/waitingOn/drafts described
    // message ~500, not the latest visitor message. Draft from
    // the latest 500 and say when the window is partial;
    // structural fakes without the latest-window read keep the
    // old page read and report its window honestly.
    // security95: tenant-scoped draft window + total.
    const window = typeof deps.messageRepo.listLatestByConversation === 'function'
      ? deps.messageRepo.listLatestByConversation(conversation.id, 500, req.tenantId!)
      : deps.messageRepo.listByConversation(conversation.id, 1, 500, req.tenantId!);
    const lead = deps.leadRepo.findBySession(req.tenantId!, conversation.sessionId);
    // Per-type topic gate (same rule as the ROI booking count):
    // known store gets no booking draft topic, known booking/SaaS
    // gets no store stock/shipping topic, unknown keeps both.
    const kind = deps.db ? resolveTenantBusinessKind(deps.db, req.tenantId!) : 'unknown';
    res.json({
      ...buildCopilotDrafts(conversation, window.messages, lead, tone, {
        includeBookingTopic: kind !== 'store',
        includeStoreAvailabilityTopic: kind === 'store' || kind === 'unknown',
      }),
      messageWindow: {
        total: window.total,
        shown: window.messages.length,
        truncated: window.total > window.messages.length,
      },
    });
  });

  router.get('/channels', staff, async (req: Request, res: Response) => {
    try {
    const tenantId = req.tenantId!;
    const config = getAutopilotConfig(deps, tenantId);
    if (!claimHeavyScan(req, res)) return;
    // security86: the hub reads the lead list only for three
    // email-channel aggregates + the attached lead's name/email
    // (inbox), so leads candidate-narrow DB-side like /sla
    // (security85) and the aggregates come from the same
    // newest-MAX_LEAD_SCAN window — channel/inbox/scan output
    // byte-identical, budget claim above stays. Structural
    // fakes without either method keep the full scan.
    const narrow = typeof deps.leadRepo.findCandidatesForConversations === 'function'
      && typeof deps.leadRepo.channelLeadSummary === 'function';
    const { entries, leads, scan } = await loadEntries(deps, tenantId, {
      ...(narrow ? { attachmentOnlyLeads: true } : {}),
      // security90: hub/SLA read summary facts only.
      messageSummaries: true,
    });
    const sla = computeSla(entries, config.sla);
    const pool = autopilotPool(deps);
    res.json({
      ...buildChannelHub({
        entries, leads,
        leadSummary: narrow
          ? pool
            ? await deps.leadRepo.channelLeadSummaryAsync(pool, tenantId, MAX_LEAD_SCAN)
            : deps.leadRepo.channelLeadSummary(tenantId, MAX_LEAD_SCAN)
          : undefined,
        widgetConfig: deps.widgetConfigRepo.get(tenantId),
        whatsappConfigured: whatsappConfigured(tenantId),
        sla,
        truncated: scan.truncated,
      }),
      scan,
    });
    } catch (err) {
      createContextLogger(logger).error({ err }, 'Autopilot channels failed');
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  router.get('/followups/plan', staff, async (req: Request, res: Response) => {
    try {
    const tenantId = req.tenantId!;
    const config = getAutopilotConfig(deps, tenantId);
    if (!claimHeavyScan(req, res)) return;
    // security89: messages load only for due leads' conversations.
    const { entries, leads, scan } = await loadEntries(deps, tenantId, { skipMessages: true });
    const plan = await planFollowupsNarrowed(deps, tenantId, entries, leads, config.followup, new Date());
    const due = capPayloadList(plan.due);
    const excluded = capPayloadList(plan.excluded);
    res.json({
      rules: config.followup,
      truncated: scan.truncated,
      scan,
      due: due.items,
      dueTotal: due.total,
      dueCapped: due.capped,
      excluded: excluded.items,
      excludedTotal: excluded.total,
      excludedCapped: excluded.capped,
    });
    } catch (err) {
      createContextLogger(logger).error({ err }, 'Autopilot follow-up plan failed');
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  router.post('/followups/run', admin, requireJsonObject, async (req: Request, res: Response) => {
    try {
    const tenantId = req.tenantId!;
    const config = getAutopilotConfig(deps, tenantId);
    const mode = req.body.mode === 'queue' ? 'queue' : 'preview';
    if (mode === 'queue' && !config.followup.enabled) {
      return res.status(409).json({ error: 'Enable follow-up autopilot in config before queueing', code: 'autopilot_disabled' });
    }
    if (!claimHeavyScan(req, res)) return;
    if (mode === 'preview') {
      // security89: messages load only for due leads' conversations.
      const { entries, leads, scan } = await loadEntries(deps, tenantId, { skipMessages: true });
      const plan = await planFollowupsNarrowed(deps, tenantId, entries, leads, config.followup, new Date());
      const due = capPayloadList(plan.due);
      const excluded = capPayloadList(plan.excluded);
      return res.json({
        mode, queued: [], queuedTotal: 0, queuedCapped: false,
        due: due.items, dueTotal: due.total, dueCapped: due.capped,
        excluded: excluded.items, excludedTotal: excluded.total, excludedCapped: excluded.capped,
        truncated: scan.truncated, scan,
      });
    }
    const result = await queueDueFollowups(deps, tenantId, req.user!.sub);
    const queued = capPayloadList(result.queued);
    const excluded = capPayloadList(result.excluded);
    res.json({
      mode,
      queued: queued.items, queuedTotal: queued.total, queuedCapped: queued.capped,
      excluded: excluded.items, excludedTotal: excluded.total, excludedCapped: excluded.capped,
      truncated: result.scan.truncated, scan: result.scan,
      note: 'Queued for approval. Nothing was sent.',
    });
    } catch (err) {
      createContextLogger(logger).error({ err }, 'Autopilot follow-up run failed');
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  const loadLead = (req: Request, res: Response): Lead | null => {
    const err = validateUUID(req.params.leadId, 'leadId');
    if (err) { res.status(400).json({ error: err.message, field: err.field }); return null; }
    const lead = deps.leadRepo.findById(req.params.leadId, req.tenantId!); // security108: scoped read
    if (!lead || lead.tenantId !== req.tenantId) {
      res.status(404).json({ error: 'Lead not found' });
      return null;
    }
    return lead;
  };

  router.post('/followups/:leadId/approve', admin, requireJsonObject, async (req: Request, res: Response) => {
    const lead = loadLead(req, res);
    if (!lead) return;
    const tenantId = req.tenantId!;
    const initial = autopilotStateOf(lead) as Record<string, any>;
    if (initial.status !== 'queued') {
      return res.status(409).json({ error: 'This follow-up is not queued for approval' });
    }
    if (consentOf(lead) !== 'granted') {
      return res.status(409).json({
        error: 'Recorded consent is required before sending. The draft stays queued.',
        code: 'consent_required',
        consent: consentOf(lead),
      });
    }
    if (initial.channel === 'email' && !lead.email) {
      return res.status(409).json({ error: 'Lead has no email address' });
    }
    const draft = typeof req.body.draft === 'string' && req.body.draft.trim() ? req.body.draft.slice(0, 4000) : initial.draft;
    const now = new Date().toISOString();

    // Claim-before-send (bg-jobs P1-4, reminder-dispatch pattern):
    // queued -> sending inside a metadata CAS, re-checking status
    // and consent on fresh state. Double-click / two staff / retry
    // after timeout: exactly one caller claims, the rest get 409
    // and send nothing.
    let claimedState: Record<string, any> | null = null;
    let claim: { lead: Lead | null; applied: boolean };
    try {
      claim = await mergeAutopilotLeadMetadata(deps, lead.id, tenantId, (metadata) => {
        const state = (metadata.autopilot && typeof metadata.autopilot === 'object')
          ? metadata.autopilot : {};
        if (state.status !== 'queued') return null;
        if (consentOf({ metadata } as Lead) !== 'granted') return null;
        claimedState = { ...state, status: 'sending', draft, claimedAt: now, approvedBy: req.user!.sub };
        metadata.autopilot = claimedState;
        return metadata;
      });
    } catch (err) {
      // Claim never landed: nothing was sent, draft stays queued.
      // Express 4 does not forward async rejections, so answer here.
      createContextLogger(logger).error({ err }, 'Follow-up claim failed');
      return res.status(500).json({ error: 'Internal server error' });
    }
    if (!claim.applied || !claimedState) {
      const fresh = deps.leadRepo.findById(lead.id, tenantId); // security108: scoped read
      if (fresh && consentOf(fresh) !== 'granted' && autopilotStateOf(fresh).status === 'queued') {
        return res.status(409).json({
          error: 'Recorded consent is required before sending. The draft stays queued.',
          code: 'consent_required',
          consent: consentOf(fresh),
        });
      }
      return res.status(409).json({ error: 'This follow-up is not queued for approval' });
    }
    const state: Record<string, any> = claimedState;
    // Outcome writes merge into fresh metadata, guarded on still
    // being our 'sending' claim — never whole-blob from stale state.
    const recordOutcome = async (patch: Record<string, any>) => {
      await mergeAutopilotLeadMetadata(deps, lead.id, tenantId, (metadata) => {
        const current = (metadata.autopilot && typeof metadata.autopilot === 'object')
          ? metadata.autopilot : {};
        if (current.status !== 'sending' || current.claimedAt !== now) return null;
        metadata.autopilot = { ...current, ...patch };
        return metadata;
      });
    };
    try {
      if (state.channel === 'email') {
        // Flood ceiling (security77): one lead is cooldown/
        // maxTouches-bounded, but N leads naming one victim inbox
        // approved in a loop was N emails. Claim per-recipient +
        // global slots only now that a real send is about to happen
        // (not-queued/no-consent/no-email above consumed nothing);
        // past the ceiling release the claim back to queued so the
        // draft can be approved once the window slides.
        const followupClaim = claimFollowupEmail(lead.email!);
        if (!followupClaim.ok) {
          await recordOutcome({ status: 'queued' });
          // Ops0253: carry the exact window wait like every other
          // 429 — body + header agree; absent only when waiting
          // cannot help (blank recipient).
          if (followupClaim.retryAfterSeconds) {
            res.setHeader('Retry-After', String(followupClaim.retryAfterSeconds));
          }
          return res.status(429).json({
            error: 'Follow-up email rate limit reached for this recipient. The draft stays queued; try again later.',
            code: 'followup_email_rate_limited',
            ...(followupClaim.retryAfterSeconds
              ? { retryAfterSeconds: followupClaim.retryAfterSeconds } : {}),
          });
        }
        const send = deps.sendEmail || ((payload: EmailPayload) => getEmailService().send(payload));
        const tenant = deps.tenantRepo.findById(tenantId);
        const wc = deps.widgetConfigRepo.get(tenantId);
        const sent = await send({
          to: lead.email!,
          // Visitor reply lands in the tenant inbox, not BurFlow's.
          replyTo: wc?.notificationEmail || tenant?.notificationEmail || undefined,
          subject: state.subject || 'Following up on your enquiry', text: draft,
          // Stable per queued touch: a retry after an ambiguous
          // provider timeout reuses the key and cannot double-send.
          idempotencyKey: `followup:${lead.id}:${state.pendingTouch || (state.touchCount || 0) + 1}:${state.lastQueuedAt || ''}`,
        });
        if (sent === false) throw new Error('Email provider rejected the send');
        await recordOutcome({
          status: 'sent',
          touchCount: state.pendingTouch || (state.touchCount || 0) + 1,
          lastSentAt: now,
        });
        return res.json({ leadId: lead.id, status: 'sent', channel: 'email', sentAt: now });
      }
      // WhatsApp / call tasks are approved and handed back ready — the API
      // does not pretend a message went out on a channel it cannot send on.
      await recordOutcome({ status: 'ready_to_send' });
      return res.json({
        leadId: lead.id, status: 'ready_to_send', channel: state.channel, draft,
        note: 'Approved and ready. Send it from the channel itself — BurFlow did not send it.',
      });
    } catch (err: any) {
      // Release the claim back to queued so staff can retry; the
      // idempotency key above makes that retry safe. A failed release
      // merge must not swallow the 502 (Express 4 async rejection).
      await recordOutcome({ status: 'queued' }).catch((releaseErr) => {
        createContextLogger(logger).error({ err: releaseErr }, 'Follow-up claim release failed');
      });
      createContextLogger(logger).error({ err }, 'Follow-up send failed');
      return res.status(502).json({ error: 'Email provider rejected the send; the draft stays queued' });
    }
  });

  router.post('/followups/:leadId/reject', admin, requireJsonObject, async (req: Request, res: Response) => {
    const lead = loadLead(req, res);
    if (!lead) return;
    try {
      await mergeAutopilotLeadMetadata(deps, lead.id, req.tenantId!, (metadata) => {
        const state = (metadata.autopilot && typeof metadata.autopilot === 'object') ? metadata.autopilot : {};
        metadata.autopilot = { ...state, status: 'rejected', approvedBy: req.user!.sub };
        return metadata;
      });
    } catch (err) {
      createContextLogger(logger).error({ err }, 'Follow-up reject failed');
      return res.status(500).json({ error: 'Internal server error' });
    }
    res.json({ leadId: lead.id, status: 'rejected' });
  });

  router.post('/followups/:leadId/opt-out', staff, requireJsonObject, async (req: Request, res: Response) => {
    const lead = loadLead(req, res);
    if (!lead) return;
    try {
      await mergeAutopilotLeadMetadata(deps, lead.id, req.tenantId!, (metadata) => {
        const state = (metadata.autopilot && typeof metadata.autopilot === 'object') ? metadata.autopilot : {};
        metadata.optOut = true;
        metadata.autopilot = { ...state, status: 'rejected', optOut: true };
        return metadata;
      });
    } catch (err) {
      createContextLogger(logger).error({ err }, 'Follow-up opt-out failed');
      return res.status(500).json({ error: 'Internal server error' });
    }
    res.json({ leadId: lead.id, status: 'opted_out' });
  });

  router.get('/reports/roi', staff, async (req: Request, res: Response) => {
    try {
    const tenantId = req.tenantId!;
    const config = getAutopilotConfig(deps, tenantId);
    const periodDays = Math.min(90, Math.max(1, parseInt(String(req.query.periodDays || config.roi.periodDays), 10) || config.roi.periodDays));
    if (!claimHeavyScan(req, res)) return;
    const now = new Date();
    const { entries, leads, scan, leadSummary } = await loadRoiEntries(deps, tenantId, periodDays, now);
    const report = buildRoiReport({
      entries, leads, leadSummary, now, periodDays,
      avgDealValue: config.roi.avgDealValue, closeRatePct: config.roi.closeRatePct,
      monthlyCost: config.roi.monthlyCost, currency: config.roi.currency,
      includeBookings: includeBookingsFor(deps, tenantId), bookingRequestsLabel: bookingRequestsLabelFor(deps, tenantId),
      truncated: scan.truncated,
    });
    const tenant = deps.tenantRepo.findById(tenantId);
    res.json({ report, text: renderRoiReportText(report, tenant?.name || 'your workspace'), schedule: config.roi, truncated: scan.truncated, scan });
    } catch (err) {
      createContextLogger(logger).error({ err }, 'Autopilot ROI report failed');
      res.status(500).json({ error: 'Internal server error' });
    }
  });

  router.post('/reports/run', admin, requireJsonObject, reportRunTenantLimit, async (req: Request, res: Response) => {
    const tenantId = req.tenantId!;
    const config = getAutopilotConfig(deps, tenantId);
    if (req.body.dryRun === true) {
      // Dry-run is exempt from the security60 send limit (it sends
      // nothing) but still runs the full scan — budget it here.
      if (!claimHeavyScan(req, res)) return;
      const now = new Date();
      let roiEntries;
      try {
        roiEntries = await loadRoiEntries(deps, tenantId, config.roi.periodDays, now);
      } catch (err) {
        createContextLogger(logger).error({ err }, 'Autopilot ROI dry-run failed');
        return res.status(500).json({ error: 'Internal server error' });
      }
      const { entries, leads, scan, leadSummary } = roiEntries;
      const report = buildRoiReport({
        entries, leads, leadSummary, now, periodDays: config.roi.periodDays,
        avgDealValue: config.roi.avgDealValue, closeRatePct: config.roi.closeRatePct,
        monthlyCost: config.roi.monthlyCost, currency: config.roi.currency,
        includeBookings: includeBookingsFor(deps, tenantId), bookingRequestsLabel: bookingRequestsLabelFor(deps, tenantId),
        truncated: scan.truncated,
      });
      const tenant = deps.tenantRepo.findById(tenantId);
      return res.json({ dryRun: true, report, text: renderRoiReportText(report, tenant?.name || 'your workspace'), truncated: scan.truncated, scan });
    }
    if (!config.roi.recipients.length) {
      return res.status(400).json({ error: 'Add report recipients in config first' });
    }
    // Claim before the send CAS: past the bound nothing is claimed
    // or emailed. A slot burned by a lost CAS race is the budget's
    // documented no-refund rule.
    if (!claimHeavyScan(req, res)) return;
    // Claim-before-send (bg-jobs P1-4): a manual run racing the
    // scheduler (or a double-click) must not email recipients twice.
    // A 'sending' claim younger than 15m blocks; an older one is a
    // crashed send and may be taken over.
    const claimAt = new Date();
    const claim = mergeAutopilotConfig(deps, tenantId, (fresh) => {
      const lastRunMs = fresh.roi.lastRunAt ? new Date(fresh.roi.lastRunAt).getTime() : 0;
      if (fresh.roi.lastStatus === 'sending' && claimAt.getTime() - lastRunMs < 15 * 60 * 1000) return null;
      return {
        ...fresh,
        roi: {
          ...fresh.roi,
          lastRunAt: claimAt.toISOString(),
          lastStatus: 'sending',
          nextRunAt: fresh.roi.enabled ? nextReportRun(fresh.roi, claimAt).toISOString() : fresh.roi.nextRunAt,
        },
      };
    });
    if (!claim.applied) {
      return res.status(409).json({ error: 'An ROI report send is already in progress', code: 'roi_send_in_progress' });
    }
    const recordOutcome = (lastStatus: string) => {
      mergeAutopilotConfig(deps, tenantId, (fresh) =>
        fresh.roi.lastRunAt === claimAt.toISOString()
          ? { ...fresh, roi: { ...fresh.roi, lastStatus } }
          : null);
    };
    try {
      const { report, recipients } = await sendRoiReport(deps, tenantId, claimAt, `manual:${claimAt.toISOString()}`);
      recordOutcome('sent');
      res.json({ sent: true, recipients, report });
    } catch (err) {
      recordOutcome(`failed: ${String((err as any)?.message || err).slice(0, 160)}`);
      createContextLogger(logger).error({ err }, 'ROI report send failed');
      // Honest outcome: a flood-ceiling refusal (security77) is not
      // a provider rejection.
      if (String((err as any)?.message || '').includes('rate limit')) {
        const retryAfterSeconds = (err as RoiEmailRateLimitError)?.retryAfterSeconds;
        if (retryAfterSeconds) res.setHeader('Retry-After', String(retryAfterSeconds));
        return res.status(429).json({
          error: 'ROI report email rate limit reached; try again later',
          code: 'roi_email_rate_limited',
          ...(retryAfterSeconds ? { retryAfterSeconds } : {}),
        });
      }
      res.status(502).json({ error: 'Email provider rejected the report send' });
    }
  });

  router.post('/reports/run-due', admin, requireJsonObject, async (req: Request, res: Response) => {
    // Manual trigger only: the hourly scheduler calls
    // runDueAutopilotForTenant directly and stays unbudgeted.
    // Claim only when this tenant's config means the tick will
    // actually scan (auto-queue on, or ROI due with recipients) —
    // a no-op run-due stays free and exact.
    const config = getAutopilotConfig(deps, req.tenantId!);
    const willScan = (config.followup.enabled && config.followup.autoQueue)
      || (config.roi.enabled && config.roi.recipients.length > 0
        && (!config.roi.nextRunAt || new Date(config.roi.nextRunAt).getTime() <= Date.now()));
    if (willScan && !claimHeavyScan(req, res)) return;
    const result = await runDueAutopilotForTenant(deps, req.tenantId!);
    res.json(result);
  });

  return router;
}
