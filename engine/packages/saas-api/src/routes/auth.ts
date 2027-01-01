import { Router, Request, Response } from 'express';
import { UserRepository, TenantRepository, RefreshTokenRepository, WidgetConfigRepository, generateToken, comparePasswordAsync, isValidBcryptHash, hashPasswordAsync, unusablePasswordHash, generateVerificationToken, hashToken, SignupEventRepository } from '@conversation-engine/saas-core';
import type { AsyncSqlDatabase } from '@conversation-engine/saas-core';
import { createLogger, createContextLogger, logAuditEvent } from '@conversation-engine/logger';
import { authMiddleware, initialAllowedDomains } from '../middleware/auth';
import {
  requireJsonObject, validateEmail, validateRequiredString, validateOptionalString,
  validationError, PASSWORD_MIN, PASSWORD_MAX, EMAIL_MAX, NAME_MAX,
} from '../middleware/validate';
import { getEmailService } from '../services/email';
import { frontendBaseUrl } from '../services/frontend-url';
import { isConfiguredOwnerEmail } from '../utils/owner-email';
import { randomBytes, createHmac, timingSafeEqual } from 'crypto';
import type { KbJobQueue } from '../workers/kb-job-queue';
import { purgePrehijackPersistence, type PrehijackPurgeDeps } from '../services/prehijack-purge';
import { isExplicitDevOrTestEnv } from '../utils/env-config';
import { normalizeWebsiteUrl } from '../utils/website-url';
import { isSafeImageUrl, publicImageUrl } from '../utils/branding-validation';
import { reauthRateLimit, tryConsumeAccountCreation } from '../middleware/rate-limit';

const baseLogger = createLogger('saas-api:auth');
const PIPELINE_URL = (process.env.PIPELINE_URL || '').replace(/\/+$/, '');
const PIPELINE_SYNC_KEY = process.env.INTERNAL_SYNC_KEY || '';
const REFRESH_TOKEN_EXPIRY_DAYS = 30;
/**
 * Grace window for refresh-token reuse detection. A duplicate refresh
 * within this window is a concurrent tab / lost-response retry racing
 * the legitimate rotation, not theft: plain 401, family untouched.
 * Replay after it means a second copy of a dead token exists.
 */
export const REFRESH_REUSE_GRACE_MS = 30_000;

/**
 * Dummy bcrypt hash (cost 12, same as real password hashes) compared
 * against on the unknown-user login path. Returning instantly for an
 * unregistered email while a registered one pays a ~0.3-0.6s compare
 * is a timing oracle for account enumeration, whatever the identical
 * 401 body says. The plaintext is not a credential and the compare
 * result is always discarded. Precomputed so import never pays a
 * sync hash.
 */
const DUMMY_LOGIN_HASH = '$2a$12$NN4/UWXdMdQ7IbxoZkPzTeYqr3F4SqTZfb7l8AHvu7jmZBhId1DrS';

/**
 * Email-verification enforcement. When REQUIRE_EMAIL_VERIFICATION=true,
 * unverified accounts cannot log in or refresh (signup still issues a
 * first session so onboarding is not blocked, and
 * POST /api/auth/resend-verification-by-email lets a locked-out user get
 * a fresh link). Default off: enabling it before transactional mail is
 * proven in production would lock out existing unverified users, so it
 * is an explicit operator switch — see engine/.env.example.
 */
function verificationEnforced(): boolean {
  return process.env.REQUIRE_EMAIL_VERIFICATION === 'true';
}

/** Plan tier for primary-workspace selection. Legacy ids fold onto
 * their modern equivalents (professional=pro, enterprise=advanced). */
const PLAN_RANK: Record<string, number> = {
  free: 0, starter: 1, professional: 2, pro: 2, enterprise: 3, advanced: 3,
};

/**
 * Primary workspace for a fresh session when the user owns/belongs to
 * several. Previously every login path took findByOwner(...)[0] from
 * an unordered query, so a Google sign-in could land the owner in a
 * newer free/test workspace (Dantal) while their paid, established
 * business (WagBreeze, Advanced) sat unreachable — the only switcher
 * listed agency children, never owned tenants. Rule: an actively
 * subscribed paid workspace wins over free ones (that is the real
 * business), then oldest first, then id — fully deterministic. No
 * tenant is merged, moved or deleted; switching stays available.
 */
export function pickPrimaryTenant<T extends {
  id: string; plan?: string; subscriptionStatus?: string; createdAt?: string;
}>(tenants: readonly T[]): T | undefined {
  const rank = (t: T): number => {
    const status = String(t.subscriptionStatus || '').toLowerCase();
    if (status && status !== 'active' && status !== 'trialing') return 0;
    return PLAN_RANK[String(t.plan || 'free').toLowerCase()] ?? 0;
  };
  return [...tenants].sort((a, b) =>
    rank(b) - rank(a)
    || String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
    || a.id.localeCompare(b.id))[0];
}

function syncConfigToPipeline(tenantId: string): void {
  const config = {
    tenantId,
    configVersion: 0,
    llm: { model: 'gpt-4', temperature: 0.7, maxTokens: 1024, systemPrompt: 'You are a helpful assistant.' },
    safety: { contentFilterThreshold: 'moderate', piiRedactionEnabled: true, piiRedactionMode: 'mask' },
    rateLimits: { messagesPerMinute: 60, messagesPerHour: 1000, concurrentSessions: 100 },
    session: { ttlMinutes: 1440, gracePeriodDays: 7, legalHoldDays: 90 },
    fallbackResponse: 'I apologize, but I am unable to process your request at this time.',
    supportedLanguages: ['en'],
    featureFlags: { qualityScoringEnabled: false, analyticsEnabled: false },
  };
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (PIPELINE_SYNC_KEY) {
    headers['Authorization'] = `Bearer ${PIPELINE_SYNC_KEY}`;
    headers['X-Timestamp'] = String(Date.now());
    headers['X-Nonce'] = `saas-${randomBytes(16).toString('base64url')}`;
  }
  fetch(`${PIPELINE_URL}/api/internal/sync-config`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ tenantId, config }),
    signal: AbortSignal.timeout(5000),
  }).catch(() => { /* pipeline may not be available */ });
}

