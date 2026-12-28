import { Request, Response, NextFunction, RequestHandler } from 'express';
import { createRateLimit } from './rate-limit';
import { parseStrictEnvInt, MAX_CHAT_IN_FLIGHT_CAP } from '../utils/env-config';
import { recordChatBusyRejection, registerChatConcurrencyGauge } from '../utils/chat-turn-stats';

/**
 * Load guards for the public chat mount (sell-gate hunt 2026-12-20
 * P1-3 / P2-4). Chat turns serialize on the sync DB bridge
 * (Atomics.wait, one worker connection), so abusive or excess POSTs
 * must be rejected BEFORE any DB-backed middleware (auth, tenant,
 * origin, quota) runs — previously the chat IP limiter lived inside
 * the router, behind all of those sync DB ops.
 */

// Shared with routes/chat.ts so the mount limiter and the in-router
// limiter can never drift apart on budget or copy.
export const CHAT_RATE_LIMIT_WINDOW_MS = 60_000;
export const CHAT_MAX_MESSAGES_PER_IP = 20;
export const CHAT_RATE_LIMIT_MESSAGE =
  'Rate limit exceeded. Please wait a moment before sending another message.';

/**
 * Per-IP chat limiter mounted ahead of DB middleware on /api/chat.
 * POST-only: GET history/events polls keep their existing budgets
 * (history limiter in the router, global limiter) and must not burn
 * the message budget. Same 20/min/IP budget and message as the
 * in-router limiter, which stays as defence-in-depth for direct
 * router mounts; both count in lockstep for authenticated turns, so
 * the effective limit for legitimate traffic is unchanged. The one
 * deliberate change: unauthenticated/abusive POSTs now also count
 * (and are rejected) before paying sync DB ops.
 */
export function createChatMountIpLimiter(): RequestHandler {
  return createRateLimit({
    windowMs: CHAT_RATE_LIMIT_WINDOW_MS,
    max: CHAT_MAX_MESSAGES_PER_IP,
    keyFn: (req) => `ip:${req.ip || 'unknown'}`,
    message: CHAT_RATE_LIMIT_MESSAGE,
    skip: (req) => req.method !== 'POST',
  });
}

// Honest busy copy. The widget matches this exact string (via the
// CHAT_BUSY code) and renders its localized 'error.busy' bubble with
// a Try again button — keep the literal in sync with
// packages/widget/src/stream-client.ts CHAT_BUSY_MESSAGE.
export const CHAT_BUSY_MESSAGE =
  "We're handling a lot of chats right now — please wait a few seconds and try again.";
export const CHAT_BUSY_CODE = 'CHAT_BUSY';
export const DEFAULT_CHAT_MAX_IN_FLIGHT = 20;
export const CHAT_BUSY_RETRY_AFTER_SECONDS = 5;

export interface ChatConcurrencyCapOptions {
  /** Max simultaneous chat turns; defaults to CHAT_MAX_IN_FLIGHT env, else 20. */
  maxInFlight?: number;
  retryAfterSeconds?: number;
}

/**
 * Resolve the in-flight cap. An explicit option wins, then the
 * CHAT_MAX_IN_FLIGHT env var. Anything non-numeric or < 1 falls back
 * to the default: a typo must never silently uncap chat turns on the
 * single-instance sync-DB bridge. Env parse is digits-only with a
 * hard cap (ops 1232): Number('1e3')=1000 / '999999' previously
 * uncapped concurrency silently while preflight stayed green.
 */
export function resolveChatMaxInFlight(explicit?: number): number {
  if (explicit !== undefined) {
    return Number.isFinite(explicit) && explicit >= 1
      ? Math.floor(explicit) : DEFAULT_CHAT_MAX_IN_FLIGHT;
  }
  const parsed = parseStrictEnvInt(process.env.CHAT_MAX_IN_FLIGHT);
  if (parsed !== undefined && parsed >= 1 && parsed <= MAX_CHAT_IN_FLIGHT_CAP) return parsed;
  return DEFAULT_CHAT_MAX_IN_FLIGHT;
}

/**
 * In-flight concurrency cap for chat turns (POST only; history/events
 * polls pass through). Under the cap behaviour is identical — the
 * slot is released when the response finishes or the client
 * disconnects, whichever comes first. Over the cap the turn is
 * rejected immediately with an honest 503 busy response instead of
 * queueing unboundedly on the sync DB bridge + LLM; the widget's
 * retry ladder (1.5s/4s/8s JSON retries on 5xx) gives the visitor a
 * real chance to land once a slot frees, then renders busy copy.
 *
 * Per-process, like the rate limiter: with N instances the effective
 * cap is N × max (single Render instance today).
 */
export function createChatConcurrencyCap(opts: ChatConcurrencyCapOptions = {}): RequestHandler {
  const maxInFlight = resolveChatMaxInFlight(opts.maxInFlight);
  const retryAfterSeconds = opts.retryAfterSeconds ?? CHAT_BUSY_RETRY_AFTER_SECONDS;
  let inFlight = 0;
  // Ops 1653: rejected visitors never become pipeline turns, so
  // checks.chat read healthy through saturation. Register the live
  // gauge and count each rejection (counts only, no tenant/IP).
  registerChatConcurrencyGauge(() => ({ inFlight, maxInFlight }));

  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method !== 'POST') return next();
    if (inFlight >= maxInFlight) {
      recordChatBusyRejection();
      res.setHeader('Retry-After', String(retryAfterSeconds));
      return res.status(503).json({
        error: CHAT_BUSY_MESSAGE,
        code: CHAT_BUSY_CODE,
        message: CHAT_BUSY_MESSAGE,
        retryAfterSeconds,
      });
    }
    inFlight++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      inFlight = Math.max(0, inFlight - 1);
    };
    // 'finish' = response flushed; 'close' = client went away first
    // (or stream ended). Either way the turn no longer holds the
    // bridge/LLM, so the slot frees exactly once.
    res.once('finish', release);
    res.once('close', release);
    next();
  };
}
