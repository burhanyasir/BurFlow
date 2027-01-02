import express, { Request, Response, NextFunction } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import { join } from 'path';
import {
  createPrimaryDatabase, assertSaaSMigrationsApplied, isPostgresDatabase,
  createAsyncDatabase, configureSqliteConnection, startWalCheckpointing,
  type WalCheckpointHandle,
  type SqlDatabase, type AsyncSqlDatabase,
  UserRepository, TenantRepository, ApiKeyRepository,
  ConversationRepository, MessageRepository, UsageRepository,
  KnowledgeBaseRepository, KbDocumentRepository, OnboardingProgressRepository,
  WidgetConfigRepository, RefreshTokenRepository, AnalyticsRepository,
  generateId,
  SubscriptionRepository, InvoiceRepository, PaymentRepository,
  BillingEventRepository, PaddleCustomerRepository,
  UnansweredQuestionRepository, UnansweredQuestionClusterRepository,
  KnowledgeSuggestionRepository, CitationAnalyticsRepository,
  ConversationInsightsRepository,
  TeamMemberRepository, InvitationRepository, ActivityRepository,
  AuditLogRepository, EnhancedApiKeyRepository,
  WebhookRepository, WebhookDeliveryRepository,
  UptimeRepository, SecurityStatusRepository, IncidentRepository,
  ComplianceDocumentRepository, DpaRepository, SubprocessorRepository,
  TopicResponseTemplateRepository,
  HandoffRequestRepository,
  LeadRepository,
  LeadService,
  AnalyticsService,
  SessionHandoffService,
  WebsiteScanRepository, ScannedPageRepository, KbChunkRepository,
  WebsiteScannerService, BrandExtractor, getCatalogueRows, getCatalogueRowsAsync, getTypedRecords, getTypedRecordsAsync, syncCatalogueFromTexts, syncCatalogueFromTextsAsync, syncTypedRecordsFromTexts, syncTypedRecordsFromTextsAsync, ensureCatalogueSchema,
  readTypedPlanModeOverride, readTypedPlanModeOverrideAsync,
  MailerService,
  SignupEventRepository, effectivePlanId, getPlanConfig, isUnlimited,
} from '@conversation-engine/saas-core';
import { createLogger, createContextLogger, metrics } from '@conversation-engine/logger';
import { authMiddleware, publicChatAuth, serverToServerAuth, requireAllowedOrigin, guardPublicWidgetRoutes, isDemoSeedAllowed, isQuotaExemptDemoTenant } from './middleware/auth';
import { createRateLimit, isGlobalRateLimitExempt, loginIpEmailKey, loginEmailKey, hasEmailBody, signupGlobalRateLimit, loginGlobalRateLimit } from './middleware/rate-limit';
import { requireTenant, enforceTenantAccess } from './middleware/tenant';
import { staffOrAbove, agentCanAccess, adminOrOwner } from './middleware/roles';
import { requireVerifiedForPersistence } from './middleware/verified-persistence';
import type { PrehijackPurgeDeps } from './services/prehijack-purge';
import { createAuthRoutes } from './routes/auth';
import { createPasswordResetRoutes } from './routes/auth-password-reset';
import { createVerifyRoutes } from './routes/auth-verify';
import { createTenantRoutes } from './routes/tenants';
import { createAccountRoutes } from './routes/account';
import { createKbStatusRoutes } from './routes/kb-status';
import { createApiKeyRoutes } from './routes/api-keys';
import { createConversationRoutes } from './routes/conversations';
import { createUsageRoutes } from './routes/usage';
import { createKnowledgeBaseRoutes } from './routes/knowledge-base';
import { createKnowledgeRoutes } from './routes/knowledge';
import { createOnboardingRoutes } from './routes/onboarding';
import { createChatRoutes } from './routes/chat';
import { DbKnowledgeBaseProvider, clearTenantKnowledgeCache } from './orchestrator';
import { createWidgetRoutes } from './routes/widget';
import { createPublicRoutes } from './routes/public';
import { createBillingRoutes } from './routes/billing';
import { createAdminRoutes } from './routes/admin';
import { createOwnerAdminRoutes } from './routes/owner-admin';
import { createSubscriptionRequestRoutes } from './routes/subscription-requests';
import { createSupportRoutes } from './routes/support';
import { createOwnerAuthRoutes } from './routes/owner-auth';
import { createActivationRoutes } from './routes/admin-activation';
import { createTeamRoutes, createInvitationAcceptRoutes } from './routes/team';
import { createAuditRoutes } from './routes/audit';
import { createWebhookRoutes } from './routes/webhooks';
import { createWhopWebhookRoutes } from './routes/whop-webhooks';
import { createWhatsAppRoutes } from './routes/whatsapp';
import { WhatsAppClient } from '@conversation-engine/saas-core';
import { takeoverEvents } from './services/takeover-events';
import { createTrustRoutes } from './routes/trust';
import { createLeadRoutes } from './routes/leads';
import { createDataSourceRoutes } from './routes/data-sources';
import { DataSourceStore, encryptionKeyStatus } from './services/db-connector';
import { createWidgetHandoffHandler, widgetHandoffIpLimiter, widgetHandoffTenantLimiter } from './routes/widget-handoff';
import { createHardeningRoutes } from './routes/hardening';
import { validateUUID } from './middleware/validate';
import { errorHandler, requestContextMiddleware, createNotFoundHandler, redactSensitivePath, credentialedNoStore } from './middleware/structured-error';
import { createQuotaGuard } from './middleware/quota-guard';
import { createChatMountIpLimiter, createChatConcurrencyCap, createChatMountBudget, createWidgetBootstrapBudget } from './middleware/chat-load';
import { configureHttpServer, closeHttpServerGracefully, guardServerListenErrors } from './http-server';
import { setEmailProvider, getEmailService, isEmailConfigured, isCustomerDeliverableSender, isMalformedMailKey, isPlaceholderMailKey, resolveReplyTo } from './services/email';
import { startReminderScheduler, bookingReminderBacklog } from './services/reminder-dispatch';
import { ResendEmailProvider } from './services/resend-email';
import { createAnalyticsRoutes } from './routes/analytics';
import { createActionInboxRoutes } from './routes/action-inbox';
import { createCopilotAutopilotRoutes, startAutopilotScheduler } from './routes/copilot-autopilot';
import { createVisitorBehaviorIngestRoutes, visitorBehaviorIpLimiter, visitorBehaviorTenantLimiter } from './routes/visitor-behavior';
import { createOrderFeedRoutes } from './routes/order-feed';
import { createHealthRoutes } from './routes/health';
import { createSitemapRoutes } from './routes/sitemap';
import { createAgentChatRoutes } from './routes/agent-chat';
import { createInboxWorkflowRoutes } from './routes/inbox-workflows';
import { createWebsiteScannerRoutes, createRescanTriggerRoutes } from './routes/website-scanner';
import { createCatalogueRoutes } from './routes/catalogue';
import { createAgencyRoutes } from './routes/agency';
import { createLeadCapturedNotifier } from './services/lead-notifier';
import { assertStrongProductionSecret, parseTrustProxy, parseCorsOrigin, assertNoDangerousProductionFlags, requiresProductionHardening, parseStrictEnvInt, resolveMaxBodySize, resolveEmbeddingDimension, resolveEnvPath, resolveDatabasePath, OPTIONAL_WARN_ENV_VARS, isEnvValueConfigured } from './utils/env-config';
import { shutdownExitCodeFor } from './utils/shutdown-exit';
import { bestEffortShutdownSteps, closeAsyncStoreBounded } from './utils/shutdown-cleanup';
import { startRefreshTokenCleanup, type RefreshTokenCleanupHandle } from './utils/refresh-token-cleanup';
import { markBackgroundJob, markBackgroundJobBacklogProbe } from './utils/background-jobs';
import { countTenantKnowledgeChunks, enqueueReindexIfKnowledgeEmpty } from './utils/knowledge-chunks';
import { scheduleBootKnowledgeHealthCheck, type BootHealthCheckHandle } from './utils/boot-health-check';
import { embeddingProviderFromEnv, configuredEmbeddingApiKey, chosenEmbeddingKeyEnv, isPlaceholderEmbeddingKey, isMalformedEmbeddingKey } from './utils/knowledge-indexing';
import { KbJobQueue, KbIndexWorker, WebhookDeliveryWorker } from './workers';
import { knowledgeQualityEnabled } from './services/knowledge-quality/knowledge-quality-store';
import { createKbWriter } from './services/knowledge-quality/kb-writer';
import { mountKnowledgeQualityRoutes } from './services/knowledge-quality/wiring';

const logger = createLogger('saas-api');
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  throw new Error('JWT_SECRET environment variable is required. Refusing to start with a fallback secret.');
}

const NODE_ENV = process.env.NODE_ENV || 'development';
// Production hardening keys off "not explicit development/test", not
// an exact-'production' comparison: unset/typo'd NODE_ENV on a deployed box
// previously skipped every boot check below (weak secrets, SQLite
// fallback, console email provider). NODE_ENV above stays display-only.
const PRODUCTION_HARDENING = requiresProductionHardening();

// ─── Required ENV Validation ────────────────────────────────────
const REQUIRED_ENV_VARS: { key: string; purpose: string }[] = [
  { key: 'JWT_SECRET', purpose: 'JWT token signing and verification' },
  { key: 'WIDGET_SECRET', purpose: 'Widget token signing (tokens are trivially forgeable without it)' },
];

// Production fail-closed is reserved for vars whose absence is unsafe:
// the database (no silent SQLite fallback) and signing/shared secrets.
// APP_URL / PIPELINE_URL / embedding key / email key degrade a feature
// with a safe default or an honest degraded state, so they warn loudly
// below instead of bricking the whole API on a missing optional var
// (PR #212 deploy never flipped live; a boot throw on an optional var
// turns a config gap into a visitor-facing outage). PIPELINE_URL is
// pinned by the start-prod supervisor for the saas-api child; APP_URL
// callers already default to the public frontend origin.
if (PRODUCTION_HARDENING) {
  REQUIRED_ENV_VARS.push(
    { key: 'DATABASE_URL', purpose: 'PostgreSQL connection string (production uses Neon; the app refuses to fall back to SQLite)' },
    { key: 'INTERNAL_SYNC_KEY', purpose: 'Secure sync between API and pipeline services' },
  );
}

// OPTIONAL_WARN_ENV_VARS lives in utils/env-config (ops 0553) so
// /health/detailed reports the same missing count boot warns about.


for (const { key, purpose } of REQUIRED_ENV_VARS) {
  if (!process.env[key]) {
    throw new Error(`${key} environment variable is required (${purpose}). Refusing to start.`);
  }
}

// Refuse to run production with weak or known placeholder/development
// secrets — tokens signed with a published or guessable secret must never
// be accepted in production. Applies to every signing/shared secret.
// Local-dev SSRF/private-host escape hatches must never ride a copied
// dev .env into production.
assertNoDangerousProductionFlags();

if (PRODUCTION_HARDENING) {
  assertStrongProductionSecret('JWT_SECRET', process.env.JWT_SECRET);
  assertStrongProductionSecret('WIDGET_SECRET', process.env.WIDGET_SECRET);
  assertStrongProductionSecret('INTERNAL_SYNC_KEY', process.env.INTERNAL_SYNC_KEY);
}

