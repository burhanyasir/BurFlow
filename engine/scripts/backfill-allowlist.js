#!/usr/bin/env node
'use strict';

/**
 * Allowlist backfill / repair (allowedDomains class fix).
 *
 * DRY-RUN BY DEFAULT: prints the plan and writes nothing. Applying
 * requires BOTH --apply and ALLOWLIST_BACKFILL_APPLY=1 in the
 * environment, and is an operator decision (Burhan) — never run it
 * as part of a deploy.
 *
 * Plan per tenant:
 *   seed               empty allowlist + candidate domains found
 *                      (tenant website in settings.business.website,
 *                      onboarding primary_website, custom_domain, or
 *                      an explicit --seed slug=domain,... override):
 *                      set allowed_domains to the seed (+ operator
 *                      app host) and allowlist_required=1.
 *   repair-union       non-empty allowlist that does NOT allow the
 *                      tenant's known website origin — including the
 *                      app-host-only shape a tenant created without
 *                      a website carries, which the old planner
 *                      skipped as "configured" while the store
 *                      widget 403'd. Union the candidate domains
 *                      into the current list (never remove entries)
 *                      and set allowlist_required=1.
 *   flag-owner-prompt  no candidate: leave the tenant exactly as-is
 *                      and report it — flipping allowlist_required
 *                      with no domains would kill a live embed. The
 *                      dashboard banner prompts the owner.
 * Tenants whose known website origin is already allowed (or who
 * have no website on record and a customer domain configured) are
 * skipped untouched. The dry-run plan is the lockout census.
 *
 * Usage:
 *   node scripts/backfill-allowlist.js [--seed slug=a.com,b.com]...
 *   node scripts/backfill-allowlist.js --fixture rows.json   (offline)
 *   ALLOWLIST_BACKFILL_APPLY=1 node scripts/backfill-allowlist.js --apply
 *
 * Reads DATABASE_URL (postgres) like db-migrate; never prints it.
 */

const fs = require('fs');

// Keep in sync with MULTI_PART_SUFFIXES in
// engine/packages/saas-core/src/widget/allowed-domains.ts
// (contract test compares domainsForWebsite outputs).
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

/** Canonical entry normalization mirror (normalizeDomainEntry). */
function normalizeDomainEntry(raw) {
  if (typeof raw !== 'string') return null;
  let entry = raw.trim().toLowerCase();
  if (!entry || /[?#@\s]/.test(entry)) return null;
  entry = entry.replace(/^[a-z][a-z0-9+.-]*:\/\//, '').split('/')[0];
  const wildcard = entry.startsWith('*.');
  const hostPart = wildcard ? entry.slice(2) : entry;
  if (wildcard && hostPart.includes(':')) return null;
  let host = (wildcard ? hostPart : hostPart.split(':')[0]).replace(/\.$/, '');
  if (!host) return null;
  if (/[^\x00-\x7f]/.test(host)) {
    try { host = new URL(`https://${host}`).hostname.toLowerCase().replace(/\.$/, ''); } catch { return null; }
  }
  const valid = host === 'localhost'
    || (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) && host.split('.').every((n) => Number(n) <= 255))
    || /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host);
  if (!valid || host.length > 253) return null;
  if (wildcard && (host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host))) return null;
  return wildcard ? `*.${host}` : host;
}

function normalizeDomains(list) {
  const out = [];
  for (const item of Array.isArray(list) ? list : []) {
    const clean = normalizeDomainEntry(item);
    if (clean && !out.includes(clean)) out.push(clean);
  }
  return out;
}

function matchesAllowlist(host, domains) {
  if (!host) return false;
  return normalizeDomains(domains).some((d) => {
    if (d.startsWith('*.')) {
      const suffix = d.slice(1);
      return host.length > suffix.length && host.endsWith(suffix);
    }
    return host === d;
  });
}

/** Bare-host allowlist entries for a website value; [] if unusable. */
function domainsForWebsite(websiteUrl, appHost) {
  if (typeof websiteUrl !== 'string' || !websiteUrl.trim()) return [];
  let host;
  try {
    const raw = websiteUrl.trim();
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return [];
    host = url.hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return [];
  }
  if (!host || host === 'localhost' || /^\d+\.\d+\.\d+\.\d+$/.test(host)) return [];
  // Mirror of saas-core widget/allowed-domains.ts domainsForWebsite
  // (contract-tested): apex+www twin for the registrable domain,
  // including multi-part suffixes; deeper subdomains exact.
  const labels = host.split('.');
  const registrable = labels.length >= 2 && MULTI_PART_SUFFIXES.has(labels.slice(-2).join('.')) ? 3 : 2;
  const domains = new Set([host]);
  if (labels.length === registrable) domains.add(`www.${host}`);
  else if (labels.length === registrable + 1 && labels[0] === 'www') domains.add(labels.slice(1).join('.'));
  if (appHost) domains.add(appHost);
  return [...domains];
}

