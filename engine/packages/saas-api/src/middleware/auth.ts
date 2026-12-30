import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { JwtPayload, verifyApiKeyAsync, isApiKeyExpired, apiKeyCan, TenantRepository, WidgetConfigRepository, PAST_DUE_GRACE_DAYS } from '@conversation-engine/saas-core';
import type { ApiKeyRepository, AsyncSqlDatabase } from '@conversation-engine/saas-core';
import { DEMO_TENANT_IDS } from './tenant';
import { isExplicitDevOrTestEnv } from '../utils/env-config';
import { getWidgetSecret, verifyWidgetTokenPayload, WidgetTokenPayload } from '../utils/widget-token';
import { recordChatAdmissionFailure } from '../utils/chat-turn-stats';
import {
  raceChatMountStage,
  isChatMountBudgetExceeded,
  sendChatMountBusy,
} from './chat-load';

function verifyTokenWithAlg(token: string, secret: string): JwtPayload | null {
  try {
    return jwt.verify(token, secret, { algorithms: ['HS256'] }) as JwtPayload;
  } catch {
    return null;
  }
}

declare global {
  namespace Express {
    interface Request {
      user?: JwtPayload;
      tenantId?: string;
    }
  }
}


/**
 * Demo/hardcoded tenants may only be bootstrapped or served in an
 * explicit development/test env, or when the operator explicitly opts
 * in with ALLOW_DEMO_SEED=true. Everywhere else (production, unset or
 * typo'd NODE_ENV) without that opt-in they are treated as nonexistent
 * (404), so a fresh deploy can never silently serve demo branding or
 * mint tokens for a hardcoded tenant id.
 */
export function isDemoSeedAllowed(env: NodeJS.ProcessEnv = process.env): boolean {
  if (isExplicitDevOrTestEnv(env)) return true;
  const flag = (env.ALLOW_DEMO_SEED || '').trim().toLowerCase();
  return flag === 'true' || flag === '1';
}

export function isDemoTenantId(idOrSlug: string | undefined | null): boolean {
  return !!idOrSlug && DEMO_TENANT_IDS.has(idOrSlug);
}

/**
 * Conversation-quota exemption for demo tenants (quota1153,
 * 2026-12-26): the hardcoded DEMO_TENANT_IDS are BurFlow's own demo
 * workspaces, not paying customers — hourly probing exhausted their
 * free-plan 100/mo and every visitor got a raw 429. Exemption is
 * keyed ONLY to that server-side constant (id or slug of the
 * server-resolved tenant row) and only while demo tenants may serve
 * at all (isDemoSeedAllowed — in production without ALLOW_DEMO_SEED
 * they 404 upstream, so the exemption is unreachable there). A
 * demo-shaped slug (demo-*-test-*) confers nothing: slugs are
 * slugify(business name) + id suffix, so any customer could mint
 * one. Visitor/widget input is never consulted.
 */
export function isQuotaExemptDemoTenant(
  tenantId: string | undefined | null,
  tenant?: { id?: string; slug?: string } | null,
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  // Operator-explicit list (2026-12-30): the six live demo tenants are
  // ordinary tenant rows and prod ALLOW_DEMO_SEED=false (demo seed must
  // stay off), so the hardcoded-set exemption below is unreachable in
  // production and the demos quota-die on the free plan. The operator
  // names BurFlow's own demo tenants by exact id/slug in server env —
  // same trust level as HOMEPAGE_WIDGET_TENANT_ID. Slug shape still
  // confers nothing; visitor input is never consulted; the demo daily
  // cap in quota-guard still bounds spend.
  const listed = (env.DEMO_QUOTA_EXEMPT_TENANTS || '')
    .split(',').map((v) => v.trim()).filter(Boolean);
  if (listed.length > 0
    && [tenantId, tenant?.id, tenant?.slug].some((v) => !!v && listed.includes(v))) {
    return true;
  }
  if (!isDemoSeedAllowed(env)) return false;
  return isDemoTenantId(tenantId) || isDemoTenantId(tenant?.id) || isDemoTenantId(tenant?.slug);
}

type TenantLike = {
  id: string;
  slug?: string;
  subscriptionStatus?: string;
  subscriptionPeriodEnd?: string | null;
};

/** Statuses that may still serve public widget traffic. */
const SERVABLE_SUBSCRIPTION_STATUSES = new Set(['active', 'trialing', 'past_due']);

export function isServableTenant(tenant: TenantLike, now: Date = new Date()): boolean {
  // Rows from the real repository always carry a status; a missing status
  // (partial stub) is not treated as a suspension signal.
  if (!tenant.subscriptionStatus) return true;
  if (!SERVABLE_SUBSCRIPTION_STATUSES.has(tenant.subscriptionStatus)) return false;
  // past_due grace is bounded (Phase 1C, same bound as entitlement):
  // once the period end + grace has passed, the widget stops serving
  // even if Whop's terminal membership.updated never arrived. A
  // missing/unparseable period end gives no bound to serve inside, so
  // it fails closed too — otherwise a past_due row with a null period
  // end served paid widget traffic forever while entitlement (which
  // already treats an unbound past_due row as free) said otherwise.
  if (tenant.subscriptionStatus === 'past_due') {
    const end = tenant.subscriptionPeriodEnd
      ? new Date(tenant.subscriptionPeriodEnd).getTime()
      : NaN;
    if (!Number.isFinite(end) || now.getTime() >= end + PAST_DUE_GRACE_DAYS * 86400000) return false;
  }
  return true;
}

function isDemoTenant(tenant: TenantLike, requestedId?: string): boolean {
  return isDemoTenantId(requestedId) || isDemoTenantId(tenant.id) || isDemoTenantId(tenant.slug);
}

