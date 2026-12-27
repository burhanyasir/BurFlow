/**
 * Ops sup0432 Team7 (2026-12-27): backend env parity — NEXT silent
 * no-op class after frontend VITE_* parity (0353). Audit: every var
 * documented on a backend deploy surface (root + engine
 * .env.example incl. commented lines, render.yaml, all four compose
 * files, Dockerfiles) vs vars backend code actually reads
 * (process.env.X / process.env['X'] / env.X, dynamic WHOP_* families
 * expanded). Real findings, all operator-sets-it-nothing-happens:
 *  - SENDGRID_FROM_EMAIL passed by engine/docker-compose.yml and
 *    docker-compose.prod.yml, read by NO code. Sender chain is
 *    EMAIL_FROM > MAILER_FROM_EMAIL > RESEND_FROM_EMAIL
 *    (saas-core mailer fromEnv); an operator setting the SendGrid
 *    name in compose kept the resend.dev default sender silently.
 *  - EMAIL_PROVIDER passed by engine/docker-compose.yml (default
 *    SENDGRID) and engine/docker-compose.dev.yml (CONSOLE), read by
 *    NO code. Provider is chosen by SMTP host/port, else
 *    RESEND_API_KEY / legacy SENDGRID_API_KEY, else console — the
 *    switch an operator flips to force console/SendGrid does nothing.
 *  - MAILER_FROM_EMAIL / RESEND_FROM_EMAIL ARE read (legacy sender
 *    aliases) but documented nowhere — undiscoverable, same family
 *    as the undocumented PostHog switch in 0353.
 *  - SAAS_PORT comment in engine/.env.example called it the
 *    "internal port (do not change)"; it is the compose HOST port
 *    interpolation (${SAAS_PORT:-3457}:3000), safe to change.
 * WHOP_PLAN_* / WHOP_CHECKOUT_* are dynamically read
 * (saas-core whop-plans) — alive, checkout POSTPONED untouched.
 * Fix is docs/compose parity only: dead assignments out, aliases
 * documented, no env value echoed, no code behaviour change.
 * This suite locks documented == read so the class cannot return.
 */
// @ts-nocheck
import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// engine/packages/saas-api/src/__tests__ -> repo root
const root = join(here, '..', '..', '..', '..', '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === '__tests__') continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|js|mjs|cjs)$/.test(name) && !/\.test\./.test(name)) out.push(p);
  }
  return out;
}

// Vars backend code actually reads.
const readVars = new Set();
const codeFiles = [
  ...walk(join(root, 'engine/packages')),
  ...walk(join(root, 'engine/scripts')),
  ...walk(join(root, 'lib')),
  join(root, 'server.js'),
];
for (const file of codeFiles) {
  const src = readFileSync(file, 'utf8');
  for (const m of src.matchAll(/process\.env\.([A-Z][A-Z0-9_]*)/g)) readVars.add(m[1]);
  for (const m of src.matchAll(/process\.env\[['"]([A-Z][A-Z0-9_]*)['"]\]/g)) readVars.add(m[1]);
  for (const m of src.matchAll(/\benv\.([A-Z][A-Z0-9_]{2,})/g)) readVars.add(m[1]);
  // Dynamic families: process.env[`WHOP_PLAN_${tier}_${interval}`] etc.
  for (const pre of ['WHOP_CHECKOUT', 'WHOP_PLAN', 'WHOP_VARIANT']) {
    if (src.includes(pre + '_${')) {
      for (const tier of ['STARTER', 'PRO', 'ADVANCED'])
        for (const iv of ['MONTHLY', 'YEARLY']) readVars.add(`${pre}_${tier}_${iv}`);
    }
  }
}
// Read by compose itself (host-port interpolation), not by code.
const composeRead = new Set(['SAAS_PORT']);

function documented(p) {
  const txt = read(p);
  const s = new Set();
  for (const m of txt.matchAll(/^\s*#?\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/gm)) s.add(m[1]);
  for (const m of txt.matchAll(/^\s*-\s*key:\s*([A-Z][A-Z0-9_]*)/gm)) s.add(m[1]);
  for (const m of txt.matchAll(/^\s*(?:ARG|ENV)\s+([A-Z][A-Z0-9_]*)/gm)) s.add(m[1]);
  for (const m of txt.matchAll(/^\s*-\s*([A-Z][A-Z0-9_]*)=/gm)) s.add(m[1]);
  return new Set([...s].filter((v) => !v.startsWith('VITE_'))); // VITE_* locked by ops0353
}

const surfaces = [
  '.env.example',
  'engine/.env.example',
  'render.yaml',
  'docker-compose.yml',
  'docker-compose.prod.yml',
  'engine/docker-compose.yml',
  'engine/docker-compose.dev.yml',
  'Dockerfile',
  'engine/Dockerfile',
  'engine/Dockerfile.saas-api',
  'engine/Dockerfile.frontend',
  'engine/Dockerfile.mock',
  'engine/Dockerfile.widget',
];

describe('ops0432 backend env parity', () => {
  it('audit sanity: read set is the real backend surface', () => {
    expect(readVars.size).toBeGreaterThan(100);
    for (const v of ['EMAIL_FROM', 'RESEND_API_KEY', 'DATABASE_URL', 'WHOP_PLAN_PRO_MONTHLY'])
      expect(readVars.has(v), v).toBe(true);
  });

  for (const surface of surfaces) {
    it(`${surface}: every documented var is read (no silent no-op)`, () => {
      const dead = [...documented(surface)].filter(
        (v) => !readVars.has(v) && !composeRead.has(v),
      );
      expect(dead.sort()).toEqual([]);
    });
  }

  it('dead sender/provider switches are not assigned on any surface', () => {
    for (const surface of surfaces) {
      const d = documented(surface);
      expect(d.has('SENDGRID_FROM_EMAIL'), surface).toBe(false);
      expect(d.has('EMAIL_PROVIDER'), surface).toBe(false);
    }
  });

  it('sender stays settable where the dead name was removed', () => {
    for (const surface of ['engine/docker-compose.yml', 'docker-compose.prod.yml'])
      expect(documented(surface).has('EMAIL_FROM'), surface).toBe(true);
  });

  it('read legacy sender aliases are documented in engine/.env.example', () => {
    const d = documented('engine/.env.example');
    expect(readVars.has('MAILER_FROM_EMAIL')).toBe(true);
    expect(readVars.has('RESEND_FROM_EMAIL')).toBe(true);
    expect(d.has('MAILER_FROM_EMAIL')).toBe(true);
    expect(d.has('RESEND_FROM_EMAIL')).toBe(true);
  });

  it('SAAS_PORT is documented as the compose host port it actually is', () => {
    expect(read('engine/docker-compose.yml')).toContain('${SAAS_PORT:-3457}:3000');
    const line = read('engine/.env.example')
      .split('\n')
      .find((l) => l.includes('SAAS_PORT='));
    expect(line).toBeTruthy();
    expect(line.toLowerCase()).toContain('host');
  });
});
