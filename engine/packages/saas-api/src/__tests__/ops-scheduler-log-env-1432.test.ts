/**
 * Team 7 ops (2026-12-25 14:32): scheduler off-switch + LOG_LEVEL
 * false-PASS, plus render.yaml MAILER_SMTP_* names (12:32 queue).
 * REMINDER_SCHEDULER / AUTOPILOT_SCHEDULER only honoured exact
 * 'off', so 'OFF', ' off ', 'false' or 'disabled' left the
 * scheduler RUNNING while the operator believed it disabled, and
 * validate-env said nothing. LOG_LEVEL was passed raw to pino:
 * junk ('banana') or padded (' info ') threw at createLogger
 * (import time = crash-loop) with preflight green, and
 * 'silent'/'fatal' hid every error log silently. render.yaml had
 * no MAILER_SMTP_* names, so a blueprint deploy never showed the
 * operator the partial-set trap the preflight warns about.
 * Fix: runtime trims/case-folds 'off', logger normalizes LOG_LEVEL
 * with 'info' fallback, preflight mirrors exactly (warning where
 * a value is ignored or hides logs), render.yaml lists the five
 * MAILER_SMTP_* names sync:false. Names/rules only.
 */
// @ts-nocheck
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createLogger } from '@conversation-engine/logger';
import { startReminderScheduler } from '../services/reminder-dispatch';
import { startAutopilotScheduler } from '../routes/copilot-autopilot';

const { validateEnv } = require('../../../../scripts/validate-env.js');

const rel = (env: any) => validateEnv({ NODE_ENV: 'production', ...env })
  .warnings.filter((w: string) => /SCHEDULER|LOG_LEVEL/.test(w));

afterEach(() => {
  delete process.env.REMINDER_SCHEDULER;
  delete process.env.AUTOPILOT_SCHEDULER;
  delete process.env.LOG_LEVEL;
});

describe('validate-env scheduler off-switch near-misses', () => {
  it('unset, exact off/on and case/pad variants of off stay silent', () => {
    expect(rel({})).toEqual([]);
    for (const v of ['off', 'OFF', ' off ', 'on', '']) {
      expect(rel({ REMINDER_SCHEDULER: v, AUTOPILOT_SCHEDULER: v }), v).toEqual([]);
    }
  });

  it('junk values warn the scheduler stays ON', () => {
    for (const key of ['REMINDER_SCHEDULER', 'AUTOPILOT_SCHEDULER']) {
      for (const v of ['false', '0', 'disabled', 'no', 'offf']) {
        const w = rel({ [key]: v });
        expect(w.length, `${key}=${v}`).toBe(1);
        expect(w[0]).toMatch(new RegExp(`${key}:.*stays ON.*exact.*"off"`, 's'));
      }
    }
  });
});

describe('scheduler runtime honours trimmed case-folded off', () => {
  it('reminder + autopilot return null for OFF / padded off', () => {
    const deps = {
      leadRepo: {} as any, emailConfigured: true, now: () => new Date(),
      send: async () => true, listTenantIds: () => [],
    };
    for (const v of ['off', 'OFF', ' off ']) {
      process.env.REMINDER_SCHEDULER = v;
      expect(startReminderScheduler(deps), v).toBeNull();
      process.env.AUTOPILOT_SCHEDULER = v;
      expect(startAutopilotScheduler({} as any), v).toBeNull();
    }
  });
});

describe('validate-env LOG_LEVEL', () => {
  it('valid levels (any case/padding) stay silent', () => {
    for (const v of ['trace', 'debug', 'info', 'warn', 'error', 'INFO', ' info ', '']) {
      expect(rel({ LOG_LEVEL: v }), v).toEqual([]);
    }
  });

  it('junk warns it is ignored and info is used', () => {
    for (const v of ['banana', 'verbose', 'warning', '1']) {
      const w = rel({ LOG_LEVEL: v });
      expect(w.length, v).toBe(1);
      expect(w[0]).toMatch(/LOG_LEVEL:.*ignored.*"info"/s);
    }
  });

  it('silent/fatal warn error logs are hidden', () => {
    for (const v of ['silent', 'fatal', 'SILENT']) {
      const w = rel({ LOG_LEVEL: v });
      expect(w.length, v).toBe(1);
      expect(w[0]).toMatch(/LOG_LEVEL:.*hides/s);
    }
  });
});

describe('logger runtime LOG_LEVEL normalization', () => {
  it('junk/padded/case values never throw; junk falls back to info', () => {
    process.env.LOG_LEVEL = 'banana';
    expect(createLogger('ops1432').level).toBe('info');
    process.env.LOG_LEVEL = ' info ';
    expect(createLogger('ops1432').level).toBe('info');
    process.env.LOG_LEVEL = 'WARN';
    expect(createLogger('ops1432').level).toBe('warn');
    delete process.env.LOG_LEVEL;
    expect(createLogger('ops1432').level).toBe('info');
  });
});

describe('render.yaml MAILER_SMTP names', () => {
  it('all five names listed sync:false so blueprint shows them', () => {
    const yaml = readFileSync(join(__dirname, '../../../../../render.yaml'), 'utf8');
    for (const key of ['MAILER_SMTP_HOST', 'MAILER_SMTP_PORT', 'MAILER_SMTP_USER',
      'MAILER_SMTP_PASS', 'MAILER_SMTP_SECURE']) {
      expect(yaml, key).toMatch(new RegExp(`- key: ${key}\\s+sync: false`));
    }
  });
});