for (const { key, purpose } of PRODUCTION_HARDENING ? OPTIONAL_WARN_ENV_VARS : []) {
  // Blank/whitespace-only counts missing (ops 0032): consumers do
  // not trim these, so a blank paste is a dead feature, not config.
  if (!isEnvValueConfigured(process.env[key])) {
    logger.warn({ key, purpose }, `Missing optional environment variable ${key} — ${purpose}`);
  }
}
// First NON-BLANK trimmed key is the one embedding selection uses
// (knowledge-indexing resolveEmbeddingKey): a whitespace-only
// OPENROUTER_API_KEY used to shadow a real OPENAI_API_KEY, and a
// placeholder/quoted paste read as configured here while every
// embed failed provider auth and retrieval claimed hybrid.
const embeddingKeyEnvName = chosenEmbeddingKeyEnv();
const embeddingKeyValue = configuredEmbeddingApiKey();
if (PRODUCTION_HARDENING && !embeddingKeyEnvName) {
  logger.error('OPENROUTER_API_KEY (or OPENAI_API_KEY fallback) is not set — knowledge embeddings degraded until set. App still starts; NOT sell-ready until this is set.');
} else if (PRODUCTION_HARDENING && embeddingKeyValue
  && (isPlaceholderEmbeddingKey(embeddingKeyValue) || isMalformedEmbeddingKey(embeddingKeyValue, embeddingKeyEnvName === 'OPENROUTER_API_KEY' ? 'openrouter' : 'openai'))) {
  logger.error(`${embeddingKeyEnvName} is set to a placeholder or unusable value (wrong-provider key shape, internal whitespace or quoted paste) — knowledge embeddings will fail provider auth on every embed and retrieval is keyword-only until the real key is set. App still starts; NOT sell-ready until this is fixed.`);
}

// ─── Email Provider ──────────────────────────────────────────────
// Resend is the transactional email provider. RESEND_API_KEY is preferred;
// SENDGRID_API_KEY is accepted as a legacy fallback so existing deployments
// keep working (its value is used as the Resend API key).
// First NON-BLANK key, trimmed (mirrors MailerService.fromEnv): a
// whitespace-only RESEND_API_KEY used to shadow the SENDGRID alias,
// boot production without the required-key throw, and fail provider
// auth per-email; surrounding whitespace did the same per-email.
const RESEND_API_KEY = [process.env.RESEND_API_KEY, process.env.SENDGRID_API_KEY]
  .map((v) => (v || '').trim()).find(Boolean);
if (RESEND_API_KEY) {
  setEmailProvider(new ResendEmailProvider(RESEND_API_KEY));
  if (PRODUCTION_HARDENING && (isPlaceholderMailKey(RESEND_API_KEY) || isMalformedMailKey(RESEND_API_KEY))) {
    // Placeholder copied from .env.example (re_xxxx…): provider is
    // installed but every send fails auth — never log "configured".
    logger.error('RESEND_API_KEY is set to a placeholder or unusable value (wrong-provider key shape, internal whitespace, or quoted paste) — auth emails will fail provider auth on every send. Set the real Resend API key. App still starts; NOT sell-ready until this is set.');
  } else {
    logger.info('Resend email provider configured');
  }
  // A key alone does not make mail deliverable: Resend's onboarding
  // sender (onboarding@resend.dev) only delivers to the Resend account
  // owner's own address. Until EMAIL_FROM is on a verified sending
  // domain (SPF/DKIM in Resend), customer signup/reset/invite mail will
  // be rejected by the provider — say so loudly at every boot instead
  // of letting it fail silently per-email.
  const emailFrom = process.env.EMAIL_FROM || '';
  if (PRODUCTION_HARDENING && !isCustomerDeliverableSender(emailFrom)) {
    logger.error(
      { emailFrom: emailFrom || '(unset)', emailDeliverableToCustomers: false },
      'EMAIL_FROM is unset, malformed or on resend.dev — Resend will only deliver to the account owner. Verify a sending domain in Resend and set EMAIL_FROM to an address on it, or customer auth/invite/booking email will not arrive. NOT sell-ready until this is set.',
    );
  } else if (PRODUCTION_HARDENING) {
    logger.info(
      { emailDeliverableToCustomers: true, replyToConfigured: !!resolveReplyTo() },
      'Email sender is on a non-resend.dev domain (domain must be verified in Resend); per-tenant Reply-To is wired, EMAIL_REPLY_TO is the operator fallback');
  }
} else if (PRODUCTION_HARDENING) {
  // Degraded, not bricked: auth email will not deliver until set, but
  // taking the whole API down for a missing email key is worse.
  logger.error('RESEND_API_KEY is not set — auth emails (signup, password reset, verification) will not deliver. Set RESEND_API_KEY (SENDGRID_API_KEY is accepted as a legacy fallback). App still starts; NOT sell-ready until this is set.');
} else {
  logger.warn('RESEND_API_KEY not set — using ConsoleEmailProvider. Auth emails will be logged to console only.');
}

// ─── Ops gates boot visibility (2026-12-21) ──────────────────────
// These degraded states previously surfaced only per-request (tenant
// DB connector) or not at all (verification lockout trap, silently-off
// flag value). Log loudly at every production boot; do not throw —
// taking the whole API down for a degraded optional gate would turn a
// config mistake into a visitor-facing outage. scripts/validate-env.js
// is the preflight that errors on the lockout combination.
if (PRODUCTION_HARDENING) {
  const encStatus = encryptionKeyStatus();
  if (encStatus !== 'configured') {
    logger.error(
      { dataSourceEncryption: encStatus },
      encStatus === 'missing'
        ? 'DATA_SOURCE_ENCRYPTION_KEY is not set — tenant DB connectors fail closed until it is set (base64 32 bytes or 64-char hex). Set it once and back it up: changing it later orphans stored connection strings.'
        : 'DATA_SOURCE_ENCRYPTION_KEY is set but invalid (expected base64 32 bytes or 64-char hex) — tenant DB connectors fail closed until it is fixed.',
    );
  }
  // Raw value: routes/auth.ts honours only the exact string "true",
  // so " true " is OFF there and must read as off here too.
  const requireVerification = process.env.REQUIRE_EMAIL_VERIFICATION || '';
  if (requireVerification && requireVerification !== 'true' && requireVerification !== 'false') {
    logger.warn(
      { requireEmailVerificationHonoured: false },
      'REQUIRE_EMAIL_VERIFICATION is set to a value other than exact "true"/"false" — enforcement is OFF.',
    );
  }
  if (requireVerification === 'true' && !(isEmailConfigured() && !isPlaceholderMailKey(RESEND_API_KEY) && !isMalformedMailKey(RESEND_API_KEY) && isCustomerDeliverableSender(process.env.EMAIL_FROM))) {
    logger.error(
      { emailVerificationEnforced: true, emailDeliverableToCustomers: false },
      'REQUIRE_EMAIL_VERIFICATION=true while EMAIL_FROM cannot deliver to customers — unverified users are locked out and cannot receive a verification link. Verify the sending domain or set REQUIRE_EMAIL_VERIFICATION=false.',
    );
  }
  // Mirror MailerService.fromEnv: SMTP only with a non-blank host
  // AND a digits-only in-range port. Host alone previously logged
  // "lead-alert mail uses SMTP" while it silently fell back to
  // Resend/console (ops 1032).
  const smtpHost = (process.env.MAILER_SMTP_HOST || '').trim();
  const smtpPortRaw = (process.env.MAILER_SMTP_PORT || '').trim();
  const smtpPortValid = /^\d+$/.test(smtpPortRaw)
    && Number(smtpPortRaw) >= 1 && Number(smtpPortRaw) <= 65535;
  if (smtpHost && smtpPortValid) {
    logger.warn(
      'MAILER_SMTP_HOST is set — lead-alert mail uses SMTP while auth mail uses Resend; unset it unless SMTP is intended.',
    );
  } else if (smtpHost || smtpPortRaw || (process.env.MAILER_SMTP_USER || '').trim()
    || (process.env.MAILER_SMTP_PASS || '').trim() || (process.env.MAILER_SMTP_SECURE || '').trim()) {
    logger.warn(
      'MAILER_SMTP_* is partially configured (SMTP needs MAILER_SMTP_HOST plus a valid MAILER_SMTP_PORT, digits only 1-65535) — SMTP is ignored and lead-alert mail falls back to Resend/console.',
    );
  }
}

const CORS_ORIGIN: string[] | false | true = parseCorsOrigin(process.env.CORS_ORIGIN, process.env.NODE_ENV ?? '');
if (!CORS_ORIGIN && PRODUCTION_HARDENING) {
  logger.warn('CORS_ORIGIN not set — API will reject all cross-origin requests. Set CORS_ORIGIN to a comma-separated list of allowed origins.');
}
const DB_PATH = resolveDatabasePath(process.env.DATABASE_PATH, process.env.DB_PATH, join(__dirname, '..', '..', '..', 'data', 'saas.db'));
// Digits-only strict parse (ops 1232): parseInt truncated junk
// ('60000abc' -> 60000, '3457abc' -> 3457) and turned '60s'/'1e9'
// into boot throws preflight never predicted. validate-env mirrors
// these throws as preflight errors; MAX_BODY_SIZE junk/tiny/huge
// falls back to 10mb with a warning instead of throwing inside
// express.json setup ('banana') or 413-ing every body ('10' bytes).
const strictEnvIntOrDefault = (raw: string | undefined, fallback: number): number | undefined =>
  (raw || '').trim() === '' ? fallback : parseStrictEnvInt(raw);
const RATE_LIMIT_WINDOW_MS = strictEnvIntOrDefault(process.env.RATE_LIMIT_WINDOW_MS, 60000);
const RATE_LIMIT_MAX = strictEnvIntOrDefault(process.env.RATE_LIMIT_MAX, 100);
const maxBodySize = resolveMaxBodySize(process.env.MAX_BODY_SIZE);
const MAX_BODY_SIZE = maxBodySize.value;
if (!maxBodySize.honoured) {
  logger.warn('MAX_BODY_SIZE is set but invalid (expected a size like 512kb/10mb, 1kb-50mb) — it is ignored and the 10mb default body cap is used.');
}

if (RATE_LIMIT_WINDOW_MS === undefined || RATE_LIMIT_WINDOW_MS < 1000) {
  throw new Error('RATE_LIMIT_WINDOW_MS must be a positive integer >= 1000');
}
if (RATE_LIMIT_MAX === undefined || RATE_LIMIT_MAX < 1) {
  throw new Error('RATE_LIMIT_MAX must be a positive integer >= 1');
}
const PORT = strictEnvIntOrDefault(process.env.PORT, 3457);
if (PORT === undefined || PORT < 1 || PORT > 65535) {
  throw new Error('PORT must be a valid port number (1-65535)');
}

import Database from 'better-sqlite3';
const DATABASE_URL = process.env.DATABASE_URL;
const KNOWLEDGE_DB_PATH = resolveEnvPath(process.env.KNOWLEDGE_DB_PATH, join(__dirname, '..', '..', '..', 'data', 'knowledge-saas.db'));

/**
 * Database selection (documented precedence):
 *   - DATABASE_URL set  → PostgreSQL via `PgDatabase` (the sync worker bridge
 *     over `pg`). This is the production/Neon path. The schema must already be
 *     migrated with `npm run db:migrate` — the app NEVER auto-migrates on
 *     boot, and if the schema is missing it fails clearly instead of silently
 *     falling back to SQLite (which could write production traffic to the
 *     wrong database).
 *   - otherwise → SQLite at DATABASE_PATH / DB_PATH (local/test fallback).
 * Exactly one backend is ever active; DATABASE_URL always wins.
 */
