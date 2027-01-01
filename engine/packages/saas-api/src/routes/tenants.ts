import { Router, Request, Response } from 'express';
import { TenantRepository, UserRepository, WidgetConfigRepository, ApiKeyRepository, generateToken, ResourceLimitError, isPrivateHostname, isAllowedUrlPort } from '@conversation-engine/saas-core';
import type { SqlDatabase, AsyncSqlDatabase } from '@conversation-engine/saas-core';
import { canonicalBusinessType, normalizeTenantCurrency } from '@conversation-engine/conversation-orchestrator';
import { purgeTenantKnowledgePipeline } from '../utils/knowledge-indexing';
import { clearTenantDeletionCaches } from '../utils/tenant-deletion-caches';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import {
  requireJsonObject, validateRequiredString, validateOptionalString,
  validationError, NAME_MAX, DESCRIPTION_MAX,
} from '../middleware/validate';
import { isSafeImageUrl, isHexColor } from '../utils/branding-validation';
import { isBoundedJsonObject } from '../utils/bounded-json';
import { normalizeWebsiteUrl as normalizeWebsite } from '../utils/website-url';
import { verifyDestructiveConfirmation, DESTRUCTIVE_CONFIRMATION_ERROR } from '../utils/reauth';
import { initialAllowedDomains, invalidateWidgetAuthCache } from '../middleware/auth';
import { unionSeedAllowedDomains } from '../services/allowed-domains-seed';
import { invalidateTenantCache } from '../middleware/tenant';
import { reauthRateLimit } from '../middleware/rate-limit';
import { sanitizeAutopilotConfig, isNewAutopilotPlant } from '../services/copilot-autopilot';
import { revokeTenantKeysInPipeline } from '../services/pipeline-key-sync';
import { collectTenantDeletionIds } from '../utils/tenant-deletion';

/**
 * settings is stored as a wholesale JSON object, but settings.branding
 * is rendered in the dashboard and its companyName reaches the public
 * widget — validate the known branding keys when present so an unsafe
 * logo URL or CSS-injection color cannot be persisted through here
 * either. Other settings keys keep their existing behaviour.
 *
 * dash0353: only a NEW/changed value is judged (the security47 rule
 * settingsUrlError below already follows). Every Settings save
 * round-trips the whole stored settings object, so judging legacy
 * stored branding (svg data-URI logo, named colour, >100-char name
 * from an older/other writer) 400'd every settings save forever —
 * chat-language/RTL change included. Public reads already drop
 * unsafe stored branding (publicImageUrl/publicHexColor), so letting
 * the unchanged value round-trip exposes nothing new; changing it to
 * another unsafe value is still rejected, and clearing stays open.
 */
function brandingSettingsError(settings: unknown, current?: unknown): string | null {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null;
  const branding = (settings as Record<string, unknown>).branding;
  if (branding === undefined) return null;
  const cur = (current && typeof current === 'object' && !Array.isArray(current)
    ? current : {}) as Record<string, unknown>;
  const curBranding = (cur.branding && typeof cur.branding === 'object' && !Array.isArray(cur.branding)
    ? cur.branding : {}) as Record<string, unknown>;
  if (!branding || typeof branding !== 'object' || Array.isArray(branding)) {
    return branding === cur.branding ? null : 'settings.branding must be an object';
  }
  const b = branding as Record<string, unknown>;
  for (const field of ['logoUrl', 'faviconUrl', 'avatarUrl'] as const) {
    const value = b[field];
    if (value !== undefined && value !== null && value !== '' && value !== curBranding[field]) {
      if (typeof value !== 'string' || value.length > 2048 || !isSafeImageUrl(value)) {
        return `settings.branding.${field} must be an http(s) image URL or inline raster image`;
      }
    }
  }
  for (const field of ['primaryColor', 'secondaryColor', 'accentColor'] as const) {
    const value = b[field];
    if (value !== undefined && value !== null && value !== '' && value !== curBranding[field]
      && !isHexColor(value)) {
      return `settings.branding.${field} must be a hex color like #3B82F6 or #38f`;
    }
  }
  if (b.companyName !== undefined && b.companyName !== null
    && b.companyName !== curBranding.companyName
    && (typeof b.companyName !== 'string' || b.companyName.length > 100)) {
    return 'settings.branding.companyName must be a string of at most 100 characters';
  }
  return null;
}

