/**
 * Team 7 ops gates (2026-12-21): code-readiness for the env steps only
 * Burhan can do — Resend verified domain, DATA_SOURCE_ENCRYPTION_KEY,
 * alert probing. No env is flipped here; these pin that the code
 * detects each degraded state loudly instead of failing silently.
 *  - validate-env: unset/malformed EMAIL_FROM, verification lockout
 *    trap, silently-off flag values, key-format mirror, split mail
 *  - encryptionKeyStatus: missing/invalid/configured, never the value
 *  - /health/detailed ops booleans (no values) + readiness unchanged
 *  - EMAIL_FROM whitespace trim in both mail stacks
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import { createDatabase, MailerService } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';
import { encryptionKeyStatus, encryptConnectionString, decryptConnectionString } from '../services/db-connector';
import { ResendEmailProvider } from '../services/resend-email';
import { ConsoleEmailProvider, setEmailProvider } from '../services/email';

// engine/scripts (CommonJS, outside the TS project)
const { validateEnv, isValidEncryptionKey } = require('../../../../scripts/validate-env.js');

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const prodEnv = {
  NODE_ENV: 'production',
  JWT_SECRET: strong,
  WIDGET_SECRET: strong,
  INTERNAL_SYNC_KEY: strong,
  OWNER_EMAIL: 'owner@example.com',
  OWNER_PASSWORD: '$2b$10$abcdefghijklmnopqrstuvzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz',
  DATABASE_URL: 'postgres://db.example.com:5432/burflow',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: 'test-key',
  RESEND_API_KEY: 'test-key',
};

describe('validate-env ops gates', () => {
  it('warns when EMAIL_FROM is unset (falls back to owner-only resend.dev)', () => {
    const { warnings } = validateEnv(prodEnv);
    expect(warnings.join('\n')).toMatch(/EMAIL_FROM: unset, malformed, on resend\.dev/);
  });

  it('warns when EMAIL_FROM is malformed, silent when on a real domain', () => {
    expect(validateEnv({ ...prodEnv, EMAIL_FROM: 'not an email' }).warnings.join('\n'))
      .toMatch(/EMAIL_FROM/);
    expect(validateEnv({ ...prodEnv, EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>' }).warnings.join('\n'))
      .not.toMatch(/EMAIL_FROM/);
  });

  it('errors on REQUIRE_EMAIL_VERIFICATION=true with undeliverable sender (lockout trap)', () => {
    const { errors } = validateEnv({
      ...prodEnv,
      REQUIRE_EMAIL_VERIFICATION: 'true',
      EMAIL_FROM: 'BurFlow <onboarding@resend.dev>',
    });
    expect(errors.join('\n')).toMatch(/REQUIRE_EMAIL_VERIFICATION.*locked out/);
    // Same flag with a deliverable sender is fine.
    expect(validateEnv({
      ...prodEnv,
      REQUIRE_EMAIL_VERIFICATION: 'true',
      EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
    }).errors).toEqual([]);
  });

  it('warns that non-exact flag values leave enforcement off', () => {
    for (const value of ['True', '1', 'yes', ' true ']) {
      expect(validateEnv({ ...prodEnv, REQUIRE_EMAIL_VERIFICATION: value }).warnings.join('\n'))
        .toMatch(/REQUIRE_EMAIL_VERIFICATION: only the exact values/);
    }
    expect(validateEnv({ ...prodEnv, REQUIRE_EMAIL_VERIFICATION: 'false' }).warnings.join('\n'))
      .not.toMatch(/REQUIRE_EMAIL_VERIFICATION: only/);
  });

  it('warns on malformed EMAIL_REPLY_TO / SALES_NOTIFY_EMAIL and stale SMTP split', () => {
    const { warnings } = validateEnv({
      ...prodEnv,
      EMAIL_REPLY_TO: 'not-an-email',
      SALES_NOTIFY_EMAIL: 'a@example.com, b@example.com',
      MAILER_SMTP_HOST: 'smtp.example.com',
      MAILER_SMTP_PORT: '587',
    });
    expect(warnings.join('\n')).toMatch(/EMAIL_REPLY_TO: set but not a single valid/);
    expect(warnings.join('\n')).toMatch(/SALES_NOTIFY_EMAIL: set but not a single valid/);
    expect(warnings.join('\n')).toMatch(/MAILER_SMTP_HOST: set — lead-alert mail uses SMTP/);
  });

  it('encryption-key check mirrors the runtime parser', () => {
    expect(isValidEncryptionKey(Buffer.alloc(32, 7).toString('base64'))).toBe(true);
    expect(isValidEncryptionKey(Buffer.alloc(32, 7).toString('base64url'))).toBe(true);
    expect(isValidEncryptionKey('a'.repeat(64))).toBe(true); // hex
    // Internal whitespace (wrapped paste): old Buffer-only check passed
    // this, the runtime parser rejects it — preflight must reject too.
    const wrapped = `${Buffer.alloc(32, 7).toString('base64').slice(0, 20)} ${Buffer.alloc(32, 7).toString('base64').slice(20)}`;
    expect(isValidEncryptionKey(wrapped)).toBe(false);
    expect(isValidEncryptionKey('g'.repeat(64))).toBe(false);
    expect(isValidEncryptionKey('short')).toBe(false);
    expect(validateEnv({ ...prodEnv, DATA_SOURCE_ENCRYPTION_KEY: wrapped }).errors.join('\n'))
      .toMatch(/DATA_SOURCE_ENCRYPTION_KEY: set but invalid/);
  });
});

describe('encryptionKeyStatus', () => {
  it('reports missing/invalid/configured without exposing the value', () => {
    expect(encryptionKeyStatus(undefined)).toBe('missing');
    expect(encryptionKeyStatus('  ')).toBe('missing');
    expect(encryptionKeyStatus('not-a-key')).toBe('invalid');
    expect(encryptionKeyStatus(Buffer.alloc(32, 3).toString('base64'))).toBe('configured');
    expect(encryptionKeyStatus('b'.repeat(64))).toBe('configured');
  });

  it('round-trips only under the same key (rotation orphans stored strings)', () => {
    const keyA = Buffer.alloc(32, 1).toString('base64');
    const keyB = Buffer.alloc(32, 2).toString('base64');
    const stored = encryptConnectionString('postgres://u:p@db.example.com/app', keyA);
    expect(decryptConnectionString(stored, keyA)).toBe('postgres://u:p@db.example.com/app');
    expect(() => decryptConnectionString(stored, keyB)).toThrow(/wrong key or corrupted/);
  });
});

describe('EMAIL_FROM trim in both mail stacks', () => {
  const saved = process.env.EMAIL_FROM;
  afterAll(() => {
    if (saved === undefined) delete process.env.EMAIL_FROM;
    else process.env.EMAIL_FROM = saved;
  });

  it('ResendEmailProvider trims a pasted sender', () => {
    process.env.EMAIL_FROM = '  BurFlow <hello@mail.burflow.co>\n';
    const provider = new ResendEmailProvider('test-key');
    expect((provider as any).from).toBe('BurFlow <hello@mail.burflow.co>');
  });

  it('MailerService.fromEnv trims and falls back when blank', () => {
    expect(MailerService.fromEnv({
      EMAIL_FROM: '  hello@mail.burflow.co ',
      RESEND_API_KEY: 'test-key',
    } as NodeJS.ProcessEnv).fromEmail).toBe('hello@mail.burflow.co');
    expect(MailerService.fromEnv({
      EMAIL_FROM: '   ',
      RESEND_API_KEY: 'test-key',
    } as NodeJS.ProcessEnv).fromEmail).toBe('BurFlow <onboarding@resend.dev>');
  });
});

describe('/health/detailed ops-gate booleans', () => {
  const TEST_DB = join(__dirname, '__test_ops_gates__.db');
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

  it('reports undeliverable sender + missing key, still 200 (not a readiness gate)', async () => {
    process.env.EMAIL_FROM = 'BurFlow <onboarding@resend.dev>';
    delete process.env.DATA_SOURCE_ENCRYPTION_KEY;
    delete process.env.REQUIRE_EMAIL_VERIFICATION;
    const res = await detailed();
    expect(res.status).toBe(200);
    expect(res.body.checks.email).toEqual({
      customerDeliverableSender: false,
      verificationEnforced: false,
    });
    expect(res.body.checks.dataSourceEncryption).toEqual({ status: 'missing' });
    // No sender address/domain leaks on this unauthenticated endpoint.
    expect(JSON.stringify(res.body)).not.toContain('resend.dev');
  });

  it('flips to deliverable/configured once env values are set (post-restart check)', async () => {
    process.env.EMAIL_FROM = 'BurFlow <hello@mail.burflow.co>';
    process.env.RESEND_API_KEY = 'test-key-0832';
    // Post-restart state: provider installed capturing that sender.
    setEmailProvider(new ResendEmailProvider('test-key-0832'));
    process.env.DATA_SOURCE_ENCRYPTION_KEY = Buffer.alloc(32, 5).toString('base64');
    const res = await detailed();
    expect(res.body.checks.email.customerDeliverableSender).toBe(true);
    expect(res.body.checks.dataSourceEncryption).toEqual({ status: 'configured' });
    expect(JSON.stringify(res.body)).not.toContain('mail.burflow.co');
  });
});
