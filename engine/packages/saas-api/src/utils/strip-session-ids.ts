/**
 * The visitor session id is a bearer credential inside the tenant
 * (security26/27/30): whoever holds it can continue the visitor's
 * conversation and join to their lead row. Dashboard-internal views
 * keep it (it is their join key), but anything that leaves the
 * building as a file — lead/conversation exports that get shared,
 * emailed or imported into a CRM — must not carry it, top-level or
 * nested in metadata. Lead/conversation ids stay for correlation;
 * they are not bearer credentials.
 */
export function stripSessionIds<T>(value: T): T {
  if (Array.isArray(value)) return value.map((v) => stripSessionIds(v)) as T;
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (k.toLowerCase().replace(/[_-]/g, '') === 'sessionid') continue;
      out[k] = stripSessionIds(v);
    }
    return out as T;
  }
  return value;
}
