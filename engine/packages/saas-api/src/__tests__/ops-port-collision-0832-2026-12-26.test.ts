/**
 * Team 7 ops (2026-12-26 08:32): PORT collision false-PASS.
 * validate-env accepted PORT=3456 (and 03456 / padded) with no PORT
 * error or warning, but start-prod resolveSaasApiPort throws on it —
 * 3456 is the pinned in-container pipeline-orchestrator port, so the
 * supervisor dies before either child starts (crash-loop the
 * preflight exists to prevent). .env.example even documents
 * "# PORT=3456 # Internal port (Docker default, do not change)"
 * under "Pipeline Orchestrator", inviting exactly that copy into a
 * dashboard where PORT is the SaaS API port.
 * Reverse mismatch too: start-prod Number()-parsed PORT, so
 * 0x1F90 / 8e3 / +8080 / 8080.0 booted fine (normalised for the
 * child) while validate-env + saas-api index.ts are digits-only —
 * preflight errored on values boot honoured, and a hex/scientific
 * spelling of 3456 reached the collision throw with a misleading
 * message. Fix: one digits-only rule everywhere (trimmed, like
 * parseStrictEnvInt / validate get()), collision is a preflight
 * error, .env.example names the trap. Names/rules only.
 */
// @ts-nocheck
import { describe, it, expect } from 'vitest';

const { validateEnv } = require('../../../../scripts/validate-env.js');
const { resolveSaasApiPort } = require('../../../../scripts/start-prod.js');

const portErrors = (v: string) =>
  validateEnv({ NODE_ENV: 'production', PORT: v }).errors.filter((e: string) => e.startsWith('PORT:'));
const portWarnings = (v: string) =>
  validateEnv({ NODE_ENV: 'production', PORT: v }).warnings.filter((w: string) => w.startsWith('PORT:'));

describe('PORT=3456 orchestrator collision preflight', () => {
  it.each(['3456', '03456', ' 3456 '])('preflight errors on %j instead of passing green', (v) => {
    expect(portErrors(v).join('\n')).toMatch(/PORT:.*3456.*collides.*pipeline-orchestrator/);
    expect(() => resolveSaasApiPort(v)).toThrow(/collides/);
  });

  it('clean and unset ports stay silent and boot', () => {
    for (const v of ['8080', '3000', ' 8080 ', '08080']) {
      expect(portErrors(v)).toEqual([]);
      expect(portWarnings(v)).toEqual([]);
    }
    expect(resolveSaasApiPort(undefined)).toBe('3000');
    expect(resolveSaasApiPort('')).toBe('3000');
    expect(resolveSaasApiPort(' 8080 ')).toBe('8080');
    expect(resolveSaasApiPort('08080')).toBe('8080');
  });
});

describe('PORT digits-only rule is identical in preflight and supervisor', () => {
  it.each(['0x1F90', '8e3', '+8080', '8080.0', '0xD80', '3456.0', 'banana', '70000', '0', '-1'])(
    'both refuse %j',
    (v) => {
      expect(portErrors(v).length).toBe(1);
      expect(() => resolveSaasApiPort(v)).toThrow(/valid port|collides/);
    },
  );

  it('supervisor error never echoes the raw value', () => {
    expect(() => resolveSaasApiPort('banana')).toThrow(/PORT must be a valid port number \(1-65535\)/);
    try {
      resolveSaasApiPort('banana');
    } catch (e: any) {
      expect(e.message).not.toContain('banana');
    }
  });
});
