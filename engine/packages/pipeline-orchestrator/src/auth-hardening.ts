/**
 * Auth hardening for the pipeline-orchestrator's own account routes
 * (POST /api/auth/signup|login, security151).
 *
 * The pipeline ships a second copy of the account auth surface beside
 * saas-api (docker-compose publishes :3456). It previously had none of
 * the saas-api fences: no rate limiting (unbounded credential stuffing
 * and account creation, each signup burning bcrypt + a tenant row), no
 * email/password/name validation (1-char passwords accepted, non-string
 * fields 500ing inside findByEmail), login ignoring
 * REQUIRE_EMAIL_VERIFICATION, unknown-email logins skipping the bcrypt
 * compare (timing enumeration), and a team-only member's login minting
 * a JWT claiming role 'owner' with no tenant.
 *
 * Budgets and policy mirror saas-api exactly (index.ts login/signup
 * limiters, middleware/validate PASSWORD_MIN/MAX + EMAIL_RE) so the two
 * surfaces cannot drift into a weaker twin again. Extracted from
 * server.ts (which boots on import) so the guard is unit-testable,
 * same pattern as internal-auth.ts.
 */

export const PIPELINE_AUTH_LIMITS = {
  // saas-api: 20/15min per IP+email AND 50/15min per email (rotating
  // IPs still capped per account).
  loginIpEmail: { windowMs: 900000, max: 20 },
  loginEmail: { windowMs: 900000, max: 50 },
  // saas-api: 10/15min per IP + 120/15min global account-creation cap.
  signupIp: { windowMs: 900000, max: 10 },
  signupGlobal: { windowMs: 900000, max: 120 },
} as const;

/**
 * Bcrypt hash of a random throwaway value, compared against when the
 * login email is unknown so unknown-account and wrong-password answers
 * cost the same bcrypt work (no timing enumeration). Not a credential:
 * the plaintext was random and discarded.
 */
export const DUMMY_PASSWORD_HASH =
  '$2a$10$OoexSL2uknS8Y5RN9O4lJOpLZB7w.CYCQNKFq5zL14MDkhnQv6zCO';

const MAX_TRACKED_KEYS = 10000;

export interface FixedWindowLimiter {
  consume(key: string): { ok: boolean; retryAfterSeconds: number };
}

/** Bounded in-memory fixed-window limiter (per-process, like saas-api). */
export function createFixedWindowLimiter(opts: {
  windowMs: number;
  max: number;
  now?: () => number;
}): FixedWindowLimiter {
  const now = opts.now ?? Date.now;
  const entries = new Map<string, { count: number; resetAt: number }>();
  return {
    consume(key: string) {
      const t = now();
      let entry = entries.get(key);
      if (!entry || entry.resetAt <= t) {
        if (!entry && entries.size >= MAX_TRACKED_KEYS) {
          // Prune expired first; if still full, fail closed for new
          // keys rather than evicting a live bucket (eviction would
          // hand a stuffer a fresh budget).
          for (const [k, v] of entries) {
            if (v.resetAt <= t) entries.delete(k);
          }
          if (entries.size >= MAX_TRACKED_KEYS) {
            return { ok: false, retryAfterSeconds: Math.ceil(opts.windowMs / 1000) };
          }
        }
        entry = { count: 0, resetAt: t + opts.windowMs };
        entries.set(key, entry);
      }
      if (entry.count >= opts.max) {
        return {
          ok: false,
          retryAfterSeconds: Math.max(1, Math.ceil((entry.resetAt - t) / 1000)),
        };
      }
      entry.count++;
      return { ok: true, retryAfterSeconds: 0 };
    },
  };
}

// Mirrors saas-api middleware/validate (EMAIL_RE, PASSWORD_MIN/MAX,
// NAME_MAX). Keep in sync.
const EMAIL_RE = /^[a-zA-Z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
const PASSWORD_MIN = 8;
const PASSWORD_MAX = 128;
const NAME_MAX = 100;

function isValidEmail(value: unknown): boolean {
  return typeof value === 'string' && value.length <= 254 && EMAIL_RE.test(value);
}

function bodyObject(body: unknown): Record<string, unknown> | null {
  return body && typeof body === 'object' && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : null;
}

/** Field errors for POST /api/auth/signup; empty array means valid. */
export function validatePipelineSignup(body: unknown): string[] {
  const b = bodyObject(body);
  if (!b) return ['email, password, and name are required'];
  const errors: string[] = [];
  if (!isValidEmail(b.email)) errors.push('email must be a valid email address');
  if (typeof b.password !== 'string'
    || b.password.length < PASSWORD_MIN
    || b.password.length > PASSWORD_MAX) {
    errors.push(`password must be ${PASSWORD_MIN}-${PASSWORD_MAX} characters`);
  }
  if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > NAME_MAX) {
    errors.push(`name is required (max ${NAME_MAX} chars)`);
  }
  if (b.companyName !== undefined && b.companyName !== null
    && (typeof b.companyName !== 'string' || b.companyName.length > NAME_MAX)) {
    errors.push(`companyName must be a string of at most ${NAME_MAX} characters`);
  }
  return errors;
}

/** Field errors for POST /api/auth/login; empty array means valid. */
export function validatePipelineLogin(body: unknown): string[] {
  const b = bodyObject(body);
  if (!b) return ['email and password are required'];
  const errors: string[] = [];
  if (!isValidEmail(b.email)) errors.push('email must be a valid email address');
  if (typeof b.password !== 'string' || !b.password
    || b.password.length > PASSWORD_MAX) {
    errors.push('password is required');
  }
  return errors;
}
