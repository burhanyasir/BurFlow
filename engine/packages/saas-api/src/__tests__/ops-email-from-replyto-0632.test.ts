/**
 * Team 7 ops (2026-12-24 06:32): EMAIL_FROM / EMAIL_REPLY_TO near-miss
 * class (the 04:32 report's named next hunt).
 *  - isCustomerDeliverableSender matched any <addr> ANYWHERE in the
 *    value, so trailing junk, a second address, CRLF, an unquoted
 *    comma display name and provider-rejected address shapes
 *    (double dots, underscore domain, 1-char/numeric TLD) all read
 *    customer-deliverable in boot/health/preflight — and the
 *    REQUIRE_EMAIL_VERIFICATION lockout gate relies on that boolean.
 *    The resend.dev substring test also rejected verified-capable
 *    domains that merely contain it (notresend.dev,
 *    resend.dev.example.com) and a display name mentioning it.
 *  - EMAIL_REPLY_TO in the same display-name form as EMAIL_FROM
 *    ("Support <support@…>") was silently ignored at runtime, while
 *    a two-address value silently used only the first — preflight
 *    called both "silently ignored", wrong for the second.
 *  - SALES_NOTIFY_EMAIL went to the provider raw as the recipient,
 *    so a list/display form failed the whole send.
 *  - MailerService.fromEnv: a blank EMAIL_FROM shadowed the legacy
 *    MAILER_FROM_EMAIL alias and fell back to resend.dev.
 * Fix at the real wiring; preflight mirrors runtime. No env flip.
 */
// @ts-nocheck
import { describe, it, expect, afterEach } from 'vitest';
import { MailerService } from '@conversation-engine/saas-core';
import {
  firstValidEmail, isCustomerDeliverableSender, resolveReplyTo,
} from '../services/email';

const { validateEnv } = require('../../../../scripts/validate-env.js');

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const cleanProd = {
  NODE_ENV: 'production',
  JWT_SECRET: strong,
  WIDGET_SECRET: strong,
  INTERNAL_SYNC_KEY: strong,
  OWNER_EMAIL: 'owner@example.com',
  OWNER_PASSWORD: '$2b$10$abcdefghijklmnopqrstuvzzzzzzzzzzzzzzzzzzzzzzzzzzzzzzz',
  DATABASE_URL: 'postgres://u:p@db.example.com/app',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: 'sk-or-test',
  RESEND_API_KEY: 're_test',
  EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  TRUST_PROXY: '2',
  LLM_API_KEY: 'llm-test',
};

afterEach(() => { delete process.env.EMAIL_REPLY_TO; });

describe('isCustomerDeliverableSender near-miss shapes', () => {
  it('keeps canonical senders deliverable', () => {
    for (const v of [
      'BurFlow <hello@mail.burflow.co>',
      'hello@mail.burflow.co',
      '  BurFlow <hello@mail.burflow.co>\n',
      '"BurFlow, Inc" <hello@mail.burflow.co>',
      'BurFlow <hello+alerts@mail.burflow.co.uk>',
    ]) expect(isCustomerDeliverableSender(v), v).toBe(true);
  });

  it('rejects junk around / beside the angle address', () => {
    for (const v of [
      'BurFlow <hello@mail.burflow.co> extra',
      'extra, BurFlow <hello@mail.burflow.co>',
      'BurFlow <hello@mail.burflow.co>, other@mail.burflow.co',
      'A <a@mail.burflow.co> B <b@mail.burflow.co>',
      'BurFlow <hello@mail.burflow.co>\r\nBcc: x@y.burflow.co',
      'BurFlow, Inc <hello@mail.burflow.co>',
      'BurFlow; Inc <hello@mail.burflow.co>',
      '<<hello@mail.burflow.co>>',
      'BurFlow <hello@mail.burflow.co',
    ]) expect(isCustomerDeliverableSender(v), v).toBe(false);
  });

  it('rejects provider-invalid address shapes', () => {
    for (const v of [
      'BurFlow <hello..x@mail.burflow.co>',
      'BurFlow <.hello@mail.burflow.co>',
      'BurFlow <hello.@mail.burflow.co>',
      'BurFlow <hello@mail_domain.example.com>',
      'BurFlow <hello@-mail.burflow.co>',
      'BurFlow <hello@mail-.example.com>',
      'BurFlow <hello@mail..example.com>',
      'BurFlow <hello@mail.example.c>',
      'BurFlow <hello@mail.example.123>',
      'hello..x@mail.burflow.co',
    ]) expect(isCustomerDeliverableSender(v), v).toBe(false);
  });

  it('resend.dev test is on the address domain, not a substring', () => {
    expect(isCustomerDeliverableSender('BurFlow <onboarding@resend.dev>')).toBe(false);
    expect(isCustomerDeliverableSender('BurFlow <hello@sub.resend.dev>')).toBe(false);
    expect(isCustomerDeliverableSender('BurFlow <hello@notresend.dev>')).toBe(true);
    expect(isCustomerDeliverableSender('BurFlow <hello@resend.dev.burflow.co>')).toBe(true);
    // example.com itself is reserved/never-verifiable (ops 1232).
    expect(isCustomerDeliverableSender('BurFlow <hello@resend.dev.example.com>')).toBe(false);
    expect(isCustomerDeliverableSender('resend.dev news <hello@mail.burflow.co>')).toBe(true);
  });
});