function createSaaSDatabase(): SqlDatabase {
  const db = createPrimaryDatabase({
    databaseUrl: DATABASE_URL,
    sqlitePath: DB_PATH,
    nodeEnv: process.env.NODE_ENV,
  });
  try {
    // Explicit deployment gate: the app never auto-migrates. If PostgreSQL is
    // the active backend and migration 001 is missing, fail clearly instead of
    // mutating the production schema on boot.
    assertSaaSMigrationsApplied(db);
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

/**
 * The knowledge pipeline stores (vector store, knowledge store, queue) are
 * SQLite-only (BLOB embeddings, INSERT OR REPLACE). When the primary SaaS db
 * is PostgreSQL they live on a dedicated SQLite file so the pipeline keeps
 * working while SaaS data lives in Postgres.
 */
let knowledgeWalCheckpoint: WalCheckpointHandle | null = null;

function createKnowledgePipelineDb(): SqlDatabase {
  const sqlite = new Database(KNOWLEDGE_DB_PATH);
  // Ops 1953: same WAL config + checkpoint interval as createDatabase.
  // This direct open previously set journal_mode=WAL only — no
  // journal_size_limit (WAL file stuck at crawl-burst high-water mark)
  // and no periodic checkpoint (autocheckpoint fires only on later
  // writes, so post-burst frames sat in the WAL indefinitely).
  configureSqliteConnection(sqlite);
  knowledgeWalCheckpoint = startWalCheckpointing(sqlite, KNOWLEDGE_DB_PATH);
  return sqlite;
}

const db: SqlDatabase = createSaaSDatabase();
const knowledgeDb: SqlDatabase | undefined = isPostgresDatabase(db) ? createKnowledgePipelineDb() : undefined;
/**
 * Async pool stage 1 (BURFLOW_ASYNC_DB_POOL=1): a pg.Pool seam BESIDE the
 * sync bridge, same database, used only by flag-gated read-only paths
 * (health readiness, widget config, chat knowledge retrieval, chat
 * conversation/message/usage/analytics/unanswered persistence). Flag off
 * => null, no extra connections, every path stays on the sync bridge
 * exactly as before. No logical transaction spans the two seams: each
 * chat write is a single statement on one seam or the other. Known partial coverage: the widget
 * guard middleware still reads through the sync bridge — it converts
 * with the auth-middleware stage, not here.
 */
const asyncDb: AsyncSqlDatabase | null = createAsyncDatabase({ databaseUrl: DATABASE_URL, syncDb: db });
if (asyncDb) {
  logger.info(
    { dialect: asyncDb.dialect },
    'Async DB pool enabled (health, widget config, knowledge retrieval, chat persistence)',
  );
}
const userRepo = new UserRepository(db);
const tenantRepo = new TenantRepository(db);
const apiKeyRepo = new ApiKeyRepository(db);
const conversationRepo = new ConversationRepository(db);
const messageRepo = new MessageRepository(db);
const usageRepo = new UsageRepository(db);
const kbRepo = new KnowledgeBaseRepository(db);
const docRepo = new KbDocumentRepository(db);
const onboardingRepo = new OnboardingProgressRepository(db);
const widgetConfigRepo = new WidgetConfigRepository(db);
const refreshTokenRepo = new RefreshTokenRepository(db);
const analyticsRepo = new AnalyticsRepository(db);
const subRepo = new SubscriptionRepository(db);
const invoiceRepo = new InvoiceRepository(db);
const paymentRepo = new PaymentRepository(db);
const eventRepo = new BillingEventRepository(db);
const customerRepo = new PaddleCustomerRepository(db);
const unansweredRepo = new UnansweredQuestionRepository(db);
const clusterRepo = new UnansweredQuestionClusterRepository(db);
const suggestionRepo = new KnowledgeSuggestionRepository(db);
const citationRepo = new CitationAnalyticsRepository(db);
const insightsRepo = new ConversationInsightsRepository(db);

// Enterprise repositories
const teamMemberRepo = new TeamMemberRepository(db);
const invitationRepo = new InvitationRepository(db);
const activityRepo = new ActivityRepository(db);
const auditLogRepo = new AuditLogRepository(db);
const enhancedApiKeyRepo = new EnhancedApiKeyRepository(db);
const webhookRepo = new WebhookRepository(db);
const webhookDeliveryRepo = new WebhookDeliveryRepository(db);
const uptimeRepo = new UptimeRepository(db);
const securityRepo = new SecurityStatusRepository(db);
const incidentRepo = new IncidentRepository(db);
const complianceRepo = new ComplianceDocumentRepository(db);
const dpaRepo = new DpaRepository(db);
const subprocessorRepo = new SubprocessorRepository(db);
const topicResponseRepo = new TopicResponseTemplateRepository(db);
const handoffRepo = new HandoffRequestRepository(db);
const leadRepo = new LeadRepository(db);
const scanRepo = new WebsiteScanRepository(db);
const scannedPageRepo = new ScannedPageRepository(db);
const kbChunkRepo = new KbChunkRepository(db);
const signupEventRepo = new SignupEventRepository(db);
// Tenant external-database connectors: synced records answer chat
// record-lookup questions; admin routes manage the sources. The store
// constructor ensures its tables (migration 022 is the production
// path; ensureTables covers local/SQLite). A failure here must never
// block startup: chat falls through to the normal pipeline and the
// admin routes retry construction / return a sanitized 500.
let dataSourceStore: DataSourceStore | undefined;
try {
  dataSourceStore = new DataSourceStore(db);
} catch (err: any) {
  logger.warn(
    { error: String(err?.message || err).slice(0, 300) },
    'Data source store unavailable at boot — DB connector disabled this run',
  );
}
// Async catalogue writers do no DDL (migration/boot-gate owned);
// ensure once at boot so SQLite/local scans land too. Best-effort:
// a failure here surfaces as the scanner's best-effort catch.
try { ensureCatalogueSchema(db); } catch { /* scan path retries sync */ }
const websiteScanner = new WebsiteScannerService({
  scanRepo,
  pageRepo: scannedPageRepo,
  kbRepo,
  docRepo,
  chunkRepo: kbChunkRepo,
  brandExtractor: new BrandExtractor(),
  embedTexts: embeddingProviderFromEnv(),
  onKnowledgeChanged: (tenantId: string) => clearTenantKnowledgeCache(tenantId),
  // Typed catalogue rows from every scan (fasttrack dec30):
  // chat quotes + owner conflict queue read these, never chunk
  // text. Best-effort inside the scanner; failure keeps KB.
  onCatalogueScan: async (tenantId: string, pages: Array<{ url: string; text: string }>) => {
    const sources = pages.map((pg) => ({ text: pg.text, sourceUrl: pg.url }));
    // Group D jan2: async-pool batched writers when wired — the
    // sync per-row writers froze chat for the whole scan write.
    // Sync remains the exact fallback (no pool / SQLite-only).
    if (asyncDb) {
      await syncCatalogueFromTextsAsync(asyncDb, tenantId, sources);
      await syncTypedRecordsFromTextsAsync(asyncDb, tenantId, sources);
    } else {
      syncCatalogueFromTexts(db, tenantId, sources);
      // Phase 1 typed records (plan/policy/booking-option), scan-time
      // only. Mode resolves tenant override > env
      // BURFLOW_TYPED_PLAN_MODE > default off = strict no-op;
      // shadow/live write records.
      syncTypedRecordsFromTexts(db, tenantId, sources);
    }
  },
});

// ─── Background KB Index Worker ───────────────────────────────────
const kbJobQueue = new KbJobQueue(db);
// Delivers queued webhook_deliveries (lead.captured etc.). Enqueue-only
// before this: rows sat 'pending' forever and no endpoint was ever hit.
const webhookDeliveryWorker = new WebhookDeliveryWorker({ webhookRepo, deliveryRepo: webhookDeliveryRepo });

const kbIndexWorker = new KbIndexWorker({
  db,
  knowledgeDb,
  embeddingApiKey: configuredEmbeddingApiKey(),
  embeddingDimension: resolveEmbeddingDimension(process.env.EMBEDDING_DIMENSION),
});

const app = express();

// Behind the production reverse proxy, req.ip must reflect the real client
// (rate limiting, audit logs) without trusting spoofable forwarded headers
// beyond the proxy hop. TRUST_PROXY overrides; default 1 hop in production.
app.set('trust proxy', parseTrustProxy(process.env.TRUST_PROXY, process.env.NODE_ENV ?? ''));

// Request ID + error-shape normalization first: body-parser, CORS and
// rate-limit failures all happen before routing and must still carry
// a correlable X-Request-Id (previously JSON parse errors reported
// requestId "unknown" because this ran after the parsers).
app.use(requestContextMiddleware);
// security147: credential-bearing responses are private, no-store
// (handler-set Cache-Control still wins); public surfaces untouched.
app.use(credentialedNoStore);

// Permissions-Policy is the one standard hardening header helmet does not
// emit. The API needs no camera/microphone/geolocation/payment/USB access;
// denying them costs the widget and chat surfaces nothing (they are fetch
// endpoints, and checkout/sign-in happen via top-level redirects).
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
  next();
});