/**
 * security137: wholesale settings carried two stored URLs past every
 * guard their dedicated twins have. settings.slackWebhookUrl is the
 * lead-alert dispatch target (Settings > Notifications; the widget-
 * config twin has a save-time https/public-host guard) yet accepted
 * http://, private/loopback hosts, credentials, nonstandard ports and
 * javascript: verbatim; settings.business.website bypassed the
 * security133 website guard the top-level `website` field on this
 * same route goes through. Only a NEW/changed value is judged —
 * round-tripping a legacy stored value and clearing stay open so
 * wholesale settings saves never break (security47 rule).
 */
function settingsUrlError(settings: unknown, current: unknown): string | null {
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) return null;
  const s = settings as Record<string, unknown>;
  const cur = (current && typeof current === 'object' && !Array.isArray(current)
    ? current : {}) as Record<string, unknown>;
  const slack = s.slackWebhookUrl;
  if (slack !== undefined && slack !== null && slack !== cur.slackWebhookUrl) {
    if (typeof slack !== 'string') return 'settings.slackWebhookUrl must be a string';
    const clean = slack.trim();
    if (clean) {
      if (clean.length > 2048 || /[\s\u0000-\u001f\u007f]/.test(clean)) {
        return 'settings.slackWebhookUrl must be a valid https URL';
      }
      let url: URL;
      try { url = new URL(clean); } catch { return 'settings.slackWebhookUrl must be a valid https URL'; }
      if (url.protocol !== 'https:') return 'settings.slackWebhookUrl must be an https URL';
      if (url.username || url.password) return 'settings.slackWebhookUrl must not contain embedded credentials';
      if (process.env.ALLOW_PRIVATE_WEBHOOK_URLS !== 'true' && isPrivateHostname(url.hostname)) {
        return 'settings.slackWebhookUrl must point to a public host, not a private or local address';
      }
      if (process.env.WEBHOOK_ALLOW_NONSTANDARD_PORTS !== 'true' && !isAllowedUrlPort(url)) {
        return 'settings.slackWebhookUrl must use the standard port for its scheme (443)';
      }
    }
  }
  const business = s.business;
  if (business && typeof business === 'object' && !Array.isArray(business)) {
    const website = (business as Record<string, unknown>).website;
    const curBusiness = (cur.business && typeof cur.business === 'object' && !Array.isArray(cur.business)
      ? cur.business : {}) as Record<string, unknown>;
    if (website !== undefined && website !== null && website !== '' && website !== curBusiness.website) {
      let hasCredentials = false;
      if (typeof website === 'string') {
        try {
          const parsed = new URL(/^https?:\/\//i.test(website.trim()) ? website.trim() : `https://${website.trim()}`);
          hasCredentials = Boolean(parsed.username || parsed.password);
        } catch { /* normalizeWebsite below rejects it */ }
      }
      if (hasCredentials || !normalizeWebsite(website)) {
        return 'settings.business.website must be a valid public website URL';
      }
    }
  }
  return null;
}

const baseLogger = createLogger('saas-api:tenants');

// Tenant ids are UUIDs (agency-created) or app-generated ids like
// `tenant-1786006493162` / `tenant-demo-ecommerce` / `local-...`. A strict
// UUID check would reject every app-created workspace, but arbitrary strings
// must still be rejected (M-17 hardening).
const TENANT_ID_RE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?:tenant|local)-[a-z0-9-]{1,40})$/i;
function validateTenantId(value: unknown, field: string) {
  if (typeof value !== 'string' || !TENANT_ID_RE.test(value)) {
    return { field, message: `${field} must be a valid tenant id (UUID or tenant/local- prefixed)` };
  }
  return null;
}

