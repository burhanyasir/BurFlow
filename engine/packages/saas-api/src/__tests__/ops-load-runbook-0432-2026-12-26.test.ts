import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// Team7 ops 2026-12-26 0432: load-gate dry-run readiness. The harness
// refuses any non-localhost run without --expect-commit (verdict must
// bind to the shipped build), but the runbook's exact retest command
// and the harness header usage both omitted it — reproduced: the
// runbook command verbatim (+ --dry-run, no requests) exits 2
// REFUSED. At approval time that reads as a broken gate and invites
// dropping the binding instead of adding the SHA. The printed plan
// also never showed the expected commit / settle, so a dry-run log
// pasted into a report did not prove which build the gate binds to,
// and the dry-run never named the warmup/trustProxy preconditions
// that will refuse the real run. Pin all three surfaces together.
// Dry-run/refusal paths return before any fetch — no network here.

const harnessPath = new URL('../../../../scripts/load-test-staged.mjs', import.meta.url).pathname;
const runbook = readFileSync(
  new URL('../../../../../docs/load-test-runbook.md', import.meta.url), 'utf8');
const harness = readFileSync(harnessPath, 'utf8');

function dryRun(args: string[], env: Record<string, string> = {}) {
  try {
    const out = execFileSync(process.execPath, [harnessPath, ...args], {
      encoding: 'utf8',
      env: { ...process.env, BURFLOW_LOAD_TOKEN: '', BURFLOW_LOAD_EXPECT_COMMIT: '', ...env },
    });
    return { code: 0, out };
  } catch (e: any) {
    return { code: e.status as number, out: `${e.stdout || ''}${e.stderr || ''}` };
  }
}

const PROD = ['--base', 'https://bur-flow.vercel.app', '--stages', '5,10',
  '--i-have-approval', '--dry-run'];
const PROD_ENV = { BURFLOW_LOAD_APPROVED: '1', BURFLOW_LOAD_TENANT: 'burflow-1e3aad' };

describe('load gate runbook/harness binding (ops0432)', () => {
  it('runbook exact retest command carries --expect-commit', () => {
    const cmd = runbook.match(/node scripts\/load-test-staged\.mjs[\s\S]*?--i-have-approval/);
    expect(cmd, 'runbook retest command not found').toBeTruthy();
    expect(cmd![0]).toContain('--expect-commit');
  });

  it('harness header production usage carries --expect-commit', () => {
    const usage = harness.match(/Usage \(production[\s\S]*?--i-have-approval/);
    expect(usage, 'header usage not found').toBeTruthy();
    expect(usage![0]).toContain('--expect-commit');
  });

  it('prod dry-run plan line binds expected commit (normalised) and settle', () => {
    const r = dryRun([...PROD, '--expect-commit', 'EA3F1131'], PROD_ENV);
    expect(r.code).toBe(0);
    expect(r.out).toContain('expectCommit=ea3f1131');
    expect(r.out).toContain('settle=65s');
  });

  it('prod dry-run names warmup + trustProxy preconditions', () => {
    const r = dryRun([...PROD, '--expect-commit', 'ea3f1131'], PROD_ENV);
    expect(r.code).toBe(0);
    expect(r.out).toContain('trustProxyTwoHops=true');
    expect(r.out).toMatch(/uptime >= ?120s/);
  });

  it('prod dry-run without expect-commit still refuses (binding not weakened)', () => {
    const r = dryRun(PROD, PROD_ENV);
    expect(r.code).toBe(2);
    expect(r.out).toContain('--expect-commit');
  });

  it('localhost dry-run still prints a plan with expectCommit unset', () => {
    const r = dryRun(['--dry-run']);
    expect(r.code).toBe(0);
    expect(r.out).toContain('expectCommit=(unset)');
  });
});
