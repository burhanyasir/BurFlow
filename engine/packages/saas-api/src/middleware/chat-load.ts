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

/**
 * Mount-chain shared budget (lat2153). Lat2053 bounded the chat
 * handler's pre-brain pool ops with one 7s budget, but anchored it
 * at handler start — the mount chain in front of the handler
 * (publicChatAuth tenant resolve, requireTenant row read,
 * requireAllowedOrigin tenant + widget-config, quota subscription
 * fresh every POST + count) ran ~5 sequential async-pool ops with
 * no shared bound. Each op carries pool queue wait
 * (connectionTimeoutMillis 4s) + query_timeout 5s against a pool of
 * max 5 with up to 20 turns in flight, and no SSE chunk is sent
 * until the handler runs, so a wedged or merely slow mount stage
 * held the turn past the widget's 25s stream idle attempt; the
 * JSON retry re-entered the same saturated pool and the visitor
 * ended in generic "temporarily unavailable". Slow-but-working
 * stages likewise stacked on top of the handler's 19s turn budget.
 *
 * createChatMountBudget stamps one anchor at mount entry; every
 * mount-stage pool op races the remaining budget via
 * raceChatMountStage, an exhausted budget dispatches nothing
 * further into the pool, and the stage answers the coded CHAT_BUSY
 * terminal (honest busy copy + Try again in the widget) instead of
 * a silent hang or a masked 401/500/generic 503. The chat handler
 * inherits the anchor (routes/chat.ts), so its pre-brain and
 * whole-turn budgets cover mount time too. The budget equals the
 * handler's pre-brain budget — keep in sync with
 * CHAT_PRE_BRAIN_BUDGET_MS in routes/chat.ts (that file imports
 * this one, so the constant cannot live there).
 *
 * The /api/chat mount stamps the anchor, and since lat2253 so do
 * the other public widget mounts a visitor depends on (token
 * mint, behaviour ingest, handoff) with the same shared budget.
 * The same stage middleware on unstamped mounts (dashboard) sees
 * no stamp and raceChatMountStage no-ops, keeping exact prior
 * semantics. Sync no-pool ops cannot be interrupted mid-call;
 * the budget still bounds how many start.
 */
export const CHAT_MOUNT_BUDGET_MS = 7_000;

export class ChatMountBudgetExceededError extends Error {
  readonly stage: string;
  constructor(stage: string, budgetMs: number) {
    super(`chat mount budget ${budgetMs}ms exceeded during ${stage}`);
    this.name = 'ChatMountBudgetExceededError';
    this.stage = stage;
  }
}

export function isChatMountBudgetExceeded(err: unknown): err is ChatMountBudgetExceededError {
  return err instanceof ChatMountBudgetExceededError;
}

export interface ChatMountBudgetOptions {
  /** Shared mount-chain budget; defaults to CHAT_MOUNT_BUDGET_MS. */
  budgetMs?: number;
}

export function createChatMountBudget(opts: ChatMountBudgetOptions = {}): RequestHandler {
  const budgetMs = typeof opts.budgetMs === 'number'
    && Number.isFinite(opts.budgetMs) && opts.budgetMs > 0
    ? opts.budgetMs : CHAT_MOUNT_BUDGET_MS;
  return (req: Request, _res: Response, next: NextFunction) => {
    (req as any).chatTurnStartedAt = Date.now();
    (req as any).chatMountBudgetMs = budgetMs;
    next();
  };
}

