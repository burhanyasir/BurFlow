import { Router, Request, Response } from 'express';
import Database from 'better-sqlite3';
import { createLogger } from '@conversation-engine/logger';
import { isExplicitDevOrTestEnv, resolveAppVersion } from '../utils/env-config';
import { healthProbeRateLimit } from '../middleware/rate-limit';

const logger = createLogger('saas-api:hardening');

interface HealthCheckDependency {
  name: string;
  check: () => { status: string; latencyMs: number; error?: string };
}

export function createHardeningRoutes(getDependencies: () => HealthCheckDependency[]): Router {
  const router = Router();

  const startTime = Date.now();
  const serviceName = 'saas-api';
  const appVersion = resolveAppVersion(); // canonical, ops 0232

  function getUptime(): number {
    return Math.floor((Date.now() - startTime) / 1000);
  }

  // GET /health/detailed (shadowed by health.ts in index.ts; kept at
  // parity so a mount-order change cannot reintroduce cacheable or
  // sync-bridge health answers unnoticed — ops 0232)
  router.get('/health/detailed', healthProbeRateLimit, (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const dependencies = getDependencies();
      const checks: Record<string, { status: string; latencyMs: number; error?: string }> = {};
      let overallStatus: string = 'ok';

      for (const dep of dependencies) {
        try {
          const result = dep.check();
          checks[dep.name] = {
            status: result.status,
            latencyMs: result.latencyMs,
          };
          // Dependencies report 'healthy'/'unavailable' (index.ts);
          // comparing only against 'ok' made this endpoint report
          // 'degraded' permanently, even with every check green.
          if (result.status !== 'ok' && result.status !== 'healthy') {
            overallStatus = 'degraded';
            if (result.error) logger.error({ dependency: dep.name, error: result.error }, 'Health dependency unhealthy');
          }
        } catch (err: any) {
          logger.error({ dependency: dep.name, err }, 'Health dependency check threw');
          checks[dep.name] = {
            status: 'error',
            latencyMs: 0,
          };
          overallStatus = 'degraded';
        }
      }

      // 503 when degraded, matching /health/detailed in health.ts;
      // a 200 here told probe tooling the service was fine.
      res.status(overallStatus === 'ok' ? 200 : 503).json({
        status: overallStatus,
        service: serviceName,
        version: appVersion,
        uptime: getUptime(),
        checks,
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error({ err }, 'Health check failed');
      res.status(503).json({
        status: 'error',
        service: serviceName,
        version: appVersion,
        uptime: getUptime(),
        error: 'health_check_failed',
        timestamp: new Date().toISOString(),
      });
    }
  });

  // GET /health/ready
  router.get('/health/ready', healthProbeRateLimit, (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const dependencies = getDependencies();
      const dbDep = dependencies.find((d) => d.name === 'database');
      let ready = false;

      if (dbDep) {
        const result = dbDep.check();
        ready = result.status === 'ok' || result.status === 'healthy';
        if (!ready && result.error) logger.error({ error: result.error }, 'Readiness dependency unhealthy');
      } else {
        // No database dependency registered — assume ready
        ready = true;
      }

      res.status(ready ? 200 : 503).json({
        status: ready ? 'ready' : 'not_ready',
        service: serviceName,
        timestamp: new Date().toISOString(),
      });
    } catch (err: any) {
      logger.error({ err }, 'Readiness check failed');
      res.status(503).json({
        status: 'not_ready',
        service: serviceName,
        error: 'health_check_failed',
        timestamp: new Date().toISOString(),
      });
    }
  });

  // GET /health/live
  router.get('/health/live', (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      status: 'alive',
      service: serviceName,
      uptime: getUptime(),
      timestamp: new Date().toISOString(),
    });
  });

  // GET /debug/env (development only)
  router.get('/debug/env', (_req: Request, res: Response) => {
    if (!isExplicitDevOrTestEnv()) {
      res.status(403).json({ error: 'Not available outside development' });
      return;
    }

    const allowedKeys = ['NODE_ENV', 'PORT', 'APP_URL', 'CORS_ORIGIN', 'DB_PATH', 'APP_VERSION'];
    const sanitized: Record<string, string | undefined> = {};

    for (const key of allowedKeys) {
      const value = process.env[key];
      if (value !== undefined) {
        sanitized[key] = value;
      }
    }

    // Redact secrets
    for (const key of Object.keys(process.env)) {
      const upperKey = key.toUpperCase();
      if (/KEY|SECRET|TOKEN|PASSWORD/.test(upperKey)) {
        sanitized[key] = '***REDACTED***';
      }
    }

    res.json({ env: sanitized, service: serviceName });
  });

  // GET /debug/memory (development only)
  router.get('/debug/memory', (_req: Request, res: Response) => {
    if (!isExplicitDevOrTestEnv()) {
      res.status(403).json({ error: 'Not available outside development' });
      return;
    }
    const mem = process.memoryUsage();
    res.json({
      rss: mem.rss,
      heapTotal: mem.heapTotal,
      heapUsed: mem.heapUsed,
      external: mem.external,
      uptime: getUptime(),
    });
  });

  // POST /debug/gc (stub)
  router.post('/debug/gc', (_req: Request, res: Response) => {
    if (!isExplicitDevOrTestEnv()) {
      res.status(403).json({ error: 'Not available outside development' });
      return;
    }
    logger.info('GC requested stub called');

    res.json({
      message: 'GC requested',
      timestamp: new Date().toISOString(),
    });
  });

  return router;
}