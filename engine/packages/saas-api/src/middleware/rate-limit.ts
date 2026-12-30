import { Request, Response, NextFunction } from 'express';
import { createHash } from 'crypto';
import { isIPv6 } from 'net';

/**
 * Canonical rate-limit identity for an IP (ops2153).
 *
 * Limiters keyed on the raw req.ip string, so a visitor with a
 * routed IPv6 /64 (typical residential/VPS allocation) rotated the
 * host part per request and got a fresh bucket every time — chat,
 * login, widget-token and global limits all evadable without
 * spoofing anything. Respelling one address (expanded/compressed,
 * upper case, ::ffff:a.b.c.d vs a.b.c.d, zone id) also minted a
 * fresh bucket. IPv6 therefore keys on its /64 (one household/LAN,
 * the IPv4-NAT analogue; /56 would group ~256 households),
 * IPv4-mapped IPv6 keys as the IPv4, IPv4 canonicalises leading
 * zeros. Non-IP values pass through unchanged.
 */
export function normalizeIpForRateLimit(ip: string): string {
  const bare = ip.split('%')[0];
  if (isIPv6(bare)) {
    const groups = expandIpv6(bare);
    if (!groups) return ip;
    const mapped = groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff;
    if (mapped) return `${groups[6] >> 8}.${groups[6] & 0xff}.${groups[7] >> 8}.${groups[7] & 0xff}`;
    return `${groups.slice(0, 4).map((g) => g.toString(16)).join(':')}::/64`;
  }
  const quad = parseIpv4Quad(bare);
  if (quad) return quad;
  return ip;
}

function parseIpv4Quad(value: string): string | null {
  const parts = value.split('.');
  if (parts.length !== 4) return null;
  const nums: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (n > 255) return null;
    nums.push(n);
  }
  return nums.join('.');
}

function expandIpv6(value: string): number[] | null {
  let tail: number[] = [];
  let body = value;
  const lastColon = value.lastIndexOf(':');
  const lastPart = value.slice(lastColon + 1);
  if (lastPart.includes('.')) {
    const quad = parseIpv4Quad(lastPart);
    if (!quad) return null;
    const [a, b, c, d] = quad.split('.').map(Number);
    tail = [(a << 8) | b, (c << 8) | d];
    body = value.slice(0, lastColon);
    // "::ffff:1.2.3.4" leaves body "::ffff"; "1.2.3.4" alone is not IPv6.
    if (body.endsWith(':')) body += ':';
  }
  const halves = body.split('::');
  if (halves.length > 2) return null;
  const parseSide = (side: string): number[] | null => {
    if (side === '') return [];
    const out: number[] = [];
    for (const part of side.split(':')) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(part)) return null;
      out.push(parseInt(part, 16));
    }
    return out;
  };
  const head = parseSide(halves[0]);
  const rest = halves.length === 2 ? parseSide(halves[1]) : [];
  if (!head || !rest) return null;
  const known = head.length + rest.length + tail.length;
  if (halves.length === 1 && known !== 8) return null;
  if (known > 8) return null;
  return [...head, ...Array(8 - known).fill(0), ...rest, ...tail];
}

/**
 * Normalize IP material inside a composite limiter key
 * ("ip-tenant:<ip>:<tenant>", "login:<ip>:<email>", plain "<ip>").
 * Central class guard in createRateLimit, like the security7 key
 * bound below: every keyFn inherits it, none can forget. Only runs
 * that validate as a real IP are rewritten; tenant/email/UUID
 * suffixes stay distinct. One ambiguity is resolved fail-closed: a
 * trailing suffix segment that is itself a valid hextet (a pure
 * <=4-hex tenant slug) is consumed into the address — same /64,
 * shared bucket — because preferring the shorter parse would let
 * compressed-form host rotation evade again. An email suffix is
 * recognised by the following '@' and never consumed.
 */
export function normalizeRateLimitKey(key: string): string {
  return key.replace(/[0-9a-fA-F:.]+(?:%[0-9a-zA-Z]+)?/g, (run, offset: number) => {
    const nextChar = key[offset + run.length] || '';
    return normalizeKeyRun(run, nextChar) ?? run;
  });
}

