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

const yieldToEventLoop = () => new Promise<void>((resolve) => setImmediate(resolve));

export async function runBootKnowledgeHealthCheck(deps: BootHealthCheckDeps): Promise<void> {
  let tenants: BootHealthTenant[];
  try {
    tenants = deps.listTenants();
  } catch (err) {
    deps.error(err, 'Startup health check failed');
    return;
  }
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
      deps.error(err, 'Boot reindex enqueue failed', tenant.id);
    }
  }
}

export function scheduleBootKnowledgeHealthCheck(
  deps: BootHealthCheckDeps,
  delayMs: number = BOOT_HEALTH_CHECK_DELAY_MS,
): NodeJS.Timeout {
  const timer = setTimeout(() => {
    void runBootKnowledgeHealthCheck(deps);
  }, delayMs);
  if (timer.unref) timer.unref();
  return timer;
}
