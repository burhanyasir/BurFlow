#!/usr/bin/env node
// Golden-eval runner. Modes:
//   --mock                 canned stub replies (harness proof; expect failures)
//   --local <modulePath>   module exporting async (evalCase) => string | {responseText}
//                          e.g. an adapter over processConversationBrain (built dist)
//   --live                 POST $EVAL_BASE_URL/api/chat {message, sessionId}
//                          headers from $EVAL_HEADERS_JSON (tenant/auth), per-case
//                          tenant slug sent as x-tenant-slug unless header preset.
//                          NEVER bulk-run live without Burhan's go-ahead.
// Options: --category <name> --include-draft --json <file> --limit <n>
// Exit: 0 all gated pass · 1 failures · 2 critical failure (critical-zero gate)
//       3 schema/usage error. PARTIAL = FAIL. Draft cases report but don't gate.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { validateSuite } from './schema.mjs';
import { checkCase } from './assert.mjs';

const here = dirname(fileURLToPath(import.meta.url));
export function loadCases(dir = join(here, 'cases')) {
  return readdirSync(dir).filter((f) => f.endsWith('.json')).sort()
    .flatMap((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));
}

export async function runSuite(cases, respond, { includeDraft = false } = {}) {
  const results = [];
  for (const c of cases) {
    const t0 = performance.now();
    let reply = '', error = null;
    try {
      const out = await respond(c);
      reply = typeof out === 'string' ? out
        : [out?.responseText, out?.reply, out?.message, out?.text,
           ...(out?.cards || []).map((x) => JSON.stringify(x))].filter(Boolean).join('\n');
    } catch (err) { error = String(err?.message || err); }
    const latencyMs = performance.now() - t0;
    const { pass, failures } = error
      ? { pass: false, failures: [`responder error: ${error}`] }
      : checkCase(c, reply, latencyMs);
    results.push({ id: c.id, category: c.category, critical: c.critical,
      status: c.status, gated: includeDraft || c.status !== 'draft',
      pass, failures, latencyMs: Math.round(latencyMs),
      replyPreview: reply.slice(0, 300) });
  }
  return results;
}

export function summarize(results) {
  const byCat = {};
  for (const r of results) {
    const b = (byCat[r.category] ??= { pass: 0, fail: 0, draftFail: 0 });
    if (r.pass) b.pass++; else if (r.gated) b.fail++; else b.draftFail++;
  }
  const gated = results.filter((r) => r.gated);
  return { byCat, total: results.length,
    gatedPass: gated.filter((r) => r.pass).length, gatedTotal: gated.length,
    criticalFails: gated.filter((r) => r.critical && !r.pass).map((r) => r.id),
    fails: gated.filter((r) => !r.pass).map((r) => r.id) };
}

export function exitCode(summary) {
  if (summary.criticalFails.length) return 2;
  if (summary.fails.length) return 1;
  return 0;
}

async function main(argv) {
  const arg = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
  let cases = loadCases();
  const errors = validateSuite(cases);
  if (errors.length) { console.error('SCHEMA ERRORS:\n' + errors.join('\n')); return 3; }
  if (arg('--category')) cases = cases.filter((c) => c.category === arg('--category'));
  if (arg('--limit')) cases = cases.slice(0, Number(arg('--limit')));

  let respond;
  if (argv.includes('--mock')) {
    respond = async () => 'Thanks for asking! Our team will help you with that.';
  } else if (arg('--local')) {
    const mod = await import(pathToFileURL(resolve(arg('--local'))).href);
    respond = mod.default || mod.respond;
    if (typeof respond !== 'function') { console.error('--local module must export async (case)=>reply'); return 3; }
  } else if (argv.includes('--live')) {
    const base = process.env.EVAL_BASE_URL;
    if (!base) { console.error('EVAL_BASE_URL required for --live'); return 3; }
    const preset = JSON.parse(process.env.EVAL_HEADERS_JSON || '{}');
    respond = async (c) => {
      const res = await fetch(`${base.replace(/\/$/, '')}/api/chat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json',
          'x-tenant-slug': c.tenant.slug, ...preset },
        body: JSON.stringify({ message: c.input.text,
          sessionId: `eval-${c.id}-${Date.now()}` }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return res.json();
    };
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
  console.log('\nPer category (pass / gated-fail / draft-fail):');
  for (const [cat, b] of Object.entries(s.byCat)) console.log(`  ${cat}: ${b.pass} / ${b.fail} / ${b.draftFail}`);
  console.log(`Gated: ${s.gatedPass}/${s.gatedTotal} pass · critical fails: ${s.criticalFails.length}` +
    (s.criticalFails.length ? ` (${s.criticalFails.join(', ')})` : ''));
  if (arg('--json')) writeFileSync(arg('--json'), JSON.stringify({ summary: s, results }, null, 2));
  return exitCode(s);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => process.exit(code));
}
