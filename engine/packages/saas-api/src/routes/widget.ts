import { Router, Request, Response } from 'express';
import { createHash } from 'crypto';
import { WidgetConfigRepository, TenantRepository, UserRepository, OnboardingProgressRepository, deriveWidgetDefaults, createPublicUrlResolver, fetchPublicUrl, isPrivateHostname, isAllowedUrlPort, isAllowedRedirectTarget, linearRemoveHtmlComments, MAX_ALLOWED_DOMAINS, normalizeDomainEntry, normalizeAllowedDomains, matchesAllowlist, domainsForWebsite, evaluateWidgetOrigin, hasCustomerDomain, originHost } from '@conversation-engine/saas-core';
import type { DnsLookupAll } from '@conversation-engine/saas-core';
import type { WidgetDerivedDefaults } from '@conversation-engine/saas-core';
import type { AsyncSqlDatabase, SqlDatabase } from '@conversation-engine/saas-core';
import { loadWidgetKnowledgeChunks, loadWidgetKnowledgeChunksAsync, registerKnowledgeCacheClearer } from '../utils/knowledge-chunks';
import { registerTenantDeletionCacheClearer } from '../utils/tenant-deletion-caches';
import { resolveHomepageTenant, resolveHomepageTenantAsync } from '../utils/homepage-tenant';
import {
  isSafeImageUrl, customCssError, publicImageUrl, publicHexColor,
  publicCappedString, sanitizePublicCss,
} from '../utils/branding-validation';
import jwt from 'jsonwebtoken';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { requireJsonObject, validateRequiredString, validationError, LABEL_MAX } from '../middleware/validate';
import { createRateLimit } from '../middleware/rate-limit';
import { raceChatMountStage, isChatMountBudgetExceeded, sendChatMountBusy } from '../middleware/chat-load';
import { authMiddleware, isDemoSeedAllowed, invalidateWidgetAuthCache, checkTokenVersionAsync, appOriginDomain, legacyAllowlistMode } from '../middleware/auth';
import { unionSeedAllowedDomains } from '../services/allowed-domains-seed';
import { DEMO_TENANT_IDS } from '../middleware/tenant';
import { getWidgetSecret, mintWidgetToken, verifyWidgetTokenPayload, WidgetTokenPayload } from '../utils/widget-token';
import { resolveCapabilityProfile, optionAllowedForCapability } from '@conversation-engine/conversation-orchestrator';

const logger = createLogger('saas-api:widget');

/**
 * Widget bootstrap flood bounds (security66). GET /config/:tenantId was
 * bounded only by the global 100/min-per-IP limiter and GET
 * /public-token by 60/min per IP+tenant, so rotating source IPs drove
 * unbounded unauthenticated requests against one tenant. Each accepted
 * config request re-reads tenant rows synchronously (branding fallback
 * + hide-branding) and re-derives starter options from the tenant's
 * knowledge chunks; each public-token request does a tenant lookup +
 * config read + token mint. Twins already carry per-tenant caps (chat
 * 100/min, visitor behavior 300/min, handoff 30/min); bootstrap runs
 * once per store page load, so each endpoint gets a generous
 * 600/min-per-tenant cap — finite, and one tenant's flood never
 * consumes another tenant's budget. Separate buckets per endpoint so a
 * page load (one token + one config) is not double-charged against a
 * single budget. In production guardPublicWidgetRoutes runs first and
 * sets req.tenantId to the resolved id, so invalid/demo/allowlist-
 * rejected requests burn no budget and slug/id spellings share one
 * bucket; the param/query fallback only applies to direct mounts.
 */
export const WIDGET_BOOTSTRAP_TENANT_MAX_PER_MIN = 600;
function widgetBootstrapTenantKey(scope: string) {
  return (req: Request): string => {
    const raw =
      req.tenantId ||
      (typeof req.params?.tenantId === 'string' ? req.params.tenantId : '') ||
      (typeof req.query?.tenantId === 'string' ? req.query.tenantId : '') ||
      'unknown';
    // Bound the retained key: an attacker-controlled tenant segment can
    // be arbitrarily long (security7 class).
    const bounded = raw.length <= 64
      ? raw
      : `h:${createHash('sha256').update(raw).digest('hex')}`;
    return `${scope}:${bounded}`;
  };
}
export const widgetConfigTenantLimiter = createRateLimit({
  windowMs: 60_000,
  max: WIDGET_BOOTSTRAP_TENANT_MAX_PER_MIN,
  keyFn: widgetBootstrapTenantKey('widget-config-tenant'),
  message: 'Too many widget config requests. Please wait a moment.',
});
export const widgetPublicTokenTenantLimiter = createRateLimit({
  windowMs: 60_000,
  max: WIDGET_BOOTSTRAP_TENANT_MAX_PER_MIN,
  keyFn: widgetBootstrapTenantKey('widget-public-token-tenant'),
  message: 'Too many widget token requests. Please wait a moment.',
});

/**
 * Token-authed widget read flood bound (security67). GET /config,
 * GET /context, GET /snippet and POST /verify were bounded only by the
 * global per-IP limiter, but a widget token is publicly mintable by
 * anyone from the slug in the embed snippet, so rotating source IPs
 * drove unbounded requests against one tenant. Accepted /config does
 * the same synchronous tenant re-reads + knowledge-chunk derivation
 * security66 capped on the /config/:tenantId twin; the other three
 * each do synchronous tenant lookups. One shared 600/min-per-tenant
 * bucket across all four (the widget calls /config once per page
 * load), so switching endpoints does not reset the budget. Consumed
 * inside each handler only AFTER the widget token / dashboard JWT
 * authenticates: a pre-auth limiter keyed on the claimed tenant would
 * let forged tokens burn a victim tenant's budget.
 */
export const WIDGET_TOKEN_TENANT_MAX_PER_MIN = 600;
const widgetTokenTenantLimiter = createRateLimit({
  windowMs: 60_000,
  max: WIDGET_TOKEN_TENANT_MAX_PER_MIN,
  keyFn: (req: Request) => {
    const raw = (req as any).widgetBudgetTenantId || 'unknown';
    const bounded = raw.length <= 64
      ? raw
      : `h:${createHash('sha256').update(raw).digest('hex')}`;
    return `widget-token-tenant:${bounded}`;
  },
  message: 'Too many widget requests. Please wait a moment.',
});
/** Returns false when the tenant budget is exhausted (429 already sent). */
function consumeWidgetTokenTenantBudget(req: Request, res: Response, tenantId: string): boolean {
  (req as any).widgetBudgetTenantId = tenantId;
  let allowed = false;
  widgetTokenTenantLimiter(req, res, () => { allowed = true; });
  return allowed;
}

/**
 * Homepage-tenant flood bound (security69). GET /homepage-tenant was
 * the last unauthenticated bootstrap endpoint bounded only by the
 * global per-IP limiter — guardPublicWidgetRoutes passes it straight
 * through — so rotating source IPs drove unbounded requests, each
 * re-resolving the env-configured tenant with synchronous tenantRepo
 * lookups. The homepage tenant is one env-fixed workspace, so the
 * ceiling is a single constant bucket (no attacker-controlled key
 * material) at the same generous bootstrap size as the security66
 * twins: 600/min, one call per homepage page load. Rejected requests
 * run zero tenant lookups.
 */
export const HOMEPAGE_TENANT_MAX_PER_MIN = 600;
export const homepageTenantLimiter = createRateLimit({
  windowMs: 60_000,
  max: HOMEPAGE_TENANT_MAX_PER_MIN,
  keyFn: () => 'homepage-tenant',
  message: 'Too many homepage tenant requests. Please wait a moment.',
});


const HEX_COLOR_RE = /^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const THEMES = ['light', 'dark', 'auto'] as const;
const POSITIONS = ['bottom-right', 'bottom-left', 'right', 'left'] as const;
const NOTIFY_THRESHOLDS = ['all', 'sales_qualified_only'] as const;
// Widget UI locales (engine/packages/widget i18n LOCALES). Settings offers
// only these; anything else stored by older/other writers is ignored so a
// dead language choice can never reach visitors as a broken locale.
const WIDGET_LOCALES = new Set([
  'bg', 'hr', 'cs', 'da', 'nl', 'en', 'et', 'fi', 'fr', 'de',
  'el', 'hu', 'ga', 'it', 'lv', 'lt', 'mt', 'pl', 'pt', 'ro',
  'sk', 'sl', 'es', 'sv', 'ar', 'ur',
]);

const MAX_STR_LEN = 5000;
const MAX_STARTER_OPTIONS = 10;

interface SanitizedBranding {
  ok: true;
  data: Record<string, unknown>;
}

interface SanitizeError {
  ok: false;
  error: string;
}

type SanitizeResult = SanitizedBranding | SanitizeError;

function sanitizeString(value: unknown, field: string, maxLen: number): SanitizeError | string {
  if (typeof value !== 'string') return { ok: false, error: `${field} must be a string` };
  const trimmed = value.trim();
  if (trimmed.length > maxLen) return { ok: false, error: `${field} must be at most ${maxLen} characters` };
  return trimmed;
}


/**
 * Save-time check for tenant webhook URLs: https, parseable, no embedded
 * credentials, and not a private/loopback/link-local literal host. DNS
 * answers and redirect hops are re-validated at delivery time by
 * postWebhookJson (services/safe-webhook.ts).
 */
function webhookUrlError(field: string, clean: string): string | null {
  if (!clean) return null;
  let url: URL;
  try { url = new URL(clean); } catch { return `${field} must be a valid https URL`; }
  if (url.protocol !== 'https:') return `${field} must be an https URL`;
  if (url.username || url.password) return `${field} must not contain embedded credentials`;
  if (process.env.ALLOW_PRIVATE_WEBHOOK_URLS !== 'true' && isPrivateHostname(url.hostname)) {
    return `${field} must point to a public host, not a private or local address`;
  }
  if (process.env.WEBHOOK_ALLOW_NONSTANDARD_PORTS !== 'true' && !isAllowedUrlPort(url)) {
    return `${field} must use the standard port for its scheme (443)`;
  }
  return null;
}

