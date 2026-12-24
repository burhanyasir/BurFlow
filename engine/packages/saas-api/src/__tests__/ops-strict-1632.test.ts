/**
 * Team 7 ops (2026-12-21 16:32): VALIDATE_ENV_STRICT is honoured only
 * as exact "true" (start-prod.js), but a typo ("True"/"1"/" true ")
 * silently left preflight warn-only with no warning anywhere — the
 * operator would believe a bad env aborts startup when it does not.
 * validate-env now warns (same silently-off class as
 * REQUIRE_EMAIL_VERIFICATION). Also: /health/detailed gains ops
 * booleans so TRUST_PROXY=2 / strict / email-provider landing on the
 * live Render service is confirmable without log access (blueprint
 * file alone does not change live env). Booleans only, never values.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import { createDatabase } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';
import { ConsoleEmailProvider, setEmailProvider } from '../services/email';

// engine/scripts (CommonJS, outside the TS project)
const { validateEnv } = require('../../../../scripts/validate-env.js');

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const cleanProd: Record<string, string> = {
  NODE_ENV: 'production',
  JWT_SECRET: strong,
  WIDGET_SECRET: strong,
  INTERNAL_SYNC_KEY: strong,
  OWNER_EMAIL: 'owner@example.com',
  OWNER_PASSWORD: '$2b$10$' + 'a'.repeat(53),
  DATABASE_URL: 'postgresql://u:p@host:5432/db',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: 'test-openrouter-key',
  RESEND_API_KEY: 'test-resend-key',
  EMAIL_FROM: 'BurFlow <hello@mail.example.com>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  TRUST_PROXY: '2',
};

describe('validate-env VALIDATE_ENV_STRICT typo guard', () => {
  it('warns on silently-off values, silent on exact true/false/unset', () => {
    for (const bad of ['True', '1', ' true ', 'yes']) {
      expect(validateEnv({ ...cleanProd, VALIDATE_ENV_STRICT: bad }).warnings.join('\n'))
        .toMatch(/VALIDATE_ENV_STRICT: only the exact values/);
    }
    for (const good of ['true', 'false', undefined]) {
      const env = { ...cleanProd };
      if (good !== undefined) env.VALIDATE_ENV_STRICT = good;
      expect(validateEnv(env).warnings.join('\n')).not.toMatch(/VALIDATE_ENV_STRICT/);
      expect(validateEnv(env).errors).toEqual([]);
    }
  });
});

describe('/health/detailed ops booleans', () => {
  const TEST_DB = join(__dirname, '__test_ops_strict_1632__.db');
  let db: any;
  let app: express.Express;
  const savedEnv = { ...process.env };

  beforeAll(() => {
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
    db = createDatabase(TEST_DB);
    app = express();
    app.use('/api', createHealthRoutes(db));
  });

  afterAll(() => {
    setEmailProvider(new ConsoleEmailProvider());
    process.env = savedEnv;
    try { db.close(); } catch {}
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
  });

  async function detailed(): Promise<{ status: number; body: any }> {
    return new Promise((resolve, reject) => {
      const http = require('http');
      const server = app.listen(0, () => {
        const port = (server.address() as any).port;
        http.get({ hostname: '127.0.0.1', port, path: '/api/health/detailed' }, (res: any) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(data) }); });
        }).on('error', reject);
      });
    });
  }

  it('reports false booleans when ops env not landed, still 200', async () => {
    delete process.env.TRUST_PROXY;
    delete process.env.VALIDATE_ENV_STRICT;
    delete process.env.RESEND_API_KEY;
    delete process.env.SENDGRID_API_KEY;
    const res = await detailed();
    expect(res.status).toBe(200);
    expect(res.body.checks.ops).toEqual({
      trustProxyTwoHops: false,
      validateEnvStrict: false,
      emailProviderConfigured: false,
    });
  });

  it('flips true once env lands; no key value leaks', async () => {
    process.env.TRUST_PROXY = '2';
    process.env.VALIDATE_ENV_STRICT = 'true';
    process.env.RESEND_API_KEY = 'test-resend-key-1632';
    // Simulate the restart that installs the provider from that key:
    // health proves provider+key, env alone must not read configured.
    setEmailProvider({ send: async () => true });
    const res = await detailed();
    expect(res.body.checks.ops).toEqual({
      trustProxyTwoHops: true,
      validateEnvStrict: true,
      emailProviderConfigured: true,
    });
    expect(JSON.stringify(res.body)).not.toContain('test-resend-key-1632');
  });

  it('typo strict / wrong hops read as not-landed', async () => {
    process.env.TRUST_PROXY = '1';
    process.env.VALIDATE_ENV_STRICT = 'True';
    const res = await detailed();
    expect(res.body.checks.ops.trustProxyTwoHops).toBe(false);
    expect(res.body.checks.ops.validateEnvStrict).toBe(false);
  });
});
