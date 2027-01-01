import {
  domainsForWebsite, matchesAllowlist, normalizeAllowedDomains,
  originHost, unionAllowedDomains,
} from '@conversation-engine/saas-core';
import type { WidgetConfigRepository } from '@conversation-engine/saas-core';
import { appOriginDomain, invalidateWidgetAuthCache } from '../middleware/auth';

/**
 * Union-seed a tenant's own website origin into its widget
 * allowedDomains (allowedDomains class fix, 2027-01-01 audit).
 *
 * Every domain-establishing event — tenant website change,
 * onboarding website, agency customDomain, website scan/crawl
 * start, verify-install success — calls this so the tenant can
 * never lock itself out of its own origin. The old seeding only ran
 * while the list was empty/app-host-only, so a store domain that
 * arrived after any other entry existed was silently never added
 * (WagBreeze shape: preview 200, store 403).
 *
 * Union only: existing owner entries are never removed. Best-effort
 * by contract — callers wrap in try/catch so seeding never fails the
 * primary write; the response fields let the dashboard banner a
 * mismatch instead of failing silently.
 *
 * Pre-hijack note: website/onboarding/scan seeding while unverified
 * follows the existing core-onboarding model (security34/49) — the
 * claim purge (security138) resets the allowlist to app-host-only
 * and clears website seeds (security140), so a squatter plant does
 * not survive the mailbox owner's claim. Agency customDomain keeps
 * its own verified-only claim gate (security49/139).
 */
export interface AllowedDomainsSeedResult {
  allowedDomains: string[];
  /** Host of the website that was seeded, or null if unusable. */
  websiteDomain: string | null;
  /** True when the website host may embed the widget now. */
  websiteDomainAllowed: boolean;
  changed: boolean;
}

export function unionSeedAllowedDomains(
  widgetConfigRepo: WidgetConfigRepository,
  tenantId: string,
  websiteUrl: unknown,
): AllowedDomainsSeedResult {
  const seeded = domainsForWebsite(websiteUrl, appOriginDomain());
  const websiteDomain = typeof websiteUrl === 'string'
    ? originHost(/^[a-z][a-z0-9+.-]*:\/\//i.test(websiteUrl.trim())
      ? websiteUrl.trim()
      : `https://${websiteUrl.trim()}`)
    : null;
  const existing = widgetConfigRepo.get(tenantId);
  const current = normalizeAllowedDomains(existing?.allowedDomains);
  if (seeded.length === 0) {
    return {
      allowedDomains: current,
      websiteDomain,
      websiteDomainAllowed: websiteDomain ? matchesAllowlist(websiteDomain, current) : false,
      changed: false,
    };
  }
  const next = unionAllowedDomains(current, seeded);
  const changed = next.length !== current.length
    || next.some((d, i) => d !== current[i]);
  if (changed) {
    widgetConfigRepo.upsert(tenantId, { allowedDomains: next });
    invalidateWidgetAuthCache(tenantId);
  }
  return {
    allowedDomains: next,
    websiteDomain,
    websiteDomainAllowed: websiteDomain ? matchesAllowlist(websiteDomain, next) : false,
    changed,
  };
}