function normalizeKeyRun(run: string, nextChar: string): string | null {
  const zoneAt = run.indexOf('%');
  let body = zoneAt >= 0 ? run.slice(0, zoneAt) : run;
  // Email local part glued to the address ("login:<ip>:cafe@x"):
  // the last colon segment is the mailbox, not address material.
  // It is set aside for parsing and re-attached verbatim.
  let emailSuffix = '';
  if (nextChar === '@' && body.includes(':')) {
    const cut = body.lastIndexOf(':');
    emailSuffix = body.slice(cut);
    body = body.slice(0, cut);
  }
  const colonCount = (body.match(/:/g) || []).length;
  if (colonCount < 2) {
    // Plain IPv4 (possibly leading-zero respelling) or not an IP.
    const lead = body.startsWith(':') ? 1 : 0;
    const quad = parseIpv4Quad(body.slice(lead));
    return quad ? body.slice(0, lead) + quad + emailSuffix : null;
  }
  // The run may carry separator colons ("login:" + "::ffff:..." is
  // ":::ffff:...") and one glued suffix segment (tenant UUID head).
  // Try longest valid parse first; at most one segment dropped, so
  // a bogus run can never shrink into a valid "::" prefix.
  for (let lead = 0; lead <= 2; lead++) {
    if (lead > 0 && body[lead - 1] !== ':') break;
    let candidate = body.slice(lead);
    for (let drop = 0; drop <= 1; drop++) {
      const trimmed = candidate.replace(/:+$/, '');
      if (isIPv6(trimmed)) {
        const remainder = body.slice(lead + trimmed.length);
        return body.slice(0, lead) + normalizeIpForRateLimit(trimmed) + remainder + emailSuffix;
      }
      const cut = candidate.lastIndexOf(':');
      if (cut < 0) break;
      candidate = candidate.slice(0, cut);
    }
  }
  // Plain IPv4 with a glued suffix segment ("<ip>:<tenant>") reaches
  // here with 2+ colons but is not IPv6; canonicalise the quad.
  const quadMatch = body.match(/^(:?)(\d{1,3}(?:\.\d{1,3}){3})(:.*)?$/);
  if (quadMatch) {
    const quad = parseIpv4Quad(quadMatch[2]);
    if (quad) return quadMatch[1] + quad + (quadMatch[3] || '') + emailSuffix;
  }
  return null;
}

/**
 * Bound an attacker-controlled key part. Login keys embedded the raw
 * email — up to the 256kb auth body cap — as a map key, so the 10k
 * key cap still allowed gigabytes of retained keys from
 * unauthenticated requests (security7). Short values stay readable;
 * long ones hash (distinct + stable, never truncated into collisions
 * between different long emails sharing a prefix).
 */
function boundKeyPart(value: string): string {
  if (value.length <= 64) return value;
  return `h:${createHash('sha256').update(value).digest('hex')}`;
}

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

/** Per IP+account login bucket key. */
export function loginIpEmailKey(req: Request): string {
  const email = typeof (req.body as any)?.email === 'string' ? (req.body as any).email.trim().toLowerCase() : '';
  return `login:${req.ip || 'unknown'}:${boundKeyPart(email)}`;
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
    return `${scope}-email:${boundKeyPart(email)}`;
  };
}

export function hasEmailBody(req: Request): boolean {
  return typeof (req.body as any)?.email === 'string' && (req.body as any).email.trim().length > 0;
}

/**
 * Paths exempt from the GLOBAL per-IP limiter (index.ts mounts it
 * before every router):
 *  - /api/admin/* — dashboard polling has its own 300/min limiter;
 *    sharing the public widget budget caused spurious 429s.
 *  - Exact GET/HEAD liveness paths (both health mounts). security70
 *    left liveness deliberately uncapped — a 429 there can
 *    restart-loop the process — but the global limiter in front of
 *    the health routers capped it anyway at 100/min/IP (load2153).
 *    The handler is a non-blocking flag read in production, so an
 *    exempt flood costs no DB work. DB-probing detailed/ready are
 *    NOT exempt: they keep the global cap plus their shared
 *    600/min health-probe bucket below.
 */
const LIVENESS_PATHS = new Set([
  '/health', '/health/live', '/live',
  '/api/health', '/api/health/live', '/api/live',
]);

