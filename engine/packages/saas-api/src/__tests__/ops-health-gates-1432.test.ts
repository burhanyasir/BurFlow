/**
 * Team 7 ops (2026-12-24 14:32): env/health false-PASS hunt, next
 * slice after 12:32 (never-verifiable sender, placeholder key,
 * low-entropy encryption key). The REQUIRE_EMAIL_VERIFICATION flip
 * gate still passed two shapes where verification mail cannot work:
 *  - A mail key that is not a usable Resend key at all: a real
 *    SendGrid-shaped key (SG.…) pasted into the legacy
 *    SENDGRID_API_KEY alias (boot uses its value AS the Resend key),
 *    a wrapped paste with internal whitespace, or a quoted value.
 *    Health read emailProviderConfigured=true, preflight stayed
 *    green, lockout gate passed — every send fails provider auth.
 *  - APP_URL on a non-public host (localhost, example.com, private
 *    IP, *.internal): preflight accepted https+host, and
 *    frontendBaseUrl put that host in every verify/reset link, so
 *    delivered mail carried a link no customer can open. Flipping
 *    verification on it locks unverified users out just as surely
 *    as undeliverable mail.
 * Synthetic env only; no real secret, no env flip.
 */
import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import { createDatabase } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';
import { ConsoleEmailProvider, setEmailProvider } from '../services/email';
import { ResendEmailProvider } from '../services/resend-email';
import { frontendBaseUrl } from '../services/frontend-url';

// engine/scripts (CommonJS, outside the TS project)
const { validateEnv } = require('../../../../scripts/validate-env.js');

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const cleanProd: Record<string, string> = {
  NODE_ENV: 'production',
  JWT_SECRET: strong,
  WIDGET_SECRET: strong,
  INTERNAL_SYNC_KEY: strong,
  OWNER_EMAIL: 'owner@burflow.co',
  OWNER_PASSWORD: '$2b$10$synthetichashsynthetichashsynthetichashsynthetic12zzz',
  DATABASE_URL: 'postgres://u:p@db.burflow.co:5432/burflow',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: 'sk-or-synthetic1432',
  RESEND_API_KEY: 're_test1432synthetic',
  EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.from(
    [9, 41, 7, 200, 33, 98, 150, 4, 77, 210, 18, 64, 129, 250, 55, 88,
     12, 190, 240, 31, 66, 101, 175, 23, 134, 59, 222, 90, 143, 28, 71, 116],
  ).toString('base64'),
  TRUST_PROXY: '2',
};

describe('unusable mail key is not configured (wrong provider / wrapped / quoted)', () => {
  it('preflight errors and the lockout gate blocks the flip', () => {
    const sgOnly: Record<string, string> = { ...cleanProd, SENDGRID_API_KEY: 'SG.synthetic1432.sendgridshaped' };
    delete sgOnly.RESEND_API_KEY;
    for (const env of [
      sgOnly,
      { ...cleanProd, RESEND_API_KEY: 'SG.synthetic1432.sendgridshaped' },
      { ...cleanProd, RESEND_API_KEY: 're_test1432 synthetic' },
      { ...cleanProd, RESEND_API_KEY: '"re_test1432synthetic"' },
    ]) {
      const r = validateEnv(env);
      expect(r.errors.join('\n')).toMatch(/(RESEND_API_KEY|SENDGRID_API_KEY)/);
      expect(validateEnv({ ...env, REQUIRE_EMAIL_VERIFICATION: 'true' }).errors.join('\n'))
        .toMatch(/REQUIRE_EMAIL_VERIFICATION/);
    }
    // Clean key: flip allowed, no mail-key error.
    const clean = validateEnv({ ...cleanProd, REQUIRE_EMAIL_VERIFICATION: 'true' });
    expect(clean.errors).toEqual([]);
  });
});

describe('APP_URL on a non-public host cannot carry customer links', () => {
  it('preflight errors in production (lockout flip included)', () => {
    for (const bad of [
      'https://localhost:3000', 'https://app.localhost',
      'https://app.example.com', 'https://192.168.1.10',
      'https://10.0.0.5:8443', 'https://burflow.internal',
      'https://[::1]:3000',
    ]) {
      const r = validateEnv({ ...cleanProd, APP_URL: bad, REQUIRE_EMAIL_VERIFICATION: 'true' });
      expect(r.errors.join('\n'), bad).toMatch(/APP_URL/);
    }
    expect(validateEnv(cleanProd).errors).toEqual([]);
    // Public near-miss hostnames stay valid (no substring overreach).
    expect(validateEnv({ ...cleanProd, APP_URL: 'https://notexample.com' }).errors).toEqual([]);
    expect(validateEnv({ ...cleanProd, APP_URL: 'https://example.com.burflow.co' }).errors).toEqual([]);
  });

  it('frontendBaseUrl falls back in production, keeps localhost in dev/test', () => {
    const saved = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      for (const bad of [
        'https://localhost:3000', 'https://app.example.com',
        'https://192.168.1.10', 'https://burflow.internal',
      ]) expect(frontendBaseUrl(bad), bad).toBe('https://bur-flow.vercel.app');
      expect(frontendBaseUrl('https://bur-flow.vercel.app'))
        .toBe('https://bur-flow.vercel.app');
      expect(frontendBaseUrl('https://app.burflow.co'))
        .toBe('https://app.burflow.co');
      process.env.NODE_ENV = 'test';
      expect(frontendBaseUrl('http://localhost:5178')).toBe('http://localhost:5178');
    } finally {
      process.env.NODE_ENV = saved;
    }
  });
});

describe('/health/detailed unusable mail key reads not-configured', () => {
  const saved = { ...process.env };
  afterEach(() => {
    setEmailProvider(new ConsoleEmailProvider());
    process.env = { ...saved };
  });

  async function detailed(app: express.Express): Promise<any> {
    return new Promise((resolve, reject) => {
      const http = require('http');
      const server = app.listen(0, () => {
        const port = (server.address() as any).port;
        http.get({ hostname: '127.0.0.1', port, path: '/health/detailed' }, (res: any) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => { server.close(); resolve(JSON.parse(data)); });
        }).on('error', reject);
      });
    });
  }

  it('SendGrid-shaped / internal-whitespace key: provider installed but not configured', async () => {
    const db = createDatabase(':memory:');
    const app = express();
    app.use(createHealthRoutes(db as any));
    process.env.EMAIL_FROM = 'BurFlow <hello@mail.burflow.co>';
    delete process.env.RESEND_API_KEY;
    process.env.SENDGRID_API_KEY = 'SG.synthetic1432.sendgridshaped';
    setEmailProvider(new ResendEmailProvider('SG.synthetic1432.sendgridshaped'));
    let body = await detailed(app);
    expect(body.checks.ops.emailProviderConfigured).toBe(false);
    expect(body.checks.email.customerDeliverableSender).toBe(false);

    delete process.env.SENDGRID_API_KEY;
    process.env.RESEND_API_KEY = 're_test1432 synthetic';
    setEmailProvider(new ResendEmailProvider('re_test1432 synthetic'));
    body = await detailed(app);
    expect(body.checks.ops.emailProviderConfigured).toBe(false);
    expect(body.checks.email.customerDeliverableSender).toBe(false);

    // Real-shaped key + verifiable sender: both true again.
    process.env.RESEND_API_KEY = 're_test1432synthetic';
    setEmailProvider(new ResendEmailProvider('re_test1432synthetic'));
    body = await detailed(app);
    expect(body.checks.ops.emailProviderConfigured).toBe(true);
    expect(body.checks.email.customerDeliverableSender).toBe(true);
    db.close();
  });
});