// Last-known tenant rows, served stale when the DB lookup throws so a
// Postgres stall does not take every store's widget offline (token mint
// + chat auth keep working from cache while the bridge reconnects).
// Only positive hits are cached; a suspended tenant is re-checked
// within the TTL and stale-served for at most the stale window.
const tenantCache = new Map<string, { tenant: TenantLike; ts: number }>();
type WidgetGateConfig = { allowedDomains?: unknown; allowlistRequired?: unknown; widgetPaused?: unknown };
const widgetConfigCache = new Map<string, { config: WidgetGateConfig; ts: number }>();
const TENANT_CACHE_TTL_MS = 60_000;
const TENANT_CACHE_STALE_MS = 15 * 60_000;
// Hard caps (security9): both caches were unbounded Maps. Positive
// hits only, but tenantCache keys on idOrSlug as supplied and entries
// are retained for the stale-on-error window, so a large tenant base
// (or alias probing across many real slugs) grew them without limit.
// Oldest-inserted evicts first; a miss just re-reads the DB.
// Cross-instance invalidation still needs shared infra (residual):
// invalidation is process-local, bounded by the 60s TTL.
const AUTH_CACHE_MAX_ENTRIES = 5_000;
// freeze-dec30 stampede guard: cold-cache bursts (deploy/cold-wake,
// TTL expiry under load) fired N identical pool queries at a pool
// of max 5. Concurrent misses for one key share a single query;
// each caller still races its own chat-mount budget over the
// shared promise and keeps its own stale-on-error decision. The
// entry clears on settle, so a failure never poisons retries.
const tenantResolveInflight = new Map<string, Promise<TenantLike | null>>();
const widgetConfigInflight = new Map<string, Promise<WidgetGateConfig | null>>();
function dedupeInflight<V>(map: Map<string, Promise<V>>, key: string, fn: () => Promise<V>): Promise<V> {
  const existing = map.get(key);
  if (existing) return existing;
  const p = Promise.resolve().then(fn);
  map.set(key, p);
  const clear = () => { if (map.get(key) === p) map.delete(key); };
  p.then(clear, clear);
  return p;
}
function setBounded<V>(cache: Map<string, V>, key: string, value: V): void {
  if (!cache.has(key)) {
    while (cache.size >= AUTH_CACHE_MAX_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }
  cache.set(key, value);
}

/** Drop cached tenant/widget-config rows (config save, tests).
 *  tenantCache is keyed by idOrSlug as supplied, so deleting only the
 *  id key left a slug-keyed entry serving a suspended/deleted tenant
 *  (security7): drop every alias of the tenant. */
export function invalidateWidgetAuthCache(tenantId?: string): void {
  if (tenantId) {
    for (const [key, entry] of tenantCache) {
      if (key === tenantId || entry.tenant.id === tenantId
        || entry.tenant.slug === tenantId) tenantCache.delete(key);
    }
    widgetConfigCache.delete(tenantId);
  } else { tenantCache.clear(); widgetConfigCache.clear(); tenantResolveInflight.clear(); widgetConfigInflight.clear(); }
}

function resolveTenant(tenantRepo: TenantRepository, idOrSlug: string): TenantLike | null {
  const cached = tenantCache.get(idOrSlug);
  if (cached && Date.now() - cached.ts < TENANT_CACHE_TTL_MS) return cached.tenant;
  try {
    const tenant = (tenantRepo.findById(idOrSlug) || tenantRepo.findBySlug(idOrSlug)) as TenantLike | null;
    if (tenant) setBounded(tenantCache, idOrSlug, { tenant, ts: Date.now() });
    else tenantCache.delete(idOrSlug);
    return tenant;
  } catch (err) {
    if (cached && Date.now() - cached.ts < TENANT_CACHE_STALE_MS) {
      console.error(`[auth] tenant lookup failed, serving cached tenant ${idOrSlug}:`, err instanceof Error ? err.message : err);
      return cached.tenant;
    }
    throw err;
  }
}

/**
 * Async-pool twin of resolveTenant (latency-0632): identical cache,
 * stale-on-error and positive-only semantics, but a cache miss reads
 * through the pool instead of freezing the event loop on the sync
 * Atomics.wait bridge (3.5s watchdog + respawn/retry in one block).
 * findByIdOrSlugAsync keeps the id-before-slug precedence in one query.
 */
async function resolveTenantAsync(
  asyncDb: AsyncSqlDatabase,
  tenantRepo: TenantRepository,
  idOrSlug: string,
  req?: Request,
): Promise<TenantLike | null> {
  const cached = tenantCache.get(idOrSlug);
  if (cached && Date.now() - cached.ts < TENANT_CACHE_TTL_MS) return cached.tenant;
  try {
    // Lat2153: on the chat mount this read races the shared mount
    // budget; expiry lands in the catch below, so the stale-cache
    // fallback keeps its exact semantics and only a cache-less
    // wedge surfaces as the coded busy terminal at the caller.
    const tenant = (await raceChatMountStage(req as Request, 'tenant resolve',
      () => dedupeInflight(tenantResolveInflight, idOrSlug,
        () => tenantRepo.findByIdOrSlugAsync(asyncDb, idOrSlug) as Promise<TenantLike | null>))) as TenantLike | null;
    if (tenant) setBounded(tenantCache, idOrSlug, { tenant, ts: Date.now() });
    else tenantCache.delete(idOrSlug);
    return tenant;
  } catch (err) {
    if (cached && Date.now() - cached.ts < TENANT_CACHE_STALE_MS) {
      console.error(`[auth] tenant lookup failed, serving cached tenant ${idOrSlug}:`, err instanceof Error ? err.message : err);
      return cached.tenant;
    }
    throw err;
  }
}

/** Hostname from Origin, falling back to Referer. Null when absent/unparseable. */
function requestOriginHost(req: Request): string | null {
  const raw = req.get('Origin') || req.get('Referer') || '';
  if (!raw || raw === 'null') return null;
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function normalizeAllowedDomain(entry: string): string {
  let d = entry.trim().toLowerCase();
  d = d.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  d = d.split('/')[0];
  if (!d.startsWith('*.')) d = d.split(':')[0];
  return d.replace(/\.$/, '');
}

function originMatchesAllowlist(host: string, allowedDomains: string[]): boolean {
  return allowedDomains.some((entry) => {
    if (typeof entry !== 'string') return false;
    const d = normalizeAllowedDomain(entry);
    if (!d) return false;
    if (d.startsWith('*.')) {
      const suffix = d.slice(1); // ".example.com"
      return host.length > suffix.length && host.endsWith(suffix);
    }
    return host === d;
  });
}

/**
 * Default widget domain allowlist for a tenant's own website, used to seed
 * `allowedDomains` at signup/onboarding so a fresh tenant is not
 * embeddable from any origin by default. Apex and www forms are both
 * included (customers paste either); a deeper subdomain is kept exact.
 * The operator app origin (APP_URL, when configured) is included so the
 * dashboard widget preview keeps working. Returns [] for an unparseable
 * or non-http(s) URL — seeding must never invent a domain.
 */
export function allowedDomainsForWebsite(websiteUrl: unknown): string[] {
  if (typeof websiteUrl !== 'string' || !websiteUrl.trim()) return [];
  let host: string;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(websiteUrl.trim())
      ? websiteUrl.trim()
      : `https://${websiteUrl.trim()}`);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return [];
    host = url.hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return [];
  }
  if (!host || host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return [];
  const domains = new Set<string>([host]);
  if (host.startsWith('www.')) domains.add(host.slice(4));
  else if (host.split('.').length === 2) domains.add(`www.${host}`);
  const appUrl = process.env.APP_URL;
  if (appUrl) {
    try {
      const appHost = new URL(appUrl).hostname.toLowerCase();
      if (appHost && appHost !== 'localhost') domains.add(appHost);
    } catch { /* APP_URL is operator config; ignore when malformed */ }
  }
  return [...domains];
}

/** Operator app host (APP_URL) as an allowlist entry, or null. */
export function appOriginDomain(): string | null {
  const appUrl = process.env.APP_URL;
  if (!appUrl) return null;
  try {
    const host = new URL(appUrl).hostname.toLowerCase().replace(/\.$/, '');
    return host && host !== 'localhost' ? host : null;
  } catch {
    return null;
  }
}

/**
 * Allowlist seeded at tenant creation (paired with
 * allowlistRequired=true). Website domains when a usable website is
 * known; otherwise just the operator app host, so the dashboard
 * preview works while foreign embeds are refused. Empty only when
 * neither is known — then the required flag fail-closes mint/chat
 * until onboarding/owner adds a domain. Never invents a customer
 * domain.
 */
export function initialAllowedDomains(websiteUrl?: unknown): string[] {
  const seeded = allowedDomainsForWebsite(websiteUrl);
  if (seeded.length > 0) return seeded;
  const app = appOriginDomain();
  return app ? [app] : [];
}

type OriginCheck =
  | { ok: true }
  // mountBudgetExceeded (lat2153/2253): the failure was shared
  // mount budget expiry, so stamped mounts (chat, token mint,
  // behaviour, handoff) answer coded CHAT_BUSY instead of the
  // generic lookup 503. Unstamped mounts never set the flag.
  | { ok: false; status: number; error: string; code?: string; mountBudgetExceeded?: boolean };

/**
 * Fail-closed origin check for one tenant.
 *
 * Legacy tenants with NO allowlist configured: allow + rate-limited
 * log by default, deny only under WIDGET_LEGACY_ALLOWLIST_MODE=deny
 * (platform-dec30). Legitimate
 * embeds may not have configured one yet, and breaking them would take
 * real stores offline; the exposure is bounded by requiring the tenant to
 * exist and be servable (enforced by callers via the tenant repository),
 * short token TTLs, and rate limiting.
 *
 * Tenants created after the allowlist change carry
 * allowlistRequired=true (set at creation, never owner-editable):
 * for them an empty allowlist is 403, so a fresh tenant is never
 * embeddable from any origin by default. The owner kill-switch
 * (widgetPaused) refuses mint/chat regardless of the allowlist.
 * Once an allowlist IS configured it is strict: a missing/unparseable
 * Origin (e.g. curl) or a non-matching Origin is 403, and a config
 * lookup error is 503 — never an allow. A missing config row is a
 * legacy tenant (every creation path now writes one) and stays
 * allow-all.
 */
/**
 * Legacy-allowlist migration mode (platform-dec30, problem 37):
 * WIDGET_LEGACY_ALLOWLIST_MODE=log (default) keeps legacy tenants
 * working but logs each distinct tenant+host once/hour so the
 * operator can see who still needs an allowlist before flipping to
 * =deny, which refuses legacy tenants with the same coded 403 as
 * allowlistRequired (widget already treats it as terminal). Any
 * other value = log (never silently deny live tenants on a typo).
 * Rate limits on the chat/token mounts bound abuse meanwhile.
 */
export function legacyAllowlistMode(env: NodeJS.ProcessEnv = process.env): 'log' | 'deny' {
  return (env.WIDGET_LEGACY_ALLOWLIST_MODE || '').trim().toLowerCase() === 'deny' ? 'deny' : 'log';
}

const legacyAllowlistLoggedAt = new Map<string, number>();
const LEGACY_LOG_INTERVAL_MS = 60 * 60_000;
const LEGACY_LOG_MAX = 2000;

function logLegacyAllowlistUse(tenantId: string | undefined, host: string | null): void {
  const key = `${tenantId || 'unknown'}|${host || 'no-origin'}`;
  const now = Date.now();
  const last = legacyAllowlistLoggedAt.get(key);
  if (last && now - last < LEGACY_LOG_INTERVAL_MS) return;
  if (legacyAllowlistLoggedAt.size >= LEGACY_LOG_MAX) legacyAllowlistLoggedAt.clear();
  legacyAllowlistLoggedAt.set(key, now);
  console.warn(`[auth] legacy widget tenant without domain allowlist: tenant=${tenantId || 'unknown'} host=${host || 'no-origin'} (set allowedDomains; WIDGET_LEGACY_ALLOWLIST_MODE=deny will refuse this)`);
}

function evaluateOrigin(config: WidgetGateConfig | null, req: Request, tenantId?: string): OriginCheck {
  if (config?.widgetPaused === true) {
    return { ok: false, status: 403, error: 'Widget is paused', code: 'WIDGET_PAUSED' };
  }
  const allowed = config?.allowedDomains;
  if (!Array.isArray(allowed) || allowed.length === 0) {
    if (config?.allowlistRequired === true) {
      return { ok: false, status: 403, error: 'Domain not allowed', code: 'ALLOWLIST_NOT_CONFIGURED' };
    }
    if (legacyAllowlistMode() === 'deny') {
      return { ok: false, status: 403, error: 'Domain not allowed', code: 'ALLOWLIST_NOT_CONFIGURED' };
    }
    logLegacyAllowlistUse(tenantId, requestOriginHost(req));
    return { ok: true };
  }
  const host = requestOriginHost(req);
  // ops2053: code every terminal gate refusal (mirrors
  // widgetOriginGate's DOMAIN_NOT_ALLOWED) — a bare 403 reads as an
  // expired widget token, so the widget burned a doomed token mint
  // + retry before generic "temporarily unavailable".
  if (!host) return { ok: false, status: 403, error: 'Domain not allowed', code: 'DOMAIN_NOT_ALLOWED' };
  if (!originMatchesAllowlist(host, allowed as string[])) {
    return { ok: false, status: 403, error: 'Domain not allowed', code: 'DOMAIN_NOT_ALLOWED' };
  }
  return { ok: true };
}

export function checkAllowedOrigin(
  widgetConfigRepo: WidgetConfigRepository,
  tenantId: string,
  req: Request,
): OriginCheck {
  let config: WidgetGateConfig | null;
  const fresh = widgetConfigCache.get(tenantId);
  if (fresh && Date.now() - fresh.ts < TENANT_CACHE_TTL_MS) {
    config = fresh.config;
  } else try {
    config = widgetConfigRepo.get(tenantId) as WidgetGateConfig | null;
    if (config) setBounded(widgetConfigCache, tenantId, { config, ts: Date.now() });
  } catch {
    // Serve last-known allowlist during a DB stall; never widen to allow-all.
    const cached = widgetConfigCache.get(tenantId);
    if (cached && Date.now() - cached.ts < TENANT_CACHE_STALE_MS) {
      config = cached.config;
    } else {
      return { ok: false, status: 503, error: 'Widget configuration unavailable' };
    }
  }
  return evaluateOrigin(config, req, tenantId);
}

/** Async-pool twin of checkAllowedOrigin (latency-0632): same cache,
 *  stale-on-error and decision; a cache miss never touches the sync
 *  bridge when the pool is present. */
async function checkAllowedOriginAsync(
  asyncDb: AsyncSqlDatabase,
  widgetConfigRepo: WidgetConfigRepository,
  tenantId: string,
  req: Request,
): Promise<OriginCheck> {
  let config: WidgetGateConfig | null;
  const fresh = widgetConfigCache.get(tenantId);
  if (fresh && Date.now() - fresh.ts < TENANT_CACHE_TTL_MS) {
    config = fresh.config;
  } else try {
    // Lat2153: races the shared mount budget on the chat mount;
    // expiry takes the stale-allowlist path below, never allow-all.
    config = (await raceChatMountStage(req, 'widget config',
      () => dedupeInflight(widgetConfigInflight, tenantId,
        () => widgetConfigRepo.getAsync(asyncDb, tenantId) as Promise<WidgetGateConfig | null>))) as WidgetGateConfig | null;
    if (config) setBounded(widgetConfigCache, tenantId, { config, ts: Date.now() });
  } catch (err) {
    const cached = widgetConfigCache.get(tenantId);
    if (cached && Date.now() - cached.ts < TENANT_CACHE_STALE_MS) {
      config = cached.config;
    } else {
      return {
        ok: false, status: 503, error: 'Widget configuration unavailable',
        ...(isChatMountBudgetExceeded(err) ? { mountBudgetExceeded: true } : {}),
      };
    }
  }
  return evaluateOrigin(config, req, tenantId);
}

/**
 * Validates that a public widget request targets a real, servable tenant
 * (not a demo/hardcoded id in production) and satisfies its domain
 * allowlist. Returns the resolved tenant id, or an error to send.
 */
function validatePublicWidgetTenant(
  tenantRepo: TenantRepository,
  widgetConfigRepo: WidgetConfigRepository,
  requestedId: string,
  req: Request,
): { ok: true; tenantId: string } | { ok: false; status: number; error: string; code?: string; mountBudgetExceeded?: boolean } {
  let tenant: TenantLike | null;
  try {
    tenant = resolveTenant(tenantRepo, requestedId);
  } catch {
    return { ok: false, status: 503, error: 'Tenant lookup unavailable' };
  }
  if (!tenant) return { ok: false, status: 404, error: 'Tenant not found' };
  if (isDemoTenant(tenant, requestedId) && !isDemoSeedAllowed()) {
    return { ok: false, status: 404, error: 'Tenant not found' };
  }
  if (!isServableTenant(tenant)) {
    // Enumeration uniformity (security9): a suspended/canceled tenant
    // must be indistinguishable from a nonexistent one on this public
    // surface — 403 'Tenant is not active' confirmed the slug exists
    // and revealed its billing state to unauthenticated probing.
    // (Authenticated token paths keep their explicit 403; the holder
    // already knows the tenant.)
    return { ok: false, status: 404, error: 'Tenant not found' };
  }
  const origin = checkAllowedOrigin(widgetConfigRepo, tenant.id, req);
  if (!origin.ok) return origin;
  return { ok: true, tenantId: tenant.id };
}

type PublicTenantValidation =
  | { ok: true; tenantId: string }
  | { ok: false; status: number; error: string; code?: string; mountBudgetExceeded?: boolean };

/** Async-pool twin of validatePublicWidgetTenant (latency-0632):
 *  identical statuses/codes/enumeration uniformity, pool reads only. */
async function validatePublicWidgetTenantAsync(
  asyncDb: AsyncSqlDatabase,
  tenantRepo: TenantRepository,
  widgetConfigRepo: WidgetConfigRepository,
  requestedId: string,
  req: Request,
): Promise<PublicTenantValidation> {
  let tenant: TenantLike | null;
  try {
    tenant = await resolveTenantAsync(asyncDb, tenantRepo, requestedId, req);
  } catch (err) {
    return {
      ok: false, status: 503, error: 'Tenant lookup unavailable',
      ...(isChatMountBudgetExceeded(err) ? { mountBudgetExceeded: true } : {}),
    };
  }
  if (!tenant) return { ok: false, status: 404, error: 'Tenant not found' };
  if (isDemoTenant(tenant, requestedId) && !isDemoSeedAllowed()) {
    return { ok: false, status: 404, error: 'Tenant not found' };
  }
  if (!isServableTenant(tenant)) {
    return { ok: false, status: 404, error: 'Tenant not found' };
  }
  const origin = await checkAllowedOriginAsync(asyncDb, widgetConfigRepo, tenant.id, req);
  if (!origin.ok) return origin;
  return { ok: true, tenantId: tenant.id };
}

export function verifyWidgetToken(token: string, requestOrigin?: string): { tenantId: string } | null {
  const secret = getWidgetSecret();
  if (!secret) return null;
  // Opaque v2 tokens (security19) + legacy plaintext during transition;
  // origin binding enforced inside verifyWidgetTokenPayload.
  return verifyWidgetTokenPayload(token, secret, requestOrigin);
}

export interface TokenVersionLookup {
  findById(id: string): { tokenVersion?: number } | null;
  /** Async-pool twin (latency-1553); UserRepository already provides it. */
  findByIdAsync?(asyncDb: AsyncSqlDatabase, id: string): Promise<{ tokenVersion?: number } | null>;
}

/**
 * Access-JWT revocation check. Tokens carry the user's token version
 * (`tv`) from issue time; password rotation/reset, a Google link onto
 * an unverified account, and logout bump users.token_version, which
 * must kill already-issued access JWTs immediately instead of letting
 * them live out their 7-day expiry. Tokens minted before this claim
 * existed have no `tv` and count as version 0, so they stay valid
 * until the first bump. Returns 'ok' | 'revoked' | 'unavailable'.
 */
export function checkTokenVersion(payload: JwtPayload, userRepo?: TokenVersionLookup): 'ok' | 'revoked' | 'unavailable' {
  if (!userRepo) return 'ok';
  let user: { tokenVersion?: number } | null;
  try {
    user = userRepo.findById(payload.sub);
  } catch {
    return 'unavailable';
  }
  if (!user) return 'revoked';
  return (payload.tv ?? 0) === Number(user.tokenVersion ?? 0) ? 'ok' : 'revoked';
}

/**
 * Async-pool twin of checkTokenVersion (latency-1553): identical
 * verdicts, equally fresh (same row, no cache — revocation still
 * applies on the next request), but the read no longer freezes the
 * event loop on the sync bridge (Atomics.wait, 3.5s watchdog +
 * respawn/retry) on every dashboard poll. Falls back to the sync
 * lookup when no pool or no async twin is wired.
 */
export async function checkTokenVersionAsync(
  payload: JwtPayload,
  userRepo?: TokenVersionLookup,
  asyncDb?: AsyncSqlDatabase | null,
): Promise<'ok' | 'revoked' | 'unavailable'> {
  if (!userRepo) return 'ok';
  if (!asyncDb || typeof userRepo.findByIdAsync !== 'function') {
    return checkTokenVersion(payload, userRepo);
  }
  let user: { tokenVersion?: number } | null;
  try {
    user = await userRepo.findByIdAsync(asyncDb, payload.sub);
  } catch {
    return 'unavailable';
  }
  if (!user) return 'revoked';
  return (payload.tv ?? 0) === Number(user.tokenVersion ?? 0) ? 'ok' : 'revoked';
}

export function authMiddleware(secret: string, userRepo?: TokenVersionLookup, asyncDb?: AsyncSqlDatabase | null) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Authentication required' });
    }

      const token = authHeader.slice(7);
      const payload = verifyTokenWithAlg(token, secret);
    if (!payload) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    const version = await checkTokenVersionAsync(payload, userRepo, asyncDb);
    if (version === 'unavailable') {
      return res.status(503).json({ error: 'Session check unavailable' });
    }
    if (version === 'revoked') {
      return res.status(401).json({ error: 'Session revoked', code: 'SESSION_REVOKED' });
    }

    req.user = payload;
    req.tenantId = payload.tenantId;
    next();
  };
}

