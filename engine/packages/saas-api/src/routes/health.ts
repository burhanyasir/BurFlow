import { Router, Request, Response } from 'express';
import type { AsyncSqlDatabase, SqlDatabase } from '@conversation-engine/saas-core';
import { walCheckpointStatus } from '@conversation-engine/saas-core';
import { createLogger } from '@conversation-engine/logger';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { installedEmailFrom, isCustomerDeliverableSender, isEmailConfigured, isMalformedMailKey, isPlaceholderMailKey } from '../services/email';
import { encryptionKeyStatus } from '../services/db-connector';
import { optionalEnvMissingCount, parseTrustProxy, resolveAppVersion, resolveBuildCommit } from '../utils/env-config';
import { backgroundJobStatuses } from '../utils/background-jobs';
import { bootKnowledgeCheckStatus } from '../utils/boot-health-check';
import { chatTurnStats } from '../utils/chat-turn-stats';
import { stageTimingStats } from '../utils/stage-timing';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { healthProbeRateLimit, HEALTH_PROBE_MAX_PER_MIN } from '../middleware/rate-limit';

export { HEALTH_PROBE_MAX_PER_MIN };

const logger = createLogger('saas-api:health');

const SERVICE_NAME = 'saas-api';

/**
 * Build + memory snapshot for restart/502 correlation. Version alone
 * ('1.0.0') could not tell a deploy from a crash, and nothing exposed
 * memory climbing toward the instance limit before an OOM kill.
 * Render injects RENDER_GIT_COMMIT; only the short SHA is exposed.
 */
// Event-loop lag is the freeze signal behind same-process 502s: the
// sync DB bridge blocks the loop (Atomics.wait), so a stalled op makes
// the proxy time out while uptime stays continuous. Exposing lag lets
// a probe distinguish that from a restart or a platform blip.
const eventLoopDelay = monitorEventLoopDelay({ resolution: 20 });
eventLoopDelay.enable();
// Recent-window twin: the cumulative histogram never resets, so a boot
// freeze (13.5s max observed live 2026-12-23, uptime 18m) reads forever
// as if the loop froze just now and cannot separate cold-wake from a
// live stall. Reset this one every 60s; cumulative fields stay as-is.
const eventLoopDelayRecent = monitorEventLoopDelay({ resolution: 20 });
eventLoopDelayRecent.enable();
// Window age + sample count ride beside the recent values: without
// them the recent max is uninterpretable — a low reading 1s after a
// reset false-clears a freeze 10s earlier, and a high reading (8.5s
// live 2026-12-24 23:53 round) cannot be timed inside its window
// (ops 0032). A blocked loop also delays the reset itself, so the
// age can honestly exceed 60s during a stall.
let recentLagWindowStartedAt = Date.now();

/**
 * Lag alerting (ops 0232): the lag fields alone never alerted anyone —
 * status stayed 'ok' through 8.5s/11.3s freezes, the 60s window
 * rotated silently, and basic uptime monitors cannot threshold a
 * numeric field. 2s is a visitor-visible stall (well above sync-bridge
 * jitter, well below the observed freezes). The detailed payload
 * carries a keyword-checkable checks.eventLoop status, and each
 * window rotation that froze logs one error line a log alert can
 * fire on. Deliberately NOT part of readiness/allHealthy: restarting
 * does not fix a blocking op, and a 503 here would restart-loop.
 */
export const EVENT_LOOP_LAG_ALERT_THRESHOLD_MS = 2_000;

export function eventLoopCheck(recentMaxMs: number): {
  status: 'healthy' | 'degraded'; recentMaxMs: number; thresholdMs: number;
} {
  return {
    status: recentMaxMs >= EVENT_LOOP_LAG_ALERT_THRESHOLD_MS ? 'degraded' : 'healthy',
    recentMaxMs,
    thresholdMs: EVENT_LOOP_LAG_ALERT_THRESHOLD_MS,
  };
}