// Response timing/logging also runs from the start so early failures
// (parse errors, 429s, 404s) are logged and counted, not just routed
// requests.
app.use((req: Request, res: Response, next: NextFunction) => {
  const start = performance.now();
  res.on('finish', () => {
    const durationMs = Math.round(performance.now() - start);
    const level = res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info';
    // security146: never log a credential-bearing path segment
    // (invitation accept token) — see redactSensitivePath.
    const logPath = redactSensitivePath(req.path);
    logger[level]({
      method: req.method,
      path: logPath,
      statusCode: res.statusCode,
      durationMs,
      requestId: (req as any).requestId,
    }, `${req.method} ${logPath} ${res.statusCode} ${durationMs}ms`);
    metrics.increment('http.responses');
    metrics.increment(`http.status.${res.statusCode}`);
    metrics.record('http.duration', durationMs);
    if (res.statusCode >= 500) metrics.increment('http.errors');
  });
  next();
});

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'none'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:', 'https:'],
      fontSrc: ["'self'", 'https:'],
      connectSrc: ["'self'"],
      frameAncestors: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
    },
  },
  crossOriginEmbedderPolicy: false,
  crossOriginResourcePolicy: false,
}));
// Public widget/chat/lead endpoints are called from arbitrary customer sites
// where the widget is embedded (bearer tokens, no cookies), so they reflect
// the request origin and must run BEFORE the CORS_ORIGIN-gated global cors —
// otherwise a missing CORS_ORIGIN would emit no Access-Control-Allow-Origin
// header and every embedded widget would be blocked by the browser.
// Ops2253: expose the rate-limit wait headers too — cross-origin
// widget/API clients could not read Retry-After at all before.
const publicCors = cors({ origin: true, credentials: false, exposedHeaders: ['X-Request-Id', 'Retry-After', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset'] });
app.use('/api/widget', publicCors);
app.use('/api/chat', publicCors);
// Support has both public (user ticket submit) and owner-only (ticket/payment mgmt)
// endpoints. Owner endpoints require Bearer auth, so CORS reflection is safe here,
// but we apply a stricter rate limit to reduce abuse surface.
app.use('/api/support', publicCors);
app.use('/api/public', publicCors);

// Serve widget dist files at /widget/* (snippet points to /widget/widget.js)
const widgetDistPath = join(__dirname, '..', '..', 'widget', 'dist');
app.use('/widget', express.static(widgetDistPath, { maxAge: '1h', index: false }));
app.use(cors({ origin: CORS_ORIGIN === false ? false : (CORS_ORIGIN || false), credentials: true, exposedHeaders: ['X-Request-Id', 'Retry-After', 'RateLimit-Limit', 'RateLimit-Remaining', 'RateLimit-Reset'] }));
// Never compress SSE: zlib buffers small writes, so the flushed
// headers, ': connected' and heartbeat pings never reached the widget
// until the full answer was ready (live probe 2026-12-24: first byte
// at 8-12s together with every token). The widget saw a silent
// pending response for the whole turn and its timeout killed slow
// typed turns first attempt. JSON/HTML keep compression.
app.use(compression({
  filter: (req: any, res: any) => {
    const accept = String(req.headers?.accept || '');
    const type = String(res.getHeader?.('Content-Type') || '');
    if (accept.includes('text/event-stream') || type.includes('text/event-stream')) return false;
    return (compression as any).filter(req, res);
  },
} as any) as any);
// ─── Global Rate Limiting (before body parsing, security9) ─────
// The global IP limiter previously mounted AFTER every body parser,
// so an over-limit caller still forced full buffering + JSON parsing
// of up to 10MB per request before the 429. It keys on IP/path only
// (no body needed), so it runs first; the email-keyed login limiters
// below still run after parsing, where req.body exists. Dashboard
// polling hits /api/admin/* every 15s; it gets its own dedicated,
// higher-capacity limiter below, so the public widget budget never
// collides with admin dashboard traffic (the source of spurious 429s).
// Exact GET/HEAD liveness paths are also exempt (load2153): security70
// left liveness deliberately uncapped — a 429 there can restart-loop
// the process — but this limiter mounts before the health routers, so
// it capped liveness at 100/min/IP anyway. Detailed/ready stay capped.
const globalRateLimit = createRateLimit({
  windowMs: RATE_LIMIT_WINDOW_MS,
  max: RATE_LIMIT_MAX,
  keyFn: (req) => req.ip || 'unknown',
  skip: isGlobalRateLimitExempt,
});
app.use(globalRateLimit);

// Raw body parser for webhook signature verification (must come before json parser).
// Explicit cap: signature verification happens after buffering, so an
// unauthenticated caller must not force unbounded (default-limit) reads.
app.use('/api/webhooks/whop', express.raw({ type: 'application/json', limit: '256kb' }));
// Public widget surface gets a tight body cap: config saves, token
// verify, handoff forms and behavior batches are all small JSON (the
// largest legitimate field is 5KB of customCss). Previously these
// unauthenticated/visitor endpoints accepted the global 10MB limit,
// so a single request could force 10MB of buffering + JSON parsing
// before any validation ran. body-parser marks the body parsed, so
// the global parser below skips these paths. /api/chat keeps the
// global limit for documented inline base64 image payloads, bounded
// instead by block/image caps in normalizeMessageContent.
app.use('/api/widget', express.json({ limit: '256kb' }));
// Same tight cap for the other unauthenticated/visitor surfaces whose
// legitimate payloads are small forms/tokens: public lead + preview
// scan, support tickets, auth credentials, and the WhatsApp webhook
// (signature is checked after parsing; rawBody must still be captured
// for it). Previously all of these accepted the global 10MB limit, so
// one request could force 10MB of buffering + JSON parsing before any
// auth, signature, or validation check ran.
const smallJson = express.json({ limit: '256kb', verify: (req, _res, buf) => { (req as any).rawBody = buf; } });
app.use('/api/public', smallJson);
app.use('/api/support', smallJson);
app.use('/api/auth', smallJson);
app.use('/api/owner/auth', smallJson);
app.use('/api/webhooks/whatsapp', smallJson);
// Debug surface (security17): GET env/memory + POST gc read no body at
// all, but fell through to the 10MB global parser — an unauthenticated
// caller could force 10MB buffering + parsing before the NODE_ENV gate
// in the handler ever ran.
app.use('/api/debug', smallJson);
// Authenticated small-payload surfaces get a 1MB cap (security10):
// config saves, notes/tags, team/lead/webhook management, analytics
// and dashboard actions are all small JSON, but previously an
// unauthenticated caller could force 10MB of buffering + parsing on
// any of them before auth ran. Mounted after the signature-verified
// parsers above (whop raw, whatsapp + owner-auth smallJson) so those
// bodies are already parsed and never re-read. /api/knowledge
// (document uploads) and /api/chat (inline base64 images) keep the
// global limit below. /api/knowledge-bases is small JSON only
// (name/description, filename/sourceType/sourceUrl) and joins this
// list (security17) — app.use('/api/knowledge', ...) never matched it
// (segment boundary), so it previously fell through to 10MB pre-auth.
const authedJson = express.json({ limit: '1mb', verify: (req, _res, buf) => { (req as any).rawBody = buf; } });
app.use('/api/admin', authedJson);
app.use('/api/owner', authedJson);
app.use('/api/billing', authedJson);
app.use('/api/team', authedJson);
app.use('/api/leads', authedJson);
app.use('/api/webhooks', authedJson);
app.use('/api/tenants', authedJson);
app.use('/api/account', authedJson);
app.use('/api/api-keys', authedJson);
app.use('/api/conversations', authedJson);
app.use('/api/usage', authedJson);
app.use('/api/data-sources', authedJson);
app.use('/api/agency', authedJson);
app.use('/api/onboarding', authedJson);
app.use('/api/audit', authedJson);
app.use('/api/trust', authedJson);
app.use('/api/analytics', authedJson);
app.use('/api/autopilot', authedJson);
app.use('/api/sessions', authedJson);
app.use('/api/knowledge-bases', authedJson);
app.use(express.json({ limit: MAX_BODY_SIZE, verify: (req, _res, buf) => { (req as any).rawBody = buf; } }));


// Stricter rate limiting for auth endpoints. Login is throttled with
// two buckets: per IP+account (one noisy IP cannot lock out every
// account) AND per account-only at a higher cap (credential stuffing
// against one account from rotating IPs is still capped — the
// IP+account bucket alone gave each new IP a fresh budget).
// (In-memory, per-process — see middleware/rate-limit.)
app.use('/api/auth/login', createRateLimit({ windowMs: 900000, max: 20, keyFn: loginIpEmailKey }));
app.use('/api/auth/login', createRateLimit({
  windowMs: 900000, max: 50, keyFn: loginEmailKey('login'), skip: (req) => !hasEmailBody(req),
}));
app.use('/api/owner/auth/login', createRateLimit({ windowMs: 900000, max: 10, keyFn: loginIpEmailKey }));
app.use('/api/owner/auth/login', createRateLimit({
  windowMs: 900000, max: 25, keyFn: loginEmailKey('owner-login'), skip: (req) => !hasEmailBody(req),
}));
// Shared global ceiling across both login surfaces (hunt1953 H2):
// per-IP/per-email buckets alone let rotating IP+email pairs burn
// unbounded sync bcrypt compares on the event loop.
app.use('/api/auth/login', loginGlobalRateLimit);
app.use('/api/owner/auth/login', loginGlobalRateLimit);
app.use('/api/auth/register', createRateLimit({ windowMs: 900000, max: 10 }));
app.use('/api/auth/signup', createRateLimit({ windowMs: 900000, max: 10 }));
// Shared global ceiling across both signup aliases (security71):
// per-IP alone let rotating IPs create unbounded accounts, each
// burning bcrypt + a verification email + a website crawl job.
app.use('/api/auth/signup', signupGlobalRateLimit);
app.use('/api/auth/register', signupGlobalRateLimit);
app.use('/api/auth/forgot-password', createRateLimit({ windowMs: 900000, max: 5 }));
app.use('/api/auth/resend-verification', createRateLimit({ windowMs: 900000, max: 5 }));
app.use('/api/auth/resend-verification-by-email', createRateLimit({ windowMs: 900000, max: 5 }));
app.use('/api/auth/google', createRateLimit({ windowMs: 900000, max: 30 }));
// Token-presentation endpoints previously had only the global
// 100/min/IP budget: reset/verify/refresh tokens are high-entropy, but
// unbounded guessing attempts also burn DB lookups + password hashing.
app.use('/api/auth/reset-password', createRateLimit({ windowMs: 900000, max: 20 }));
app.use('/api/auth/verify-email', createRateLimit({ windowMs: 900000, max: 20 }));
app.use('/api/auth/refresh', createRateLimit({ windowMs: 900000, max: 60 }));
// dashboard1153: session rescope mints tokens; cap it like refresh.
app.use('/api/auth/rescope', createRateLimit({ windowMs: 900000, max: 60 }));

// Public routes
// Pre-hijack claim purge deps: when the mailbox owner claims a
// still-unverified (possibly squatted) account via Google or password
// reset, planted API keys / team members / invites / webhooks are
// purged. See services/prehijack-purge.ts.
const prehijackDeps: PrehijackPurgeDeps = { tenantRepo, apiKeyRepo, teamMemberRepo, invitationRepo, webhookRepo, widgetConfigRepo, db };
app.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, refreshTokenRepo, JWT_SECRET, widgetConfigRepo, kbJobQueue, signupEventRepo, undefined, prehijackDeps, asyncDb));
app.use('/api/auth', createPasswordResetRoutes(userRepo, refreshTokenRepo, prehijackDeps));
app.use('/api/auth', createVerifyRoutes(userRepo, JWT_SECRET, refreshTokenRepo, prehijackDeps));

// Widget public routes. Token minting is rate-limited per IP+tenant, and the
// guard fail-closes mint/config for nonexistent, inactive, or (in
// production) demo tenants and for configured domain allowlists.
// Lat2253: token mint, behaviour ingest and handoff share the
// chat mount's 7s budget stamp — the same sequential pool stages
// (guard/auth tenant resolve, tenant row, origin config, handler
// reads/insert) previously ran unstamped on these mounts, so a
// wedged stage held the visitor to the widget's 15-30s client
// timeouts. Expiry answers coded CHAT_BUSY; 401/403/404/429
// verdicts keep exact status/code (stages only convert budget
// expiry). The stamp is scoped to the mint path only — the rest
// of the widget router (dashboard config saves) stays unstamped.
app.use('/api/widget/public-token', createChatMountBudget(), createRateLimit({
  windowMs: 60_000,
  max: 60,
  keyFn: (req) => `widget-token:${req.ip || 'unknown'}:${typeof req.query.tenantId === 'string' ? req.query.tenantId : ''}`,
}));
// Lat2353: the rest of the public bootstrap surface (GET /config[/:id],
// /context, /snippet, POST /verify) shares the same budget — guard
// validation + handler pool reads previously ran unstamped there.
// Lat0053: GET /homepage-tenant joins the stamp (handler pool lookup
// races it; the guard passes that path straight through).
// Scoped by method/path inside the stamper; dashboard config saves
// and owner routes stay unstamped.
app.use('/api/widget', createWidgetBootstrapBudget(), guardPublicWidgetRoutes(tenantRepo, widgetConfigRepo, asyncDb), createWidgetRoutes(widgetConfigRepo, JWT_SECRET, tenantRepo, { primaryDb: db, knowledgeDb, asyncDb }, userRepo));

// Protected routes
// Latency-1553: dashboard auth chain (token-version + tenant +
// membership + role) rides the async pool when wired — same fresh
// reads, no sync-bridge freeze on every dashboard poll. Null pool
// keeps the exact sync fallback.
const auth = authMiddleware(JWT_SECRET, userRepo, asyncDb);
const tenantGuard = requireTenant(tenantRepo, { asyncDb });

// Blocks chat traffic once the current-month conversation count hits the plan limit
const chatQuotaGuard = createQuotaGuard({
  // Async pool when wired: subscription is still read fresh on every
  // POST (plan changes apply immediately) and the count still
  // revalidates at the limit — just without freezing the event loop
  // on the sync Atomics.wait bridge.
  getCurrentMonthConversations: (tenantId) => asyncDb
    ? usageRepo.getCurrentMonthConversationsAsync(asyncDb, tenantId)
    : usageRepo.getCurrentMonthConversations(tenantId),
  getSubscription: (tenantId) => asyncDb
    ? subRepo.findByTenantAsync(asyncDb, tenantId)
    : subRepo.findByTenant(tenantId),
  // BurFlow's own hardcoded demo tenants never quota-die (quota1153);
  // every customer tenant — including demo-shaped slugs — still does.
  isQuotaExemptTenant: (tenantId, req) => isQuotaExemptDemoTenant(tenantId, (req as any).tenant),
  // Platform-dec30 (29): exempt demo tenants still get a separate
  // daily cap so a public demo widget cannot burn unbounded model
  // spend. DEMO_DAILY_CHAT_CAP overrides; 0 disables (operator call).
  demoDailyCap: parseStrictEnvInt(process.env.DEMO_DAILY_CHAT_CAP) ?? 2000,
});

// Visitor behavior ingest: same widget-token auth + tenant + origin checks
// as chat, with per-IP+tenant AND per-tenant rate limits (security64:
// per-IP alone let rotating IPs flood one tenant's funnel/DB unbounded).
// Mounted as an exact path so it never collides with the generic widget
// router above.
app.use('/api/widget/behavior', createChatMountBudget(), publicChatAuth(JWT_SECRET, apiKeyRepo, tenantRepo, userRepo, asyncDb), requireTenant(tenantRepo, { allowDemoTenants: isDemoSeedAllowed(), asyncDb }), requireAllowedOrigin(widgetConfigRepo, tenantRepo, asyncDb), visitorBehaviorIpLimiter, visitorBehaviorTenantLimiter, createVisitorBehaviorIngestRoutes(db, asyncDb));

// Widget handoff route (uses widget token auth like /api/chat)
const widgetHandoffAuth = publicChatAuth(JWT_SECRET, apiKeyRepo, tenantRepo, userRepo, asyncDb);
app.post('/api/widget/handoff', createChatMountBudget(), widgetHandoffAuth, requireAllowedOrigin(widgetConfigRepo, tenantRepo, asyncDb), widgetHandoffIpLimiter, widgetHandoffTenantLimiter, createWidgetHandoffHandler({
  conversationRepo,
  handoffRepo,
  leadRepo,
  // notifyLeadCaptured is defined with the mailer below; the closure runs
  // per-request, after module init.
  onLeadCaptured: (lead, message) => notifyLeadCaptured(lead, { message }),
}));

// Get handoff info for a conversation (for owner panel)
// Handoff rows carry visitor name/contact PII: staff-or-above, like
// the conversation list/messages routes (viewer was ungated here).
app.get('/api/conversations/:id/handoff', auth, tenantGuard, staffOrAbove(), (req: Request, res: Response) => {
  const err = validateUUID(req.params.id, 'id');
  if (err) return res.status(400).json({ error: err.message, field: err.field });
  try {
    const tenantId = req.tenantId!;
    const conv = conversationRepo.findById(req.params.id, tenantId);
    if (!conv || conv.tenantId !== tenantId || !agentCanAccess(req, conv.assignedAgentId)) {
      return res.status(404).json({ error: 'Conversation not found' });
    }
    const handoff = handoffRepo.findBySession(tenantId, conv.sessionId);
    res.json({ handoff: handoff || null });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to fetch handoff info' });
  }
});

// Conversation resolve route (for owner panel)
app.patch('/api/conversations/:id/resolve', auth, tenantGuard, staffOrAbove(), (req: Request, res: Response) => {
  const err = validateUUID(req.params.id, 'id');
  if (err) return res.status(400).json({ error: err.message, field: err.field });
  try {
    const tenantId = req.tenantId!;
    const conv = conversationRepo.findById(req.params.id, tenantId);
    if (!conv || conv.tenantId !== tenantId || !agentCanAccess(req, conv.assignedAgentId)) {
      return res.status(404).json({ error: 'Conversation not found' });
    }
    conversationRepo.updateStatus(conv.id, 'ended', tenantId);
    if (!conv.resolvedAt) {
      conversationRepo.updateSessionMeta(conv.id, {
        resolvedAt: new Date().toISOString(), resolution: 'human',
        resolvedBy: req.user?.sub || 'owner', snoozedUntil: null,
      }, tenantId);
    }
    const handoff = handoffRepo.findBySession(tenantId, conv.sessionId);
    if (handoff && handoff.status === 'pending') {
      handoffRepo.resolve(handoff.id, tenantId, req.user?.sub || 'owner');
    }
    res.json({ success: true });
  } catch (err: any) {
    createContextLogger(logger).error({ err }, 'Failed to resolve conversation');
    res.status(500).json({ error: 'Failed to resolve conversation' });
  }
});

app.use('/api/tenants', auth, tenantGuard, enforceTenantAccess(), createTenantRoutes(tenantRepo, userRepo, JWT_SECRET, { knowledgeDb: knowledgeDb || db, widgetConfigRepo, asyncDb, apiKeyRepo }));
// Account deletion is auth-only (no tenant guard): it must work even
// when the caller's token is scoped to a workspace being deleted.
app.use('/api/account', auth, createAccountRoutes(userRepo, tenantRepo, { knowledgeDb: knowledgeDb || db, apiKeyRepo }));
app.use('/api/tenants', auth, tenantGuard, enforceTenantAccess(), createKbStatusRoutes({ db, kbJobQueue }));
app.use('/api/data-sources', auth, tenantGuard, enforceTenantAccess(), requireVerifiedForPersistence(userRepo), createDataSourceRoutes(db, { store: dataSourceStore, subRepo }));
app.use('/api/api-keys', auth, tenantGuard, requireVerifiedForPersistence(userRepo), createApiKeyRoutes(enhancedApiKeyRepo, tenantRepo, auditLogRepo, asyncDb));
app.use('/api/conversations', auth, tenantGuard, createConversationRoutes(conversationRepo, messageRepo));
app.use('/api/usage', auth, tenantGuard, createUsageRoutes(usageRepo));
app.use('/api/knowledge-bases', auth, tenantGuard, createKnowledgeBaseRoutes(kbRepo, docRepo, subRepo));
// P0 Phase 1 knowledge-quality (gaps + quality score): wired but DARK.
// Flag BURFLOW_KNOWLEDGE_QUALITY defaults OFF — nothing mounts, chat
// records nothing, behaviour is exactly as before (zero-asar proven in
// team8-p0-phase1-wiring.test.ts). Flag ON additionally requires the
// async pool; without it nothing mounts either (no sync-bridge
// fallback on the chat hot path). Deploy order is migrate-first
// (migration 025 applied before deploy; boot assert fails closed),
// and the flag stays OFF until the sell-ready gates pass.
if (knowledgeQualityEnabled() && asyncDb) {
  const mounted = mountKnowledgeQualityRoutes(app, {
    auth,
    tenantGuard,
    tenantAccessGuard: enforceTenantAccess(),
    ownerGate: adminOrOwner(tenantRepo, asyncDb),
    asyncDb,
    kbWriter: createKbWriter({
      db,
      kbRepo,
      docRepo,
      chunkRepo: kbChunkRepo,
      subRepo,
      embedTexts: embeddingProviderFromEnv(),
      onKnowledgeChanged: clearTenantKnowledgeCache,
    }),
  });
  logger.info({ mounted }, 'Knowledge-quality routes mounted (flag ON, async pool)');
} else if (knowledgeQualityEnabled()) {
  logger.warn(
    'BURFLOW_KNOWLEDGE_QUALITY is ON but the async DB pool is off — knowledge-quality routes NOT mounted, chat recording disabled',
  );
}
// kb_chunks lives on the primary db in both deployments (PostgreSQL in
// production, SQLite locally) — always pass it, or local tenants' chunks
// are invisible to retrieval.
// asyncDb (created above, before this wiring) moves chat knowledge
// retrieval — corpus, relevance prefilter, embeddings — onto the pool;
// null when the flag is off, and the provider stays on the sync bridge.
const chatKbProvider = new DbKnowledgeBaseProvider(topicResponseRepo, knowledgeDb || db, undefined, db, asyncDb);
const leadService = new LeadService(leadRepo);
// Live Human Agent Takeover / Session Handoff
const sessionHandoff = new SessionHandoffService(conversationRepo);

// Wire up dead-man timeout: when no operator responds, auto-release and notify
sessionHandoff.onDeadManTimeout = (tenantId, sessionId, conversationId) => {
  // Emit takeover ended event so the widget knows to send the fallback message
  takeoverEvents.emit({
    type: 'TAKEOVER_ENDED',
    tenantId,
    sessionId,
    conversationId,
  });
  console.log(`[Handoff] Dead-man timeout released session ${conversationId} for tenant ${tenantId}`);
};

// Transactional mailer (Nodemailer SMTP → Resend → console) + instant lead alerts
const mailer = MailerService.fromEnv();
// Latency-0832: config reads go through the async pool when present
// (fire-and-forget; the visitor turn never waits on them and never
// pays sync-bridge Atomics.wait ops). Sync fallback unchanged.
const notifyLeadCaptured = createLeadCapturedNotifier({
  mailer, asyncDb, widgetConfigRepo, tenantRepo, teamMemberRepo, userRepo,
});
// Public inbound lead capture (contact / demo / scan forms) — unauthenticated,
// rate-limited so marketing traffic can never drown the API.
app.use('/api/public', createRateLimit({ windowMs: 60_000, max: 30, keyFn: (req) => `public:${req.ip || 'unknown'}` }), createPublicRoutes(leadRepo, tenantRepo));

// Load guards FIRST (2026-12-20 hunt P1-3/P2-4): the per-IP limiter
// and the in-flight concurrency cap run before any DB-backed
// middleware, so rate-limited/abusive or over-cap POSTs are rejected
// without paying sync DB ops on the bridge. Both are POST-only;
// history/events polls keep their existing path and budgets.
// Lat2153: shared mount-chain budget stamped first — auth/tenant/
// origin/quota pool ops race one 7s budget (the handler's pre-brain
// budget, anchored here) and expiry answers coded CHAT_BUSY instead
// of holding the turn past the widget ladder into generic
// unavailable. See middleware/chat-load.ts.
app.use('/api/chat', createChatMountBudget(), createChatMountIpLimiter(), createChatConcurrencyCap(), publicChatAuth(JWT_SECRET, apiKeyRepo, tenantRepo, userRepo, asyncDb), requireTenant(tenantRepo, { allowDemoTenants: isDemoSeedAllowed(), asyncDb }), requireAllowedOrigin(widgetConfigRepo, tenantRepo, asyncDb), chatQuotaGuard, createChatRoutes(conversationRepo, messageRepo, usageRepo, chatKbProvider, {
  leadService,
  leadRepo,
  webhookRepo,
  webhookDeliveryRepo,
  notifyLeadCaptured,
  getNotificationConfig: (tenantId) => {
    const wc = widgetConfigRepo.get(tenantId);
    return wc
      ? {
          notificationEmail: wc.notificationEmail,
          slackWebhookUrl: wc.slackWebhookUrl,
          customWebhookUrl: wc.customWebhookUrl,
          alertEmails: wc.alertEmails,
          notifyThreshold: wc.notifyThreshold,
        }
      : null;
  },
  analyticsRepo,
  getStarterOptions: (tenantId) => widgetConfigRepo.get(tenantId)?.starterOptions,
  // Lat1953: pool twin so starter-chip analytics never pays a
  // sync-bridge widget-config read on a cache miss.
  getStarterOptionsAsync: asyncDb
    ? async (tenantId) => (await widgetConfigRepo.getAsync(asyncDb, tenantId))?.starterOptions
    : undefined,
  dataSourceStore,
  // Lag jan1: async pool when wired — the sync reader froze the
  // event loop on the Atomics.wait bridge every turn (catalogue
  // gate is awaited in-turn); sync is the exact fallback.
  catalogueRows: (tenantId: string) => asyncDb
    ? getCatalogueRowsAsync(asyncDb, tenantId, { limit: 1000 })
    : getCatalogueRows(db, tenantId, { limit: 1000 }),
  // Typed-plan shadow supply: regrouped tenant records (legacy
  // catalogue product/service rows + typed plan/policy/booking).
  // Only read when BURFLOW_TYPED_PLAN_MODE != off (default off).
  // Lag jan1: async pool when wired (shadow is fire-and-forget
  // for the answering visitor but the sync bridge read stalled
  // every other visitor); sync is the exact fallback.
  typedRecords: (tenantId: string) => asyncDb
    ? getTypedRecordsAsync(asyncDb, tenantId, { limit: 2000 })
    : getTypedRecords(db, tenantId, { limit: 2000 }),
  // Per-tenant mode override (migration 031): async pool when
  // wired, sync fallback otherwise; absent row/column = env mode.
  typedPlanModeOverride: (tenantId: string) => asyncDb
    ? readTypedPlanModeOverrideAsync(asyncDb, tenantId)
    : readTypedPlanModeOverride(db, tenantId),
  featureDb: db,
  // Group D jan2: recommend/quiz catalogue read on the async
  // pool (was sync featureDb getCatalogueRows per such turn).
  featureCatalogueRows: asyncDb
    ? (tenantId: string) => getCatalogueRowsAsync(asyncDb, tenantId, { status: 'active', limit: 500 })
    : undefined,
}, sessionHandoff, unansweredRepo, widgetConfigRepo, subRepo, asyncDb));
// Whop is the sole billing provider.
app.use('/api/webhooks/whop', createWhopWebhookRoutes({ subRepo, tenantRepo, userRepo, invoiceRepo, paymentRepo, eventRepo, customerRepo }));
app.use('/api/sessions', auth, tenantGuard, createAgentChatRoutes(conversationRepo, messageRepo, sessionHandoff, leadRepo, handoffRepo, teamMemberRepo));
// Inbox workflow rules (Intercom-style triage automation).
app.use('/api/inbox-workflows', auth, tenantGuard, createInboxWorkflowRoutes({ db, conversationRepo, leadRepo, teamMemberRepo }));
app.use('/api/billing', createRateLimit({ windowMs: 60_000, max: 60 }));
app.use('/api/billing', auth, tenantGuard, createBillingRoutes(subRepo, tenantRepo, invoiceRepo, paymentRepo, eventRepo, conversationRepo, usageRepo, docRepo, asyncDb));
// Dedicated admin limiter: the dashboard polls sessions + analytics every 15s
// (≈8 req/min per tenant); 300 req/min/IP leaves ample headroom without
// exposing admin routes to public traffic.
app.use('/api/admin', createRateLimit({ windowMs: 60_000, max: 300 }));
app.use('/api/admin', auth, tenantGuard, createAdminRoutes(userRepo, tenantRepo, conversationRepo, usageRepo, kbRepo, docRepo, apiKeyRepo, analyticsRepo, subRepo, messageRepo, leadRepo, handoffRepo, kbJobQueue, { primaryDb: db, knowledgeDb, asyncDb }));

// Owner-only admin panel — full control over tenants, plans, subscriptions
app.use('/api/owner', createRateLimit({ windowMs: 60_000, max: 300 }));
app.use('/api/owner/auth', createOwnerAuthRoutes(userRepo, tenantRepo, JWT_SECRET, asyncDb));
app.use('/api/owner', createOwnerAdminRoutes(userRepo, tenantRepo, conversationRepo, usageRepo, kbRepo, docRepo, apiKeyRepo, analyticsRepo, subRepo, messageRepo, leadRepo, handoffRepo, teamMemberRepo, JWT_SECRET, signupEventRepo, db, knowledgeDb || db, widgetConfigRepo, asyncDb, { auditRepo: auditLogRepo, scanner: websiteScanner, scanRepo }));

// Subscription request routes — users request plans, owner approves
app.use('/api/billing/requests', createSubscriptionRequestRoutes(userRepo, tenantRepo, subRepo, JWT_SECRET, db, asyncDb));
app.use('/api/owner/requests', createSubscriptionRequestRoutes(userRepo, tenantRepo, subRepo, JWT_SECRET, db, asyncDb));

// Support routes — tickets, payments, inbox
app.use('/api/support', createSupportRoutes(userRepo, tenantRepo, conversationRepo, messageRepo, subRepo, widgetConfigRepo, teamMemberRepo, db, JWT_SECRET, mailer, asyncDb));

// Unified Action Inbox (dashboard bell): handoffs, booking requests,
// unanswered questions and hot-lead follow-ups in one tenant-scoped queue.
app.use('/api/admin/action-inbox', auth, tenantGuard, createActionInboxRoutes(db, asyncDb));

// Customer Activation routes
app.use('/api/admin', auth, tenantGuard, createActivationRoutes(
  unansweredRepo, clusterRepo, suggestionRepo, citationRepo, insightsRepo,
  tenantRepo, usageRepo, subRepo, conversationRepo, messageRepo, db, asyncDb,
));

// Token-protected rescan trigger (D19): mounted before session
// auth; the route itself is disabled unless BURFLOW_RESCAN_TOKEN
// is configured and only re-scans already-known tenant sites.
app.use('/api/knowledge', createRescanTriggerRoutes({
  scanner: websiteScanner,
  scanRepo,
  pageRepo: scannedPageRepo,
  chunkRepo: kbChunkRepo,
}));
// Owner catalogue conflict queue (approve/dismiss/backfill).
app.use('/api/knowledge', auth, tenantGuard, createCatalogueRoutes({
  db,
  asyncDb,
  listProductRecordChunks: (tenantId: string, limit?: number) =>
    kbChunkRepo.listProductRecordChunks(tenantId, limit),
}));
// Website Scanner routes
app.use('/api/knowledge', auth, tenantGuard, createWebsiteScannerRoutes({
  scanner: websiteScanner,
  scanRepo,
  pageRepo: scannedPageRepo,
  chunkRepo: kbChunkRepo,
  widgetConfigRepo,
}));

// Agency (sub-tenant) management routes
app.use('/api/agency', auth, tenantGuard, createAgencyRoutes({
  tenantRepo,
  jwtSecret: JWT_SECRET,
  widgetConfigRepo,
  teamRepo: teamMemberRepo,
  userRepo,
  asyncDb,
}));

// Knowledge pipeline routes (protected)
const knowledgeDeps = {
  db,
  knowledgeDb,
  subRepo,
  embeddingApiKey: configuredEmbeddingApiKey(),
    embeddingDimension: resolveEmbeddingDimension(process.env.EMBEDDING_DIMENSION),
  unansweredRepo,
  widgetConfigRepo,
  // Gate-fix E jan2: owner-entry typed sync writes on the async
  // pool when wired (same seam as the scanner callback above).
  asyncDb,
};
app.use('/api/knowledge', createRateLimit({ windowMs: 60_000, max: 30 }));
app.use('/api/knowledge', auth, tenantGuard, createKnowledgeRoutes(knowledgeDeps));

// ─── KB Crawl Job Status ──────────────────────────────────────────
// Lightweight endpoint for the frontend to poll crawl job progress after
// signup.  Returns the same shape whether the job is pending, running,
// completed, or failed.
app.get('/api/knowledge/crawl-jobs/:jobId', auth, tenantGuard, (req: Request, res: Response) => {
  const err = validateUUID(req.params.jobId, 'jobId');
  if (err) return res.status(400).json({ error: err.message, field: err.field });
  // security121: tenant-scoped read — a foreign job id never loads
  // its payload/result/error before the ownership verdict.
  const job = kbJobQueue.getById(req.params.jobId, req.user?.tenantId);
  if (!job) {
    return res.status(404).json({ error: 'Job not found' });
  }
  res.json({
    jobId: job.id,
    status: job.status,
    websiteUrl: job.websiteUrl,
    progress: job.status === 'completed' ? job.result : null,
    error: job.errorMessage,
    createdAt: job.createdAt,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
  });
});

app.get('/api/knowledge/crawl-jobs', auth, tenantGuard, (req: Request, res: Response) => {
  if (!req.user?.tenantId) return res.status(401).json({ error: 'Tenant context required' });
  const jobs = kbJobQueue.listByTenant(req.user.tenantId, 20);
  res.json({ jobs });
});

// Onboarding routes
const onboardingDeps = { onboardingRepo, conversationRepo, messageRepo, usageRepo, docRepo };
app.use('/api/onboarding', auth, tenantGuard, createOnboardingRoutes(onboardingRepo, conversationRepo, messageRepo, usageRepo, docRepo, userRepo, JWT_SECRET, kbRepo, widgetConfigRepo, tenantRepo, asyncDb));

// ─── Enterprise Routes ──────────────────────────────────────────

// Team Management. Invitation accept is mounted first with auth only:
// a team-only invitee has no tenant claim for the guard to verify yet
// (the handler still requires the signed-in account to be the invitee).
app.use('/api/team', auth, createInvitationAcceptRoutes(teamMemberRepo, invitationRepo, activityRepo, tenantRepo, userRepo, subRepo, asyncDb));
app.use('/api/team', auth, tenantGuard, requireVerifiedForPersistence(userRepo), createTeamRoutes(teamMemberRepo, invitationRepo, activityRepo, tenantRepo, userRepo, subRepo, asyncDb, { leadRepo, conversationRepo, handoff: sessionHandoff }));

// Audit Log
app.use('/api/audit', auth, tenantGuard, createAuditRoutes(auditLogRepo));

// ─── Omnichannel: WhatsApp Business API ──────────────────────────
// Mounted BEFORE the protected /api/webhooks routes below — Meta's
// webhook verification + event delivery must NOT pass auth middleware.
// Fail closed: no demo/default tenant fallback. Without an explicit
// WHATSAPP_TENANT_ID + WHATSAPP_PHONE_NUMBER_ID mapping, inbound
// WhatsApp webhooks are dropped by the route, never routed to demo.
const whatsappTenantId = (process.env.WHATSAPP_TENANT_ID || '').trim() || undefined;
app.use('/api/webhooks/whatsapp', createWhatsAppRoutes({
  conversationRepo,
  messageRepo,
  usageRepo,
  kbProvider: chatKbProvider,
  // leadRepo is required for WhatsApp STOP recording and multi-turn
  // booking draft restore; without it both silently no-oped in prod.
  // notifyLeadCaptured = same resolver as chat (tenant email + team
  // fallback + Settings toggle/Slack); raw widget config alone left
  // default tenants with no WhatsApp lead alert at all.
  leadOptions: { leadService, leadRepo, webhookRepo, webhookDeliveryRepo, notifyLeadCaptured, getNotificationConfig: (tenantId) => widgetConfigRepo.get(tenantId) },
  widgetConfigRepo,
  // Tenant currency (slice A dec30): explicit tenants.currency for
  // answer-template formatting; null = KB detection in the brain.
  getTenantCurrency: async (tenantId: string) => {
    const tenant = asyncDb && typeof tenantRepo.findByIdAsync === 'function'
      ? await tenantRepo.findByIdAsync(asyncDb, tenantId)
      : tenantRepo.findById(tenantId);
    return tenant?.currency ?? null;
  },
  // lat0253: WhatsApp lead reads/writes ride the async pool (chat
  // got this in lat0153; the WhatsApp mount never received the pool).
  asyncDb,
  whatsappClient: (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim() && (process.env.WHATSAPP_TOKEN || '').trim()
    ? new WhatsAppClient({ phoneNumberId: (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim(), token: (process.env.WHATSAPP_TOKEN || '').trim() })
    : new WhatsAppClient(),
  tenantId: whatsappTenantId,
  phoneNumberId: (process.env.WHATSAPP_PHONE_NUMBER_ID || '').trim() || undefined,
  // Same conversation quota as the widget chat guard; WhatsApp turns
  // previously bypassed the plan limit entirely. lat0353: the
  // subscription + usage reads ride the async pool when wired
  // (exact sync fallback otherwise; unlimited still short-circuits
  // before the usage read, as the sync closure did).
  checkConversationQuota: async (tenantId: string) => {
    if (isQuotaExemptDemoTenant(tenantId)) return true;
    const sub = asyncDb && typeof subRepo.findByTenantAsync === 'function'
      ? await subRepo.findByTenantAsync(asyncDb, tenantId)
      : subRepo.findByTenant(tenantId);
    const plan = effectivePlanId(sub);
    const limit = getPlanConfig(plan).conversationLimit;
    if (isUnlimited(limit)) return true;
    const used = asyncDb && typeof usageRepo.getCurrentMonthConversationsAsync === 'function'
      ? await usageRepo.getCurrentMonthConversationsAsync(asyncDb, tenantId)
      : usageRepo.getCurrentMonthConversations(tenantId);
    return used < limit;
  },
}));

// Webhooks
app.use('/api/webhooks', auth, tenantGuard, requireVerifiedForPersistence(userRepo), createWebhookRoutes(webhookRepo, webhookDeliveryRepo, auditLogRepo));

// Leads
app.use('/api/leads', auth, tenantGuard, createLeadRoutes(leadRepo, webhookRepo, webhookDeliveryRepo, conversationRepo, tenantRepo, db, asyncDb));

// Store order feed ingest (real "bought" signal): staff JWT or
// write-permission API key only — never the public widget token, or
// any visitor could forge purchases. Mounted before the JWT-only
// analytics mount below so API-key callers reach it; the exact path
// keeps it from shadowing the other analytics routes. No checkout /
// payment handling: the tenant's own store reports completed orders.
// Two limiter buckets (security11): the pre-auth bucket keys on IP
// only — it previously also read req.tenantId, which auth had not
// set yet, so the tenant part was always empty and one tenant's
// write key rotating source IPs had no per-tenant ingest cap. The
// post-auth bucket keys on the verified tenant alone (same 300/min),
// so IP rotation cannot mint fresh buckets for a compromised key.
app.use('/api/analytics/order-events', createRateLimit({
  windowMs: 60_000,
  max: 300,
  keyFn: (req) => `order-feed-ip:${req.ip || 'unknown'}`,
}), serverToServerAuth(JWT_SECRET, apiKeyRepo, tenantRepo, userRepo, asyncDb), tenantGuard, createRateLimit({
  windowMs: 60_000,
  max: 300,
  keyFn: (req) => `order-feed-tenant:${req.tenantId || 'unknown'}`,
}), createOrderFeedRoutes(db));

// Analytics
const analyticsService = new AnalyticsService(db);
// Dashboard polling can hit analytics endpoints every 15s per tenant — allow
// 300 req/min (5/s) so a busy dashboard never trips the 429 path.
app.use('/api/analytics', createRateLimit({ windowMs: 60_000, max: 300, keyFn: (req) => `analytics:${req.ip || 'unknown'}` }));
app.use('/api/analytics', auth, tenantGuard, createAnalyticsRoutes(analyticsService, db));

// Copilot drafts, SLA + presence, follow-up autopilot, channel hub, ROI reports
const autopilotDeps = { tenantRepo, conversationRepo, messageRepo, leadRepo, widgetConfigRepo, db, userRepo, asyncDb, clusterRepo };
app.use('/api/autopilot', createRateLimit({ windowMs: 60_000, max: 300, keyFn: (req) => `autopilot:${req.ip || 'unknown'}` }));
app.use('/api/autopilot', auth, tenantGuard, createCopilotAutopilotRoutes(autopilotDeps));

// Trust Center
app.use('/api/trust', auth, tenantGuard, createTrustRoutes(uptimeRepo, securityRepo, incidentRepo, complianceRepo, dpaRepo, subprocessorRepo));

// ─── Liveness & Readiness Probes (Docker/Kubernetes) ───────────
// Standardized endpoints: /health (liveness), /ready + /health/ready
// (readiness w/ DB check), /live + /health/live (k8s alias),
// /health/detailed (full dependency report). Mounted at both / and
// /api so legacy probes keep working. MUST stay before the hardening
// routes: hardening also defines /health/detailed and /health/ready
// backed by a sync-bridge SELECT 1, which blocks the event loop and
// queues behind a stalled bridge op — shadowing the async-pool probe
// health.ts exists to provide. A probe must never freeze the process
// it is probing (load/observability hunt 2026-12-21).
app.use(createHealthRoutes(db, { asyncDb }));
app.use('/api', createHealthRoutes(db, { asyncDb }));

// Production Hardening (debug; its health paths are shadowed above)
app.use('/api', createHardeningRoutes(() => [
  { name: 'database', check: () => {
    const start = performance.now();
    try { db.prepare('SELECT 1').get(); return { status: 'healthy', latencyMs: Math.round(performance.now() - start) }; }
    catch (err: any) { return { status: 'unavailable', latencyMs: Math.round(performance.now() - start), error: err.message }; }
  }},
  { name: 'metrics', check: () => {
    const start = performance.now();
    try { void metrics.getCounter('http.requests'); return { status: 'healthy', latencyMs: Math.round(performance.now() - start) }; }
    catch (err: any) { return { status: 'unavailable', latencyMs: Math.round(performance.now() - start), error: err.message }; }
  }},
]));

// Public marketing sitemap (base URL from SITE_URL env, default https://bur-flow.vercel.app)
app.use(createSitemapRoutes());

// ─── 404 / 405 (JSON, with Allow) ─────────────────────────────
// Unmatched routes previously fell through to Express' HTML error
// page; wrong-method requests on known paths now get 405 + Allow.
app.use(createNotFoundHandler(app));

// ─── Global Error Handler ─────────────────────────────────────
app.use((err: any, req: Request, res: Response, next: NextFunction) => {
  metrics.increment('http.errors');
  errorHandler(err, req, res, next);
});

// ─── Graceful Shutdown ────────────────────────────────────────
let server: ReturnType<typeof app.listen> | null = null;
let reminderSchedulerTimer: NodeJS.Timeout | null = null;
let autopilotSchedulerTimer: NodeJS.Timeout | null = null;
let refreshTokenCleanup: RefreshTokenCleanupHandle | null = null;
let bootKnowledgeCheck: BootHealthCheckHandle | null = null;
let shuttingDown = false;
let shutdownExitCode = 0;
function shutdown(signal: string) {
  // A second signal (or an uncaught exception during shutdown) must
  // not re-enter: db.close()/server.close() twice can throw inside
  // the shutdown path and mask the original exit. An uncaught
  // exception still upgrades the exit code to failure.
  if (signal === 'UNCAUGHT_EXCEPTION') shutdownExitCode = 1;
  if (shuttingDown) return;
  shuttingDown = true;
  // Ops 0353: SIGTERM is the normal platform stop — a drained API
  // exits 0, not 1 (see utils/shutdown-exit.ts).
  shutdownExitCode = shutdownExitCodeFor(signal);
  logger.info({ signal }, 'Shutting down gracefully');
  // Ops 2253: stops are best-effort (orchestrator twin, ops 1053).
  // A bare throwing stop escaped the signal handler with
  // shuttingDown already true, so the uncaughtException re-entry
  // no-opped and the process never drained or exited until the
  // supervisor SIGKILLed it.
  bestEffortShutdownSteps(
    [
      { name: 'kbIndex', run: () => kbIndexWorker.stop() },
      { name: 'webhookDelivery', run: () => webhookDeliveryWorker.stop() },
      { name: 'bookingReminders', run: () => { if (reminderSchedulerTimer) clearInterval(reminderSchedulerTimer); } },
      { name: 'autopilot', run: () => { if (autopilotSchedulerTimer) clearInterval(autopilotSchedulerTimer); } },
      { name: 'refreshTokenCleanup', run: () => refreshTokenCleanup?.stop() },
      { name: 'bootKnowledgeCheck', run: () => bootKnowledgeCheck?.stop() },
      { name: 'knowledgeWalCheckpoint', run: () => knowledgeWalCheckpoint?.stop() },
    ],
    (name, err) => logger.error({ err, step: name }, 'Shutdown step failed — continuing drain'),
  );
  markBackgroundJob('kbIndex', 'stopped');
  markBackgroundJob('webhookDelivery', 'stopped');
  markBackgroundJob('bookingReminders', 'stopped');
  markBackgroundJob('autopilot', 'stopped');
  markBackgroundJob('refreshTokenCleanup', 'stopped');
  // Ops 2253: one store-close seam for every exit path. The
  // force-exit used to exit 1 without closing db/knowledgeDb,
  // leaving both WALs un-checkpointed exactly when in-flight work
  // was cut (orchestrator closes its stores there, ops 2053), and
  // the drained path fire-and-forgot the async pool close
  // immediately before process.exit, so pool.end() never ran.
  // Sync closes are instant and run even on force; the async
  // close is awaited bounded on the drained/no-server paths.
  let storesClosed = false;
  const closeSyncStores = () => {
    if (storesClosed) return;
    storesClosed = true;
    try { db.close(); } catch { /* already closed */ }
    // Ops 1953: close the knowledge SQLite too — it was never closed,
    // so graceful shutdown left its WAL un-checkpointed on disk.
    try { knowledgeDb?.close(); } catch { /* already closed */ }
  };
  const closeStoresAndExit = (code: number) => {
    void closeAsyncStoreBounded(
      asyncDb ? () => asyncDb.close() : null,
      2_000,
      (err) => logger.error({ err }, 'Async database close failed during shutdown'),
    ).then((outcome) => {
      if (outcome === 'timed-out') {
        logger.error('Async database close timed out during shutdown — exiting anyway');
      }
      closeSyncStores();
      logger.info('Database connections closed');
      process.exit(code);
    });
  };
  const forceExit = setTimeout(() => {
    // Ops 0453: drain timed out — in-flight work is being cut, so
    // this is a failed shutdown (exit 1, like the orchestrator
    // twin), not the clean SIGTERM 0 shutdownExitCode carries.
    logger.error('Forcing shutdown — drain timed out, in-flight work cut');
    closeSyncStores();
    process.exit(1);
  }, 10000).unref();
  if (server) {
    // Drop idle pooled keep-alive sockets now; close() alone waits on
    // them (65s keep-alive) until the force-exit cuts in-flight work.
    closeHttpServerGracefully(server, () => {
      clearTimeout(forceExit);
      closeStoresAndExit(shutdownExitCode);
    });
  } else {
    clearTimeout(forceExit);
    closeStoresAndExit(shutdownExitCode);
  }
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// ─── Unhandled Rejection & Uncaught Exception ────────────────────
process.on('unhandledRejection', (reason: any) => {
  // Log loudly but stay up: one stray rejection (webhook worker, KB job,
  // deferred chat bookkeeping) must not take the whole API down — while
  // the instance restarts, every widget visitor gets a Render 502 page
  // (eval Q18). uncaughtException below still shuts down, since process
  // state is unknown after a synchronous throw escapes.
  logger.error({ err: reason }, 'Unhandled promise rejection — logged, process staying up');
});
process.on('uncaughtException', (err: Error) => {
  logger.error({ err }, 'Uncaught exception — shutting down');
  shutdown('UNCAUGHT_EXCEPTION');
});

export { app, db, logger };

if (require.main === module) {
  server = app.listen(PORT, () => {
    // Proxy-safe keep-alive (see http-server.ts): Node's 5s default
    // lets Vercel/Render pooled sockets go stale under the proxy,
    // surfacing as visitor-facing 502s that never reach Express.
    // Set on 'listening', before any connection is accepted.
    logger.info(
      configureHttpServer(server!, {
        onClientError: (err) => logger.warn({ err }, 'HTTP clientError (malformed/aborted connection)'),
      }),
      'HTTP keep-alive timeouts configured',
    );
    logger.info({ port: PORT, env: process.env.NODE_ENV || 'development' }, 'SaaS API started');
    // Ops 0853: guarded sweep — a throwing cleanup (bridge stall /
    // locked DB) logs instead of escaping the timer as
    // uncaughtException and shutting the API down. Ops 1753: the
    // failure also retries with backoff and records into the
    // background-jobs registry, so a persistent DELETE failure
    // degrades /health/detailed instead of accumulating expired
    // rows behind a green health check.
    refreshTokenCleanup = startRefreshTokenCleanup(
      () => refreshTokenRepo.cleanExpired(),
      (err) => logger.error({ err }, 'Refresh-token cleanup failed — retrying with backoff'),
    );
    markBackgroundJob('refreshTokenCleanup', 'running');

    // C4: Startup health check — alert when tenants have active widgets but 0 knowledge chunks.
    // Deferred + yielding (latency-0432): this loop is several sync
    // bridge ops per tenant and used to run synchronously inside the
    // listen callback, freezing the first health/chat requests after
    // a cold wake. Maintenance, not readiness — schedule it past the
    // first-request window (see utils/boot-health-check.ts).
    // Ops 1853: a failed attempt retries with bounded backoff and
    // records checks.bootKnowledge instead of losing the empty-
    // knowledge self-heal silently for the process lifetime.
    bootKnowledgeCheck = scheduleBootKnowledgeHealthCheck({
      listTenants: () =>
        db.prepare('SELECT id, name FROM tenants').all() as Array<{ id: string; name: string }>,
      getWidgetConfig: (tenantId) => widgetConfigRepo.get(tenantId),
      // kb_chunks lives on the primary db; snapshots on the knowledge db.
      countChunks: (tenantId) => countTenantKnowledgeChunks(db, knowledgeDb, tenantId),
      resolveWebsiteUrl: (tenant, config) => {
        let websiteUrl: string | null = null;
        try {
          const row = db.prepare('SELECT primary_website FROM onboarding_progress WHERE tenant_id = ?').get(tenant.id) as any;
          websiteUrl = row?.primary_website || null;
        } catch { /* onboarding table may be absent */ }
        if (!websiteUrl) {
          try {
            const row = db.prepare(
              "SELECT source_url FROM kb_documents WHERE tenant_id = ? AND source_url LIKE 'http%' ORDER BY created_at DESC LIMIT 1",
            ).get(tenant.id) as any;
            websiteUrl = row?.source_url || null;
          } catch { /* kb_documents may be absent */ }
        }
        if (!websiteUrl && config.allowedDomains?.length) {
          websiteUrl = config.allowedDomains[0];
        }
        return websiteUrl;
      },
      enqueueReindex: (tenant, websiteUrl) =>
        enqueueReindexIfKnowledgeEmpty({
          primaryDb: db, tenantId: tenant.id, websiteUrl, queue: kbJobQueue,
        }),
      warn: (message) => console.warn(message),
      error: (err, message, tenantId) =>
        logger.error(tenantId ? { err, tenantId } : { err }, message),
    });

    try {
      webhookDeliveryWorker.start();
      markBackgroundJob('webhookDelivery', 'running', () => webhookDeliveryWorker.isRunning());
      // Due-delivery backlog age (ops 1232): fresh heartbeat alone
      // masks intake beating the sequential drain. Counts/age only.
      markBackgroundJobBacklogProbe('webhookDelivery', () => {
        const backlog = webhookDeliveryRepo.dueDeliveryBacklog();
        return {
          dueCount: backlog.dueCount,
          oldestDueAtMs: backlog.oldestDueAt ? Date.parse(backlog.oldestDueAt) : null,
        };
      });
      logger.info('Webhook delivery worker started');
    } catch (err) {
      markBackgroundJob('webhookDelivery', 'failed_to_start');
      logger.error({ err }, 'Webhook delivery worker failed to start (non-fatal)');
    }

    // Hourly autopilot tick: queue due follow-ups (approval still required
    // to send) and email ROI reports whose schedule is due.
    try {
      autopilotSchedulerTimer = startAutopilotScheduler({
        ...autopilotDeps,
        listTenantIds: () => tenantRepo.listIds(),
        // latency-1653: hourly tick tenant enumeration rides the
        // async pool when complete; absent seam = exact sync list.
        listTenantIdsAsync: asyncDb
          && typeof (asyncDb as any).query === 'function'
          && typeof tenantRepo.listIdsAsync === 'function'
          ? () => tenantRepo.listIdsAsync(asyncDb)
          : undefined,
      });
      // Null timer = AUTOPILOT_SCHEDULER=off: disabled, not "started".
      markBackgroundJob('autopilot', autopilotSchedulerTimer ? 'running' : 'disabled');
      logger.info(autopilotSchedulerTimer
        ? 'Autopilot scheduler started'
        : 'Autopilot scheduler disabled via AUTOPILOT_SCHEDULER=off');
    } catch (err) {
      markBackgroundJob('autopilot', 'failed_to_start');
      logger.error({ err }, 'Autopilot scheduler failed to start (non-fatal)');
    }

    // Booking reminder scheduler: every 5 minutes, send due email
    // reminders (24h/1h before confirmed slots, booking timezone) for
    // visitors with recorded booking consent. Skips honestly when
    // email is not configured; REMINDER_SCHEDULER=off disables.
    try {
      reminderSchedulerTimer = startReminderScheduler({
        leadRepo,
        // sup1432: the 5-min tick's per-tenant 50-page lead scan
        // rides the async pool when complete; absent seam =
        // dispatch's exact sync scan. A pool error is caught per
        // tenant in runReminderDispatchAllTenants (logged, next
        // tenant still runs), never a sync retry.
        searchLeadsAsync: asyncDb
          && typeof (asyncDb as any).get === 'function'
          && typeof (asyncDb as any).query === 'function'
          && typeof leadRepo.searchLeadsAsync === 'function'
          ? (tenantId, params) => leadRepo.searchLeadsAsync(
            asyncDb, tenantId,
            params as Parameters<typeof leadRepo.searchLeads>[1])
          : undefined,
        // sup1632: claim/outcome/patch CAS merges ride the pool
        // when complete; absent seam = exact sync merge.
        mergeLeadMetadataAsync: asyncDb
          && typeof (asyncDb as any).get === 'function'
          && typeof (asyncDb as any).run === 'function'
          && typeof leadRepo.mergeLeadMetadataAsync === 'function'
          ? (leadId, tenantId, mutate) => leadRepo.mergeLeadMetadataAsync(
            asyncDb, leadId, tenantId, mutate)
          : undefined,
        send: (payload) => getEmailService().send(payload),
        emailConfigured: isEmailConfigured,
        replyToForTenant: (tenantId) =>
          widgetConfigRepo.get(tenantId)?.notificationEmail
          || tenantRepo.findById(tenantId)?.notificationEmail,
        businessNameForTenant: (tenantId) => tenantRepo.findById(tenantId)?.name,
        listTenantIds: () => tenantRepo.listIds(),
        // latency-1653: 5-min tick tenant enumeration rides the
        // async pool when complete; absent seam = exact sync list.
        // A pool error hits the tick catch (logged, next tick
        // retries), never a sync retry on the bridge.
        listTenantIdsAsync: asyncDb
          && typeof (asyncDb as any).query === 'function'
          && typeof tenantRepo.listIdsAsync === 'function'
          ? () => tenantRepo.listIdsAsync(asyncDb)
          : undefined,
      });
      markBackgroundJob('bookingReminders', reminderSchedulerTimer ? 'running' : 'disabled');
      // Due-reminder backlog age (ops 1632): fresh tick heartbeat
      // alone masks due reminders expiring unsent (email
      // unconfigured / flood ceiling / provider retry). The probe
      // reads the tick's own last-scan snapshot — no health-time
      // lead scan. Counts/age only.
      markBackgroundJobBacklogProbe('bookingReminders', () => bookingReminderBacklog());
      if (reminderSchedulerTimer) {
        logger.info(
          { emailConfigured: isEmailConfigured() },
          isEmailConfigured()
            ? 'Booking reminder scheduler started'
            : 'Booking reminder scheduler started but email is not configured — due reminders will be skipped and left queued');
      }
    } catch (err) {
      markBackgroundJob('bookingReminders', 'failed_to_start');
      logger.error({ err }, 'Booking reminder scheduler failed to start (non-fatal)');
    }

    // Start the background KB index worker (polls kb_jobs table)
    try {
      kbIndexWorker.start();
      markBackgroundJob('kbIndex', 'running', () => kbIndexWorker.isRunning());
      // Due-job backlog age (ops 1432): fresh poll heartbeat alone
      // masks wedged concurrency slots / intake beating the drain.
      // Counts/age only.
      markBackgroundJobBacklogProbe('kbIndex', () => {
        const backlog = kbIndexWorker.getQueue().dueJobBacklog();
        return {
          dueCount: backlog.dueCount,
          oldestDueAtMs: backlog.oldestDueAt ? Date.parse(backlog.oldestDueAt) : null,
        };
      });
      logger.info('KB index worker started');
    } catch (err) {
      markBackgroundJob('kbIndex', 'failed_to_start');
      logger.error({ err }, 'KB index worker failed to start (non-fatal)');
    }
  });
  // Ops 0953: a runtime accept error after listening is log-only,
  // but a listen failure (EADDRINUSE/EACCES) means this process will
  // never answer a request while staying alive on its DB pool /
  // bridge worker — the supervisor never sees a child death and
  // never restarts it. Exit 1 so the restart path engages; nothing
  // is listening yet, so there is no drain to run.
  guardServerListenErrors(server, {
    onError: (err) => logger.error({ err, port: PORT }, 'HTTP server error'),
    onFatal: (err) => {
      logger.error({ err, port: PORT }, 'HTTP server failed to listen — exiting for supervisor restart');
      process.exit(1);
    },
  });
}