export function publicChatAuth(secret: string, apiKeyRepo?: ApiKeyRepository, tenantRepo?: TenantRepository, userRepo?: TokenVersionLookup, asyncDb?: AsyncSqlDatabase | null) {
  return async (req: Request, res: Response, next: NextFunction) => {
    // Try JWT Bearer first (admin dashboard users)
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      const payload = verifyTokenWithAlg(authHeader.slice(7), secret);
      // A revoked dashboard JWT must not keep chat access; fall through
      // to widget/API-key auth, which a revoked session does not hold.
      let tokenVersion: Awaited<ReturnType<typeof checkTokenVersionAsync>> | undefined;
      if (payload && payload.tenantId) {
        try {
          // Lat2153: a wedged token-version read must not hold the
          // turn past the widget ladder or mask as a 401 fallthrough.
          tokenVersion = await raceChatMountStage(req, 'token version',
            () => checkTokenVersionAsync(payload, userRepo, asyncDb));
        } catch (err) {
          if (isChatMountBudgetExceeded(err)) {
            recordChatAdmissionFailure('auth_lookup', req);
            return sendChatMountBusy(res);
          }
          throw err;
        }
      }
      if (payload && payload.tenantId && tokenVersion === 'ok') {
        req.user = payload;
        req.tenantId = payload.tenantId;
        return next();
      }
    }

    // Fall back to widget token (public widget visitors)
    const widgetToken = (req.headers['x-widget-token'] as string) || '';
    if (widgetToken) {
      const origin = req.get('Origin') || req.get('Referer') || undefined;
      const result = verifyWidgetToken(widgetToken, origin);
      if (result) {
        let tenantId = result.tenantId;
        if (tenantRepo) {
          // Exact id/slug resolution only — never fuzzy-match a demo token
          // onto some other tenant. The tenant must actually exist, be
          // servable, and not be a demo/hardcoded tenant in production.
          let resolved: TenantLike | null;
          try {
            resolved = asyncDb
              ? await resolveTenantAsync(asyncDb, tenantRepo, tenantId, req)
              : resolveTenant(tenantRepo, tenantId);
          } catch (err) {
            // Ops 1853: visitor rejected before the chat route —
            // count it where a monitor can see it (checks.chat).
            recordChatAdmissionFailure('account_lookup', req);
            // Lat2153: budget expiry is the coded busy terminal,
            // not a generic lookup 503 the widget renders unavailable.
            if (isChatMountBudgetExceeded(err)) return sendChatMountBusy(res);
            return res.status(503).json({ error: 'Tenant lookup unavailable' });
          }
          if (!resolved) {
            return res.status(401).json({ error: 'Invalid or expired token' });
          }
          if (isDemoTenant(resolved, tenantId) && !isDemoSeedAllowed()) {
            return res.status(401).json({ error: 'Invalid or expired token' });
          }
          if (!isServableTenant(resolved)) {
            return res.status(403).json({ error: 'Tenant is not active' });
          }
          tenantId = resolved.id;
        } else if (isDemoTenantId(tenantId) && !isDemoSeedAllowed()) {
          return res.status(401).json({ error: 'Invalid or expired token' });
        }
        req.tenantId = tenantId;
        return next();
      }
    }

    // Fall back to API key header (demo widget, server-to-server integration)
    const apiKey = (req.headers['x-api-key'] as string) || '';
    if (apiKey && apiKeyRepo) {
      const prefix = apiKey.slice(0, 11);
      try {
        // Async-pool twin when wired (latency-1632): same SQL/freshness
        // (revoked/expired excluded next request, no cache), no
        // sync-bridge block. Null pool = exact sync fallback.
        const record = asyncDb && typeof apiKeyRepo.findByPrefixAsync === 'function'
          ? await raceChatMountStage(req, 'api key lookup',
              () => apiKeyRepo.findByPrefixAsync!(asyncDb, prefix))
          : apiKeyRepo.findByPrefix(prefix);
        // findByPrefix already excludes revoked/expired keys; the explicit
        // fail-closed expiry check keeps this path correct even if a
        // different repository implementation returns a dead record.
        if (record && !isApiKeyExpired(record.expiresAt) && await verifyApiKeyAsync(apiKey, record.keyHash)) {
          if (tenantRepo) {
            const tenant = asyncDb
              ? await resolveTenantAsync(asyncDb, tenantRepo, record.tenantId, req)
              : resolveTenant(tenantRepo, record.tenantId);
            if (!tenant || !isServableTenant(tenant)) {
              return res.status(403).json({ error: 'Tenant is not active' });
            }
            if (isDemoTenant(tenant, record.tenantId) && !isDemoSeedAllowed()) {
              return res.status(403).json({ error: 'Tenant is not active' });
            }
          } else if (isDemoTenantId(record.tenantId) && !isDemoSeedAllowed()) {
            return res.status(403).json({ error: 'Tenant is not active' });
          }
          // Permission enforcement (2026-12-21 P1): every route behind
          // publicChatAuth is either a read (chat history/events GET) or a
          // write (chat send, handoff lead capture, visitor behavior).
          // A read-only key must not write. Legacy keys with no stored
          // permissions keep role-implied access (apiKeyCan).
          const needed = (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS')
            ? 'read' as const : 'write' as const;
          if (!apiKeyCan(record.role, record.permissions, needed)) {
            return res.status(403).json({
              error: `This API key does not have ${needed} permission`,
              code: 'API_KEY_PERMISSION_DENIED',
            });
          }
          try {
            if (asyncDb && typeof apiKeyRepo.updateLastUsedAsync === 'function') {
              await raceChatMountStage(req, 'api key last-used',
                () => apiKeyRepo.updateLastUsedAsync!(asyncDb, record.id, record.tenantId));
            } else {
              apiKeyRepo.updateLastUsed(record.id, record.tenantId);
            }
          } catch (err) {
            // Lat2153: auth is already proven; last-used is
            // bookkeeping and must not reject or hold the turn when
            // the mount budget runs out (the write either continues
            // in the background or is skipped this turn). Real DB
            // errors keep the existing fallthrough below.
            if (!isChatMountBudgetExceeded(err)) throw err;
          }
          req.tenantId = record.tenantId;
          return next();
        }
      } catch (err) {
        // DB lookup failure — fall through to 401. Ops 1853: the
        // 401 masks a server-side failure from the visitor; count
        // it where a monitor can see it (checks.chat).
        recordChatAdmissionFailure('auth_lookup', req);
        // Lat2153: budget expiry is not an auth failure — coded
        // busy terminal instead of a masked 401 + token refresh.
        if (isChatMountBudgetExceeded(err)) return sendChatMountBusy(res);
      }
    }

    return res.status(401).json({ error: 'Authentication required' });
  };
}

