import { Request, Response, NextFunction } from 'express';

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

/** Per IP+account login bucket key. */
export function loginIpEmailKey(req: Request): string {
  const email = typeof (req.body as any)?.email === 'string' ? (req.body as any).email.toLowerCase() : '';
  return `login:${req.ip || 'unknown'}:${email}`;
}

/**
 * Per-account-only login bucket key (no IP): caps credential stuffing
 * against one account from rotating IPs, which the IP+email bucket
 * alone cannot. Pair with a higher cap than the IP+email bucket so a
 * shared NAT / attacker cannot trivially lock the real user out.
 */
export function loginEmailKey(scope: string): (req: Request) => string {
  return (req: Request) => {
    const email = typeof (req.body as any)?.email === 'string' ? (req.body as any).email.trim().toLowerCase() : '';
    return `${scope}-email:${email}`;
  };
}

export function hasEmailBody(req: Request): boolean {
  return typeof (req.body as any)?.email === 'string' && (req.body as any).email.trim().length > 0;
}

export interface RateLimitOptions {
  windowMs: number;
  max: number;
  keyFn?: (req: Request) => string;
  message?: string;
  skip?: (req: Request) => boolean;
  /** Cap on tracked keys; oldest entries are evicted past this. */
  maxKeys?: number;
}

/**
 * Fixed-window, in-memory rate limiter.
 *
 * LIMITATION (documented, accepted for now): state is per-process. With N
 * API instances behind a load balancer the effective limit is up to
 * N × max, and counters reset on deploy/restart. A shared store (Redis)
 * is required for exact cross-instance limits — no such infra is
 * provisioned today, so this bounds abuse per instance rather than
 * guaranteeing a global cap. Key count is capped so attacker-controlled
 * keys (IPs, emails) cannot grow memory without bound.
 */
export function createRateLimit(options: RateLimitOptions) {
  const {
    windowMs, max, keyFn,
    message = 'Too many requests. Please try again later.',
    skip, maxKeys = 10_000,
  } = options;
  const store = new Map<string, RateLimitEntry>();

  const cleanup = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of store) {
      if (entry.resetAt <= now) store.delete(key);
    }
  }, 60000);
  if (cleanup.unref) cleanup.unref();

  function evictIfNeeded(now: number): void {
    if (store.size < maxKeys) return;
    for (const [key, entry] of store) {
      if (entry.resetAt <= now) store.delete(key);
      if (store.size < maxKeys) return;
    }
    // Still full of live entries: evict oldest-inserted (Map order).
    for (const key of store.keys()) {
      store.delete(key);
      if (store.size < maxKeys) return;
    }
  }

  return (req: Request, res: Response, next: NextFunction) => {
    // Skip untouched paths (e.g. /api/admin) so public widget traffic never
    // shares a budget with dashboard polling; those routes get their own limiter.
    if (skip && skip(req)) return next();
    const key = keyFn ? keyFn(req) : (req.ip || 'unknown');
    const now = Date.now();
    let entry = store.get(key);

    if (!entry || entry.resetAt <= now) {
      evictIfNeeded(now);
      entry = { count: 0, resetAt: now + windowMs };
      store.set(key, entry);
    }

    if (entry.count >= max) {
      const retryAfterMs = entry.resetAt - now;
      res.setHeader('Retry-After', String(Math.ceil(retryAfterMs / 1000)));
      res.setHeader('RateLimit-Limit', String(max));
      res.setHeader('RateLimit-Remaining', '0');
      res.setHeader('RateLimit-Reset', String(Math.ceil(retryAfterMs / 1000)));
      return res.status(429).json({ error: message });
    }
    entry.count++;
    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, max - entry.count)));
    res.setHeader('RateLimit-Reset', String(Math.ceil((entry.resetAt - now) / 1000)));

    next();
  };
}
