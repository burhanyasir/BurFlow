import { Router, Request, Response } from 'express';
import type { AsyncSqlDatabase, SqlDatabase } from '@conversation-engine/saas-core';
import { createLogger } from '@conversation-engine/logger';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { isCustomerDeliverableSender } from '../services/email';
import { encryptionKeyStatus } from '../services/db-connector';

const logger = createLogger('saas-api:health');

const SERVICE_NAME = 'saas-api';
const APP_VERSION = process.env.APP_VERSION || '1.0.0';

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

function buildAndMemory(): {
  commit: string | null; rssMb: number; heapUsedMb: number; heapTotalMb: number;
  eventLoopLagP95Ms: number; eventLoopLagMaxMs: number;
} {
  const mem = process.memoryUsage();
  const mb = (bytes: number): number => Math.round(bytes / 1024 / 1024);
  const commit = process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || '';
  return {
    commit: commit ? commit.slice(0, 7) : null,
    rssMb: mb(mem.rss),
    heapUsedMb: mb(mem.heapUsed),
    heapTotalMb: mb(mem.heapTotal),
    eventLoopLagP95Ms: Math.round(eventLoopDelay.percentile(95) / 1e6),
    eventLoopLagMaxMs: Math.round(eventLoopDelay.max / 1e6),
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

  // GET /health — Liveness probe. Stays 200 while the process is up,
  // but reports database state honestly (non-blocking flag read — a
  // sync SELECT here would freeze the loop during a DB stall, and a
  // green health hid a dead database during the chat outage).
  router.get('/health', (_req: Request, res: Response) => {
    const recoverable = db as { bridgeDead?: boolean };
    // The pg bridge exposes bridgeDead (non-blocking); SQLite has no
    // such flag, and inferring "connected" from its absence reported
    // a closed database as healthy. A local SELECT 1 cannot stall on
    // the network, so probe directly when there is no bridge flag.
    const databaseConnected = 'bridgeDead' in recoverable
      ? recoverable.bridgeDead !== true
      : checkDatabase(db).connected;
    res.status(200).json({
      status: databaseConnected ? 'ok' : 'degraded',
      service: SERVICE_NAME,
      version: APP_VERSION,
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
  router.get(['/ready', '/health/ready'], async (_req: Request, res: Response) => {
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
  router.get('/health/detailed', async (_req: Request, res: Response) => {
    const dbResult = await probe();
    if (!dbResult.connected) {
      logger.error({ error: dbResult.error }, 'Detailed health check: database unreachable');
    }
    const checks = {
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
        customerDeliverableSender: isCustomerDeliverableSender(),
        verificationEnforced: process.env.REQUIRE_EMAIL_VERIFICATION === 'true',
      },
      dataSourceEncryption: {
        status: encryptionKeyStatus(),
      },
      // Operator env-landing check for the remaining ops gates
      // (booleans only): TRUST_PROXY=2 and VALIDATE_ENV_STRICT live
      // only in the Render dashboard, and the blueprint file does
      // not change a live service — without this there was no way
      // to confirm either actually landed short of log access.
      ops: {
        // Mirror parseTrustProxy (utils/env-config.ts): it accepts
        // any numeric spelling of 2 ("02", "2.0", "+2"), so an exact
        // string compare would report a correctly-landed TRUST_PROXY
        // as not-landed. Whitespace-only key = not configured (the
        // runtime would hand Resend an unusable key).
        trustProxyTwoHops: Number((process.env.TRUST_PROXY || '').trim()) === 2,
        validateEnvStrict: process.env.VALIDATE_ENV_STRICT === 'true',
        emailProviderConfigured: !!((process.env.RESEND_API_KEY || '').trim() || (process.env.SENDGRID_API_KEY || '').trim()),
      },
    };
    const allHealthy = dbResult.connected;
    res.status(allHealthy ? 200 : 503).json({
      status: allHealthy ? 'ok' : 'degraded',
      service: SERVICE_NAME,
      version: APP_VERSION,
      ...buildAndMemory(),
      uptime: uptimeSeconds(),
      checks,
      startedAt: new Date(startedAt).toISOString(),
      timestamp: new Date().toISOString(),
    });
  });

  return router;
}