/**
 * Server-to-server write auth for the store order feed: a staff
 * dashboard JWT, or a tenant API key with write permission. The
 * public widget token is deliberately NOT accepted — it is embedded
 * in every visitor's page, so accepting it would let anyone forge
 * purchases into a store's funnel. API-key callers are marked
 * `req.apiKeyAuth` so role gates can tell them from JWT users.
 */
export function serverToServerAuth(secret: string, apiKeyRepo?: ApiKeyRepository, tenantRepo?: TenantRepository, userRepo?: TokenVersionLookup, asyncDb?: AsyncSqlDatabase | null) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (authHeader?.startsWith('Bearer ')) {
      const payload = verifyTokenWithAlg(authHeader.slice(7), secret);
      if (payload && payload.tenantId) {
        // Async-pool twin when wired (latency-1632): revocation still
        // applies on the next request; null pool = exact sync check.
        const version = await checkTokenVersionAsync(payload, userRepo, asyncDb);
        if (version === 'unavailable') {
          return res.status(503).json({ error: 'Session check unavailable' });
        }
        if (version === 'ok') {
          req.user = payload;
          req.tenantId = payload.tenantId;
          return next();
        }
      }
      // A bad/revoked Bearer token does not fall through to API-key
      // auth with the same request silently succeeding as another
      // identity class; the caller must pick one credential.
      if (!req.headers['x-api-key']) {
        return res.status(401).json({ error: 'Invalid or expired token' });
      }
    }

    const apiKey = (req.headers['x-api-key'] as string) || '';
    if (apiKey && apiKeyRepo) {
      const prefix = apiKey.slice(0, 11);
      try {
        const record = asyncDb && typeof apiKeyRepo.findByPrefixAsync === 'function'
          ? await apiKeyRepo.findByPrefixAsync(asyncDb, prefix)
          : apiKeyRepo.findByPrefix(prefix);
        if (record && !isApiKeyExpired(record.expiresAt) && await verifyApiKeyAsync(apiKey, record.keyHash)) {
          if (tenantRepo) {
            const tenant = asyncDb
              ? await resolveTenantAsync(asyncDb, tenantRepo, record.tenantId)
              : resolveTenant(tenantRepo, record.tenantId);
            if (!tenant || !isServableTenant(tenant)) {
              return res.status(403).json({ error: 'Tenant is not active' });
            }
            if (isDemoTenant(tenant, record.tenantId) && !isDemoSeedAllowed()) {
              return res.status(403).json({ error: 'Tenant is not active' });
            }
          } else if (isDemoTenantId(record.tenantId) && !isDemoSeedAllowed()) {
            return res.status(403).json({ error: 'Tenant is not active' });
          }
          if (!apiKeyCan(record.role, record.permissions, 'write')) {
            return res.status(403).json({
              error: 'This API key does not have write permission',
              code: 'API_KEY_PERMISSION_DENIED',
            });
          }
          if (asyncDb && typeof apiKeyRepo.updateLastUsedAsync === 'function') {
            await apiKeyRepo.updateLastUsedAsync(asyncDb, record.id, record.tenantId);
          } else {
            apiKeyRepo.updateLastUsed(record.id, record.tenantId);
          }
          req.tenantId = record.tenantId;
          (req as any).apiKeyAuth = true;
          return next();
        }
      } catch {
        // DB lookup failure — fall through to 401
      }
    }

    return res.status(401).json({ error: 'Authentication required' });
  };
}

