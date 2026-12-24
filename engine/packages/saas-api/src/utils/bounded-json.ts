/**
 * Bounded plain-object guard for client JSON that is persisted
 * verbatim and parsed/echoed/merged on later reads (onboarding
 * businessProfile, security35; lead-webhook metadata, security36).
 * Anything else — scalar/array/null (breaks the Record contract
 * readers assume), oversized (up to the 1MB authed body limit parked
 * per row and echoed by list/export surfaces forever), deeply
 * nested, or carrying __proto__/constructor/prototype keys for a
 * merge/spread consumer — is rejected, never stored. Bounds are
 * generous against every real producer (small flat records, ~1-2KB).
 */
const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function isBoundedJsonObject(
  raw: unknown,
  maxBytes = 16 * 1024,
  maxDepth = 6,
): raw is Record<string, unknown> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return false;
  let serialized: string;
  try { serialized = JSON.stringify(raw); } catch { return false; }
  if (!serialized || serialized.length > maxBytes) return false;
  const walk = (value: unknown, depth: number): boolean => {
    if (depth > maxDepth) return false;
    if (Array.isArray(value)) return value.every((item) => walk(item, depth + 1));
    if (typeof value === 'object' && value !== null) {
      return Object.entries(value).every(
        ([key, item]) => !DANGEROUS_KEYS.has(key) && walk(item, depth + 1),
      );
    }
    return true;
  };
  return walk(raw, 0);
}