function appHostFromEnv(env = process.env) {
  if (!env.APP_URL) return null;
  try {
    const host = new URL(env.APP_URL).hostname.toLowerCase().replace(/\.$/, '');
    return host && host !== 'localhost' ? host : null;
  } catch {
    return null;
  }
}

function parseAllowedDomains(raw) {
  if (Array.isArray(raw)) return raw.filter((d) => typeof d === 'string' && d.trim());
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.filter((d) => typeof d === 'string' && d.trim());
    } catch { /* fall through */ }
  }
  return [];
}

function websiteFromSettings(settings) {
  let parsed = settings;
  if (typeof settings === 'string') {
    try { parsed = JSON.parse(settings); } catch { return undefined; }
  }
  const website = parsed && typeof parsed === 'object' ? parsed.business?.website : undefined;
  return typeof website === 'string' && website.trim() ? website : undefined;
}

/**
 * Pure planner. rows: [{ id, slug, name, settings, customDomain,
 * allowedDomains (array|json|null), allowlistRequired,
 * primaryWebsite, hasConfigRow }]
 * overrides: { [slug]: string[] } explicit operator seed domains.
 */
function planBackfill(rows, { appHost = null, overrides = {} } = {}) {
  const plan = [];
  for (const row of rows) {
    const current = normalizeDomains(parseAllowedDomains(row.allowedDomains));
    const base = { tenantId: row.id, slug: row.slug, name: row.name };
    const override = overrides[row.slug];
    let seed = [];
    let source = null;
    if (Array.isArray(override) && override.length > 0) {
      seed = normalizeDomains(override);
      if (appHost && !seed.includes(appHost)) seed.push(appHost);
      source = 'operator-override';
    } else {
      const candidates = [
        ['tenant-website', websiteFromSettings(row.settings)],
        ['onboarding-website', row.primaryWebsite],
        ['custom-domain', row.customDomain],
      ];
      for (const [label, value] of candidates) {
        seed = domainsForWebsite(value, appHost);
        if (seed.length > 0) { source = label; break; }
      }
    }
    const customerSeed = seed.filter((d) => d !== appHost);
    const websiteAllowed = customerSeed.length > 0
      && customerSeed.every((d) => matchesAllowlist(d, current));
    if (current.length > 0 && (customerSeed.length === 0 || websiteAllowed)) {
      // Configured, and either no known website to repair against
      // or the known website origin is already allowed. An
      // app-host-only list with a known website falls through to
      // repair-union below — that shape is the lockout census.
      const appOnly = current.every((d) => d === appHost);
      if (!appOnly || customerSeed.length === 0) {
        plan.push({ ...base, action: 'skip-configured', current });
        continue;
      }
    }
    if (seed.length > 0 && customerSeed.length > 0) {
      if (current.length === 0) {
        plan.push({
          ...base,
          action: row.hasConfigRow === false ? 'create-config-seed' : 'seed',
          seed,
          source,
          setAllowlistRequired: true,
        });
      } else {
        const union = [...current];
        for (const d of seed) if (!union.includes(d)) union.push(d);
        plan.push({
          ...base,
          action: 'repair-union',
          current,
          seed: union.slice(0, 20),
          additions: seed.filter((d) => !current.includes(d)),
          source,
          setAllowlistRequired: true,
          note: 'known website origin not allowed; union repair, no entries removed',
        });
      }
    } else if (current.length > 0) {
      plan.push({ ...base, action: 'skip-configured', current });
    } else if (row.allowlistRequired === true || row.allowlistRequired === 1) {
      plan.push({ ...base, action: 'already-required-empty', note: 'fail-closed already; owner must add a domain' });
    } else {
      plan.push({ ...base, action: 'flag-owner-prompt', note: 'no website on record; left allow-all, dashboard banner prompts owner' });
    }
  }
  return plan;
}