export function sanitizeWidgetConfig(body: unknown): SanitizeResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Request body must be a JSON object' };
  }
  const raw = body as Record<string, unknown>;
  const data: Record<string, unknown> = {};
  const KNOWN_KEYS = new Set([
    'primaryColor', 'accentColor', 'theme', 'themeMode', 'position', 'widgetPosition',
    'greeting', 'greetingText', 'avatarUrl', 'logoUrl', 'companyName',
    'launcherText', 'starterOptions', 'allowedDomains', 'widgetPaused', 'autoOpen',
    'autoOpenDelay', 'customCss', 'notificationEmail', 'slackWebhookUrl',
    'customWebhookUrl', 'alertEmails',
    'notifyThreshold', 'businessProfile', 'suggestedActions',
    'customPrimaryColor', 'customHeaderBg', 'autoDetectTheme', 'locale',
  ]);
  for (const key of Object.keys(raw)) {
    if (!KNOWN_KEYS.has(key)) return { ok: false, error: `Unknown field: ${key}` };
  }

  if (raw.primaryColor !== undefined) {
    if (typeof raw.primaryColor !== 'string' || !HEX_COLOR_RE.test(raw.primaryColor.trim())) {
      return { ok: false, error: 'primaryColor must be a hex color like #3B82F6 or #38f' };
    }
    data.primaryColor = raw.primaryColor.trim().toLowerCase();
  }

  if (raw.accentColor !== undefined) {
    if (typeof raw.accentColor !== 'string' || !HEX_COLOR_RE.test(raw.accentColor.trim())) {
      return { ok: false, error: 'accentColor must be a hex color like #3B82F6 or #38f' };
    }
    data.accentColor = raw.accentColor.trim().toLowerCase();
  }

  // Dashboard branding overrides. An empty string clears the override in
  // the settings UI, so accept it as "unset" instead of failing the save.
  for (const field of ['customPrimaryColor', 'customHeaderBg'] as const) {
    const value = raw[field];
    if (value !== undefined) {
      if (typeof value !== 'string' || (value.trim() && !HEX_COLOR_RE.test(value.trim()))) {
        return { ok: false, error: `${field} must be a hex color like #3B82F6 or #38f` };
      }
      // null (not undefined) so the repository actually clears the column.
      data[field] = value.trim() ? value.trim().toLowerCase() : null;
    }
  }

  if (raw.autoDetectTheme !== undefined) {
    if (typeof raw.autoDetectTheme !== 'boolean') {
      return { ok: false, error: 'autoDetectTheme must be a boolean' };
    }
    data.autoDetectTheme = raw.autoDetectTheme;
  }

  const theme = raw.themeMode !== undefined ? raw.themeMode : raw.theme;
  if (theme !== undefined) {
    if (typeof theme !== 'string' || !(THEMES as readonly string[]).includes(theme)) {
      return { ok: false, error: 'theme must be one of: light, dark, auto' };
    }
    data.theme = theme;
  }

  const position = raw.widgetPosition !== undefined ? raw.widgetPosition : raw.position;
  if (position !== undefined) {
    if (typeof position !== 'string' || !(POSITIONS as readonly string[]).includes(position)) {
      return { ok: false, error: 'position must be one of: bottom-right, bottom-left, right, left' };
    }
    data.position = position === 'right' ? 'bottom-right' : position === 'left' ? 'bottom-left' : position;
  }

  const greeting = raw.greetingText !== undefined ? raw.greetingText : raw.greeting;
  if (greeting !== undefined) {
    const clean = sanitizeString(greeting, 'greeting', 500);
    if (typeof clean !== 'string') return clean;
    data.greeting = clean;
  }

  for (const field of ['avatarUrl', 'logoUrl'] as const) {
    if (raw[field] !== undefined) {
      const clean = sanitizeString(raw[field], field, 2048);
      if (typeof clean !== 'string') return clean;
      // Served to unauthenticated visitors and rendered in the dashboard:
      // javascript:/data:text/html URLs must never be stored.
      if (clean && !isSafeImageUrl(clean)) {
        return { ok: false, error: `${field} must be an http(s) image URL or inline raster image` };
      }
      data[field] = clean || undefined;
    }
  }

  if (raw.companyName !== undefined) {
    const clean = sanitizeString(raw.companyName, 'companyName', 100);
    if (typeof clean !== 'string') return clean;
    data.companyName = clean;
  }

  if (raw.launcherText !== undefined) {
    const clean = sanitizeString(raw.launcherText, 'launcherText', 100);
    if (typeof clean !== 'string') return clean;
    data.launcherText = clean;
  }

  if (raw.customCss !== undefined) {
    const clean = sanitizeString(raw.customCss, 'customCss', MAX_STR_LEN);
    if (typeof clean !== 'string') return clean;
    const cssError = customCssError('customCss', clean);
    if (cssError) return { ok: false, error: cssError };
    data.customCss = clean || undefined;
  }

  if (raw.starterOptions !== undefined) {
    if (!Array.isArray(raw.starterOptions) || raw.starterOptions.length > MAX_STARTER_OPTIONS) {
      return { ok: false, error: `starterOptions must be an array of at most ${MAX_STARTER_OPTIONS} strings` };
    }
    const options: string[] = [];
    for (const item of raw.starterOptions) {
      if (typeof item !== 'string') return { ok: false, error: 'starterOptions must contain only strings' };
      const clean = item.trim();
      if (clean.length > 200) return { ok: false, error: 'starterOptions items must be at most 200 characters' };
      if (clean && !options.includes(clean)) options.push(clean);
    }
    data.starterOptions = options;
  }

  if (raw.suggestedActions !== undefined) {
    if (!Array.isArray(raw.suggestedActions) || raw.suggestedActions.length > MAX_STARTER_OPTIONS) {
      return { ok: false, error: `suggestedActions must be an array of at most ${MAX_STARTER_OPTIONS} buttons` };
    }
    const buttons: Array<Record<string, unknown>> = [];
    for (const item of raw.suggestedActions) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return { ok: false, error: 'suggestedActions items must be button objects' };
      }
      const btn = item as Record<string, unknown>;
      if (typeof btn.label !== 'string' || btn.label.trim().length === 0 || btn.label.trim().length > 60) {
        return { ok: false, error: 'suggestedActions items must have a label of 1-60 characters' };
      }
      // Every field is served back to unauthenticated widget visitors, so
      // cap each one: previously id/action/payload/variant/category/icon
      // were stored at arbitrary length (up to the 10MB body limit) and
      // replayed on every public config fetch. Action is an allowlist —
      // the widget only implements these; anything else fell through to
      // send_text in the client anyway.
      const ACTIONS = ['send_text', 'select_choice', 'navigate', 'open_modal'];
      if (btn.action !== undefined && (typeof btn.action !== 'string' || !ACTIONS.includes(btn.action))) {
        return { ok: false, error: `suggestedActions action must be one of: ${ACTIONS.join(', ')}` };
      }
      for (const field of ['id', 'payload', 'variant', 'category', 'icon'] as const) {
        const cap = field === 'payload' ? 500 : 64;
        if (btn[field] !== undefined && (typeof btn[field] !== 'string' || (btn[field] as string).length > cap)) {
          return { ok: false, error: `suggestedActions ${field} must be a string of at most ${cap} characters` };
        }
      }
      const clean: Record<string, unknown> = {
        id: typeof btn.id === 'string' && btn.id ? btn.id : `suggest-${buttons.length}`,
        label: btn.label.trim(),
        action: typeof btn.action === 'string' ? btn.action : 'send_text',
        payload: typeof btn.payload === 'string' && btn.payload ? btn.payload : btn.label.trim(),
      };
      if (typeof btn.variant === 'string') clean.variant = btn.variant;
      if (typeof btn.category === 'string') clean.category = btn.category;
      if (typeof btn.icon === 'string') clean.icon = btn.icon;
      buttons.push(clean);
    }
    data.suggestedActions = buttons;
  }

  if (raw.allowedDomains !== undefined) {
    if (!Array.isArray(raw.allowedDomains) || raw.allowedDomains.length > MAX_ALLOWED_DOMAINS) {
      return { ok: false, error: `allowedDomains must be an array of at most ${MAX_ALLOWED_DOMAINS} strings` };
    }
    const domains: string[] = [];
    for (const item of raw.allowedDomains) {
      if (typeof item !== 'string') return { ok: false, error: 'allowedDomains must contain only strings' };
      if (!item.trim()) continue;
      // One canonical form at write time (saas-core
      // widget/allowed-domains.ts): scheme/path/port/trailing-dot
      // stripped, IDN punycoded, wildcard-with-port and query/
      // userinfo shapes rejected instead of stored unmatchable.
      const clean = normalizeDomainEntry(item);
      if (!clean) {
        return { ok: false, error: `allowedDomains contains an invalid domain: ${item.trim().slice(0, 100)}` };
      }
      if (!domains.includes(clean)) domains.push(clean);
    }
    data.allowedDomains = domains;
  }

  // Owner kill-switch. allowlistRequired is deliberately not accepted
  // here: it is set at tenant creation (or by the operator backfill),
  // so an owner cannot silently reopen the widget to every origin by
  // clearing the flag — clearing the domain list on a required tenant
  // fail-closes instead, and the dashboard banner says so.
  if (raw.widgetPaused !== undefined) {
    if (typeof raw.widgetPaused !== 'boolean') return { ok: false, error: 'widgetPaused must be a boolean' };
    data.widgetPaused = raw.widgetPaused;
  }

  if (raw.autoOpen !== undefined) {
    if (typeof raw.autoOpen !== 'boolean') return { ok: false, error: 'autoOpen must be a boolean' };
    data.autoOpen = raw.autoOpen;
  }

  if (raw.autoOpenDelay !== undefined) {
    if (typeof raw.autoOpenDelay !== 'number' || !Number.isFinite(raw.autoOpenDelay) || raw.autoOpenDelay < 0 || raw.autoOpenDelay > 60) {
      return { ok: false, error: 'autoOpenDelay must be a number between 0 and 60' };
    }
    data.autoOpenDelay = raw.autoOpenDelay;
  }

  if (raw.notificationEmail !== undefined) {
    if (typeof raw.notificationEmail !== 'string' || (raw.notificationEmail.trim() && !EMAIL_RE.test(raw.notificationEmail.trim()))) {
      return { ok: false, error: 'notificationEmail must be a valid email address' };
    }
    data.notificationEmail = raw.notificationEmail.trim() || undefined;
  }

  if (raw.slackWebhookUrl !== undefined) {
    const clean = sanitizeString(raw.slackWebhookUrl, 'slackWebhookUrl', 2048);
    if (typeof clean !== 'string') return clean;
    const slackWebhookUrlError = webhookUrlError('slackWebhookUrl', clean);
    if (slackWebhookUrlError) return { ok: false, error: slackWebhookUrlError };
    data.slackWebhookUrl = clean || undefined;
  }

  if (raw.customWebhookUrl !== undefined) {
    const clean = sanitizeString(raw.customWebhookUrl, 'customWebhookUrl', 2048);
    if (typeof clean !== 'string') return clean;
    const customWebhookUrlError = webhookUrlError('customWebhookUrl', clean);
    if (customWebhookUrlError) return { ok: false, error: customWebhookUrlError };
    data.customWebhookUrl = clean || undefined;
  }

  if (raw.alertEmails !== undefined) {
    if (typeof raw.alertEmails !== 'string') return { ok: false, error: 'alertEmails must be a string' };
    const emails = raw.alertEmails
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    if (emails.length === 0) return { ok: false, error: 'alertEmails must contain at least one email address' };
    if (emails.length > 20) return { ok: false, error: 'alertEmails can contain at most 20 email addresses' };
    for (const email of emails) {
      if (!EMAIL_RE.test(email)) return { ok: false, error: `alertEmails contains an invalid email: ${email}` };
    }
    data.alertEmails = emails.join(', ');
  }

  if (raw.notifyThreshold !== undefined) {
    if (typeof raw.notifyThreshold !== 'string' || !(NOTIFY_THRESHOLDS as readonly string[]).includes(raw.notifyThreshold)) {
      return { ok: false, error: 'notifyThreshold must be one of: all, sales_qualified_only' };
    }
    data.notifyThreshold = raw.notifyThreshold;
  }

  if (raw.businessProfile !== undefined) {
    if (!raw.businessProfile || typeof raw.businessProfile !== 'object' || Array.isArray(raw.businessProfile)) {
      return { ok: false, error: 'businessProfile must be an object' };
    }
    // Whitelist allowed fields — block systemPromptHint and other internal fields
    // that could enable prompt injection if set by users.
    const ALLOWED_BUSINESS_PROFILE_KEYS = new Set([
      'business_type', 'businessType', 'company_name', 'companyName',
      'description', 'domain', 'locale', 'ctaTexts',
      'industry', 'products', 'services', 'pricing',
      'hours', 'location', 'phone', 'email',
    ]);
    const sanitized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(raw.businessProfile as Record<string, unknown>)) {
      if (ALLOWED_BUSINESS_PROFILE_KEYS.has(key) && typeof value === 'string') {
        sanitized[key] = value.slice(0, 500);
      }
    }
    data.businessProfile = sanitized;
  }

  // Chat language / RTL selector (2026-12-30): locale was stored and
  // served publicly but rejected here as an unknown field, so no
  // dashboard selector could ever persist Arabic/Urdu. Only locales
  // the widget UI ships; 'auto'/empty clears to visitor language
  // (null so the repository actually clears the column).
  if (raw.locale !== undefined) {
    if (typeof raw.locale !== 'string') {
      return { ok: false, error: 'locale must be a string' };
    }
    const clean = raw.locale.trim().toLowerCase();
    if (!clean || clean === 'auto') data.locale = null;
    else if (WIDGET_LOCALES.has(clean)) data.locale = clean;
    else return { ok: false, error: `locale must be one of: auto, ${[...WIDGET_LOCALES].join(', ')}` };
  }

  for (const key of Object.keys(data)) {
    if (data[key] === undefined) delete data[key];
  }

  return { ok: true, data };
}

/**
 * Merge an owner-submitted (already sanitized) businessProfile over the
 * stored one instead of replacing it. The stored profile carries
 * scan-derived fields the owner payload never contains
 * (_businessTypeSource, systemPromptHint, description, ctaTexts);
 * replacing the JSON wholesale on every onboarding/dashboard save wiped
 * the scan's vertical type and prompt hint, leaving a generic widget.
 * Incoming keys win per-key; untouched stored keys survive. When the
 * owner actually changes the type/industry, mark it explicit so a
 * rescan never overwrites the owner's choice; re-sending the same
 * scan-derived type (dashboard round-trip) keeps its scan source.
 */
export function mergeBusinessProfile(
  existing: unknown,
  incoming: Record<string, unknown>,
): Record<string, unknown> {
  const base = (existing && typeof existing === 'object' && !Array.isArray(existing))
    ? existing as Record<string, unknown> : {};
  const merged: Record<string, unknown> = { ...base, ...incoming };
  const typeOf = (p: Record<string, unknown>) =>
    [p.business_type, p.businessType, p.industry]
      .find((v) => typeof v === 'string' && v.trim()) as string | undefined;
  const incomingType = typeOf(incoming);
  // `industry` is only ever written by owner paths (scan writes
  // business_type), so its presence is an owner declaration even when
  // it names the same vertical the scan found. A bare business_type
  // round-trip from the dashboard keeps the scan source.
  const ownerDeclaredIndustry = typeof incoming.industry === 'string' && incoming.industry.trim();
  if (ownerDeclaredIndustry
    || (incomingType && incomingType.trim().toLowerCase() !== (typeOf(base) || '').trim().toLowerCase())) {
    merged._businessTypeSource = 'explicit';
  }
  return merged;
}

/**
 * Public widget config whitelist. The widget token is minted for any
 * visitor of the tenant's site, so anything returned alongside it is
 * effectively public. Only display fields may leave the server here —
 * never notification/alert emails, Slack or custom webhook URLs, the
 * domain allowlist, or internal business-profile keys. Returning the
 * raw stored config from POST /verify leaked exactly those fields to
 * anyone holding the public tenant slug.
 */
