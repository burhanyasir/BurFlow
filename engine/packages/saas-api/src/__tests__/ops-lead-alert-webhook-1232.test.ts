/**
 * Team 7 ops (2026-12-26 12:32): LEAD_ALERT_WEBHOOK_URL is a dead
 * env var. Lead alerts dispatch only to per-tenant config
 * (slackWebhookUrl / customWebhookUrl / alert emails in
 * lead-alert-service.ts); there is deliberately NO global env
 * fallback, because a global webhook would receive every tenant's
 * lead PII (lead-alert-service.test.ts asserts no send to it).
 * But nothing told an operator that: setting LEAD_ALERT_WEBHOOK_URL
 * in the dashboard looked configured while no lead alert ever
 * fired to it, and preflight stayed silent. Fix: preflight warns
 * by name (never echoing the value — webhook URLs are secrets)
 * that the var is not read and per-tenant config is the route.
 */
// @ts-nocheck
import { describe, it, expect } from 'vitest';

const { validateEnv } = require('../../../../scripts/validate-env.js');

const rel = (env: any) => validateEnv(env)
  .warnings.filter((w: string) => /LEAD_ALERT_WEBHOOK_URL/.test(w));

describe('validate-env dead LEAD_ALERT_WEBHOOK_URL', () => {
  it('unset or blank stays silent', () => {
    expect(rel({ NODE_ENV: 'production' })).toEqual([]);
    expect(rel({ NODE_ENV: 'production', LEAD_ALERT_WEBHOOK_URL: '' })).toEqual([]);
    expect(rel({ NODE_ENV: 'production', LEAD_ALERT_WEBHOOK_URL: '   ' })).toEqual([]);
  });

  it('set in production warns it is not read, pointing at per-tenant config', () => {
    const w = rel({ NODE_ENV: 'production', LEAD_ALERT_WEBHOOK_URL: 'https://hooks.example.com/secret-token-xyz' });
    expect(w.length).toBe(1);
    expect(w[0]).toMatch(/LEAD_ALERT_WEBHOOK_URL:.*not read/s);
    expect(w[0]).toMatch(/per-tenant/s);
    expect(w[0]).not.toContain('secret-token-xyz');
    expect(w[0]).not.toContain('hooks.example.com');
  });

  it('set outside production also warns (dead in every env)', () => {
    for (const nodeEnv of ['development', 'test', undefined]) {
      const w = rel({ NODE_ENV: nodeEnv, LEAD_ALERT_WEBHOOK_URL: 'https://hooks.example.com/x' });
      expect(w.length, String(nodeEnv)).toBe(1);
      expect(w[0]).not.toContain('hooks.example.com');
    }
  });

  it('warning, not error: boot is not blocked by a dead var', () => {
    const { errors } = validateEnv({ NODE_ENV: 'test', LEAD_ALERT_WEBHOOK_URL: 'https://hooks.example.com/x' });
    expect(errors.filter((e: string) => /LEAD_ALERT_WEBHOOK_URL/.test(e))).toEqual([]);
  });
});
