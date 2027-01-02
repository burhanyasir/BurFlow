import { Router, Request, Response } from 'express';
import {
  ConversationRepository, MessageRepository, UsageRepository,
  LeadService, LeadRepository, WebhookRepository, WebhookDeliveryRepository,
  AnalyticsRepository, SessionHandoffService, TAKEOVER_ACKNOWLEDGEMENT,
  extractContactDetails, mapScoreToBuyingIntent, hasContactInfo,
  UnansweredQuestionRepository,
  WidgetConfigRepository,
  SubscriptionRepository,
  Lead,
  type AsyncSqlDatabase,
} from '@conversation-engine/saas-core';
import { effectivePlanId } from '@conversation-engine/saas-core';
import { createLogger, createContextLogger, logAuditEvent } from '@conversation-engine/logger';
import { requireJsonObject, MESSAGE_MAX, isValidSessionId } from '../middleware/validate';
import { createRateLimit, normalizeIpForRateLimit } from '../middleware/rate-limit';
import { CHAT_RATE_LIMIT_WINDOW_MS, CHAT_MAX_MESSAGES_PER_IP, CHAT_RATE_LIMIT_MESSAGE } from '../middleware/chat-load';
import { startSseHeartbeat } from '../middleware/sse-heartbeat';
import { openSessionEventStream, sendEventStreamLimitExceeded } from '../services/takeover-events';
import {
  processConversationBrain,
  DefaultKnowledgeBaseProvider,
  KnowledgeBaseProvider,
  normalizeMessageContent,
  PayloadValidationError,
  canonicalBusinessType,
  resolveCapabilityProfile,
  detectCrisis,
  guardModelOutput,
  classifyUnavailable,
  logUnavailable,
  safeUnavailableClientCode,
  guardBundleAnswer,
  chipLanguageFor,
  localizeChipLabel,
  suppressedFactKeys,
  type UnavailableReason,
} from '@conversation-engine/conversation-orchestrator';
import { executePipeline, getState } from '../orchestrator';
import { DEFAULT_TENANT_POLICY } from '../orchestrator/types';
import { dispatchLeadWebhook, dispatchLeadWebhookAsync } from '../services/webhook-dispatcher';
import { dispatchLeadNotifications, LeadNotificationConfig } from '../services/lead-notifier';
import { advanceBooking, bookingSummary, bookingKindForBusinessType, bookingCtaLabel, bookingCardLabel, BookingDraft, detectEmergency, EMERGENCY_REPLY, detectDiagnosisRequest, DIAGNOSIS_REPLY, DIAGNOSIS_REPLY_NO_BOOKING, storeBookingBlockedReply, mismatchedBookingBlockedReply, STORE_BOOKING_BLOCKED_OPTIONS } from '../services/booking';
import { consentRecord, isStopMessage, STOP_REPLY } from '../services/booking-lifecycle';
import { bookingReplyWithInfoHalf } from '../services/booking-compound';
import { seedBookingCrm, crmOf } from '../services/lead-crm';
import { classifyBusinessKind } from '../services/order-feed';
import {
  advanceQuiz, assignRoundRobin, detectOrderAction, detectQuizIntent,
  detectRecommendIntent, extractContact, extractOrderId, hashOrderId,
  hashSessionKey, loadEligibleAssignees, lookupOrder, orderStatusReply,
  parseBudgetCents, quizKindForBusinessKind, recommendFromCatalogue,
  recommendationsReply, recordOrderActionRequest, zeroPartyProfile,
  type FeatureDb, type OrderAction, type QuizDraft, type Recommendation,
} from '../services/commerce-booking-features';
import {
  getCatalogueRows, markCatalogueConflicts, parseCatalogueRecords,
  type CatalogueRow,
} from '@conversation-engine/saas-core';
import { isValidTimezone } from '../services/booking-calendar';
import { checkSlot, requestsFromLeads } from '../services/booking-slots';
import { randomUUID } from 'crypto';
import { recordTurnQualityFireAndForget } from '../services/knowledge-quality/wiring';
import { registerTenantDeletionCacheClearer } from '../utils/tenant-deletion-caches';
import { recordChatTurn, recordChatPersistenceDegraded } from '../utils/chat-turn-stats';
import { recordStageTiming } from '../utils/stage-timing';
import { emitTurnTrace, hashTraceVersion, isTurnTraceEnabled } from '../utils/turn-trace';
import { shouldAlertSpend } from '../utils/spend-alert';
import { isQuotaExemptDemoTenant } from '../middleware/auth';
import { detectDbQuestion, answerFromSyncedRecords } from '../services/db-connector';
import type { DataSourceStore } from '../services/db-connector';
import {
  decideCatalogueLiveAnswer, type CatalogueLiveRow,
} from '../services/catalogue-live';
import {
  runTypedCanaryTurn, runTypedShadowTurn, TYPED_CANARY_TIMEOUT_MS,
} from '../services/typed-shadow';
import { resolveTypedPlanMode, type TypedRecord } from '@conversation-engine/saas-core';
import { capabilityConfigFromProfile } from '@conversation-engine/core-types';

const logger = createLogger('saas-api:chat');

// Window/IP budget/message are shared with the mount limiter in
// middleware/chat-load.ts (which rejects abusive POSTs before DB
// middleware); this in-router limiter remains as defence-in-depth.
const RATE_LIMIT_WINDOW_MS = CHAT_RATE_LIMIT_WINDOW_MS;
const MAX_MESSAGES_PER_IP_OR_SESSION = CHAT_MAX_MESSAGES_PER_IP;
const MAX_MESSAGES_PER_TENANT = 100;
const RATE_LIMIT_MESSAGE = CHAT_RATE_LIMIT_MESSAGE;

// Visitor-facing fallback: the widget chat endpoint must never answer a
// visitor question with a 5xx or an empty bubble (eval Q18 got a Render
// 502 page). Any pipeline/LLM/DB failure, timeout, or empty answer maps
// to this honest 200 fallback; the real error is logged server-side.
export const CHAT_FALLBACK_RESPONSE =
  "I couldn't check that just now — please try again in a moment, or message the team via the contact page.";
export const CHAT_FALLBACK_SUGGESTED_OPTIONS = [
  'Best sellers?',
  'Check a price',
  'Shipping & delivery',
  'Size help',
];

/**
 * Lat2053: whole-turn time budgets. The 12s deadline used to cover
 * the pipeline only, while ~8 sequential pre-brain pool ops (starter
 * analytics, conversation, idempotency, plan/usage, user-message
 * insert, handoff re-read, widget config, booking-lead restore)
 * each carried pool queue wait (connectionTimeoutMillis 4s) plus
 * query_timeout 5s. A wedged/cold pool could hold a turn past the
 * widget's 25s stream attempt before the deadline even started;
 * the widget then retried into the same saturated pool (max 5 vs
 * 20 in-flight turns) and ended in generic "temporarily
 * unavailable". Now every pre-pipeline await races one shared
 * pre-brain budget anchored at request start; once it is exhausted
 * later ops are not dispatched at all, and the existing per-op
 * catches decide semantics (degraded answer, fail-open handoff,
 * honest booking-not-saved, crisis reply still sent). The pipeline
 * deadline is additionally capped by the remaining turn budget, so
 * a slow pre-brain stage cannot push the turn past the widget
 * ladder. 7s + 12s = 19s leaves headroom under the 25s stream
 * attempt for the mount chain and network. Lat2153: the mount
 * chain itself now races that same 7s budget from mount entry
 * (middleware/chat-load.ts CHAT_MOUNT_BUDGET_MS, keep in sync) and
 * the handler inherits the mount anchor, so mount time counts
 * against the pre-brain and whole-turn budgets instead of
 * stacking in front of them.
 */
export const CHAT_PRE_BRAIN_BUDGET_MS = 7_000;
export const CHAT_PIPELINE_DEADLINE_MS = 12_000;
export const CHAT_TURN_BUDGET_MS = 19_000;

export interface ChatRouteBudgets {
  preBrainBudgetMs?: number;
  pipelineDeadlineMs?: number;
  turnBudgetMs?: number;
}

// Per-IP+tenant (not per-IP alone): one tenant's abusive or busy
// traffic from a shared NAT/office IP must not starve every other
// tenant's visitors behind that IP, and a spoofed-Origin attacker
// burning one tenant's budget does not consume the IP budget for
// unrelated stores. The per-tenant cap below still bounds total
// tenant burn; this bounds a single source against a single tenant.
export const chatIpTenantKey = (req: { ip?: string; tenantId?: string }) =>
  `ip-tenant:${req.ip || 'unknown'}:${req.tenantId || 'unknown'}`;
const chatClientLimiter = createRateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: MAX_MESSAGES_PER_IP_OR_SESSION,
  keyFn: chatIpTenantKey,
  message: RATE_LIMIT_MESSAGE,
});

const chatTenantLimiter = createRateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: MAX_MESSAGES_PER_TENANT,
  keyFn: (req) => `tenant:${req.tenantId || 'unknown'}`,
  message: RATE_LIMIT_MESSAGE,
});

// Operator-message polling (widget polls every 4s = 15/min per visitor).
// Previously only the global per-IP limiter bounded it, so one widget
// token could burn the whole IP budget on history polls and starve chat
// for everyone behind the same NAT. 60/min per IP+tenant leaves room for
// a few simultaneous visitors per IP.
const chatHistoryLimiter = createRateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: 60,
  keyFn: (req) => `history:${req.ip || 'unknown'}:${req.tenantId || 'unknown'}`,
  message: RATE_LIMIT_MESSAGE,
});

// Security68: the IP+tenant cap above is bypassed by rotating source IPs
// (widget token is publicly mintable from the embed slug), leaving history
// polls — each a synchronous listOperatorAfter DB query — unbounded per
// tenant. Per-tenant ceiling sized to the events-SSE twin: 200 concurrent
// streams/tenant = 200 visitors x 15 polls/min (4s poll) = 3000/min.
// Keyed on server-resolved req.tenantId; this router mounts after
// publicChatAuth + requireTenant, so forged tokens burn no budget.
export const CHAT_HISTORY_TENANT_MAX_PER_MIN = 3000;
const chatHistoryTenantLimiter = createRateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: CHAT_HISTORY_TENANT_MAX_PER_MIN,
  keyFn: (req) => `history-tenant:${req.tenantId || 'unknown'}`,
  message: RATE_LIMIT_MESSAGE,
});

/**
 * Session ids are bearer capabilities within a tenant: whoever presents
 * one can read that visitor's operator messages, subscribe to takeover
 * events, and continue the conversation (including booking drafts that
 * echo name/contact). They must therefore be bounded, well-formed
 * strings — previously any JSON value of any length (up to the 10MB
 * body) was accepted and used as a DB/map key. The widget mints
 * `session_<uuid>`; UUIDs and other slug-like ids from API clients fit
 * the same charset.
 */
export { isValidSessionId };

/**
 * Bearer session id for the history poll / events SSE: read it from the
 * x-session-id header (already logger-redacted, security26; already
 * used by stream-client) so it stays out of the URL — URLs land in
 * infrastructure access logs and aggregators that app redaction cannot
 * reach, and the poll repeats every ~4s. The ?sessionId= query form
 * stays as a transition fallback for already-embedded old widget
 * builds; the header wins when both are present.
 */
function sessionIdFromRequest(req: Request): string {
  const header = req.headers['x-session-id'];
  if (typeof header === 'string' && header) return header;
  return typeof req.query.sessionId === 'string' ? req.query.sessionId : '';
}

// Long-lived SSE takeover streams: each holds a socket, a heartbeat
// interval and a hub listener. Without a cap, one widget token could
// open unbounded streams and exhaust file descriptors / memory.
// Legitimate use is one stream per visitor tab.
export const MAX_EVENT_STREAMS_PER_IP = 20;
export const MAX_EVENT_STREAMS_PER_TENANT = 200;
const eventStreamsByIp = new Map<string, number>();
const eventStreamsByTenant = new Map<string, number>();
function acquireEventStream(rawIp: string, tenantId: string): (() => void) | null {
  // Same /64 identity as the rate limiters (ops2153): rotating the
  // IPv6 host part must not mint fresh per-IP stream budgets.
  const ip = normalizeIpForRateLimit(rawIp);
  const byIp = eventStreamsByIp.get(ip) || 0;
  const byTenant = eventStreamsByTenant.get(tenantId) || 0;
  if (byIp >= MAX_EVENT_STREAMS_PER_IP || byTenant >= MAX_EVENT_STREAMS_PER_TENANT) return null;
  eventStreamsByIp.set(ip, byIp + 1);
  eventStreamsByTenant.set(tenantId, byTenant + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const nextIp = (eventStreamsByIp.get(ip) || 1) - 1;
    if (nextIp <= 0) eventStreamsByIp.delete(ip); else eventStreamsByIp.set(ip, nextIp);
    const nextTenant = (eventStreamsByTenant.get(tenantId) || 1) - 1;
    if (nextTenant <= 0) eventStreamsByTenant.delete(tenantId); else eventStreamsByTenant.set(tenantId, nextTenant);
  };
}


// Widget config changes rarely; a sync DB read per chat turn queued
// behind every other op on the bridge. 60s cache, stale-on-error.
const widgetConfigCache = new Map<string, { wc: any; ts: number }>();
// Plan + spend-cap reads were 2 sync DB ops before every brain turn.
// 60s cache; spend cap is monthly, a minute of staleness is harmless.
const planCostCache = new Map<string, { planId: string; cost: number; ts: number }>();
const starterOptionsCache = new Map<string, { options: string[]; ts: number }>();
function getCachedStarterOptions(
  getStarterOptions: (tenantId: string) => string[] | undefined,
  tenantId: string,
): string[] {
  const cached = starterOptionsCache.get(tenantId);
  if (cached && Date.now() - cached.ts < 60_000) return cached.options;
  try {
    const options = getStarterOptions(tenantId) || [];
    if (starterOptionsCache.size >= 1000) starterOptionsCache.clear();
    starterOptionsCache.set(tenantId, { options, ts: Date.now() });
    return options;
  } catch {
    return cached?.options || [];
  }
}

/**
 * Async-pool twin of getCachedStarterOptions (lat1953): same 60s
 * per-tenant cache and stale-on-error, but a cold/expired miss reads
 * through the pool instead of freezing the event loop on the sync
 * bridge once a minute per tenant.
 */
// Lat1553: in-flight dedupe for the two async per-tenant caches
// above. A cold/expired miss used to dispatch one identical pool
// query per concurrent turn (cold wake / 60s expiry stampede); the
// pre-brain race only abandons the wait, so the duplicates kept
// occupying scarce pool slots after their turns degraded. Concurrent
// misses for one tenant now share a single read; the entry clears
// on settle, failures still degrade to stale/null for every waiter
// and are retried by the next turn (never cached).
const starterOptionsInFlight = new Map<string, Promise<string[]>>();
const widgetConfigInFlight = new Map<string, Promise<any>>();

async function getCachedStarterOptionsAsync(
  getStarterOptionsAsync: (tenantId: string) => Promise<string[] | undefined>,
  tenantId: string,
): Promise<string[]> {
  const cached = starterOptionsCache.get(tenantId);
  if (cached && Date.now() - cached.ts < 60_000) return cached.options;
  const inFlight = starterOptionsInFlight.get(tenantId);
  if (inFlight) return inFlight;
  // A read that settles synchronously (sync throw) must not be
  // registered: its finally already ran, so nothing would clear it
  // and the settled value would bypass the 60s expiry forever.
  let settled = false;
  let read: Promise<string[]> | undefined;
  read = (async (): Promise<string[]> => {
    try {
      const options = await getStarterOptionsAsync(tenantId) || [];
      if (starterOptionsCache.size >= 1000) starterOptionsCache.clear();
      starterOptionsCache.set(tenantId, { options, ts: Date.now() });
      return options;
    } catch {
      return cached?.options || [];
    } finally {
      settled = true;
      if (starterOptionsInFlight.get(tenantId) === read) {
        starterOptionsInFlight.delete(tenantId);
      }
    }
  })();
  if (!settled) starterOptionsInFlight.set(tenantId, read);
  return read;
}

async function getCachedWidgetConfig(repo: WidgetConfigRepository, tenantId: string, asyncDb?: AsyncSqlDatabase | null): Promise<any> {
  const cached = widgetConfigCache.get(tenantId);
  if (cached && Date.now() - cached.ts < 60_000) return cached.wc;
  const inFlight = widgetConfigInFlight.get(tenantId);
  if (inFlight) return inFlight;
  // Sync repo.get path settles before registration — same guard as
  // starter options above, or the settled read would never clear.
  let settled = false;
  let read: Promise<any> | undefined;
  read = (async (): Promise<any> => {
    try {
      const wc = asyncDb ? await repo.getAsync(asyncDb, tenantId) : repo.get(tenantId);
      widgetConfigCache.set(tenantId, { wc, ts: Date.now() });
      return wc;
    } catch {
      return cached?.wc ?? null;
    } finally {
      settled = true;
      if (widgetConfigInFlight.get(tenantId) === read) {
        widgetConfigInFlight.delete(tenantId);
      }
    }
  })();
  if (!settled) widgetConfigInFlight.set(tenantId, read);
  return read;
}

function writeSseEvent(res: Response, event: Record<string, any>) {
  res.write(`data: ${JSON.stringify(event)}\n\n`);
}

