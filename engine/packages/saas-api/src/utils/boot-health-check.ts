/**
 * C4 startup knowledge health check, extracted from the app.listen
 * callback (latency 2026-12-25 Team 3).
 *
 * Before: the whole per-tenant loop ran synchronously inside listen —
 * widget-config read + chunk count per tenant (plus snapshot load and
 * reindex enqueue for empty tenants), every op on the sync PG bridge
 * in production. On a cold wake the first /api/health and chat
 * requests queued behind that freeze, inflating exactly the
 * cold-wake latency a visitor (or the load harness warm-up) sees.
 *
 * This check is maintenance, not readiness: nothing a request needs
 * depends on it. It now runs deferred past the first-request window
 * and yields to the event loop between tenants, so even a slow bridge
 * op for one tenant cannot starve requests back-to-back. Behaviour
 * (warnings, skip rules, enqueue, error isolation) is unchanged.
 *
 * Ops 1853: the deferred check was still one-shot and log-only. If
 * listTenants threw at boot+5s — a cold-wake bridge stall is exactly
 * when it runs — or one tenant's chunk count threw, that tenant's
 * empty-knowledge self-heal was silently lost for the whole process
 * lifetime (weeks on a warm instance) while /health/detailed read
 * healthy: the assistant kept answering with no knowledge and no
 * signal anywhere a monitor could see. The check now retries with
 * bounded backoff (30s/1m/2m/4m, then gives up until next boot;
 * re-running is safe — the kb queue dedupes pending/running crawls
 * for the same tenant+URL and tenants that gained chunks skip) and
 * records its outcome for checks.bootKnowledge in /health/detailed.
 * Counts/timestamps only, no tenant ids (unauthenticated endpoint),
 * deliberately NOT part of readiness/allHealthy — a monitor
 * keyword-checks '"bootKnowledge":{"status":"degraded"' instead,
 * same pattern as checks.chat / checks.backgroundJobs.
 */

export interface BootHealthTenant {
  id: string;
  name: string;
}

export interface BootHealthCheckDeps {
  listTenants: () => BootHealthTenant[];
  getWidgetConfig: (tenantId: string) => { allowedDomains?: string[] } | null;
  countChunks: (tenantId: string) => number;
  resolveWebsiteUrl: (
    tenant: BootHealthTenant,
    config: { allowedDomains?: string[] },
  ) => string | null;
  /** Returns the enqueued job id, or null when no reindex was needed. */
  enqueueReindex: (tenant: BootHealthTenant, websiteUrl: string | null) => string | null;
  warn: (message: string) => void;
  error: (err: unknown, message: string, tenantId?: string) => void;
}

/** Let first health/chat requests after a cold wake go first. */
export const BOOT_HEALTH_CHECK_DELAY_MS = 5_000;

/** Bounded retry backoff after a failed attempt (ops 1853). */
export const BOOT_HEALTH_CHECK_RETRY_DELAYS_MS = [30_000, 60_000, 120_000, 240_000];

export interface BootKnowledgeCheckOutcome {
  /** True when the tenant list loaded and no tenant threw. */
  ok: boolean;
  /** Tenants whose per-tenant check threw this attempt. */
  failedTenants: number;
}

interface BootKnowledgeCheckState {
  attempts: number;
  lastAttemptAtMs: number | null;
  lastSuccessAtMs: number | null;
  /** Failed tenants on the latest attempt (0 when it succeeded). */
  failedTenants: number;
  /** Latest attempt failed (list or any tenant) with no success since. */
  degraded: boolean;
}

const state: BootKnowledgeCheckState = {
  attempts: 0,
  lastAttemptAtMs: null,
  lastSuccessAtMs: null,
  failedTenants: 0,
  degraded: false,
};

/** Health snapshot (ops 1853): counts/timestamps only. */
export function bootKnowledgeCheckStatus(): {
  status: 'pending' | 'healthy' | 'degraded';
  attempts: number;
  failedTenants: number;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
} {
  return {
    status: state.attempts === 0 ? 'pending' : state.degraded ? 'degraded' : 'healthy',
    attempts: state.attempts,
    failedTenants: state.failedTenants,
    lastAttemptAt: state.lastAttemptAtMs === null ? null : new Date(state.lastAttemptAtMs).toISOString(),
    lastSuccessAt: state.lastSuccessAtMs === null ? null : new Date(state.lastSuccessAtMs).toISOString(),
  };
}

