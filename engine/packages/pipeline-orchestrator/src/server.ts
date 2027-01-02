import express from 'express';
import { runPipeline, PipelineDeps } from './pipeline';
import { authenticateRequest, requireRole, TenantRegistryRole } from './auth';
import { SqliteTenantRegistry, registryApiKeyCan, normalizeRegistryPermissions } from '@conversation-engine/tenant-registry';
import { SqliteSessionStore, isValidSessionId } from '@conversation-engine/session-store';
import { FileConfigStore, defaultTenantConfig } from '@conversation-engine/config-store';
import { SqliteDedupStore } from '@conversation-engine/dedup-store';
import { EnvVault } from '@conversation-engine/secrets-vault';
import { TripWireEngine, loadPatternFile } from '@conversation-engine/trip-wire';
import { InputGuardrailEngine, CircuitBreaker, NoopProvider } from '@conversation-engine/input-guardrail';
import { PiiDetector } from '@conversation-engine/pii-detector';
import { OutputGuardrailEngine, CircuitBreaker as OutputCircuitBreaker, NoopProvider as OutputNoopProvider } from '@conversation-engine/output-guardrail';
import { GroundingVerifier } from '@conversation-engine/grounding-verifier';
import { existsSync, mkdirSync } from 'fs';
import { randomUUID } from 'crypto';
import { join } from 'path';
import { createLogger, generateRequestId, runWithContext, RequestContext, createContextLogger, metrics } from '@conversation-engine/logger';
import { enrichWithConversationIntelligence } from './conversation-intelligence';
import { shutdownExitCodeFor } from './shutdown-exit';
import { createChatStreamHandler } from './chat-stream';
import { createInternalAuth } from './internal-auth';
import {
  createFixedWindowLimiter, validatePipelineSignup, validatePipelineLogin,
  PIPELINE_AUTH_LIMITS, DUMMY_PASSWORD_HASH,
} from './auth-hardening';
import { ResponseGenerator } from '@conversation-engine/response-generator';
import { resolveLlmBaseUrl, resolveEnvPath, configureSqliteWalConnection, startSqliteWalCheckpointing, closeSqliteStoresBestEffort } from '@conversation-engine/core-types';
import { createAdminRouter } from './admin-api';
import { AdminStore } from './admin-store';
import {
  ContentNormalizer, ContentChunker, createEmbeddingProviderFromEnv, embeddingRetrievalMode,
  SqliteVectorStore, SqliteKnowledgeStore, KnowledgePipeline,
  TextParser, MarkdownParser, HtmlParser, FaqParser, CsvFaqParser, PdfParser, DocxParser, WebsiteCrawler,
} from '@conversation-engine/knowledge-pipeline';
import { KnowledgeAdminStore } from './knowledge-admin-store';
import { createKnowledgeAdminRouter } from './knowledge-admin-api';
import { KnowledgeWorker } from './knowledge-worker';
import { KnowledgeRetriever } from '@conversation-engine/knowledge-pipeline';
import { createPrimaryDatabase, assertSaaSMigrationsApplied, UserRepository, TenantRepository, generateToken, generateVerificationToken, comparePasswordAsync, WebsiteScanRepository, ScannedPageRepository, KnowledgeBaseRepository, KbDocumentRepository, KbChunkRepository, syncCatalogueFromTexts, syncCatalogueFromTextsAsync, syncTypedRecordsFromTexts, syncTypedRecordsFromTextsAsync, createAsyncDatabase, ensureCatalogueSchema } from '@conversation-engine/saas-core';
import { createWebsiteScanScheduler } from './scheduler';
import { backgroundLoopStatuses } from './background-loops';
import { guardServerListenErrors } from './http-listen-guard';
import { usableBrainApiKey } from '@conversation-engine/conversation-orchestrator';

const logger = createLogger('pipeline-orchestrator');
const PORT = parseInt(process.env.PORT || '3456', 10);
if (isNaN(PORT) || PORT < 1 || PORT > 65535) {
  throw new Error('PORT must be a valid port number (1-65535)');
}
const DATA_DIR = resolveEnvPath(process.env.DATA_DIR, join(__dirname, '..', '..', '..', 'data'));

// Production guard: reject development-only configurations. Keyed off
// "not explicit development/test" (raw env, not the display default
// below) so an unset/typo'd NODE_ENV on a deployed box still warns.
const NODE_ENV = process.env.NODE_ENV || 'development';
const normalizedNodeEnv = (process.env.NODE_ENV || '').trim().toLowerCase();
if (normalizedNodeEnv !== 'development' && normalizedNodeEnv !== 'test' && embeddingRetrievalMode() !== 'hybrid') {
  // Honest degradation, not a boot failure and never mock vectors:
  // retrieval runs keyword (BM25) only until a key is configured.
  logger.warn('No OPENROUTER_API_KEY/OPENAI_API_KEY: knowledge retrieval is keyword (BM25) only, not hybrid');
}

const MESSAGE_MAX_LENGTH = 4000; // visitor message cap, matches saas-api MESSAGE_MAX

function validateChatInput(body: any): { errors: string[]; message: string; sessionId: string } {
  const errors: string[] = [];
  const { message, sessionId } = body || {};

  if (!message) {
    errors.push('message is required');
  } else if (typeof message !== 'string') {
    errors.push('message must be a string');
  } else if (message.length > MESSAGE_MAX_LENGTH) {
    errors.push(`message must be at most ${MESSAGE_MAX_LENGTH} characters`);
  }

  if (sessionId !== undefined && sessionId !== null && sessionId !== '') {
    if (typeof sessionId !== 'string') {
      errors.push('sessionId must be a string');
    } else if (!isValidSessionId(sessionId)) {
      errors.push('sessionId must be a valid UUID or session_* identifier');
    }
  }

  return { errors, message: message || '', sessionId: sessionId || '' };
}

if (!existsSync(DATA_DIR)) mkdirSync(DATA_DIR, { recursive: true });

const tenantRegistry = new SqliteTenantRegistry(join(DATA_DIR, 'tenant-registry.db'));
const sessionStore = new SqliteSessionStore(join(DATA_DIR, 'sessions.db'));
const adminStore = new AdminStore(join(DATA_DIR, 'admin.db'));
const llmBaseUrl = resolveLlmBaseUrl(process.env.LLM_BASE_URL, undefined)
  || resolveLlmBaseUrl(process.env.OPENAI_BASE_URL, undefined);