// Settings read/save (GET/PUT /:id) deliberately do NOT use the strict
// shape check above (settings-async jan1, dashboard-settings audit
// class 5): seeded/demo-style workspaces carry slug-shaped ids
// (e.g. `burflow-1e3aad`) that the strict regex 400s on every Settings
// load/save while tenantGuard — which has no shape check — passes,
// surfacing as a Retry-forever load error indistinguishable from a
// server failure. The shape check added no security on these routes:
// tenantGuard already proves membership in the claimed workspace and
// the handler's DB-role gate (owner/admin in THIS tenant) authorizes
// the requested one; a non-existent id 404s exactly like a
// non-existent UUID. What remains is a bounded sanity check so
// garbage (empty, whitespace/control, path separators, unbounded
// length) still 400s before any DB read. Strict validation stays on
// DELETE /:id and GET /:id/members below.
const BOUNDED_TENANT_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
function validateBoundedTenantId(value: unknown, field: string) {
  if (typeof value !== 'string' || !BOUNDED_TENANT_ID_RE.test(value)) {
    return { field, message: `${field} must be a valid tenant id` };
  }
  return null;
}

function tenantBusiness(tenant: { settings: unknown }): { website?: string; industry?: string } {
  const settings = (tenant.settings && typeof tenant.settings === 'object' ? tenant.settings : {}) as Record<string, any>;
  const business = (settings.business && typeof settings.business === 'object' ? settings.business : {}) as Record<string, unknown>;
  return {
    website: typeof business.website === 'string' ? business.website : undefined,
    industry: typeof business.industry === 'string' ? business.industry : undefined,
  };
}

