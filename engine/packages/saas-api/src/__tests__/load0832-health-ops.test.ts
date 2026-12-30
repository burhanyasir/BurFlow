import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import { createDatabase } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';

// Team3 2026-12-24 0832: the staged load harness requires
// checks.ops.trustProxyTwoHops === true (plus validateEnvStrict and
// emailProviderConfigured, exactly 3 ops keys, exactly 4 check blocks)
// before any non-localhost stage may PASS. The server never emitted an
// ops block, so the prod load gate could never pass even with
// TRUST_PROXY=2 correctly set on Render.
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

describe('health detailed ops block (load gate proof)', () => {
  const saved = { ...process.env };
  afterEach(() => {
    for (const k of ['TRUST_PROXY', 'VALIDATE_ENV_STRICT', 'NODE_ENV']) {
      if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    }
  });

  it('emits ops with trustProxyTwoHops true only when TRUST_PROXY=2', async () => {
    const db = createDatabase(':memory:');
    const app = express();
    app.use(createHealthRoutes(db as any));

    process.env.TRUST_PROXY = '2';
    process.env.VALIDATE_ENV_STRICT = 'true';
    let res = await request(app, '/health/detailed');
    expect(res.status).toBe(200);
    expect(Object.keys(res.body.checks).sort()).toEqual(
      ['backgroundJobs', 'bootKnowledge', 'chat', 'dataSourceEncryption', 'database', 'email', 'eventLoop', 'migrations', 'ops', 'walCheckpoint']);
    expect(Object.keys(res.body.checks.ops).sort()).toEqual(
      ['emailProviderConfigured', 'optionalEnvMissingCount', 'trustProxyTwoHops', 'validateEnvStrict']);
    expect(res.body.checks.ops.trustProxyTwoHops).toBe(true);
    expect(res.body.checks.ops.validateEnvStrict).toBe(true);
    expect(typeof res.body.checks.ops.emailProviderConfigured).toBe('boolean');

    process.env.TRUST_PROXY = '1';
    process.env.VALIDATE_ENV_STRICT = 'false';
    res = await request(app, '/health/detailed');
    expect(res.body.checks.ops.trustProxyTwoHops).toBe(false);
    expect(res.body.checks.ops.validateEnvStrict).toBe(false);

    // Unset in production defaults to 1 hop — never proven two-hop.
    delete process.env.TRUST_PROXY;
    process.env.NODE_ENV = 'production';
    res = await request(app, '/health/detailed');
    expect(res.body.checks.ops.trustProxyTwoHops).toBe(false);

    // Invalid value must report false, never throw the probe.
    process.env.TRUST_PROXY = 'banana';
    res = await request(app, '/health/detailed');
    expect(res.status).toBe(200);
    expect(res.body.checks.ops.trustProxyTwoHops).toBe(false);
    db.close();
  });
});
