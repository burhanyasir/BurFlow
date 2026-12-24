/**
 * Team 7 ops (2026-12-24 10:32): health/preflight false-PASS audit.
 * Reproduced on live base c585fd7d (PR #214 code):
 *  - ops-nodeenv-1832 + ops-strict-1632 already FAILED (whitespace
 *    NODE_ENV slipped the near-miss guard; health email boolean had
 *    drifted from the env-landed contract the test pinned).
 *  - All-zero DATA_SOURCE_ENCRYPTION_KEY read "configured"/valid.
 *  - customerDeliverableSender read true with no provider installed
 *    and with a stale pre-restart sender; verification lockout
 *    preflight missed the no-mail-key combination.
 * Synthetic env only; no real secret, no env flip.
 */
import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import { createDatabase } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';
import { ConsoleEmailProvider, setEmailProvider } from '../services/email';
import { ResendEmailProvider } from '../services/resend-email';
import { encryptionKeyStatus, encryptConnectionString } from '../services/db-connector';

// engine/scripts (CommonJS, outside the TS project)
const { validateEnv, isValidEncryptionKey } = require('../../../../scripts/validate-env.js');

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
  RESEND_API_KEY: 'test-resend-key',
  EMAIL_FROM: 'BurFlow <hello@mail.example.com>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.from(Array.from({ length: 32 }, (_, i) => i + 1)).toString('base64'),
  TRUST_PROXY: '2',
};

describe('validate-env false-PASS closures', () => {
  it('whitespace/case NODE_ENV near-miss errors (raw comparison)', () => {
    for (const bad of [' production ', 'Production', 'prod']) {
      expect(validateEnv({ ...cleanProd, NODE_ENV: bad }).errors.join('\n'))
        .toMatch(/NODE_ENV: only the exact value "production"/);
    }
    expect(validateEnv(cleanProd).errors).toEqual([]);
  });

  it('all-zero encryption key is invalid in preflight and runtime', () => {
    for (const zero of ['0'.repeat(64), Buffer.alloc(32).toString('base64')]) {
      expect(isValidEncryptionKey(zero)).toBe(false);
      expect(encryptionKeyStatus(zero)).toBe('invalid');
      expect(validateEnv({ ...cleanProd, DATA_SOURCE_ENCRYPTION_KEY: zero }).errors.join('\n'))
        .toMatch(/DATA_SOURCE_ENCRYPTION_KEY: set but invalid/);
    }
    process.env.DATA_SOURCE_ENCRYPTION_KEY = '0'.repeat(64);
    expect(() => encryptConnectionString('postgres://u:p@h/db')).toThrow(/invalid/);
    delete process.env.DATA_SOURCE_ENCRYPTION_KEY;
  });

  it('verification lockout errors when no mail key, even with good EMAIL_FROM', () => {
    const env = { ...cleanProd, REQUIRE_EMAIL_VERIFICATION: 'true' };
    delete (env as any).RESEND_API_KEY;
    expect(validateEnv(env).errors.join('\n')).toMatch(/REQUIRE_EMAIL_VERIFICATION/);
    // With key + deliverable sender the flip is allowed by preflight.
    expect(validateEnv({ ...cleanProd, REQUIRE_EMAIL_VERIFICATION: 'true' }).errors).toEqual([]);
  });
});

describe('/health/detailed email proof is provider+key+actual sender', () => {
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

  it('env-only (no provider) and stale-sender states read false; post-restart reads true', async () => {
    const db = createDatabase(':memory:');
    const app = express();
    app.use(createHealthRoutes(db as any));
    process.env.TRUST_PROXY = '2';
    process.env.RESEND_API_KEY = 'test-key-1032';
    delete process.env.SENDGRID_API_KEY;
    process.env.EMAIL_FROM = 'BurFlow <hello@mail.example.com>';

    // Key+sender in env but console provider (no restart): not proof.
    setEmailProvider(new ConsoleEmailProvider());
    let body = await detailed(app);
    expect(body.checks.ops.emailProviderConfigured).toBe(false);
    expect(body.checks.email.customerDeliverableSender).toBe(false);
    expect(body.checks.ops.trustProxyTwoHops).toBe(true);

    // Provider captured onboarding sender at boot, env edited after:
    // health must judge the actual sender, not the edited env.
    process.env.EMAIL_FROM = 'BurFlow <onboarding@resend.dev>';
    setEmailProvider(new ResendEmailProvider('test-key-1032'));
    process.env.EMAIL_FROM = 'BurFlow <hello@mail.example.com>';
    body = await detailed(app);
    expect(body.checks.ops.emailProviderConfigured).toBe(true);
    expect(body.checks.email.customerDeliverableSender).toBe(false);

    // Post-restart with verified-domain sender: both true, no leak.
    setEmailProvider(new ResendEmailProvider('test-key-1032'));
    body = await detailed(app);
    expect(body.checks.ops.emailProviderConfigured).toBe(true);
    expect(body.checks.email.customerDeliverableSender).toBe(true);
    expect(JSON.stringify(body)).not.toContain('test-key-1032');
    expect(JSON.stringify(body)).not.toContain('mail.example.com');
    db.close();
  });
});
