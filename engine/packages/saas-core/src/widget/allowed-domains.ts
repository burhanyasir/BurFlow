/**
 * Canonical widget allowed-domains module (allowedDomains class fix,
 * 2027-01-01 audit): ONE normalizer / matcher / seeder / gate shared by
 * the auth middleware, the widget routes, the repository write path
 * and (as a contract-tested CJS mirror) the backfill script. The five
 * drifting copies this replaces disagreed on trailing-dot origins,
 * wildcard ports and multi-part-suffix www twins, and seeding only
 * ran while the list was empty/app-host-only — so a tenant whose real
 * store domain arrived later (custom domain, scan, website change)
 * locked itself out of its own origin while the dashboard preview
 * (operator app host) kept working and masked the failure.
 *
 * Stored form is a bare host string: `example.com`, `www.example.com`,
 * `shop.example.com`, `*.example.com`, `localhost`, or an IPv4 literal.
 * Scheme, path and port are never stored; matching is exact-host for
 * plain entries and any-depth-subdomain (not apex) for `*.` entries.
 */

export const MAX_ALLOWED_DOMAINS = 20;

const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;
const IPV4_RE = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * Common multi-part public suffixes (registrable domain is three
 * labels, not two). Embedded instead of a new dependency: the list
 * only decides whether a www twin is seeded, and a miss degrades to
 * the old exact-host behaviour, never to over-allowing.
 */
const MULTI_PART_SUFFIXES = new Set([
  'ac.uk', 'co.uk', 'gov.uk', 'ltd.uk', 'me.uk', 'net.uk', 'nhs.uk',
  'org.uk', 'plc.uk', 'police.uk', 'sch.uk',
  'asn.au', 'com.au', 'edu.au', 'gov.au', 'id.au', 'net.au', 'org.au',
  'ac.nz', 'co.nz', 'govt.nz', 'net.nz', 'org.nz', 'school.nz',
  'co.za', 'gov.za', 'net.za', 'org.za', 'web.za',
  'com.br', 'gov.br', 'net.br', 'org.br',
  'com.cn', 'gov.cn', 'net.cn', 'org.cn',
  'com.hk', 'gov.hk', 'net.hk', 'org.hk',
  'ac.in', 'co.in', 'firm.in', 'gen.in', 'gov.in', 'ind.in', 'net.in', 'org.in',
  'ac.jp', 'co.jp', 'go.jp', 'ne.jp', 'or.jp',
  'co.kr', 'go.kr', 'ne.kr', 'or.kr',
  'com.mx', 'gob.mx', 'org.mx',
  'com.sg', 'gov.sg', 'net.sg', 'org.sg',
  'com.tr', 'gov.tr', 'net.tr', 'org.tr',
  'com.tw', 'gov.tw', 'net.tw', 'org.tw',
  'ac.id', 'co.id', 'go.id', 'net.id', 'or.id', 'sch.id', 'web.id',
  'com.my', 'gov.my', 'net.my', 'org.my',
  'com.ph', 'gov.ph', 'net.ph', 'org.ph',
  'com.pk', 'gov.pk', 'net.pk', 'org.pk',
  'com.ar', 'gob.ar', 'net.ar', 'org.ar',
  'com.co', 'gov.co', 'net.co', 'org.co',
  'com.eg', 'gov.eg', 'net.eg', 'org.eg',
  'com.ng', 'gov.ng', 'net.ng', 'org.ng',
  'com.pl', 'gov.pl', 'net.pl', 'org.pl',
  'com.ru', 'net.ru', 'org.ru',
  'com.ua', 'gov.ua', 'net.ua', 'org.ua',
  'com.vn', 'gov.vn', 'net.vn', 'org.vn',
  'ac.th', 'co.th', 'go.th', 'net.th', 'or.th',
  'com.bd', 'gov.bd', 'net.bd', 'org.bd',
  'com.np', 'gov.np', 'net.np', 'org.np',
  'com.lk', 'gov.lk', 'net.lk', 'org.lk',
  'co.il', 'gov.il', 'net.il', 'org.il',
  'com.sa', 'gov.sa', 'net.sa', 'org.sa',
  'com.ae', 'gov.ae', 'net.ae', 'org.ae',
  'co.ke', 'go.ke', 'ne.ke', 'or.ke',
  'com.gh', 'gov.gh', 'net.gh', 'org.gh',
]);

