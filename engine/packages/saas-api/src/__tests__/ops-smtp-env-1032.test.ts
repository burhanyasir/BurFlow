/**
 * Team 7 ops (2026-12-25 10:32): MAILER_SMTP_* partial false-PASS
 * (the 08:32 report's named next slice). MailerService.fromEnv only
 * uses SMTP when host AND a parseInt-able port are present, but
 * validate-env warned "lead-alert mail uses SMTP" on host alone —
 * host without a valid port silently fell back to Resend/console
 * while preflight (and the boot log) claimed SMTP. parseInt junk
 * was the mirror: '587abc'/'587.9' became 587, '0'/'99999'/'-587'
 * became SMTP transports that fail per send while isConfigured
 * read true. Port/user/pass/secure without a host were silently
 * ignored, user-xor-pass and MAILER_SMTP_SECURE near-misses
 * ('True' on port 465 = plaintext attempt) said nothing, and a
 * whitespace-only host was truthy at runtime (SMTP to a blank
 * host) while preflight trimmed it away and stayed silent.
 * Fix: strict port (digits only, 1-65535) + trimmed host/user at
 * runtime, preflight/boot wording mirrors what actually happens
 * (names/rules only, never values; all-unset stays silent).
 */
// @ts-nocheck
import { describe, it, expect } from 'vitest';
import { MailerService } from '@conversation-engine/saas-core';

const { validateEnv } = require('../../../../scripts/validate-env.js');

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const cleanProd = {
  NODE_ENV: 'production',
  JWT_SECRET: strong,
  WIDGET_SECRET: strong,
  INTERNAL_SYNC_KEY: strong,
  OWNER_EMAIL: 'owner@example.com',
  OWNER_PASSWORD: '$2b$10$' + 'A'.repeat(53),
  DATABASE_URL: 'postgres://u:p@db.example.com/app',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: 'sk-or-' + strong,
  RESEND_API_KEY: 're_' + strong,
  EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  TRUST_PROXY: '2',
  LLM_API_KEY: 'sk-' + strong,
};
const mailerWarnings = (env: any) =>
  validateEnv(env).warnings.filter((w: string) => w.includes('MAILER_SMTP'));

