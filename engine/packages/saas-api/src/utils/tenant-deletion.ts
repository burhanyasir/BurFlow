/**
 * security144 (hunt 0253): agency child workspaces cascade-delete
 * with their parent (tenants.parent_tenant_id ON DELETE CASCADE),
 * so every external purge a deletion route runs for the named
 * tenant — pipeline API-key revocation (security143), knowledge
 * pipeline purge (security96), in-process cache clearing
 * (security97), widget-auth/tenant cache invalidation — must also
 * run for each descendant, or a deleted client workspace's synced
 * key copies keep authenticating and its corpus/caches keep
 * serving. Collect the full descendant set BEFORE deleting: the
 * cascade destroys the child rows (and their key prefixes) that
 * the purges need.
 */
export function collectTenantDeletionIds(
  tenantRepo: { findSubTenantsByParentId(parentId: string): Array<{ id: string }> },
  rootIds: string[],
): string[] {
  const ids: string[] = [];
  const seen = new Set<string>();
  const queue = [...rootIds];
  while (queue.length > 0) {
    const id = queue.shift()!;
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    for (const child of tenantRepo.findSubTenantsByParentId(id)) {
      if (!seen.has(child.id)) queue.push(child.id);
    }
  }
  return ids;
}