const PUBLIC_BUSINESS_PROFILE_KEYS = [
  'business_type', 'businessType', 'company_name', 'companyName',
  'description', 'domain', 'locale', 'ctaTexts',
  'industry', 'products', 'services', 'pricing', 'hours', 'location',
] as const;

export function publicBusinessProfile(profile: unknown): Record<string, unknown> {
  if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return {};
  const raw = profile as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of PUBLIC_BUSINESS_PROFILE_KEYS) {
    if (typeof raw[key] === 'string') out[key] = (raw[key] as string).slice(0, 500);
    else if (Array.isArray(raw[key]) && (raw[key] as unknown[]).every(v => typeof v === 'string')) {
      out[key] = (raw[key] as string[]).slice(0, 20).map((v) => v.slice(0, 500));
    }
  }
  return out;
}

/**
 * Read-time caps for public config arrays. Write-time sanitize caps the
 * dashboard path, but other writers (scanner, onboarding, seed scripts)
 * upsert config directly — a bloated stored array must not be replayed
 * to every unauthenticated visitor on every config poll.
 */
export function publicStarterOptions(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((v): v is string => typeof v === 'string')
    .slice(0, MAX_STARTER_OPTIONS)
    .map((v) => v.slice(0, 200));
}

export function publicSuggestedActions(value: unknown): Array<Record<string, unknown>> {
  if (!Array.isArray(value)) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const item of value.slice(0, MAX_STARTER_OPTIONS)) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const btn = item as Record<string, unknown>;
    if (typeof btn.label !== 'string' || !btn.label.trim()) continue;
    const clean: Record<string, unknown> = { label: btn.label.slice(0, 60) };
    for (const field of ['id', 'action', 'variant', 'category', 'icon'] as const) {
      if (typeof btn[field] === 'string') clean[field] = (btn[field] as string).slice(0, 64);
    }
    if (typeof btn.payload === 'string') clean.payload = btn.payload.slice(0, 500);
    out.push(clean);
  }
  return out;
}

/**
 * Canonical public surface: one resolved business type in BOTH
 * aliases, and starter/action labels filtered to that vertical.
 * Stored config can carry conflicting aliases (business_type
 * ecommerce, businessType salon) and stale starters from an earlier
 * classification ("Book an appointment" on a pet store); serving
 * them raw made the widget flip vertical against the brain. The
 * brain's resolver (profile + knowledge) decides here too.
 */
export function canonicalWidgetSurface(
  config: any,
  knowledgeText = '',
  fallbackStarters?: string[],
  fallbackActions?: Array<Record<string, unknown>>,
): {
  businessProfile: Record<string, unknown>;
  starterOptions: string[];
  suggestedActions: Array<Record<string, unknown>>;
} {
  const rawProfile = (config?.businessProfile && typeof config.businessProfile === 'object'
    && !Array.isArray(config.businessProfile)) ? config.businessProfile : {};
  const capability = resolveCapabilityProfile(rawProfile, knowledgeText);
  const businessProfile = publicBusinessProfile(rawProfile);
  if (capability.vertical !== 'generic') {
    businessProfile.businessType = capability.vertical;
    businessProfile.business_type = capability.vertical;
  }
  const storedStarters = publicStarterOptions(
    config?.starterOptions?.length ? config.starterOptions : fallbackStarters,
  );
  let starterOptions = storedStarters
    .filter((label) => optionAllowedForCapability(capability, label));
  if (storedStarters.length > 0 && starterOptions.length < 2) {
    starterOptions = [...starterOptions,
      ...capability.starters.filter((s) => !starterOptions.includes(s))].slice(0, 4);
  }
  const suggestedActions = publicSuggestedActions(
    config?.suggestedActions?.length ? config.suggestedActions : fallbackActions,
  ).filter((action) => optionAllowedForCapability(
    capability, `${action.label || ''} ${action.payload || ''}`));
  return { businessProfile, starterOptions, suggestedActions };
}

/**
 * Origin-vs-allowlist with one semantics everywhere (canonical
 * saas-core matcher): a plain entry matches that exact host only;
 * "*.example.com" matches subdomains (not the apex). Empty list
 * reads allow-all here — the required/legacy decision belongs to
 * widgetOriginGate / evaluateWidgetOrigin, not this matcher.
 */
export function originAllowedForDomains(origin: string, allowedDomains: unknown): boolean {
  if (!Array.isArray(allowedDomains) || allowedDomains.length === 0) return true;
  return matchesAllowlist(originHost(origin), allowedDomains);
}

/**
 * Full public-widget gate for one stored config. Delegates to the
 * canonical evaluateWidgetOrigin so this route gate can never
 * diverge from the auth guard again (legacy-deny mode, trailing-dot
 * origins, corrupt-config 503, implicit operator app host).
 */
export function widgetOriginGate(
  origin: string,
  config: { allowedDomains?: unknown; allowlistRequired?: unknown; widgetPaused?: unknown; allowedDomainsInvalid?: unknown } | null | undefined,
): { ok: true } | { ok: false; status: number; error: string; code: string } {
  const verdict = evaluateWidgetOrigin(config, origin, {
    legacyDeny: legacyAllowlistMode() === 'deny',
    appHost: appOriginDomain(),
  });
  return verdict.ok ? { ok: true } : verdict;
}

/**
 * White-label footer gate. Advanced (legacy: enterprise) sells
 * "remove all BurFlow branding", and the stored flag lives on
 * whiteLabelBranding.hideBranding (agency branding route). Both must
 * hold: the tenant opted in AND is on the white-label tier — or is an
 * agency client workspace whose parent agency is. Any admin can set
 * the stored flag via the branding route, so the plan check here is
 * what stops a Free/Starter/Pro tenant hiding attribution for free.
 * Always returns a boolean: the widget merges config polls and drops
 * null/undefined keys, so omitting the field could never un-hide.
 */
export function resolveHideBranding(tenant: any, parentTenant?: any): boolean {
  if (!tenant || tenant.whiteLabelBranding?.hideBranding !== true) return false;
  const whiteLabelPlan = (plan: unknown) => plan === 'advanced' || plan === 'enterprise';
  return whiteLabelPlan(tenant.plan) || whiteLabelPlan(parentTenant?.plan);
}

/**
 * Settings-page branding (tenant settings.branding + legacy flat keys) and
 * chat language, read as fallbacks for the public widget config. The
 * Settings Branding tab saves to tenant settings, a different store from
 * widget_configs — without this reader its logo/primary/secondary colours
 * were saved and never shown anywhere (dead controls). Widget-dashboard
 * values always win over these fallbacks. Values are raw here; every
 * consumer sanitizes at the public boundary (publicHexColor etc.).
 */
export interface TenantBrandingFallback {
  logoUrl?: unknown;
  primaryColor?: unknown;
  secondaryColor?: unknown;
  language?: unknown;
}

export function brandingFallbackFromTenant(tenant: any): TenantBrandingFallback {
  const settings = tenant?.settings && typeof tenant.settings === 'object' ? tenant.settings : {};
  const branding = settings.branding && typeof settings.branding === 'object' ? settings.branding : {};
  return {
    logoUrl: branding.logoUrl || settings.logoUrl,
    primaryColor: branding.primaryColor || settings.primaryColor,
    secondaryColor: branding.secondaryColor || settings.secondaryColor,
    language: settings.language,
  };
}

/**
 * Public locale: an explicit widget-config locale wins; otherwise the
 * owner's Settings chat language. 'en' is the stored default from every
 * Workspace save, so it means "auto" (visitor language, English fallback
 * in the widget) — forcing it here would kill visitor-language UI for
 * every tenant who ever saved their business name.
 */
export function resolvePublicLocale(config: any, branding?: TenantBrandingFallback): string | undefined {
  const configured = publicCappedString(config?.locale, 35)?.trim().toLowerCase();
  if (configured && WIDGET_LOCALES.has(configured)) return configured;
  const language = typeof branding?.language === 'string' ? branding.language.trim().toLowerCase() : '';
  return language && language !== 'en' && WIDGET_LOCALES.has(language) ? language : undefined;
}

/**
 * Effective widget colours, one place for every public config surface.
 * Precedence: owner custom colour > owner primary colour (widget
 * dashboard, then Settings branding) > scanner-detected colour, but only
 * when autoDetectTheme is on (the dashboard toggle; unset = on, matching
 * the UI and the column default) > BurFlow default. Turning auto-detect
 * off must actually stop detected colours applying — previously the flag
 * was saved and ignored here.
 * `ownerPrimaryColor` is exposed separately so the widget can let the
 * owner's dashboard colour beat a legacy snippet data-primary-color,
 * while the embed colour still serves as fallback when the owner never
 * set one (effectivePrimary alone cannot express that: it always has a
 * value, including the factory default).
 */
export function resolveEffectiveWidgetColors(
  config: any,
  branding?: TenantBrandingFallback,
): { effectivePrimary: string; effectiveHeaderBg: string; ownerPrimaryColor: string | undefined } {
  const autoDetect = config?.autoDetectTheme !== false;
  const ownerPrimaryColor = publicHexColor(config?.customPrimaryColor)
    || publicHexColor(config?.primaryColor)
    || publicHexColor(branding?.primaryColor);
  const effectivePrimary = ownerPrimaryColor
    || (autoDetect ? publicHexColor(config?.detectedPrimaryColor) : undefined)
    || '#006248';
  const effectiveHeaderBg = publicHexColor(config?.customHeaderBg)
    || (autoDetect ? publicHexColor(config?.detectedHeaderBg) : undefined)
    || effectivePrimary;
  return { effectivePrimary, effectiveHeaderBg, ownerPrimaryColor };
}

// security153: one read-time shape for auto-open on every public
// surface. publicWidgetConfig (POST /verify) already refused a
// non-boolean autoOpen and clamped the delay, but GET /config and
// GET /config/:tenantId replayed both raw — a bloated legacy/other-
// writer value reached every unauthenticated visitor.
export function publicAutoOpen(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined;
}
export function publicAutoOpenDelay(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(60, Math.max(0, value)) : undefined;
}

export function publicWidgetConfig(
  config: any,
  hideBranding = false,
  branding?: TenantBrandingFallback,
): Record<string, unknown> | null {
  if (!config || typeof config !== 'object') return null;
  // Read-time sanitization, not just write-time: other writers (scanner,
  // onboarding, seeds, legacy rows) upsert config directly, so a stored
  // javascript: logo or CSS-injection color must not reach visitors.
  const { effectivePrimary, effectiveHeaderBg, ownerPrimaryColor } =
    resolveEffectiveWidgetColors(config, branding);
  return {
    theme: (THEMES as readonly string[]).includes(config.theme) ? config.theme : undefined,
    position: (POSITIONS as readonly string[]).includes(config.position) ? config.position : undefined,
    primaryColor: publicHexColor(config.primaryColor),
    ownerPrimaryColor,
    accentColor: publicHexColor(config.accentColor) || publicHexColor(branding?.secondaryColor),
    logoUrl: publicImageUrl(config.logoUrl) || publicImageUrl(branding?.logoUrl),
    avatarUrl: publicImageUrl(config.avatarUrl),
    companyName: publicCappedString(config.companyName, 100),
    greeting: publicCappedString(config.greeting, 500),
    launcherText: publicCappedString(config.launcherText, 100),
    ...canonicalWidgetSurface(config),
    customCss: sanitizePublicCss(config.customCss, MAX_STR_LEN),
    autoOpen: publicAutoOpen(config.autoOpen),
    autoOpenDelay: publicAutoOpenDelay(config.autoOpenDelay),
    locale: resolvePublicLocale(config, branding),
    effectivePrimary,
    effectiveHeaderBg,
    detectedPrimaryColor: publicHexColor(config.detectedPrimaryColor),
    detectedHeaderBg: publicHexColor(config.detectedHeaderBg),
    customPrimaryColor: publicHexColor(config.customPrimaryColor),
    customHeaderBg: publicHexColor(config.customHeaderBg),
    autoDetectTheme: typeof config.autoDetectTheme === 'boolean' ? config.autoDetectTheme : undefined,
    hideBranding: hideBranding === true,
  };
}

export interface WidgetRouteDbs {
  /** Primary SaaS db — holds kb_chunks (PostgreSQL in production). */
  primaryDb?: SqlDatabase;
  /** Dedicated SQLite knowledge-pipeline db — holds knowledge_snapshots. */
  knowledgeDb?: SqlDatabase;
  /**
   * Async pool seam (stage 1, flag-gated at construction). When present,
   * the read-only GET /config paths fetch the config + tenant rows
   * through the pool instead of blocking on the sync bridge. Absent/null
   * keeps the exact previous sync behaviour. Writes never use it.
   */
  asyncDb?: AsyncSqlDatabase | null;
}

export interface WidgetRouteDeps {
  /** Resolver seam (ops 1153, mirrors scanner/crawler dnsLookupImpl):
   *  tests inject a fast resolver instead of real DNS for reserved-TLD
   *  hosts. Answers are still SSRF-checked; production leaves unset. */
  dnsLookupImpl?: DnsLookupAll;
}

