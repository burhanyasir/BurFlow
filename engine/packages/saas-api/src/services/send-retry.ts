import { createLogger, createContextLogger } from '@conversation-engine/logger';

const logger = createLogger('saas-api:send-retry');

/**
 * Bounded in-process retry for fire-and-forget alert sends (lead alerts
 * to Slack / custom webhook / email).
 *
 * Before this, every alert channel was `void send().catch(log)`: one
 * Slack 5xx, Resend hiccup or network blip and the qualified-lead alert
 * was silently gone forever — the tenant never learned the alert path
 * was broken. This mirrors the outbound-webhook delivery policy
 * (maxAttempts 3, exponential backoff in repositories.markFailed) for
 * channels that have no delivery table to queue into: 3 attempts total,
 * waiting 30s then 2m between them, which rides out a provider blip
 * without holding the chat request (dispatch stays fire-and-forget).
 *
 * Honest limits: the retry state lives in this process, so a restart
 * inside the backoff window still loses the alert. A durable outbox
 * (webhook_deliveries-style) is the follow-up; writing the failure into
 * lead.metadata from here was rejected because that blob is
 * read-modify-written by booking flows and an async alert write could
 * clobber a staff booking decision.
 *
 * Terminal vs retryable mirrors the webhook worker: a 4xx response
 * (bad webhook URL, revoked token) will never succeed on retry, so it
 * fails immediately instead of burning attempts — except 408/429,
 * which are explicitly transient. Senders attach `status` to the error
 * they throw for this classification.
 */
export const ALERT_RETRY_DELAYS_MS = [30_000, 120_000];

export interface SendRetryOptions {
  /** Waits between attempts; attempts = delays + 1. Test seam. */
  retryDelaysMs?: number[];
}

/** Error copy with URLs stripped: a Slack/custom webhook URL is a
 *  bearer secret and fetch errors can embed the full URL. */
function safeError(err: unknown): Error {
  const message = err instanceof Error ? err.message : String(err);
  return new Error(message.replace(/https?:\/\/\S+/gi, '[url redacted]').slice(0, 300));
}

function isTerminalError(err: unknown): boolean {
  // SSRF-blocked target: retrying only probes the guard (same rule as
  // the outbound webhook worker).
  if (err instanceof Error && err.name === 'SsrfBlockedError') return true;
  const status = (err as { status?: unknown } | null)?.status;
  return typeof status === 'number'
    && status >= 400 && status < 500
    && status !== 408 && status !== 429;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    // A pending alert retry must never hold the process open on
    // shutdown; the server staying up is what keeps retries alive.
    if (typeof timer.unref === 'function') timer.unref();
  });
}

/**
 * Run `send` with bounded retries. Resolves true when an attempt
 * succeeds, false after the final failure (already logged at error
 * level with channel + lead id so the loss is visible in logs, never
 * silent). Never throws: alert delivery must not break the caller.
 */
export async function sendWithRetry(
  channel: string,
  leadId: string | undefined,
  send: () => Promise<void>,
  opts?: SendRetryOptions,
): Promise<boolean> {
  const delays = opts?.retryDelaysMs ?? ALERT_RETRY_DELAYS_MS;
  let lastErr: unknown;
  let attemptsMade = 0;
  for (let attempt = 1; attempt <= delays.length + 1; attempt++) {
    attemptsMade = attempt;
    try {
      await send();
      if (attempt > 1) {
        createContextLogger(logger).info(
          { channel, leadId, attempt }, 'Lead alert delivered after retry');
      }
      return true;
    } catch (err) {
      lastErr = err;
      if (isTerminalError(err) || attempt > delays.length) break;
      createContextLogger(logger).warn(
        { err: safeError(err), channel, leadId, attempt, nextRetryMs: delays[attempt - 1] },
        'Lead alert send failed; retry scheduled');
      await sleep(delays[attempt - 1]);
    }
  }
  createContextLogger(logger).error(
    { err: safeError(lastErr), channel, leadId, attempts: attemptsMade },
    'Lead alert delivery failed after all retries — alert lost, lead itself is saved');
  return false;
}