export function isGlobalRateLimitExempt(req: Request): boolean {
  // Segment-boundary, case-insensitive (hunt1953 H3): Express mounts
  // are segment-boundary, so a bare '/api/admin' prefix exempted
  // /api/administrator and /api/adminXYZ — paths matching NO admin
  // mount (1MB parser, 300/min limiter, routes) — leaving them with
  // the global 10MB JSON parser and no rate limit at all. Express
  // routing is case-insensitive, so /API/ADMIN/... reaches the admin
  // mounts and stays exempt; lookalikes in any case do not.
  const lowerPath = req.path.toLowerCase();
  if (lowerPath === '/api/admin' || lowerPath.startsWith('/api/admin/')) return true;
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  // Express routing is case-insensitive and trailing-slash tolerant,
  // so /health/, /HEALTH and /api/Live reach the same liveness
  // handlers — the exemption must cover every spelling the router
  // serves or a trailing-slash monitor is capped after all (ops0253).
  // Normalising before the exact-set check keeps detailed/ready
  // capped in every spelling.
  const path = req.path.toLowerCase().replace(/\/$/, '');
  return LIVENESS_PATHS.has(path);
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

  // Shared bucket for brand-new keys when the store is full of live,
  // near-limit entries that must not be evicted (see below).
  let overflow: RateLimitEntry | null = null;

  /**
   * Make room for a new key without resetting live buckets.
   *
   * Previously the oldest-inserted live entries were evicted, so an
   * attacker flooding distinct keys (IPs/emails — 10k one-shot requests)
   * evicted ANY existing bucket, including their own login bucket at
   * the cap, resetting it to zero. Now: expired entries go first, then
   * a batch of the LOWEST-count live entries (one-shot flood keys are
   * count 1; a bucket worth protecting is near its cap). Entries at or
   * over half the cap are never evicted — if the store is full of
   * those, new keys share the overflow bucket instead, so a flood can
   * at worst throttle other brand-new keys, never reset a live limit.
   * Returns false when no room could be made (use overflow).
   */
  function evictIfNeeded(now: number): boolean {
    if (store.size < maxKeys) return true;
    for (const [key, entry] of store) {
      if (entry.resetAt <= now) store.delete(key);
    }
    if (store.size < maxKeys) return true;
    const protectedAt = max <= 1 ? 1 : Math.max(2, Math.ceil(max / 2));
    const candidates = [...store.entries()]
      .filter(([, entry]) => entry.count < protectedAt)
      .sort((a, b) => a[1].count - b[1].count || a[1].resetAt - b[1].resetAt);
    // Evict a batch so the sort is amortized under a sustained flood.
    const batch = Math.max(1, Math.floor(maxKeys / 10));
    let evicted = 0;
    for (const [key] of candidates) {
      if (evicted >= batch && store.size < maxKeys) break;
      store.delete(key);
      evicted++;
    }
    return store.size < maxKeys;
  }

  return (req: Request, res: Response, next: NextFunction) => {
    // Skip untouched paths (e.g. /api/admin) so public widget traffic never
    // shares a budget with dashboard polling; those routes get their own limiter.
    if (skip && skip(req)) return next();
    // Class guard: no keyFn may retain an unbounded attacker string
    // as a map key, whatever it embeds (security7).
    const rawKey = keyFn ? keyFn(req) : (req.ip || 'unknown');
    // Class guard: IP material in any key normalises to its /64 /
    // canonical form, so IPv6 rotation or respelling cannot mint a
    // fresh bucket whatever keyFn a route uses (ops2153).
    const normalizedKey = normalizeRateLimitKey(rawKey);
    const key = normalizedKey.length > 256 ? boundKeyPart(normalizedKey) : normalizedKey;
    const now = Date.now();
    let entry = store.get(key);

    if (!entry || entry.resetAt <= now) {
      if (entry) store.delete(key);
      if (evictIfNeeded(now)) {
        entry = { count: 0, resetAt: now + windowMs };
        store.set(key, entry);
      } else {
        if (!overflow || overflow.resetAt <= now) {
          overflow = { count: 0, resetAt: now + windowMs };
        }
        entry = overflow;
      }
    }

    if (entry.count >= max) {
      const retryAfterMs = entry.resetAt - now;
      const retryAfterSeconds = Math.ceil(retryAfterMs / 1000);
      res.setHeader('Retry-After', String(retryAfterSeconds));
      res.setHeader('RateLimit-Limit', String(max));
      res.setHeader('RateLimit-Remaining', '0');
      res.setHeader('RateLimit-Reset', String(retryAfterSeconds));
      // Ops2253: the wait also rides the body (CHAT_BUSY precedent).
      // Header-only was unreadable cross-origin (CORS exposed only
      // X-Request-Id), so the widget ladder retried inside the
      // window and settled on generic unavailable.
      return res.status(429).json({ error: message, code: 'RATE_LIMITED', retryAfterSeconds });
    }
    entry.count++;
    res.setHeader('RateLimit-Limit', String(max));
    res.setHeader('RateLimit-Remaining', String(Math.max(0, max - entry.count)));
    res.setHeader('RateLimit-Reset', String(Math.ceil((entry.resetAt - now) / 1000)));

    next();
  };
}