export function createWidgetRoutes(
  widgetConfigRepo: WidgetConfigRepository,
  jwtSecret?: string,
  tenantRepo?: TenantRepository,
  dbs?: WidgetRouteDbs | SqlDatabase,
  userRepo?: UserRepository,
  deps: WidgetRouteDeps = {},
): Router {
  // Pre-hijack gate: an unverified account (possibly a squatter on the
  // mailbox owner's email) must not point lead/alert notifications at
  // an attacker inbox/Slack/webhook. Branding/onboarding fields stay
  // open; only non-empty notification targets require a verified
  // email. Clearing targets (empty value) is always allowed.
  const unverifiedNotificationTarget = async (req: Request, data: Record<string, unknown>): Promise<boolean> => {
    const setsTarget = ['notificationEmail', 'slackWebhookUrl', 'customWebhookUrl', 'alertEmails']
      .some((k) => typeof data[k] === 'string' && (data[k] as string).trim() !== '');
    if (!setsTarget || !userRepo || !req.user?.sub) return false;
    try {
      const user = asyncDb && typeof userRepo.findByIdAsync === 'function'
        ? await userRepo.findByIdAsync(asyncDb, req.user.sub)
        : userRepo.findById(req.user.sub);
      return !user?.emailVerified;
    } catch { return true; }
  };
  const rejectUnverifiedTarget = (res: Response) => res.status(403).json({
    error: 'Verify your email address before setting lead notification targets. Check your inbox for the verification link.',
    code: 'EMAIL_NOT_VERIFIED',
  });
  // Pre-hijack gate (security49): allowedDomains is the embed access
  // control for token mint/chat. An unverified actor adding a NEW
  // origin plants embed access that survives the mailbox owner's
  // claim (the purge does not reset the allowlist) — the squatter's
  // site keeps embedding the claimed workspace's widget. Only
  // additions are gated: round-tripping the stored list and removing
  // domains stay open, and website-seeded entries from tenant
  // create/onboarding (core onboarding) are untouched.
  const normalizeEntryOrEmpty = (entry: unknown): string => normalizeDomainEntry(entry) || '';
  const unverifiedAllowedDomainPlant = async (req: Request, tenantId: string, data: Record<string, unknown>): Promise<boolean> => {
    if (!Array.isArray(data.allowedDomains) || !userRepo || !req.user?.sub) return false;
    const stored = new Set(
      (widgetConfigRepo.get(tenantId)?.allowedDomains || []).map(normalizeEntryOrEmpty),
    );
    const addsNew = (data.allowedDomains as unknown[])
      .some((d) => { const n = normalizeEntryOrEmpty(d); return n !== '' && !stored.has(n); });
    if (!addsNew) return false;
    try {
      const user = asyncDb && typeof userRepo.findByIdAsync === 'function'
        ? await userRepo.findByIdAsync(asyncDb, req.user.sub)
        : userRepo.findById(req.user.sub);
      return !user?.emailVerified;
    } catch { return true; }
  };
  const rejectUnverifiedDomain = (res: Response) => res.status(403).json({
    error: 'Verify your email address before adding widget embed domains. Check your inbox for the verification link.',
    code: 'EMAIL_NOT_VERIFIED',
  });
  // Self-lockout guard (allowedDomains class fix): a verified owner
  // removing their own known website origin (apex or www twin), or
  // removing the last customer domain, must confirm explicitly —
  // the old editor saved app-host-only silently and the store widget
  // died while the dashboard preview stayed green. 409 +
  // DOMAIN_LOCKOUT_CONFIRM_REQUIRED; retry with confirmLockout:true.
  // A known-unverified actor keeps the security49 contract
  // (removals open; the claim purge resets the list anyway).
  const knownWebsiteDomains = (tenantId: string): string[] => {
    if (!tenantRepo) return [];
    try {
      const row: any = tenantRepo.findById(tenantId) || tenantRepo.findBySlug(tenantId);
      const settings = row?.settings && typeof row.settings === 'object' ? row.settings : {};
      const website = settings.business?.website;
      const domains = new Set<string>([
        ...domainsForWebsite(website),
        ...domainsForWebsite(row?.customDomain),
      ]);
      const app = appOriginDomain();
      return [...domains].filter((d) => d !== app);
    } catch { return []; }
  };
  const lockoutConfirmRequired = async (
    req: Request, tenantId: string, data: Record<string, unknown>, confirmLockout: unknown,
  ): Promise<{ websiteDomains: string[] } | null> => {
    if (!Array.isArray(data.allowedDomains) || confirmLockout === true) return null;
    const existing = widgetConfigRepo.get(tenantId);
    const current = normalizeAllowedDomains(existing?.allowedDomains);
    const next = normalizeAllowedDomains(data.allowedDomains);
    const app = appOriginDomain();
    const removesLastCustomer = hasCustomerDomain(current, app) && !hasCustomerDomain(next, app);
    const websiteDomains = knownWebsiteDomains(tenantId);
    const removesOwnOrigin = websiteDomains.some(
      (d) => matchesAllowlist(d, current) && !matchesAllowlist(d, next),
    );
    if (!removesLastCustomer && !removesOwnOrigin) return null;
    if (userRepo && req.user?.sub) {
      try {
        const user = asyncDb && typeof userRepo.findByIdAsync === 'function'
          ? await userRepo.findByIdAsync(asyncDb, req.user.sub)
          : userRepo.findById(req.user.sub);
        if (!user?.emailVerified) return null;
      } catch { return null; }
    }
    return { websiteDomains };
  };
  const rejectLockout = (res: Response, websiteDomains: string[]) => res.status(409).json({
    error: websiteDomains.length > 0
      ? `This removes your own website domain (${websiteDomains.join(', ')}) from the allowed list — your chat will stop working on your website. Save again to confirm.`
      : 'This removes the last website domain from the allowed list — your chat will stop working on your website. Save again to confirm.',
    code: 'DOMAIN_LOCKOUT_CONFIRM_REQUIRED',
    websiteDomains,
  });
  // Legacy callers passed a bare db handle; that was always the primary db.
  const primaryDb = dbs && typeof dbs === 'object' && 'prepare' in dbs ? dbs : dbs?.primaryDb;
  const knowledgeDb = dbs && typeof dbs === 'object' && 'prepare' in dbs ? undefined : dbs?.knowledgeDb;
  const asyncDb = dbs && typeof dbs === 'object' && 'prepare' in dbs ? null : (dbs?.asyncDb ?? null);
  const router = Router();
  const widgetAuth = jwtSecret ? authMiddleware(jwtSecret, primaryDb ? new UserRepository(primaryDb) : undefined, asyncDb) : undefined;

  /**
   * Best-effort loader of the tenant's published knowledge chunks for
   * starter-option / business-profile derivation.
   */
  // Visitor-path caches: config is fetched on every store page load and
  // every op blocks the event loop in production. 60s fresh, stale-on-
  // error up to 15min so a DB stall never 500s the widget bootstrap.
  const configCache = new Map<string, { config: any; ts: number }>();
  const chunksCache = new Map<string, { chunks: any[]; ts: number }>();
  // Knowledge deletion/rescan invalidates through the shared registry
  // (clearTenantKnowledgeCache); this closure cache was unreachable
  // before, so deleted products stayed in public starter options.
  // Latency 1853: in-flight pool chunk loads, deduped like config, plus
  // a per-tenant generation bumped on every clear so a load that started
  // before a knowledge deletion/rescan (or tenant deletion) can neither
  // serve nor re-cache the corpus it read across the invalidation.
  const chunksInFlight = new Map<string, Promise<any[]>>();
  const chunksGeneration = new Map<string, number>();
  const clearChunks = (tenantId: string) => {
    chunksCache.delete(tenantId);
    chunksInFlight.delete(tenantId);
    chunksGeneration.set(tenantId, (chunksGeneration.get(tenantId) || 0) + 1);
  };
  registerKnowledgeCacheClearer(clearChunks);
  const companyNameCache = new Map<string, { name: string | undefined; ts: number }>();
  function getConfigCached(tenantId: string): any {
    const cached = configCache.get(tenantId);
    if (cached && Date.now() - cached.ts < 60_000) return cached.config;
    try {
      const config = widgetConfigRepo.get(tenantId);
      if (config) configCache.set(tenantId, { config, ts: Date.now() });
      else configCache.delete(tenantId);
      return config;
    } catch (err) {
      if (cached && Date.now() - cached.ts < 15 * 60_000) return cached.config;
      throw err;
    }
  }
  const configInFlight = new Map<string, Promise<any>>();
  // security97: tenant deletion drops the cached public config,
  // derivation chunks and company name too — otherwise
  // GET /config/:deletedId kept serving the deleted tenant (and a
  // same-id demo re-bootstrap inherited it).
  registerTenantDeletionCacheClearer((tenantId) => {
    configCache.delete(tenantId);
    clearChunks(tenantId);
    companyNameCache.delete(tenantId);
    configInFlight.delete(tenantId);
  });
  async function getConfigCachedAsync(tenantId: string): Promise<any> {
    const cached = configCache.get(tenantId);
    if (cached && Date.now() - cached.ts < 60_000) return cached.config;
    if (!asyncDb) return getConfigCached(tenantId);
    // Dedupe concurrent cache misses: a store page load burst must not
    // stampede the pool with identical config queries.
    const inFlight = configInFlight.get(tenantId);
    if (inFlight) return inFlight;
    const fetchPromise = (async () => {
      try {
        const config = await widgetConfigRepo.getAsync(asyncDb, tenantId);
        if (config) configCache.set(tenantId, { config, ts: Date.now() });
        else configCache.delete(tenantId);
        return config;
      } catch (err) {
        // Same stale-on-error contract as the sync path. Deliberately NO
        // sync-bridge fallback: during a DB stall that would re-freeze
        // the event loop this path exists to unblock.
        if (cached && Date.now() - cached.ts < 15 * 60_000) return cached.config;
        throw err;
      } finally {
        configInFlight.delete(tenantId);
      }
    })();
    configInFlight.set(tenantId, fetchPromise);
    return fetchPromise;
  }
  function loadKnowledgeChunks(tenantId: string): Array<{ content?: string; metadata?: Record<string, unknown> }> {
    const cached = chunksCache.get(tenantId);
    if (cached && Date.now() - cached.ts < 600_000) return cached.chunks;
    try {
      const chunks = loadWidgetKnowledgeChunks(primaryDb, knowledgeDb, tenantId);
      if (chunks.length > 0) {
        chunksCache.set(tenantId, { chunks, ts: Date.now() });
        return chunks;
      }
      // Empty reload is authoritative for this public derivation
      // surface: evict instead of returning the deleted corpus
      // forever (the old code never refreshed ts on empty either).
      chunksCache.delete(tenantId);
      return chunks;
    } catch {
      // Stale-on-error, bounded like the config cache (15 min).
      if (cached && Date.now() - cached.ts < 15 * 60_000) return cached.chunks;
      chunksCache.delete(tenantId);
      return [];
    }
  }

  /**
   * Async-pool twin of loadKnowledgeChunks (latency 1853): identical
   * 10-min cache, empty-eviction and 15-min stale-on-error contract,
   * but a cache miss rides the pool instead of freezing the event
   * loop on the sync bridge, and concurrent misses share one query.
   * No pool = exact sync loader. A pool error degrades inside the
   * twin (snapshot store / empty) — never a sync-bridge retry.
   */
  async function loadKnowledgeChunksAsync(
    tenantId: string,
  ): Promise<Array<{ content?: string; metadata?: Record<string, unknown> }>> {
    const cached = chunksCache.get(tenantId);
    if (cached && Date.now() - cached.ts < 600_000) return cached.chunks;
    if (!asyncDb || typeof asyncDb.query !== 'function') return loadKnowledgeChunks(tenantId);
    const inFlight = chunksInFlight.get(tenantId);
    if (inFlight) return inFlight;
    const generation = chunksGeneration.get(tenantId) || 0;
    let fetchPromise!: Promise<any[]>;
    fetchPromise = (async () => {
      try {
        const chunks = await loadWidgetKnowledgeChunksAsync(asyncDb, knowledgeDb, tenantId, primaryDb);
        if ((chunksGeneration.get(tenantId) || 0) !== generation) {
          // Cleared (knowledge/tenant deletion) while loading: the
          // corpus read across the invalidation is neither served
          // nor cached; the next load re-reads.
          return [];
        }
        if (chunks.length > 0) {
          chunksCache.set(tenantId, { chunks, ts: Date.now() });
          return chunks;
        }
        chunksCache.delete(tenantId);
        return chunks;
      } catch {
        if (cached && Date.now() - cached.ts < 15 * 60_000) return cached.chunks;
        chunksCache.delete(tenantId);
        return [];
      } finally {
        if (chunksInFlight.get(tenantId) === fetchPromise) chunksInFlight.delete(tenantId);
      }
    })();
    chunksInFlight.set(tenantId, fetchPromise);
    return fetchPromise;
  }


  /**
   * Header name resolution. Settings branding is canonical (the Settings
   * page saves settings.branding.companyName, a different store from
   * widget_configs.company_name — reading only the latter left renamed
   * workspaces showing the signup-era "X's Organization" header forever).
   * Precedence: branding company name > workspace name when the widget
   * name is still an auto-generated placeholder > widget config name.
   * No caching here: every config fetch re-reads tenant + config rows.
   */
  function resolveCompanyName(tenantId: string, configName?: string | null): string | undefined {
    const cachedName = companyNameCache.get(tenantId); // stale-on-error only: renames must show immediately
    try {
      const tenant: any = tenantRepo?.findById(tenantId) || tenantRepo?.findBySlug(tenantId);
      return companyNameFromTenant(tenantId, tenant, configName);
    } catch {
      return cachedName?.name || configName || undefined;
    }
  }

  async function resolveCompanyNameAsync(tenantId: string, configName?: string | null): Promise<string | undefined> {
    if (!asyncDb || !tenantRepo) return resolveCompanyName(tenantId, configName);
    const cachedName = companyNameCache.get(tenantId);
    try {
      const tenant: any = await tenantRepo.findByIdOrSlugAsync(asyncDb, tenantId);
      return companyNameFromTenant(tenantId, tenant, configName);
    } catch {
      return cachedName?.name || configName || undefined;
    }
  }

  function companyNameFromTenant(tenantId: string, tenant: any, configName?: string | null): string | undefined {
    const settings = tenant?.settings && typeof tenant.settings === 'object' ? tenant.settings : {};
    const brandingName = typeof settings.branding?.companyName === 'string' ? settings.branding.companyName.trim() : '';
    if (brandingName) { companyNameCache.set(tenantId, { name: brandingName, ts: Date.now() }); return brandingName; }
    const cfg = (configName || '').trim();
    const autoGenerated = !cfg || cfg === 'My Company' || /'s Organization$/i.test(cfg);
    const workspaceName = typeof tenant?.name === 'string' ? tenant.name.trim() : '';
    if (autoGenerated && workspaceName) { companyNameCache.set(tenantId, { name: workspaceName, ts: Date.now() }); return workspaceName; }
    const resolved = cfg || workspaceName || undefined; companyNameCache.set(tenantId, { name: resolved, ts: Date.now() }); return resolved;
  }

  function generateWidgetToken(tenantId: string, origin?: string): string {
    const secret = getWidgetSecret();
    if (!secret) {
      throw new Error('WIDGET_SECRET is not configured — refusing to issue widget tokens');
    }
    const payload: WidgetTokenPayload = {
      tenantId,
      type: 'widget',
      aud: origin || undefined,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 1800,  // 30 min TTL
    };
    // Opaque encrypted payload (security19): the internal tenant id
    // inside must not be readable by the visitor holding the token.
    return mintWidgetToken(payload, secret);
  }

  function getDemoWidgetConfig(tenantId?: string): Record<string, unknown> {
    const configs: Record<string, Record<string, unknown>> = {
      'demo-dental': {
        theme: 'light',
        position: 'bottom-right',
        primaryColor: '#2563eb',
        logoUrl: undefined,
        companyName: 'Bright Smile Dental',
        greeting: 'Hi! Welcome to Bright Smile Dental. How can I help you today?',
        launcherText: 'Chat with us',
        allowedDomains: [],
        autoOpen: false,
        autoOpenDelay: 3,
        businessProfile: { business_type: 'clinic', primary_goal: 'appointment_booking' },
        starterOptions: ['What services do you offer?', 'Book an appointment', 'Where are you located?'],
        suggestedActions: [],
      },
      'demo-ecommerce': {
        theme: 'light',
        position: 'bottom-right',
        primaryColor: '#A8244B',
        logoUrl: undefined,
        companyName: 'Urban Fashion Store',
        greeting: 'Hi! Welcome to Urban Fashion. How can I help you find the right product?',
        launcherText: 'Chat with us',
        allowedDomains: [],
        autoOpen: false,
        autoOpenDelay: 3,
        businessProfile: { business_type: 'ecommerce', primary_goal: 'sales' },
        starterOptions: ['Find the right product', 'How fast is delivery?', 'What is your return policy?'],
        suggestedActions: [],
      },
      'bright-smile-dental-4b7e29': {
        theme: 'light',
        position: 'right',
        primaryColor: '#0e7a5f',
        logoUrl: undefined,
        companyName: 'BrightSmile Dental',
        greeting: 'Hi! Welcome to BrightSmile Dental. I can help with appointments, insurance, or service info.',
        launcherText: 'Chat with us',
        allowedDomains: [],
        autoOpen: false,
        autoOpenDelay: 3,
        businessProfile: { business_type: 'clinic', primary_goal: 'appointment_booking' },
        starterOptions: ['What services do you offer?', 'Book an appointment', 'What are your hours?'],
        suggestedActions: [],
      },
      'burflow-store-212de6': {
        theme: 'light',
        position: 'right',
        primaryColor: '#111827',
        logoUrl: undefined,
        companyName: 'BurFlow Store',
        greeting: 'Hi! Welcome to BurFlow Store. How can I help you today?',
        launcherText: 'Chat with us',
        allowedDomains: [],
        autoOpen: false,
        autoOpenDelay: 3,
        businessProfile: { business_type: 'ecommerce', primary_goal: 'sales' },
        starterOptions: ['Find the right product', 'How fast is delivery?', 'What is your return policy?'],
        suggestedActions: [],
      },
      'demo-tenant': {
        theme: 'light',
        position: 'bottom-right',
        primaryColor: '#006248',
        logoUrl: undefined,
        companyName: 'BurFlow',
        greeting: "Hi! I'm BurFlow. How can I help you today?",
        launcherText: 'Start a conversation',
        allowedDomains: [],
        autoOpen: false,
        autoOpenDelay: 3,
        starterOptions: ['How can you help me?', 'What do you offer?', 'View pricing'],
        suggestedActions: [],
      },
      'burflow-saas': {
        theme: 'light',
        position: 'bottom-right',
        primaryColor: '#006248',
        logoUrl: undefined,
        companyName: 'BurFlow',
        greeting: "Hi! I'm BurFlow. How can I help you today?",
        launcherText: 'Start a conversation',
        allowedDomains: [],
        autoOpen: false,
        autoOpenDelay: 3,
        starterOptions: ['How can you help me?', 'What do you offer?', 'View pricing'],
        suggestedActions: [],
      },
    };

    return configs[tenantId || ''] || configs['demo-tenant'];
  }

  function verifyWidgetToken(token: string, requestOrigin?: string): { tenantId: string } | null {
    const secret = getWidgetSecret();
    if (!secret) return null;
    return verifyWidgetTokenPayload(token, secret, requestOrigin);
  }

// Effective dashboard role: database role wins over the JWT claim, so
  // a viewer/support member holding an older owner-stamped token still
  // cannot mint widget tokens or reconfigure the widget.
  // Latency-1753: DB role via the async pool when wired (verbatim SQL,
  // equally fresh — demotion still next-request); sync fallback otherwise.
  async function effectiveRole(req: Request): Promise<string> {
    const claimed = req.user?.role || '';
    if (!req.user?.sub || !tenantRepo) return claimed;
    const tenantId = req.tenantId || req.user.tenantId;
    if (!tenantId) return claimed;
    try {
      const role = asyncDb && typeof tenantRepo.roleForUserAsync === 'function'
        ? await tenantRepo.roleForUserAsync(asyncDb, tenantId, req.user.sub)
        : tenantRepo.roleForUser(tenantId, req.user.sub);
      return role || 'viewer';
    } catch {
      // Fail closed: an unverifiable role is not the claimed admin role.
      return 'viewer';
    }
  }

  const findByOwner = async (ownerId: string) => tenantRepo && asyncDb && typeof tenantRepo.findByOwnerAsync === 'function'
    ? tenantRepo.findByOwnerAsync(asyncDb, ownerId)
    : tenantRepo!.findByOwner(ownerId);

  async function tryJwtAuth(req: Request): Promise<string | null> {
    if (!jwtSecret) return null;
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) return null;
    const payload = (() => { try { return jwt.verify(header.slice(7), jwtSecret, { algorithms: ['HS256'] }) as any; } catch { return null; } })();
    if (!payload || !payload.tenantId) return null;
    // Revoked dashboard tokens must not keep config/snippet access.
    // Latency-1753: token-version read via the async pool when wired.
    const versionRepo = userRepo ?? (primaryDb ? new UserRepository(primaryDb) : undefined);
    if (versionRepo && await checkTokenVersionAsync(payload, versionRepo, asyncDb) !== 'ok') return null;
    req.user = payload;
    req.tenantId = payload.tenantId;
    return payload.tenantId;
  }

  router.post('/token', widgetAuth || ((_req, _res, next) => next()), requireJsonObject, async (req: Request, res: Response) => {
    try {
      const allowed = ['admin', 'owner'];
      if (!req.user || !allowed.includes(await effectiveRole(req))) {
        return res.status(403).json({ error: 'Insufficient permissions' });
      }

      // Resolve the tenant the user is authorized to issue tokens for.
      // Never trust a body-provided tenantId without verifying ownership.
      if (!req.tenantId) {
        if (tenantRepo) {
          const tenants = await findByOwner(req.user.sub);
          if (tenants.length > 0) req.tenantId = tenants[0].id;
        }
      }

      // If a specific tenantId was requested via query or body, verify ownership
      const requestedTenantId = (req.query.tenantId as string) || (req.body as any)?.tenantId;
      if (requestedTenantId && tenantRepo) {
        const userTenants = await findByOwner(req.user.sub);
        const owns = userTenants.some((t) => t.id === requestedTenantId);
        if (!owns) {
          return res.status(403).json({ error: 'You do not have access to this tenant' });
        }
        req.tenantId = requestedTenantId;
      }

      if (!req.tenantId) {
        return res.status(400).json({ error: 'Tenant context required' });
      }

      const token = generateWidgetToken(req.tenantId);
      res.json({
        token,
        expiresIn: 1800,
        tenantId: req.tenantId,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Widget token generation failed');
      res.status(500).json({ error: 'Failed to generate widget token' });
    }
  });

  /**
   * Public runtime bootstrap for embedded widgets. Site visitors receive the
   * tenant identifier via the public embed snippet, and the widget exchanges it
   * for a fresh, short-lived token at load time — so the pasted snippet never
   * hardcodes an expiring JWT. Widget tokens only unlock the widget config and
   * chat-as-tenant capabilities that are already public to site visitors.
   * Minting is bounded per IP+tenant at the mount and per tenant here
   * (security66: IP rotation must not make it unbounded).
   */

  /**
   * Which real tenant powers the BurFlow homepage widget.
   * Explicit config only: HOMEPAGE_WIDGET_TENANT_ID (id or slug) must
   * name a real, non-demo tenant. Unset/invalid/unknown fails closed
   * with 404 — the resolver never guesses an operator workspace, so
   * the homepage can never silently run as the wrong tenant.
   */
  router.get('/homepage-tenant', homepageTenantLimiter, async (req: Request, res: Response) => {
    try {
      // Lat0053: pool wired -> one async id-or-slug query instead of
      // the sync findById/findBySlug pair (up to two Atomics.wait
      // bridge ops freezing concurrent chats on every homepage
      // load), raced against the bootstrap mount budget the stamper
      // now stamps on this path — a wedged lookup answers coded
      // CHAT_BUSY, an exhausted budget dispatches nothing. No pool
      // keeps the exact sync fallback; pool errors keep the exact
      // 500 below, never a sync retry.
      const resolution = await raceChatMountStage(req, 'homepage tenant lookup', () => (
        asyncDb && tenantRepo && typeof tenantRepo.findByIdOrSlugAsync === 'function'
          ? resolveHomepageTenantAsync(
            process.env.HOMEPAGE_WIDGET_TENANT_ID,
            (token) => tenantRepo.findByIdOrSlugAsync(asyncDb, token),
          )
          : resolveHomepageTenant(process.env.HOMEPAGE_WIDGET_TENANT_ID, tenantRepo)
      ));
      if (!resolution.ok) {
        return res.status(404).json({
          error: resolution.reason === 'not_configured'
            ? 'Homepage tenant not configured'
            : 'Configured homepage tenant not found',
        });
      }
      return res.json({ tenantId: resolution.tenantId });
    } catch (err) {
      if (isChatMountBudgetExceeded(err)) return sendChatMountBusy(res);
      return res.status(500).json({ error: 'Failed to resolve homepage tenant' });
    }
  });

  router.get('/public-token', widgetPublicTokenTenantLimiter, async (req: Request, res: Response) => {
    try {
      const tenantId = (req.query.tenantId as string) || '';
      if (!tenantId) {
        return res.status(400).json({ error: 'tenantId query parameter is required' });
      }

      // Extract origin from request for binding
      const origin = (req.headers.origin as string) || (req.headers.referer as string)?.split('/').slice(0, 3).join('/') || '';

      let resolvedTenantId = tenantId;
      if (!tenantRepo) {
        return res.status(503).json({ error: 'Tenant repository not available' });
      }
      // Async pool when wired: mint previously ran findById + findBySlug
      // + config get on the SYNC bridge (Atomics.wait, loop frozen per
      // op) even though guardPublicWidgetRoutes had just validated the
      // same tenant through its cache — every widget bootstrap froze
      // concurrent chats. One async id-or-slug query, no loop block.
      // Sync fallback keeps local/SQLite wiring identical.
      // Lat2253: the mint mount is stamped with the shared mount
      // budget (index.ts); the guard already raced its reads, but
      // this handler re-reads tenant + config, so both race the
      // remaining budget too — a wedged handler read answers the
      // coded busy terminal inside the budget instead of holding
      // the token exchange to the widget's 30s client timeout.
      // Unstamped direct mounts no-op (exact prior semantics).
      const tenant = await raceChatMountStage(req, 'token mint tenant lookup', () => (asyncDb
        ? tenantRepo.findByIdOrSlugAsync(asyncDb, tenantId)
        : tenantRepo.findById(tenantId) || tenantRepo.findBySlug(tenantId)));
      if (tenant) {
        resolvedTenantId = tenant.id;
      } else if (!DEMO_TENANT_IDS.has(tenantId) || !isDemoSeedAllowed()) {
        return res.status(404).json({ error: 'Tenant not found' });
      }
      // Known demo tenants (e.g. `burflow-saas` on a fresh database before
      // the seed script has run) fall through and mint a token carrying the
      // requested demo tenant id instead of failing the bootstrap.

      // Domain allowlist: fail closed if configured and origin doesn't
      // match. Plain entries are exact-host only (see
      // originAllowedForDomains) — subdomains need an explicit wildcard.
      if (widgetConfigRepo) {
        const config = await raceChatMountStage(req, 'token mint config', () => getConfigCachedAsync(resolvedTenantId));
        const gate = widgetOriginGate(origin, config);
        if (!gate.ok) {
          return res.status(403).json({
            error: gate.code === 'DOMAIN_NOT_ALLOWED' ? 'Origin not allowed' : gate.error,
            code: gate.code,
          });
        }
      }

      const token = generateWidgetToken(resolvedTenantId, origin);
      // Echo only the public identifier (slug, or the id the caller
      // already supplied) — never resolve slug -> internal id for an
      // unauthenticated caller (security19).
      res.json({ token, tenantId: tenant?.slug || tenantId, expiresIn: 1800 });
    } catch (err: any) {
      // Lat2253: budget expiry is the coded busy terminal (widget
      // retries the exchange), never a generic 500 unavailable.
      if (isChatMountBudgetExceeded(err)) return sendChatMountBusy(res);
      createContextLogger(logger).error({ err }, 'Public widget token generation failed');
      res.status(500).json({ error: 'Failed to generate widget token' });
    }
  });

  router.post('/verify', requireJsonObject, async (req: Request, res: Response) => {
    try {
      const { token } = req.body;
      if (!token || typeof token !== 'string') {
        return res.status(400).json({ error: 'Token is required' });
      }
      const origin = req.get('Origin') || req.get('Referer') || undefined;
      const payload = verifyWidgetToken(token, origin);
      if (!payload) {
        return res.status(401).json({ error: 'Invalid or expired widget token' });
      }
      if (!consumeWidgetTokenTenantBudget(req, res, payload.tenantId)) return;
      // Lat2353: bootstrap mounts are budget-stamped; handler pool
      // stages race the remaining budget (guard already raced its
      // reads) so a wedged stage answers coded busy inside the
      // budget instead of holding bootstrap to the client timeout.
      const config = await raceChatMountStage(req, 'widget verify config', () => getConfigCachedAsync(payload.tenantId));
      const hideBranding = await raceChatMountStage(req, 'widget verify branding', () => hideBrandingForAsync(payload.tenantId));
      const branding = await raceChatMountStage(req, 'widget verify branding fallback', () => brandingFallbackForAsync(payload.tenantId));
      res.json({ valid: true, config: publicWidgetConfig(config, hideBranding, branding) });
    } catch (err: any) {
      if (isChatMountBudgetExceeded(err)) return sendChatMountBusy(res);
      createContextLogger(logger).error({ err }, 'Widget token verification failed');
      res.status(500).json({ error: 'Failed to verify widget token' });
    }
  });


  // A tenant created before widget settings were ever saved has no
  // widget_configs row. That must not brick the widget bootstrap with
  // "Widget not configured": resolve slug -> tenant id first (config rows
  // are keyed by tenant id, embeds carry the slug), then fall back to a
  // default config named after the tenant.
  function resolveTenantRecord(idOrSlug: string): any {
    try { return tenantRepo?.findById(idOrSlug) || tenantRepo?.findBySlug(idOrSlug) || null; }
    catch { return null; }
  }
  function hideBrandingFor(idOrSlug: string): boolean {
    const tenant = resolveTenantRecord(idOrSlug);
    const parent = tenant?.parentTenantId ? resolveTenantRecord(tenant.parentTenantId) : null;
    return resolveHideBranding(tenant, parent);
  }
  // Settings-page branding/language as public-config fallbacks (see
  // TenantBrandingFallback). Same sync tenant read hideBrandingFor and
  // the company-name resolver already do on these paths.
  function brandingFallbackFor(idOrSlug: string): TenantBrandingFallback {
    return brandingFallbackFromTenant(resolveTenantRecord(idOrSlug));
  }
  // Hunt 1753: the public bootstrap paths (GET /config[/:tenantId],
  // POST /verify, GET /context) run on every widget load, concurrent
  // with visitor chats. Config + company name already rode the pool,
  // but branding fallback / hide-branding / tenant resolve still paid
  // 2-4 sync Atomics.wait bridge ops per load — one stalled bridge op
  // (watchdog + respawn/retry) froze every other visitor. Async twins
  // ride findByIdOrSlugAsync when the pool is wired; no asyncDb keeps
  // the exact sync reads (local/SQLite). Pool failure degrades exactly
  // like the sync catch (null tenant -> default branding), never a
  // sync-bridge retry during the stall this exists to unblock.
  async function resolveTenantRecordAsync(idOrSlug: string): Promise<any> {
    if (!asyncDb || !tenantRepo || typeof tenantRepo.findByIdOrSlugAsync !== 'function') {
      return resolveTenantRecord(idOrSlug);
    }
    try { return (await tenantRepo.findByIdOrSlugAsync(asyncDb, idOrSlug)) || null; }
    catch { return null; }
  }
  async function hideBrandingForAsync(idOrSlug: string): Promise<boolean> {
    const tenant = await resolveTenantRecordAsync(idOrSlug);
    const parent = tenant?.parentTenantId ? await resolveTenantRecordAsync(tenant.parentTenantId) : null;
    return resolveHideBranding(tenant, parent);
  }
  async function brandingFallbackForAsync(idOrSlug: string): Promise<TenantBrandingFallback> {
    return brandingFallbackFromTenant(await resolveTenantRecordAsync(idOrSlug));
  }
  async function configForTenant(idOrSlug: string): Promise<{ tenantId: string; config: any }> {
    let config = await getConfigCachedAsync(idOrSlug);
    if (config) return { tenantId: idOrSlug, config };
    const tenant = await resolveTenantRecordAsync(idOrSlug);
    if (!tenant) return { tenantId: idOrSlug, config: null };
    if (tenant.id !== idOrSlug) {
      config = await getConfigCachedAsync(tenant.id);
      if (config) return { tenantId: tenant.id, config };
    }
    const name = typeof tenant.name === 'string' && tenant.name.trim() ? tenant.name.trim() : 'My Company';
    return { tenantId: tenant.id, config: {
      // No primaryColor: this synthetic default is not an owner choice, so
      // it must not count as ownerPrimaryColor and beat the owner's
      // Settings branding colour or a legacy embed colour. The effective
      // colour still defaults to #006248 in resolveEffectiveWidgetColors.
      theme: 'light', position: 'bottom-right', primaryColor: undefined,
      logoUrl: undefined, avatarUrl: undefined, companyName: name,
      greeting: `Hi! Welcome to ${name}. How can I help you today?`,
      launcherText: 'Chat with us', allowedDomains: [], businessProfile: {},
      starterOptions: [], suggestedActions: [], customCss: undefined,
      autoOpen: false, autoOpenDelay: 3, locale: undefined,
    } };
  }

  router.get('/config', async (req: Request, res: Response) => {
    try {
      // Lat2353: every handler pool stage races the shared bootstrap
      // budget (see POST /verify); expiry is coded busy, verdicts exact.
      let tenantId: string | null = await raceChatMountStage(req, 'widget config auth', () => tryJwtAuth(req));
      if (!tenantId) {
        const token = (req.query.token as string) || req.get('x-widget-token');
        if (!token) {
          return res.status(400).json({ error: 'Widget token required' });
        }
        const origin = req.get('Origin') || req.get('Referer') || undefined;
        const payload = verifyWidgetToken(token, origin);
        if (!payload) {
          return res.status(401).json({ error: 'Invalid or expired widget token' });
        }
        tenantId = payload.tenantId;
      }
      if (!consumeWidgetTokenTenantBudget(req, res, tenantId)) return;
      const configTenantId = tenantId;
      const resolved = await raceChatMountStage(req, 'widget config lookup', () => configForTenant(configTenantId));
      tenantId = resolved.tenantId;
      const config = resolved.config;
      if (!config) {
        if (DEMO_TENANT_IDS.has(tenantId) && isDemoSeedAllowed()) {
          const demoConfig = getDemoWidgetConfig(tenantId);
          return res.json(demoConfig);
        }
        return res.status(404).json({ error: 'Widget not configured' });
      }
      // Effective colours: owner (custom > primary > Settings branding) >
      // detected (only when autoDetectTheme on) > default.
      const branding = await raceChatMountStage(req, 'widget bootstrap branding', () => brandingFallbackForAsync(tenantId));
      const { effectivePrimary, effectiveHeaderBg, ownerPrimaryColor } =
        resolveEffectiveWidgetColors(config, branding);
      // Site-adaptive defaults: whenever the tenant has not configured explicit
      // options, derive them from their published knowledge base so the widget
      // always speaks their business instead of generic SaaS prompts.
      let derived: WidgetDerivedDefaults | undefined;
      let knowledgeText = '';
      try {
        const chunks = await raceChatMountStage(req, 'widget config chunks', () => loadKnowledgeChunksAsync(tenantId));
        if (chunks.length) {
          derived = deriveWidgetDefaults(chunks);
          knowledgeText = chunks.map((c) => c.content || '').join('\n').slice(0, 30000);
        }
      } catch (err) {
        if (isChatMountBudgetExceeded(err)) throw err;
        // derivation is best-effort — fall through to configured/default values
      }
      const surfaceConfig = derived?.businessType
        && !config.businessProfile?.businessType && !config.businessProfile?.business_type
        ? { ...config, businessProfile: { ...(config.businessProfile || {}),
            businessType: derived.businessType, business_type: derived.businessType } }
        : config;
      const { businessProfile, starterOptions, suggestedActions } =
        canonicalWidgetSurface(surfaceConfig, knowledgeText,
          derived?.starterOptions, derived?.suggestedActions as any);
      const origin = req.get('Origin') || req.get('Referer') || '';
      const gate = widgetOriginGate(origin, config);
      if (!gate.ok) {
        return res.status(403).json({ error: gate.error, code: gate.code });
      }
      res.json({
        theme: (THEMES as readonly string[]).includes(config.theme) ? config.theme : undefined,
        position: (POSITIONS as readonly string[]).includes(config.position) ? config.position : undefined,
        primaryColor: publicHexColor(config.primaryColor),
        ownerPrimaryColor,
        accentColor: publicHexColor((config as any).accentColor) || publicHexColor(branding.secondaryColor),
        logoUrl: publicImageUrl(config.logoUrl) || publicImageUrl(branding.logoUrl),
        avatarUrl: publicImageUrl(config.avatarUrl),
        companyName: publicCappedString(await raceChatMountStage(req, 'widget config company', () => resolveCompanyNameAsync(tenantId, config.companyName)), 100),
        greeting: publicCappedString(config.greeting, 500),
        launcherText: publicCappedString(config.launcherText, 100),
        businessProfile,
        starterOptions,
        suggestedActions,
        customCss: sanitizePublicCss(config.customCss, MAX_STR_LEN),
        autoOpen: publicAutoOpen(config.autoOpen),
        autoOpenDelay: publicAutoOpenDelay(config.autoOpenDelay),
        locale: resolvePublicLocale(config, branding),
        effectivePrimary,
        effectiveHeaderBg,
        detectedPrimaryColor: publicHexColor(config.detectedPrimaryColor),
        detectedHeaderBg: publicHexColor(config.detectedHeaderBg),
        customPrimaryColor: publicHexColor(config.customPrimaryColor),
        customHeaderBg: publicHexColor(config.customHeaderBg),
        autoDetectTheme: typeof config.autoDetectTheme === 'boolean' ? config.autoDetectTheme : undefined,
        hideBranding: await raceChatMountStage(req, 'widget config hide-branding', () => hideBrandingForAsync(tenantId)),
        tenantId,
      });
    } catch (err: any) {
      if (isChatMountBudgetExceeded(err)) return sendChatMountBusy(res);
      createContextLogger(logger).error({ err }, 'Widget config fetch failed');
      res.status(500).json({ error: 'Failed to fetch widget config' });
    }
  });

  // GET /config/:tenantId — Public config endpoint (no token required).
  // Safely returns non-sensitive widget UI settings based on Origin checking.
  router.get('/config/:tenantId', widgetConfigTenantLimiter, async (req: Request, res: Response) => {
    try {
      const resolved = await raceChatMountStage(req, 'widget config lookup', () => configForTenant(req.params.tenantId));
      const tenantId = resolved.tenantId;
      const config = resolved.config;
      if (!config) {
        if (DEMO_TENANT_IDS.has(tenantId) && isDemoSeedAllowed()) {
          return res.json(getDemoWidgetConfig(tenantId));
        }
        return res.status(404).json({ error: 'Widget not configured' });
      }
      // Effective colours: owner (custom > primary > Settings branding) >
      // detected (only when autoDetectTheme on) > default.
      const branding = await raceChatMountStage(req, 'widget bootstrap branding', () => brandingFallbackForAsync(tenantId));
      const { effectivePrimary, effectiveHeaderBg, ownerPrimaryColor } =
        resolveEffectiveWidgetColors(config, branding);

      const origin = req.get('Origin') || req.get('Referer') || '';
      const gate = widgetOriginGate(origin, config);
      if (!gate.ok) {
        return res.status(403).json({ error: gate.error, code: gate.code });
      }

      let derived: WidgetDerivedDefaults | undefined;
      let knowledgeText = '';
      try {
        const chunks = await raceChatMountStage(req, 'widget config chunks', () => loadKnowledgeChunksAsync(tenantId));
        if (chunks.length) {
          derived = deriveWidgetDefaults(chunks);
          knowledgeText = chunks.map((c) => c.content || '').join('\n').slice(0, 30000);
        }
      } catch (err) {
        if (isChatMountBudgetExceeded(err)) throw err;
      }

      const surfaceConfig = derived?.businessType
        && !config.businessProfile?.businessType && !config.businessProfile?.business_type
        ? { ...config, businessProfile: { ...(config.businessProfile || {}),
            businessType: derived.businessType, business_type: derived.businessType } }
        : config;
      const surface = canonicalWidgetSurface(surfaceConfig, knowledgeText,
        derived?.starterOptions, derived?.suggestedActions as any);

      res.json({
        theme: (THEMES as readonly string[]).includes(config.theme) ? config.theme : undefined,
        position: (POSITIONS as readonly string[]).includes(config.position) ? config.position : undefined,
        primaryColor: publicHexColor(config.primaryColor),
        ownerPrimaryColor,
        accentColor: publicHexColor((config as any).accentColor) || publicHexColor(branding.secondaryColor),
        logoUrl: publicImageUrl(config.logoUrl) || publicImageUrl(branding.logoUrl),
        avatarUrl: publicImageUrl(config.avatarUrl),
        companyName: publicCappedString(await raceChatMountStage(req, 'widget config company', () => resolveCompanyNameAsync(tenantId, config.companyName)), 100),
        greeting: publicCappedString(config.greeting, 500),
        launcherText: publicCappedString(config.launcherText, 100),
        businessProfile: surface.businessProfile,
        starterOptions: surface.starterOptions,
        suggestedActions: surface.suggestedActions,
        customCss: sanitizePublicCss(config.customCss, MAX_STR_LEN),
        autoOpen: publicAutoOpen(config.autoOpen),
        autoOpenDelay: publicAutoOpenDelay(config.autoOpenDelay),
        locale: resolvePublicLocale(config, branding),
        effectivePrimary,
        effectiveHeaderBg,
        detectedPrimaryColor: publicHexColor(config.detectedPrimaryColor),
        detectedHeaderBg: publicHexColor(config.detectedHeaderBg),
        customPrimaryColor: publicHexColor(config.customPrimaryColor),
        customHeaderBg: publicHexColor(config.customHeaderBg),
        autoDetectTheme: typeof config.autoDetectTheme === 'boolean' ? config.autoDetectTheme : undefined,
        hideBranding: await raceChatMountStage(req, 'widget config hide-branding', () => hideBrandingForAsync(tenantId)),
        tenantId,
      });
    } catch (err: any) {
      if (isChatMountBudgetExceeded(err)) return sendChatMountBusy(res);
      createContextLogger(logger).error({ err }, 'Failed to fetch public widget config');
      res.status(500).json({ error: 'Failed to fetch config' });
    }
  });

  // GET /owner-config — owner/admin only. The public config surface
  // deliberately never carries the allowlist, so the dashboard editor
  // reads its security fields here (Bearer JWT, DB role checked).
  router.get('/owner-config', widgetAuth || ((_req, _res, next) => next()), async (req: Request, res: Response) => {
    try {
      const allowed = ['admin', 'owner'];
      if (!req.user || !allowed.includes(await effectiveRole(req))) {
        return res.status(403).json({ error: 'Insufficient permissions' });
      }
      if (!req.tenantId) {
        if (tenantRepo) {
          const tenants = await findByOwner(req.user.sub);
          if (tenants.length > 0) req.tenantId = tenants[0].id;
        }
      }
      if (!req.tenantId) {
        return res.status(400).json({ error: 'Tenant context required' });
      }
      const config: any = widgetConfigRepo.get(req.tenantId);
      // Full editable config for the owner editor (2026-12-30): the
      // dashboard previously loaded through the public visitor surface
      // (widget token + GET /config), whose origin gate refuses the
      // dashboard origin for every domain-restricted tenant and while
      // paused — "Couldn't load your chat settings" on every retry.
      // Owner/admin only here, never origin/paused gated, and still a
      // whitelist: notification emails / webhook URLs never leave.
      const settingsLanguageRaw = brandingFallbackFor(req.tenantId).language;
      const settingsLanguage = typeof settingsLanguageRaw === 'string'
        && WIDGET_LOCALES.has(settingsLanguageRaw.trim().toLowerCase())
        && settingsLanguageRaw.trim().toLowerCase() !== 'en'
        ? settingsLanguageRaw.trim().toLowerCase() : null;
      // Identity of the tenant this config belongs to (dash0153):
      // the editor previously had to load GET /tenants first just
      // to learn the slug for the install code, so a transient
      // failure (or empty list) on that unrelated read failed the
      // whole "Chat on your website" page even though this
      // endpoint had the config. Slug is public (it is in the
      // embed snippet); owner/admin only here regardless.
      const tenantRow: any = tenantRepo
        ? (tenantRepo.findById(req.tenantId) || tenantRepo.findBySlug(req.tenantId))
        : null;
      // Own-origin mismatch surfacing (allowedDomains class fix):
      // the dashboard banners "your store domain X is not allowed"
      // with one-click add instead of the widget silently 403ing
      // while the preview stays green.
      const websiteDomains = knownWebsiteDomains(req.tenantId);
      const storedDomains = normalizeAllowedDomains(config?.allowedDomains);
      res.json({
        tenantId: req.tenantId,
        tenantSlug: typeof tenantRow?.slug === 'string' ? tenantRow.slug : null,
        allowedDomains: storedDomains,
        allowedDomainsInvalid: config?.allowedDomainsInvalid === true,
        websiteDomain: websiteDomains[0] || null,
        websiteDomains,
        websiteDomainAllowed: websiteDomains.length > 0
          ? websiteDomains.every((d) => matchesAllowlist(d, storedDomains))
          : null,
        allowlistRequired: config?.allowlistRequired === true,
        widgetPaused: config?.widgetPaused === true,
        theme: (THEMES as readonly string[]).includes(config?.theme) ? config.theme : undefined,
        position: (POSITIONS as readonly string[]).includes(config?.position) ? config.position : undefined,
        primaryColor: publicHexColor(config?.primaryColor),
        greeting: publicCappedString(config?.greeting, 500),
        launcherText: publicCappedString(config?.launcherText, 100),
        starterOptions: publicStarterOptions(config?.starterOptions),
        businessProfile: publicBusinessProfile(config?.businessProfile),
        autoOpen: publicAutoOpen(config?.autoOpen),
        autoOpenDelay: publicAutoOpenDelay(config?.autoOpenDelay),
        locale: typeof config?.locale === 'string' && WIDGET_LOCALES.has(config.locale.trim().toLowerCase())
          ? config.locale.trim().toLowerCase() : null,
        settingsLanguage,
        detectedPrimaryColor: publicHexColor(config?.detectedPrimaryColor),
        detectedHeaderBg: publicHexColor(config?.detectedHeaderBg),
        customPrimaryColor: publicHexColor(config?.customPrimaryColor),
        customHeaderBg: publicHexColor(config?.customHeaderBg),
        autoDetectTheme: typeof config?.autoDetectTheme === 'boolean' ? config.autoDetectTheme : undefined,
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner widget config fetch failed');
      res.status(500).json({ error: 'Failed to fetch widget config' });
    }
  });

  router.put('/config', widgetAuth || ((_req, _res, next) => next()), requireJsonObject, async (req: Request, res: Response) => {
    try {
      const allowed = ['admin', 'owner'];
      if (!req.user || !allowed.includes(await effectiveRole(req))) {
        return res.status(403).json({ error: 'Insufficient permissions' });
      }
      // Owner JWTs may not carry tenantId. Resolve from first owned tenant — never from request body.
      if (!req.tenantId) {
        if (tenantRepo) {
          const tenants = await findByOwner(req.user.sub);
          if (tenants.length > 0) req.tenantId = tenants[0].id;
        }
      }
      if (!req.tenantId) {
        return res.status(400).json({ error: 'Tenant context required' });
      }
      // Strip tenantId before schema validation — it's a routing hint, not a config field.
      const { tenantId: _tid, tenant_id: _tnid, confirmLockout, ...bodyWithoutTenant } = (req.body as any) || {};
      const result = sanitizeWidgetConfig(bodyWithoutTenant);
      if (!result.ok) {
        return res.status(400).json({ error: result.error });
      }
      if (await unverifiedNotificationTarget(req, result.data)) return rejectUnverifiedTarget(res);
      if (await unverifiedAllowedDomainPlant(req, req.tenantId, result.data)) return rejectUnverifiedDomain(res);
      const lockout = await lockoutConfirmRequired(req, req.tenantId, result.data, confirmLockout);
      if (lockout) return rejectLockout(res, lockout.websiteDomains);
      // Merge, never replace, the stored business profile: a partial
      // owner payload must not wipe scan-derived type/prompt fields.
      if (result.data.businessProfile) {
        result.data.businessProfile = mergeBusinessProfile(
          widgetConfigRepo.get(req.tenantId)?.businessProfile,
          result.data.businessProfile as Record<string, unknown>,
        );
      }
      const config = widgetConfigRepo.upsert(req.tenantId, result.data);
      configCache.delete(req.tenantId); companyNameCache.delete(req.tenantId); invalidateWidgetAuthCache(req.tenantId);
      res.json({ config });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Widget config update failed');
      res.status(500).json({ error: 'Failed to update widget config' });
    }
  });

  router.patch('/config', widgetAuth || ((_req, _res, next) => next()), requireJsonObject, async (req: Request, res: Response) => {
    try {
      const allowed = ['admin', 'owner'];
      if (!req.user || !allowed.includes(await effectiveRole(req))) {
        return res.status(403).json({ error: 'Insufficient permissions' });
      }
      if (!req.tenantId) {
        // Only resolve from DB — never accept tenantId from request body
        if (tenantRepo) {
          const tenants = await findByOwner(req.user.sub);
          if (tenants.length > 0) req.tenantId = tenants[0].id;
        }
      }
      if (!req.tenantId) {
        return res.status(400).json({ error: 'Tenant context required' });
      }
      const { tenantId: _tid, tenant_id: _tnid, confirmLockout, ...bodyWithoutTenant } = (req.body as any) || {};
      const result = sanitizeWidgetConfig(bodyWithoutTenant);
      if (!result.ok) {
        return res.status(400).json({ error: result.error });
      }
      if (await unverifiedNotificationTarget(req, result.data)) return rejectUnverifiedTarget(res);
      if (await unverifiedAllowedDomainPlant(req, req.tenantId, result.data)) return rejectUnverifiedDomain(res);
      const lockout = await lockoutConfirmRequired(req, req.tenantId, result.data, confirmLockout);
      if (lockout) return rejectLockout(res, lockout.websiteDomains);
      // Merge, never replace, the stored business profile: a partial
      // owner payload must not wipe scan-derived type/prompt fields.
      if (result.data.businessProfile) {
        result.data.businessProfile = mergeBusinessProfile(
          widgetConfigRepo.get(req.tenantId)?.businessProfile,
          result.data.businessProfile as Record<string, unknown>,
        );
      }
      const config = widgetConfigRepo.upsert(req.tenantId, result.data);
      configCache.delete(req.tenantId); companyNameCache.delete(req.tenantId); invalidateWidgetAuthCache(req.tenantId);
      res.json({ config });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Widget config patch failed');
      res.status(500).json({ error: 'Failed to update widget config' });
    }
  });


  // POST /verify-install — real install check: fetch the customer page
  // server-side (SSRF-guarded) and require BOTH the widget script tag and
  // this tenant's slug before reporting the widget as installed.
  // Server-side fetch per call (4 hops x 8s x 2MB): tenant-keyed cap
  // like website scan, not just the global per-IP budget (security7).
  const verifyInstallLimiter = createRateLimit({
    windowMs: 60_000, max: 10,
    keyFn: (req) => `verify-install:${req.tenantId || req.user?.sub || req.ip || 'unknown'}`,
  });
  router.post('/verify-install', widgetAuth || ((_req, _res, next) => next()), verifyInstallLimiter, requireJsonObject, async (req: Request, res: Response) => {
    try {
      if (!req.user?.sub) return res.status(401).json({ error: 'Authentication required' });
      // Server-side fetch on demand is an admin action, not a viewer one.
      if (!['admin', 'owner'].includes(await effectiveRole(req))) {
        return res.status(403).json({ error: 'Insufficient permissions' });
      }
      const { url, tenantId: requested } = (req.body as any) || {};
      if (typeof url !== 'string' || !url) return res.status(400).json({ error: 'url required' });
      let tenant: any = null;
      if (tenantRepo) {
        const key = typeof requested === 'string' && requested ? requested : req.tenantId;
        if (key) tenant = asyncDb && typeof tenantRepo.findByIdOrSlugAsync === 'function'
          ? await tenantRepo.findByIdOrSlugAsync(asyncDb, key)
          : tenantRepo.findById(key) || tenantRepo.findBySlug(key);
        if (!tenant) {
          const owned = await findByOwner(req.user.sub);
          tenant = owned[0] || null;
        }
        if (!tenant) return res.status(404).json({ error: 'Tenant not found' });
        if (tenant.ownerId && tenant.ownerId !== req.user.sub && req.tenantId !== tenant.id) {
          return res.status(403).json({ error: 'You do not have access to this tenant' });
        }
      }
      const slug = tenant?.slug || tenant?.id || requested;
      if (!slug) return res.status(400).json({ error: 'Tenant context required' });

      let current = url;
      let html = '';
      let status = 0;
      // One per-request resolver (ops 1153): the hop assert and the
      // pinned fetch previously resolved the same origin twice per
      // hop, the assert's DNS wait outside the 8s fetch timer.
      const resolver = createPublicUrlResolver({ lookupImpl: deps.dnsLookupImpl });
      for (let hop = 0; hop <= 3; hop++) {
        const resolved = await resolver.resolve(current);
        const controller = new AbortController();
        // Deadline covers headers AND body (slow-drip), and the
        // connection is pinned to the validated addresses.
        const timer = setTimeout(() => controller.abort(), 8000);
        try {
          const resp: any = await fetchPublicUrl(current, { redirect: 'manual', signal: controller.signal, headers: { 'User-Agent': 'BurFlow-Install-Check/1.0', Accept: 'text/html' } }, { resolved, lookupImpl: deps.dnsLookupImpl });
          status = resp.status;
          if (status >= 300 && status < 400) {
            const loc = resp.headers.get('location');
            if (!loc || hop === 3) break;
            try { await resp.body?.cancel(); } catch { /* best effort */ }
            const target = new URL(loc, current);
            // A snippet on a foreign domain the entered URL redirects
            // to does not prove install on the entered site (security3).
            if (!isAllowedRedirectTarget(new URL(url), target)) break;
            current = target.toString();
            continue;
          }
          const ctype = resp.headers.get('content-type') || '';
          if (!ctype.includes('text/html') && !ctype.includes('application/xhtml')) {
            return res.json({ installed: false, scriptFound: false, tenantFound: false, status });
          }
          const reader = resp.body?.getReader();
          if (!reader) break;
          const chunks: Uint8Array[] = [];
          let total = 0;
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            const room = 2 * 1024 * 1024 - total;
            chunks.push(value.byteLength > room ? value.subarray(0, room) : value);
            total += value.byteLength;
            if (total >= 2 * 1024 * 1024) { await reader.cancel(); break; }
          }
          html = Buffer.concat(chunks).toString('utf8');
          break;
        } finally { clearTimeout(timer); }
      }
      // Strip HTML comments first: a snippet pasted inside <!-- ... -->
      // (or left in a commented-out theme block) never executes, so it
      // must not count as installed. Likewise require an actual script
      // load (src attribute or dynamic .src assignment), not any mention
      // of the bundle path in page text. This still only proves the
      // snippet is present in the served HTML — it cannot prove the
      // launcher renders (CSP, theme JS errors, consent blockers can
      // still stop it), so copy must not claim more than that.
      // Linear comment strip (security14): the lazy regex was quadratic
      // on a 2MB page full of unclosed '<!--'.
      const liveHtml = linearRemoveHtmlComments(html);
      const scriptFound = /<script[^>]+src=["'][^"']*\/widget\/widget\.js(?:\?[^"']*)?["']/i.test(liveHtml)
        || /\.src\s*=\s*["'][^"']*\/widget\/widget\.js(?:\?[^"']*)?["']/.test(liveHtml);
      const escSlug = String(slug).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const tenantFound = new RegExp(`data-tenant-id\\s*=\\s*["']${escSlug}["']|setAttribute\\(\\s*["']data-tenant-id["']\\s*,\\s*["']${escSlug}["']|dataset\\.tenantId\\s*=\\s*["']${escSlug}["']`).test(liveHtml);
      const installed = scriptFound && tenantFound;
      // Server-derive widgetInstalled from this real verification;
      // onboarding progress PUT no longer trusts client claims.
      if (installed && primaryDb && tenant?.id) {
        try { new OnboardingProgressRepository(primaryDb).update(tenant.id, { widgetInstalled: true }); } catch { /* best effort */ }
      }
      // A verified install proves this origin is the tenant's own:
      // union-seed it (apex+www) so the widget actually works there
      // (allowedDomains class fix — verify used to report installed
      // while mint still 403'd on that origin).
      let allowedDomainsSeed: ReturnType<typeof unionSeedAllowedDomains> | null = null;
      if (installed && tenant?.id) {
        try {
          allowedDomainsSeed = unionSeedAllowedDomains(widgetConfigRepo, tenant.id, url);
          if (allowedDomainsSeed.changed) {
            configCache.delete(tenant.id); companyNameCache.delete(tenant.id);
          }
        } catch { /* best-effort */ }
      }
      res.json({
        installed, scriptFound, tenantFound, status,
        ...(allowedDomainsSeed ? {
          allowedDomains: allowedDomainsSeed.allowedDomains,
          websiteDomainAllowed: allowedDomainsSeed.websiteDomainAllowed,
        } : {}),
      });
    } catch (err: any) {
      if (err?.name === 'SsrfBlockedError' || /private|blocked/i.test(String(err?.message || ''))) {
        return res.status(400).json({ installed: false, scriptFound: false, tenantFound: false, error: 'URL is not a public address' });
      }
      createContextLogger(logger).error({ err }, 'Install verification failed');
      res.status(502).json({ installed: false, scriptFound: false, tenantFound: false, error: 'Could not fetch the page to verify installation' });
    }
  });

  router.get('/snippet', async (req: Request, res: Response) => {
    try {
      let tenantId: string | null = await raceChatMountStage(req, 'widget snippet auth', () => tryJwtAuth(req));
      if (!tenantId) {
        const token = (req.query.token as string) || req.get('x-widget-token'); // header preferred: query tokens land in access logs (security32)
        if (!token) {
          return res.status(400).json({ error: 'Widget token required' });
        }
        const origin = req.get('Origin') || req.get('Referer') || undefined;
        const payload = verifyWidgetToken(token, origin);
        if (!payload) {
          return res.status(401).json({ error: 'Invalid or expired widget token' });
        }
        tenantId = payload.tenantId;
      }
      if (!consumeWidgetTokenTenantBudget(req, res, tenantId)) return;
      // The snippet carries the public tenant identifier only; the widget
      // exchanges it for a fresh token at runtime via /api/widget/public-token,
      // so an expiring JWT is never hardcoded into the customer's site.
      // Canonical absolute base: APP_URL when configured (production
      // requires it), otherwise the origin this request arrived on. A
      // relative snippet would break on every customer site, so never
      // emit one.
      let apiUrl = '';
      const configured = (process.env.APP_URL || '').replace(/\/+$/, '');
      try {
        const parsed = new URL(configured);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') apiUrl = parsed.origin;
      } catch { /* fall through to request origin */ }
      if (!apiUrl) {
        const host = req.get('host');
        if (!host) return res.status(500).json({ error: 'APP_URL is not configured' });
        apiUrl = `${req.protocol}://${host}`;
      }
      // Escape values for safe interpolation in JS string literals
      const esc = (v: string) => v.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/</g, '\\x3c').replace(/[\r\n]/g, '');
      // Snippet must carry the slug: verify-install (and the frontend
      // install check) require data-tenant-id="<slug>", so emitting the
      // internal tenant id produced a working widget that onboarding
      // reported as not installed.
      const snippetTenant: any = tenantRepo
        ? await raceChatMountStage(req, 'widget snippet tenant', () => (asyncDb && typeof tenantRepo.findByIdOrSlugAsync === 'function'
          ? tenantRepo.findByIdOrSlugAsync(asyncDb, tenantId)
          : tenantRepo.findById(tenantId) || tenantRepo.findBySlug(tenantId)))
        : null;
      const safeTenantId = esc(snippetTenant?.slug || tenantId);
      const safeApiUrl = esc(apiUrl);
      const snippet = `<!-- BurFlow Widget -->
<script>
(function() {
  var t=document.createElement('script');t.type='text/javascript';t.async=true;
  t.src='${safeApiUrl}/widget/widget.js';
  t.setAttribute('data-tenant-id', '${safeTenantId}');
  t.setAttribute('data-api-url', '${safeApiUrl}');
  var s=document.getElementsByTagName('script')[0];s.parentNode.insertBefore(t,s);
})();
</script>
<!-- End BurFlow Widget -->`;
      res.setHeader('Content-Type', 'text/plain');
      res.send(snippet);
    } catch (err: any) {
      if (isChatMountBudgetExceeded(err)) return sendChatMountBusy(res);
      createContextLogger(logger).error({ err }, 'Snippet generation failed');
      res.status(500).json({ error: 'Failed to generate snippet' });
    }
  });

  // GET /context — Returns top knowledge snippets for the widget (public, rate-limited)
  // Used by the widget UI to surface contextual starter content.
  // Auth: same as /config — accepts a JWT (admin/owner) or a widget token (?token=...).
  router.get('/context', async (req: Request, res: Response) => {
    try {
      let tenantId: string | null = await raceChatMountStage(req, 'widget context auth', () => tryJwtAuth(req));
      if (!tenantId) {
        const token = (req.query.token as string) || req.get('x-widget-token'); // header preferred: query tokens land in access logs (security32)
        if (!token) {
          return res.status(401).json({ error: 'Authentication required' });
        }
        const origin = req.get('Origin') || req.get('Referer') || undefined;
        const payload = verifyWidgetToken(token, origin);
        if (!payload) {
          return res.status(401).json({ error: 'Invalid or expired widget token' });
        }
        tenantId = payload.tenantId;
      }

      if (!consumeWidgetTokenTenantBudget(req, res, tenantId)) return;
      // Load the widget config for greeting/company branding
      const config = await raceChatMountStage(req, 'widget context config', () => getConfigCachedAsync(tenantId));
      const businessProfile = config?.businessProfile || {};
      const systemPromptHint = typeof (businessProfile as any).systemPromptHint === 'string'
        ? (businessProfile as any).systemPromptHint
        : null;
      const surface = canonicalWidgetSurface(config || {});
      const businessType = surface.businessProfile.business_type || 'general';
      const description = typeof (businessProfile as any).description === 'string' ? (businessProfile as any).description.slice(0, 500) : null;

      const branding = await raceChatMountStage(req, 'widget bootstrap branding', () => brandingFallbackForAsync(tenantId));
      // Echo only the public identifier (slug) — never the internal
      // tenant id. A public token is mintable by anyone from the slug
      // in the embed snippet, so returning payload.tenantId here
      // resolved slug -> internal id and undid security19. A tenant
      // with no slug gets null rather than the internal id; an
      // unresolved id (demo tenants) is already the public name the
      // caller supplied.
      const contextTenant = await raceChatMountStage(req, 'widget context tenant', () => resolveTenantRecordAsync(tenantId));
      res.json({
        tenantId: contextTenant ? (contextTenant.slug || null) : tenantId,
        // security153: same read-time caps as /config — /context
        // replayed a bloated stored greeting/company name raw to
        // anyone holding a slug-minted widget token.
        companyName: publicCappedString(
          await raceChatMountStage(req, 'widget context company', () => resolveCompanyNameAsync(tenantId, config?.companyName)), 100) || null,
        greeting: publicCappedString(config?.greeting, 500) || null,
        primaryColor: resolveEffectiveWidgetColors(config || {}, branding).ownerPrimaryColor || null,
        logoUrl: publicImageUrl(config?.logoUrl) || publicImageUrl(branding.logoUrl) || null,
        starterOptions: surface.starterOptions,
        businessType,
        description,
        hasKnowledge: !!systemPromptHint,
      });
    } catch (err: any) {
      if (isChatMountBudgetExceeded(err)) return sendChatMountBusy(res);
      createContextLogger(logger).error({ err }, 'Widget context fetch failed');
      res.status(500).json({ error: 'Failed to fetch widget context' });
    }
  });

  return router;
}