export function createTenantRoutes(tenantRepo: TenantRepository, userRepo: UserRepository, jwtSecret?: string, opts?: { knowledgeDb?: SqlDatabase | null; widgetConfigRepo?: WidgetConfigRepository; asyncDb?: AsyncSqlDatabase | null; apiKeyRepo?: ApiKeyRepository }): Router {
  const router = Router();

  // Latency hunt-2353: the PUT gate's DB-role read rides the async
  // pool when wired (lat2032/lat2232 pattern); exact sync fallback
  // otherwise. No cache: demotion bites on the next save, and a
  // pool error lands in the handler catch (500, no update applied)
  // exactly like a sync throw did — never a JWT-claimed role.
  const roleForUser = async (tenantId: string, userId: string) => opts?.asyncDb && typeof tenantRepo.roleForUserAsync === 'function'
    ? tenantRepo.roleForUserAsync(opts.asyncDb, tenantId, userId)
    : tenantRepo.roleForUser(tenantId, userId);

  // Settings-async jan1: the Settings read path (list + GET /:id) was
  // a sync-bridge holdout — guard reads already ride the async pool,
  // but the handler's tenant reads blocked on Atomics.wait in
  // production, so a Neon stall/cold-wake there 500'd the Settings
  // load. Same established pattern as roleForUser above: async twin
  // when asyncDb is wired, exact sync fallback otherwise, same row /
  // same payload, no cache.
  const findTenantById = async (id: string) => opts?.asyncDb && typeof tenantRepo.findByIdAsync === 'function'
    ? tenantRepo.findByIdAsync(opts.asyncDb, id)
    : tenantRepo.findById(id);
  const findTenantsByOwner = async (ownerId: string) => opts?.asyncDb && typeof tenantRepo.findByOwnerAsync === 'function'
    ? tenantRepo.findByOwnerAsync(opts.asyncDb, ownerId)
    : tenantRepo.findByOwner(ownerId);

  /**
   * Owner-selected industry is the explicit business type: map it to
   * the canonical vertical and write it into the widget business
   * profile marked explicit, so the brain/widget behaviour follows
   * the owner's choice and a later scan can never overwrite it.
   * (Previously industry only landed in tenant settings, which the
   * agent never reads — the scan type, if any, silently won.)
   * Industries with no canonical vertical (Other, Technology) keep
   * the industry text and clear any scan-derived type aliases.
   */
  function applyExplicitIndustry(tenantId: string, industry: unknown): void {
    if (!opts?.widgetConfigRepo || typeof industry !== 'string' || !industry.trim()) return;
    const clean = industry.trim().slice(0, 120);
    const vertical = canonicalBusinessType({ industry: clean });
    const existing = opts.widgetConfigRepo.get(tenantId)?.businessProfile || {};
    const profile: Record<string, unknown> = {
      ...existing,
      industry: clean,
      _businessTypeSource: 'explicit',
    };
    if (vertical) {
      profile.businessType = vertical;
      profile.business_type = vertical;
    } else {
      delete profile.businessType;
      delete profile.business_type;
    }
    opts.widgetConfigRepo.upsert(tenantId, { businessProfile: profile });
  }

  router.get('/', async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
      const tenants = await findTenantsByOwner(req.user.sub);
      res.json({ tenants: tenants.map(t => ({ id: t.id, name: t.name, slug: t.slug, plan: t.plan, subscriptionStatus: t.subscriptionStatus, currency: t.currency ?? null, createdAt: t.createdAt, ...tenantBusiness(t) })) });
    } catch (err: any) {
      createContextLogger(baseLogger).error({ err }, 'List tenants failed');
      res.status(500).json({ error: 'Failed to list tenants' });
    }
  });

  router.get('/:id', async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: 'Not authenticated' });

      const idErr = validateBoundedTenantId(req.params.id, 'id');
      if (idErr) return validationError(res, [idErr]);

      const tenant = await findTenantById(req.params.id);
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      // Same owner/admin DB-role gate as PUT: Settings is admin-accessible,
      // ownerId-only here meant admin/member accounts always 403'd on load
      // (dashboard settings blank, 2026-12-30).
      const dbRole = await roleForUser(tenant.id, req.user.sub);
      if (dbRole !== 'owner' && dbRole !== 'admin') return res.status(403).json({ error: 'Access denied' });
      res.json({ tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug, plan: tenant.plan, subscriptionStatus: tenant.subscriptionStatus, currency: tenant.currency ?? null, settings: tenant.settings, createdAt: tenant.createdAt, ...tenantBusiness(tenant) } });
    } catch (err: any) {
      createContextLogger(baseLogger).error({ err }, 'Get tenant failed');
      res.status(500).json({ error: 'Failed to get tenant' });
    }
  });

  router.post('/', requireJsonObject, (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: 'Not authenticated' });
      const { name, website, industry, currency } = req.body;

      const errors = [
        validateRequiredString(name, 'name', { maxLength: NAME_MAX }),
        validateOptionalString(website, 'website', { maxLength: 2048 }),
        validateOptionalString(industry, 'industry', { maxLength: 120 }),
      ].filter(Boolean);

      const normalizedWebsite = normalizeWebsite(website);
      if (website && !normalizedWebsite) {
        errors.push({ field: 'website', message: 'website must be a valid website URL' } as any);
      }
      // Tenant currency (slice A dec30): optional ISO code; absent =
      // KB detection at answer time. Invalid is a 400, never stored.
      const normalizedCurrency = currency === undefined || currency === null
        ? null : normalizeTenantCurrency(currency);
      if (currency !== undefined && currency !== null && !normalizedCurrency) {
        errors.push({ field: 'currency', message: 'currency must be a supported ISO 4217 code (e.g. AUD, EUR, GBP, USD)' } as any);
      }

      if (errors.length > 0) return validationError(res, errors as any);

      const owner = userRepo.findById(req.user.sub);
      const tenant = tenantRepo.create({
        name,
        ownerId: req.user.sub,
        website: normalizedWebsite,
        industry: typeof industry === 'string' && industry.trim() ? industry.trim() : undefined,
        // Lead alerts go to the owner until they configure another address.
        notificationEmail: owner?.email || req.user.email,
        currency: normalizedCurrency,
      });
      // Seed the widget allowlist from the workspace website before
      // any snippet is shown (onboarding Step 2 -> embed step), and
      // mark the tenant allowlistRequired so an empty list can never
      // mean embeddable-from-anywhere for a new workspace.
      if (opts?.widgetConfigRepo) {
        try {
          opts.widgetConfigRepo.upsert(tenant.id, {
            companyName: tenant.name,
            allowedDomains: initialAllowedDomains(normalizedWebsite),
            allowlistRequired: true,
            widgetPaused: false,
          });
          invalidateWidgetAuthCache(tenant.id);
        } catch { /* config seed must not fail workspace creation */ }
      }
      applyExplicitIndustry(tenant.id, industry);
      // Fresh JWT scoped to the new tenant: the caller's existing token is
      // scoped to their previous workspace, so every later onboarding call
      // (knowledge, widget config, verify) would otherwise hit the wrong
      // tenant. The frontend swaps its stored token for this one.
      const token = jwtSecret
        ? generateToken({
            sub: req.user.sub,
            email: owner?.email || req.user.email,
            name: owner?.name || req.user.name,
            tenantId: tenant.id,
            role: 'owner',
            tv: owner?.tokenVersion ?? req.user.tv ?? 0,
          }, jwtSecret)
        : undefined;
      res.status(201).json({
        tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug, plan: tenant.plan, currency: tenant.currency ?? null, ...tenantBusiness(tenant) },
        ...(token ? { token } : {}),
      });
    } catch (err: any) {
      // Owned-workspace cap (security79): an honest 400, not a 500.
      if (err instanceof ResourceLimitError) {
        return res.status(400).json({ error: err.message, code: err.code });
      }
      createContextLogger(baseLogger).error({ err }, 'Create tenant failed');
      res.status(500).json({ error: 'Failed to create tenant' });
    }
  });

  router.put('/:id', requireJsonObject, async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: 'Not authenticated' });

      const idErr = validateBoundedTenantId(req.params.id, 'id');
      if (idErr) return validationError(res, [idErr]);

      const tenant = tenantRepo.findById(req.params.id);
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      // Workspace configuration is an admin power (roles.ts: admin =
      // configuration), and Settings is admin-accessible — ownerId-only
      // here meant every admin save 403'd (2026-12-21 role P1). The DB
      // role in THIS tenant decides, so an admin of another workspace
      // still gets 403. Delete/members below stay owner-only.
      const dbRole = await roleForUser(tenant.id, req.user.sub);
      if (dbRole !== 'owner' && dbRole !== 'admin') return res.status(403).json({ error: 'Access denied' });

      const { name, settings, website, industry, currency } = req.body;
      // Pre-hijack gate (security47): settings.slackWebhookUrl is the
      // lead notifier's fallback target (Settings > Notifications), the
      // twin of the widget-config Slack target that already requires a
      // verified email. An unverified account (possibly a squatter on
      // the mailbox owner's email) must not point it at a NEW target.
      // Round-tripping the stored value, clearing it, and unrelated
      // settings saves stay open so onboarding/wholesale settings saves
      // are not blocked.
      if (settings && typeof settings === 'object' && !Array.isArray(settings)) {
        const incoming = (settings as Record<string, unknown>).slackWebhookUrl;
        const currentSettings = (tenant.settings && typeof tenant.settings === 'object'
          ? tenant.settings : {}) as Record<string, unknown>;
        const stored = typeof currentSettings.slackWebhookUrl === 'string'
          ? currentSettings.slackWebhookUrl.trim() : '';
        // Same class, autopilot slice (security48): wholesale settings
        // also carry settings.autopilot, so a squatter could plant ROI
        // recipients / an armed followup schedule here bypassing the
        // autopilot route gate. Stored config is read the way the
        // scheduler reads it (sanitize over defaults); round-tripping
        // it, disabling, and unrelated saves stay open.
        const incomingAutopilot = (settings as Record<string, unknown>).autopilot;
        const autopilotPlant = incomingAutopilot !== undefined
          && isNewAutopilotPlant(
            sanitizeAutopilotConfig(currentSettings.autopilot),
            sanitizeAutopilotConfig(incomingAutopilot),
          );
        if ((typeof incoming === 'string' && incoming.trim() !== '' && incoming.trim() !== stored)
          || autopilotPlant) {
          let verified = false;
          try { verified = Boolean(userRepo.findById(req.user.sub)?.emailVerified); } catch { verified = false; }
          if (!verified) {
            return res.status(403).json({
              error: 'Verify your email address before setting lead notification targets or autopilot report/follow-up schedules. Check your inbox for the verification link.',
              code: 'EMAIL_NOT_VERIFIED',
            });
          }
        }
      }
      const errors = [
        validateOptionalString(name, 'name', { maxLength: NAME_MAX }),
        // settings is persisted verbatim and parsed/echoed/spread-merged
        // on later reads (settings page round-trip, autopilot save):
        // bound it like onboarding businessProfile (security35) and
        // lead metadata (security36). Real producers send the whole
        // current settings (branding + business + autopilot, a few KB),
        // so 64KB/depth-6 cannot break them. Present-but-invalid
        // (incl. null, which stored the literal "null" and broke the
        // Record contract) is 400 with stored settings untouched;
        // absent leaves settings untouched.
        settings !== undefined && !isBoundedJsonObject(settings, 64 * 1024, 6)
          ? { field: 'settings', message: 'settings must be a plain object (max 64KB, no __proto__/constructor/prototype keys)' }
          : null,
        validateOptionalString(website, 'website', { maxLength: 2048 }),
        validateOptionalString(industry, 'industry', { maxLength: 120 }),
      ].filter(Boolean);

      const normalizedWebsite = normalizeWebsite(website);
      if (website && !normalizedWebsite) {
        errors.push({ field: 'website', message: 'website must be a valid website URL' } as any);
      }
      // Tenant currency: absent = untouched, null = clear back to KB
      // detection, string = supported ISO code or 400.
      const normalizedCurrency = currency === undefined || currency === null
        ? null : normalizeTenantCurrency(currency);
      if (currency !== undefined && currency !== null && !normalizedCurrency) {
        errors.push({ field: 'currency', message: 'currency must be a supported ISO 4217 code (e.g. AUD, EUR, GBP, USD)' } as any);
      }
      const brandingError = brandingSettingsError(settings, tenant.settings);
      if (brandingError) {
        errors.push({ field: 'settings.branding', message: brandingError } as any);
      }
      const settingsUrlErr = settingsUrlError(settings, tenant.settings);
      if (settingsUrlErr) {
        errors.push({ field: 'settings', message: settingsUrlErr } as any);
      }

      if (errors.length > 0) return validationError(res, errors as any);

      let nextSettings = settings;
      if (normalizedWebsite !== undefined || (typeof industry === 'string' && industry.trim())) {
        const current = (tenant.settings && typeof tenant.settings === 'object' ? tenant.settings : {}) as Record<string, any>;
        const base = (settings && typeof settings === 'object' ? settings : current) as Record<string, any>;
        nextSettings = {
          ...base,
          business: {
            ...(current.business || {}),
            ...(base.business || {}),
            ...(normalizedWebsite ? { website: normalizedWebsite } : {}),
            ...(typeof industry === 'string' && industry.trim() ? { industry: industry.trim() } : {}),
          },
        };
      }

      const updated = tenantRepo.update(tenant.id, { name, settings: nextSettings, ...(currency !== undefined ? { currency: normalizedCurrency } : {}) });
      if (!updated) return res.status(500).json({ error: 'Failed to update tenant' });
      // Onboarding saveWorkspace lands here with the website, and
      // Settings lands here on a domain change: UNION-seed its
      // domains (apex+www) before the embed step shows the snippet.
      // The old empty/app-host-only condition silently no-opped when
      // the list already held an old domain, locking the tenant out
      // of its new store origin (allowedDomains class fix). Union
      // never removes owner entries.
      let allowedDomainsSeed: ReturnType<typeof unionSeedAllowedDomains> | null = null;
      if (opts?.widgetConfigRepo && normalizedWebsite) {
        try {
          allowedDomainsSeed = unionSeedAllowedDomains(opts.widgetConfigRepo, tenant.id, normalizedWebsite);
        } catch { /* seeding is best-effort; owner editor can fix it */ }
      }
      applyExplicitIndustry(tenant.id, industry);
      if (currency !== undefined) invalidateTenantCache(tenant.id);
      res.json({
        tenant: { id: updated.id, name: updated.name, currency: updated.currency ?? null, settings: updated.settings, ...tenantBusiness(updated) },
        ...(allowedDomainsSeed ? {
          allowedDomains: allowedDomainsSeed.allowedDomains,
          websiteDomainAllowed: allowedDomainsSeed.websiteDomainAllowed,
        } : {}),
      });
    } catch (err: any) {
      createContextLogger(baseLogger).error({ err }, 'Update tenant failed');
      res.status(500).json({ error: 'Failed to update tenant' });
    }
  });

  router.delete('/:id', reauthRateLimit, async (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: 'Not authenticated' });

      const idErr = validateTenantId(req.params.id, 'id');
      if (idErr) return validationError(res, [idErr]);

      const tenant = tenantRepo.findById(req.params.id);
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      if (tenant.ownerId !== req.user.sub) return res.status(403).json({ error: 'Access denied' });
      // Irreversible wipe: re-authenticate like account deletion so a
      // stolen owner JWT alone cannot delete the workspace.
      const owner = userRepo.findById(req.user.sub);
      if (!owner || !(await verifyDestructiveConfirmation(owner, req.body))) {
        return res.status(400).json({ error: DESTRUCTIVE_CONFIRMATION_ERROR });
      }
      // security143/144: capture live keys before the cascade destroys
      // their prefixes; their synced pipeline copies authenticate
      // independently and must be revoked or they outlive the tenant.
      // Agency child workspaces cascade-delete with the parent, so
      // every purge below runs for each descendant too.
      const deletionIds = collectTenantDeletionIds(tenantRepo, [tenant.id]);
      const liveKeysByTenant = new Map(deletionIds.map((id) => [
        id, opts?.apiKeyRepo ? opts.apiKeyRepo.findByTenant(id) : [],
      ]));
      tenantRepo.delete(tenant.id);
      let purged: Record<string, number> = {};
      for (const id of deletionIds) {
        await revokeTenantKeysInPipeline(id, liveKeysByTenant.get(id) || []);
        invalidateWidgetAuthCache(id);
        invalidateTenantCache(id);
        // security97: drop every other in-process per-tenant cache
        // (knowledge corpus, widget config, chat drafts/state, ...).
        clearTenantDeletionCaches(id);
        // The knowledge pipeline (snapshots/vectors with the full text of
        // the customer's site) lives outside the tenant FK cascade.
        const result = purgeTenantKnowledgePipeline(opts?.knowledgeDb, id);
        if (id === tenant.id) purged = result;
      }
      createContextLogger(baseLogger).info({ tenantId: tenant.id, purged }, 'Workspace deleted');
      res.json({ message: 'Tenant deleted' });
    } catch (err: any) {
      createContextLogger(baseLogger).error({ err }, 'Delete tenant failed');
      res.status(500).json({ error: 'Failed to delete tenant' });
    }
  });

  router.get('/:id/members', (req: Request, res: Response) => {
    try {
      if (!req.user) return res.status(401).json({ error: 'Not authenticated' });

      const idErr = validateTenantId(req.params.id, 'id');
      if (idErr) return validationError(res, [idErr]);

      const tenant = tenantRepo.findById(req.params.id);
      if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
      if (tenant.ownerId !== req.user.sub) return res.status(403).json({ error: 'Access denied' });
      const owner = userRepo.findById(tenant.ownerId);
      res.json({ members: owner ? [{ id: owner.id, email: owner.email, name: owner.name, role: 'owner' }] : [] });
    } catch (err: any) {
      createContextLogger(baseLogger).error({ err }, 'List members failed');
      res.status(500).json({ error: 'Failed to list members' });
    }
  });

  return router;
}