/**
 * Shared re-authentication bucket (security42): password change,
 * account deletion, workspace deletion and ownership transfer all
 * verify the account password behind a bearer JWT. Login was capped
 * per account, but these reauth endpoints accepted unlimited
 * current-password guesses (only the global per-IP budget, which IP
 * rotation bypasses), each burning a bcrypt compare — a stolen
 * 7-day token could brute-force the very barrier meant to stop it.
 * One bucket keyed by the authenticated user (IP fallback when the
 * route runs without auth) shared across all four endpoints, so
 * switching endpoints or IPs does not reset the budget. Must be
 * mounted after authentication so req.user.sub is present.
 */
/**
 * Shared ceiling for the unauthenticated DB-probing health endpoints
 * (security70): /health/detailed (SELECT 1 + schema_migrations query)
 * and /ready (SELECT 1), at both the root and /api mounts. Bounded
 * only by the global per-IP limiter before, so rotating IPs drove
 * unbounded database probes. One constant bucket shared across paths
 * and router instances (index.ts mounts the factory twice — a
 * per-instance limiter would double the ceiling by alternating
 * mounts). 600/min = 10/s is far above any monitor/load-harness poll
 * cadence. Liveness (/live, /health) is deliberately not capped: a
 * 429 there can restart-loop the process.
 */
export const HEALTH_PROBE_MAX_PER_MIN = 600;
export const healthProbeRateLimit = createRateLimit({
  windowMs: 60_000,
  max: HEALTH_PROBE_MAX_PER_MIN,
  keyFn: () => 'health-probe',
  message: 'Too many health probe requests. Please try again later.',
});

/**
 * Shared ceiling for unauthenticated account creation (security71 +
 * security72): /api/auth/signup and its /api/auth/register alias were
 * bounded only per source IP (10/15min), so rotating IPs drove
 * unbounded signups. Each accepted signup burns a bcrypt-12 hash,
 * writes user + tenant + widget-config + signup-event rows, sends a
 * verification email from the shared sender, and enqueues a 20-page
 * crawl of an attacker-chosen websiteUrl. The Google OAuth callback
 * had the same hole on the other channel (per-IP 30/15min only):
 * rotating IPs with many real Google accounts created unbounded
 * accounts, each burning a bcrypt hash plus user/tenant/widget/
 * signup-event/refresh rows. One constant bucket shared across BOTH
 * channels (alternating signup aliases or signup-vs-Google must not
 * double the ceiling). 120/15min = 480/hour is far above legitimate
 * signup cadence while bounding burn to 8/min sustained. Login and
 * existing-account Google sign-in are deliberately not in this
 * bucket: an account-creation flood must not lock existing users
 * out. The Google side consumes via tryConsumeAccountCreation()
 * inside the callback, only after Google verified the profile and
 * no existing account was found — a middleware cap on the callback
 * would let junk requests (bad state/code) burn the bucket and lock
 * out every Google login.
 */
export const SIGNUP_GLOBAL_MAX_PER_15MIN = 120;

const accountCreationBucket = (() => {
  let entry: RateLimitEntry | null = null;
  return {
    tryConsume(): { allowed: boolean; remaining: number; resetInMs: number } {
      const now = Date.now();
      if (!entry || entry.resetAt <= now) {
        entry = { count: 0, resetAt: now + 900000 };
      }
      const resetInMs = entry.resetAt - now;
      if (entry.count >= SIGNUP_GLOBAL_MAX_PER_15MIN) {
        return { allowed: false, remaining: 0, resetInMs };
      }
      entry.count++;
      return {
        allowed: true,
        remaining: Math.max(0, SIGNUP_GLOBAL_MAX_PER_15MIN - entry.count),
        resetInMs,
      };
    },
  };
})();

