import { createHash } from 'crypto';

/**
 * Flood ceilings for outbound webhook / Slack dispatch (security78).
 *
 * The mail channels are all capped (auth security73, invite 74,
 * demo-visitor 75, lead-alert + booking-decision 76, reminder /
 * follow-up / ROI 77), but the Slack / custom-webhook POSTs beside
 * them had no bound at all. Existing limits did not cover it: the
 * SSRF guard validates WHERE a send may go, not how many; 20
 * registered webhooks per tenant (security58), replay 30/hour per
 * tenant (security59) and the handoff trigger's 30/min per tenant
 * (security63) all multiply across workspaces mintable at the
 * 120/15min account-creation ceiling (security71/72). Pointing a
 * minted tenant's Slack/custom webhook URL — and its registered
 * webhooks — at a victim URL and generating leads/handoffs on its
 * own widget sent unbounded POSTs to an arbitrary endpoint from
 * BurFlow's servers (x3 with alert retries), and the delivery queue
 * drained 50/pass into the same victim indefinitely.
 *
 * Two layers, claimed synchronously together or not at all:
 * per-target 60/hour shared across BOTH channel classes (direct
 * alert dispatch and the registered-webhook worker), so alternating
 * Slack/custom/registered cannot multiply one victim's allowance;
 * plus a global 480/15min per channel class, separate so a direct
 * flood cannot lock out registered deliveries or vice versa. The
 * target key is a hash of origin+pathname (query stripped — query
 * churn must not mint fresh buckets; the path stays because every
 * Slack workspace shares hooks.slack.com and only the path names
 * the channel; hashing keeps the bearer path out of memory dumps
 * and logs). Path churn on one victim host is bounded by the global
 * ceilings. Claimed only when a real send is about to happen: no
 * config, threshold-suppressed, inactive-webhook and missing-secret
 * dispatches consume nothing, so junk cannot burn the budget and
 * lock out real owners. A claimed slot is not refunded on provider
 * failure — the attempt already left the building. Past the ceiling
 * only the outbound POST stops: the lead still captures, alert
 * email still sends, and a registered delivery is deferred with its
 * attempt unburned. In-process, like the other rate limiters;
 * single-instance deployment.
 *
 * Tradeoff: a legit channel receiving >60 lead alerts/hour to one
 * exact URL, or >480 platform-wide sends/15min in one class, sees
 * further POSTs suppressed/deferred until the window slides — the
 * leads themselves remain in the dashboard. Constants here if
 * Burhan wants them raised.
 */
export const OUTBOUND_WEBHOOK_PER_TARGET_MAX_PER_HOUR = 60;
export const OUTBOUND_WEBHOOK_PER_TARGET_WINDOW_MS = 3_600_000;
export const OUTBOUND_WEBHOOK_DIRECT_GLOBAL_MAX_PER_WINDOW = 480;
export const OUTBOUND_WEBHOOK_REGISTERED_GLOBAL_MAX_PER_WINDOW = 480;
export const OUTBOUND_WEBHOOK_GLOBAL_WINDOW_MS = 900_000;

export type OutboundWebhookChannel = 'direct' | 'registered';

const targetSentAt = new Map<string, number[]>();
const directGlobalSentAt: number[] = [];
const registeredGlobalSentAt: number[] = [];

function pruneSentAt(sentAt: number[], cutoff: number): void {
  while (sentAt.length > 0 && sentAt[0] <= cutoff) sentAt.shift();
}

/** Hashed origin+pathname key, or null for an unparseable URL (the
 *  send itself will fail validation; junk consumes nothing). */
function targetKey(rawUrl: string): string | null {
  let parsed: URL;
  try { parsed = new URL(String(rawUrl || '')); } catch { return null; }
  if (!parsed.hostname) return null;
  return createHash('sha256')
    .update(`${parsed.origin}${parsed.pathname}`)
    .digest('hex');
}

/**
 * Claim one outbound send to `url` on `channel`. Returns true when
 * the send may proceed (per-target + global slots claimed), false
 * when either ceiling is hit (nothing claimed).
 */
export function tryConsumeOutboundWebhook(
  channel: OutboundWebhookChannel,
  url: string,
  nowMs: number = Date.now(),
): boolean {
  const key = targetKey(url);
  if (!key) return false;
  const globalSentAt = channel === 'direct' ? directGlobalSentAt : registeredGlobalSentAt;
  const globalMax = channel === 'direct'
    ? OUTBOUND_WEBHOOK_DIRECT_GLOBAL_MAX_PER_WINDOW
    : OUTBOUND_WEBHOOK_REGISTERED_GLOBAL_MAX_PER_WINDOW;
  pruneSentAt(globalSentAt, nowMs - OUTBOUND_WEBHOOK_GLOBAL_WINDOW_MS);
  const targetCutoff = nowMs - OUTBOUND_WEBHOOK_PER_TARGET_WINDOW_MS;
  const sentAt = targetSentAt.get(key);
  if (sentAt) {
    pruneSentAt(sentAt, targetCutoff);
    if (sentAt.length === 0) targetSentAt.delete(key);
    else if (sentAt.length >= OUTBOUND_WEBHOOK_PER_TARGET_MAX_PER_HOUR) return false;
  }
  if (globalSentAt.length >= globalMax) return false;
  const next = targetSentAt.get(key) || [];
  next.push(nowMs);
  targetSentAt.set(key, next);
  globalSentAt.push(nowMs);
  // Opportunistic sweep so distinct-target churn cannot grow the map
  // without bound between claims (claims themselves are already
  // bounded by the global ceilings).
  if (targetSentAt.size > 4096) {
    for (const [k, v] of targetSentAt) {
      pruneSentAt(v, targetCutoff);
      if (v.length === 0) targetSentAt.delete(k);
    }
  }
  return true;
}