export function requireRole(...roles: string[]) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    if (!req.user.role || !roles.includes(req.user.role)) {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    next();
  };
}

export function requireTenant(req: Request, res: Response, next: NextFunction) {
  if (!req.tenantId) {
    return res.status(400).json({ error: 'Tenant context required' });
  }
  next();
}

/**
 * Middleware that checks Origin/Referer against the tenant's allowed domains.
 * Enforced on POST /chat to prevent unauthenticated LLM spend.
 *
 * Fail-closed: a configured allowlist requires a matching Origin (Referer
 * fallback) — a missing header no longer bypasses it — and lookup errors
 * return 503 instead of allowing. When a tenant repository is supplied the
 * tenant must also exist, be servable, and not be a demo/hardcoded tenant
 * in production. Legacy tenants with no allowlist configured are allowed
 * (see checkAllowedOrigin for the rationale), so legitimate embeds that
 * have not configured domains yet keep working; allowlistRequired
 * tenants with an empty list and paused widgets are refused.
 */
export function requireAllowedOrigin(
  widgetConfigRepo: WidgetConfigRepository,
  tenantRepo?: TenantRepository,
  asyncDb?: AsyncSqlDatabase | null,
) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const tenantId = req.tenantId;
    if (!tenantId) {
      return res.status(403).json({ error: 'Tenant context required' });
    }
    try {
      if (tenantRepo) {
        const result = asyncDb
          ? await validatePublicWidgetTenantAsync(asyncDb, tenantRepo, widgetConfigRepo, tenantId, req)
          : validatePublicWidgetTenant(tenantRepo, widgetConfigRepo, tenantId, req);
        if (!result.ok) {
          // Ops 1853: a 5xx here is a lookup failure rejecting the
          // visitor pre-route (checks.chat); 4xx stays uncounted.
          if (result.status >= 500) recordChatAdmissionFailure('origin_lookup', req);
          // Lat2153: mount-budget expiry inside the origin stage is
          // the coded busy terminal, not a generic lookup 503.
          if (result.mountBudgetExceeded) return sendChatMountBusy(res);
          return res.status(result.status).json({ error: result.error, ...(result.code ? { code: result.code } : {}) });
        }
        req.tenantId = result.tenantId;
        return next();
      }
      if (isDemoTenantId(tenantId) && !isDemoSeedAllowed()) {
        return res.status(404).json({ error: 'Tenant not found' });
      }
      const origin = asyncDb
        ? await checkAllowedOriginAsync(asyncDb, widgetConfigRepo, tenantId, req)
        : checkAllowedOrigin(widgetConfigRepo, tenantId, req);
      if (!origin.ok) {
        if (origin.status >= 500) recordChatAdmissionFailure('origin_lookup', req);
        if (origin.mountBudgetExceeded) return sendChatMountBusy(res);
        return res.status(origin.status).json({ error: origin.error, ...(origin.code ? { code: origin.code } : {}) });
      }
      return next();
    } catch {
      // Express 4 does not catch async rejections; fail closed, never hang.
      recordChatAdmissionFailure('origin_lookup', req);
      return res.status(503).json({ error: 'Tenant lookup unavailable' });
    }
  };
}

