import { describe, it, expect } from 'vitest';
import express from 'express';
import { readFileSync } from 'node:fs';
import { createDatabase } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';

// Team3 2026-12-24 1032: health.ts gained the 60s recent-lag twin
// (eventLoopLagRecentP95Ms/MaxMs) and the checks.migrations block,
// but load-test-staged.mjs still demanded the old closed key sets
// (health 12 / detailed 13 / checks 4). Reproduced with a mock
// emitting the current real shape: harness REFUSED at warmup
// ("keys beyond the real health payload shape", bodyShapeBad and
// detailedShapeBad true) — so the prod stage 5->10 run would abort
// before measuring anything even after TRUST_PROXY=2 lands. This
// test pins both sides of the contract so they cannot drift again.
async function request(app: express.Express, path: string): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method: 'GET' }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => data += c);
        res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(data) }); });
      });
      r.on('error', reject);
      r.end();
    });
  });
}

describe('health payload shape contract (load harness)', () => {
  it('real /health and /health/detailed key sets match the harness closed sets', async () => {
    const db = createDatabase(':memory:');
    const app = express();
    app.use(createHealthRoutes(db as any));

    const health = await request(app, '/health');
    expect(health.status).toBe(200);
    expect(Object.keys(health.body).sort()).toEqual([
      'commit', 'database', 'eventLoopLagMaxMs', 'eventLoopLagP95Ms',
      'eventLoopLagRecentMaxMs', 'eventLoopLagRecentP95Ms',
      'eventLoopLagRecentSamples', 'eventLoopLagRecentWindowMs', 'heapTotalMb',
      'heapUsedMb', 'rssMb', 'service', 'status', 'timestamp', 'uptime', 'version',
    ].sort());

    const detailed = await request(app, '/health/detailed');
    expect(detailed.status).toBe(200);
    expect(Object.keys(detailed.body).sort()).toEqual([
      'checks', 'commit', 'eventLoopLagMaxMs', 'eventLoopLagP95Ms',
      'eventLoopLagRecentMaxMs', 'eventLoopLagRecentP95Ms',
      'eventLoopLagRecentSamples', 'eventLoopLagRecentWindowMs', 'heapTotalMb',
      'heapUsedMb', 'rssMb', 'service', 'startedAt', 'status', 'timestamp',
      'uptime', 'version',
    ].sort());
    expect(Object.keys(detailed.body.checks).sort()).toEqual(
      ['backgroundJobs', 'bootKnowledge', 'chat', 'dataSourceEncryption', 'database', 'email', 'eventLoop', 'migrations', 'ops', 'walCheckpoint']);
    expect(Object.keys(detailed.body.checks.migrations).sort()).toEqual(
      ['appliedCount', 'expectedCount', 'latestApplied', 'pendingCount', 'qualityTurns025Applied']);
    expect(Object.keys(detailed.body.checks.ops).sort()).toEqual(
      ['emailProviderConfigured', 'optionalEnvMissingCount', 'trustProxyTwoHops', 'validateEnvStrict']);
    expect(Object.keys(detailed.body.checks.backgroundJobs).sort()).toEqual(['backloggedJobs', 'backlogs', 'cleanupFailingJobs', 'cleanupLastSuccessAt', 'jobs', 'lastTickAt', 'staleJobs', 'status']);
    db.close();
  });

  it('harness demands exactly those sets (16 / 17 / 9, migrations typed)', () => {
    const harness = readFileSync(
      new URL('../../../../scripts/load-test-staged.mjs', import.meta.url), 'utf8');
    expect(harness).toContain('Object.keys(health.body).length === 16');
    expect(harness).toContain('Object.keys(detailed.body).length === 17');
    expect(harness).toContain('Object.keys(detailed.body.checks).length === 9');
    expect(harness).toContain("'eventLoopLagRecentP95Ms', 'eventLoopLagRecentMaxMs'");
    expect(harness).toContain("'database', 'email', 'dataSourceEncryption', 'migrations', 'ops', 'eventLoop', 'backgroundJobs', 'bootKnowledge', 'chat', 'walCheckpoint'");
  });
});