describe('validate-env MAILER_SMTP partial/near-miss sets', () => {
  it('all unset stays silent (Resend stack, designed state)', () => {
    expect(mailerWarnings({ ...cleanProd })).toEqual([]);
  });

  it('host + valid port keeps the split-stack warning only', () => {
    const w = mailerWarnings({ ...cleanProd, MAILER_SMTP_HOST: 'smtp.example.com', MAILER_SMTP_PORT: '587', MAILER_SMTP_USER: 'u', MAILER_SMTP_PASS: 'p' });
    expect(w.length).toBe(1);
    expect(w[0]).toMatch(/lead-alert mail uses SMTP, not Resend/);
  });

  it('host without port: SMTP is ignored, preflight must not claim it is used', () => {
    const w = mailerWarnings({ ...cleanProd, MAILER_SMTP_HOST: 'smtp.example.com' });
    expect(w.length).toBe(1);
    expect(w[0]).toMatch(/MAILER_SMTP_PORT.*missing or invalid.*SMTP is ignored/s);
    expect(w.join('\n')).not.toMatch(/lead-alert mail uses SMTP/);
  });

  it('host with junk/out-of-range port: ignored, never the value', () => {
    for (const port of ['abc', '587abc', '587.9', '0', '99999', '-587', '+587']) {
      const w = mailerWarnings({ ...cleanProd, MAILER_SMTP_HOST: 'smtp.example.com', MAILER_SMTP_PORT: port });
      expect(w.length, port).toBe(1);
      expect(w[0]).toMatch(/SMTP is ignored/);
      expect(w[0]).not.toContain(port === '0' ? 'port 0' : port);
    }
  });

  it('port/user/pass/secure without host warn as ignored partial set', () => {
    for (const extra of [
      { MAILER_SMTP_PORT: '587' },
      { MAILER_SMTP_USER: 'u', MAILER_SMTP_PASS: 'p' },
      { MAILER_SMTP_SECURE: 'true' },
      { MAILER_SMTP_HOST: '   ', MAILER_SMTP_PORT: '587' },
    ]) {
      const w = mailerWarnings({ ...cleanProd, ...extra });
      expect(w.length, JSON.stringify(Object.keys(extra))).toBe(1);
      expect(w[0]).toMatch(/MAILER_SMTP_HOST.*missing.*ignored/s);
    }
  });

  it('user xor pass warns (auth half-configured)', () => {
    const base = { ...cleanProd, MAILER_SMTP_HOST: 'smtp.example.com', MAILER_SMTP_PORT: '587' };
    expect(mailerWarnings({ ...base, MAILER_SMTP_USER: 'u' }).join('\n')).toMatch(/MAILER_SMTP_PASS.*missing/);
    expect(mailerWarnings({ ...base, MAILER_SMTP_PASS: 'p' }).join('\n')).toMatch(/MAILER_SMTP_USER.*missing/);
  });

  it('secure near-miss and 465-without-secure warn; exact true on 465 is clean', () => {
    const base = { ...cleanProd, MAILER_SMTP_HOST: 'smtp.example.com', MAILER_SMTP_USER: 'u', MAILER_SMTP_PASS: 'p' };
    expect(mailerWarnings({ ...base, MAILER_SMTP_PORT: '465', MAILER_SMTP_SECURE: 'True' }).join('\n'))
      .toMatch(/MAILER_SMTP_SECURE.*exact/);
    expect(mailerWarnings({ ...base, MAILER_SMTP_PORT: '465' }).join('\n'))
      .toMatch(/465.*MAILER_SMTP_SECURE/);
    const ok = mailerWarnings({ ...base, MAILER_SMTP_PORT: '465', MAILER_SMTP_SECURE: 'true' });
    expect(ok.length).toBe(1); // split-stack only
  });

  it('padded host and placeholder host warn', () => {
    const base = { ...cleanProd, MAILER_SMTP_PORT: '587', MAILER_SMTP_USER: 'u', MAILER_SMTP_PASS: 'p' };
    expect(mailerWarnings({ ...base, MAILER_SMTP_HOST: ' smtp.example.com ' }).join('\n'))
      .toMatch(/MAILER_SMTP_HOST.*whitespace/);
    expect(mailerWarnings({ ...base, MAILER_SMTP_HOST: 'your-smtp-host' }).join('\n'))
      .toMatch(/MAILER_SMTP_HOST.*placeholder/);
  });
});

describe('MailerService.fromEnv SMTP strictness', () => {
  it('host + valid port is configured SMTP (no Resend needed)', () => {
    expect(MailerService.fromEnv({ MAILER_SMTP_HOST: 'smtp.example.com', MAILER_SMTP_PORT: '587' } as any).isConfigured).toBe(true);
  });

  it('host without valid port falls back (console when no Resend), never fake SMTP', () => {
    for (const env of [
      { MAILER_SMTP_HOST: 'smtp.example.com' },
      { MAILER_SMTP_HOST: 'smtp.example.com', MAILER_SMTP_PORT: 'abc' },
      { MAILER_SMTP_HOST: 'smtp.example.com', MAILER_SMTP_PORT: '587abc' },
      { MAILER_SMTP_HOST: 'smtp.example.com', MAILER_SMTP_PORT: '0' },
      { MAILER_SMTP_HOST: 'smtp.example.com', MAILER_SMTP_PORT: '99999' },
      { MAILER_SMTP_HOST: 'smtp.example.com', MAILER_SMTP_PORT: '-587' },
      { MAILER_SMTP_HOST: '   ', MAILER_SMTP_PORT: '587' },
      { MAILER_SMTP_PORT: '587', MAILER_SMTP_USER: 'u', MAILER_SMTP_PASS: 'p' },
    ]) {
      expect(MailerService.fromEnv(env as any).isConfigured, JSON.stringify(env)).toBe(false);
    }
  });

  it('padded host/port still configure (trimmed at runtime)', () => {
    expect(MailerService.fromEnv({ MAILER_SMTP_HOST: ' smtp.example.com ', MAILER_SMTP_PORT: ' 587 ' } as any).isConfigured).toBe(true);
  });
});
