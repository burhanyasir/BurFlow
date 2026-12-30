/**
 * security159 (hunt 1753): the email-link frontend host classifier
 * (services/frontend-url.ts isPublicFrontendHost + its validate-env.js
 * mirror) never received the security155/157/158 private-host updates
 * every other mirror got. It still classified as "public frontend":
 *   - local-only suffixes routers hand out (.lan/.home/.corp/
 *     .localdomain — security157),
 *   - trailing-dot spellings of every fenced name (localhost.,
 *     printer.local., nas. — the root dot makes a dotless name look
 *     dotted and defeats exact/suffix matches),
 *   - the API host with a trailing dot (burflow.onrender.com. defeats
 *     the .onrender.com check in usableFrontendOrigin),
 *   - CGNAT 100.64/10 and documentation TEST-NET addresses,
 *   - embedded-IPv4 IPv6 literals ([::ffff:7f00:1] = 127.0.0.1,
 *     NAT64 [64:ff9b::a9fe:a9fe] = 169.254.169.254 — security155).
 * In production such an APP_URL (or GOOGLE_REDIRECT_URI origin) was
 * put verbatim into password-reset / verify / invite / lead-alert
 * links: customers got links to a LAN name only the operator's
 * network resolves (lockout when REQUIRE_EMAIL_VERIFICATION is on),
 * and the trailing-dot API host received live reset tokens in its
 * access logs — the exact traps ops1432 fenced for the plain
 * spellings. The classifier must judge the same host the browser
 * resolves, like every other private-host mirror.
 */
// @ts-nocheck
import { describe, it, expect, afterEach } from 'vitest';
import { frontendBaseUrl, isPublicFrontendHost } from '../services/frontend-url';

const { validateEnv } = require('../../../../scripts/validate-env.js');

const strong = 'k9$Q2!vR8zLp4#mN7xWs3&bY6cTd1fGh5j';
const cleanProd = {
  NODE_ENV: 'production',
  JWT_SECRET: `${strong}-jwt_secret`,
  WIDGET_SECRET: `${strong}-widget_secret`,
  INTERNAL_SYNC_KEY: `${strong}-internal_sync_key`,
  OWNER_EMAIL: 'owner@burflow.co',
  OWNER_PASSWORD: '$2b$12$abcdefghijklmnopqrstuuVZp6Q8m0yJ0e0e0e0e0e0e0e0e0e0e0',
  DATABASE_URL: 'postgres://user:pass@db.burflow.co:5432/burflow',
  APP_URL: 'https://bur-flow.vercel.app',
  PIPELINE_URL: 'http://localhost:3456',
  OPENROUTER_API_KEY: `${strong}-openrouter_api_key`,
  RESEND_API_KEY: `${strong}-resend_api_key`,
  EMAIL_FROM: 'BurFlow <hello@mail.burflow.co>',
  DATA_SOURCE_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
  TRUST_PROXY: '2',
};

const BAD_HOSTS = [
  'nas.lan', 'fritz.home', 'dc.corp', 'host.localdomain',
  'localhost.', 'app.localhost.', 'printer.local.', 'nas.',
  'router.home.arpa.', 'home.arpa.',
  '100.64.0.1', '192.0.2.10', '198.51.100.10', '203.0.113.10',
  '::ffff:7f00:1', '64:ff9b::a9fe:a9fe', '2002:7f00:1::',
];

afterEach(() => { delete process.env.GOOGLE_REDIRECT_URI; });

describe('security159: frontend host classifier matches the private-host mirrors', () => {
  it('classifies local-suffix, trailing-dot, CGNAT/TEST-NET and embedded-IPv4 hosts non-public', () => {
    for (const host of BAD_HOSTS) {
      expect(isPublicFrontendHost(host), host).toBe(false);
    }
  });

  it('frontendBaseUrl falls back in production for those APP_URL hosts, incl. trailing-dot API host', () => {
    const saved = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      for (const bad of [
        'https://nas.lan', 'https://localhost.', 'https://nas.',
        'https://burflow.onrender.com.', 'https://100.64.0.1',
        'https://[::ffff:7f00:1]',
      ]) {
        expect(frontendBaseUrl(bad), bad).toBe('https://bur-flow.vercel.app');
      }
    } finally {
      process.env.NODE_ENV = saved;
    }
  });

  it('preflight mirror errors on the same hosts in production', () => {
    for (const bad of [
      'https://nas.lan', 'https://localhost.', 'https://nas.',
      'https://100.64.0.1', 'https://[::ffff:7f00:1]',
    ]) {
      const r = validateEnv({ ...cleanProd, APP_URL: bad, REQUIRE_EMAIL_VERIFICATION: 'true' });
      expect(r.errors.join('\n'), bad).toMatch(/APP_URL/);
    }
  });

  it('public hosts stay public (no overreach)', () => {
    for (const host of [
      'bur-flow.vercel.app', 'app.burflow.co', 'notexample.com',
      'example.com.burflow.co', 'lan.burflow.co', 'home.burflow.co',
      '8.8.8.8', '2606:4700:4700::1111',
    ]) {
      expect(isPublicFrontendHost(host), host).toBe(true);
    }
    const saved = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      expect(frontendBaseUrl('https://app.burflow.co')).toBe('https://app.burflow.co');
      process.env.NODE_ENV = 'test';
      expect(frontendBaseUrl('http://localhost:5178')).toBe('http://localhost:5178');
    } finally {
      process.env.NODE_ENV = saved;
    }
    expect(validateEnv(cleanProd).errors).toEqual([]);
  });
});
