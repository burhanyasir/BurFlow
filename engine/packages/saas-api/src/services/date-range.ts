/**
 * Shared yyyy-mm-dd range validation for analytics/report endpoints.
 * Unvalidated strings were compared lexicographically in SQL, so
 * `startDate=garbage` or `2026-13-99` silently returned empty (or
 * full) metrics that looked like real zero-data instead of an error.
 */
export function validateDateRange(
  startDate?: string,
  endDate?: string,
): { error: string; field: string } | null {
  for (const [field, value] of [['startDate', startDate], ['endDate', endDate]] as const) {
    if (!value) continue;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      return { error: `${field} must be yyyy-mm-dd`, field };
    }
    const parsed = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
      return { error: `${field} must be a real calendar date`, field };
    }
  }
  if (startDate && endDate && startDate > endDate) {
    return { error: 'startDate must be on or before endDate', field: 'startDate' };
  }
  return null;
}