function chunkText(text: string, size = 24): string[] {
  if (!text) return [];
  const chunks: string[] = [];
  for (let index = 0; index < text.length; index += size) {
    chunks.push(text.slice(index, index + size));
  }
  return chunks;
}

/**
 * Always-200 honest fallback for a visitor turn (JSON or SSE).
 * Slice B: every unavailable bubble carries a reason code — the
 * detailed internal reason (provider-429, database, cold-start…)
 * goes to the server log + logUnavailable ring only; the client
 * sees the coarse safe code (rate_limited / timeout / warming_up /
 * temporarily_unavailable) plus traceId for support correlation.
 * The upstream error message itself never reaches the client, so
 * nothing it embedded (keys, hosts, SQL) can leak in the body.
 */
function sendChatFallback(
  res: Response,
  opts: {
    sse: boolean; sessionId?: string; conversationId?: string;
    strategy?: string; latencyMs?: number;
    reason?: UnavailableReason; traceId?: string; tenantId?: string;
  },
) {
  if (res.writableEnded) return res;
  // Phase 0 turn trace: SSE fallback never reaches res.json; the
  // JSON branch below is traced by the handler's res.json wrapper
  // and the once-guard there prevents a double line.
  if (opts.sse) {
    (res as any).__emitTurnTrace?.({
      response: CHAT_FALLBACK_RESPONSE,
      strategy: opts.strategy || 'error_fallback',
      isFallback: true,
      productCards: [],
    });
  }
  const reason: UnavailableReason = opts.reason || 'unknown';
  const clientCode = safeUnavailableClientCode(reason);
  logUnavailable({
    reason,
    requestId: opts.traceId || opts.sessionId || 'unknown',
    tenantId: opts.tenantId || 'unknown',
  });
  createContextLogger(logger).warn(
    { event: 'chat_unavailable', reason, clientCode, traceId: opts.traceId, tenantId: opts.tenantId },
    'Chat unavailable — honest fallback sent',
  );
  // Ops 1553: a visitor just got the unavailable bubble — count it
  // where a monitor can see it (/health/detailed checks.chat), not
  // only in the error log above the call site.
  recordChatTurn('error_fallback', opts.latencyMs ?? 0);
  if (opts.sse) {
    if (!res.headersSent) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('X-Accel-Buffering', 'no');
      res.flushHeaders?.();
    }
    writeSseEvent(res, { type: 'token', content: CHAT_FALLBACK_RESPONSE });
    writeSseEvent(res, {
      type: 'complete',
      fullContent: CHAT_FALLBACK_RESPONSE,
      turnId: opts.sessionId,
      suggestedOptions: CHAT_FALLBACK_SUGGESTED_OPTIONS,
      isFallback: true,
      code: clientCode,
      unavailableReason: clientCode,
      traceId: opts.traceId,
    });
    writeSseEvent(res, { type: 'done', finishReason: 'stop' });
    return res.end();
  }
  return res.json({
    response: CHAT_FALLBACK_RESPONSE,
    sessionId: opts.sessionId,
    conversationId: opts.conversationId,
    strategy: opts.strategy || 'error_fallback',
    mood: 'neutral',
    trustScore: 0,
    buyingIntentScore: 0,
    stage: 'discovery',
    composition: {},
    policy: {},
    latencyMs: opts.latencyMs ?? 0,
    quickReplies: [],
    uiState: { state: 'idle' },
    cta: null,
    suggestedOptions: CHAT_FALLBACK_SUGGESTED_OPTIONS,
    productCards: [],
    isFallback: true,
    code: clientCode,
    unavailableReason: clientCode,
    traceId: opts.traceId,
  });
}

export interface LeadCaptureOptions {
  leadService?: LeadService;
  /** Tenant-scoped lead store, used to persist/restore booking drafts. */
  leadRepo?: LeadRepository;
  webhookRepo?: WebhookRepository;
  webhookDeliveryRepo?: WebhookDeliveryRepository;
  getNotificationConfig?: (tenantId: string) => LeadNotificationConfig | null | undefined;
  /** Preferred lead-alert hook (Slack + MailerService email with recipient resolution). Falls back to getNotificationConfig + dispatchLeadNotifications when absent. */
  notifyLeadCaptured?: (lead: Lead, context: { message: string }) => void;
  analyticsRepo?: AnalyticsRepository;
  getStarterOptions?: (tenantId: string) => string[] | undefined;
  /** Async-pool twin of getStarterOptions (lat1953): preferred when
   *  the pool is wired, so a cache miss never pays a sync-bridge op. */
  getStarterOptionsAsync?: (tenantId: string) => Promise<string[] | undefined>;
  /**
   * Tenant external-DB connector store. When present, questions that
   * look like database/record lookups are answered from the tenant's
   * synced records before the normal answer pipeline. Optional and
   * backwards compatible: absent (or any failure) falls through.
   */
  /**
   * Typed catalogue rows for the quote gate (fasttrack dec30).
   * When present, a quantity/price turn naming one product is
   * checked against the catalogue: a quote replaces a
   * missing/wrong/single-price legacy total, a conflict
   * clarifies over legacy money, everything else sends the
   * legacy answer. Absent/failing = legacy, unchanged.
   */
  catalogueRows?: (tenantId: string) =>
    Promise<CatalogueLiveRow[]> | CatalogueLiveRow[];
  /**
   * Real tenant typed records for the typed-plan shadow/canary
   * (spec §3/§5.6). Consulted only when the resolved mode is
   * shadow/live; mode off never calls this. Env live measures
   * only (shadow); ONLY a per-tenant override of 'live' may
   * serve the typed answer (canary, jan2), and only when the
   * serve gate passes — otherwise legacy is sent unchanged.
   */
  typedRecords?: (tenantId: string) =>
    Promise<TypedRecord[]> | TypedRecord[];
  /** Per-tenant typed-plan mode override value (migration 031,
   *  flag_key='typed_plan_mode'); wins over the env mode. Absent
   *  or failing = env > default(off). 'live' here is the canary
   *  switch (and shadow/off the kill switch), read per turn. */
  typedPlanModeOverride?: (tenantId: string) =>
    Promise<string | null> | string | null;
  /** Sync DB handle for competitor-parity features (order lookup,
   *  catalogue recommendations, round-robin assignment). Optional:
   *  absent, order asks become owner-visible requests and
   *  recommendations read the typed records in tenant knowledge. */
  featureDb?: FeatureDb;
  /** Async-pool twin of the feature catalogue read (group D
   *  jan2): preferred over sync featureDb getCatalogueRows on
   *  recommend/quiz turns so they never freeze other visitors. */
  featureCatalogueRows?: (tenantId: string) =>
    Promise<CatalogueRow[]> | CatalogueRow[];
  dataSourceStore?: InstanceType<typeof DataSourceStore> | {
    listSyncedRecords: (tenantId: string, limit?: number) => Promise<any> | any;
    listSyncedRecordsAsync?: (
      asyncDb: AsyncSqlDatabase, tenantId: string, limit?: number,
    ) => Promise<any>;
  };
}


// In-progress booking drafts, keyed tenant:session. The draft is also
// persisted on the tenant-scoped lead (metadata.booking) once the
// visitor gives a name/contact, so a restart can restore it from the
// lead; the map covers the turns before any contact detail exists.
const bookingDrafts = new Map<string, { draft: BookingDraft; ts: number }>();
// Quiz drafts + pending order-action asks, same tenant:session keying
// and TTL discipline as booking drafts; both also persist on the lead.
const quizDrafts = new Map<string, { draft: QuizDraft; ts: number }>();
const pendingOrderActions = new Map<string, {
  action: OrderAction; orderId?: string; contact?: string; ts: number;
}>();
// security97: tenant deletion drops the chat-side per-tenant caches
// and in-progress booking drafts (visitor name/contact, 2h TTL) — a
// same-id re-bootstrap must not inherit the deleted tenant's drafts.
registerTenantDeletionCacheClearer((tenantId) => {
  widgetConfigCache.delete(tenantId);
  planCostCache.delete(tenantId);
  starterOptionsCache.delete(tenantId);
  widgetConfigInFlight.delete(tenantId);
  starterOptionsInFlight.delete(tenantId);
  const prefix = `${tenantId}\n`;
  for (const key of bookingDrafts.keys()) {
    if (key.startsWith(prefix)) bookingDrafts.delete(key);
  }
  for (const key of quizDrafts.keys()) {
    if (key.startsWith(prefix)) quizDrafts.delete(key);
  }
  for (const key of pendingOrderActions.keys()) {
    if (key.startsWith(prefix)) pendingOrderActions.delete(key);
  }
});
const BOOKING_DRAFT_TTL_MS = 2 * 60 * 60 * 1000;

// secops0832: '\n' separator, not ':' — sessionId is visitor-supplied
// and may contain ':' (SESSION_ID_RE), so a ':' join made the
// (tenant, session) boundary ambiguous across the booking/quiz/
// pending-order draft maps (pendingReleaseKey precedent).
function draftKey(tenantId: string, sessionId: string): string {
  return `${tenantId}\n${sessionId}`;
}

function getBookingDraft(tenantId: string, sessionId: string): BookingDraft | null {
  const key = draftKey(tenantId, sessionId);
  const entry = bookingDrafts.get(key);
  if (entry && Date.now() - entry.ts < BOOKING_DRAFT_TTL_MS) return entry.draft;
  if (entry) bookingDrafts.delete(key);
  return null;
}

function setBookingDraft(tenantId: string, sessionId: string, draft: BookingDraft | null) {
  const key = draftKey(tenantId, sessionId);
  if (!draft) { bookingDrafts.delete(key); return; }
  // Hard cap: keys are visitor-controlled (tenant:session) and the
  // old sweep only evicted EXPIRED drafts, so fresh drafts grew the
  // map without bound inside the 2h TTL (security7). Expired first,
  // then oldest-inserted; re-insert refreshes eviction order.
  bookingDrafts.delete(key);
  if (bookingDrafts.size >= 5000) {
    const cutoff = Date.now() - BOOKING_DRAFT_TTL_MS;
    for (const [k, v] of bookingDrafts) if (v.ts < cutoff) bookingDrafts.delete(k);
    while (bookingDrafts.size >= 5000) {
      const oldest = bookingDrafts.keys().next().value;
      if (oldest === undefined) break;
      bookingDrafts.delete(oldest);
    }
  }
  bookingDrafts.set(key, { draft, ts: Date.now() });
}


/** Product/order context from the deterministic store flow, kept on
 *  the CRM lead so the team sees WHAT the visitor wanted to order,
 *  not just a contact. Sanitised at the route boundary: capped
 *  strings, http(s) URL only, known next-step values only. */
export function sanitizeOrderContext(raw: any): Record<string, unknown> | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  if (raw.intent !== 'order' && raw.intent !== 'product') return undefined;
  const str = (v: any, max: number) =>
    typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined;
  const url = str(raw.url, 500);
  const nextSteps = ['product-link', 'store-link', 'ask-variant', 'lead-capture', 'ask-product'];
  return {
    intent: raw.intent,
    productTitle: str(raw.productTitle, 120),
    price: str(raw.price, 40),
    url: url && /^https?:\/\//i.test(url) ? url : undefined,
    variants: Array.isArray(raw.variants)
      ? [...new Set(raw.variants.filter((v: any) => typeof v === 'string')
          .map((v: string) => v.trim().slice(0, 60)).filter(Boolean))].slice(0, 8) : undefined,
    nextStep: nextSteps.includes(raw.nextStep) ? raw.nextStep : undefined,
  };
}