/** Test seam: back to the pre-boot pending snapshot. */
export function resetBootKnowledgeCheckStatus(): void {
  state.attempts = 0;
  state.lastAttemptAtMs = null;
  state.lastSuccessAtMs = null;
  state.failedTenants = 0;
  state.degraded = false;
}

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

export async function runBootKnowledgeHealthCheck(
  deps: BootHealthCheckDeps,
): Promise<BootKnowledgeCheckOutcome> {
  state.attempts += 1;
  state.lastAttemptAtMs = Date.now();
  let tenants: BootHealthTenant[];
  try {
    tenants = deps.listTenants();
  } catch (err) {
    state.failedTenants = 0;
    state.degraded = true;
    deps.error(err, 'Startup health check failed');
    return { ok: false, failedTenants: 0 };
  }
  let failedTenants = 0;
  for (let i = 0; i < tenants.length; i++) {
    // Breathe between tenants: each iteration is several sync bridge
    // ops, and requests must interleave instead of queueing behind
    // the whole tenant list.
    if (i > 0) await yieldToEventLoop();
    const tenant = tenants[i];
    try {
      const config = deps.getWidgetConfig(tenant.id);
      if (!config) continue;
      const chunkCount = deps.countChunks(tenant.id);
      if (chunkCount !== 0) continue;
      deps.warn(
        `[HealthCheck] TENANT_NO_KNOWLEDGE — tenant=${tenant.id} (${tenant.name}) has widget configured but 0 knowledge chunks`,
      );
      // Self-heal: knowledge indexed before durable kb_chunks
      // persistence lived only in the ephemeral SQLite snapshot
      // store and is gone after a deploy. Re-crawl the tenant's
      // known website (onboarding record, else latest crawled
      // document) instead of leaving the assistant empty.
      const websiteUrl = deps.resolveWebsiteUrl(tenant, config);
      const jobId = deps.enqueueReindex(tenant, websiteUrl);
      if (jobId) {
        deps.warn(
          `[HealthCheck] Boot reindex enqueued for tenant=${tenant.id} url=${websiteUrl} job=${jobId}`,
        );
      }
    } catch (err) {
      failedTenants += 1;
      deps.error(err, 'Boot reindex enqueue failed', tenant.id);
    }
  }
  state.failedTenants = failedTenants;
  state.degraded = failedTenants > 0;
  if (failedTenants === 0) state.lastSuccessAtMs = Date.now();
  return { ok: failedTenants === 0, failedTenants };
}

export interface BootHealthCheckHandle {
  stop(): void;
  unref(): void;
  hasRef(): boolean;
}

export function scheduleBootKnowledgeHealthCheck(
  deps: BootHealthCheckDeps,
  delayMs: number = BOOT_HEALTH_CHECK_DELAY_MS,
  retryDelaysMs: number[] = BOOT_HEALTH_CHECK_RETRY_DELAYS_MS,
): BootHealthCheckHandle {
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  let retriesUsed = 0;
  const schedule = (delay: number): void => {
    timer = setTimeout(() => { void run(); }, delay);
    timer.unref?.();
  };
  const run = async (): Promise<void> => {
    if (stopped) return;
    let outcome: BootKnowledgeCheckOutcome;
    try {
      outcome = await runBootKnowledgeHealthCheck(deps);
    } catch (err) {
      // runBootKnowledgeHealthCheck isolates dep failures; this only
      // guards a throwing warn/error logger so the retry chain and
      // the process survive it (ops 1753 schedule-before-log rule).
      outcome = { ok: false, failedTenants: 0 };
      try { deps.error(err, 'Startup health check failed'); } catch { /* logger down */ }
    }
    if (stopped || outcome.ok) return;
    if (retriesUsed >= retryDelaysMs.length) return; // bounded: next boot retries
    schedule(retryDelaysMs[retriesUsed]);
    retriesUsed += 1;
  };
  schedule(delayMs);
  return {
    stop(): void {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    unref(): void {
      timer?.unref?.();
    },
    hasRef(): boolean {
      return timer?.hasRef() ?? false;
    },
  };
}