if (llmBaseUrl) logger.info({ llmBaseUrl }, 'Using custom LLM base URL');
const responseGenerator = new ResponseGenerator({ llmBaseUrl, fallbackResponse: 'I appreciate your patience. Let me connect you with a specialist who can help further.' });
const configStore = new FileConfigStore(join(DATA_DIR, 'configs'));
const dedupStore = new SqliteDedupStore(join(DATA_DIR, 'dedup.db'));
const vault = new EnvVault('LLM_');

// Startup validation: trip-wire patterns must load successfully
// Initialize safety modules
let tripWire: TripWireEngine;
try {
  const patternsPath = join(__dirname, '..', '..', '..', 'packages', 'trip-wire', 'patterns', 'base.json');
  const basePatterns = loadPatternFile(patternsPath);
  tripWire = new TripWireEngine(basePatterns);
  logger.info({ version: tripWire.getVersion(), patternCount: basePatterns.patterns.length }, 'Trip-wire patterns loaded');
} catch (err) {
  logger.error({ err }, 'FATAL: Failed to load trip-wire patterns. Engine cannot start.');
  process.exit(1);
}

const inputGuardrail = new InputGuardrailEngine(new NoopProvider(), new CircuitBreaker(3, 30000), 3000);
const outputGuardrail = new OutputGuardrailEngine(new OutputNoopProvider(), new OutputCircuitBreaker(3, 30000), 3000);
const piiDetector = new PiiDetector();
const groundingVerifier = new GroundingVerifier(piiDetector);

// ─── Knowledge Pipeline ────────────────────────────────────────
const knowledgeDbPath = join(DATA_DIR, 'knowledge.db');
const knowledgeDb = new (require('better-sqlite3'))(knowledgeDbPath);
// Ops 2053: same shared WAL config + checkpoint interval as every
// other orchestrator store (was journal_mode/busy_timeout only).
configureSqliteWalConnection(knowledgeDb);
const knowledgeWalCheckpoint = startSqliteWalCheckpointing(knowledgeDb);

const knowledgeNormalizer = new ContentNormalizer();
const knowledgeChunker = new ContentChunker();
const knowledgeEmbedder = createEmbeddingProviderFromEnv();
const knowledgeVectorStore = new SqliteVectorStore(knowledgeDb, 1536);
const knowledgeSnapshotStore = new SqliteKnowledgeStore(knowledgeDb);
const knowledgePipeline = new KnowledgePipeline(
  knowledgeNormalizer,
  knowledgeChunker,
  knowledgeEmbedder,
  knowledgeVectorStore,
  knowledgeSnapshotStore,
  knowledgeDb,
);
knowledgePipeline.registerParser(new TextParser());
knowledgePipeline.registerParser(new MarkdownParser());
knowledgePipeline.registerParser(new HtmlParser());
knowledgePipeline.registerParser(new FaqParser());
knowledgePipeline.registerParser(new CsvFaqParser());
knowledgePipeline.registerParser(new PdfParser());
knowledgePipeline.registerParser(new DocxParser());

const knowledgeAdminStore = new KnowledgeAdminStore(knowledgeDb);
const knowledgeWorker = new KnowledgeWorker(knowledgePipeline, knowledgeAdminStore);
const knowledgeRetriever = new KnowledgeRetriever(knowledgeEmbedder, knowledgeVectorStore);

// Start the knowledge worker (polls queue every 5s)
knowledgeWorker.start();
logger.info('Knowledge worker started');

// Seed default test tenant if SEED_DEMO=true — only in an explicit
// development/test env. Keying off `!== 'production'` failed open when
// NODE_ENV was unset/typo'd on a deployed box, where a copied dev flag
// would register a demo tenant + API key in the live tenant registry.
const seedDemoEnv = (process.env.NODE_ENV || '').trim().toLowerCase();
if (process.env.SEED_DEMO === 'true' && seedDemoEnv !== 'development' && seedDemoEnv !== 'test') {
  logger.error('SEED_DEMO=true ignored outside development — demo tenant seeding is disabled there');
} else if (process.env.SEED_DEMO === 'true') {
  async function seedDefaults(): Promise<void> {
    const tenant = await tenantRegistry.lookupTenant('demo-tenant');
    if (!tenant) {
      const demoKey = process.env.DEMO_API_KEY;
      if (!demoKey) {
        logger.warn('SEED_DEMO=true but DEMO_API_KEY not set — skipping seed');
        return;
      }
      tenantRegistry.seedTenant('demo-tenant', 'active');
      tenantRegistry.seedApiKey('demo-tenant', demoKey, 'demo');
      const config = defaultTenantConfig('demo-tenant');
      config.llm.systemPrompt = 'You are a helpful customer support assistant for a demo company.';
      await configStore.saveVersion('demo-tenant', config, 'system', 'initial seed');
      logger.info('Seeded demo-tenant with API key [REDACTED]');
    }
  }
  seedDefaults().catch((err) => logger.error({ err }, 'Seed failed'));
}

// Usable-key rule (ops 2032): a blank/placeholder/quoted LLM_API_KEY
// is not configured — raw truthiness reported vault health
// 'healthy' while every pipeline LLM call failed auth; a wrapped
// real key is trimmed before use.
const deps: PipelineDeps = { tenantRegistry, sessionStore, configStore, dedupStore, vault, llmApiKey: usableBrainApiKey(process.env.LLM_API_KEY) ?? undefined, tripWire, inputGuardrail, piiDetector, outputGuardrail, groundingVerifier, responseGenerator, knowledgeRetriever };

const app: express.Express = express();
app.use(express.json({ limit: '1mb' }));