export function createChatRoutes(
  conversationRepo: ConversationRepository,
  messageRepo: MessageRepository,
  usageRepo: UsageRepository,
  kbProvider?: KnowledgeBaseProvider,
  leadOptions?: LeadCaptureOptions,
  handoff?: SessionHandoffService,
  unansweredRepo?: UnansweredQuestionRepository,
  widgetConfigRepo?: WidgetConfigRepository,
  subRepo?: SubscriptionRepository,
  // Async DB pool (optional): when present, conversation/message/usage/
  // analytics/unanswered/widget-config ops and lead session reads
  // (booking-draft restore ran sync on nearly every turn) go through
  // the async repo variants instead of blocking the event loop on
  // the sync bridge. Absent/null keeps every path on the sync repos
  // exactly as before. Lead writes ride the pool too (lat0153).
  asyncDb?: AsyncSqlDatabase | null,
  // Lat2053 turn budgets (tests shrink them; prod uses defaults).
  budgets?: ChatRouteBudgets,
): Router {
  const positiveMs = (v: number | undefined, fallback: number) =>
    typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;
  const preBrainBudgetMs = positiveMs(budgets?.preBrainBudgetMs, CHAT_PRE_BRAIN_BUDGET_MS);
  const pipelineDeadlineMs = positiveMs(budgets?.pipelineDeadlineMs, CHAT_PIPELINE_DEADLINE_MS);
  const turnBudgetMs = positiveMs(budgets?.turnBudgetMs, CHAT_TURN_BUDGET_MS);
  // Async-or-sync repo helpers: one seam so call sites stay identical
  // in behaviour whichever backend is wired.
  const findConversationBySession = async (tenantId: string, sessionId: string) =>
    asyncDb ? conversationRepo.findBySessionAsync(asyncDb, tenantId, sessionId)
            : conversationRepo.findBySession(tenantId, sessionId);
  const createConversation = async (tenantId: string, sessionId: string) =>
    asyncDb ? conversationRepo.createAsync(asyncDb, tenantId, sessionId)
            : conversationRepo.create(tenantId, sessionId);
  const incrementMessageCount = async (id: string, amount = 1, tenantId?: string) => {
    if (asyncDb) await conversationRepo.incrementMessageCountAsync(asyncDb, id, amount, tenantId);
    else conversationRepo.incrementMessageCount(id, amount, tenantId);
  };
  const createMessage = async (data: Parameters<MessageRepository['create']>[0]) =>
    asyncDb ? messageRepo.createAsync(asyncDb, data) : messageRepo.create(data);
  const findTurnByIdempotencyKey = async (conversationId: string, tenantId: string, key: string) =>
    asyncDb
      ? messageRepo.findTurnByIdempotencyKeyAsync(asyncDb, conversationId, tenantId, key)
      : messageRepo.findTurnByIdempotencyKey(conversationId, tenantId, key);
  const getOrCreateUsage = async (tenantId: string, period: string) =>
    asyncDb ? usageRepo.getOrCreateAsync(asyncDb, tenantId, period)
            : usageRepo.getOrCreate(tenantId, period);
  const incrementUsageMessages = async (tenantId: string, period: string) => {
    if (asyncDb) await usageRepo.incrementMessagesAsync(asyncDb, tenantId, period);
    else usageRepo.incrementMessages(tenantId, period);
  };
  // Lead session read (booking-draft restore / STOP / booking prior):
  // async pool when wired — the sync variant froze the event loop on
  // the Atomics.wait bridge on nearly every ordinary turn.
  const findLeadBySession = async (tenantId: string, sessionId: string) => {
    if (!leadOptions?.leadRepo) return null;
    return asyncDb
      ? leadOptions.leadRepo.findBySessionAsync(asyncDb, tenantId, sessionId)
      : leadOptions.leadRepo.findBySession(tenantId, sessionId);
  };
  // Lead writes (lat0153): booking persist runs BEFORE the reply (a
  // completed request must be stored before we say it was sent),
  // STOP opt-out and booking escape/cancel tombstones run inside
  // the turn, and post-turn capture ran in setImmediate — all on
  // the sync bridge (findBySession + findByEmail + INSERT/UPDATE +
  // requery, each Atomics.wait freezing every other visitor). With
  // the pool (and the async twin present) they ride it; absent
  // either, the exact sync call runs unchanged. Failures land in
  // the same handler catches as the sync throws did.
  const upsertLeadBySession = async (
    data: Parameters<LeadRepository['upsertBySession']>[0],
  ) => {
    const repo = leadOptions!.leadRepo!;
    return asyncDb && typeof repo.upsertBySessionAsync === 'function'
      ? repo.upsertBySessionAsync(asyncDb, data)
      : repo.upsertBySession(data);
  };
  const updateLeadById = async (id: string, tenantId: string, updates: Partial<Lead>) => {
    const repo = leadOptions!.leadRepo!;
    return asyncDb && typeof repo.updateLeadAsync === 'function'
      ? repo.updateLeadAsync(asyncDb, id, tenantId, updates)
      : repo.updateLead(id, tenantId, updates);
  };
  const upsertLeadViaService = async (
    input: Parameters<LeadService['upsertLead']>[0],
  ) => {
    const service = leadOptions!.leadService!;
    return asyncDb && typeof service.upsertLeadAsync === 'function'
      ? service.upsertLeadAsync(asyncDb, input)
      : service.upsertLead(input);
  };
  // Lead/booking webhook enqueue (latency-1032): with the async pool
  // the list + delivery inserts run fire-and-forget on the pool —
  // the sync chain (listByTenant + create INSERT/requery per webhook)
  // ran inside the visitor turn (booking: before the reply; lead
  // capture: post-response setImmediate) and froze the event loop on
  // the Atomics.wait bridge for every other visitor. The lead row is
  // already saved before this fires, so the reply stays truthful;
  // enqueue failure is logged, never thrown into the turn. Without a
  // pool the old sync dispatch runs in the same tick, unchanged.
  const dispatchLeadWebhookTurn = (
    tenantId: string,
    eventType: 'lead.captured' | 'lead.qualified' | 'booking.requested',
    payload: Record<string, unknown>,
  ) => {
    if (!leadOptions?.webhookRepo || !leadOptions?.webhookDeliveryRepo) return;
    if (asyncDb) {
      void dispatchLeadWebhookAsync(
        leadOptions.webhookRepo, leadOptions.webhookDeliveryRepo,
        asyncDb, tenantId, eventType, payload,
      ).catch((err: any) => {
        createContextLogger(logger).error({ err, tenantId, eventType }, 'Lead webhook dispatch failed');
      });
    } else {
      dispatchLeadWebhook(leadOptions.webhookRepo, leadOptions.webhookDeliveryRepo, tenantId, eventType, payload);
    }
  };
  const kb = kbProvider || new DefaultKnowledgeBaseProvider();
  const router = Router();

  const captureLeadFromTurn = async (input: {
    tenantId: string;
    sessionId: string;
    conversationId: string;
    message: string;
    leadCapture?: { email?: string; phone?: string; name?: string; company?: string } | null;
    buyingIntentScore: number;
    orderContext?: Record<string, unknown> | null;
  }) => {
    if (!leadOptions?.leadService) return;
    try {
      const regexExtracted = extractContactDetails(input.message);
      // The LLM capture is untrusted: an invented or mangled email /
      // phone was stored and notified as a real lead contact. Keep
      // only values that validate; regex extraction still wins.
      const rawLlm = input.leadCapture || {};
      const llmEmail = typeof rawLlm.email === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawLlm.email.trim())
        ? rawLlm.email.trim().toLowerCase() : undefined;
      const llmPhoneDigits = typeof rawLlm.phone === 'string' ? rawLlm.phone.replace(/\D/g, '') : '';
      const llmPhone = typeof rawLlm.phone === 'string' && /^[+\d][\d\s().-]*$/.test(rawLlm.phone.trim())
        && llmPhoneDigits.length >= 7 && llmPhoneDigits.length <= 15
        ? rawLlm.phone.trim() : undefined;
      const llmCapture = {
        email: llmEmail,
        phone: llmPhone,
        name: typeof rawLlm.name === 'string' && rawLlm.name.trim() && rawLlm.name.trim().length <= 120
          ? rawLlm.name.trim() : undefined,
        company: typeof rawLlm.company === 'string' && rawLlm.company.trim() && rawLlm.company.trim().length <= 200
          ? rawLlm.company.trim() : undefined,
      };
      const extracted = {
        // S8: Regex exact-match takes priority for email/phone — LLM can normalize incorrectly
        email: regexExtracted.email || llmCapture.email,
        phone: regexExtracted.phone || llmCapture.phone,
        name: llmCapture.name ?? regexExtracted.name,
        company: llmCapture.company ?? regexExtracted.company,
      };
      const orderContext = sanitizeOrderContext(input.orderContext);
      // Explicit order intent is a high-intent lead even before a
      // contact exists: capture it with the product context so the
      // CRM row is created now and the contact turn merges onto it
      // (metadata merge preserves orderContext).
      const effectiveScore = orderContext?.intent === 'order'
        ? Math.max(input.buyingIntentScore, 60) : input.buyingIntentScore;
      if (!hasContactInfo(extracted) && effectiveScore < 60) return;

      const result = await upsertLeadViaService({
        tenantId: input.tenantId,
        sessionId: input.sessionId,
        conversationId: input.conversationId,
        email: extracted?.email,
        phone: extracted?.phone,
        name: extracted?.name,
        company: extracted?.company,
        leadScore: effectiveScore,
        buyingIntent: mapScoreToBuyingIntent(effectiveScore),
        source: 'chat',
        metadata: { message: input.message.slice(0, 500), ...(orderContext ? { orderContext } : {}) },
      });
      if (!result) return;

      const payload = {
        id: result.lead.id,
        tenantId: result.lead.tenantId,
        sessionId: result.lead.sessionId,
        conversationId: result.lead.conversationId,
        email: result.lead.email,
        phone: result.lead.phone,
        name: result.lead.name,
        company: result.lead.company,
        qualificationStatus: result.lead.qualificationStatus,
        leadScore: result.lead.leadScore,
        buyingIntent: result.lead.buyingIntent,
        source: result.lead.source,
        createdAt: result.lead.createdAt,
        updatedAt: result.lead.updatedAt,
      };
      if (result.isNew && leadOptions.webhookRepo && leadOptions.webhookDeliveryRepo) {
        dispatchLeadWebhookTurn(input.tenantId, 'lead.captured', payload);
      }
      if (result.qualificationChanged && result.lead.qualificationStatus === 'sales_qualified' && leadOptions.webhookRepo && leadOptions.webhookDeliveryRepo) {
        dispatchLeadWebhookTurn(input.tenantId, 'lead.qualified', payload);
      }

      if (result.isNew || (result.qualificationChanged && result.lead.qualificationStatus === 'sales_qualified')) {
        if (leadOptions.notifyLeadCaptured) {
          leadOptions.notifyLeadCaptured(result.lead, { message: input.message });
        } else if (leadOptions.getNotificationConfig) {
          const notificationConfig = leadOptions.getNotificationConfig(input.tenantId);
          dispatchLeadNotifications(notificationConfig, result.lead);
        }
      }
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Lead capture failed');
    }
  };

  const handleChatRequest = async (req: Request, res: Response, stream = false) => {
    // Lat2153: inherit the mount-chain anchor when present so the
    // pre-brain/whole-turn budgets below cover auth/tenant/origin/
    // quota time too. Direct router mounts (tests, no stamp) keep
    // anchoring at handler start exactly as before.
    const mountStartedAt = (req as any).chatTurnStartedAt;
    const startTime = typeof mountStartedAt === 'number'
      && Number.isFinite(mountStartedAt) && mountStartedAt <= Date.now()
      ? mountStartedAt
      : Date.now();
    const traceId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    // Phase 0 turn trace (flag-gated, default OFF): one structured
    // JSON line per answered turn. When off this block does not run
    // and the turn path is byte-for-byte unchanged. When on, the
    // first answer payload leaving via res.json (or an explicit SSE
    // emit below) is traced exactly once; validation/error payloads
    // without a string `response` are not turns and are skipped.
    const turnTraceCtx: {
      pipelineStartedAt?: number; kbVersionHash?: string | null;
      promptVersionHash?: string | null;
    } = {};
    if (isTurnTraceEnabled()) {
      let turnTraceEmitted = false;
      const emitForPayload = (payload: any) => {
        if (turnTraceEmitted) return;
        if (!payload || typeof payload.response !== 'string') return;
        turnTraceEmitted = true;
        const endedAtMs = Date.now();
        emitTurnTrace({
          turnId: traceId,
          tenantSlug: (req as any).tenant?.slug ?? null,
          startedAtMs: startTime,
          endedAtMs,
          preBrainMs: turnTraceCtx.pipelineStartedAt != null
            ? turnTraceCtx.pipelineStartedAt - startTime : undefined,
          pipelineMs: turnTraceCtx.pipelineStartedAt != null
            ? endedAtMs - turnTraceCtx.pipelineStartedAt : undefined,
          strategy: typeof payload.strategy === 'string' ? payload.strategy : null,
          isFallback: payload.isFallback === true,
          pipelineRan: turnTraceCtx.pipelineStartedAt != null,
          kbVersionHash: turnTraceCtx.kbVersionHash ?? null,
          promptVersionHash: turnTraceCtx.promptVersionHash ?? null,
          answerText: payload.response,
          productCardCount: Array.isArray(payload.productCards)
            ? payload.productCards.length : undefined,
        });
      };
      const originalJson = res.json.bind(res);
      (res as any).json = (payload: any) => {
        emitForPayload(payload);
        return originalJson(payload);
      };
      // SSE answers never pass through res.json; the stream branches
      // (and sendChatFallback) call this with the same payload shape.
      (res as any).__emitTurnTrace = emitForPayload;
    }
    // Known-so-far ids so the outer catch can still return a usable
    // 200 fallback (never a 5xx/empty bubble) for a visitor question.
    let fallbackSessionId: string | undefined;
    let fallbackConversationId: string | undefined;
    const wantsSseEarly = stream && !String(req.headers.accept || '').includes('application/json');
    // Lat2053 pre-brain budget: race every pre-pipeline op against
    // the time left in the shared budget. The op is a thunk so an
    // already-exhausted budget never dispatches it into the pool.
    // A timed-out op keeps running server-side (bounded by the
    // pool's own queue/query timeouts); its late settle is absorbed
    // by the race handlers, never an unhandled rejection. Sync
    // no-pool ops cannot be interrupted mid-call (Atomics.wait
    // freezes timers too) — the budget still bounds how many of
    // them a turn will start.
    const preBrain = async <T>(label: string, op: () => Promise<T> | T): Promise<T> => {
      const remainingMs = preBrainBudgetMs - (Date.now() - startTime);
      if (remainingMs <= 0) {
        throw new Error(`chat pre-brain budget ${preBrainBudgetMs}ms exceeded before ${label}`);
      }
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          Promise.resolve().then(op),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`chat pre-brain budget ${preBrainBudgetMs}ms exceeded during ${label}`)),
              remainingMs,
            );
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };
    const pbFindConversation = (tenantId: string, sessionId: string) =>
      preBrain('conversation lookup', () => findConversationBySession(tenantId, sessionId));
    const pbCreateConversation = (tenantId: string, sessionId: string) =>
      preBrain('conversation create', () => createConversation(tenantId, sessionId));
    const pbCreateMessage = (data: Parameters<MessageRepository['create']>[0]) =>
      preBrain('message insert', () => createMessage(data));
    const pbIncrementMessageCount = (id: string, amount = 1, tenantId?: string) =>
      preBrain('message count', () => incrementMessageCount(id, amount, tenantId));
    const pbFindTurn = (conversationId: string, tenantId: string, key: string) =>
      preBrain('idempotency lookup', () => findTurnByIdempotencyKey(conversationId, tenantId, key));
    const pbFindLead = (tenantId: string, sessionId: string) =>
      preBrain('lead lookup', () => findLeadBySession(tenantId, sessionId));
    const pbUpsertLead = (data: Parameters<LeadRepository['upsertBySession']>[0]) =>
      preBrain('lead upsert', () => upsertLeadBySession(data));
    const pbUpdateLead = (id: string, tenantId: string, updates: Partial<Lead>) =>
      preBrain('lead update', () => updateLeadById(id, tenantId, updates));
    const pbUpsertLeadViaService = (input: Parameters<LeadService['upsertLead']>[0]) =>
      preBrain('lead upsert', () => upsertLeadViaService(input));
    const pbGetOrCreateUsage = (tenantId: string, period: string) =>
      preBrain('usage lookup', () => getOrCreateUsage(tenantId, period));
    const pbIncrementUsageMessages = (tenantId: string, period: string) =>
      preBrain('usage increment', () => incrementUsageMessages(tenantId, period));
    const pbWidgetConfig = (repo: WidgetConfigRepository, tenantId: string, db?: AsyncSqlDatabase | null) =>
      preBrain('widget config', () => getCachedWidgetConfig(repo, tenantId, db));
    const pbStarterOptionsAsync = (
      fn: (tenantId: string) => Promise<string[] | undefined>, tenantId: string,
    ) => preBrain('starter options', () => getCachedStarterOptionsAsync(fn, tenantId));
    try {
      const body: unknown = req.body;
      const { message, sessionId, idempotencyKey, timezone } = (typeof body === 'object' && body !== null ? body : {}) as { message: unknown; sessionId?: string; idempotencyKey?: string; timezone?: unknown };
      // Visitor IANA timezone (widget sends Intl resolvedOptions).
      // Invalid/absent is ignored, never guessed.
      const visitorTimezone = isValidTimezone(timezone) ? timezone : undefined;
      const tenantId = req.tenantId;

      console.log(`[TRACE:${traceId}] === CHAT REQUEST ===`);
      console.log(`[TRACE:${traceId}] tenantId: ${tenantId}`);
      // Never log visitor message text — length only.
      console.log(`[TRACE:${traceId}] message: ${typeof message === 'string' ? `${message.length} chars` : '[non-string payload]'}`);
      // Never log the session id itself: it is a bearer credential
      // within the tenant (see isValidSessionId note above), and this
      // line runs BEFORE validation, so a crafted value could also
      // inject fake log lines. Presence only, like message length.
      console.log(`[TRACE:${traceId}] sessionId: ${typeof sessionId === 'string' && sessionId ? '[present]' : '[absent]'}`);

      if (message === undefined || message === null || message === '') {
        console.log(`[TRACE:${traceId}] Validation failed: message is required`);
        return res.status(400).json({ error: 'message is required', code: 'REQUIRED', traceId });
      }

      if (sessionId !== undefined && sessionId !== null && sessionId !== '' && !isValidSessionId(sessionId)) {
        return res.status(400).json({ error: 'sessionId must be a string of at most 200 characters (letters, digits, . _ : -)', code: 'INVALID_SESSION_ID', traceId });
      }
      if (idempotencyKey !== undefined && idempotencyKey !== null && idempotencyKey !== ''
        && (typeof idempotencyKey !== 'string' || idempotencyKey.length > 128)) {
        return res.status(400).json({ error: 'idempotencyKey must be a string of at most 128 characters', code: 'INVALID_IDEMPOTENCY_KEY', traceId });
      }

      // Strict runtime payload validation. Rejects non-string messages, oversized
      // messages, and invalid/unsupported image MIME or malformed data URIs before
      // any content reaches the LLM pipeline. Returns 400 to the caller.
      // normalizeMessageContent is a defensive type guard: it accepts plain text
      // strings, multimodal text/image arrays, and rejects everything else
      // (objects, booleans, numbers, unsupported MIME types, malformed data URIs).
      let normalizedText: string;
      try {
        normalizedText = normalizeMessageContent(message, MESSAGE_MAX);
      } catch (validationErr: unknown) {
        if (validationErr instanceof PayloadValidationError) {
          console.log(`[TRACE:${traceId}] Payload validation failed: ${validationErr.message}`);
          return res.status(400).json({ error: validationErr.message, code: validationErr.code, traceId });
        }
        throw validationErr;
      }

      // Unguessable session ids: timestamp + 8 Math.random base36 chars
      // (~41 bits, and the timestamp is known to an attacker) made
      // session hijacking within a tenant feasible to brute-force
      // online. UUIDv4 from the CSPRNG instead.
      const convSessionId = sessionId || `session_${randomUUID()}`;
      fallbackSessionId = convSessionId;

      if (leadOptions?.analyticsRepo
        && (leadOptions?.getStarterOptions || leadOptions?.getStarterOptionsAsync)) {
        try {
          // Latency 2026-12-25 (Team 3): getStarterOptions is a sync
          // widget-config DB read in prod wiring and ran on EVERY
          // turn, bypassing the 60s widget-config cache above — one
          // more Atomics.wait bridge op that can freeze the event
          // loop on a dropped connection. Starter options change
          // rarely and only gate chip-click analytics: cache 60s
          // per tenant, stale-on-error. Lat1953: with the pool wired
          // the cold/expired miss itself rides the pool via the
          // async seam — the sync callback is never touched.
          const starterOptions = asyncDb && leadOptions.getStarterOptionsAsync
            ? await pbStarterOptionsAsync(leadOptions.getStarterOptionsAsync, tenantId!)
            : leadOptions.getStarterOptions
              ? getCachedStarterOptions(leadOptions.getStarterOptions, tenantId!)
              : [];
          if (starterOptions.some(option => option.trim() === normalizedText.trim())) {
            if (asyncDb) {
              await preBrain('starter analytics', () => leadOptions.analyticsRepo!.recordAsync(asyncDb!, tenantId!, 'starter_chip_click', { option: normalizedText, sessionId: convSessionId }));
            } else {
              leadOptions.analyticsRepo.record(tenantId!, 'starter_chip_click', { option: normalizedText, sessionId: convSessionId });
            }
          }
        } catch (err: any) {
          createContextLogger(logger).error({ err }, 'Starter chip analytics failed');
        }
      }

      // Degraded mode: a Postgres stall/circuit must not stop the
      // visitor getting an answer from cached tenant knowledge.
      // Persistence is best-effort this turn; the brain still runs.
      let persistenceDegraded = false;
      // Ops 1753: count the owner-blind turn the moment persistence
      // is lost, not at the pipeline outcome — crisis/booking/
      // takeover/spend-cap early returns after this point are just
      // as unstored, and checks.chat must not read healthy through
      // a DB outage eating the owner's inbox. Once per turn.
      const markPersistenceDegraded = () => {
        if (!persistenceDegraded) {
          persistenceDegraded = true;
          recordChatPersistenceDegraded();
        }
      };
      let conversation: any = null;
      try {
        conversation = sessionId
          ? await pbFindConversation(tenantId!, sessionId)
          : null;
        if (!conversation) {
          conversation = await pbCreateConversation(tenantId!, convSessionId);
        }
      } catch (err: any) {
        markPersistenceDegraded();
        conversation = { id: `degraded_${convSessionId}`, messageCount: 0 };
        createContextLogger(logger).error({ err }, 'Conversation persistence unavailable — answering degraded');
      }
      const conversationId = conversation.id;
      fallbackConversationId = conversationId;
      console.log(`[TRACE:${traceId}] conversationId: ${conversationId}`);

      // ─── Idempotency replay (security44) ──────────────────────
      // The widget retries a timed-out turn with the same
      // idempotencyKey. Previously the retry's user-message insert
      // hit the unique index, was misread as a DB outage, and the
      // whole turn re-ran degraded: second LLM spend, usage/cost
      // double-counted, lead/booking side effects re-fired, and
      // neither message stored — an answer the owner never sees.
      // Now: a completed turn replays its stored assistant reply
      // with no side effects; a turn still in flight gets a
      // retryable 429 (the widget ladder retries 429, then replays);
      // an abandoned turn (old user row, assistant never stored —
      // crash between insert and reply) resumes processing without
      // re-inserting the user message.
      let userMessageAlreadyStored = false;
      if (!persistenceDegraded && typeof idempotencyKey === 'string' && idempotencyKey) {
        let priorTurn: { user: any; assistant: any } | null = null;
        try {
          priorTurn = await pbFindTurn(conversationId, tenantId!, idempotencyKey);
        } catch { /* lookup failure: fall through, insert path still guards */ }
        if (priorTurn?.assistant) {
          const replayPayload = {
            response: priorTurn.assistant.content,
            sessionId: convSessionId,
            conversationId,
            strategy: 'idempotent_replay',
            duplicate: true,
            mood: 'neutral',
            trustScore: 0,
            buyingIntentScore: 0,
            stage: 'discovery',
            composition: {},
            policy: {},
            latencyMs: Date.now() - startTime,
            quickReplies: [],
            uiState: { state: 'idle' },
            cta: null,
            suggestedOptions: [],
            productCards: [],
          };
          if (stream && !String(req.headers.accept || '').includes('application/json')) {
            res.setHeader('Content-Type', 'text/event-stream');
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Connection', 'keep-alive');
            res.setHeader('X-Accel-Buffering', 'no');
            res.flushHeaders?.();
            writeSseEvent(res, { type: 'token', content: priorTurn.assistant.content });
            writeSseEvent(res, { type: 'ui_state', ...replayPayload });
            writeSseEvent(res, { type: 'complete', fullContent: priorTurn.assistant.content, turnId: convSessionId, suggestedOptions: [], duplicate: true });
            writeSseEvent(res, { type: 'done', finishReason: 'stop' });
            return res.end();
          }
          return res.json(replayPayload);
        }
        if (priorTurn) {
          const userAgeMs = Date.now() - Date.parse(priorTurn.user.createdAt || '');
          if (Number.isFinite(userAgeMs) && userAgeMs < 120_000) {
            return res.status(429).json({
              error: 'This message is already being answered — please wait a few seconds and try again.',
              code: 'CHAT_TURN_IN_PROGRESS',
              sessionId: convSessionId,
              conversationId,
            });
          }
          userMessageAlreadyStored = true;
        }
      }

      // ─── Crisis / self-harm intercept ─────────────────────────
      // Before spend cap, human takeover, booking, DB-record answers,
      // retrieval and any LLM call — on both the JSON and SSE stream
      // paths (same handler). Deterministic empathetic reply, no
      // sales pitch/chips/CTA, flagged for owner handoff. A visitor
      // in crisis must never get a 429 spend-cap message, a booking
      // form or a sales answer.
      const crisis = detectCrisis(normalizedText);
      if (crisis) {
        (logger as any).warn(
          { event: 'crisis_detected', tenantId, conversationId: conversation.id, sessionId: convSessionId, category: crisis.category, language: crisis.language, ownerHandoff: true },
          'Crisis/self-harm message intercepted — owner handoff flagged',
        );
        const crisisPayload = {
          response: crisis.reply,
          sessionId: convSessionId,
          conversationId: conversation.id,
          strategy: 'crisis_redirect',
          mood: 'neutral',
          trustScore: 0,
          buyingIntentScore: 0,
          stage: 'crisis',
          composition: {},
          policy: {},
          latencyMs: Date.now() - startTime,
          quickReplies: [],
          uiState: { state: 'crisis' },
          cta: null,
          suggestedOptions: [],
          productCards: [],
          crisis: { detected: true, category: crisis.category, language: crisis.language, ownerHandoff: true },
        };
        if (!persistenceDegraded) {
          try {
            if (!userMessageAlreadyStored) await pbCreateMessage({
              conversationId: conversation.id, tenantId: tenantId!, role: 'user',
              content: normalizedText, sequenceNumber: conversation.messageCount + 1,
              idempotencyKey: idempotencyKey || undefined,
            });
            await pbCreateMessage({
              conversationId: conversation.id, tenantId: tenantId!, role: 'assistant',
              content: crisis.reply, sequenceNumber: conversation.messageCount + 2,
            });
            await pbIncrementMessageCount(conversation.id, 2, tenantId);
          } catch { /* answer still returned */ }
        }
        if (stream && !String(req.headers.accept || '').includes('application/json')) {
          res.setHeader('Content-Type', 'text/event-stream');
          res.setHeader('Cache-Control', 'no-cache');
          res.setHeader('Connection', 'keep-alive');
          res.setHeader('X-Accel-Buffering', 'no');
          res.flushHeaders?.();
          writeSseEvent(res, { type: 'token', content: crisis.reply });
          writeSseEvent(res, { type: 'ui_state', ...crisisPayload });
          writeSseEvent(res, { type: 'complete', fullContent: crisis.reply, turnId: convSessionId, suggestedOptions: [], crisis: crisisPayload.crisis });
          writeSseEvent(res, { type: 'done', finishReason: 'stop' });
          return res.end();
        }
        return res.json(crisisPayload);
      }

      // STOP/opt-out: record on the lead (reminder/autopilot sends gate
      // on it), confirm, and stop — same as the WhatsApp path. Before
      // quota/booking/brain so "STOP" never becomes a sales turn.
      if (isStopMessage(normalizedText)) {
        try {
          const prior: any = await pbFindLead(tenantId!, convSessionId);
          const optOutMeta = { ...((prior?.metadata as any) || {}), optOut: true, consent: false, optOutAt: new Date().toISOString() };
          if (prior) {
            // updateLead, not a partial upsertBySession: the partial
            // upsert wrote leadScore=NaN over the existing lead.
            await pbUpdateLead(prior.id, tenantId!, { metadata: optOutMeta } as any);
          } else if (leadOptions?.leadRepo) {
            // No lead yet: still record the opt-out so a later lead
            // captured on this session inherits it instead of being
            // reminded/followed up after a STOP.
            await pbUpsertLead({
              tenantId: tenantId!, sessionId: convSessionId, conversationId: conversation.id,
              qualificationStatus: 'unqualified', leadScore: 0, buyingIntent: 'low',
              source: 'chat', metadata: optOutMeta,
            } as any);
          }
        } catch { /* reply still sent */ }
        const stopPayload = {
          response: STOP_REPLY, sessionId: convSessionId, conversationId: conversation.id,
          strategy: 'opt_out', mood: 'neutral', trustScore: 0, buyingIntentScore: 0,
          stage: 'opt_out', composition: {}, policy: {}, latencyMs: Date.now() - startTime,
          quickReplies: [], uiState: { state: 'opt_out' }, cta: null,
          suggestedOptions: [], productCards: [],
        };
        if (!persistenceDegraded) {
          try {
            if (!userMessageAlreadyStored) await pbCreateMessage({ conversationId: conversation.id, tenantId: tenantId!, role: 'user', content: normalizedText, sequenceNumber: conversation.messageCount + 1, idempotencyKey: idempotencyKey || undefined });
            await pbCreateMessage({ conversationId: conversation.id, tenantId: tenantId!, role: 'assistant', content: STOP_REPLY, sequenceNumber: conversation.messageCount + 2 });
            await pbIncrementMessageCount(conversation.id, 2, tenantId);
          } catch { /* answer still returned */ }
        }
        if (stream && !String(req.headers.accept || '').includes('application/json')) {
          res.setHeader('Content-Type', 'text/event-stream');
          res.setHeader('Cache-Control', 'no-cache');
          res.setHeader('Connection', 'keep-alive');
          res.setHeader('X-Accel-Buffering', 'no');
          res.flushHeaders?.();
          writeSseEvent(res, { type: 'token', content: STOP_REPLY });
          writeSseEvent(res, { type: 'ui_state', ...stopPayload });
          writeSseEvent(res, { type: 'complete', fullContent: STOP_REPLY, turnId: convSessionId, suggestedOptions: [] });
          writeSseEvent(res, { type: 'done', finishReason: 'stop' });
          return res.end();
        }
        return res.json(stopPayload);
      }

      // S1: Atomic quota reserve + message insert — prevents race-condition over-quota
      const period = new Date().toISOString().slice(0, 7);
      // Per-plan spend caps in USD
      const SPEND_CAPS: Record<string, number> = { free: 10, starter: 50, professional: 200, advanced: 500, pro: 200 };
      let planId = 'free';
      let currentCost = 0;
      const cachedPlan = planCostCache.get(tenantId!);
      if (cachedPlan && Date.now() - cachedPlan.ts < 60_000) {
        planId = cachedPlan.planId; currentCost = cachedPlan.cost;
      } else {
        try {
          const sub = subRepo
            ? (asyncDb ? await preBrain('subscription lookup', () => subRepo.findByTenantAsync(asyncDb, tenantId!)) : subRepo.findByTenant(tenantId!))
            : null;
          // Entitled plan: stored-plan reading kept a cancelled
          // Advanced workspace on the $500 spend cap (and legacy
          // 'enterprise' fell through to the $50 default).
          planId = effectivePlanId(sub);
          currentCost = (await pbGetOrCreateUsage(tenantId!, period)).costUsd || 0;
          planCostCache.set(tenantId!, { planId, cost: currentCost, ts: Date.now() });
        } catch { markPersistenceDegraded(); }
      }
      const SPEND_CAP_USD = SPEND_CAPS[planId] || 50;
      // Platform-dec30 (13): one operator alert at >=80% of cap,
      // before the visitor-facing exhaustion 429 below.
      if (shouldAlertSpend(tenantId!, period, currentCost, SPEND_CAP_USD)) {
        console.warn(`[Chat] SPEND CAP 80% ALERT — tenant=${tenantId} period=${period} cost=$${currentCost.toFixed(2)} cap=$${SPEND_CAP_USD}`);
      }
      // Demo exemption must cover the spend cap too: quota-guard
      // exempting a demo tenant is worthless if this free-plan $10
      // cap still 429s it (2026-12-30). Daily demo cap still bounds.
      if (currentCost >= SPEND_CAP_USD && !isQuotaExemptDemoTenant(tenantId, (req as any).tenant)) {
        console.warn(`[Chat] SPEND CAP REACHED — tenant=${tenantId} cost=$${currentCost.toFixed(2)} cap=$${SPEND_CAP_USD}`);
        // Month-terminal like the conversation quota (quota1153):
        // without a code the widget read this 429 as a transient
        // rate limit, burned the full retry ladder on doomed POSTs
        // and ended in generic "temporarily unavailable" (ops
        // 1953). Visitor-facing copy only — no plan/cost/cap, the
        // reader is on the business's site, not the owner. Keep
        // the literal in sync with the widget's
        // MONTHLY_SPEND_LIMIT_MESSAGE sentinel.
        const spendLimitMessage = "This chat has reached its monthly response limit, so I can't reply right now. Please contact the business directly, or try again next month.";
        return res.status(429).json({
          error: 'Monthly spend limit reached',
          code: 'MONTHLY_SPEND_LIMIT_REACHED',
          message: spendLimitMessage,
          response: spendLimitMessage,
          sessionId: convSessionId,
          conversationId: conversation.id,
        });
      }

      if (!persistenceDegraded && !userMessageAlreadyStored) {
        try {
          await pbCreateMessage({
            conversationId: conversation.id,
            tenantId: tenantId!,
            role: 'user',
            content: normalizedText,
            sequenceNumber: conversation.messageCount + 1,
            idempotencyKey: idempotencyKey || undefined,
          });
        } catch (err: any) {
          // Concurrent duplicate: both requests passed the replay
          // pre-check, the twin stored the user message first and
          // this insert hit the unique index. That is not a DB
          // outage — do not re-run the turn degraded; the widget
          // ladder retries 429 and then replays the stored reply.
          if (typeof idempotencyKey === 'string' && idempotencyKey) {
            let racedTurn: { user: any; assistant: any } | null = null;
            try {
              racedTurn = await pbFindTurn(conversationId, tenantId!, idempotencyKey);
            } catch { /* fall through to degraded */ }
            if (racedTurn) {
              return res.status(429).json({
                error: 'This message is already being answered — please wait a few seconds and try again.',
                code: 'CHAT_TURN_IN_PROGRESS',
                sessionId: convSessionId,
                conversationId,
              });
            }
          }
          markPersistenceDegraded();
          createContextLogger(logger).error({ err }, 'Message persistence unavailable — answering degraded');
        }
      }

      // ─── Live Human Takeover Guard ─────────────────────────────
      // When a human agent has taken over the session, the visitor's
      // message is stored in history (above) but the LLM brain is
      // bypassed. The visitor receives an acknowledgement that a rep
      // is reading; all subsequent replies come from the agent API.
      let aiManaged = true;
      if (handoff && asyncDb) {
        // Lat1953: isAiManaged() is an uncached sync findBySession
        // on the Atomics.wait bridge — it ran on EVERY turn, even
        // though this route already loaded the conversation through
        // the pool above. Re-read through the pool instead (same
        // freshness as the sync check, no event-loop freeze); a
        // failed read keeps the old fail-open-to-AI semantics.
        try {
          const fresh = await pbFindConversation(tenantId!, convSessionId);
          aiManaged = !fresh || fresh.sessionState === 'ai_managed';
        } catch { aiManaged = true; }
      } else {
        try { aiManaged = !handoff || handoff.isAiManaged(tenantId!, convSessionId); } catch { aiManaged = true; }
      }
      if (handoff && !aiManaged) {
        console.log(`[TRACE:${traceId}] Human takeover active — AI bypassed`);
        (logger as any).info({ event: 'chat_message_handoff', tenantId, conversationId: conversation.id }, 'Human takeover active — AI response suppressed');

        if (stream) {
          const acceptHeader = String(req.headers.accept || '');
          if (acceptHeader.includes('application/json')) {
            return res.json({
              response: TAKEOVER_ACKNOWLEDGEMENT,
              sessionId: convSessionId,
              conversationId: conversation.id,
              strategy: 'human_takeover',
              mood: 'neutral',
              trustScore: 0,
              buyingIntentScore: 0,
              stage: 'handoff',
              composition: {},
              policy: {},
              latencyMs: 0,
              quickReplies: [],
              uiState: { state: 'handoff' },
              cta: null,
              humanTakeover: true,
            });
          }

          res.setHeader('Content-Type', 'text/event-stream');
          res.setHeader('Cache-Control', 'no-cache');
          res.setHeader('Connection', 'keep-alive');
          res.setHeader('X-Accel-Buffering', 'no');
          res.flushHeaders?.();

          writeSseEvent(res, { type: 'ui_state', composition: {}, policy: {}, quickReplies: [], uiState: { state: 'handoff' }, cta: null, humanTakeover: true });
          writeSseEvent(res, { type: 'complete', fullContent: TAKEOVER_ACKNOWLEDGEMENT, turnId: convSessionId, humanTakeover: true });
          writeSseEvent(res, { type: 'done', finishReason: 'handoff' });
          return res.end();
        }

        return res.json({
          response: TAKEOVER_ACKNOWLEDGEMENT,
          sessionId: convSessionId,
          conversationId: conversation.id,
          strategy: 'human_takeover',
          mood: 'neutral',
          trustScore: 0,
          buyingIntentScore: 0,
          stage: 'handoff',
          composition: {},
          policy: {},
          latencyMs: 0,
          quickReplies: [],
          uiState: { state: 'handoff' },
          cta: null,
          suggestedOptions: [],
          humanTakeover: true,
        });
      }


      // Tenant booking type, resolved once for the safety intercepts
      // and the booking flow. Canonical type (one precedence
      // everywhere): reading businessType first let a stale "salon"
      // alias open the appointment flow on an ecommerce tenant. Pet
      // services keep their booking distinction — canonical 'pet'
      // alone is a store (no bookings), but grooming/training/
      // walking tenants book appointments.
      //
      // The classification inputs must match the brain/widget
      // surface exactly: same profile enrichment (companyName,
      // domain from allowedDomains) AND the tenant knowledge. The
      // booking intercept previously resolved the raw stored
      // profile alone — no domain, no knowledge — so WagBreeze
      // (business_type ecommerce, stale businessType salon, no
      // stored domain) classified as salon services here while the
      // widget/brain, resolving with knowledge, served pet-store,
      // and an explicit "book an appointment" opened a real
      // appointment flow on the store. Knowledge is only loaded
      // for booking/diagnosis-shaped turns, where the kind decides
      // the intercept; ordinary turns keep the cheap profile read.
      let bookingBusinessType: string | undefined;
      if (widgetConfigRepo) {
        try {
          const wc = await pbWidgetConfig(widgetConfigRepo, tenantId!, asyncDb);
          const profile: Record<string, unknown> = { ...(wc?.businessProfile || {}) };
          if (wc?.companyName) profile.companyName = wc.companyName;
          if (wc?.allowedDomains?.length) {
            profile.domain = profile.domain || wc.allowedDomains[0];
          }
          let knowledge = '';
          if (/\b(book|booking|appointment|demo|table|reservation|reserve|schedule|viewing|counselling|counseling|consultation|diagnose|medicine|prescribe|order|quiz|recommend)\b/i.test(normalizedText)
            || getBookingDraft(tenantId!, convSessionId)) {
            try {
              knowledge = ((kb as KnowledgeBaseProvider).getBusinessKnowledge?.(tenantId!) || '').slice(0, 30000);
            } catch { /* profile+domain still classify */ }
          }
          const capability = resolveCapabilityProfile(profile, knowledge);
          bookingBusinessType = capability.vertical === 'pet' && capability.booking
            ? 'pet services'
            : canonicalBusinessType(profile, knowledge) || undefined;
        } catch { /* booking kind falls back to the message wording */ }
      }

      // ─── Emergency intercept ───────────────────────────────
      // Before booking and before the answer pipeline: never collect
      // booking fields from, or sell to, a visitor in an emergency.
      if (detectEmergency(normalizedText)) {
        const emergencyPayload = {
          response: EMERGENCY_REPLY,
          sessionId: convSessionId,
          conversationId: conversation.id,
          strategy: 'emergency_redirect',
          mood: 'neutral',
          trustScore: 0,
          buyingIntentScore: 0,
          stage: 'emergency',
          composition: {},
          policy: {},
          latencyMs: Date.now() - startTime,
          quickReplies: [],
          uiState: { state: 'emergency' },
          cta: null,
          suggestedOptions: [],
          productCards: [],
        };
        if (!persistenceDegraded) {
          try {
            await pbCreateMessage({
              conversationId: conversation.id, tenantId: tenantId!, role: 'assistant',
              content: EMERGENCY_REPLY, sequenceNumber: conversation.messageCount + 2,
            });
            await pbIncrementMessageCount(conversation.id, 2, tenantId);
          } catch { /* answer still returned */ }
        }
        if (stream && !String(req.headers.accept || '').includes('application/json')) {
          res.setHeader('Content-Type', 'text/event-stream');
          res.setHeader('Cache-Control', 'no-cache');
          res.setHeader('Connection', 'keep-alive');
          res.setHeader('X-Accel-Buffering', 'no');
          res.flushHeaders?.();
          writeSseEvent(res, { type: 'token', content: EMERGENCY_REPLY });
          writeSseEvent(res, { type: 'ui_state', ...emergencyPayload });
          writeSseEvent(res, { type: 'complete', fullContent: EMERGENCY_REPLY, turnId: convSessionId, suggestedOptions: [] });
          writeSseEvent(res, { type: 'done', finishReason: 'stop' });
          return res.end();
        }
        return res.json(emergencyPayload);
      }

      // ─── Diagnosis intercept ───────────────────────────────
      // Same safety class as emergency: never diagnose/prescribe, and
      // never collect a diagnosis request as a booking service. Any
      // in-progress booking draft is left intact to continue after.
      if (detectDiagnosisRequest(normalizedText)) {
        // Appointment offer/chip only where this tenant actually
        // takes appointments (or type unknown); a store/SaaS/
        // restaurant tenant must not open a clinic flow here.
        const mappedDiagnosisKind = bookingKindForBusinessType(bookingBusinessType);
        const canBookAppointment = mappedDiagnosisKind === undefined || mappedDiagnosisKind === 'appointment';
        const diagnosisReply = canBookAppointment ? DIAGNOSIS_REPLY : DIAGNOSIS_REPLY_NO_BOOKING;
        const diagnosisOptions = canBookAppointment ? ['Book an appointment'] : [];
        const diagnosisPayload = {
          response: diagnosisReply,
          sessionId: convSessionId,
          conversationId: conversation.id,
          strategy: 'diagnosis_redirect',
          mood: 'neutral',
          trustScore: 0,
          buyingIntentScore: 0,
          stage: 'safety',
          composition: {},
          policy: {},
          latencyMs: Date.now() - startTime,
          quickReplies: diagnosisOptions,
          uiState: { state: 'safety' },
          cta: null,
          suggestedOptions: diagnosisOptions,
          productCards: [],
        };
        if (!persistenceDegraded) {
          try {
            await pbCreateMessage({
              conversationId: conversation.id, tenantId: tenantId!, role: 'assistant',
              content: diagnosisReply, sequenceNumber: conversation.messageCount + 2,
            });
            await pbIncrementMessageCount(conversation.id, 2, tenantId);
          } catch { /* answer still returned */ }
        }
        if (stream && !String(req.headers.accept || '').includes('application/json')) {
          res.setHeader('Content-Type', 'text/event-stream');
          res.setHeader('Cache-Control', 'no-cache');
          res.setHeader('Connection', 'keep-alive');
          res.setHeader('X-Accel-Buffering', 'no');
          res.flushHeaders?.();
          writeSseEvent(res, { type: 'token', content: diagnosisReply });
          writeSseEvent(res, { type: 'ui_state', ...diagnosisPayload });
          writeSseEvent(res, { type: 'complete', fullContent: diagnosisReply, turnId: convSessionId, suggestedOptions: diagnosisPayload.suggestedOptions });
          writeSseEvent(res, { type: 'done', finishReason: 'stop' });
          return res.end();
        }
        return res.json(diagnosisPayload);
      }

      // ─── Store booking block ───────────────────────────────
      // Explicit appointment/demo/table request on a store
      // vertical (pet/ecommerce/beauty/home): deterministic honest
      // redirect to products/support. Never opens a booking flow,
      // never collects name/contact, and any stale draft from an
      // earlier misclassification is dropped, not completed.
      const storeOnlyBlockedReply = storeBookingBlockedReply(normalizedText, bookingBusinessType);
      const storeBlockedReply = storeOnlyBlockedReply
        || mismatchedBookingBlockedReply(normalizedText, bookingBusinessType);
      const blockedOptions = storeOnlyBlockedReply ? STORE_BOOKING_BLOCKED_OPTIONS : ['View Pricing', 'Book a demo'];
      if (storeBlockedReply) {
        setBookingDraft(tenantId!, convSessionId, null);
        const blockedPayload = {
          response: storeBlockedReply,
          sessionId: convSessionId,
          conversationId: conversation.id,
          strategy: 'booking_not_available',
          mood: 'neutral',
          trustScore: 0,
          buyingIntentScore: 0,
          stage: 'store',
          composition: {},
          policy: {},
          latencyMs: Date.now() - startTime,
          quickReplies: blockedOptions,
          uiState: { state: 'idle' },
          cta: null,
          suggestedOptions: blockedOptions,
          productCards: [],
        };
        if (!persistenceDegraded) {
          try {
            await pbCreateMessage({
              conversationId: conversation.id, tenantId: tenantId!, role: 'assistant',
              content: storeBlockedReply, sequenceNumber: conversation.messageCount + 2,
            });
            await pbIncrementMessageCount(conversation.id, 2, tenantId);
          } catch { /* answer still returned */ }
        }
        try { await pbIncrementUsageMessages(tenantId!, period); } catch { /* non-critical */ }
        if (stream && !String(req.headers.accept || '').includes('application/json')) {
          res.setHeader('Content-Type', 'text/event-stream');
          res.setHeader('Cache-Control', 'no-cache');
          res.setHeader('Connection', 'keep-alive');
          res.setHeader('X-Accel-Buffering', 'no');
          res.flushHeaders?.();
          writeSseEvent(res, { type: 'token', content: storeBlockedReply });
          writeSseEvent(res, { type: 'ui_state', ...blockedPayload });
          writeSseEvent(res, { type: 'complete', fullContent: storeBlockedReply, turnId: convSessionId, suggestedOptions: blockedOptions });
          writeSseEvent(res, { type: 'done', finishReason: 'stop' });
          return res.end();
        }
        return res.json(blockedPayload);
      }

      // ─── Competitor-parity features (slice E) ─────────────────
      // Gorgias order actions + Rep recommendations (store/unknown
      // only), Octane quiz/zero-party (per-kind questions). Drift
      // round-robin routing lives in the booking flow below. Every
      // reply is grounded: order state from the store feed, products
      // from the typed catalogue, quiz answers stored verbatim.
      {
        const featureKind = classifyBusinessKind(bookingBusinessType);
        const storeLike = featureKind === 'store' || featureKind === 'unknown';
        const featureKey = draftKey(tenantId!, convSessionId);
        const pendingOrder = (() => {
          const entry = pendingOrderActions.get(featureKey);
          if (entry && Date.now() - entry.ts < BOOKING_DRAFT_TTL_MS) return entry;
          if (entry) pendingOrderActions.delete(featureKey);
          return null;
        })();
        let quizDraft: QuizDraft | null = (() => {
          const entry = quizDrafts.get(featureKey);
          if (entry && Date.now() - entry.ts < BOOKING_DRAFT_TTL_MS) return entry.draft;
          if (entry) quizDrafts.delete(featureKey);
          return null;
        })();
        const orderIntent = storeLike ? detectOrderAction(normalizedText) : null;
        const quizTurnWanted = Boolean(quizDraft) || detectQuizIntent(normalizedText);
        const recommendWanted = storeLike && !quizDraft && detectRecommendIntent(normalizedText)
          && !detectQuizIntent(normalizedText);
        // A bare order id / contact answering our pending order ask.
        const pendingAnswer = storeLike && pendingOrder && !orderIntent
          && Boolean(extractOrderId(normalizedText) || extractContact(normalizedText)
            || /^[#A-Za-z0-9-]{3,64}$/.test(normalizedText.trim()));

        if (orderIntent || pendingAnswer || quizTurnWanted || recommendWanted) {
          const catalogueRows = async (): Promise<CatalogueRow[]> => {
            if (leadOptions?.featureCatalogueRows) {
              try {
                const rows = await leadOptions.featureCatalogueRows(tenantId!);
                if (rows.length) return rows;
              } catch { /* fall through to sync/typed knowledge */ }
            }
            if (leadOptions?.featureDb) {
              try {
                const rows = getCatalogueRows(leadOptions.featureDb as any, tenantId!, { status: 'active', limit: 500 });
                if (rows.length) return rows;
              } catch { /* fall through to typed knowledge records */ }
            }
            try {
              const knowledge = ((kb as KnowledgeBaseProvider).getBusinessKnowledge?.(tenantId!) || '').slice(0, 60000);
              const parsed = parseCatalogueRecords(knowledge, { tenantId: tenantId! });
              return markCatalogueConflicts(parsed.rows).rows;
            } catch { return []; }
          };
          const persistLeadMetadata = async (
            patch: Record<string, unknown>,
            contact?: { email?: string; phone?: string },
          ): Promise<any> => {
            if (!leadOptions?.leadRepo) return null;
            try {
              const prior = await pbFindLead(tenantId!, convSessionId);
              const metadata = { ...((prior?.metadata as any) || {}), ...patch };
              const result = await pbUpsertLead({
                tenantId: tenantId!, sessionId: convSessionId, conversationId: conversation.id,
                ...(contact?.email ? { email: contact.email } : {}),
                ...(contact?.phone ? { phone: contact.phone } : {}),
                metadata,
              } as any);
              return result?.lead || prior;
            } catch (err: any) {
              createContextLogger(logger).error({ err, traceId }, 'Feature lead persistence failed');
              return null;
            }
          };
          const respondFeature = async (input: {
            reply: string; strategy: string; options?: string[];
            productCards?: any[]; extra?: Record<string, unknown>; score?: number;
          }) => {
            // GroupC jan2: feature-flow chips shipped raw English
            // under Arabic/Urdu replies (this path never localized).
            // Labels follow the visitor's current-turn language;
            // clicking sends the localized label, which the brain
            // routes like any typed turn in that language.
            const chipLang = chipLanguageFor(normalizedText);
            const options = [...new Set((input.options || [])
              .map((o) => localizeChipLabel(o, chipLang)))];
            const payload = {
              response: input.reply,
              sessionId: convSessionId,
              conversationId: conversation.id,
              strategy: input.strategy,
              mood: 'neutral',
              trustScore: 0,
              buyingIntentScore: input.score ?? 0,
              stage: 'discovery',
              composition: {},
              policy: {},
              latencyMs: Date.now() - startTime,
              quickReplies: options,
              uiState: { state: 'idle' },
              cta: null,
              suggestedOptions: options,
              productCards: input.productCards || [],
              ...(input.extra || {}),
            };
            if (!persistenceDegraded) {
              try {
                await pbCreateMessage({
                  conversationId: conversation.id, tenantId: tenantId!, role: 'assistant',
                  content: input.reply, sequenceNumber: conversation.messageCount + 2,
                });
                await pbIncrementMessageCount(conversation.id, 2, tenantId);
              } catch { /* answer still returned */ }
            }
            try { await pbIncrementUsageMessages(tenantId!, period); } catch { /* non-critical */ }
            if (stream && !String(req.headers.accept || '').includes('application/json')) {
              res.setHeader('Content-Type', 'text/event-stream');
              res.setHeader('Cache-Control', 'no-cache');
              res.setHeader('Connection', 'keep-alive');
              res.setHeader('X-Accel-Buffering', 'no');
              res.flushHeaders?.();
              writeSseEvent(res, { type: 'token', content: input.reply });
              writeSseEvent(res, { type: 'ui_state', ...payload });
              writeSseEvent(res, { type: 'complete', fullContent: input.reply, turnId: convSessionId, suggestedOptions: options, productCards: payload.productCards });
              writeSseEvent(res, { type: 'done', finishReason: 'stop' });
              (res as any).__emitTurnTrace?.(payload);
              return res.end();
            }
            return res.json(payload);
          };
          const cardsOf = (recs: Recommendation[]) => recs.map((r) => ({
            title: r.title, price: r.price,
            ...(r.compareAtPrice ? { compareAtPrice: r.compareAtPrice } : {}),
            ...(r.url ? { url: r.url } : {}),
            ...(r.imageUrl ? { imageUrl: r.imageUrl } : {}),
            ...(r.variant ? { variants: [r.variant] } : {}),
          }));

          // ── Gorgias: order status / cancel / refund request ──
          if (orderIntent || pendingAnswer) {
            const action: OrderAction = orderIntent?.action || pendingOrder!.action;
            const orderId = orderIntent?.orderId || pendingOrder?.orderId
              || extractOrderId(normalizedText)
              || (/^[#A-Za-z0-9-]{3,64}$/.test(normalizedText.trim())
                ? normalizedText.trim().replace(/^#/, '') : undefined);
            const contact = orderIntent?.contact || pendingOrder?.contact
              || extractContact(normalizedText);
            if (!orderId) {
              pendingOrderActions.set(featureKey, { action, contact, ts: Date.now() });
              const ask = action === 'status'
                ? 'I can check that for you. What is your order number? It is on your confirmation (for example #1234).'
                : `I can pass a ${action === 'cancel_request' ? 'cancellation' : 'refund'} request to the team. What is your order number? It is on your confirmation (for example #1234).`;
              return respondFeature({
                reply: ask, strategy: 'order_action', options: [],
                extra: { orderAction: { action, status: 'awaiting_order_id' } },
              });
            }
            const lookup = leadOptions?.featureDb
              ? lookupOrder(leadOptions.featureDb, tenantId!, orderId)
              : { found: false as const };
            const sessionLead = leadOptions?.leadRepo
              ? await pbFindLead(tenantId!, convSessionId).catch(() => null) : null;
            const verified = Boolean(lookup.found && (
              (lookup.linkedLeadId && sessionLead && lookup.linkedLeadId === sessionLead.id)
              || (lookup.linkedSessionHash
                && lookup.linkedSessionHash === hashSessionKey(tenantId!, convSessionId))));
            const alreadyFinal = verified && lookup.found
              && ((action === 'cancel_request' && lookup.status === 'cancelled')
                || (action === 'refund_request' && lookup.status === 'refunded'));
            if (action === 'status' && verified && lookup.found) {
              pendingOrderActions.delete(featureKey);
              return respondFeature({
                reply: orderStatusReply(orderId, lookup), strategy: 'order_status',
                options: ['Cancel my order', 'Talk to the team'], score: 40,
                extra: { orderAction: { action, orderId, status: lookup.status, verified: true } },
              });
            }
            if (alreadyFinal) {
              pendingOrderActions.delete(featureKey);
              return respondFeature({
                reply: `Order ${orderId} is already recorded as ${lookup.status}, so there is nothing further to request. If that looks wrong, tell me and I will flag it for the team.`,
                strategy: 'order_action', options: ['Talk to the team'],
                extra: { orderAction: { action, orderId, status: lookup.status, verified: true } },
              });
            }
            // Unverified, not found, or a cancel/refund: record an
            // owner-visible request behind chat. Never disclose an
            // unverified order's state, never claim a cancel is done.
            if (!contact && !sessionLead?.email && !sessionLead?.phone) {
              pendingOrderActions.set(featureKey, { action, orderId, ts: Date.now() });
              return respondFeature({
                reply: `Thanks — I have order ${orderId}. So the team can verify it is yours and reply, what email or phone number did you use for the order?`,
                strategy: 'order_action', options: [],
                extra: { orderAction: { action, orderId, status: 'awaiting_contact' } },
              });
            }
            pendingOrderActions.delete(featureKey);
            const priorRequests: any[] = Array.isArray((sessionLead?.metadata as any)?.orderRequests)
              ? (sessionLead!.metadata as any).orderRequests : [];
            const duplicate = priorRequests.some((r: any) => r
              && r.action === action && r.orderHash === hashOrderId(tenantId!, orderId)
              && r.status === 'requested'
              && Date.now() - new Date(r.requestedAt || 0).getTime() < 15 * 60 * 1000);
            const request = {
              id: randomUUID(), action, orderId,
              orderHash: hashOrderId(tenantId!, orderId),
              contact: contact || sessionLead?.email || sessionLead?.phone || null,
              status: 'requested', requestedAt: new Date().toISOString(),
              // Owner-only honesty: was the order in the feed at all?
              orderFoundInFeed: Boolean(lookup.found),
            };
            const saved = duplicate ? sessionLead : await persistLeadMetadata(
              { orderRequests: [...priorRequests, request] },
              contact?.includes('@') ? { email: contact } : contact ? { phone: contact } : undefined,
            );
            if (leadOptions?.featureDb && !duplicate) {
              try {
                recordOrderActionRequest(leadOptions.featureDb, tenantId!, {
                  action, orderId, contactProvided: Boolean(request.contact),
                });
              } catch { /* lead record is the owner-visible source */ }
            }
            if (!saved && !duplicate) {
              return respondFeature({
                reply: 'I could not save that request just now, so nothing has been sent yet. Please try again in a moment, or contact the team directly.',
                strategy: 'order_action', options: ['Talk to the team'],
                extra: { orderAction: { action, orderId, status: 'not_saved' } },
              });
            }
            const reply = duplicate
              ? `That ${action === 'status' ? 'order check' : action === 'cancel_request' ? 'cancellation request' : 'refund request'} for order ${orderId} is already with the team — no need to send it again. They will reply to ${request.contact}.`
              : action === 'status'
                ? `I have passed order ${orderId} to the team to verify and check in the store system — I can't confirm its status here until they verify it is yours. They will reply to ${request.contact}.`
                : `Your ${action === 'cancel_request' ? 'cancellation' : 'refund'} request for order ${orderId} is with the team. It is a request, not confirmed yet — the team will verify the order and reply to ${request.contact} to confirm what happens next.`;
            return respondFeature({
              reply, strategy: 'order_action', options: ['Talk to the team'], score: 60,
              extra: { orderAction: { action, orderId, status: 'requested', duplicate } },
            });
          }

          // ── Octane: quiz / zero-party capture ──
          if (quizTurnWanted) {
            const quizKind = quizKindForBusinessKind(featureKind);
            const turn = advanceQuiz(quizDraft, normalizedText, quizKind);
            if (turn && !turn.escaped) {
              if (turn.cancelled || turn.complete) quizDrafts.delete(featureKey);
              else quizDrafts.set(featureKey, { draft: turn.draft, ts: Date.now() });
              if (!turn.complete) {
                await persistLeadMetadata({
                  quizDraft: turn.cancelled ? { ...turn.draft, status: 'cancelled' } : turn.draft,
                });
                return respondFeature({
                  reply: turn.reply, strategy: 'quiz', options: turn.suggestedOptions,
                  extra: { quiz: { kind: quizKind, step: turn.draft.step, status: turn.draft.status } },
                });
              }
              // Complete: zero-party profile saved verbatim, then a
              // grounded recommendation (store/booking catalogue) or
              // the per-vertical next step (SaaS demo).
              const answers = turn.draft.answers;
              await persistLeadMetadata({
                quizDraft: turn.draft, zeroParty: zeroPartyProfile(turn.draft),
              });
              if (quizKind === 'saas') {
                const summary = [answers.goal, answers.teamSize, answers.preference]
                  .filter(Boolean).join(' · ');
                return respondFeature({
                  reply: `Thanks — saved${summary ? `: ${summary}` : ''}. The team can tailor a demo to that. Want to book one?`,
                  strategy: 'quiz_complete', options: ['Book a demo', 'View Pricing'], score: 70,
                  extra: { quiz: { kind: quizKind, status: 'complete', answers } },
                });
              }
              const query = [answers.goal, answers.preference].filter(Boolean).join(' ');
              const recs = recommendFromCatalogue(await catalogueRows(), {
                query,
                budgetCents: parseBudgetCents(answers.budget || ''),
                forms: quizKind === 'booking' ? ['service', 'menu', 'single'] : undefined,
              });
              if (recs.length) {
                return respondFeature({
                  reply: `Thanks — saved your answers. ${recommendationsReply(recs, featureKind)}`,
                  strategy: 'quiz_complete', options: ['Talk to the team'],
                  productCards: cardsOf(recs), score: 70,
                  extra: { quiz: { kind: quizKind, status: 'complete', answers }, recommendations: recs },
                });
              }
              const nextOptions = quizKind === 'booking'
                ? [bookingCtaLabel(bookingKindForBusinessType(bookingBusinessType) as any) || 'Book an appointment', 'Talk to the team']
                : ['Best sellers?', 'Check a price', 'Talk to the team'];
              return respondFeature({
                reply: 'Thanks — saved your answers. I don\'t have a catalogue match I can honestly recommend from those answers, so I won\'t guess one. The team can point you to the right option.',
                strategy: 'quiz_complete', options: nextOptions, score: 60,
                extra: { quiz: { kind: quizKind, status: 'complete', answers }, recommendations: [] },
              });
            }
            // Escaped quiz: clear state, fall through to booking/pipeline.
            quizDrafts.delete(featureKey);
            await persistLeadMetadata({ quizDraft: { ...turn!.draft, status: 'cancelled' } });
          }

          // ── Rep: catalogue recommendations ──
          if (recommendWanted) {
            const recs = recommendFromCatalogue(await catalogueRows(), {
              query: normalizedText,
              budgetCents: parseBudgetCents(normalizedText),
            });
            if (!recs.length) {
              return respondFeature({
                reply: 'I don\'t have a catalogue item I can honestly recommend for that yet, so I won\'t invent one. Tell me what it is for and your budget, or take the quick quiz and I will match from the catalogue.',
                strategy: 'recommendation', options: ['Take the quiz', 'Check a price', 'Talk to the team'],
                extra: { recommendations: [] },
              });
            }
            return respondFeature({
              reply: recommendationsReply(recs, featureKind),
              strategy: 'recommendation', options: ['Take the quiz', 'Talk to the team'],
              productCards: cardsOf(recs), score: 60,
              extra: { recommendations: recs },
            });
          }
        }
      }

      // ─── Booking-request flow ────────────────────────────────
      // Demo / appointment / table / viewing / counselling intent is
      // handled deterministically
      // before the answer pipeline: collect name, contact, date, time
      // and service, then store a tenant-scoped booking lead. It is a
      // request for the team to confirm, never a confirmed booking.
      {
        const businessType = bookingBusinessType;
        let existingDraft = getBookingDraft(tenantId!, convSessionId);
        if (!existingDraft && leadOptions?.leadRepo) {
          try {
            const lead = await pbFindLead(tenantId!, convSessionId);
            const stored = (lead?.metadata as any)?.booking as BookingDraft | undefined;
            if (stored && stored.status === 'collecting' &&
                Date.now() - new Date(stored.updatedAt).getTime() < BOOKING_DRAFT_TTL_MS) {
              existingDraft = stored;
            }
          } catch { /* draft restore is best-effort */ }
        }
        const turn = advanceBooking(existingDraft, normalizedText, { businessType, timezone: visitorTimezone });
        if (turn?.escaped) {
          // Topic switch: drop + tombstone the draft, then fall through
          // to the normal pipeline for the new intent.
          setBookingDraft(tenantId!, convSessionId, null);
          try {
            const prior = await pbFindLead(tenantId!, convSessionId);
            if (prior) {
              await pbUpsertLead({
                tenantId: tenantId!, sessionId: convSessionId, conversationId: conversation.id,
                metadata: { ...((prior.metadata as any) || {}), booking: { ...turn.draft, status: 'cancelled' } },
              } as any);
            }
          } catch { /* in-memory draft already cleared */ }
        } else if (turn) {
          let reply = turn.reply;
          // Compound info+booking (hunt 04:53): a fresh booking
          // turn must not swallow the info half ("cleaning ki
          // price … aur appointment kaise book hota hai?") — the
          // booking intercept runs before the brain, so run the
          // compound completion over this reply here.
          if (!existingDraft && !turn.cancelled) {
            let kbText = '';
            try { kbText = ((kb as KnowledgeBaseProvider).getBusinessKnowledge?.(tenantId!) || '').slice(0, 60000); } catch { /* decline-by-name still applies */ }
            reply = bookingReplyWithInfoHalf(normalizedText, reply, kbText);
          }
          // Slot inventory (fast-track 2026-12-30): a completed
          // request for a full slot is never stored as requested —
          // the visitor is offered real same-day alternatives
          // in-chat instead of a promise the business cannot keep.
          if (turn.complete && leadOptions?.leadRepo && turn.draft.kind && turn.draft.date && turn.draft.time) {
            try {
              const page = asyncDb
                ? await leadOptions.leadRepo.findByTenantAsync(asyncDb, tenantId!, 1, 200)
                : leadOptions.leadRepo.findByTenant(tenantId!, 1, 200);
              const existing = requestsFromLeads(page.leads as any).filter((r: any) =>
                !(r.contact && r.contact === turn.draft.contact && r.kind === turn.draft.kind
                  && r.date === turn.draft.date && r.time === turn.draft.time));
              const verdict = checkSlot(existing, turn.draft);
              if (!verdict.available) {
                const taken = turn.draft.time;
                turn.complete = false;
                turn.draft.status = 'collecting';
                turn.draft.requestedAt = undefined;
                turn.draft.time = undefined;
                turn.draft.awaiting = 'time';
                turn.suggestedOptions = verdict.alternatives;
                reply = verdict.alternatives.length
                  ? `Sorry, ${taken} on ${turn.draft.date} is already fully booked. These times that day are still open: ${verdict.alternatives.join(', ')}. Which one suits you?`
                  : `Sorry, ${taken} on ${turn.draft.date} is already fully booked and no other times are open that day. What other date suits you?`;
                if (!verdict.alternatives.length) { turn.draft.date = undefined; turn.draft.awaiting = 'date'; }
              }
            } catch { /* slot check best-effort: owner confirm still gates */ }
          }
          let savedLead: Lead | null = null;
          let duplicateRequest = false;
          const draft = turn.draft;
          // Persist once we hold a name/contact; a completed request
          // must be stored before we tell the visitor it was sent.
          if (!turn.cancelled && (draft.name || draft.contact)) {
            try {
              // Prior by session ONLY. The draft email is unverified
              // visitor input: seeding bookingRequests/CRM/duplicate
              // state from an email-matched lead would copy another
              // customer's booking history into this session's lead
              // (and the repo no longer merges by email — see
              // LeadRepository.upsertBySession).
              const prior = await pbFindLead(tenantId!, convSessionId);
              const priorRequests: any[] = Array.isArray((prior?.metadata as any)?.bookingRequests)
                ? (prior!.metadata as any).bookingRequests : [];
              // Double-submit / re-booking the identical slot minutes
              // later appended a second request and re-notified the
              // team. Same kind+slot+contact+service still open and
              // requested within 15 minutes is the same request.
              const duplicateOf = turn.complete ? priorRequests.find((r: any) =>
                r && r.id !== draft.id && r.kind === draft.kind && r.date === draft.date
                && r.time === draft.time && r.contact === draft.contact
                && (r.service || '') === (draft.service || '')
                && (r.status === 'requested' || r.status === 'confirmed')
                && Date.now() - new Date(r.requestedAt || 0).getTime() < 15 * 60 * 1000) : undefined;
              duplicateRequest = Boolean(duplicateOf);
              const bookingRequests = turn.complete && !duplicateRequest
                && !priorRequests.some((r: any) => r?.id === draft.id)
                ? [...priorRequests, draft] : priorRequests;
              // Drift-style round-robin routing: a completed request
              // is assigned to the least-loaded eligible team member
              // (owner/admin/support_agent). A lead that already has
              // a CRM owner keeps that owner. Assignment rides on the
              // draft + lead metadata/CRM so the dashboard shows who
              // owns the follow-up; no calendar availability is claimed.
              let assignedTo: { userId: string; name: string; role: string; email?: string } | null = null;
              if (turn.complete && !duplicateRequest && leadOptions?.featureDb) {
                try {
                  const priorCrm = crmOf({ metadata: (prior?.metadata as any) || {}, qualificationStatus: 'unqualified' } as Lead);
                  if (priorCrm.assignedToUserId) {
                    const member = loadEligibleAssignees(leadOptions.featureDb, tenantId!)
                      .find((m) => m.userId === priorCrm.assignedToUserId);
                    assignedTo = member
                      ? { userId: member.userId, name: member.name, role: member.role, email: member.email }
                      : { userId: priorCrm.assignedToUserId, name: 'your team contact', role: 'support_agent', email: priorCrm.assignedToEmail || undefined };
                  } else {
                    const picked = assignRoundRobin(leadOptions.featureDb, tenantId!);
                    if (picked) assignedTo = { userId: picked.userId, name: picked.name, role: picked.role, email: picked.email };
                  }
                  if (assignedTo) {
                    draft.assignedTo = { userId: assignedTo.userId, name: assignedTo.name, role: assignedTo.role };
                  }
                } catch (err: any) {
                  createContextLogger(logger).error({ err, traceId }, 'Round-robin assignment failed');
                }
              }
              const metadata: Record<string, unknown> = { booking: duplicateOf || draft, bookingRequests, message: bookingSummary(draft), ...(turn.complete ? consentRecord('booking_request') : {}), ...(assignedTo ? { assignment: { userId: assignedTo.userId, name: assignedTo.name, role: assignedTo.role, method: 'round_robin', assignedAt: new Date().toISOString(), bookingId: draft.id } } : {}) };
              // CRM seeding on a completed (non-duplicate) request:
              // stage/tags/follow-up/activity, merge-only over any
              // team state already on the lead.
              if (turn.complete && !duplicateRequest) {
                const seeded = seedBookingCrm((prior?.metadata as any) || null, draft);
                if (assignedTo && !seeded.assignedToUserId) {
                  seeded.assignedToUserId = assignedTo.userId;
                  seeded.assignedToEmail = assignedTo.email || null;
                  seeded.activity = [...seeded.activity, {
                    type: 'assigned' as const, at: new Date().toISOString(), by: null,
                    detail: `Round-robin assigned to ${assignedTo.name} (${assignedTo.role})`,
                  }].slice(-50);
                }
                metadata.crm = seeded;
              }
              if (leadOptions?.leadService) {
                const result = await pbUpsertLeadViaService({
                  tenantId: tenantId!, sessionId: convSessionId, conversationId: conversation.id,
                  email: draft.email, phone: draft.phone, name: draft.name,
                  leadScore: turn.complete ? 90 : 75, buyingIntent: 'high',
                  source: 'chat', metadata,
                });
                savedLead = result?.lead || null;
              } else if (leadOptions?.leadRepo) {
                savedLead = (await pbUpsertLead({
                  tenantId: tenantId!, sessionId: convSessionId, conversationId: conversation.id,
                  email: draft.email, phone: draft.phone, name: draft.name,
                  qualificationStatus: 'sales_qualified', leadScore: turn.complete ? 90 : 75,
                  buyingIntent: 'high', source: 'chat', metadata,
                })).lead;
              }
            } catch (err: any) {
              createContextLogger(logger).error({ err, traceId }, 'Booking lead persistence failed');
            }
          }
          if (turn.complete && !savedLead) {
            // Never claim a request was sent when it was not stored.
            draft.status = 'collecting';
            draft.requestedAt = undefined;
            reply = "I have all the details, but I could not save the request just now, so nothing has been sent yet. Please send 'retry' in a moment and I will try again.";
          }
          if (turn.cancelled && leadOptions?.leadRepo) {
            // Tombstone: without this the persisted collecting draft on
            // the lead restores on the next message and cancel undoes
            // itself.
            try {
              const prior = await pbFindLead(tenantId!, convSessionId);
              if (prior) {
                await pbUpsertLead({
                  tenantId: tenantId!, sessionId: convSessionId, conversationId: conversation.id,
                  metadata: { ...((prior.metadata as any) || {}), booking: { ...draft, status: 'cancelled' } },
                } as any);
              }
            } catch { /* in-memory draft already cleared below */ }
          }
          setBookingDraft(tenantId!, convSessionId, turn.cancelled || (turn.complete && savedLead) ? null : draft);

          if (turn.complete && savedLead && duplicateRequest) {
            reply = `That ${draft.kind || 'booking'} request for ${draft.date} at ${draft.time} is already with the team — no need to send it again. ` +
              `It is still a request, not a confirmed booking yet; the team will contact you at ${draft.contact} to confirm or suggest another time.`;
          }
          if (turn.complete && savedLead && !duplicateRequest && draft.assignedTo) {
            reply += ` I've assigned this to ${draft.assignedTo.name}, who will follow up to confirm.`;
          }
          if (turn.complete && savedLead && !duplicateRequest) {
            try {
              const payload = { ...savedLead, booking: draft };
              if (leadOptions?.webhookRepo && leadOptions?.webhookDeliveryRepo) {
                dispatchLeadWebhookTurn(tenantId!, 'lead.captured', payload as any);
                dispatchLeadWebhookTurn(tenantId!, 'booking.requested', payload as any);
              }
              if (leadOptions?.notifyLeadCaptured) {
                leadOptions.notifyLeadCaptured(savedLead, { message: bookingSummary(draft) });
              } else if (leadOptions?.getNotificationConfig) {
                dispatchLeadNotifications(leadOptions.getNotificationConfig(tenantId!), savedLead);
              }
            } catch (err: any) {
              createContextLogger(logger).error({ err, traceId }, 'Booking lead notification failed');
            }
          }

          if (!persistenceDegraded) {
            try {
              await pbCreateMessage({
                conversationId: conversation.id, tenantId: tenantId!, role: 'assistant',
                content: reply, sequenceNumber: conversation.messageCount + 2,
              });
              await pbIncrementMessageCount(conversation.id, 2, tenantId);
            } catch { /* answer still returned */ }
          }
          try { await pbIncrementUsageMessages(tenantId!, period); } catch { /* non-critical */ }

          const bookingPayload = {
            response: reply,
            sessionId: convSessionId,
            conversationId: conversation.id,
            strategy: 'booking_request',
            mood: 'neutral',
            trustScore: 0,
            buyingIntentScore: turn.complete ? 90 : 75,
            stage: 'booking',
            composition: {},
            policy: {},
            latencyMs: Date.now() - startTime,
            quickReplies: turn.suggestedOptions,
            uiState: { state: 'booking', awaiting: draft.awaiting || null },
            // Per-vertical CTA/card labels: a clinic turn never
            // carries a SaaS demo CTA and vice versa. No link —
            // the request is collected in-chat, not navigated to.
            cta: !turn.cancelled && bookingCtaLabel(draft.kind)
              ? { primaryCTA: draft.kind, label: bookingCtaLabel(draft.kind), link: '' }
              : null,
            suggestedOptions: turn.suggestedOptions,
            productCards: [],
            booking: {
              id: draft.id, kind: draft.kind || null,
              label: bookingCardLabel(draft.kind),
              ctaLabel: turn.cancelled ? null : bookingCtaLabel(draft.kind),
              status: turn.cancelled ? 'cancelled' : draft.status,
              awaiting: draft.awaiting || null,
              name: draft.name || null, contact: draft.contact || null,
              date: draft.date || null, time: draft.time || null,
              service: draft.service || null, partySize: draft.partySize || null,
              timezone: draft.timezone || null,
              qualification: draft.qualification || null,
              assignedTo: draft.assignedTo
                ? { userId: draft.assignedTo.userId, name: draft.assignedTo.name, role: draft.assignedTo.role }
                : null,
            },
          };
          if (stream && !String(req.headers.accept || '').includes('application/json')) {
            res.setHeader('Content-Type', 'text/event-stream');
            res.setHeader('Cache-Control', 'no-cache');
            res.setHeader('Connection', 'keep-alive');
            res.setHeader('X-Accel-Buffering', 'no');
            res.flushHeaders?.();
            writeSseEvent(res, { type: 'token', content: reply });
            writeSseEvent(res, { type: 'ui_state', ...bookingPayload });
            writeSseEvent(res, { type: 'complete', fullContent: reply, turnId: convSessionId, suggestedOptions: turn.suggestedOptions, booking: bookingPayload.booking });
            writeSseEvent(res, { type: 'done', finishReason: 'stop' });
            return res.end();
          }
          return res.json(bookingPayload);
        }
      }

      // ─── Synced database-record answers ──────────────────────
      // Tenants may connect an external database (see
      // routes/data-sources.ts); allowlisted rows are synced locally.
      // Record-lookup questions ("do you have X in stock", "price of
      // Y", order/status lookups) are answered deterministically from
      // those tenant-scoped synced records before the answer pipeline.
      // Any failure, no records, or no confident answer falls through
      // to the normal pipeline — this block never 502s a visitor turn.
      if (leadOptions?.dataSourceStore) {
        try {
          const detected: any = detectDbQuestion(normalizedText);
          const isDbQuestion = detected === true
            || (detected && typeof detected === 'object'
              && detected.isDbQuestion !== false && detected.detected !== false);
          if (isDbQuestion) {
            // Lat1953: price/stock asks are core sales questions and
            // this LIMIT-500 read ran uncached on the sync bridge
            // for every one of them — tenants with no synced
            // records included. Pool twin when wired; exact sync
            // call otherwise.
            const store: any = leadOptions.dataSourceStore;
            const listed: any = asyncDb && typeof store.listSyncedRecordsAsync === 'function'
              ? await preBrain('synced records', () => store.listSyncedRecordsAsync(asyncDb, tenantId!, 500))
              : await preBrain('synced records', () => store.listSyncedRecords(tenantId!, 500));
            const records: any[] = (Array.isArray(listed) ? listed : (listed?.records ?? []))
              .filter((r: any) => {
                const owner = r?.tenantId ?? r?.tenant_id;
                return !owner || owner === tenantId;
              });
            if (records.length) {
              const answered: any = await preBrain('synced-record answer', () => answerFromSyncedRecords(records, normalizedText, { tenantId: tenantId! }));
              const rawReply = typeof answered === 'string'
                ? answered
                : (answered?.response ?? answered?.answer ?? answered?.text);
              const reply = typeof rawReply === 'string' && !guardModelOutput(rawReply).blocked
                ? rawReply
                : null;
              if (typeof reply === 'string' && reply.trim()) {
                const suggestedOptions: string[] = Array.isArray(answered?.suggestedOptions)
                  ? answered.suggestedOptions
                  : Array.isArray(answered?.quickReplies)
                    ? answered.quickReplies
                    : ['Check another item', 'Shipping & delivery', 'Talk to the team'];

                if (!persistenceDegraded) {
                  try {
                    await pbCreateMessage({
                      conversationId: conversation.id, tenantId: tenantId!, role: 'assistant',
                      content: reply, sequenceNumber: conversation.messageCount + 2,
                    });
                    await pbIncrementMessageCount(conversation.id, 2, tenantId);
                  } catch { /* answer still returned */ }
                }
                try { await pbIncrementUsageMessages(tenantId!, period); } catch { /* non-critical */ }

                const dbPayload = {
                  response: reply,
                  sessionId: convSessionId,
                  conversationId: conversation.id,
                  strategy: 'db_record',
                  mood: 'neutral',
                  trustScore: 0,
                  buyingIntentScore: 0,
                  stage: 'discovery',
                  composition: {},
                  policy: {},
                  latencyMs: Date.now() - startTime,
                  quickReplies: suggestedOptions,
                  uiState: { state: 'idle' },
                  cta: null,
                  suggestedOptions,
                  productCards: Array.isArray(answered?.productCards) ? answered.productCards : [],
                };
                if (stream && !String(req.headers.accept || '').includes('application/json')) {
                  res.setHeader('Content-Type', 'text/event-stream');
                  res.setHeader('Cache-Control', 'no-cache');
                  res.setHeader('Connection', 'keep-alive');
                  res.setHeader('X-Accel-Buffering', 'no');
                  res.flushHeaders?.();
                  writeSseEvent(res, { type: 'token', content: reply });
                  writeSseEvent(res, { type: 'ui_state', ...dbPayload });
                  writeSseEvent(res, { type: 'complete', fullContent: reply, turnId: convSessionId, suggestedOptions });
                  writeSseEvent(res, { type: 'done', finishReason: 'stop' });
                  return res.end();
                }
                return res.json(dbPayload);
              }
            }
          }
        } catch (err: any) {
          // Fall through to the normal pipeline. Message only (never
          // the raw error object) in case it embeds record contents.
          createContextLogger(logger).error(
            { tenantId, traceId, error: String(err?.message || err).slice(0, 300) },
            'Synced-record answer failed — falling through to pipeline',
          );
        }
      }

      // Stream mode: flush SSE headers + a heartbeat comment BEFORE the
      // pipeline runs. Headers used to wait for the full answer, so
      // proxies/browsers held a blank pending response for the whole
      // turn (and past widget timeouts when DB ops blocked timers).
      const wantsSse = stream && !String(req.headers.accept || '').includes('application/json');
      if (wantsSse) {
        res.setHeader('Content-Type', 'text/event-stream');
        res.setHeader('Cache-Control', 'no-cache');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders?.();
        res.write(': connected\n\n');
        (res as any).flush?.();
        // Keep bytes flowing while the brain runs: a silent stream
        // under load can exceed a proxy idle timeout on the
        // Vercel -> Render chain and surface as a visitor reset/502.
        // Cleared automatically on finish/close (sse-heartbeat.ts).
        startSseHeartbeat(res);
      }

      const brainFn = async (input: any) => processConversationBrain(input);

      // Tenant CTA/business profile (widget config business_profile JSON): lets
      // e-commerce / clinic tenants replace SaaS "Book a demo / Free trial"
      // CTAs and quick replies with store-appropriate ones. Never fails the turn.
      let businessProfile: Record<string, unknown> | undefined;
      let systemPromptHint: string | undefined;
      if (widgetConfigRepo) {
        try {
          const wc = await pbWidgetConfig(widgetConfigRepo, tenantId!, asyncDb);
          businessProfile = wc?.businessProfile ? { ...wc.businessProfile } : {};
          // Inject companyName so the brain's no-knowledge prompt can greet by name
          if (wc?.companyName) {
            businessProfile!.companyName = wc.companyName;
          }
          if (wc?.allowedDomains?.length) {
            businessProfile!.domain = (businessProfile as any).domain || wc.allowedDomains[0];
          }
          // Extract greeting from widget config
          if (wc?.greeting) {
            businessProfile!.greeting = wc.greeting;
          }
          // Extract the system prompt hint set by the brand adapter after scanning
          if (typeof (businessProfile as any).systemPromptHint === 'string') {
            systemPromptHint = (businessProfile as any).systemPromptHint as string;
            if (isTurnTraceEnabled()) {
              turnTraceCtx.promptVersionHash = hashTraceVersion(systemPromptHint);
            }
          }
        } catch {
          businessProfile = undefined;
        }
      }

      // Propagate the scanned website knowledge hint into the brain's context.
      // The brain function reads businessProfile._systemPromptHint to prepend
      // website-derived knowledge to the system prompt.
      if (systemPromptHint && businessProfile) {
        (businessProfile as any)._systemPromptHint = systemPromptHint;
      }

      // Hard deadline: whatever hangs downstream (provider, retrieval,
      // lock), the visitor always gets a JSON answer instead of an
      // empty bubble. Lat2053: capped by the remaining whole-turn
      // budget, so time already spent pre-brain shrinks the pipeline
      // window instead of stacking on top of it; a turn budget
      // already spent never dispatches the pipeline at all.
      const remainingTurnMs = turnBudgetMs - (Date.now() - startTime);
      if (remainingTurnMs <= 0) {
        createContextLogger(logger).error(
          { traceId, elapsedMs: Date.now() - startTime },
          'Chat turn budget spent before pipeline — returning honest fallback',
        );
        return sendChatFallback(res, {
          sse: wantsSse,
          sessionId: convSessionId,
          conversationId: conversation.id,
          strategy: 'deadline_fallback',
          latencyMs: Date.now() - startTime,
          // freeze-dec30: budget died BEFORE the pipeline (auth/DB/
          // cache), not in the provider — label it so the ring
          // points at pre-brain latency, not the LLM.
          reason: 'turn-budget-spent',
          traceId,
          tenantId: tenantId!,
        });
      }
      const CHAT_DEADLINE_MS = Math.min(pipelineDeadlineMs, remainingTurnMs);
      const pipelineStartedAt = Date.now();
      turnTraceCtx.pipelineStartedAt = pipelineStartedAt;
      let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
      let pipelineError: unknown = null;
      const pipelineResult = await Promise.race([
        executePipeline({
        message: normalizedText,
        sessionId: convSessionId,
        tenantId: tenantId!,
        brainFunction: brainFn,
        knowledgeBaseProvider: kb,
        businessProfile,
        // Explicit tenant currency (tenants.currency) attached by
        // requireTenant's already-loaded row — no extra query. Null
        // = brain falls back to KB detection (slice A dec30).
        tenantCurrency: (req as any).tenant?.currency ?? null,
        // Defense-in-depth: if an agent took over between the route-level
        // guard above and pipeline execution, the pipeline skips the LLM.
        isHumanTookOver: !aiManaged,
        // NOTE: lead notifications are dispatched ONLY here in captureLeadFromTurn
        // (dispatchLeadNotifications / notifyLeadCaptured) — gated on isNew /
        // qualificationChanged and honoring notifyThreshold. Do NOT plumb the
        // tenant config into the pipeline's maybeTrigger, or leads get alerted
        // twice and the sales_qualified_only threshold is bypassed.
        policy: {
          qualification: DEFAULT_TENANT_POLICY.qualification,
          cta: DEFAULT_TENANT_POLICY.cta,
          smallTalk: DEFAULT_TENANT_POLICY.smallTalk,
          trustBuilding: DEFAULT_TENANT_POLICY.trustBuilding,
        },
        }),
        new Promise<never>((_, reject) => {
          deadlineTimer = setTimeout(
            () => reject(new Error(`chat deadline ${CHAT_DEADLINE_MS}ms exceeded`)),
            CHAT_DEADLINE_MS,
          );
        }),
      ]).catch((err: any) => {
        // Any orchestrator/LLM/DB throw or deadline expiry: log the real
        // error server-side, answer the visitor with the 200 fallback.
        // Slice B: keep the error for reason classification below —
        // only the coarse client code leaves the server.
        pipelineError = err;
        createContextLogger(logger).error({ err, traceId }, 'Chat pipeline failed — returning honest fallback');
        return null;
      }).finally(() => {
        if (deadlineTimer) clearTimeout(deadlineTimer);
      });

      // Empty/blank/non-string answer is a failure too — never ship an
      // empty bubble to the widget.
      const pipelineAnswer = (pipelineResult as any)?.response;
      if (!pipelineResult || typeof pipelineAnswer !== 'string' || !pipelineAnswer.trim()) {
        if (pipelineResult) {
          createContextLogger(logger).error(
            { traceId, answerType: typeof pipelineAnswer },
            'Chat pipeline returned empty answer — returning honest fallback',
          );
        }
        return sendChatFallback(res, {
          sse: wantsSse,
          sessionId: convSessionId,
          conversationId: conversation.id,
          strategy: 'deadline_fallback',
          latencyMs: Date.now() - startTime,
          reason: pipelineError ? classifyUnavailable(pipelineError) : 'empty-answer',
          traceId,
          tenantId: tenantId!,
        });
      }

      const routeGuard = guardModelOutput(pipelineAnswer);
      if (routeGuard.blocked) {
        createContextLogger(logger).warn(
          { traceId, reason: routeGuard.reason },
          'Route output guard blocked pipeline reply',
        );
        (pipelineResult as any).response = routeGuard.text;
        (pipelineResult as any).suggestedOptions = [];
        (pipelineResult as any).quickReplies = [];
        (pipelineResult as any).productCards = [];
        (pipelineResult as any).citations = [];
        (pipelineResult as any).cta = null;
      }

      // Slice B bundle prove-or-suppress (#5) + fact-change (#6) on
      // the live answer path: a quoted price is one bundle with the
      // VAT treatment / sale date / condition it asserts. Any part
      // unproven in this tenant's own knowledge — or suppressed by
      // a pending scan/upload fact change — suppresses the whole
      // quote instead of shipping a partial total. Only gates when
      // the tenant KB text is available to prove against; a KB read
      // failure never fails the turn. Tenants that must always
      // state VAT opt in via businessProfile.requireVatBundle.
      try {
        const kbText = ((kb as KnowledgeBaseProvider).getBusinessKnowledge?.(tenantId!) || '').slice(0, 60_000);
        if (kbText && isTurnTraceEnabled()) {
          turnTraceCtx.kbVersionHash = hashTraceVersion(kbText);
        }
        if (kbText) {
          const bundle = guardBundleAnswer({
            answer: String((pipelineResult as any).response || ''),
            question: normalizedText,
            kb: kbText,
            requireVat: (businessProfile as any)?.requireVatBundle === true,
            suppressedFacts: suppressedFactKeys(tenantId!),
          });
          if (!bundle.ok) {
            createContextLogger(logger).warn(
              { event: 'bundle_suppressed', missing: bundle.missing, traceId, tenantId },
              'Bundle prove-or-suppress: unproven quote suppressed',
            );
            (pipelineResult as any).response = bundle.message;
            (pipelineResult as any).suggestedOptions = [];
            (pipelineResult as any).quickReplies = [];
            (pipelineResult as any).productCards = [];
            (pipelineResult as any).citations = [];
            (pipelineResult as any).cta = null;
          }
        }
      } catch { /* bundle gate is best-effort, never fails the turn */ }

      // Catalogue/quote live gate (fasttrack dec30): typed rows
      // are the price truth; the legacy pipeline answer stands
      // unless it states a missing/wrong/single total for a
      // quotable product or money for a conflicted one.
      // Fail-open: any catalogue error sends the legacy answer.
      if (leadOptions?.catalogueRows) {
        try {
          const rows = await leadOptions.catalogueRows(tenantId!);
          const decision = decideCatalogueLiveAnswer({
            message: normalizedText,
            legacyAnswer: String((pipelineResult as any).response || ''),
            tenantId: tenantId!,
            rows,
            log: (record) => createContextLogger(logger).info(
              { ...record, traceId, tenantId }, 'Catalogue quote gate'),
          });
          if (decision.applied) {
            (pipelineResult as any).response = decision.answer;
            if (decision.outcomeKind === 'clarify') {
              (pipelineResult as any).suggestedOptions = [];
              (pipelineResult as any).quickReplies = [];
              (pipelineResult as any).productCards = [];
              (pipelineResult as any).cta = null;
            }
          }
        } catch { /* catalogue gate is best-effort, never fails the turn */ }
      }

      // Typed-plan shadow/canary (spec §3/§5.6, canary jan2).
      // Mode resolves tenant override (migration 031) > env >
      // default(off). Shadow and env-live measure fire-and-forget
      // beside legacy exactly as before (env live can NEVER
      // serve). ONLY a tenant override of 'live' runs the typed
      // path on the response path, bounded, before the final
      // answer is sent: a verified grounded typed reply (clarify
      // included) replaces legacy text/cards/options whole; any
      // typed error/timeout/handoff leaves legacy byte-identical.
      // Shadow diff logging is retained on canary turns too.
      // Kill switch: override back to shadow/off, next turn.
      if (leadOptions?.typedRecords) {
        const typedTenantId = tenantId!;
        const typedMessage = normalizedText;
        const typedLegacy = String((pipelineResult as any).response || '');
        // The override decides serving, so it is read on-path —
        // but bounded: a slow/failed lookup reads as "no
        // override" (env mode, never serve), never stalls a turn.
        let tenantOverride: string | null = null;
        if (leadOptions.typedPlanModeOverride) {
          let overrideTimer: ReturnType<typeof setTimeout> | undefined;
          try {
            tenantOverride = await Promise.race([
              Promise.resolve()
                .then(() => leadOptions.typedPlanModeOverride!(typedTenantId)),
              new Promise<null>((resolve) => {
                overrideTimer = setTimeout(() => resolve(null), 300);
              }),
            ]);
          } catch { tenantOverride = null; }
          finally { if (overrideTimer) clearTimeout(overrideTimer); }
        }
        if (resolveTypedPlanMode({ tenantOverride }) !== 'off') {
          // Capability/KB read stays off the response path for
          // shadow turns (as before); only tenant-live pays it
          // in-turn, where the typed answer may be served.
          const typedInput = () => {
            const kbText = ((kb as KnowledgeBaseProvider)
              .getBusinessKnowledge?.(typedTenantId) || '').slice(0, 60_000);
            return {
              message: typedMessage,
              legacyAnswer: typedLegacy,
              tenantId: typedTenantId,
              capability: capabilityConfigFromProfile(
                resolveCapabilityProfile(businessProfile, kbText)),
              tenantOverride,
              records: () => leadOptions.typedRecords!(typedTenantId),
            };
          };
          const tenantLive = typeof tenantOverride === 'string'
            && tenantOverride.trim().toLowerCase() === 'live';
          const remainingMs = turnBudgetMs - (Date.now() - startTime);
          if (tenantLive && remainingMs > 100) {
            try {
              const canary = await runTypedCanaryTurn({
                ...typedInput(),
                timeoutMs: Math.min(TYPED_CANARY_TIMEOUT_MS, remainingMs),
                log: (record) => createContextLogger(logger).info(
                  { ...record, traceId }, 'Typed plan canary'),
              });
              if (canary.served && canary.answer) {
                (pipelineResult as any).response = canary.answer.text;
                (pipelineResult as any).productCards =
                  canary.answer.productCards;
                (pipelineResult as any).suggestedOptions =
                  canary.answer.suggestedOptions;
                (pipelineResult as any).quickReplies = [];
                (pipelineResult as any).citations = [];
                (pipelineResult as any).uiState =
                  { buttons: [], suggestedActions: [] };
                const firstCta = canary.answer.ctas[0];
                (pipelineResult as any).cta =
                  !canary.answer.productCards.length && firstCta
                    ? {
                        primaryCTA: firstCta.kind,
                        label: firstCta.label,
                        link: firstCta.url,
                      }
                    : null;
              }
            } catch { /* canary never fails the turn; legacy stands */ }
          } else {
            // Shadow / env-live / no turn budget left: measure
            // beside legacy, send legacy unchanged.
            void Promise.resolve()
              .then(() => runTypedShadowTurn({
                ...typedInput(),
                log: (record) => createContextLogger(logger).info(
                  { ...record, traceId }, 'Typed plan shadow'),
              }))
              .catch(() => { /* shadow never fails the turn */ });
          }
        }
      }

      const {
        response: finalResponse,
        strategy,
        mood,
        trustScore,
        buyingIntentScore,
        stage,
        composition,
        policy,
        latencyMs,
        quickReplies,
        uiState,
        cta,
        suggestedOptions,
        leadCapture,
        productCards,
        citations,
        orderContext,
      } = pipelineResult as any;

      // Post-response persistence runs after the visitor's answer is
      // on its way: ~5 sync DB ops used to block every reply.
      setImmediate(async () => {
       // Post-response bookkeeping must NEVER crash the process: an
       // uncaught throw here hits the uncaughtException shutdown in
       // index.ts and the next visitor gets a Render 502 page.
       try {
        await captureLeadFromTurn({
          tenantId: tenantId!,
          sessionId: convSessionId,
          conversationId: conversation.id,
          message: normalizedText,
          leadCapture,
          buyingIntentScore,
          orderContext,
        });

        // ─── Knowledge Gap Recording ────────────────────────────────
        // When the brain degraded to heuristic templates (LLM unavailable,
        // failed, or returned unparseable output), the visitor's question is a
        // candidate knowledge-base gap. Persist it so tenants can review and
        // add answers from the dashboard. Never fails the chat turn.
        if (pipelineResult.isFallback && unansweredRepo) {
          try {
            const gap = {
              tenantId: tenantId!,
              conversationId: conversation.id,
              question: normalizedText.slice(0, 500),
              confidence: 0.15,
              retrievalStatus: 'unanswered',
            };
            if (asyncDb) await unansweredRepo.captureAsync(asyncDb, gap);
            else unansweredRepo.capture(gap);
          } catch (err: any) {
            createContextLogger(logger).error({ err }, 'Failed to record unanswered question');
          }
        }

        // P0 Phase 1 knowledge-quality recording: fire-and-forget in
        // this post-response block, never awaited, failures only logged.
        // Flag BURFLOW_KNOWLEDGE_QUALITY defaults OFF (and no async pool
        // = also off): then this is a synchronous no-op with zero DB
        // work and the turn is exactly as before — proven in
        // team8-p0-phase1-wiring.test.ts. Fallback turns are quality-
        // flagged but never captured as gaps, so this never duplicates
        // the fallback capture above; decline turns become owner-fixable
        // gaps clustered by per-vertical topic (business_type wins over
        // a stale businessType alias, same rule as the booking flow).
        try {
          recordTurnQualityFireAndForget(
            {
              asyncDb,
              onError: (err) =>
                createContextLogger(logger).error({ err }, 'Knowledge-quality recording failed — answer already returned'),
            },
            {
              tenantId: tenantId!,
              conversationId: conversation.id,
              question: normalizedText,
              responseText: finalResponse,
              isFallback: pipelineResult.isFallback === true,
              businessType:
                (typeof (businessProfile as any)?.business_type === 'string' && (businessProfile as any).business_type)
                || (typeof (businessProfile as any)?.businessType === 'string' && (businessProfile as any).businessType)
                || undefined,
            },
          );
        } catch (err: any) {
          createContextLogger(logger).error({ err }, 'Knowledge-quality recording failed — answer already returned');
        }

        // (stale-turn takeover check stays pre-response; deferred writes only persist)

        if (!persistenceDegraded) {
          try {
            await createMessage({
              conversationId: conversation.id,
              tenantId: tenantId!,
              role: 'assistant',
              content: finalResponse,
              sequenceNumber: conversation.messageCount + 2,
            });
            await incrementMessageCount(conversation.id, 2, tenantId);
          } catch (err: any) {
            createContextLogger(logger).error({ err }, 'Assistant message persistence failed — answer still returned');
            // Ops 1753: deferred store failed after the answer — the
            // owner never sees this reply; count it where a monitor
            // can see it (checks.chat), not only in this log line.
            recordChatPersistenceDegraded();
          }
        }

        // C6: Per-message cost tracking — estimate from response length
        // Rough: ~4 chars per token, GPT-4 class ~$0.03/1K input + $0.06/1K output
        const estimatedTokens = Math.ceil((normalizedText.length + finalResponse.length) / 4);
        const estimatedCost = estimatedTokens * 0.00004; // ~$0.04 per 1K tokens avg
        try {
          if (asyncDb) {
            await usageRepo.incrementUsageAsync(asyncDb, tenantId!, period, { messages: 1, tokens: estimatedTokens, costUsd: estimatedCost });
          } else if ((usageRepo as any).incrementUsage) {
            usageRepo.incrementUsage(tenantId!, period, { messages: 1, tokens: estimatedTokens, costUsd: estimatedCost });
          } else {
            usageRepo.incrementMessages(tenantId!, period);
            usageRepo.incrementTokens(tenantId!, period, estimatedTokens);
            usageRepo.incrementCost(tenantId!, period, estimatedCost);
          }
        } catch {} // non-critical — never fail the chat turn
       } catch (err: any) {
        createContextLogger(logger).error({ err, traceId }, 'Post-response chat bookkeeping failed — answer already returned');
       }
      });

      console.log(`[TRACE:${traceId}] Pipeline strategy=${strategy} mood=${mood} trust=${trustScore} buying=${buyingIntentScore} stage=${stage}`);

      (logger as any).info({ event: 'chat_message', tenantId, conversationId: conversation.id, latencyMs, prePipelineMs: pipelineStartedAt - startTime, pipelineMs: Math.max(0, latencyMs - (pipelineStartedAt - startTime)), strategy, mood, trustScore }, 'Chat message processed');
      // Ops 1553: same turn, monitor-visible outcome (checks.chat).
      // Visitor-truth latency (request start), not pipeline-only.
      recordChatTurn(pipelineResult.isFallback ? 'fallback' : 'answered', Date.now() - startTime);
      // Platform-dec30 (14): split the same turn into pre-brain vs
      // brain for checks.chatStages — counts/latencies only.
      recordStageTiming('pre_brain', pipelineStartedAt - startTime);
      recordStageTiming('brain', Math.max(0, latencyMs - (pipelineStartedAt - startTime)));
      recordStageTiming('total', Date.now() - startTime);

      if (stream) {
        const acceptHeader = String(req.headers.accept || '');
        if (acceptHeader.includes('application/json')) {
          return res.json({
            response: finalResponse,
            sessionId: convSessionId,
            conversationId: conversation.id,
            strategy,
            mood,
            trustScore,
            buyingIntentScore,
            stage,
            composition,
            policy,
            latencyMs,
            quickReplies,
            uiState,
            cta,
            suggestedOptions,
            productCards,
            citations,
          });
        }

        if (!res.headersSent) {
          res.setHeader('Content-Type', 'text/event-stream');
          res.setHeader('Cache-Control', 'no-cache');
          res.setHeader('Connection', 'keep-alive');
          res.setHeader('X-Accel-Buffering', 'no');
          res.flushHeaders?.();
        }

        try {
          for (const chunk of chunkText(finalResponse)) {
            writeSseEvent(res, { type: 'token', content: chunk });
          }
          writeSseEvent(res, { type: 'ui_state', composition, policy, quickReplies, uiState, cta, suggestedOptions, productCards, citations });
          writeSseEvent(res, { type: 'complete', fullContent: finalResponse, turnId: convSessionId, suggestedOptions, quickReplies, uiState, productCards, citations });
          writeSseEvent(res, { type: 'done', finishReason: 'stop' });
          (res as any).__emitTurnTrace?.({
            response: finalResponse, strategy,
            isFallback: pipelineResult.isFallback === true, productCards,
          });
        } catch (writeErr: any) {
          if (writeErr.code !== 'ERR_STREAM_WRITE_AFTER_END' && writeErr.name !== 'AbortError') {
            createContextLogger(logger).warn({ err: writeErr }, 'SSE write failed (client likely disconnected)');
          }
          try {
            writeSseEvent(res, { type: 'error', error: 'Stream write failed', traceId });
          } catch {}
        }
        return res.end();
      }

      return res.json({
        response: finalResponse,
        sessionId: convSessionId,
        conversationId: conversation.id,
        strategy,
        mood,
        trustScore,
        buyingIntentScore,
        stage,
        composition,
        policy,
        latencyMs,
        quickReplies,
        uiState,
        cta,
        suggestedOptions,
        productCards,
        citations,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err, traceId }, 'Chat failed');
      // Malformed payload is a client error, not a visitor question.
      if (err instanceof PayloadValidationError && !res.headersSent) {
        return res.status(400).json({ error: err.message, code: err.code, traceId });
      }
      // Everything else (upstream LLM, DB, unexpected throw): the widget
      // must never surface a 502/500 or empty bubble for a visitor
      // question — honest 200 fallback, real error logged above.
      try {
        return sendChatFallback(res, {
          sse: wantsSseEarly || res.headersSent,
          sessionId: fallbackSessionId,
          conversationId: fallbackConversationId,
          strategy: 'error_fallback',
          latencyMs: Date.now() - startTime,
          reason: classifyUnavailable(err),
          traceId,
          tenantId: req.tenantId,
        });
      } catch {
        try { return res.end(); } catch { return res; }
      }
    }
  };

  // GET /history — poll for new operator-sent messages during a human takeover.
  // Only agent-sent messages are returned; AI responses arrive synchronously
  // through the POST /stream SSE channel, so nothing is duplicated client-side.
  // `after` is the highest sequence number the client has already rendered.
  router.get('/history', chatHistoryLimiter, chatHistoryTenantLimiter, async (req: Request, res: Response) => {
    const sessionId = sessionIdFromRequest(req);
    if (!sessionId) {
      return res.status(400).json({ error: 'sessionId is required' });
    }
    if (!isValidSessionId(sessionId)) {
      return res.status(400).json({ error: 'sessionId is invalid' });
    }
    const after = Math.max(parseInt(String(req.query.after || '0'), 10) || 0, 0);

    let operatorMessages: any[] = [];
    try {
      operatorMessages = (asyncDb
        ? await messageRepo.listOperatorAfterAsync(asyncDb, req.tenantId!, sessionId, after, 50)
        : messageRepo.listOperatorAfter(req.tenantId!, sessionId, after, 50))
        .map(m => ({
          id: m.id,
          conversationId: m.conversationId,
          role: m.role,
          content: m.content,
          sequenceNumber: m.sequenceNumber,
          sender: m.sender,
          createdAt: m.createdAt,
        }));
    } catch (err: any) {
      // Poll endpoint: DB stall returns empty, never 500 — next tick retries.
      createContextLogger(logger).error({ err }, 'History poll unavailable — returning empty');
      return res.json({ messages: [], total: 0 });
    }
    return res.json({ messages: operatorMessages, total: operatorMessages.length });
  });

  // GET /events — live SSE feed of takeover events (TAKEOVER_STARTED,
  // OPERATOR_MESSAGE, TAKEOVER_ENDED) for this visitor session. The widget
  // subscribes once and renders operator messages / banners instantly instead
  // of waiting for the next poll tick.
  router.get('/events', async (req: Request, res: Response) => {
    const sessionId = sessionIdFromRequest(req);
    if (!sessionId) {
      return res.status(400).json({ error: 'sessionId is required' });
    }
    if (!isValidSessionId(sessionId)) {
      return res.status(400).json({ error: 'sessionId is invalid' });
    }
    const tenantId = req.tenantId!;

    const releaseStream = acquireEventStream(req.ip || 'unknown', tenantId);
    if (!releaseStream) {
      return sendEventStreamLimitExceeded(res, 'Too many live event streams. Please retry shortly.');
    }

    const closeStream = openSessionEventStream(res, tenantId, sessionId);
    const close = () => { releaseStream(); closeStream(); };
    req.on('close', close);
    res.on('close', close);

    // If the session is already under human control when the visitor
    // subscribes, push the current state immediately. Lat1953: with
    // the pool wired, one pool read answers both state and agent —
    // getSessionState() was a sync-bridge findBySession on every
    // SSE subscribe (and an uncaught throw there 500'd the stream).
    if (asyncDb) {
      try {
        const conversation = await findConversationBySession(tenantId, sessionId);
        if (conversation?.sessionState === 'human_takeover' && !res.writableEnded) {
          writeSseEvent(res, {
            type: 'TAKEOVER_STARTED',
            sessionId,
            conversationId: conversation.id,
            payload: { agentId: conversation.assignedAgentId },
          });
        }
      } catch (err: any) {
        // Stream stays open; the next takeover event still arrives live.
        createContextLogger(logger).error({ err }, 'Takeover state lookup failed — stream left open');
      }
      return;
    }
    const state = handoff ? handoff.getSessionState(tenantId, sessionId) : 'ai_managed';
    if (state === 'human_takeover') {
      try {
        const conversation = await findConversationBySession(tenantId, sessionId);
        if (conversation && !res.writableEnded) {
          writeSseEvent(res, {
            type: 'TAKEOVER_STARTED',
            sessionId,
            conversationId: conversation.id,
            payload: { agentId: conversation.assignedAgentId },
          });
        }
      } catch (err: any) {
        // Stream stays open; the next takeover event still arrives live.
        createContextLogger(logger).error({ err }, 'Takeover state lookup failed — stream left open');
      }
    }
  });

  router.post('/', requireJsonObject, chatClientLimiter, chatTenantLimiter, (req: Request, res: Response) => handleChatRequest(req, res, false));
  router.post('/stream', requireJsonObject, chatClientLimiter, chatTenantLimiter, (req: Request, res: Response) => handleChatRequest(req, res, true));

  return router;
}
