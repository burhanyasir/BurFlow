/**
 * Homepage widget tenant resolution — explicit config only, fail closed.
 *
 * The homepage widget must run as exactly the workspace the operator
 * configured in HOMEPAGE_WIDGET_TENANT_ID (tenant id or slug). It must
 * never guess: picking "the operator's workspace with the most
 * knowledge" can silently put a customer's (or the wrong product's)
 * agent, knowledge and leads on the public homepage. Unset, demo, or
 * unknown config resolves to null and the widget stays off.
 */
export const HOMEPAGE_DEMO_SLUGS = [
  'burflow-saas',
  'demo-tenant',
  'demo-dental',
  'demo-ecommerce',
  'bright-smile-dental-4b7e29',
  'burflow-store-212de6',
];

export interface HomepageTenantLookup {
  findById(id: string): { id: string; slug?: string | null } | null | undefined;
  findBySlug(slug: string): { id: string; slug?: string | null } | null | undefined;
}

export type HomepageTenantResolution =
  | { ok: true; tenantId: string }
  | { ok: false; reason: 'not_configured' | 'invalid_config' | 'not_found' };

const TENANT_TOKEN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

type HomepageTenantRow = { id: string; slug?: string | null } | null | undefined;

/** Shared config gate: a string is a lookup token, anything else is
 *  the terminal resolution — sync/async twins can never drift. */
function configuredToken(
  configuredRaw: string | undefined | null,
): string | HomepageTenantResolution {
  const configured = (configuredRaw || '').trim();
  if (!configured) return { ok: false, reason: 'not_configured' };
  if (!TENANT_TOKEN.test(configured) || HOMEPAGE_DEMO_SLUGS.includes(configured)) {
    return { ok: false, reason: 'invalid_config' };
  }
  return configured;
}

function resolutionFor(tenant: HomepageTenantRow): HomepageTenantResolution {
  if (!tenant || HOMEPAGE_DEMO_SLUGS.includes(tenant.slug || '') || HOMEPAGE_DEMO_SLUGS.includes(tenant.id)) {
    return { ok: false, reason: 'not_found' };
  }
  return { ok: true, tenantId: tenant.slug || tenant.id };
}

export function resolveHomepageTenant(
  configuredRaw: string | undefined | null,
  lookup: HomepageTenantLookup | null | undefined,
): HomepageTenantResolution {
  const configured = configuredToken(configuredRaw);
  if (typeof configured !== 'string') return configured;
  if (!lookup) return { ok: false, reason: 'not_found' };
  return resolutionFor(lookup.findById(configured) || lookup.findBySlug(configured));
}

/**
 * Lat0053 async-pool twin: the homepage-tenant handler runs on every
 * homepage load and previously resolved through the sync
 * findById/findBySlug pair — up to two Atomics.wait sync-bridge ops
 * freezing the event loop for concurrent visitor chats during a DB
 * stall. `lookupAsync` is the repository's one-query id-or-slug pool
 * read (same id-before-slug precedence); config gating and demo
 * rejection are the shared helpers above, so verdicts cannot drift
 * from the sync path. Lookup errors propagate (handler answers its
 * exact 500) — never a sync-bridge retry.
 */
export async function resolveHomepageTenantAsync(
  configuredRaw: string | undefined | null,
  lookupAsync: ((token: string) => Promise<HomepageTenantRow>) | null | undefined,
): Promise<HomepageTenantResolution> {
  const configured = configuredToken(configuredRaw);
  if (typeof configured !== 'string') return configured;
  if (!lookupAsync) return { ok: false, reason: 'not_found' };
  return resolutionFor(await lookupAsync(configured));
}
