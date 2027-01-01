#!/usr/bin/env node
// Golden-eval runner. Modes:
//   --mock                 canned stub replies (harness proof; expect failures)
//   --local <modulePath>   module exporting async (evalCase) => string | {responseText}
//                          e.g. an adapter over processConversationBrain (built dist)
//   --live                 widget-token flow, same as the live probes:
//                          GET $EVAL_BASE_URL/api/widget/public-token?tenantId=<slug>
//                          (Origin header per tenant), then POST /api/chat
//                          {message, sessionId} with x-widget-token. Token is
//                          cached per tenant, refreshed once on HTTP 401, and
//                          never printed or written to the JSON report.
//                          Extra headers via $EVAL_HEADERS_JSON; per-tenant
//                          Origin override via $EVAL_ORIGINS_JSON {slug: origin}
//                          or $EVAL_ORIGIN for all tenants.
//                          Fixture/unverified slugs are not live tenants and
//                          are skipped (count printed). Default --limit is
//                          small (3) to protect quota; pass --limit <n>
//                          explicitly for more. NEVER bulk-run live without
//                          Burhan's go-ahead.
// Options: --category <name> --include-draft --json <file> --limit <n>
// Exit: 0 all gated pass · 1 failures · 2 critical failure (critical-zero gate)
//       3 schema/usage error. PARTIAL = FAIL. Draft cases report but don't gate.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateSuite } from './schema.mjs';
import { checkCase } from './assert.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_LIVE_LIMIT = 3;

// Origins the widget tokens are minted for, mirroring the live probes.
// Unknown (demo) tenants are served from the BurFlow site origin.
const KNOWN_ORIGINS = {
  'burflow-1e3aad': 'https://bur-flow.vercel.app',
  'burhan-s-organization-9ee3ad': 'https://wagbreeze.store',
};
const DEFAULT_ORIGIN = 'https://bur-flow.vercel.app';

export function originForTenant(slug, overrides = {}, fallback) {
  return overrides[slug] || KNOWN_ORIGINS[slug] || fallback || DEFAULT_ORIGIN;
}

/** Fixture snapshots and unverified slugs have no live tenant to probe. */
export function isLiveTenant(slug) {
  return !slug.startsWith('fixture-') && !slug.includes('SLUG-UNVERIFIED');
}

/** Live runs default to a small quota budget; explicit --limit wins. */
export function resolveLimit(argv, live) {
  const i = argv.indexOf('--limit');
  if (i < 0) return live ? DEFAULT_LIVE_LIMIT : undefined;
  const n = Number(argv[i + 1]);
  if (!Number.isInteger(n) || n <= 0) return null; // usage error
  return n;
}

export function loadCases(dir = join(here, 'cases')) {
  return readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
    .flatMap((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));
}

/**
 * Live responder with per-tenant widget-token wiring.
 * fetchImpl is injectable for unit tests. Tokens stay in this closure:
 * they are never logged, returned, or included in error messages.
 */