function isValidHost(host: string): boolean {
  if (host === 'localhost') return true;
  if (host.length === 0 || host.length > 253) return false;
  if (IPV4_RE.test(host)) {
    return host.split('.').every((part) => Number(part) <= 255);
  }
  return HOST_RE.test(host);
}

/** Punycode a possibly-unicode host via URL parsing; null if unusable. */
function punycodeHost(host: string): string | null {
  try {
    return new URL(`https://${host}`).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return null;
  }
}

/**
 * Normalize one allowlist entry to its canonical stored form, or null
 * when it can never match a real origin (query/userinfo, wildcard
 * with a port, garbage labels). Accepts the shapes owners paste:
 * scheme, path, trailing slash/dot, port (plain entries), uppercase,
 * unicode/IDN (stored as punycode, which is what Origin carries).
 */
export function normalizeDomainEntry(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let entry = raw.trim().toLowerCase();
  if (!entry) return null;
  // Query/fragment/userinfo have no place in a host entry; the old
  // write path rejected them and the read path silently never
  // matched — one answer now: invalid.
  if (/[?#@\s]/.test(entry)) return null;
  entry = entry.replace(/^[a-z][a-z0-9+.-]*:\/\//, '');
  entry = entry.split('/')[0];
  const wildcard = entry.startsWith('*.');
  const hostPart = wildcard ? entry.slice(2) : entry;
  // A wildcard with a port (`*.example.com:8443`) was stored by
  // legacy rows and never matched any host. Reject it everywhere.
  if (wildcard && hostPart.includes(':')) return null;
  let host = (wildcard ? hostPart : hostPart.split(':')[0]).replace(/\.$/, '');
  if (!host) return null;
  if (/[^\x00-\x7f]/.test(host)) {
    const puny = punycodeHost(host);
    if (!puny) return null;
    host = puny;
  }
  if (!isValidHost(host)) return null;
  // `*.localhost` / `*.1.2.3.4` are meaningless; plain forms only.
  if (wildcard && (host === 'localhost' || IPV4_RE.test(host))) return null;
  return wildcard ? `*.${host}` : host;
}

/** Normalize + dedupe a list, dropping entries that can never match. */
export function normalizeAllowedDomains(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const clean = normalizeDomainEntry(item);
    if (clean && !out.includes(clean)) out.push(clean);
  }
  return out;
}

/**
 * Hostname from an Origin/Referer value. Trailing dot stripped (the
 * auth guard used to refuse `https://shop.example.com.` while the
 * widget route gate allowed it — same answer everywhere now).
 */
export function originHost(raw: string | null | undefined): string | null {
  if (!raw || raw === 'null') return null;
  try {
    const host = new URL(raw).hostname.toLowerCase().replace(/\.$/, '');
    return host || null;
  } catch {
    return null;
  }
}

/** Exact-host / wildcard-subdomain match of one host vs the list. */
export function matchesAllowlist(host: string | null, allowedDomains: unknown): boolean {
  if (!host || !Array.isArray(allowedDomains)) return false;
  const cleanHost = host.toLowerCase().replace(/\.$/, '');
  return allowedDomains.some((entry) => {
    const d = normalizeDomainEntry(entry);
    if (!d) return false;
    if (d.startsWith('*.')) {
      const suffix = d.slice(1); // ".example.com"
      return cleanHost.length > suffix.length && cleanHost.endsWith(suffix);
    }
    return cleanHost === d;
  });
}

/**
 * Allowlist entries for a tenant's own website: the host itself, plus
 * its apex/www twin when the host IS the registrable domain (or its
 * www form) — including multi-part suffixes (`example.co.uk` seeds
 * `www.example.co.uk`; the old label-count heuristic treated it as a
 * deeper subdomain and www visitors got 403). A deeper subdomain
 * (`shop.example.com`, `store.myshopify.com`) stays exact: seeding
 * its parent would trust origins the tenant may not control.
 * Returns [] for unparseable / non-http(s) / localhost / IP input —
 * seeding must never invent a customer domain.
 */
export function domainsForWebsite(websiteUrl: unknown, appHost?: string | null): string[] {
  if (typeof websiteUrl !== 'string' || !websiteUrl.trim()) return [];
  let host: string;
  try {
    const raw = websiteUrl.trim();
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return [];
    host = url.hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return [];
  }
  if (!host || host === 'localhost' || IPV4_RE.test(host) || !isValidHost(host)) return [];
  const labels = host.split('.');
  const registrableLabels = labels.length >= 2
    && MULTI_PART_SUFFIXES.has(labels.slice(-2).join('.')) ? 3 : 2;
  const domains = new Set<string>([host]);
  if (labels.length === registrableLabels) {
    domains.add(`www.${host}`);
  } else if (labels.length === registrableLabels + 1 && labels[0] === 'www') {
    domains.add(labels.slice(1).join('.'));
  }
  const app = normalizeDomainEntry(appHost);
  if (app && app !== 'localhost' && !app.startsWith('*.')) domains.add(app);
  return [...domains];
}

/**
 * Union new seed domains into the current list — never remove an
 * existing entry. This is the self-lockout fix: a later website /
 * custom-domain / scan event ADDS its origin even when the list
 * already holds other domains (the old empty/app-host-only condition
 * silently no-opped). Cap-aware: the new own-origin entries are
 * guaranteed a slot; overflow drops the oldest non-new entries first
 * (seeded entries age out before recently added ones).
 */
export function unionAllowedDomains(
  current: unknown,
  additions: unknown,
  cap: number = MAX_ALLOWED_DOMAINS,
): string[] {
  const existing = normalizeAllowedDomains(current);
  const fresh = normalizeAllowedDomains(additions)
    .filter((d) => !existing.includes(d));
  if (fresh.length === 0) return existing.slice(0, cap);
  const room = Math.max(0, cap - fresh.length);
  const kept = existing.length > room ? existing.slice(existing.length - room) : existing;
  return [...kept, ...fresh].slice(0, cap);
}

export interface WidgetOriginConfig {
  allowedDomains?: unknown;
  allowlistRequired?: unknown;
  widgetPaused?: unknown;
  /** Stored allowed_domains was corrupt/wrong-shape (repository flag). */
  allowedDomainsInvalid?: unknown;
}

export type WidgetOriginVerdict =
  | { ok: true }
  | { ok: false; status: number; error: string; code: string };

/**
 * The one public-widget origin gate (auth guard + widget routes).
 *
 * - Paused refuses everything.
 * - Corrupt stored config fails closed with a coded 503 — never
 *   allow-all, never a bare 500.
 * - Empty list: required tenants 403; legacy tenants allow-all
 *   unless legacyDeny (operator migration mode) — both mounts now
 *   honour it, the route gate used to diverge.
 * - Configured list: missing/unparseable origin or non-matching
 *   host 403. The operator app host (dashboard preview) is allowed
 *   implicitly at gate time, so preview works even when the stored
 *   list predates an APP_URL change; a stale stored app host is
 *   just an ordinary entry the owner can remove.
 */
export function evaluateWidgetOrigin(
  config: WidgetOriginConfig | null | undefined,
  origin: string | null | undefined,
  opts: { legacyDeny?: boolean; appHost?: string | null } = {},
): WidgetOriginVerdict {
  if (config?.widgetPaused === true) {
    return { ok: false, status: 403, error: 'Widget is paused', code: 'WIDGET_PAUSED' };
  }
  if (config?.allowedDomainsInvalid === true) {
    return { ok: false, status: 503, error: 'Widget configuration unavailable', code: 'WIDGET_CONFIG_INVALID' };
  }
  const allowed = normalizeAllowedDomains(config?.allowedDomains);
  const host = originHost(origin);
  const app = normalizeDomainEntry(opts.appHost);
  if (allowed.length === 0) {
    if (config?.allowlistRequired === true || opts.legacyDeny === true) {
      // Preview from the operator app itself still works for a
      // required-but-unconfigured tenant; every customer origin
      // stays refused until a domain is added.
      if (host && app && host === app) return { ok: true };
      return { ok: false, status: 403, error: 'Domain not allowed', code: 'ALLOWLIST_NOT_CONFIGURED' };
    }
    return { ok: true };
  }
  if (!host) {
    return { ok: false, status: 403, error: 'Domain not allowed', code: 'DOMAIN_NOT_ALLOWED' };
  }
  if (app && host === app) return { ok: true };
  if (!matchesAllowlist(host, allowed)) {
    return { ok: false, status: 403, error: 'Domain not allowed', code: 'DOMAIN_NOT_ALLOWED' };
  }
  return { ok: true };
}

/** True when the list holds at least one non-operator-app domain. */
export function hasCustomerDomain(
  allowedDomains: unknown,
  appHost?: string | null,
): boolean {
  const app = normalizeDomainEntry(appHost);
  return normalizeAllowedDomains(allowedDomains)
    .some((d) => d !== app);
}
