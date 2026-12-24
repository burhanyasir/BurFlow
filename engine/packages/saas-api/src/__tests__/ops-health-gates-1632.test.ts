/**
 * Team 7 ops (2026-12-24 16:32): env/health false-PASS hunt, next
 * slice after 14:32 (unusable mail key, non-public APP_URL). The
 * owner recovery credential had the same shape-only hole:
 * OWNER_PASSWORD was checked by PREFIX only (/^\$2[aby]\$\d{2}\$/)
 * in boot (owner-auth), the /login owner-parity path and preflight.
 * A truncated paste, a cost outside bcrypt's 04-31 range, or junk
 * in the hash body therefore passed boot AND preflight green while
 * owner login could never succeed: comparePassword returns false
 * forever on a truncated/invalid body (401, indistinguishable from
 * a wrong password) and bcryptjs THROWS on an out-of-range cost
 * (500 on every owner login). That is an owner lockout with every
 * gate reading healthy. A whitespace-wrapped paste was the mirror
 * image: preflight trimmed and passed, boot's anchored regex
 * refused and crash-looped the deploy.
 * Synthetic env only; no real secret, no env flip.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { hashPassword, comparePassword } from '@conversation-engine/saas-core';
import { createOwnerAuthRoutes } from '../routes/owner-auth';

// engine/scripts (CommonJS, outside the TS project)
const { validateEnv } = require('../../../../scripts/validate-env.js');

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const cleanProd: Record<string, string> = {
  NODE_ENV: 'production',
  JWT_SECRET: strong,
  WIDGET_SECRET: strong,
  INTERNAL_SYNC_KEY: strong,
  OWNER_EMAIL: 'owner@burflow.co',
  OWNER_PASSWORD: '$2b$10$' + 'a'.repeat(53),
  DATABASE_URL: 'postgres://u:p@db.burflow.co:5432/burflow',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: 'sk-or-synthetic1632',
  RESEND_API_KEY: 're_test1632synthetic',
  EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.from(
    [9, 41, 7, 200, 33, 98, 150, 4, 77, 210, 18, 64, 129, 250, 55, 88,
     12, 190, 240, 31, 66, 101, 175, 23, 134, 59, 222, 90, 143, 28, 71, 116],
  ).toString('base64'),
  TRUST_PROXY: '2',
};

const malformedOwnerHashes = [
  '$2b$10$short', // truncated paste
  '$2b$10$abcdefghijklmnopqrstuv', // salt only, hash body missing
  '$2b$99$' + 'a'.repeat(53), // cost above bcrypt range: compare throws
  '$2b$00$' + 'a'.repeat(53), // cost below bcrypt range: compare throws
  '$2b$03$' + 'a'.repeat(53),
  '$2b$10$' + 'a'.repeat(52) + '!', // junk in hash body charset
  '$2b$10$' + 'a'.repeat(54), // trailing extra character
];

describe('OWNER_PASSWORD full bcrypt shape, not prefix only', () => {
  it('preflight errors on every malformed shape, clean hash stays green', () => {
    for (const bad of malformedOwnerHashes) {
      const r = validateEnv({ ...cleanProd, OWNER_PASSWORD: bad });
      expect(r.errors.join('\n'), bad).toMatch(/OWNER_PASSWORD/);
    }
    expect(validateEnv(cleanProd).errors).toEqual([]);
    // Real generated hash (cost 12) is the canonical valid shape.
    expect(validateEnv({ ...cleanProd, OWNER_PASSWORD: hashPassword('synthetic') }).errors)
      .toEqual([]);
  });

  it('whitespace-wrapped hash: preflight warns to fix the dashboard value, no error', () => {
    const r = validateEnv({ ...cleanProd, OWNER_PASSWORD: `  ${cleanProd.OWNER_PASSWORD}\n` });
    expect(r.errors).toEqual([]);
    expect(r.warnings.join('\n')).toMatch(/OWNER_PASSWORD.*whitespace/);
  });

  it('comparePassword never throws and never matches a malformed hash', () => {
    for (const bad of malformedOwnerHashes) {
      expect(comparePassword('synthetic', bad), bad).toBe(false);
    }
    const real = hashPassword('synthetic');
    expect(comparePassword('synthetic', real)).toBe(true);
    expect(comparePassword('wrong', real)).toBe(false);
  });
});

describe('owner-auth boot gate mirrors preflight', () => {
  const saved = { ...process.env };
  afterEach(() => { process.env = { ...saved }; });

  it('refuses to boot on a malformed OWNER_PASSWORD instead of locking the owner out silently', () => {
    process.env.OWNER_EMAIL = 'owner@burflow.co';
    for (const bad of malformedOwnerHashes) {
      process.env.OWNER_PASSWORD = bad;
      expect(
        () => createOwnerAuthRoutes({} as any, {} as any, strong),
        bad,
      ).toThrow(/OWNER_PASSWORD/);
    }
  });

  it('accepts a real hash, including a whitespace-wrapped paste (runtime trims)', () => {
    process.env.OWNER_EMAIL = 'owner@burflow.co';
    process.env.OWNER_PASSWORD = `  ${hashPassword('synthetic')}\n`;
    expect(() => createOwnerAuthRoutes({} as any, {} as any, strong)).not.toThrow();
  });
});
