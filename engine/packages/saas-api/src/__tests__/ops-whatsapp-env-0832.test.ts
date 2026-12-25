/**
 * Team 7 ops (2026-12-25 08:32): WhatsApp env false-PASS class (the
 * 06:32 report's named next hunt). All five WHATSAPP_* names are in
 * render.yaml (sync:false) and read at runtime, but validate-env
 * never mentioned them: any partial set (token only, tenant+phone
 * without app secret, full minus verify token) preflighted with
 * 0 errors and 0 WhatsApp warnings while inbound was silently
 * dropped (tenant/phone mismatch), refused 500 (no app secret),
 * 403 on the Meta handshake (no verify token) or outbound failed
 * per message. Near-misses were the same: a padded tenant id never
 * matched (route/copilot compared raw), a +92… phone-number paste
 * in WHATSAPP_PHONE_NUMBER_ID never equals Meta's numeric
 * phone_number_id, a placeholder token fails auth per send.
 * Fix: preflight warns in production on partial/near-miss sets
 * (names only, never values; all-unset stays silent — the channel
 * is optional), runtime trims surrounding whitespace at every
 * WhatsApp env resolution point.
 */
// @ts-nocheck
import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { createWhatsAppRoutes } from '../routes/whatsapp';

const { validateEnv } = require('../../../../scripts/validate-env.js');

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const cleanProd = {
  NODE_ENV: 'production',
  JWT_SECRET: strong,
  WIDGET_SECRET: strong,
  INTERNAL_SYNC_KEY: strong,
  OWNER_EMAIL: 'owner@example.com',
  OWNER_PASSWORD: '$2b$10$' + 'A'.repeat(53),
  DATABASE_URL: 'postgres://u:p@host:5432/db',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: 'sk-or-realkey1234567890',
  RESEND_API_KEY: 're_realkey1234567890',
  EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  TRUST_PROXY: '2',
  LLM_API_KEY: 'sk-or-realkey1234567890',
};
const full = {
  WHATSAPP_VERIFY_TOKEN: 'verify-abc',
  WHATSAPP_APP_SECRET: 'appsecret-abc',
  WHATSAPP_TENANT_ID: 'tenant-1',
  WHATSAPP_PHONE_NUMBER_ID: '1234567890',
  WHATSAPP_TOKEN: 'EAAB-real-token',
};
const waWarnings = (env: any) =>
  validateEnv(env).warnings.filter((w: string) => w.includes('WHATSAPP'));

afterEach(() => { delete process.env.WHATSAPP_VERIFY_TOKEN; });

describe('validate-env WhatsApp partial/near-miss sets', () => {
  it('all unset stays silent (optional channel off)', () => {
    expect(waWarnings({ ...cleanProd })).toEqual([]);
  });

  it('full clean set stays silent', () => {
    expect(waWarnings({ ...cleanProd, ...full })).toEqual([]);
  });

  it('token only warns and names the missing four, never the value', () => {
    const w = waWarnings({ ...cleanProd, WHATSAPP_TOKEN: full.WHATSAPP_TOKEN });
    expect(w.length).toBe(1);
    for (const name of ['WHATSAPP_VERIFY_TOKEN', 'WHATSAPP_APP_SECRET', 'WHATSAPP_TENANT_ID', 'WHATSAPP_PHONE_NUMBER_ID']) {
      expect(w[0]).toContain(name);
    }
    expect(w[0]).not.toContain(full.WHATSAPP_TOKEN);
  });

  it('full minus app secret warns (inbound would 500-refuse)', () => {
    const { WHATSAPP_APP_SECRET, ...rest } = full;
    const w = waWarnings({ ...cleanProd, ...rest });
    expect(w.length).toBe(1);
    expect(w[0]).toContain('WHATSAPP_APP_SECRET');
  });

  it('whitespace-only value counts as missing, not configured', () => {
    const w = waWarnings({ ...cleanProd, ...full, WHATSAPP_TENANT_ID: '   ' });
    expect(w.length).toBe(1);
    expect(w[0]).toContain('WHATSAPP_TENANT_ID');
  });

  it('padded tenant id warns to fix the dashboard value', () => {
    const w = waWarnings({ ...cleanProd, ...full, WHATSAPP_TENANT_ID: ' tenant-1 ' });
    expect(w.length).toBe(1);
    expect(w[0]).toContain('WHATSAPP_TENANT_ID');
    expect(w[0]).not.toContain('tenant-1');
  });

  it('phone-number paste in PHONE_NUMBER_ID warns (Meta id is numeric)', () => {
    const w = waWarnings({ ...cleanProd, ...full, WHATSAPP_PHONE_NUMBER_ID: '+92-300-1234567' });
    expect(w.length).toBe(1);
    expect(w[0]).toContain('WHATSAPP_PHONE_NUMBER_ID');
    expect(w[0]).not.toContain('+92');
  });

  it('placeholder token warns, value never echoed', () => {
    const w = waWarnings({ ...cleanProd, ...full, WHATSAPP_TOKEN: 'changeme' });
    expect(w.length).toBe(1);
    expect(w[0]).toContain('WHATSAPP_TOKEN');
    expect(w[0]).not.toContain('changeme');
  });

  it('partial set is a warning, not an error (app still boots)', () => {
    const r = validateEnv({ ...cleanProd, WHATSAPP_TOKEN: full.WHATSAPP_TOKEN });
    expect(r.errors.filter((e: string) => e.includes('WHATSAPP'))).toEqual([]);
  });
});

describe('WhatsApp runtime whitespace trim', () => {
  it('padded verify token still passes the Meta handshake', async () => {
    const app = express();
    app.use('/wa', createWhatsAppRoutes({
      conversationRepo: {} as any, messageRepo: {} as any, usageRepo: {} as any,
      verifyToken: '  verify-abc\n',
    } as any));
    const server = app.listen(0);
    try {
      const port = (server.address() as any).port;
      const body = await new Promise<string>((resolve) => {
        http.get(`http://127.0.0.1:${port}/wa?hub.mode=subscribe&hub.verify_token=verify-abc&hub.challenge=CH42`,
          (res) => { let d = ''; res.on('data', (c) => { d += c; }); res.on('end', () => resolve(`${res.statusCode}:${d}`)); });
      });
      expect(body).toBe('200:CH42');
    } finally { server.close(); }
  });
});
