/**
 * Tenant-deletion cache registry (security97, hunt 0153).
 *
 * Workspace/account/owner deletion purged the DB rows, the knowledge
 * pipeline tables and the auth/tenant-row caches, but the other
 * in-process per-tenant caches were unreachable from the deletion
 * routes (route closures and module maps): the knowledge provider's
 * chunk/topic/dump/relevant caches (10-min TTL; the async sync getters
 * serve the cached dump with no TTL expiry and re-warm it per call),
 * the widget config/company-name/chunks caches, chat
 * starter/widget-config/plan caches and 2h booking drafts,
 * conversation state, dashboard TTL caches and quota counts.
 *
 * A deleted tenant's corpus and widget greeting therefore kept
 * serving from memory — GET /api/widget/config/:deletedId returned
 * the cached config — and a same-id re-bootstrap (the fixed demo
 * tenant ids are re-created by ensureDemoTenant on the next visitor)
 * inherited the deleted tenant's knowledge, config and drafts.
 *
 * Every per-tenant cache registers a clearer here at construction /
 * module load; the three deletion routes call
 * clearTenantDeletionCaches(tenantId) beside the existing auth/tenant
 * invalidations. Clearers must drop ONLY that tenant's entries.
 */
const deletionCacheClearers = new Set<(tenantId: string) => void>();

export function registerTenantDeletionCacheClearer(
  clear: (tenantId: string) => void,
): void {
  deletionCacheClearers.add(clear);
}

export function clearTenantDeletionCaches(tenantId: string): void {
  for (const clear of deletionCacheClearers) {
    try { clear(tenantId); } catch { /* one cache must not block the rest */ }
  }
}