/** Consume one slot of the shared account-creation ceiling. */
export function tryConsumeAccountCreation(): boolean {
  return accountCreationBucket.tryConsume().allowed;
}

export const signupGlobalRateLimit = (_req: Request, res: Response, next: NextFunction) => {
  const { allowed, remaining, resetInMs } = accountCreationBucket.tryConsume();
  res.setHeader('RateLimit-Limit', String(SIGNUP_GLOBAL_MAX_PER_15MIN));
  res.setHeader('RateLimit-Remaining', String(remaining));
  res.setHeader('RateLimit-Reset', String(Math.ceil(resetInMs / 1000)));
  if (!allowed) {
    const retryAfterSeconds = Math.ceil(resetInMs / 1000);
    res.setHeader('Retry-After', String(retryAfterSeconds));
    return res.status(429).json({
      error: 'Too many signups right now. Please try again later.',
      code: 'RATE_LIMITED',
      retryAfterSeconds,
    });
  }
  next();
};

/**
 * Shared ceiling for unauthenticated login attempts (hunt1953 H2,
 * mirroring the signup bucket above): login was bounded per
 * IP+email (20/15min) and per email (50/15min) only, so rotating
 * IP+email pairs drove unbounded attempts, each burning one sync
 * bcrypt-12 compare (~0.3-0.6s) on the event loop — a few dozen
 * concurrent distinct logins freeze chat/health for everyone.
 * One constant bucket shared across BOTH login surfaces
 * (/api/auth/login + /api/owner/auth/login, the latter comparing
 * up to twice) so alternating surfaces cannot double the ceiling.
 * 60/min bounds sustained compare burn to ~1/s while staying far
 * above legitimate login cadence for a pre-scale SaaS; the short
 * window means an exhausted bucket recovers within a minute
 * instead of locking every user out for a quarter hour. Only
 * credential-shaped POSTs consume: junk without email+password
 * never reaches bcrypt, so it must not burn the bucket either.
 */
export const LOGIN_GLOBAL_MAX_PER_MIN = 60;

const loginBucket = (() => {
  let entry: RateLimitEntry | null = null;
  return {
    tryConsume(): { allowed: boolean; remaining: number; resetInMs: number } {
      const now = Date.now();
      if (!entry || entry.resetAt <= now) {
        entry = { count: 0, resetAt: now + 60000 };
      }
      const resetInMs = entry.resetAt - now;
      if (entry.count >= LOGIN_GLOBAL_MAX_PER_MIN) {
        return { allowed: false, remaining: 0, resetInMs };
      }
      entry.count++;
      return {
        allowed: true,
        remaining: Math.max(0, LOGIN_GLOBAL_MAX_PER_MIN - entry.count),
        resetInMs,
      };
    },
  };
})();

export const loginGlobalRateLimit = (req: Request, res: Response, next: NextFunction) => {
  const password = (req.body as any)?.password;
  if (req.method !== 'POST' || !hasEmailBody(req)
    || typeof password !== 'string' || password.length === 0) {
    return next();
  }
  const { allowed, remaining, resetInMs } = loginBucket.tryConsume();
  res.setHeader('RateLimit-Limit', String(LOGIN_GLOBAL_MAX_PER_MIN));
  res.setHeader('RateLimit-Remaining', String(remaining));
  res.setHeader('RateLimit-Reset', String(Math.ceil(resetInMs / 1000)));
  if (!allowed) {
    const retryAfterSeconds = Math.ceil(resetInMs / 1000);
    res.setHeader('Retry-After', String(retryAfterSeconds));
    return res.status(429).json({
      error: 'Too many login attempts right now. Please try again later.',
      code: 'RATE_LIMITED',
      retryAfterSeconds,
    });
  }
  next();
};

export const reauthRateLimit = createRateLimit({
  windowMs: 900000,
  max: 10,
  keyFn: (req: Request) => `reauth:${(req as any).user?.sub || req.ip || 'unknown'}`,
  message: 'Too many confirmation attempts. Please try again later.',
});
