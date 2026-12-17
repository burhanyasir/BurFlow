import { API_BASE } from './api-client';

const DEMO_SLUGS = ['burflow-saas', 'demo-tenant', 'demo-dental', 'demo-ecommerce', 'bright-smile-dental-4b7e29', 'burflow-store-212de6'];
// Tenant ids/slugs are URL-safe tokens; anything else is a misconfig,
// not something to boot a widget with.
const TENANT_TOKEN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

export function isValidHomepageTenantId(value: unknown): value is string {
  return typeof value === 'string' && TENANT_TOKEN.test(value.trim()) && !DEMO_SLUGS.includes(value.trim());
}

/**
 * Real tenant for the BurFlow homepage widget — explicit config only.
 * Build-time VITE_WIDGET_TENANT_ID wins when valid; a set-but-invalid
 * value fails closed (widget stays off) instead of falling through to
 * a guessed workspace. When unset, ask the API, which itself only
 * answers from its explicit HOMEPAGE_WIDGET_TENANT_ID config.
 * Undefined = widget stays honestly off.
 */
export async function resolveHomepageTenantId(): Promise<string | undefined> {
  const configured = (
    import.meta.env.VITE_WIDGET_TENANT_ID as string | undefined
  )?.trim();
  if (configured) {
    return isValidHomepageTenantId(configured) ? configured : undefined;
  }
  try {
    const res = await fetch(`${API_BASE}/widget/homepage-tenant`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return undefined;
    const data = await res.json();
    const id = typeof data?.tenantId === 'string' ? data.tenantId.trim() : '';
    return isValidHomepageTenantId(id) ? id : undefined;
  } catch {
    return undefined;
  }
}