describe('EMAIL_REPLY_TO runtime forms', () => {
  it('accepts the display-name form, extracting the address', () => {
    process.env.EMAIL_REPLY_TO = 'BurFlow Support <support@mail.burflow.co>';
    expect(resolveReplyTo(undefined)).toBe('support@mail.burflow.co');
    expect(firstValidEmail('"Support, BurFlow" <support@mail.burflow.co>'))
      .toBe('support@mail.burflow.co');
  });

  it('still drops injection / junk, first valid in a list wins', () => {
    expect(firstValidEmail('Support <support@mail.burflow.co>\r\nBcc: x@y.burflow.co'))
      .toBeUndefined();
    expect(firstValidEmail('bad, support@mail.burflow.co, other@mail.burflow.co'))
      .toBe('support@mail.burflow.co');
    expect(firstValidEmail('Support <not-an-address>')).toBeUndefined();
  });
});

describe('preflight mirrors reply-to / sales runtime', () => {
  const warningsFor = (env: any, key: string) =>
    validateEnv(env).warnings.filter((w: string) => w.includes(key));

  it('display-name EMAIL_REPLY_TO is honoured, no warning', () => {
    expect(warningsFor(
      { ...cleanProd, EMAIL_REPLY_TO: 'Support <support@mail.burflow.co>' },
      'EMAIL_REPLY_TO')).toEqual([]);
  });

  it('two-address value warns only the first is used, not "ignored"', () => {
    const w = warningsFor(
      { ...cleanProd, EMAIL_REPLY_TO: 'a@mail.burflow.co, b@mail.burflow.co' },
      'EMAIL_REPLY_TO');
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/only the first/);
    expect(w[0]).not.toMatch(/silently ignored/);
  });

  it('no valid address still warns silently ignored', () => {
    const w = warningsFor({ ...cleanProd, EMAIL_REPLY_TO: 'not-an-email' }, 'EMAIL_REPLY_TO');
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/silently ignored/);
  });

  it('near-miss EMAIL_FROM warns in preflight (mirror), canonical silent', () => {
    expect(warningsFor(
      { ...cleanProd, EMAIL_FROM: 'BurFlow <hello@mail.burflow.co> extra' },
      'EMAIL_FROM')).toHaveLength(1);
    expect(warningsFor(cleanProd, 'EMAIL_FROM')).toEqual([]);
  });
});

describe('MailerService blank EMAIL_FROM does not shadow alias', () => {
  it('falls through blank values to MAILER_FROM_EMAIL', () => {
    expect(MailerService.fromEnv({
      EMAIL_FROM: '   ',
      MAILER_FROM_EMAIL: 'BurFlow <hello@mail.burflow.co>',
      RESEND_API_KEY: 're_test',
    }).fromEmail).toBe('BurFlow <hello@mail.burflow.co>');
  });
});
