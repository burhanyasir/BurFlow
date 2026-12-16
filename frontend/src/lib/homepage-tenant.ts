import { API_BASE } from './api-client';

const DEMO_SLUGS = ['burflow-saas', 'demo-tenant', 'demo-ecommerce'];

/**
 * Real tenant for the BurFlow homepage widget. Build-time
 * VITE_WIDGET_TENANT_ID wins; otherwise ask the API which real
 * tenant powers the homepage (operator's own workspace). Demo
 * slugs never boot; undefined = widget stays honestly off.
 */
export async function resolveHomepageTenantId(): Promise<string | undefined> {
  const configured = (
    import.meta.env.VITE_WIDGET_TENANT_ID as string | undefined
  )?.trim();
  if (configured && !DEMO_SLUGS.includes(configured)) return configured;
  try {
    const res = await fetch(`${API_BASE}/widget/homepage-tenant`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return undefined;
    const data = await res.json();
    const id = typeof data?.tenantId === 'string' ? data.tenantId.trim() : '';
    return id && !DEMO_SLUGS.includes(id) ? id : undefined;
  } catch {
    return undefined;
  }
}
