// Session rescope decision (dashboard1153).
//
// GET /auth/me reports currentTenantId=null when the access
// token's tenant claim is dead or absent (workspace deleted,
// membership removed, token minted before any workspace existed)
// while the account still belongs to other workspaces. The
// dashboard used to display tenants[0] anyway, but every
// tenant-scoped API call keys off the token claim, so Settings
// (and the rest of the dashboard data) failed with a
// Retry-forever load error and no in-app recovery existed.
// When /me says the claim is unusable and a workspace exists,
// the session must be re-scoped (POST /auth/rescope) to the
// workspace the UI is about to display.
export function rescopeTargetTenantId(
  currentTenantId: unknown,
  tenants: ReadonlyArray<{ id?: unknown }> | null | undefined,
): string | null {
  if (typeof currentTenantId === 'string' && currentTenantId) return null;
  const first = tenants?.find(t => typeof t?.id === 'string' && t.id);
  return first ? (first.id as string) : null;
}