function parseArgs(argv) {
  const args = { apply: false, fixture: null, overrides: {} };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--apply') args.apply = true;
    else if (arg === '--fixture') args.fixture = argv[++i];
    else if (arg === '--seed') {
      const spec = argv[++i] || '';
      const eq = spec.indexOf('=');
      if (eq <= 0) throw new Error(`--seed expects slug=domain[,domain...], got: ${spec}`);
      args.overrides[spec.slice(0, eq)] = spec.slice(eq + 1).split(',').map((d) => d.trim()).filter(Boolean);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return args;
}

const SELECT_SQL = `
  SELECT t.id, t.slug, t.name, t.settings, t.custom_domain AS "customDomain",
         w.allowed_domains AS "allowedDomains",
         w.allowlist_required AS "allowlistRequired",
         (w.id IS NOT NULL) AS "hasConfigRow",
         o.primary_website AS "primaryWebsite"
    FROM tenants t
    LEFT JOIN widget_configs w ON w.tenant_id = t.id
    LEFT JOIN onboarding_progress o ON o.tenant_id = t.id
   ORDER BY t.created_at`;

async function applyPlan(client, plan) {
  // One transaction; each write re-reads the current row inside the
  // transaction and unions, so a concurrent owner edit is never
  // overwritten or removed.
  await client.query('BEGIN');
  try {
    for (const item of plan) {
      if (item.action === 'seed' || item.action === 'repair-union') {
        const fresh = await client.query(
          'SELECT allowed_domains FROM widget_configs WHERE tenant_id = $1 FOR UPDATE',
          [item.tenantId],
        );
        if (!fresh.rows || fresh.rows.length === 0) continue;
        const currentNow = normalizeDomains(parseAllowedDomains(fresh.rows[0].allowed_domains));
        const union = [...currentNow];
        for (const d of item.seed) if (!union.includes(d)) union.push(d);
        await client.query(
          `UPDATE widget_configs
              SET allowed_domains = $1, allowlist_required = 1, updated_at = $2
            WHERE tenant_id = $3`,
          [JSON.stringify(union.slice(0, 20)), new Date().toISOString(), item.tenantId],
        );
      } else if (item.action === 'create-config-seed') {
        await client.query(
          `INSERT INTO widget_configs (id, tenant_id, company_name, allowed_domains, allowlist_required, widget_paused, created_at, updated_at)
           VALUES ($1, $2, $3, $4, 1, 0, $5, $5)
           ON CONFLICT (tenant_id) DO NOTHING`,
          [require('crypto').randomUUID(), item.tenantId, item.name || 'My Company',
           JSON.stringify(item.seed), new Date().toISOString()],
        );
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const appHost = appHostFromEnv();
  let rows;
  let client = null;
  if (args.fixture) {
    rows = JSON.parse(fs.readFileSync(args.fixture, 'utf8'));
  } else {
    const { connectPg, loadLocalEnvFile } = require('./migrate-core');
    loadLocalEnvFile();
    const url = (process.env.DATABASE_URL || '').trim() || undefined;
    if (!url || !url.startsWith('postgres')) {
      console.error('backfill-allowlist: DATABASE_URL is not set (expected a postgres:// URL), or use --fixture');
      process.exit(1);
    }
    client = await connectPg(url);
    const result = await client.query(SELECT_SQL);
    rows = result.rows;
  }
  const plan = planBackfill(rows, { appHost, overrides: args.overrides });
  const counts = {};
  for (const item of plan) counts[item.action] = (counts[item.action] || 0) + 1;
  console.log(JSON.stringify({ dryRun: !args.apply, counts, plan }, null, 2));

  if (!args.apply) {
    console.error('backfill-allowlist: DRY RUN — nothing written. Apply needs --apply AND ALLOWLIST_BACKFILL_APPLY=1 (operator decision).');
  } else if (process.env.ALLOWLIST_BACKFILL_APPLY !== '1') {
    console.error('backfill-allowlist: --apply refused: set ALLOWLIST_BACKFILL_APPLY=1 to confirm. Nothing written.');
    process.exitCode = 1;
  } else if (!client) {
    console.error('backfill-allowlist: --apply with --fixture is refused. Nothing written.');
    process.exitCode = 1;
  } else {
    await applyPlan(client, plan);
    console.error('backfill-allowlist: applied.');
  }
  if (client && typeof client.end === 'function') await client.end();
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`backfill-allowlist: ${err.message}`);
    process.exit(1);
  });
}

module.exports = { planBackfill, domainsForWebsite, parseAllowedDomains, parseArgs, normalizeDomainEntry, matchesAllowlist, applyPlan };