function generateRefreshToken(): { token: string; hash: string; expiresAt: string } {
  const token = `ref_${randomBytes(40).toString('base64url')}`;
  const expiresAt = new Date(Date.now() + REFRESH_TOKEN_EXPIRY_DAYS * 86400000).toISOString();
  return { token, hash: hashToken(token), expiresAt };
}

/**
 * Bound for each Google OAuth one-shot fetch (token exchange, userinfo)
 * in the sign-in callback (lat1153). These were the last unbounded
 * server-side fetches: mailer/WhatsApp/Stripe/pipeline-sync/Whop all
 * carry AbortSignal.timeout, but a hung Google endpoint held the
 * callback request forever. 10s each, matching the Resend/WhatsApp
 * one-shot bound; a timeout rejects into the callback's existing
 * catch -> ?error=google_failed, exactly like a network failure.
 * Each fetch gets its own signal so neither eats the other's budget.
 */
export const GOOGLE_OAUTH_FETCH_TIMEOUT_MS = 10_000;

export interface GoogleOAuthOptions {
  clientId?: string;
  clientSecret?: string;
  redirectUri?: string;
  appUrl?: string;
  fetchFn?: typeof fetch;
}

function googleConfig(options?: GoogleOAuthOptions) {
  const rawAppUrl = (options?.appUrl || process.env.APP_URL || 'https://bur-flow.vercel.app').replace(/\/+$/, '');
  // Canonical origin only (same near-miss class as frontendBaseUrl):
  // a path/query/hash/whitespace suffix broke the derived redirect URI
  // and the token-handoff redirect, and userinfo would leak into the
  // handoff Location. Normal config is unchanged.
  let configuredAppUrl = rawAppUrl;
  try {
    const parsed = new URL(rawAppUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      configuredAppUrl = parsed.origin;
    }
  } catch { /* keep configured value; validation happens elsewhere */ }
  // GOOGLE_REDIRECT_URI near-misses: an empty value (docker-compose
  // sets GOOGLE_REDIRECT_URI=${...:-}) defeated the ?? fallback and
  // sent redirect_uri="" to Google, and surrounding whitespace went
  // untrimmed into Google's exact-match check. Trim, and treat empty
  // as unset so the URI derives from the APP_URL origin. A non-empty
  // value is otherwise verbatim — Google compares it exactly against
  // the registered URI, so never rewrite its path/host here.
  const configuredRedirect = (options?.redirectUri ?? process.env.GOOGLE_REDIRECT_URI ?? '').trim();
  const redirectUri = configuredRedirect || `${configuredAppUrl}/api/auth/google/callback`;
  // APP_URL is sometimes set to the API host in production. The token
  // handoff must land on the frontend callback page, whose origin is
  // the authorized redirect URI origin, never the API host. When the
  // redirect origin is ALSO the API host (derived from an API-host
  // APP_URL, or set that way) or unusable, fall back to the production
  // frontend — same rule as frontendBaseUrl — instead of landing the
  // handoff on a host with no frontend routes.
  let appUrl = configuredAppUrl;
  try {
    const appHost = new URL(configuredAppUrl).hostname;
    if (appHost.endsWith('.onrender.com')) {
      const redirect = new URL(redirectUri);
      appUrl = (redirect.protocol === 'http:' || redirect.protocol === 'https:')
        && !redirect.hostname.endsWith('.onrender.com')
        ? redirect.origin
        : 'https://bur-flow.vercel.app';
    }
  } catch { /* keep configured value; validation happens elsewhere */ }
  // GOOGLE_CLIENT_ID/SECRET near-misses: values were sent to Google
  // raw, so surrounding whitespace (pasted trailing newline) broke
  // the exact client_id/secret match, and a whitespace-only pair
  // read enabled on /google/status and redirected with a blank
  // client_id. Trim; a value with INTERNAL whitespace is a wrapped
  // paste Google would reject anyway — treat it as not configured
  // so the button disables honestly instead of failing at Google.
  // Values never logged.
  const googleCredential = (v: string | undefined): string => {
    const trimmed = (v ?? '').trim();
    return /\s/.test(trimmed) ? '' : trimmed;
  };
  return {
    clientId: googleCredential(options?.clientId ?? process.env.GOOGLE_CLIENT_ID),
    clientSecret: googleCredential(options?.clientSecret ?? process.env.GOOGLE_CLIENT_SECRET),
    redirectUri,
    appUrl,
    fetchFn: options?.fetchFn ?? fetch,
  };
}