/** Log one alert line if the closing window froze; returns alerted. */
export function rotateRecentLagWindow(
  snapshot: { recentMaxMs: number; recentP95Ms: number; windowMs: number; samples: number },
  logFn: (fields: Record<string, unknown>, msg: string) => void,
): boolean {
  if (snapshot.recentMaxMs < EVENT_LOOP_LAG_ALERT_THRESHOLD_MS) return false;
  logFn(
    { ...snapshot, thresholdMs: EVENT_LOOP_LAG_ALERT_THRESHOLD_MS },
    'event_loop_lag_recent_window_degraded',
  );
  return true;
}

const recentLagReset = setInterval(() => {
  rotateRecentLagWindow(
    {
      recentMaxMs: Math.round(eventLoopDelayRecent.max / 1e6),
      recentP95Ms: Math.round(eventLoopDelayRecent.percentile(95) / 1e6),
      windowMs: Math.max(0, Date.now() - recentLagWindowStartedAt),
      samples: eventLoopDelayRecent.count,
    },
    (fields, msg) => logger.error(fields, msg),
  );
  eventLoopDelayRecent.reset();
  recentLagWindowStartedAt = Date.now();
}, 60_000);
recentLagReset.unref?.();

function buildAndMemory(): {
  commit: string | null; rssMb: number; heapUsedMb: number; heapTotalMb: number;
  eventLoopLagP95Ms: number; eventLoopLagMaxMs: number;
  eventLoopLagRecentP95Ms: number; eventLoopLagRecentMaxMs: number;
  eventLoopLagRecentWindowMs: number; eventLoopLagRecentSamples: number;
} {
  const mem = process.memoryUsage();
  const mb = (bytes: number): number => Math.round(bytes / 1024 / 1024);
  return {
    // Canonical build proof (ops 0232): blank/junk values never
    // shadow a valid SHA or pose as one — see env-config.
    commit: resolveBuildCommit(),
    rssMb: mb(mem.rss),
    heapUsedMb: mb(mem.heapUsed),
    heapTotalMb: mb(mem.heapTotal),
    eventLoopLagP95Ms: Math.round(eventLoopDelay.percentile(95) / 1e6),
    eventLoopLagMaxMs: Math.round(eventLoopDelay.max / 1e6),
    eventLoopLagRecentP95Ms: Math.round(eventLoopDelayRecent.percentile(95) / 1e6),
    eventLoopLagRecentMaxMs: Math.round(eventLoopDelayRecent.max / 1e6),
    eventLoopLagRecentWindowMs: Math.max(0, Date.now() - recentLagWindowStartedAt),
    eventLoopLagRecentSamples: eventLoopDelayRecent.count,
  };
}

function checkDatabase(db: SqlDatabase): { connected: boolean; latencyMs: number; error?: string } {
  const start = performance.now();
  try {
    db.prepare('SELECT 1').get();
    return { connected: true, latencyMs: Math.round(performance.now() - start) };
  } catch (err: any) {
    return { connected: false, latencyMs: Math.round(performance.now() - start), error: err.message };
  }
}

export interface HealthRouteOptions {
  /**
   * Async pool seam (stage 1, flag-gated at construction). When present,
   * /ready and /health/detailed probe through the pool instead of the
   * sync bridge, so a readiness check can neither freeze the event loop
   * nor queue behind a stalled bridge op. When absent/null, behaviour is
   * exactly the previous sync check.
   */
  asyncDb?: AsyncSqlDatabase | null;
  /** Bound for the async probe (default 2000ms; test seam). */
  asyncProbeTimeoutMs?: number;
}