// ─── Root Route (HTML Dashboard) ──────────────────────────────
app.get('/', (_req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>Pipeline Orchestrator</title>
  <style>
    *{margin:0;padding:0;box-sizing:border-box}
    body{font-family:system-ui,-apple-system,sans-serif;background:#0f172a;color:#e2e8f0;min-height:100vh;display:flex;flex-direction:column;align-items:center;padding:3rem 1rem}
    h1{font-size:2rem;margin-bottom:.5rem;color:#f8fafc}
    .sub{color:#94a3b8;margin-bottom:2rem;font-size:1.1rem}
    .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:1rem;max-width:900px;width:100%}
    .card{background:#1e293b;border:1px solid #334155;border-radius:12px;padding:1.5rem;transition:border-color .2s}
    .card:hover{border-color:#3b82f6}
    .card h3{color:#3b82f6;margin-bottom:.5rem;font-size:1rem}
    .method{display:inline-block;padding:2px 8px;border-radius:4px;font-size:.75rem;font-weight:700;margin-right:6px}
    .get{background:#065f46;color:#6ee7b7}
    .post{background:#7c2d12;color:#fdba74}
    .ep{display:block;padding:.4rem 0;color:#cbd5e1;text-decoration:none;font-family:monospace;font-size:.9rem}
    .ep:hover{color:#f8fafc}
    .status{margin-top:2rem;padding:1rem 2rem;background:#1e293b;border-radius:12px;border:1px solid #334155;display:flex;align-items:center;gap:.75rem}
    .dot{width:12px;height:12px;border-radius:50%;background:#22c55e;animation:pulse 2s infinite}
    @keyframes pulse{0%,100%{opacity:1}50%{opacity:.4}}
    code{background:#334155;padding:2px 6px;border-radius:4px;font-size:.85rem}
  </style>
</head>
<body>
  <h1>Pipeline Orchestrator</h1>
  <p class="sub">Multi-stage conversation pipeline with safety rails</p>
  <div class="status"><div class="dot"></div><span>Server running on port 3456</span></div>
  <div class="grid">
    <div class="card">
      <h3>Chat</h3>
      <a class="ep"><span class="method post">POST</span>/api/chat</a>
      <p style="color:#64748b;font-size:.85rem;margin-top:.5rem">Send a message. Body: <code>{ message, sessionId? }</code></p>
      <a class="ep"><span class="method post">POST</span>/api/chat/stream</a>
      <p style="color:#64748b;font-size:.85rem;margin-top:.5rem">SSE streaming chat. Returns <code>text/event-stream</code></p>
    </div>
    <div class="card">
      <h3>System</h3>
      <a class="ep"><span class="method get">GET</span>/api/health</a>
      <p style="color:#64748b;font-size:.85rem;margin-top:.5rem">Health checks for all dependencies</p>
      <a class="ep"><span class="method get">GET</span>/api/metrics</a>
      <p style="color:#64748b;font-size:.85rem;margin-top:.5rem">Request counters and latency histograms</p>
    </div>
    <div class="card" style="grid-column:1/-1">
      <h3>Auth</h3>
      <p style="color:#94a3b8;font-size:.9rem">All endpoints require <code>Authorization: Bearer &lt;api-key&gt;</code> header or <code>X-API-Key</code> header.</p>
    </div>
  </div>
</body>
</html>`);
});

// ─── Request ID + Context Middleware ──────────────────────────
app.use((req, _res, next) => {
  const requestId = (req.headers['x-request-id'] as string) || generateRequestId();
  const ctx: RequestContext = {
    requestId,
    tenantId: req.headers['x-tenant-id'] as string,
    ip: req.ip || '',
  };
  runWithContext(ctx, () => {
    (req as any).requestId = requestId;
    metrics.increment('pipeline.requests');
    next();
  });
});

// Structured error response helper
function errorResponse(res: express.Response, statusCode: number, error: string, stage: string, traceId?: string): void {
  res.status(statusCode).json({
    success: false,
    error,
    traceId: traceId || '',
    stage,
    timestamp: new Date().toISOString(),
  });
}

// Global error handler — catches all unhandled errors, never allows raw 502
app.use((err: any, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const traceId = (req as any)?.requestId || randomUUID();
  createContextLogger(logger).error({ err, traceId, path: req.path, method: req.method }, 'Unhandled error');
  if (res.headersSent) return;
  errorResponse(res, err.statusCode || 500, err.message || 'Internal server error', 'global-handler', traceId);
});

// Auth middleware — only applies to /api/health
app.use(async (req, res, next) => {
  if (req.path === '/api/health') {
    const context = {} as any;
    const authResult = await authenticateRequest(req.headers as Record<string, string>, context, { tenantRegistry, vault });
    if (authResult.success) {
      res.locals.role = authResult.role;
    }
  }
  next();
});

// ─── Liveness probe (no auth — for load balancers) ────────────
app.get('/api/healthz', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.status(200).json({ status: 'ok', uptime: Math.round(process.uptime()), timestamp: new Date().toISOString() });
});

// Primary SaaS DB is created further down (auth section); readiness
// handlers run after module init, so they read it through this holder.
// Until it is set the honest answer is unavailable, never healthy.
type PrimaryDbProbe = { prepare(sql: string): { get(): unknown }; bridgeDead?: boolean };
let primaryDb: PrimaryDbProbe | null = null;

// Scan scheduler is created further down (auth section, ops 0653);
// /api/health reads its loop status through this holder, same
// pattern as primaryDb. Until set, the honest answer is not_started.
let scanSchedulerStatus: (() => { running: boolean; lastTickAtMs: number | null }) | null = null;

type DepHealth = { status: 'healthy' | 'degraded' | 'unavailable'; latencyMs: number; error?: string; detail?: string };

function sqliteHealth(db: { prepare(sql: string): { get(): unknown } }): DepHealth {
  const start = Date.now();
  try {
    db.prepare('SELECT 1').get();
    return { status: 'healthy', latencyMs: Date.now() - start };
  } catch (err: any) {
    return { status: 'unavailable', latencyMs: Date.now() - start, error: err.message };
  }
}

function primaryDbHealth(): DepHealth {
  if (!primaryDb) return { status: 'unavailable', latencyMs: 0, error: 'primary database not initialised yet' };
  // pg bridge: non-blocking flag read (a sync SELECT would freeze the
  // loop during a DB stall, same rule as saas-api /health). SQLite has
  // no flag, so probe directly.
  if ('bridgeDead' in primaryDb) {
    return primaryDb.bridgeDead
      ? { status: 'unavailable', latencyMs: 0, error: 'sync bridge disconnected' }
      : { status: 'healthy', latencyMs: 0 };
  }
  return sqliteHealth(primaryDb);
}

/**
 * Dependency checks shared by /api/ready and /api/health (ops 0453).
 * Previously only the four chat stores were probed: the knowledge DB,
 * admin store, primary SaaS DB (auth/tenants/scanner) and the
 * knowledge worker could all be dead while readiness said ok, and
 * compose started saas-api against that pipeline. The vault/LLM-key
 * check stays health-only: a missing key degrades answers, it must
 * not block container startup/readiness.
 */
async function dependencyChecks(includeVault: boolean): Promise<Record<string, DepHealth>> {
  const [registryHealth, sessionHealth, configHealth, dedupHealth, adminHealth] = await Promise.all([
    tenantRegistry.health(),
    sessionStore.health(),
    configStore.health(),
    dedupStore.health(),
    adminStore.health(),
  ]);
  const worker = knowledgeWorker.getStatus();
  const checks: Record<string, DepHealth> = {
    tenantRegistry: registryHealth,
    sessionStore: sessionHealth,
    configStore: configHealth,
    dedupStore: dedupHealth,
    adminStore: adminHealth,
    knowledgeDb: sqliteHealth(knowledgeDb),
    primaryDb: primaryDbHealth(),
    knowledgeWorker: worker.running
      ? { status: 'healthy', latencyMs: 0, detail: `activeJobs=${worker.activeJobs} queued=${worker.queuedCount} oldestQueuedAgeMs=${worker.oldestQueuedAtMs ? Math.max(0, Date.now() - worker.oldestQueuedAtMs) : 'none'} stuckJobs=${worker.stuckJobCount} lastTickAt=${worker.lastTickAtMs ? new Date(worker.lastTickAtMs).toISOString() : 'never'}` }
      : { status: 'unavailable', latencyMs: 0, error: 'knowledge worker not running' },
  };
  if (includeVault) {
    checks.secretsVault = {
      status: usableBrainApiKey(process.env.LLM_API_KEY) ? 'healthy' : 'degraded',
      latencyMs: 0,
      detail: usableBrainApiKey(process.env.LLM_API_KEY) ? 'LLM_API_KEY configured' : 'LLM_API_KEY not set or unusable (blank/placeholder/quoted)',
    };
  }
  return checks;
}

// ─── Readiness probe (no auth — checks dependency availability) ─
app.get('/api/ready', async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const checks = await dependencyChecks(false);
    const allHealthy = Object.values(checks).every(c => c.status === 'healthy');
    res.status(allHealthy ? 200 : 503).json({
      status: allHealthy ? 'ok' : 'degraded',
      service: 'pipeline-orchestrator',
      checks,
      uptime: Math.round(process.uptime()),
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    res.status(503).json({ status: 'unavailable', error: err.message });
  }
});

// Health endpoint (operator+ only)
app.get('/api/health', async (_req, res) => {
  try {
    requireRole(res.locals.role, ['admin', 'operator']);
  } catch {
    return res.status(403).json({ error: 'Insufficient permissions' });
  }

  const depChecks = await dependencyChecks(true);
  const allHealthy = Object.values(depChecks).every(c => c.status === 'healthy');

  res.status(allHealthy ? 200 : 503).json({
    status: allHealthy ? 'ok' : 'degraded',
    service: 'pipeline-orchestrator',
    checks: {
      ...depChecks,
      // Background-loop start state + tick staleness (ops 0653, twin
      // of saas-api ops-0553/0632): the knowledge poll throwing every
      // 5s and a wedged recurring-scan tick previously read healthy /
      // were absent entirely. Ops 0753 adds knowledge job-level
      // wedge (stuckJobs/knowledgeJobs): jobs hanging in every slot
      // behind a fresh saturated poll. Ops 0832 adds the scan-level
      // twin (scanJobs): one due scan wedged past its deadline
      // behind a tick whose stale window is 4h. States + timestamps/counts
      // only, deliberately OUTSIDE allHealthy and /api/ready (see
      // background-loops.ts): a monitor keyword-checks
      // '"backgroundJobs":{"status":"degraded"', staleJobs, stuckJobs,
      // backloggedJobs (ops 0832 dec28: oldest queued doc waiting >60m
      // behind a fresh poll + settling jobs; ops 1032: oldest due scan
      // waiting >4h behind a fresh tick + no active scan).
      backgroundJobs: backgroundLoopStatuses({
        knowledgeWorker: knowledgeWorker.getStatus(),
        websiteScanScheduler: scanSchedulerStatus ? scanSchedulerStatus() : null,
      }),
    },
    uptime: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

// ─── Metrics Endpoint (JSON) ──────────────────────────────────
app.get('/api/metrics', (_req, res) => {
  res.json({
    counters: {
      'pipeline.requests': metrics.getCounter('pipeline.requests'),
      'pipeline.completed': metrics.getCounter('pipeline.completed'),
    },
    histograms: {
      'pipeline.total.duration': metrics.getHistogram('pipeline.total.duration'),
      'pipeline.stage-1-ingestion.duration': metrics.getHistogram('pipeline.stage-1-ingestion.duration'),
      'pipeline.stage-5-response-generation.duration': metrics.getHistogram('pipeline.stage-5-response-generation.duration'),
    },
    uptime: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

// ─── Prometheus Metrics (text format, scrapeable) ──────────────
app.get('/api/metrics/prometheus', (_req, res) => {
  const lines: string[] = [];
  const ts = Math.floor(Date.now() / 1000);

  lines.push('# HELP pipeline_requests_total Total pipeline requests');
  lines.push('# TYPE pipeline_requests_total counter');
  lines.push(`pipeline_requests_total ${metrics.getCounter('pipeline.requests')} ${ts}`);

  lines.push('# HELP pipeline_completed_total Total completed pipeline runs');
  lines.push('# TYPE pipeline_completed_total counter');
  lines.push(`pipeline_completed_total ${metrics.getCounter('pipeline.completed')} ${ts}`);

  const totalHist = metrics.getHistogram('pipeline.total.duration');
  if (totalHist) {
    lines.push('# HELP pipeline_duration_ms Pipeline total duration');
    lines.push('# TYPE pipeline_duration_ms histogram');
    lines.push(`pipeline_duration_ms_count ${totalHist.count} ${ts}`);
    lines.push(`pipeline_duration_ms_sum ${totalHist.sum} ${ts}`);
    lines.push(`pipeline_duration_ms_min ${totalHist.min} ${ts}`);
    lines.push(`pipeline_duration_ms_max ${totalHist.max} ${ts}`);
    lines.push(`pipeline_duration_ms_avg ${totalHist.avg} ${ts}`);
    lines.push(`pipeline_duration_ms_p50 ${totalHist.p50} ${ts}`);
    lines.push(`pipeline_duration_ms_p95 ${totalHist.p95} ${ts}`);
    lines.push(`pipeline_duration_ms_p99 ${totalHist.p99} ${ts}`);
  }

  lines.push('# HELP pipeline_uptime_seconds Process uptime');
  lines.push('# TYPE pipeline_uptime_seconds gauge');
  lines.push(`pipeline_uptime_seconds ${Math.round(process.uptime())} ${ts}`);

  res.type('text/plain').send(lines.join('\n'));
});

// Resolve tenant from API key for session creation
async function resolveTenant(
  headers: Record<string, string>,
): Promise<{ tenantId: string } | { forbidden: true } | null> {
  const authHeader = headers['authorization'] || '';
  const apiKey = authHeader.startsWith('Bearer ')
    ? authHeader.slice(7).trim()
    : (headers['x-api-key'] || '').trim();

  if (!apiKey) return null;
  const result = await tenantRegistry.validateApiKey(apiKey);
  if (!result) return null;
  // Chat is a write: a read-only key must not send messages (2026-12-21 P1).
  if (!registryApiKeyCan(result.role, result.permissions, 'write')) return { forbidden: true };
  return { tenantId: result.tenantId };
}

// Pipeline entry
app.post('/api/chat', async (req, res) => {
  const start = performance.now();
  const traceId = (req as any)?.requestId || randomUUID();
  try {
    const validation = validateChatInput(req.body);
    if (validation.errors.length > 0) {
      return res.status(400).json({ success: false, error: 'Validation failed', details: validation.errors, traceId, stage: 'input-validation', timestamp: new Date().toISOString() });
    }

    const { message, sessionId } = req.body;
    const headers = req.headers as Record<string, string>;

    // Resolve tenant from API key (single auth call)
    const resolved = await resolveTenant(headers);
    if (!resolved) {
      metrics.increment('pipeline.auth.failures');
      return res.status(401).json({ success: false, error: 'Valid API key required', traceId, stage: 'auth', timestamp: new Date().toISOString() });
    }
    if ('forbidden' in resolved) {
      metrics.increment('pipeline.auth.failures');
      return res.status(403).json({ success: false, error: 'This API key does not have write permission', code: 'API_KEY_PERMISSION_DENIED', traceId, stage: 'auth', timestamp: new Date().toISOString() });
    }
    const resolvedTenant = resolved.tenantId;

    // Resolve or create session
    const providedSessionId = sessionId || (req.headers['x-session-id'] as string) || '';
    let effectiveSessionId: string;
    if (providedSessionId) {
      const existing = await sessionStore.loadSession(resolvedTenant, providedSessionId);
      if (existing) {
        effectiveSessionId = providedSessionId;
      } else {
        const session = await sessionStore.createSession(resolvedTenant, 1, 1440, providedSessionId);
        effectiveSessionId = session.sessionId;
      }
    } else {
      const session = await sessionStore.createSession(resolvedTenant, 1);
      effectiveSessionId = session.sessionId;
    }

    // Pass pre-authenticated tenant to pipeline (avoids duplicate auth in runPipeline)
    const result = await runPipeline({
      rawMessage: message,
      headers: { ...headers, 'x-tenant-id': resolvedTenant, 'x-session-id': effectiveSessionId },
      ip: req.ip || '',
    }, { ...deps, authDisabled: true, authenticatedTenantId: resolvedTenant });

    const durationMs = Math.round(performance.now() - start);
    createContextLogger(logger, { tenantId: resolvedTenant, sessionId: effectiveSessionId }).info({
      path: '/api/chat',
      statusCode: result.statusCode,
      durationMs,
      pipelineLatencyMs: result.latencyMs,
      stageTimings: result.stageTimings,
      degraded: result.degradedStages,
    }, `Chat request completed ${result.statusCode} ${durationMs}ms`);

    const enriched = await enrichWithConversationIntelligence(
      {
        response: result.response,
        turnId: result.turnId,
        latencyMs: result.latencyMs,
        stageTimings: result.stageTimings,
        degradedStages: result.degradedStages,
        error: result.error ? { code: result.error.errorCode, message: result.error.message } : undefined,
      },
      message,
      resolvedTenant,
      sessionStore,
      effectiveSessionId,
    );

    res.status(result.statusCode).json(enriched);
  } catch (err: any) {
    metrics.increment('pipeline.errors');
    createContextLogger(logger).error({ err, traceId }, 'Chat request failed');
    const stage = err.stage || 'pipeline-orchestrator';
    const statusCode = (err.statusCode >= 400 && err.statusCode < 600) ? err.statusCode : 500;
    res.status(statusCode).json({
      success: false,
      error: err.message || 'Internal server error',
      traceId,
      stage,
      timestamp: new Date().toISOString(),
    });
  }
});

// SSE streaming endpoint — buffer-verify-then-stream (chat-stream.ts).
// The stream carries the JSON pipeline's verified response chunked
// after the fact; it never streams raw LLM tokens. Crisis intercept,
// retrieval grounding, stage-6a verifier/guardrail/PII, tenant rate
// limit and the empty-bubble guard are therefore identical on both
// paths. (The old handler discarded the pipeline response and
// streamed an ungrounded second completion — a full safety bypass.)
app.post('/api/chat/stream', createChatStreamHandler({
  validate: validateChatInput,
  resolveTenant,
  ensureSession: async (tenantId, providedSessionId) => {
    if (!providedSessionId) {
      const session = await sessionStore.createSession(tenantId, 1);
      return session.sessionId;
    }
    const existing = await sessionStore.loadSession(tenantId, providedSessionId);
    if (!existing) {
      const session = await sessionStore.createSession(tenantId, 1, 1440, providedSessionId);
      return session.sessionId;
    }
    return providedSessionId;
  },
  runTurn: async ({ message, tenantId, sessionId, headers, ip }) => {
    const result = await runPipeline({
      rawMessage: message,
      headers: { ...headers, 'x-tenant-id': tenantId, 'x-session-id': sessionId },
      ip,
    }, { ...deps, authDisabled: true, authenticatedTenantId: tenantId });
    return {
      statusCode: result.statusCode,
      response: result.response,
      turnId: result.turnId || sessionId,
      error: result.error
        ? { code: result.error.errorCode, message: result.error.message }
        : undefined,
    };
  },
  onError: (err) => logger.error({ err }, 'Stream request failed'),
}));

// ─── Admin API (session intelligence) ──────────────────────────
// Internal auth middleware for admin routes — requires x-tenant-id + valid API key
app.use('/api/admin', (req, _res, next) => {
  const tenantId = req.headers['x-tenant-id'] as string;
  const apiKey = req.headers['x-api-key'] as string;
  if (!tenantId) return _res.status(401).json({ error: 'x-tenant-id header is required' });
  if (!apiKey) return _res.status(401).json({ error: 'x-api-key header is required' });
  tenantRegistry.validateApiKey(apiKey).then(result => {
    if (!result || result.tenantId !== tenantId) {
      return _res.status(403).json({ error: 'Invalid API key for tenant' });
    }
    // Admin/knowledge management needs an admin key (2026-12-21 P1: any
    // key — read-only or end-user — opened these routes). Legacy keys
    // keep role-implied access: only role=admin passes.
    if (!registryApiKeyCan(result.role, result.permissions, 'admin')) {
      return _res.status(403).json({ error: 'Admin API key required', code: 'API_KEY_PERMISSION_DENIED' });
    }
    next();
  }).catch(() => _res.status(500).json({ error: 'Auth check failed' }));
});
app.use('/api', createAdminRouter(sessionStore, adminStore));

// ─── Knowledge Admin API (document management) ─────────────────
app.use('/api/knowledge', (req, _res, next) => {
  const tenantId = req.headers['x-tenant-id'] as string;
  const apiKey = req.headers['x-api-key'] as string;
  if (!tenantId) return _res.status(401).json({ error: 'x-tenant-id header is required' });
  if (!apiKey) return _res.status(401).json({ error: 'x-api-key header is required' });
  tenantRegistry.validateApiKey(apiKey).then(result => {
    if (!result || result.tenantId !== tenantId) {
      return _res.status(403).json({ error: 'Invalid API key for tenant' });
    }
    // Admin/knowledge management needs an admin key (2026-12-21 P1: any
    // key — read-only or end-user — opened these routes). Legacy keys
    // keep role-implied access: only role=admin passes.
    if (!registryApiKeyCan(result.role, result.permissions, 'admin')) {
      return _res.status(403).json({ error: 'Admin API key required', code: 'API_KEY_PERMISSION_DENIED' });
    }
    next();
  }).catch(() => _res.status(500).json({ error: 'Auth check failed' }));
});
app.use('/api', createKnowledgeAdminRouter(knowledgeAdminStore, knowledgePipeline, knowledgeDb));

// ─── Knowledge Worker Status Endpoint ──────────────────────────
app.get('/api/knowledge/worker-status', (_req, res) => {
  res.json(knowledgeWorker.getStatus());
});

// ─── Internal Sync Auth Middleware ─────────────────────────────
// Guard lives in ./internal-auth (unit-testable; security25 seen-nonce
// replay store + constant-time token compare).
const INTERNAL_SYNC_KEY = process.env.INTERNAL_SYNC_KEY || '';
const requireInternalAuth = createInternalAuth(() => INTERNAL_SYNC_KEY);

// Internal endpoint for SaaS API to sync API keys into pipeline tenant registry
app.post('/api/internal/sync-key', express.json(), async (req, res) => {
  try {
    const auth = requireInternalAuth(req.headers);
    if (!auth.ok) {
      return res.status(401).json({ error: auth.reason });
    }

    const { tenantId, apiKey, label, role, expiresAt, keyId, permissions } = req.body;
    if (!tenantId || !apiKey) {
      return res.status(400).json({ error: 'tenantId and apiKey are required' });
    }
    // Fail-closed: a malformed expiry must not seed a never-expiring
    // pipeline copy of a key the SaaS side issued as expiring.
    if (expiresAt !== undefined && expiresAt !== null
      && (typeof expiresAt !== 'string' || !Number.isFinite(new Date(expiresAt).getTime()))) {
      return res.status(400).json({ error: 'expiresAt must be a valid date/time' });
    }
    // Permissions travel with the synced copy; a malformed list is a 400,
    // never silently widened to role-implied access.
    const normalizedPermissions = permissions === undefined || permissions === null
      ? null : normalizeRegistryPermissions(permissions);
    if (permissions !== undefined && permissions !== null && !normalizedPermissions) {
      return res.status(400).json({ error: 'permissions must be a non-empty list of read, write, admin' });
    }
    tenantRegistry.seedTenant(tenantId, 'active');
    tenantRegistry.seedApiKey(tenantId, apiKey, label || 'synced', role || 'end-user', expiresAt ?? null,
      typeof keyId === 'string' && keyId ? keyId : null, normalizedPermissions);
    res.json({ success: true });
  } catch (err: any) {
    logger.error({ err }, 'Failed to sync API key');
    res.status(500).json({ error: 'Sync failed' });
  }
});

// Internal endpoint for SaaS API to revoke a synced API key in the
// pipeline registry (key deleted or rotated on the SaaS side). Without
// this, the pipeline copy of a deleted/rotated-away secret kept
// authenticating after the SaaS side had revoked it.
app.post('/api/internal/revoke-key', express.json(), async (req, res) => {
  try {
    const auth = requireInternalAuth(req.headers);
    if (!auth.ok) {
      return res.status(401).json({ error: auth.reason });
    }
    const { tenantId, keyPrefix, keyId } = req.body || {};
    if (!tenantId || typeof keyPrefix !== 'string' || keyPrefix.length < 8) {
      return res.status(400).json({ error: 'tenantId and keyPrefix (at least 8 chars) are required' });
    }
    const revoked = tenantRegistry.revokeApiKey(
      tenantId, keyPrefix, typeof keyId === 'string' && keyId ? keyId : null,
    );
    res.json({ success: true, revoked });
  } catch (err: any) {
    logger.error({ err }, 'Failed to revoke API key');
    res.status(500).json({ error: 'Revoke failed' });
  }
});

// Internal endpoint for SaaS API to sync tenant config into pipeline config store
app.post('/api/internal/sync-config', express.json(), async (req, res) => {
  try {
    const auth = requireInternalAuth(req.headers);
    if (!auth.ok) {
      return res.status(401).json({ error: auth.reason });
    }

    const { tenantId, config } = req.body;
    if (!tenantId || !config) {
      return res.status(400).json({ error: 'tenantId and config are required' });
    }
    await configStore.saveVersion(tenantId, config);
    res.json({ success: true });
  } catch (err: any) {
    logger.error({ err }, 'Failed to sync config');
    res.status(500).json({ error: 'Sync failed' });
  }
});

// ─── Auth Routes (signup, login, me) ────────────────────────────
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  throw new Error('JWT_SECRET environment variable is required. Refusing to start without a secure signing key.');
}
// Primary SaaS database — SAME selection as saas-api so both services talk to
// one database (DATABASE_URL → PostgreSQL/Neon; otherwise SQLite fallback).
// This prevents split-brain where the orchestrator duplicated SaaS state into
// its own SQLite saas.db. Genuinely internal stores (tenant-registry, sessions,
// dedup, knowledge/vector) stay on SQLite below.
const authDb = createPrimaryDatabase({
  databaseUrl: process.env.DATABASE_URL,
  sqlitePath: join(DATA_DIR, 'saas.db'),
  nodeEnv: process.env.NODE_ENV,
});
// Never auto-migrate: fail loudly if the PostgreSQL database is not migrated.
assertSaaSMigrationsApplied(authDb);
// Readiness/health probe the primary DB through this holder (ops 0453).
primaryDb = authDb as unknown as PrimaryDbProbe;
const userRepo = new UserRepository(authDb);
const tenantRepo = new TenantRepository(authDb);

// Async pool for scan-time catalogue writes (group D jan2);
// null = sync fallback exactly as before.
const catalogueAsyncDb = createAsyncDatabase({
  databaseUrl: process.env.DATABASE_URL, syncDb: authDb,
});
try { ensureCatalogueSchema(authDb); } catch { /* best-effort */ }

// ─── Website Scanner Scheduler (recurring daily/weekly scans) ────────
const websiteScanScheduler = createWebsiteScanScheduler({
  scanRepo: new WebsiteScanRepository(authDb),
  pageRepo: new ScannedPageRepository(authDb),
  kbRepo: new KnowledgeBaseRepository(authDb),
  docRepo: new KbDocumentRepository(authDb),
  chunkRepo: new KbChunkRepository(authDb),
  onCatalogueScan: async (tenantId, pages) => {
    const sources = pages.map((pg) => ({ text: pg.text, sourceUrl: pg.url }));
    // Group D jan2: batched async-pool writers when wired; sync
    // is the exact fallback. Typed mode: tenant override > env
    // > default off (strict no-op).
    if (catalogueAsyncDb) {
      await syncCatalogueFromTextsAsync(catalogueAsyncDb, tenantId, sources);
      await syncTypedRecordsFromTextsAsync(catalogueAsyncDb, tenantId, sources);
    } else {
      syncCatalogueFromTexts(authDb, tenantId, sources);
      syncTypedRecordsFromTexts(authDb, tenantId, sources);
    }
  },
});
websiteScanScheduler.start();
scanSchedulerStatus = () => websiteScanScheduler.getStatus();

// security151: this duplicate auth surface carries the same budgets
// and policy as saas-api (see auth-hardening.ts) — unbounded, it was a
// credential-stuffing / account-creation bypass around every saas-api
// login/signup fence whenever :3456 is reachable (docker-compose
// publishes it).
const pipelineLoginIpEmailLimiter = createFixedWindowLimiter(PIPELINE_AUTH_LIMITS.loginIpEmail);
const pipelineLoginEmailLimiter = createFixedWindowLimiter(PIPELINE_AUTH_LIMITS.loginEmail);
const pipelineSignupIpLimiter = createFixedWindowLimiter(PIPELINE_AUTH_LIMITS.signupIp);
const pipelineSignupGlobalLimiter = createFixedWindowLimiter(PIPELINE_AUTH_LIMITS.signupGlobal);

function authRateLimited(res: express.Response, retryAfterSeconds: number) {
  res.setHeader('Retry-After', String(retryAfterSeconds));
  return res.status(429).json({
    error: 'Too many attempts. Please try again later.',
    code: 'RATE_LIMITED',
    retryAfterSeconds,
  });
}

app.post('/api/auth/signup', (req, res) => {
  try {
    const ipBudget = pipelineSignupIpLimiter.consume(`signup-ip:${req.ip || 'unknown'}`);
    if (!ipBudget.ok) return authRateLimited(res, ipBudget.retryAfterSeconds);
    const globalBudget = pipelineSignupGlobalLimiter.consume('signup-global');
    if (!globalBudget.ok) return authRateLimited(res, globalBudget.retryAfterSeconds);
    const errors = validatePipelineSignup(req.body);
    if (errors.length > 0) {
      return res.status(400).json({ error: errors[0], errors });
    }
    const { email, password, name, companyName } = req.body;
    const existing = userRepo.findByEmail(email);
    if (existing) {
      return res.status(409).json({ error: 'Email already registered' });
    }
    const { token: verificationToken, expiresAt: verificationTokenExpiry } = generateVerificationToken();
    const user = userRepo.create({ email, password, name, verificationToken, verificationTokenExpiry });
    const tenant = tenantRepo.create({ name: companyName || `${name}'s Organization`, ownerId: user.id });
    const token = generateToken({ sub: user.id, email: user.email, name: user.name, tenantId: tenant.id, role: 'owner', tv: user.tokenVersion ?? 0 }, JWT_SECRET);
    res.status(201).json({
      user: { id: user.id, email: user.email, name: user.name },
      tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug, plan: tenant.plan },
      token,
    });
  } catch (err: any) {
    createContextLogger(logger).error({ err }, 'Signup failed');
    res.status(500).json({ error: 'Signup failed' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const errors = validatePipelineLogin(req.body);
    if (errors.length > 0) {
      return res.status(400).json({ error: errors[0], errors });
    }
    const { email, password } = req.body;
    const emailKey = String(email).trim().toLowerCase();
    const ipEmailBudget = pipelineLoginIpEmailLimiter.consume(`login:${req.ip || 'unknown'}:${emailKey}`);
    if (!ipEmailBudget.ok) return authRateLimited(res, ipEmailBudget.retryAfterSeconds);
    const emailBudget = pipelineLoginEmailLimiter.consume(`login-email:${emailKey}`);
    if (!emailBudget.ok) return authRateLimited(res, emailBudget.retryAfterSeconds);
    const user = userRepo.findByEmail(email);
    // Timing-equalised: unknown accounts pay the same bcrypt compare
    // as a wrong password, so the response time cannot enumerate
    // registered emails.
    const passwordOk = await comparePasswordAsync(password, user?.passwordHash || DUMMY_PASSWORD_HASH);
    if (!user || !passwordOk) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    // Same operator switch as saas-api: when verification is enforced,
    // this surface must not become the unverified-login bypass.
    if (process.env.REQUIRE_EMAIL_VERIFICATION === 'true' && !user.emailVerified) {
      return res.status(403).json({ error: 'Email not verified', code: 'EMAIL_NOT_VERIFIED' });
    }
    const tenants = tenantRepo.findByOwner(user.id);
    // Team-only members own no tenant; fall back to a member tenant
    // (saas-api parity) and mint the DATABASE role — previously every
    // login claimed 'owner', including a member with no tenant at all.
    const primaryTenant = tenants[0] || tenantRepo.findByMember(user.id)[0];
    const role = primaryTenant
      ? (tenantRepo.roleForUser(primaryTenant.id, user.id) || 'viewer')
      : 'viewer';
    const token = generateToken({ sub: user.id, email: user.email, name: user.name, tenantId: primaryTenant?.id, role, tv: user.tokenVersion ?? 0 }, JWT_SECRET);
    res.json({
      user: { id: user.id, email: user.email, name: user.name },
      tenant: primaryTenant ? { id: primaryTenant.id, name: primaryTenant.name, slug: primaryTenant.slug, plan: primaryTenant.plan } : null,
      token,
    });
  } catch (err: any) {
    createContextLogger(logger).error({ err }, 'Login failed');
    res.status(500).json({ error: 'Login failed' });
  }
});

app.get('/api/auth/me', (req, res) => {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return res.status(401).json({ error: 'Not authenticated' });
  try {
    const decoded = require('jsonwebtoken').verify(auth.slice(7), JWT_SECRET) as any;
    const user = userRepo.findById(decoded.sub);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if ((decoded.tv ?? 0) !== Number(user.tokenVersion ?? 0)) return res.status(401).json({ error: 'Session revoked' });
    const tenants = tenantRepo.findByOwner(user.id);
    res.json({
      user: { id: user.id, email: user.email, name: user.name, avatarUrl: user.avatarUrl },
      tenants: tenants.map(t => ({ id: t.id, name: t.name, slug: t.slug, plan: t.plan, subscriptionStatus: t.subscriptionStatus })),
    });
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
});

// Catch-all for unknown API routes — structured error, never raw 404
// Must use `app.all` with explicit path patterns to catch unmatched API routes.
// This runs after all specific routes and mounted routers.
app.all('/api/*', (req, res) => {
  const traceId = (req as any)?.requestId || randomUUID();
  errorResponse(res, 404, `Route not found: ${req.method} ${req.path}`, 'routing', traceId);
});
// Also catch '/api' (no trailing path)
app.all('/api', (req, res) => {
  const traceId = (req as any)?.requestId || randomUUID();
  errorResponse(res, 404, `Route not found: ${req.method} ${req.path}`, 'routing', traceId);
});

export default app;

// Only start listening when run directly (not when imported in tests)
if (require.main === module) {
  const server = app.listen(PORT, () => {
    logger.info({ port: PORT }, 'Conversation Engine started');
  });
  // Proxy-safe keep-alive, same values as saas-api http-server.ts:
  // Node's 5s default lets pooled proxy sockets go stale and reset
  // under the next request (visitor-facing 502, load test 2026-12-20).
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  // Bound complete-request receipt (Node default 300s) and log
  // malformed/aborted connections instead of dropping them silently
  // — same observability fix as saas-api http-server.ts.
  server.requestTimeout = 120_000;
  server.on('clientError', (err, socket) => {
    logger.warn({ err }, 'HTTP clientError (malformed/aborted connection)');
    if (socket.writable && !socket.destroyed) {
      socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    } else {
      socket.destroy();
    }
  });
  // Ops 0953 (mirror saas-api): runtime accept error after listening
  // is log-only, but a listen failure on the fixed internal port
  // leaves this process alive on its knowledge/scan loops never
  // answering PIPELINE_URL, and the supervisor's restart budget is
  // never consumed. Exit 1 so the bounded restart path engages.
  guardServerListenErrors(server, {
    onError: (err) => logger.error({ err, port: PORT }, 'HTTP server error'),
    onFatal: (err) => {
      logger.error({ err, port: PORT }, 'HTTP server failed to listen — exiting for supervisor restart');
      process.exit(1);
    },
  });

  // ─── Graceful Shutdown ────────────────────────────────────
  let shuttingDown = false;
  let shutdownExitCode = 0;
  function shutdown(signal: string) {
    // Ops 0353 (mirror saas-api): an uncaught exception during drain
    // upgrades the exit code to failure; a second signal must not
    // re-enter and re-run server.close(). The drain-complete exit
    // uses the tracked code — previously hardcoded 0, so a crash
    // (uncaughtException) reported a clean stop.
    if (signal === 'UNCAUGHT_EXCEPTION') shutdownExitCode = 1;
    if (shuttingDown) return;
    shuttingDown = true;
    shutdownExitCode = shutdownExitCodeFor(signal);
    logger.info({ signal }, 'Shutting down gracefully');
    // Ops 1053: stop accepting new background work before draining
    // HTTP (saas-api twin stops its workers the same way). Both
    // loops start at module load and were never stopped here, so a
    // knowledge poll (5s) or scan tick (60s) landing inside the
    // up-to-10s drain claimed a document / started a scan that
    // process.exit then cut mid-work — the document sat in
    // 'processing' until the 30-minute stale lease reclaimed it.
    // In-flight work has no abort seam and is untouched: it settles
    // in the drain window or lease-reclaims exactly as before. A
    // throwing stop must not block the drain/exit path.
    try { knowledgeWorker.stop(); } catch (err) {
      logger.error({ err }, 'Knowledge worker stop failed during shutdown');
    }
    try { websiteScanScheduler.stop(); } catch (err) {
      logger.error({ err }, 'Website scan scheduler stop failed during shutdown');
    }
    // Ops 2053: close every SQLite store so each WAL checkpoints on
    // the way out — shutdown previously closed none of the five.
    // Best-effort per store; runs on the drained path and, if the
    // drain hangs, on the force-exit path too.
    let storesClosed = false;
    const closeStores = () => {
      if (storesClosed) return;
      storesClosed = true;
      closeSqliteStoresBestEffort(
        [
          { name: 'tenant-registry', close: () => tenantRegistry.close() },
          { name: 'sessions', close: () => sessionStore.close() },
          { name: 'admin', close: () => adminStore.close() },
          { name: 'dedup', close: () => dedupStore.close() },
          { name: 'knowledge', close: () => { knowledgeWalCheckpoint.stop(); knowledgeDb.close(); } },
        ],
        (name, err) => logger.error({ err, store: name }, 'SQLite store close failed during shutdown'),
      );
    };
    const forceExit = setTimeout(() => {
      logger.info('Forcing shutdown');
      closeStores();
      process.exit(1);
    }, 10000).unref();
    // Drop idle pooled keep-alive sockets so close() is not held
    // until the force-exit (65s keep-alive vs 10s force timer).
    // Sweep repeatedly: a socket busy at shutdown becomes idle when
    // its response finishes and then holds close() (Node 24).
    const sweepIdle = () => {
      if (typeof server.closeIdleConnections === 'function') {
        server.closeIdleConnections();
      }
    };
    const sweepTimer = setInterval(sweepIdle, 250);
    sweepTimer.unref();
    server.close(() => {
      clearTimeout(forceExit);
      clearInterval(sweepTimer);
      closeStores();
      logger.info('HTTP server closed');
      process.exit(shutdownExitCode);
    });
    sweepIdle();
  }

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  // Mirror saas-api: one stray rejection (knowledge poll, deferred
  // bookkeeping) must not kill this process — its death used to make
  // the supervisor terminate the API too, surfacing as visitor 502s.
  process.on('unhandledRejection', (reason: any) => {
    logger.error({ err: reason }, 'Unhandled promise rejection — logged, process staying up');
  });
  process.on('uncaughtException', (err: Error) => {
    logger.error({ err }, 'Uncaught exception — shutting down');
    shutdown('UNCAUGHT_EXCEPTION');
  });
}