function safeNextPath(next: unknown): string {
  if (typeof next === 'string' && /^\/(dashboard|onboarding)([/?#].*)?$/.test(next)) return next;
  return '/dashboard';
}

export function createAuthRoutes(userRepo: UserRepository, tenantRepo: TenantRepository, refreshTokenRepo: RefreshTokenRepository, jwtSecret: string, widgetConfigRepo?: WidgetConfigRepository, kbJobQueue?: KbJobQueue, signupEventRepo?: SignupEventRepository, googleOptions?: GoogleOAuthOptions, prehijackDeps?: PrehijackPurgeDeps, asyncDb?: AsyncSqlDatabase | null): Router {
  const router = Router();
  const auth = authMiddleware(jwtSecret, userRepo);

  // Latency hunt-2353: handler-body role reads ride the async pool
  // when wired (lat2032/lat2232 pattern); exact sync fallback
  // otherwise. No cache: demotion/removal still bites on the next
  // login/refresh/password change, and the DB role — never a JWT
  // claim — is what gets minted.
  const roleForUser = async (tenantId: string, userId: string) => asyncDb && typeof tenantRepo.roleForUserAsync === 'function'
    ? tenantRepo.roleForUserAsync(asyncDb, tenantId, userId)
    : tenantRepo.roleForUser(tenantId, userId);

  // Settings-async jan1: /me and /rescope tenant reads were
  // sync-bridge holdouts (dashboard-settings audit class 4) — a Neon
  // stall/cold-wake on the blocking bridge 500'd the session refresh
  // that Settings load depends on. Same pattern as roleForUser:
  // async twin when asyncDb is wired, exact sync fallback otherwise,
  // same rows / same payload, no cache.
  const findTenantById = async (id: string) => asyncDb && typeof tenantRepo.findByIdAsync === 'function'
    ? tenantRepo.findByIdAsync(asyncDb, id)
    : tenantRepo.findById(id);
  const findTenantsByOwner = async (ownerId: string) => asyncDb && typeof tenantRepo.findByOwnerAsync === 'function'
    ? tenantRepo.findByOwnerAsync(asyncDb, ownerId)
    : tenantRepo.findByOwner(ownerId);
  const findTenantsByMember = async (userId: string) => asyncDb && typeof tenantRepo.findByMemberAsync === 'function'
    ? tenantRepo.findByMemberAsync(asyncDb, userId)
    : tenantRepo.findByMember(userId);

  // Role for the JWT: the user's real role in the primary tenant.
  // Team-only members (viewer/support/admin) must never receive an
  // owner token; a user with no tenant gets the least-privilege role.
  // Fail-closed: an unverifiable role mints 'viewer', pool or sync.
  async function roleForTenant(userId: string, tenantId?: string): Promise<string> {
    if (!tenantId) return 'viewer';
    try {
      return await roleForUser(tenantId, userId) || 'viewer';
    } catch {
      return 'viewer';
    }
  }

  async function issueSession(user: { id: string; email: string; name: string; tokenVersion?: number }, tenant: { id: string } | null | undefined) {
    const accessToken = generateToken({
      sub: user.id,
      email: user.email,
      name: user.name,
      tenantId: tenant?.id,
      role: await roleForTenant(user.id, tenant?.id),
      tv: user.tokenVersion ?? 0,
    }, jwtSecret);
    const { token: refreshTokenValue, expiresAt } = generateRefreshToken();
    refreshTokenRepo.create(user.id, refreshTokenValue, expiresAt);
    return { accessToken, refreshTokenValue };
  }

  // Google sign-in carries no website, so a fresh workspace seeds
  // only the operator app host (dashboard preview) and fail-closes
  // foreign embeds via allowlistRequired until onboarding seeds the
  // customer's own domain. websiteUrl is accepted for callers that
  // do know it, seeding exactly like email signup.
  function provisionWorkspace(user: { id: string; email: string; name: string }, companyName?: string, websiteUrl?: string) {
    // Deterministic first-workspace id + atomic insert: concurrent
    // first Google sign-ins (or concurrent callbacks after the only
    // workspace was deleted) previously both saw "no tenant" and each
    // created one. The loser now adopts the winner's workspace.
    // `tenant-<32 hex>` fits the tenant-id format routes accept.
    const { tenant, created } = tenantRepo.createIdempotent({
      id: `tenant-${user.id.replace(/-/g, '')}`,
      name: companyName || `${user.name}'s Organization`,
      ownerId: user.id,
      notificationEmail: user.email,
    });
    if (!created) {
      if (tenant.ownerId === user.id) return tenant;
      // Deterministic id now belongs to someone else (ownership was
      // transferred away and membership removed): provision a fresh
      // workspace instead of binding the session to theirs.
      const fresh = tenantRepo.create({
        name: companyName || `${user.name}'s Organization`,
        ownerId: user.id,
        notificationEmail: user.email,
      });
      widgetConfigRepo?.upsert(fresh.id, {
        companyName: fresh.name,
        primaryColor: '#006248',
        position: 'bottom-right',
        greeting: 'Hi! What brings you here today?',
        launcherText: 'Chat with us',
        starterOptions: [],
        allowedDomains: initialAllowedDomains(websiteUrl),
        allowlistRequired: true,
        widgetPaused: false,
        autoOpen: false,
        autoOpenDelay: 3,
      });
      signupEventRepo?.create({ userId: user.id, email: user.email, name: user.name, companyName });
      syncConfigToPipeline(fresh.id);
      return fresh;
    }
    widgetConfigRepo?.upsert(tenant.id, {
      companyName: tenant.name,
      primaryColor: '#006248',
      position: 'bottom-right',
      greeting: 'Hi! What brings you here today?',
      launcherText: 'Chat with us',
      starterOptions: [],
      allowedDomains: initialAllowedDomains(websiteUrl),
      allowlistRequired: true,
      widgetPaused: false,
      autoOpen: false,
      autoOpenDelay: 3,
    });
    signupEventRepo?.create({ userId: user.id, email: user.email, name: user.name, companyName });
    syncConfigToPipeline(tenant.id);
    return tenant;
  }

  const handleSignup = async (req: Request, res: Response) => {
    try {
      const { email, password, name, companyName, websiteUrl } = req.body;

      // websiteUrl is stored on the tenant + signup event and later
      // linkified in the owner panel, seeded into the widget allowlist
      // and crawled — normalize it exactly like the tenant routes do
      // instead of persisting the raw unauthenticated string
      // (data:/javascript:/credential-bearing/oversized values 400).
      const normalizedWebsiteUrl = normalizeWebsiteUrl(websiteUrl);
      const errors = [
        validateEmail(email, 'email'),
        validateRequiredString(name, 'name', { maxLength: NAME_MAX }),
        validateRequiredString(password, 'password', { minLength: PASSWORD_MIN, maxLength: PASSWORD_MAX }),
        validateOptionalString(companyName, 'companyName', { maxLength: NAME_MAX }),
        validateOptionalString(websiteUrl, 'websiteUrl', { maxLength: 2048 }),
        ...(websiteUrl && !normalizedWebsiteUrl
          ? [{ field: 'websiteUrl', message: 'websiteUrl must be a valid website URL' } as any]
          : []),
      ].filter(Boolean);

      if (errors.length > 0) return validationError(res, errors as any);

      const existing = userRepo.findByEmail(email);
      if (existing) {
        return res.status(409).json({ error: 'Email already registered' });
      }

      const { token: verificationToken, expiresAt: verificationTokenExpiry } = generateVerificationToken();
      const user = userRepo.create({ email, password, name, verificationToken, verificationTokenExpiry, passwordHash: await hashPasswordAsync(password) });
      const tenant = tenantRepo.create({
        name: companyName || `${name}'s Organization`,
        ownerId: user.id,
        website: normalizedWebsiteUrl,
        // Captured leads alert the owner from day one; they can change the
        // notification address later in widget settings.
        notificationEmail: user.email,
      });

      // Create the default widget config so the widget settings page (and the
      // widget itself) never 404 on first visit.
      widgetConfigRepo?.upsert(tenant.id, {
        companyName: tenant.name,
        primaryColor: '#006248',
        position: 'bottom-right',
        greeting: 'Hi! What brings you here today?',
        launcherText: 'Chat with us',
        starterOptions: [],
        // Seed the domain allowlist from the signup website so the widget
        // is not embeddable from any origin by default. Without a usable
        // website only the operator app host is seeded, and
        // allowlistRequired fail-closes mint/chat until the owner adds
        // their domain in onboarding/settings.
        allowedDomains: initialAllowedDomains(normalizedWebsiteUrl),
        allowlistRequired: true,
        widgetPaused: false,
        autoOpen: false,
        autoOpenDelay: 3,
      });

      // Log signup event for analytics
      signupEventRepo?.create({
        userId: user.id,
        email,
        name,
        companyName,
        websiteUrl: normalizedWebsiteUrl,
      });

      syncConfigToPipeline(tenant.id);

      // ── Dispatch background crawl job ──────────────────────
      // If the tenant provided a website URL during signup, enqueue a
      // background crawl job immediately. The HTTP response returns
      // instantly with the job ID so the client can poll progress.
      let crawlJobId: string | null = null;
      if (normalizedWebsiteUrl && kbJobQueue) {
        try {
          const job = kbJobQueue.enqueueCrawl({
            tenantId: tenant.id,
            websiteUrl: normalizedWebsiteUrl,
            maxDepth: 2,
            maxPages: 20,
          });
          crawlJobId = job.id;
          createContextLogger(baseLogger).info(
            { jobId: job.id, tenantId: tenant.id, url: normalizedWebsiteUrl },
            'Dispatched background crawl job on signup',
          );
        } catch (err: any) {
          // Non-fatal: signup must never fail because crawl dispatch failed
          createContextLogger(baseLogger).warn({ err, tenantId: tenant.id }, 'Failed to dispatch crawl job on signup');
        }
      }

      const emailService = getEmailService();
      // Email delivery is best-effort: a failure must NEVER crash the API
      // (the global unhandledRejection handler shuts the process down), so the
      // rejection is logged and swallowed here.
      emailService.send({
        to: user.email,
        subject: 'Verify your email',
        text: `Welcome! Use this link to verify your email:\n\n${frontendBaseUrl()}/verify-email?token=${verificationToken}\n\nThis link expires in 24 hours.`,
        html: `<p>Welcome! Use this link to verify your email:</p><p><a href="${frontendBaseUrl()}/verify-email?token=${verificationToken}">Verify Email</a></p><p>This link expires in 24 hours.</p>`,
      }).then((sent) => {
        if (!sent) createContextLogger(baseLogger).error({ to: user.email }, 'Signup verification email was not delivered');
      }).catch((err: any) => {
        createContextLogger(baseLogger).error({ err, to: user.email }, 'Verification email failed (non-fatal)');
      });

      const accessToken = generateToken({
        sub: user.id,
        email: user.email,
        name: user.name,
        tenantId: tenant.id,
        role: 'owner',
        tv: user.tokenVersion ?? 0,
      }, jwtSecret);

      const { token: refreshTokenValue, expiresAt } = generateRefreshToken();
      refreshTokenRepo.create(user.id, refreshTokenValue, expiresAt);

      res.status(201).json({
        user: { id: user.id, email: user.email, name: user.name, emailVerified: user.emailVerified },
        tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug, plan: tenant.plan },
        token: accessToken,
        refreshToken: refreshTokenValue,
        ...(crawlJobId ? { crawlJobId } : {}),
      });
    } catch (err: any) {
      const log = createContextLogger(baseLogger);
      log.error({ err }, 'Signup failed');
      logAuditEvent(log, { event: 'signup', success: false, ip: req.ip, detail: err.message });
      res.status(500).json({ error: 'Signup failed' });
    }
  };

  router.post('/signup', requireJsonObject, handleSignup);
  router.post('/register', requireJsonObject, handleSignup);

  router.post('/login', requireJsonObject, async (req: Request, res: Response) => {
    try {
      const { email, password } = req.body;

      const errors = [
        validateEmail(email, 'email'),
        validateRequiredString(password, 'password', { minLength: 1 }),
      ].filter(Boolean);

      if (errors.length > 0) return validationError(res, errors as any);

      const user = userRepo.findByEmail(email);
      if (!user) {
        // Pay the same bcrypt compare a known user pays, so response
        // timing does not enumerate registered emails.
        await comparePasswordAsync(password, DUMMY_LOGIN_HASH).catch(() => false);
        logAuditEvent(createContextLogger(baseLogger), { event: 'login', success: false, ip: req.ip, detail: 'invalid credentials' });
        return res.status(401).json({ error: 'Invalid credentials' });
      }

      let valid = await comparePasswordAsync(password, user.passwordHash);
      if (!valid) {
        // Owner parity: /owner accepts OWNER_PASSWORD (env bcrypt hash)
        // for OWNER_EMAIL, so the same saved login must work here too
        // instead of "Invalid credentials" on one surface only.
        // Trimmed + full hash shape, mirroring owner-auth boot:
        // a whitespace-wrapped or truncated paste must behave the
        // same on both login surfaces, never silently parity-off.
        const ownerHash = (process.env.OWNER_PASSWORD || '').trim();
        if (isValidBcryptHash(ownerHash)
          && isConfiguredOwnerEmail(email)
          && isConfiguredOwnerEmail(user.email)) {
          valid = await comparePasswordAsync(password, ownerHash);
        }
      }
      if (!valid) {
        logAuditEvent(createContextLogger(baseLogger), { event: 'login', success: false, tenantId: user.id, ip: req.ip, detail: 'wrong password' });
        return res.status(401).json({ error: 'Invalid credentials' });
      }

      if (verificationEnforced() && !user.emailVerified) {
        logAuditEvent(createContextLogger(baseLogger), { event: 'login', success: false, userId: user.id, ip: req.ip, detail: 'email not verified' });
        return res.status(403).json({ error: 'Email not verified', code: 'EMAIL_NOT_VERIFIED' });
      }

      const tenants = tenantRepo.findByOwner(user.id);
      // Team-only members own no tenant; fall back to a tenant they belong
      // to so their JWT carries a claim (the tenant guard no longer accepts
      // client-selected tenants for regular tokens).
      const primaryTenant = pickPrimaryTenant(tenants) || pickPrimaryTenant(tenantRepo.findByMember(user.id));

      // One fresh DB role read feeds both the token and the body
      // (the two sync reads could never disagree; one async read
      // keeps that guarantee without a second pool round-trip).
      const role = await roleForTenant(user.id, primaryTenant?.id);
      const accessToken = generateToken({
        sub: user.id,
        email: user.email,
        name: user.name,
        tenantId: primaryTenant?.id,
        role,
        tv: user.tokenVersion ?? 0,
      }, jwtSecret);

      const { token: refreshTokenValue, expiresAt } = generateRefreshToken();
      refreshTokenRepo.create(user.id, refreshTokenValue, expiresAt);

      logAuditEvent(createContextLogger(baseLogger), { event: 'login', success: true, userId: user.id, tenantId: primaryTenant?.id, ip: req.ip });

      res.json({
        user: { id: user.id, email: user.email, name: user.name, emailVerified: user.emailVerified, role },
        tenant: primaryTenant ? { id: primaryTenant.id, name: primaryTenant.name, slug: primaryTenant.slug, plan: primaryTenant.plan } : null,
        token: accessToken,
        refreshToken: refreshTokenValue,
      });
    } catch (err: any) {
      const log = createContextLogger(baseLogger);
      log.error({ err }, 'Login failed');
      res.status(500).json({ error: 'Login failed' });
    }
  });

  router.get('/me', auth, async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    try {
      const user = userRepo.findById(req.user.sub);
      if (!user) {
        return res.status(404).json({ error: 'User not found' });
      }

      // Owned AND member workspaces: after a workspace switch the token
      // may point at a workspace the user only belongs to, and the UI
      // must show that workspace — not silently fall back to the first
      // owned one while API calls still hit the switched workspace.
      const byId = new Map<string, any>();
      const [ownedTenants, memberTenants] = await Promise.all([
        findTenantsByOwner(user.id),
        findTenantsByMember(user.id),
      ]);
      for (const t of [...ownedTenants, ...memberTenants]) {
        byId.set(t.id, t);
      }
      const tenants = [...byId.values()];
      const claimTenantId = (req.user as any)?.tenantId as string | undefined;
      const currentTenantId = claimTenantId && byId.has(claimTenantId) ? claimTenantId : null;
      // Per-tenant roles in parallel on the pool (order preserved);
      // a pool error 500s with no roles rather than guessing one.
      const roles = await Promise.all(tenants.map(t => roleForUser(t.id, user.id)));
      res.json({
        // security135: legacy stored avatars that fail the public
        // image guard are dropped, never handed back for auto-load.
        user: { id: user.id, email: user.email, name: user.name, avatarUrl: publicImageUrl(user.avatarUrl) ?? null, emailVerified: user.emailVerified },
        tenants: tenants.map((t, i) => ({ id: t.id, name: t.name, slug: t.slug, plan: t.plan, subscriptionStatus: t.subscriptionStatus, role: roles[i] })),
        currentTenantId,
      });
    } catch (err: any) {
      createContextLogger(baseLogger).error({ err }, 'Get current user failed');
      res.status(500).json({ error: 'Failed to get current user' });
    }
  });

  // dashboard1153: re-scope a session whose tenant claim is dead or
  // absent (workspace deleted, membership removed, token minted
  // before any workspace existed). Such a session could never
  // recover: tenantGuard 404/400s every tenant-scoped call —
  // Settings showed a Retry-forever load error — switch-workspace
  // sits behind that same guard, and the frontend stores no
  // refresh token. Auth-only (no tenant guard, like /me): the
  // target must be a workspace the caller verifiably belongs to,
  // and the minted role is the exact DB role there, never a claim.
  router.post('/rescope', auth, requireJsonObject, async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    try {
      const { tenantId } = req.body || {};
      if (!tenantId || typeof tenantId !== 'string' || tenantId.length > 128) {
        return res.status(400).json({ error: 'tenantId is required' });
      }
      const role = await roleForUser(tenantId, req.user.sub);
      if (!role) {
        return res.status(403).json({ error: 'You are not a member of that workspace' });
      }
      const tenant = await findTenantById(tenantId);
      if (!tenant) {
        return res.status(404).json({ error: 'Workspace not found' });
      }
      const user = userRepo.findById(req.user.sub);
      if (!user) {
        return res.status(404).json({ error: 'User not found' });
      }
      const token = generateToken({
        sub: user.id,
        email: user.email,
        name: user.name,
        tenantId: tenant.id,
        role,
        tv: user.tokenVersion ?? 0,
      }, jwtSecret);
      res.json({
        token,
        tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug, plan: tenant.plan, subscriptionStatus: tenant.subscriptionStatus },
        role,
      });
    } catch (err: any) {
      createContextLogger(baseLogger).error({ err }, 'Rescope session failed');
      res.status(500).json({ error: 'Failed to rescope session' });
    }
  });

  router.put('/me', auth, requireJsonObject, (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    try {
      const { name, avatarUrl } = req.body;

      const errors = [
        validateOptionalString(name, 'name', { maxLength: NAME_MAX }),
        validateOptionalString(avatarUrl, 'avatarUrl', { maxLength: 500 }),
        // security135: the avatar is auto-loaded in other people's
        // dashboards (admin user list), so it gets the same public-host
        // image guard as widget/branding avatars — a private/loopback/
        // local or credential-bearing host must never be stored. The
        // http(s) requirement keeps the existing contract (no data: or
        // relative widening through this route).
        typeof avatarUrl === 'string' && avatarUrl.trim() !== ''
          && !(/^https?:\/\//i.test(avatarUrl.trim()) && isSafeImageUrl(avatarUrl))
          ? { field: 'avatarUrl', message: 'Must be a public http(s) image URL' }
          : null,
      ].filter(Boolean);

      if (errors.length > 0) return validationError(res, errors as any);

      const updated = userRepo.update(req.user.sub, { name, avatarUrl });
      if (!updated) {
        return res.status(404).json({ error: 'User not found' });
      }

      res.json({ user: { id: updated.id, email: updated.email, name: updated.name, avatarUrl: publicImageUrl(updated.avatarUrl) ?? null } });
    } catch (err: any) {
      createContextLogger(baseLogger).error({ err }, 'Update profile failed');
      res.status(500).json({ error: 'Failed to update profile' });
    }
  });

  router.put('/password', auth, reauthRateLimit, requireJsonObject, async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    try {
      const { currentPassword, newPassword } = req.body;

      const errors = [
        validateRequiredString(currentPassword, 'currentPassword', { minLength: 1 }),
        validateRequiredString(newPassword, 'newPassword', { minLength: PASSWORD_MIN, maxLength: PASSWORD_MAX }),
      ].filter(Boolean);

      if (errors.length > 0) return validationError(res, errors as any);

      const user = userRepo.findById(req.user.sub);
      if (!user) {
        return res.status(404).json({ error: 'User not found' });
      }

      const valid = await comparePasswordAsync(currentPassword, user.passwordHash);
      if (!valid) {
        return res.status(401).json({ error: 'Current password is incorrect' });
      }

      // Clear any outstanding reset token too: a leaked/old reset link
      // must not survive the account holder changing their password.
      userRepo.update(user.id, { passwordHash: await hashPasswordAsync(newPassword), resetToken: null, resetTokenExpiry: null });
      refreshTokenRepo.revokeAllForUser(user.id);
      // Kill every outstanding access JWT too (a stolen token must not
      // survive the password change), then hand the caller a fresh
      // session at the new token version so they stay signed in.
      const rotated = userRepo.incrementTokenVersion(user.id) || user;
      // Preserve the workspace the session is currently in (verified
      // against DB membership) instead of silently resetting to the
      // primary workspace; fall back to primary when unverifiable.
      const claimTenantId = (req.user as any)?.tenantId as string | undefined;
      const tenant = (claimTenantId && await roleForUser(claimTenantId, user.id)
        ? tenantRepo.findById(claimTenantId)
        : null)
        || pickPrimaryTenant(tenantRepo.findByOwner(user.id)) || pickPrimaryTenant(tenantRepo.findByMember(user.id));
      const session = await issueSession(rotated, tenant);
      logAuditEvent(createContextLogger(baseLogger), { event: 'password_change', success: true, userId: user.id, ip: req.ip });
      res.json({ message: 'Password updated', token: session.accessToken, refreshToken: session.refreshTokenValue });
    } catch (err: any) {
      createContextLogger(baseLogger).error({ err }, 'Password change failed');
      res.status(500).json({ error: 'Failed to change password' });
    }
  });

  router.post('/refresh', requireJsonObject, async (req: Request, res: Response) => {
    try {
      const { refreshToken } = req.body;
      if (!refreshToken || typeof refreshToken !== 'string') {
        return res.status(400).json({ error: 'Refresh token is required' });
      }

      const tokenHash = hashToken(refreshToken);
      const found = refreshTokenRepo.findByTokenHash(tokenHash);

      // Peek only: user/verification checks below must reject WITHOUT
      // consuming the token. findByTokenHash already filters revoked/
      // expired rows; the explicit check is defense-in-depth and is
      // fail-closed on a malformed expiry (NaN comparisons are false, so
      // a bare `<= Date.now()` would have waved a corrupt row through).
      const foundExpiryMs = found ? new Date(found.expiresAt).getTime() : NaN;
      if (!found || !Number.isFinite(foundExpiryMs) || foundExpiryMs <= Date.now()) {
        // Reuse detection: a known-but-revoked token presented after the
        // grace window means a second copy exists (stolen token rotated
        // by either side). Revoke the whole family + outstanding access
        // JWTs, and consume the replayed row so the same dead token
        // cannot repeatedly force-logout fresh sessions. Unknown and
        // merely-expired tokens stay a plain 401.
        if (!found) {
          try {
            const known = refreshTokenRepo.findByTokenHashIncludingRevoked(tokenHash);
            const revokedMs = known?.revokedAt ? new Date(known.revokedAt).getTime() : NaN;
            if (known && Number.isFinite(revokedMs) && Date.now() - revokedMs > REFRESH_REUSE_GRACE_MS) {
              refreshTokenRepo.revokeAllForUser(known.userId);
              try { userRepo.incrementTokenVersion(known.userId); } catch { /* refresh revoke already applied */ }
              refreshTokenRepo.deleteById(known.id);
              logAuditEvent(createContextLogger(baseLogger), {
                event: 'refresh_token_reuse', success: false, userId: known.userId,
              });
            }
          } catch { /* reuse handling must never turn a 401 into a 500 */ }
        }
        return res.status(401).json({ error: 'Invalid or expired refresh token' });
      }

      const user = userRepo.findById(found.userId);
      if (!user) {
        return res.status(404).json({ error: 'User not found' });
      }
      if (verificationEnforced() && !user.emailVerified) {
        return res.status(403).json({ error: 'Email not verified', code: 'EMAIL_NOT_VERIFIED' });
      }

      // Resolve everything that can fail BEFORE claiming the token, so a
      // lookup error cannot burn the user's only session.
      const tenants = tenantRepo.findByOwner(user.id);
      // Team-only members own no tenant; fall back to a tenant they belong
      // to so their JWT carries a claim (the tenant guard no longer accepts
      // client-selected tenants for regular tokens).
      // Optional tenant hint: refresh tokens are not bound to a workspace,
      // so without this a user switched into a member/client workspace was
      // silently reset to their primary workspace on refresh. The hint is
      // honoured only when DB membership verifies (exact role minted);
      // otherwise it is ignored and the primary workspace is used.
      const hintTenantId = typeof (req.body as any)?.tenantId === 'string'
        ? (req.body as any).tenantId : undefined;
      const hintedTenant = hintTenantId && await roleForUser(hintTenantId, user.id)
        ? tenantRepo.findById(hintTenantId)
        : null;
      const primaryTenant = hintedTenant || pickPrimaryTenant(tenants) || pickPrimaryTenant(tenantRepo.findByMember(user.id));
      const role = await roleForTenant(user.id, primaryTenant?.id);

      // Atomic single-use claim + replacement insert. The old
      // revoke()-then-create() pair let two concurrent exchanges of the
      // same token both mint sessions; rotate() lets exactly one win and
      // the loser gets the same 401 as a replayed token.
      const newRefresh = generateRefreshToken();
      const rotated = refreshTokenRepo.rotate(tokenHash, newRefresh.token, newRefresh.expiresAt);
      if (!rotated || rotated.userId !== user.id) {
        return res.status(401).json({ error: 'Invalid or expired refresh token' });
      }

      const accessToken = generateToken({
        sub: user.id,
        email: user.email,
        name: user.name,
        tenantId: primaryTenant?.id,
        role,
        tv: user.tokenVersion ?? 0,
      }, jwtSecret);

      res.json({
        token: accessToken,
        refreshToken: newRefresh.token,
      });
    } catch (err: any) {
      createContextLogger(baseLogger).error({ err }, 'Token refresh failed');
      res.status(500).json({ error: 'Failed to refresh token' });
    }
  });

  router.post('/logout', auth, (req: Request, res: Response) => {
    if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
    refreshTokenRepo.revokeAllForUser(req.user.sub);
    // Logout already revoked every refresh session; bump the token
    // version so outstanding access JWTs die now, not at 7-day expiry.
    try { userRepo.incrementTokenVersion(req.user.sub); } catch { /* refresh revoke above already applied */ }
    logAuditEvent(createContextLogger(baseLogger), { event: 'logout', success: true, userId: req.user.sub });
    res.json({ message: 'Logged out' });
  });

  // ── Sign in with Google (OAuth 2.0 authorization-code flow) ──────
  // Enabled only when GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET are set
  // on the server; the values never reach the browser. Account linking
  // is by Google-verified email plus the bound Google subject id: an
  // existing BurFlow account with the same email is signed in (and
  // marked verified) and bound to that subject, a different subject
  // for the same email is rejected, otherwise a new account +
  // workspace is provisioned exactly like email signup.
  const GOOGLE_STATE_COOKIE = 'burflow_google_state';

  function signGoogleState(next: string): string {
    const payload = Buffer.from(JSON.stringify({
      next,
      nonce: randomBytes(16).toString('base64url'),
      exp: Date.now() + 10 * 60 * 1000,
    })).toString('base64url');
    const sig = createHmac('sha256', jwtSecret).update(payload).digest('base64url');
    return `${payload}.${sig}`;
  }

  function verifyGoogleState(state: string): { next: string } | null {
    const [payload, sig] = state.split('.');
    if (!payload || !sig) return null;
    const expected = createHmac('sha256', jwtSecret).update(payload).digest('base64url');
    const a = Buffer.from(sig);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    try {
      const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
      if (!data.exp || data.exp < Date.now()) return null;
      return { next: safeNextPath(data.next) };
    } catch {
      return null;
    }
  }

  router.get('/google/status', (_req: Request, res: Response) => {
    const cfg = googleConfig(googleOptions);
    res.json({ enabled: Boolean(cfg.clientId && cfg.clientSecret) });
  });

  router.get('/google', (req: Request, res: Response) => {
    const cfg = googleConfig(googleOptions);
    if (!cfg.clientId || !cfg.clientSecret) {
      return res.redirect(`${cfg.appUrl}/login?error=google_not_configured`);
    }
    const state = signGoogleState(safeNextPath(req.query.next));
    res.cookie(GOOGLE_STATE_COOKIE, state, {
      httpOnly: true,
      sameSite: 'lax',
      // Secure unless explicit development/test: an unset/typo'd
      // NODE_ENV on a deployed box must not drop the flag (security21).
      secure: !isExplicitDevOrTestEnv(),
      maxAge: 10 * 60 * 1000,
      path: '/api/auth/google',
    });
    const params = new URLSearchParams({
      client_id: cfg.clientId,
      redirect_uri: cfg.redirectUri,
      response_type: 'code',
      scope: 'openid email profile',
      state,
      prompt: 'select_account',
    });
    return res.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`);
  });

  router.get('/google/callback', async (req: Request, res: Response) => {
    const cfg = googleConfig(googleOptions);
    const fail = (code: string) => res.redirect(`${cfg.appUrl}/login?error=${code}`);
    try {
      if (!cfg.clientId || !cfg.clientSecret) return fail('google_not_configured');
      const { code, state } = req.query as { code?: string; state?: string };
      const cookieState = (req.headers.cookie || '')
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith(`${GOOGLE_STATE_COOKIE}=`))
        ?.slice(GOOGLE_STATE_COOKIE.length + 1);
      res.clearCookie(GOOGLE_STATE_COOKIE, { path: '/api/auth/google' });
      if (!code || !state || !cookieState || cookieState !== state) return fail('google_state_mismatch');
      const verifiedState = verifyGoogleState(state);
      if (!verifiedState) return fail('google_state_mismatch');

      const tokenRes = await cfg.fetchFn('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          code,
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          redirect_uri: cfg.redirectUri,
          grant_type: 'authorization_code',
        }).toString(),
        signal: AbortSignal.timeout(GOOGLE_OAUTH_FETCH_TIMEOUT_MS),
      });
      if (!tokenRes.ok) return fail('google_token_failed');
      const tokenData: any = await tokenRes.json();
      if (!tokenData.access_token) return fail('google_token_failed');

      const profileRes = await cfg.fetchFn('https://openidconnect.googleapis.com/v1/userinfo', {
        headers: { Authorization: `Bearer ${tokenData.access_token}` },
        signal: AbortSignal.timeout(GOOGLE_OAUTH_FETCH_TIMEOUT_MS),
      });
      if (!profileRes.ok) return fail('google_profile_failed');
      const profile: any = await profileRes.json();
      const email = typeof profile.email === 'string' ? profile.email.trim().toLowerCase() : '';
      // Only a Google-verified email may link to an existing account;
      // anything else could take over someone else's workspace.
      if (!email || profile.email_verified !== true) return fail('google_email_unverified');
      // The OIDC subject id is the durable Google identity (emails can
      // change hands); without it we cannot bind the account safely.
      const googleSub = typeof profile.sub === 'string' && profile.sub.trim() ? profile.sub.trim() : '';
      if (!googleSub) return fail('google_profile_failed');
      const name = typeof profile.name === 'string' && profile.name.trim() ? profile.name.trim() : email.split('@')[0];
      const avatarUrl = typeof profile.picture === 'string' && /^https:\/\//.test(profile.picture) && isSafeImageUrl(profile.picture) ? profile.picture : undefined;

      // Identity resolution: the bound Google subject wins over email.
      // - sub bound to account A, profile email belongs to account B:
      //   conflict, never merge silently.
      // - email account already bound to a different sub: a different
      //   Google account presenting the same email must not link.
      // - sub bound and no conflicting email account: sign in as the
      //   bound account even if the Google email changed since linking
      //   (stored email is left unchanged).
      const bySub = userRepo.findByGoogleSub(googleSub);
      const byEmail = userRepo.findByEmail(email);
      if (bySub && byEmail && bySub.id !== byEmail.id) return fail('google_account_conflict');
      if (byEmail?.googleSub && byEmail.googleSub !== googleSub) return fail('google_account_mismatch');

      let user = bySub || byEmail;
      let tenant: { id: string } | null | undefined;
      if (user) {
        // Link: same verified email (or same bound subject) = same
        // person. Mark verified, bind the subject if not bound yet,
        // and fill in the avatar if we do not have one yet.
        // Pre-hijacking guard: if the existing account never verified its
        // email, its password was never proven to belong to the mailbox
        // owner — an attacker may have pre-registered the victim's email.
        // Rotate to an unusable password, revoke refresh sessions, and
        // bump the token version so outstanding access JWTs die too;
        // only the Google-proven owner keeps access. Password reset can
        // set a fresh password later.
        const wasUnverified = !user.emailVerified;
        user = userRepo.update(user.id, {
          emailVerified: true,
          ...(user.googleSub ? {} : { googleSub }),
          ...(wasUnverified ? { passwordHash: unusablePasswordHash() } : {}),
          ...(avatarUrl && !user.avatarUrl ? { avatarUrl } : {}),
        }) || user;
        if (wasUnverified) {
          try { refreshTokenRepo.revokeAllForUser(user.id); } catch { /* session issue below still proceeds */ }
          user = userRepo.incrementTokenVersion(user.id) || user;
          // Password/session rotation alone left planted persistence
          // alive: API keys, an accomplice member, pending invites and
          // exfil webhooks the squatter created with the signup session
          // survived the claim. Purge them before issuing the owner's
          // session. Production wiring passes prehijackDeps (index.ts).
          if (prehijackDeps) {
            try { await purgePrehijackPersistence(prehijackDeps, user.id, user.email); }
            catch (err: any) {
              // Fail closed: do not hand the claimed account a session
              // while planted persistence may still be live. The owner
              // can retry; emailVerified is already set, so also clear
              // it back — otherwise the retry would look like a normal
              // verified login and skip the purge forever.
              createContextLogger(baseLogger).error({ err, userId: user.id }, 'Pre-hijack persistence purge failed on Google claim');
              try { userRepo.update(user.id, { emailVerified: false }); } catch { /* logged above */ }
              return fail('google_failed');
            }
          }
        }
        tenant = pickPrimaryTenant(tenantRepo.findByOwner(user.id)) || pickPrimaryTenant(tenantRepo.findByMember(user.id));
        if (!tenant) tenant = provisionWorkspace(user);
      } else {
        // Shared global account-creation ceiling (security72): the
        // per-IP cap on /api/auth/google alone let rotating IPs with
        // many real Google accounts create unbounded accounts. Consume
        // the same bucket as email signup, but only here — after the
        // profile is Google-verified and no existing account matched —
        // so junk callbacks cannot burn it and existing Google users
        // are never locked out by a creation flood.
        if (!tryConsumeAccountCreation()) return fail('google_signup_rate_limited');
        // New account: no usable password (Google is the login method;
        // password reset can set one later if wanted). The sentinel hash
        // records that explicitly so destructive-action re-auth can tell
        // it apart from a user-chosen password.
        let createdHere = false;
        try {
          user = userRepo.create({ email, password: randomBytes(32).toString('base64url'), name, passwordHash: unusablePasswordHash() });
          createdHere = true;
        } catch {
          // Concurrent first sign-ins raced on the unique email/sub:
          // re-resolve instead of 500ing; the winner's account is the
          // same verified identity. Do NOT overwrite its password hash:
          // the winner may be a concurrent password signup.
          user = userRepo.findByGoogleSub(googleSub) || userRepo.findByEmail(email);
          if (!user || (user.googleSub && user.googleSub !== googleSub)) return fail('google_failed');
        }
        user = userRepo.update(user.id, {
          emailVerified: true,
          ...(createdHere ? { passwordHash: unusablePasswordHash() } : {}),
          ...(user.googleSub ? {} : { googleSub }),
          ...(avatarUrl && !user.avatarUrl ? { avatarUrl } : {}),
        }) || user;
        tenant = pickPrimaryTenant(tenantRepo.findByOwner(user.id)) || pickPrimaryTenant(tenantRepo.findByMember(user.id));
        if (!tenant) tenant = provisionWorkspace(user);
      }

      const { accessToken, refreshTokenValue } = await issueSession(user, tenant);
      logAuditEvent(createContextLogger(baseLogger), { event: 'google_login', success: true, userId: user.id, tenantId: tenant?.id, ip: req.ip });
      // Tokens travel in the URL fragment, which browsers never send
      // to servers, so they stay out of access logs.
      const fragment = new URLSearchParams({
        token: accessToken,
        refreshToken: refreshTokenValue,
        next: verifiedState.next,
      });
      return res.redirect(`${cfg.appUrl}/auth/google/callback#${fragment.toString()}`);
    } catch (err: any) {
      createContextLogger(baseLogger).error({ err }, 'Google sign-in failed');
      return fail('google_failed');
    }
  });

  return router;
}