/**
 * Guard mounted in front of the widget router. The public token-minting and
 * config endpoints live in routes/widget.ts; this guard enforces, before
 * they run, that the target tenant exists and is servable, that demo or
 * hardcoded tenant ids are never minted for or served demo branding in
 * production (unless ALLOW_DEMO_SEED=true), and that a configured domain
 * allowlist is satisfied at mint/config time — including when the request
 * carries no Origin header at all. All other widget paths pass through to
 * their own auth.
 */
export function guardPublicWidgetRoutes(
  tenantRepo: TenantRepository,
  widgetConfigRepo: WidgetConfigRepository,
  asyncDb?: AsyncSqlDatabase | null,
) {
  return async (req: Request, res: Response, next: NextFunction) => {
    // Express routing is case-insensitive and trailing-slash tolerant
    // (no case-sensitive/strict routing configured), and HEAD is served
    // by GET routes — so exact-path matching here let
    // /public-token/, /PUBLIC-TOKEN and HEAD variants reach the routes
    // with NO servable/demo/allowlist/paused check. Normalize before
    // matching: static segments compare lowercased, trailing slashes
    // are stripped, HEAD counts as GET. The tenant-id segment itself
    // stays case-sensitive (extracted from the un-lowercased path).
    const path = req.path.length > 1 ? req.path.replace(/\/+$/, '') : req.path;
    const lowerPath = path.toLowerCase();
    const method = req.method === 'HEAD' ? 'GET' : req.method;

    // GET /homepage-tenant — public: which real tenant powers the
    // BurFlow homepage widget. Returns only a public tenant slug.
    if (method === 'GET' && lowerPath === '/homepage-tenant') return next();

    // GET /public-token?tenantId=... — unauthenticated token minting.
    if (method === 'GET' && lowerPath === '/public-token') {
      const requestedId = typeof req.query.tenantId === 'string' ? req.query.tenantId : '';
      if (!requestedId) return next(); // route returns the 400 for a missing id
      const result = asyncDb ? await validatePublicWidgetTenantAsync(asyncDb, tenantRepo, widgetConfigRepo, requestedId, req) : validatePublicWidgetTenant(tenantRepo, widgetConfigRepo, requestedId, req);
      if (!result.ok) {
        // Lat2253: the token-mint mount is budget-stamped; expiry is
        // the coded busy terminal, not a generic lookup 503. Real
        // verdicts (404 suspended/demo, 403 allowlist/paused) keep
        // their exact status/code — mountBudgetExceeded is set only
        // on budget expiry, never on those paths.
        if (result.mountBudgetExceeded) return sendChatMountBusy(res);
        return res.status(result.status).json({ error: result.error, ...(result.code ? { code: result.code } : {}) });
      }
      req.tenantId = result.tenantId;
      return next();
    }

    // GET /config/:tenantId — public config by tenant id/slug.
    const configById = method === 'GET' ? path.match(/^\/config\/([^/]+)$/i) : null;
    if (configById) {
      let requestedId = configById[1];
      try { requestedId = decodeURIComponent(requestedId); } catch { /* keep raw */ }
      const result = asyncDb ? await validatePublicWidgetTenantAsync(asyncDb, tenantRepo, widgetConfigRepo, requestedId, req) : validatePublicWidgetTenant(tenantRepo, widgetConfigRepo, requestedId, req);
      if (!result.ok) {
        // Lat2253: the token-mint mount is budget-stamped; expiry is
        // the coded busy terminal, not a generic lookup 503. Real
        // verdicts (404 suspended/demo, 403 allowlist/paused) keep
        // their exact status/code — mountBudgetExceeded is set only
        // on budget expiry, never on those paths.
        if (result.mountBudgetExceeded) return sendChatMountBusy(res);
        return res.status(result.status).json({ error: result.error, ...(result.code ? { code: result.code } : {}) });
      }
      req.tenantId = result.tenantId;
      // The route looks config up by the path segment; rewrite a slug to the
      // resolved id so it cannot fall back to demo branding for a real tenant.
      if (result.tenantId !== requestedId) {
        const queryIndex = req.url.indexOf('?');
        const query = queryIndex >= 0 ? req.url.slice(queryIndex) : '';
        req.url = `/config/${encodeURIComponent(result.tenantId)}${query}`;
      }
      return next();
    }

    // GET /config, /context, /snippet and POST /verify — public widget
    // surface by widget token (or dashboard Bearer JWT). /context and
    // /snippet previously bypassed this guard entirely, so a token minted
    // before suspension (or for a demo tenant in production) kept serving
    // them and a configured domain allowlist was never checked there.
    // An invalid/missing token is left for the route to reject. A claimed
    // tenant must still be real, servable, non-demo (in production) and
    // satisfy its allowlist.
    const isTokenConfig = (method === 'GET' && (lowerPath === '/config' || lowerPath === '/context' || lowerPath === '/snippet'))
      || (method === 'POST' && lowerPath === '/verify');
    if (isTokenConfig) {
      const bearer = req.headers.authorization?.startsWith('Bearer ')
        ? req.headers.authorization.slice(7)
        : '';
      const token = (typeof req.query.token === 'string' ? req.query.token : '')
        || (req.headers['x-widget-token'] as string)
        || (typeof (req.body as any)?.token === 'string' ? (req.body as any).token : '');
      if (!token && !bearer) return next();
      const origin = req.get('Origin') || req.get('Referer') || undefined;
      const payload = token ? verifyWidgetToken(token, origin) : null;
      // Even when verification fails here (e.g. an origin-bound token sent
      // with no Origin), still validate the claimed tenant so the route's
      // own checks can never serve demo branding or bypass an allowlist.
      // The route remains responsible for rejecting a bad signature. The
      // same blocking-only check applies to a Bearer JWT's claimed
      // tenantId: the payload is decoded WITHOUT trusting it (this guard
      // has no JWT secret) purely to fail closed for suspended/demo
      // tenants and allowlist violations — it can only block, never
      // authorize, and the route still verifies the signature.
      let claimedTenantId = payload?.tenantId;
      if (!claimedTenantId && token) {
        try {
          const decoded = JSON.parse(
            Buffer.from(token.split('.')[0], 'base64url').toString(),
          ) as WidgetTokenPayload;
          if (decoded.type === 'widget' && typeof decoded.tenantId === 'string') {
            claimedTenantId = decoded.tenantId;
          }
        } catch { /* undecodable — route returns 401 */ }
      }
      if (!claimedTenantId && bearer) {
        try {
          const decoded = JSON.parse(
            Buffer.from(bearer.split('.')[1] || '', 'base64url').toString(),
          ) as { tenantId?: unknown };
          if (typeof decoded.tenantId === 'string') claimedTenantId = decoded.tenantId;
        } catch { /* undecodable — route returns 401/400 */ }
      }
      if (!claimedTenantId) return next();
      const result = asyncDb ? await validatePublicWidgetTenantAsync(asyncDb, tenantRepo, widgetConfigRepo, claimedTenantId, req) : validatePublicWidgetTenant(tenantRepo, widgetConfigRepo, claimedTenantId, req);
      if (!result.ok) {
        // Lat2253: the token-mint mount is budget-stamped; expiry is
        // the coded busy terminal, not a generic lookup 503. Real
        // verdicts (404 suspended/demo, 403 allowlist/paused) keep
        // their exact status/code — mountBudgetExceeded is set only
        // on budget expiry, never on those paths.
        if (result.mountBudgetExceeded) return sendChatMountBusy(res);
        return res.status(result.status).json({ error: result.error, ...(result.code ? { code: result.code } : {}) });
      }
      req.tenantId = result.tenantId;
      return next();
    }

    return next();
  };
}
