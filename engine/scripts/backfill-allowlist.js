#!/usr/bin/env node
'use strict';

/**
 * Allowlist backfill for legacy tenants (empty allowed_domains).
 *
 * DRY-RUN BY DEFAULT: prints the plan and writes nothing. Applying
 * requires BOTH --apply and ALLOWLIST_BACKFILL_APPLY=1 in the
 * environment, and is an operator decision (Burhan) — never run it
 * as part of a deploy.
 *
 * Plan per tenant with an empty allowlist:
 *   seed               candidate domains found (tenant website in
 *                      settings.business.website, onboarding
 *                      primary_website, custom_domain, or an
 *                      explicit --seed slug=domain,... override):
 *                      set allowed_domains to the seed (+ operator
 *                      app host) and allowlist_required=1.
 *   flag-owner-prompt  no candidate: leave the tenant exactly as-is
 *                      (still allow-all) and report it — flipping
 *                      allowlist_required with no domains would kill
 *                      a live embed. The dashboard banner prompts
 *                      the owner to add domains.
 * Tenants with a non-empty allowlist are skipped untouched.
 *
 * Usage:
 *   node scripts/backfill-allowlist.js [--seed slug=a.com,b.com]...
 *   node scripts/backfill-allowlist.js --fixture rows.json   (offline)
 *   ALLOWLIST_BACKFILL_APPLY=1 node scripts/backfill-allowlist.js --apply
 *
 * Reads DATABASE_URL (postgres) like db-migrate; never prints it.
 */

const fs = require('fs');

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
  const domains = new Set([host]);
  if (host.startsWith('www.')) domains.add(host.slice(4));
  else if (host.split('.').length === 2) domains.add(`www.${host}`);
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
    const current = parseAllowedDomains(row.allowedDomains);
    const base = { tenantId: row.id, slug: row.slug, name: row.name };
    if (current.length > 0) {
      plan.push({ ...base, action: 'skip-configured', current });
      continue;
    }
    const override = overrides[row.slug];
    let seed = [];
    let source = null;
    if (Array.isArray(override) && override.length > 0) {
      seed = [...new Set(override.map((d) => String(d).trim().toLowerCase()).filter(Boolean))];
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
    if (seed.length > 0) {
      plan.push({
        ...base,
        action: row.hasConfigRow === false ? 'create-config-seed' : 'seed',
        seed,
        source,
        setAllowlistRequired: true,
      });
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
  // One transaction; each seed re-checks emptiness inside the UPDATE
  // so a concurrent owner edit is never overwritten.
  await client.query('BEGIN');
  try {
    for (const item of plan) {
      if (item.action === 'seed') {
        await client.query(
          `UPDATE widget_configs
              SET allowed_domains = $1, allowlist_required = 1, updated_at = $2
            WHERE tenant_id = $3
              AND (allowed_domains IS NULL OR allowed_domains IN ('[]', ''))`,
          [JSON.stringify(item.seed), new Date().toISOString(), item.tenantId],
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

module.exports = { planBackfill, domainsForWebsite, parseAllowedDomains, parseArgs };
