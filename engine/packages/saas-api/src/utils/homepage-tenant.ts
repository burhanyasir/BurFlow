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

export function resolveHomepageTenant(
  configuredRaw: string | undefined | null,
  lookup: HomepageTenantLookup | null | undefined,
): HomepageTenantResolution {
  const configured = (configuredRaw || '').trim();
  if (!configured) return { ok: false, reason: 'not_configured' };
  if (!TENANT_TOKEN.test(configured) || HOMEPAGE_DEMO_SLUGS.includes(configured)) {
    return { ok: false, reason: 'invalid_config' };
  }
  if (!lookup) return { ok: false, reason: 'not_found' };
  const tenant = lookup.findById(configured) || lookup.findBySlug(configured);
  if (!tenant || HOMEPAGE_DEMO_SLUGS.includes(tenant.slug || '') || HOMEPAGE_DEMO_SLUGS.includes(tenant.id)) {
    return { ok: false, reason: 'not_found' };
  }
  return { ok: true, tenantId: tenant.slug || tenant.id };
}
