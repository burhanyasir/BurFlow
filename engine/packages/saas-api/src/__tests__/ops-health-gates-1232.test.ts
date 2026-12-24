/**
 * Team 7 ops (2026-12-24 12:32): env-gate false-PASS hunt, next slice.
 * Reproduced on base 1455aab5 (ship 1101 + Brain145/146):
 *  - Sender on a reserved/example or platform domain
 *    (hello@mail.example.com, hello@burflow.example,
 *    hello@burflow.onrender.com) read customerDeliverableSender=true
 *    in health + preflight, and passed the verification-lockout
 *    gate — yet that domain can never be verified in Resend (no DNS
 *    control / RFC 2606 reserved), so flipping
 *    REQUIRE_EMAIL_VERIFICATION on it locks unverified users out
 *    with mail the provider rejects on every send.
 *  - A placeholder mail key (the .env.example shape re_xxxx…,
 *    changeme) read emailProviderConfigured=true and preflight
 *    stayed green — every send fails provider auth.
 *  - A low-entropy DATA_SOURCE_ENCRYPTION_KEY (all-same-byte /
 *    sequential) preflighted silently as fully configured.
 * Synthetic env only; no real secret, no env flip.
 */
import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import { createDatabase } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';
import {
  ConsoleEmailProvider, isCustomerDeliverableSender, isPlaceholderMailKey,
  setEmailProvider,
} from '../services/email';
import { ResendEmailProvider } from '../services/resend-email';

// engine/scripts (CommonJS, outside the TS project)
const { validateEnv } = require('../../../../scripts/validate-env.js');

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const cleanProd: Record<string, string> = {
  NODE_ENV: 'production',
  JWT_SECRET: strong,
  WIDGET_SECRET: strong,
  INTERNAL_SYNC_KEY: strong,
  OWNER_EMAIL: 'owner@example.com',
  OWNER_PASSWORD: '$2b$12$' + 'a'.repeat(53),
  DATABASE_URL: 'postgres://user:pass@host/db',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: 'test-openrouter-key',
  RESEND_API_KEY: 're_test1232synthetic',
  EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.from(
    [9, 41, 7, 200, 33, 98, 150, 4, 77, 210, 18, 64, 129, 250, 55, 88,
     12, 190, 240, 31, 66, 101, 175, 23, 134, 59, 222, 90, 143, 28, 71, 116],
  ).toString('base64'),
  TRUST_PROXY: '2',
};

describe('reserved/platform sender domains are not customer-deliverable', () => {
  it('rejects domains that can never be verified in Resend', () => {
    for (const v of [
      'hello@example.com', 'BurFlow <hello@mail.example.com>',
      'hello@example.org', 'hello@sub.example.net', 'hello@example.co.uk',
      'hello@burflow.example', 'hello@x.invalid', 'hello@x.test',
      'hello@x.local', 'hello@x.localhost', 'hello@x.internal',
      'hello@burflow.onrender.com', 'hello@bur-flow.vercel.app',
      'hello@burflow.netlify.app', 'hello@burflow.herokuapp.com',
      'hello@burhan.github.io', 'hello@burflow.pages.dev',
      'hello@onboarding.resend.dev',
    ]) expect(isCustomerDeliverableSender(v), v).toBe(false);
  });

  it('keeps verifiable domains deliverable (no substring overreach)', () => {
    for (const v of [
      'BurFlow <hello@mail.burflow.co>', 'hello@notexample.com',
      'hello@myexample.com', 'hello@example.com.burflow.co',
      'hello@burflow.co.uk', 'hello@send.burflow.app',
    ]) expect(isCustomerDeliverableSender(v), v).toBe(true);
  });

  it('preflight warns and the lockout gate blocks the flip on such a sender', () => {
    const env = { ...cleanProd, EMAIL_FROM: 'BurFlow <hello@mail.example.com>' };
    expect(validateEnv(env).warnings.join('\n')).toMatch(/EMAIL_FROM/);
    expect(validateEnv({ ...env, REQUIRE_EMAIL_VERIFICATION: 'true' }).errors.join('\n'))
      .toMatch(/REQUIRE_EMAIL_VERIFICATION/);
    // Clean sender + key: flip allowed, no EMAIL_FROM warning.
    const clean = validateEnv({ ...cleanProd, REQUIRE_EMAIL_VERIFICATION: 'true' });
    expect(clean.errors).toEqual([]);
    expect(clean.warnings.join('\n')).not.toMatch(/EMAIL_FROM/);
  });
});

describe('placeholder mail key is not configured', () => {
  it('flags placeholder shapes, passes synthetic real-shaped keys', () => {
    for (const v of ['re_xxxxxxxxxxxx', 'changeme', 'your-resend-api-key',
      'replace-me-please', 're_placeholder_key', 'xxxxxxxxxxxx'])
      expect(isPlaceholderMailKey(v), v).toBe(true);
    for (const v of ['re_test1232synthetic', 'test-resend-key', strong])
      expect(isPlaceholderMailKey(v), v).toBe(false);
  });

  it('preflight errors in production and lockout gate treats it as no key', () => {
    const env = { ...cleanProd, RESEND_API_KEY: 're_xxxxxxxxxxxx' };
    expect(validateEnv(env).errors.join('\n')).toMatch(/RESEND_API_KEY.*placeholder/);
    expect(validateEnv({ ...env, REQUIRE_EMAIL_VERIFICATION: 'true' }).errors.join('\n'))
      .toMatch(/REQUIRE_EMAIL_VERIFICATION/);
  });
});

describe('low-entropy encryption key warns in preflight', () => {
  it('all-same-byte and sequential keys warn; random-shaped does not', () => {
    for (const weak of [Buffer.alloc(32, 7).toString('base64'), 'a'.repeat(64),
      Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1)).toString('base64')]) {
      const r = validateEnv({ ...cleanProd, DATA_SOURCE_ENCRYPTION_KEY: weak });
      expect(r.warnings.join('\n'), weak).toMatch(/DATA_SOURCE_ENCRYPTION_KEY.*low-entropy/);
      expect(r.errors.join('\n')).not.toMatch(/DATA_SOURCE_ENCRYPTION_KEY/);
    }
    expect(validateEnv(cleanProd).warnings.join('\n'))
      .not.toMatch(/DATA_SOURCE_ENCRYPTION_KEY/);
  });
});

describe('/health/detailed placeholder key + reserved sender read false', () => {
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

  it('placeholder key: provider installed but not configured; reserved sender not deliverable', async () => {
    const db = createDatabase(':memory:');
    const app = express();
    app.use(createHealthRoutes(db as any));
    delete process.env.SENDGRID_API_KEY;
    process.env.EMAIL_FROM = 'BurFlow <hello@mail.example.com>';
    process.env.RESEND_API_KEY = 're_xxxxxxxxxxxx';
    setEmailProvider(new ResendEmailProvider('re_xxxxxxxxxxxx'));
    let body = await detailed(app);
    expect(body.checks.ops.emailProviderConfigured).toBe(false);
    expect(body.checks.email.customerDeliverableSender).toBe(false);

    // Real-shaped key + verifiable sender: both true again.
    process.env.EMAIL_FROM = 'BurFlow <hello@mail.burflow.co>';
    process.env.RESEND_API_KEY = 're_test1232synthetic';
    setEmailProvider(new ResendEmailProvider('re_test1232synthetic'));
    body = await detailed(app);
    expect(body.checks.ops.emailProviderConfigured).toBe(true);
    expect(body.checks.email.customerDeliverableSender).toBe(true);
    db.close();
  });
});