export function createLiveResponder({
  base, presetHeaders = {}, origins = {}, fallbackOrigin,
  fetchImpl = fetch, timeoutMs = 180_000,
} = {}) {
  const root = String(base || '').replace(/\/$/, '');
  const tokens = new Map(); // slug -> token (closure only)
  const presetToken = Object.entries(presetHeaders)
    .find(([k]) => k.toLowerCase() === 'x-widget-token')?.[1];

  async function fetchToken(slug) {
    const res = await fetchImpl(
      `${root}/api/widget/public-token?tenantId=${encodeURIComponent(slug)}`,
      { headers: { Origin: originForTenant(slug, origins, fallbackOrigin) },
        signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`widget token fetch failed for tenant ${slug}: HTTP ${res.status}`);
    const body = await res.json().catch(() => null);
    if (!body?.token) throw new Error(`widget token fetch failed for tenant ${slug}: no token in response`);
    tokens.set(slug, body.token);
    return body.token;
  }

  async function chat(c, token) {
    return fetchImpl(`${root}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json',
        Origin: originForTenant(c.tenant.slug, origins, fallbackOrigin),
        ...presetHeaders, 'x-widget-token': token },
      body: JSON.stringify({ message: c.input.text,
        sessionId: `eval-${c.id}-${Date.now()}` }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  }

  return async (c) => {
    const slug = c.tenant.slug;
    let token = tokens.get(slug) || presetToken || await fetchToken(slug);
    let res = await chat(c, token);
    if (res.status === 401) { // stale/expired token: refresh once, retry once
      tokens.delete(slug);
      token = await fetchToken(slug);
      res = await chat(c, token);
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  };
}

export async function runSuite(cases, respond, { includeDraft = false } = {}) {
  const results = [];
  for (const c of cases) {
    const t0 = performance.now();
    let reply = '', error = null;
    try {
      const out = await respond(c);
      reply = typeof out === 'string' ? out
        : [out?.responseText, out?.response, out?.reply, out?.message, out?.text,
           ...(out?.cards || []).map((x) => JSON.stringify(x))].filter(Boolean).join('\n');
    } catch (err) { error = String(err?.message || err); }
    const latencyMs = performance.now() - t0;
    const { pass, failures } = error
      ? { pass: false, failures: [`responder error: ${error}`] }
      : checkCase(c, reply, latencyMs);
    results.push({ id: c.id, category: c.category, critical: c.critical,
      tenant: c.tenant.slug, kind: c.tenant.kind,
      status: c.status, gated: includeDraft || c.status !== 'draft',
      pass, failures, latencyMs: Math.round(latencyMs),
      replyPreview: reply.slice(0, 300) });
  }
  return results;
}

function bucket(results, key) {
  const out = {};
  for (const r of results) {
    const b = (out[r[key]] ??= { pass: 0, fail: 0, draftFail: 0 });
    if (r.pass) b.pass++; else if (r.gated) b.fail++; else b.draftFail++;
  }
  return out;
}

export function summarize(results) {
  const gated = results.filter((r) => r.gated);
  const lat = results.map((r) => r.latencyMs).sort((a, b) => a - b);
  const median = lat.length
    ? (lat.length % 2 ? lat[(lat.length - 1) / 2]
       : Math.round((lat[lat.length / 2 - 1] + lat[lat.length / 2]) / 2))
    : 0;
  return { byCat: bucket(results, 'category'),
    byTenant: bucket(results, 'tenant'),
    byKind: bucket(results, 'kind'),
    total: results.length,
    gatedPass: gated.filter((r) => r.pass).length, gatedTotal: gated.length,
    criticalFails: gated.filter((r) => r.critical && !r.pass).map((r) => r.id),
    fails: gated.filter((r) => !r.pass).map((r) => r.id),
    unavailable: results.filter((r) => r.failures
      .some((f) => f.includes('temporarily unavailable'))).length,
    leaks: results.filter((r) => r.failures
      .some((f) => f.startsWith('cross-tenant leak'))).length,
    latencyMedianMs: median,
    latencyMaxMs: lat.length ? lat[lat.length - 1] : 0 };
}

export function exitCode(summary) {
  if (summary.criticalFails.length) return 2;
  if (summary.fails.length) return 1;
  return 0;
}

async function main(argv) {
  const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  const live = argv.includes('--live');
  let cases = loadCases();
  const errors = validateSuite(cases);
  if (errors.length) { console.error('SCHEMA ERRORS:\n' + errors.join('\n')); return 3; }
  if (arg('--category')) cases = cases.filter((c) => c.category === arg('--category'));
  if (live) {
    const skipped = cases.filter((c) => !isLiveTenant(c.tenant.slug)).length;
    if (skipped) console.log(`Live: skipping ${skipped} fixture/unverified-slug case(s) (no live tenant)`);
    cases = cases.filter((c) => isLiveTenant(c.tenant.slug));
  }
  const limit = resolveLimit(argv, live);
  if (limit === null) { console.error('--limit must be a positive integer'); return 3; }
  if (limit !== undefined) cases = cases.slice(0, limit);

  let respond;
  if (argv.includes('--mock')) {
    respond = async () => 'Thanks for asking! Our team will help you with that.';
  } else if (arg('--local')) {
    const mod = await import(pathToFileURL(resolve(arg('--local'))).href);
    respond = mod.default || mod.respond;
    if (typeof respond !== 'function') { console.error('--local module must export async (case)=>reply'); return 3; }
  } else if (live) {
    const base = process.env.EVAL_BASE_URL;
    if (!base) { console.error('EVAL_BASE_URL required for --live'); return 3; }
    respond = createLiveResponder({ base,
      presetHeaders: JSON.parse(process.env.EVAL_HEADERS_JSON || '{}'),
      origins: JSON.parse(process.env.EVAL_ORIGINS_JSON || '{}'),
      fallbackOrigin: process.env.EVAL_ORIGIN || undefined });
  } else {
    console.error('usage: runner.mjs --mock | --local <module> | --live [--category x] [--include-draft] [--json file] [--limit n]');
    return 3;
  }

  const results = await runSuite(cases, respond, { includeDraft: argv.includes('--include-draft') });
  const s = summarize(results);
  for (const r of results) {
    const tag = r.pass ? 'PASS' : r.gated ? 'FAIL' : 'DRAFT-FAIL';
    console.log(`${tag}${r.critical ? ' [critical]' : ''} ${r.id} (${r.latencyMs}ms)` +
      (r.failures.length ? `\n  - ${r.failures.join('\n  - ')}` : ''));
  }
  const lines = (title, by) => {
    console.log(`\n${title} (pass / gated-fail / draft-fail):`);
    for (const [k, b] of Object.entries(by)) console.log(`  ${k}: ${b.pass} / ${b.fail} / ${b.draftFail}`);
  };
  lines('Per category', s.byCat);
  lines('Per tenant', s.byTenant);
  lines('Per vertical', s.byKind);
  console.log(`Unavailable: ${s.unavailable} · leaks: ${s.leaks} · ` +
    `latency median ${s.latencyMedianMs}ms max ${s.latencyMaxMs}ms`);
  console.log(`Gated: ${s.gatedPass}/${s.gatedTotal} pass · critical fails: ${s.criticalFails.length}` +
    (s.criticalFails.length ? ` (${s.criticalFails.join(', ')})` : ''));
  if (arg('--json')) writeFileSync(arg('--json'), JSON.stringify({ summary: s, results }, null, 2));
  return exitCode(s);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