/**
 * Lat2353: scoped stamp for the remaining public widget bootstrap
 * surface — GET /config, GET /config/:tenantId, GET /context,
 * GET /snippet, POST /verify (paths relative to the /api/widget
 * mount). Lat2253 stamped token mint / behaviour / handoff, but
 * these five ran guard validation (tenant resolve + origin config)
 * plus 2-6 sequential handler pool reads unstamped, so a wedged or
 * slow pool stage held widget bootstrap to the widget's own client
 * timeouts and retries re-entered the same saturated pool. The
 * guard already honours the budget-expiry flag; the widget handlers
 * race their pool stages against the same anchor.
 *
 * Matching mirrors guardPublicWidgetRoutes exactly (Express routing
 * is case-insensitive / trailing-slash tolerant, HEAD counts as
 * GET) so no spelling variant reaches the routes unstamped.
 * Dashboard writes (PUT/PATCH /config), owner-config,
 * verify-install and token mint (own stamp) stay unstamped with
 * exact prior semantics. Lat0053 adds GET /homepage-tenant: it ran
 * on every homepage load unstamped, resolving the env tenant via
 * sync-bridge lookups; the handler now races its one pool query
 * against this same anchor.
 */
export function createWidgetBootstrapBudget(
  opts: ChatMountBudgetOptions = {},
): RequestHandler {
  const stamp = createChatMountBudget(opts);
  return (req: Request, res: Response, next: NextFunction) => {
    const path = req.path.length > 1 ? req.path.replace(/\/+$/, '') : req.path;
    const lowerPath = path.toLowerCase();
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    const isBootstrap = (method === 'GET' && (
      lowerPath === '/config' || lowerPath === '/context' || lowerPath === '/snippet'
      || lowerPath === '/homepage-tenant'
      || /^\/config\/[^/]+$/.test(lowerPath)
    )) || (method === 'POST' && lowerPath === '/verify');
    if (!isBootstrap) return next();
    return stamp(req, res, next);
  };
}

/** True when this request entered through the budgeted chat mount. */
export function hasChatMountBudget(req: Request): boolean {
  const startedAt = (req as any)?.chatTurnStartedAt;
  const budgetMs = (req as any)?.chatMountBudgetMs;
  return typeof startedAt === 'number' && Number.isFinite(startedAt)
    && typeof budgetMs === 'number' && Number.isFinite(budgetMs) && budgetMs > 0;
}

/**
 * True when a stamped request has already spent its whole shared
 * budget — for sync terminal work (handoff lead/handoff writes)
 * that cannot be raced mid-call: an exhausted budget must not
 * dispatch it at all, so the visitor gets the coded busy terminal
 * and can retry instead of a late silent success past the ladder.
 * Unstamped requests are never exhausted.
 */
export function chatMountBudgetExhausted(req: Request): boolean {
  if (!hasChatMountBudget(req)) return false;
  return Date.now() - (req as any).chatTurnStartedAt >= (req as any).chatMountBudgetMs;
}

/**
 * Race one mount-stage op against the remaining shared budget.
 * The op is a thunk so an already-exhausted budget never dispatches
 * it into the pool. A timed-out op keeps running server-side
 * (bounded by the pool's own queue/query timeouts); its late settle
 * is absorbed by the race handlers, never an unhandled rejection.
 * No stamp on the request = not the chat mount = op runs as before.
 */
export async function raceChatMountStage<T>(
  req: Request,
  stage: string,
  op: () => Promise<T> | T,
): Promise<T> {
  if (!hasChatMountBudget(req)) return op();
  const budgetMs = (req as any).chatMountBudgetMs as number;
  const remainingMs = budgetMs - (Date.now() - (req as any).chatTurnStartedAt);
  if (remainingMs <= 0) throw new ChatMountBudgetExceededError(stage, budgetMs);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve().then(op),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new ChatMountBudgetExceededError(stage, budgetMs)),
          remainingMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Coded busy terminal for a mount stage whose shared budget ran
 * out — same shape as the concurrency cap above, so the widget
 * ladder retries and finally renders its localized busy bubble
 * with Try again instead of generic unavailable.
 */
export function sendChatMountBusy(res: Response): Response {
  res.setHeader('Retry-After', String(CHAT_BUSY_RETRY_AFTER_SECONDS));
  return res.status(503).json({
    error: CHAT_BUSY_MESSAGE,
    code: CHAT_BUSY_CODE,
    message: CHAT_BUSY_MESSAGE,
    retryAfterSeconds: CHAT_BUSY_RETRY_AFTER_SECONDS,
  });
}
