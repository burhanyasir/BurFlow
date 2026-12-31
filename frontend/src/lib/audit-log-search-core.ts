// Audit Logs search pacing (Settings > Audit Logs).
//
// Typing in the audit search box used to fire one /audit request per
// keystroke with no race guard: on a slow/cold backend an earlier
// response could land after a newer one and overwrite the table with
// results for a stale query. The section now debounces the search
// text and applies only the latest request's outcome.

export const AUDIT_SEARCH_DEBOUNCE_MS = 300;

/** True only when `seq` is still the most recently issued request. */
export function isLatestAuditRequest(seq: number, latestSeq: number): boolean {
  return seq === latestSeq;
}
