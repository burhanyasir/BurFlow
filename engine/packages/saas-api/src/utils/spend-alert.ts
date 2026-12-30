/**
 * Spend-cap early alert (platform-dec30, problem 13): the per-plan
 * monthly spend cap in routes/chat.ts only spoke when it was already
 * exhausted (visitor-facing 429). Crossing 80% now logs one operator
 * alert per tenant+period so the owner/operator sees it coming.
 * Bounded in-memory dedupe (restart may re-alert once — acceptable
 * for a log alert; the cap itself is DB-backed usage).
 */
const alerted = new Set<string>();
const MAX_ALERTED = 5000;
export const SPEND_ALERT_RATIO = 0.8;

export function shouldAlertSpend(
  tenantId: string,
  period: string,
  currentCostUsd: number,
  capUsd: number,
): boolean {
  if (!tenantId || !period) return false;
  if (!Number.isFinite(currentCostUsd) || !Number.isFinite(capUsd) || capUsd <= 0) return false;
  if (currentCostUsd < capUsd * SPEND_ALERT_RATIO) return false;
  const key = `${tenantId}|${period}`;
  if (alerted.has(key)) return false;
  if (alerted.size >= MAX_ALERTED) alerted.clear();
  alerted.add(key);
  return true;
}
