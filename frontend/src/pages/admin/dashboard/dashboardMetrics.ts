// Honest-metric helpers for the dashboard surfaces.
//
// Core rule: "no data" (fetch failed, field absent, or a rate whose
// denominator is zero) is NOT zero. These helpers return null for
// no-data so callers render "—"; a measured 0 stays 0.

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * A 0-100 percentage rate, or null when it was not measured:
 * the value is absent/not a number, or the denominator (e.g. total
 * sessions the rate was computed over) is missing or zero.
 */
export function rateOrNull(value: unknown, denominator: unknown): number | null {
  if (!isFiniteNumber(value)) return null;
  if (!isFiniteNumber(denominator) || denominator <= 0) return null;
  return Math.round(value);
}

/**
 * Knowledge coverage %, or null when monitoring data is unavailable
 * or there are no documents to cover (0/0 is undefined, not 0%).
 */
export function coverageOrNull(
  indexedDocs: unknown,
  totalDocs: unknown,
): number | null {
  if (!isFiniteNumber(indexedDocs) || !isFiniteNumber(totalDocs)) return null;
  if (totalDocs <= 0) return null;
  return Math.round((indexedDocs / totalDocs) * 100);
}

/**
 * Composite health score from MEASURED components only, renormalised
 * to 100. Returns null when nothing was measured — never a fake 0
 * (which reads as "critical") and never free points for missing data.
 */
export function healthScoreOrNull(
  parts: Array<{ value: number | null; weight: number }>,
): number | null {
  const measured = parts.filter(
    (p): p is { value: number; weight: number } => isFiniteNumber(p.value),
  );
  const totalWeight = measured.reduce((s, p) => s + p.weight, 0);
  if (totalWeight === 0) return null;
  return Math.round(
    measured.reduce((s, p) => s + p.value * p.weight, 0) / totalWeight,
  );
}

/**
 * Usage as a % of limit, or null when either side is unknown or the
 * limit is not positive (unknown limit is not "0% consumed").
 */
export function usagePercentOrNull(
  used: unknown,
  limit: unknown,
): number | null {
  if (!isFiniteNumber(used) || !isFiniteNumber(limit) || limit <= 0) return null;
  return Math.round((used / limit) * 100);
}

/** A count from an API payload, or null when the field is absent. */
export function countOrNull(value: unknown): number | null {
  return isFiniteNumber(value) ? value : null;
}