async function checkDatabaseAsync(
  asyncDb: AsyncSqlDatabase,
  timeoutMs: number,
): Promise<{ connected: boolean; latencyMs: number; error?: string }> {
  const start = performance.now();
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      // timeoutMs also reaches pg as query_timeout, so a wedged probe
      // destroys its client instead of pinning a pooled connection.
      asyncDb.query('SELECT 1', [], { timeoutMs }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`database probe timed out after ${timeoutMs}ms`)),
          timeoutMs,
        );
        if (typeof timer.unref === 'function') timer.unref();
      }),
    ]);
    return { connected: true, latencyMs: Math.round(performance.now() - start) };
  } catch (err: any) {
    return { connected: false, latencyMs: Math.round(performance.now() - start), error: err.message };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Standardized liveness + readiness endpoints for Docker/Kubernetes probes.
 *
 *  - GET /health  → liveness: process is up, returns 200 with uptime
 *  - GET /ready   → readiness: verifies database connectivity, 200/503
 *  - GET /live    → Kubernetes-style liveness alias
 */
export function createHealthRoutes(db: SqlDatabase, opts: HealthRouteOptions = {}): Router {
  const router = Router();
  const startedAt = Date.now();
  const asyncDb = opts.asyncDb ?? null;
  const probeTimeoutMs = opts.asyncProbeTimeoutMs ?? 2_000;

  const probe = async (): Promise<{ connected: boolean; latencyMs: number; error?: string }> => {
    if (!asyncDb) return checkDatabase(db);
    const result = await checkDatabaseAsync(asyncDb, probeTimeoutMs);
    // Readiness must stay honest for the UNconverted paths: chat and
    // every write still ride the sync bridge, so a dead bridge means
    // not-ready even when the pool answers. bridgeDead is a non-blocking
    // flag read; recoverIfDead gives it the same self-heal chance /health
    // already triggers.
    const recoverable = db as { bridgeDead?: boolean };
    if (result.connected && recoverable.bridgeDead) {
      return { connected: false, latencyMs: result.latencyMs, error: 'sync bridge disconnected (async pool healthy)' };
    }
    return result;
  };

  const uptimeSeconds = (): number => Math.round(process.uptime());

  // Health answers must never be cache-served (ops 0232): the load
  // harness already invalidates a cache-served sample, yet the origin
  // never forbade caching — a stale replayed 200 after a deploy,
  // rollback or DB loss is a false-green monitor. Scoped to the probe
  // paths only: this router is also mounted at '/', where an unscoped
  // middleware would stamp no-store on every fall-through response.
  router.use(['/health', '/ready', '/live'], (_req: Request, res: Response, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Migration landing check (version strings only — no schema/data):
  // boot runs db-migrate fail-fast, but until now nothing read-only
  // proved a given migration (e.g. 025) actually applied in prod
  // short of DB credentials or log access. null = unknown (no
  // schema_migrations table yet / query failed), never a guess.
  // Not part of allHealthy: a pending migration must not flip
  // readiness into a restart loop.
  // Expected set from the shipped migration files (ops 0553): latest
  // version alone cannot tell a full set from a half-applied one with
  // 025 present. Same relative depth from src/routes and dist/routes
  // (engine/migrations); start-prod runs db-migrate from that tree, so
  // the files ship with the server. Unreadable dir = expected unknown
  // (null), never a guessed zero. Cached: files do not change at
  // runtime, and a directory read per probe is waste.
  let expectedVersionsCache: string[] | null | undefined;
  const expectedMigrationVersions = (): string[] | null => {
    if (expectedVersionsCache !== undefined) return expectedVersionsCache;
    try {
      const dir = join(__dirname, '..', '..', '..', '..', 'migrations');
      const versions = readdirSync(dir)
        .map((f) => /^(\d+)_.*\.sql$/.exec(f)?.[1])
        .filter((v): v is string => !!v)
        .map((v) => v.padStart(3, '0'))
        .sort();
      expectedVersionsCache = versions.length ? versions : null;
    } catch {
      expectedVersionsCache = null;
    }
    return expectedVersionsCache;
  };

  const migrationStatus = async (): Promise<{
    latestApplied: string | null;
    qualityTurns025Applied: boolean | null;
    appliedCount: number | null;
    expectedCount: number | null;
    pendingCount: number | null;
  }> => {
    const expected = expectedMigrationVersions();
    try {
      const rows = asyncDb
        ? await asyncDb.query<{ version: string }>(
            'SELECT version FROM schema_migrations ORDER BY version',
            [],
            { timeoutMs: probeTimeoutMs },
          )
        : (db.prepare('SELECT version FROM schema_migrations ORDER BY version').all() as Array<{ version: string }>);
      const versions = rows.map((r: { version: string }) => String(r.version));
      const applied = new Set(versions);
      return {
        latestApplied: versions.length ? versions[versions.length - 1] : null,
        qualityTurns025Applied: versions.includes('025'),
        appliedCount: versions.length,
        expectedCount: expected ? expected.length : null,
        pendingCount: expected
          ? expected.filter((v) => !applied.has(v)).length
          : null,
      };
    } catch {
      return {
        latestApplied: null,
        qualityTurns025Applied: null,
        appliedCount: null,
        expectedCount: expected ? expected.length : null,
        pendingCount: null,
      };
    }
  };

  // GET /health — Liveness probe. Stays 200 while the process is up,
  // but reports database state honestly (non-blocking flag read — a
  // sync SELECT here would freeze the loop during a DB stall, and a
  // green health hid a dead database during the chat outage).
  // Security-ops jan1: the bridge flag alone was not honest once the
  // async pool carried chat reads — a dead/wedged pool with a live
  // bridge reported database "connected" while visitors failed.
  // The pool is probed asynchronously (never the sync bridge), with
  // a short cache + single-flight: /health is exempt from the global
  // limiter, so an uncached probe per hit would let a flood drive
  // unbounded pool queries. 5s bounds both staleness and probe rate.
  let livenessProbeCache: { connected: boolean; ts: number } | null = null;
  let livenessProbeInFlight: Promise<boolean> | null = null;
  const LIVENESS_PROBE_CACHE_MS = 5_000;
  const livenessDatabaseConnected = async (): Promise<boolean> => {
    const recoverable = db as { bridgeDead?: boolean };
    // The pg bridge exposes bridgeDead (non-blocking); SQLite has no
    // such flag, and inferring "connected" from its absence reported
    // a closed database as healthy. A local SELECT 1 cannot stall on
    // the network, so probe directly when there is no bridge flag.
    const bridgeConnected = 'bridgeDead' in recoverable
      ? recoverable.bridgeDead !== true
      : checkDatabase(db).connected;
    if (!bridgeConnected || !asyncDb) return bridgeConnected;
    if (livenessProbeCache && Date.now() - livenessProbeCache.ts < LIVENESS_PROBE_CACHE_MS) {
      return livenessProbeCache.connected;
    }
    if (!livenessProbeInFlight) {
      livenessProbeInFlight = checkDatabaseAsync(asyncDb, probeTimeoutMs)
        .then((result) => {
          livenessProbeCache = { connected: result.connected, ts: Date.now() };
          return result.connected;
        })
        .catch(() => {
          livenessProbeCache = { connected: false, ts: Date.now() };
          return false;
        })
        .finally(() => { livenessProbeInFlight = null; });
    }
    return livenessProbeInFlight;
  };
  router.get('/health', async (_req: Request, res: Response) => {
    const databaseConnected = await livenessDatabaseConnected();
    res.status(200).json({
      status: databaseConnected ? 'ok' : 'degraded',
      service: SERVICE_NAME,
      version: resolveAppVersion(),
      database: databaseConnected ? 'connected' : 'disconnected',
      ...buildAndMemory(),
      uptime: uptimeSeconds(),
      timestamp: new Date().toISOString(),
    });
  });

  // GET /live — Kubernetes liveness alias
  router.get(['/live', '/health/live'], (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'alive',
      service: SERVICE_NAME,
      uptime: uptimeSeconds(),
      timestamp: new Date().toISOString(),
    });
  });

  // GET /ready — Readiness probe (database connectivity + process uptime)
  router.get(['/ready', '/health/ready'], healthProbeRateLimit, async (_req: Request, res: Response) => {
    const dbResult = await probe();
    if (dbResult.connected) {
      res.status(200).json({
        status: 'ready',
        database: 'connected',
        latencyMs: dbResult.latencyMs,
        uptime: uptimeSeconds(),
        timestamp: new Date().toISOString(),
      });
      return;
    }
    // Raw driver errors stay in the log: this endpoint is
    // unauthenticated and pg messages can carry internal host/port.
    logger.error({ error: dbResult.error }, 'Readiness check failed: database unreachable');
    res.status(503).json({
      status: 'not_ready',
      database: 'disconnected',
      error: 'database_unreachable',
      latencyMs: dbResult.latencyMs,
      uptime: uptimeSeconds(),
      timestamp: new Date().toISOString(),
    });
  });

  // GET /health/detailed — full dependency report (registered for parity with hardening routes)
  router.get('/health/detailed', healthProbeRateLimit, async (_req: Request, res: Response) => {
    const dbResult = await probe();
    if (!dbResult.connected) {
      logger.error({ error: dbResult.error }, 'Detailed health check: database unreachable');
    }
    // Mirror boot key selection (index.ts): first NON-BLANK trimmed
    // key is the one the provider was built with — a placeholder
    // there (re_xxxx… from .env.example) fails provider auth on
    // every send, so it is not "configured" even with a real
    // legacy-alias key sitting behind it. A malformed key (SendGrid-
    // shaped SG.… in the legacy alias, internal whitespace, quoted
    // paste) is the same false-PASS: provider auth fails per send.
    const mailKey = [process.env.RESEND_API_KEY, process.env.SENDGRID_API_KEY]
      .map((v) => (v || '').trim()).find(Boolean);
    const emailProviderConfigured = isEmailConfigured()
      && !!mailKey && !isPlaceholderMailKey(mailKey) && !isMalformedMailKey(mailKey);
    // One snapshot for top-level lag fields + checks.eventLoop, so the
    // keyword-checkable status can never disagree with the numbers
    // beside it (ops 0232).
    const build = buildAndMemory();
    const checks = {
      // Keyword-alertable lag status; NOT part of allHealthy (see
      // EVENT_LOOP_LAG_ALERT_THRESHOLD_MS) — a monitor keyword-checks
      // '"eventLoop":{"status":"degraded"' instead of thresholding
      // the numeric recent-max field it cannot evaluate.
      eventLoop: eventLoopCheck(build.eventLoopLagRecentMaxMs),
      database: {
        status: dbResult.connected ? 'healthy' : 'unavailable',
        latencyMs: dbResult.latencyMs,
        ...(asyncDb?.poolStats ? { asyncPool: asyncDb.poolStats() } : {}),
      },
      // Ops-gate visibility (booleans/status only — never values,
      // addresses or domains; this endpoint is unauthenticated). Lets
      // an external monitor or the operator confirm an env change
      // (verified EMAIL_FROM, encryption key) actually landed after a
      // restart, without log access. Deliberately NOT part of
      // allHealthy: mail/connector config must not flip readiness or
      // trigger restart/alert loops before those gates are set up.
      // Alerting note: /health stays 200 while degraded, so uptime
      // monitors must probe /health/ready (503 on DB loss), and can
      // keyword-check this payload for the fields below.
      email: {
        // Deliverable means ALL of: a real provider is installed, a
        // non-blank mail key is in env (the landed-env proof), and
        // the sender the provider actually captured at boot is a
        // non-resend.dev mailbox. Shape-only previously read true
        // with no provider (console) or a stale pre-restart sender.
        customerDeliverableSender: emailProviderConfigured
          && isCustomerDeliverableSender(installedEmailFrom() ?? process.env.EMAIL_FROM),
        verificationEnforced: process.env.REQUIRE_EMAIL_VERIFICATION === 'true',
      },
      dataSourceEncryption: {
        status: encryptionKeyStatus(),
      },
      migrations: await migrationStatus(),
      // Background-job start states + tick staleness (ops 0553/0632)
      // + queue backlog age (1232): the four jobs start non-fatally
      // in the listen callback, so a dead autopilot / reminder /
      // webhook / KB worker previously read as status ok, a wedged
      // tick read running forever, and a webhook queue draining
      // slower than intake read healthy behind a fresh heartbeat.
      // States + timestamps + counts/ages only, NOT part of
      // allHealthy (see background-jobs.ts): a monitor keyword-
      // checks the degraded status / staleJobs / backloggedJobs.
      backgroundJobs: backgroundJobStatuses(),
      // Boot knowledge self-heal (ops 1853): the one-shot startup
      // check that re-enqueues crawls for widget-configured tenants
      // with 0 knowledge chunks was log-only, so a boot-time DB
      // failure silently left tenants answering with no knowledge
      // for the process lifetime. It retries with bounded backoff
      // now; status/attempts/failed-tenant count only (no tenant
      // ids), NOT part of allHealthy — a monitor keyword-checks
      // '"bootKnowledge":{"status":"degraded"'.
      bootKnowledge: bootKnowledgeCheckStatus(),
      // WAL checkpoint maintenance (ops 1953): the prod knowledge
      // SQLite file had no checkpoint interval and no journal size
      // cap, and checkpoint failures on the SQLite fallback path were
      // log-only — a wedged WAL (disk pressure, stale main file) read
      // healthy. Status/counts/timestamps only (no paths), NOT part
      // of allHealthy — a monitor keyword-checks
      // '"walCheckpoint":{"status":"degraded"'.
      walCheckpoint: walCheckpointStatus(),
      // Chat-turn outcomes (ops 1553): lag/uptime/DB/jobs could all
      // read healthy while every visitor turn hit the chat deadline
      // or fell back — the intermittent-unavailable rounds had no
      // counter anywhere a monitor could see. Recent-window counts
      // by outcome + slow/p95/max latency + first-turn-after-boot
      // (cold-wake separator), counts/latencies only, NOT part of
      // allHealthy (see chat-turn-stats.ts): a monitor keyword-
      // checks '"chat":{"status":"degraded"'. Ops 1653 adds the
      // pre-route half: CHAT_BUSY cap rejections (never admitted
      // turns) + the live in-flight gauge, so saturation separates
      // from cold-wake/provider fallback in one probe. Ops 1753:
      // persistence-degraded turns. Ops 1853: pre-route admission
      // failures by kind (auth/account/origin/quota lookup DB
      // errors rejecting visitors before the route) — the SELECT-1
      // database probe beside this cannot see those.
      chat: chatTurnStats(),
      // Platform-dec30 (14): pre-brain vs brain stage split,
      // counts/latencies only, same not-in-readiness rule.
      chatStages: stageTimingStats(),
      // Ops-gate proof for the staged load harness: it refuses any
      // non-localhost stage PASS unless trustProxyTwoHops is true, so
      // the value must be emitted here — it never was, and the prod
      // load gate could not pass even with TRUST_PROXY=2 set. Derived
      // through the same parser index.ts feeds Express, so the proof
      // can never drift from the live setting; an invalid value
      // (boot would refuse it) reports false instead of throwing.
      ops: {
        trustProxyTwoHops: (() => {
          try {
            return parseTrustProxy(process.env.TRUST_PROXY, process.env.NODE_ENV || '') === 2;
          } catch { return false; }
        })(),
        validateEnvStrict: process.env.VALIDATE_ENV_STRICT === 'true',
        emailProviderConfigured,
        // Boot optional-env warnings, visible after boot (ops 0553):
        // count only — names/values never leave the process here.
        optionalEnvMissingCount: optionalEnvMissingCount(),
      },
    };
    const allHealthy = dbResult.connected;
    res.status(allHealthy ? 200 : 503).json({
      status: allHealthy ? 'ok' : 'degraded',
      service: SERVICE_NAME,
      version: resolveAppVersion(),
      ...build,
      uptime: uptimeSeconds(),
      checks,
      startedAt: new Date(startedAt).toISOString(),
      timestamp: new Date().toISOString(),
    });
  });

  return router;
}
