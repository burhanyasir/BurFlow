import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import { readFileSync } from 'node:fs';
import { createDatabase } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';
import { OPTIONAL_WARN_ENV_VARS, optionalEnvMissingCount } from '../utils/env-config';

// Team7 OPS 0032 (2026-12-28): a whitespace-only optional env value
// ("   ", pasted blank/newline in a dashboard) counted as CONFIGURED
// on every runtime honesty surface — boot optional-env warning
// (index.ts raw truthiness), /health/detailed
// ops.optionalEnvMissingCount (comment already said "unset/blank"),
// and the owner overview Whop readiness counts (Boolean(raw)).
// Consumers do not trim these: PIPELINE_URL "   " fetches
// "   /api/internal/sync-config", WHOP_WEBHOOK_SECRET "   " HMACs
// with spaces so every webhook refuses, checkout/plan values are
// unusable — yet health said nothing missing and owner overview
// could say whop.ready true. scripts/validate-env.js already
// trims (get()), so preflight warned "not set" while runtime
// claimed configured: parity broken. Blank must read missing
// everywhere; a real value with surrounding whitespace still
// counts as set (fixing the dashboard value is validate-env's
// separate surrounding-whitespace warning class).

async function request(app: express.Express, path: string): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method: 'GET' }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => data += c);
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(data) }); });
      });
      r.on('error', reject);
      r.end();
    });
  });
}

describe('optional env blank = missing (ops 0032)', () => {
  let savedEnv: Record<string, string | undefined> = {};
  beforeEach(() => { savedEnv = { ...process.env }; });
  afterEach(() => { process.env = savedEnv as NodeJS.ProcessEnv; });

  it('whitespace-only values count missing, real values count set', () => {
    const allSet: NodeJS.ProcessEnv = {};
    for (const { key } of OPTIONAL_WARN_ENV_VARS) allSet[key] = 'configured-value';
    expect(optionalEnvMissingCount(allSet)).toBe(0);

    const blanks: NodeJS.ProcessEnv = { ...allSet };
    blanks.APP_URL = '   ';
    blanks.PIPELINE_URL = '\t\n ';
    blanks.WHOP_WEBHOOK_SECRET = ' ';
    expect(optionalEnvMissingCount(blanks)).toBe(3);

    const empty: NodeJS.ProcessEnv = { ...allSet, APP_URL: '' };
    expect(optionalEnvMissingCount(empty)).toBe(1);

    // Surrounding whitespace around a real value is still set here;
    // validate-env separately warns to fix the dashboard value.
    const padded: NodeJS.ProcessEnv = { ...allSet, APP_URL: '  https://example.com  ' };
    expect(optionalEnvMissingCount(padded)).toBe(0);
  });

  it('/health/detailed reports whitespace-only optional vars as missing (count only)', async () => {
    for (const { key } of OPTIONAL_WARN_ENV_VARS) process.env[key] = 'configured-value';
    process.env.APP_URL = '   ';
    process.env.WHOP_WEBHOOK_SECRET = '\n';
    const db = createDatabase(':memory:');
    const app = express();
    app.use(createHealthRoutes(db as any));
    const detailed = await request(app, '/health/detailed');
    expect(detailed.body.checks.ops.optionalEnvMissingCount).toBe(2);
    expect(JSON.stringify(detailed.body)).not.toContain('configured-value');
    db.close();
  });

  it('boot warning and owner Whop readiness use the same blank rule, not raw truthiness', () => {
    const index = readFileSync(new URL('../index.ts', import.meta.url), 'utf8');
    expect(index).not.toMatch(/OPTIONAL_WARN_ENV_VARS[^\n]*\n\s*if \(!process\.env\[key\]\)/);
    expect(index).toContain('isEnvValueConfigured(process.env[key])');

    const owner = readFileSync(new URL('../routes/owner-admin.ts', import.meta.url), 'utf8');
    expect(owner).not.toContain('Boolean(process.env[`WHOP_CHECKOUT_${k}`])');
    expect(owner).not.toContain('Boolean(process.env[`WHOP_PLAN_${k}`])');
    expect(owner).not.toContain('Boolean(process.env.WHOP_WEBHOOK_SECRET)');
    expect(owner).toContain('isEnvValueConfigured(process.env.WHOP_WEBHOOK_SECRET)');
  });
});
