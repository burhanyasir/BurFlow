/**
 * Team 7 ops (2026-12-21 18:32): every production guard keys on exact
 * NODE_ENV === 'production', so a near-miss ("Production",
 * " production ", "prod") silently disabled ALL of them — including
 * this preflight, which therefore said nothing. validate-env now
 * errors on the near-miss. Also: health ops booleans mirror runtime
 * parsing (numeric TRUST_PROXY spellings of 2 count as landed;
 * whitespace-only email key counts as not configured).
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
  OWNER_PASSWORD: '$2b$12$abcdefghijklmnopqrstuuVzvzvzvzvzvzvzvzvzvzvzvzvzvzzzz',
  DATABASE_URL: 'postgres://user:pass@host/db',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: 'test-openrouter-key',
  RESEND_API_KEY: 'test-resend-key',
  EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  TRUST_PROXY: '2',
};

describe('validate-env NODE_ENV near-miss guard', () => {
  it('errors on near-miss production values', () => {
    for (const bad of ['Production', 'PRODUCTION', ' production ', 'prod', 'Prod']) {
      const { errors } = validateEnv({ ...cleanProd, NODE_ENV: bad });
      expect(errors.join('\n')).toMatch(/NODE_ENV: only the exact value "production"/);
    }
  });

  it('silent on exact production and on genuine non-production', () => {
    expect(validateEnv(cleanProd).errors).toEqual([]);
    for (const ok of ['development', 'test', undefined]) {
      const env = { ...cleanProd };
      if (ok === undefined) delete env.NODE_ENV; else env.NODE_ENV = ok;
      expect(validateEnv(env).errors.join('\n')).not.toMatch(/NODE_ENV/);
    }
  });
});

describe('/health/detailed ops booleans mirror runtime parsing', () => {
  const TEST_DB = join(__dirname, '__test_ops_nodeenv_1832__.db');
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

  async function detailed(): Promise<any> {
    return new Promise((resolve, reject) => {
      const http = require('http');
      const server = app.listen(0, () => {
        const port = (server.address() as any).port;
        http.get({ hostname: '127.0.0.1', port, path: '/api/health/detailed' }, (res: any) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => { server.close(); resolve(JSON.parse(data)); });
        }).on('error', reject);
      });
    });
  }

  it('numeric spellings of 2 read as landed, whitespace key as not configured', async () => {
    for (const spelling of ['2', '02', '2.0', '+2', ' 2 ']) {
      process.env.TRUST_PROXY = spelling;
      process.env.RESEND_API_KEY = '   ';
      delete process.env.SENDGRID_API_KEY;
      const body = await detailed();
      expect(body.checks.ops.trustProxyTwoHops).toBe(true);
      expect(body.checks.ops.emailProviderConfigured).toBe(false);
    }
    // Provider installed (post-restart) + real key = configured;
    // whitespace key above stayed false even though env was "set".
    setEmailProvider({ send: async () => true });
    process.env.RESEND_API_KEY = 'test-key-1832';
    expect((await detailed()).checks.ops.emailProviderConfigured).toBe(true);
    process.env.RESEND_API_KEY = '   ';
    expect((await detailed()).checks.ops.emailProviderConfigured).toBe(false);
    process.env.TRUST_PROXY = 'true';
    const body = await detailed();
    expect(body.checks.ops.trustProxyTwoHops).toBe(false);
  });
});
