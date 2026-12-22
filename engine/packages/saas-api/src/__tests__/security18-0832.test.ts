import { describe, it, expect, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { createHmac } from 'crypto';
import { createHardeningRoutes } from '../routes/hardening';
import { isDemoSeedAllowed, verifyWidgetToken } from '../middleware/auth';
import { readFileSync } from 'fs';
import { join } from 'path';

// Security P1 batch 18 (2026-12-22 08:32 PKT), LOCAL synthetic only.
// Residual from security17: debug endpoints, demo-seed allowance and the
// dev-only widget-secret rejection were all gated on
// `NODE_ENV === 'production'`, i.e. fail-OPEN when NODE_ENV is unset or
// typo'd ('Production', 'prod', 'staging'): /api/debug/env + /memory
// served unauthenticated, demo tenants were seedable/servable, and a
// published dev widget secret was accepted as the real signing secret.
// Deploy configs pin production (render.yaml, Dockerfile, compose,
// ecosystem) and local dev pins development (start-local.js) / test
// (vitest), so the guards can fail closed: only an explicit
// development/test NODE_ENV unlocks them; demo seeding keeps its
// explicit ALLOW_DEMO_SEED=true operator opt-in in every other env.

const DEV_WIDGET_SECRET = 'dev-widget-secret';

function widgetToken(secret: string): string {
  const payload = {
    tenantId: 'tenant-1',
    type: 'widget' as const,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 3600,
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = createHmac('sha256', secret).update(encoded).digest('hex');
  return `${encoded}.${sig}`;
}

const savedEnv = { ...process.env };
const servers: http.Server[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((s) => new Promise<void>((r) => s.close(() => r()))));
  for (const key of ['NODE_ENV', 'ALLOW_DEMO_SEED', 'WIDGET_SECRET']) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

async function debugStatus(path: string, method = 'GET'): Promise<number> {
  const app = express();
  app.use('/api', createHardeningRoutes(() => []));
  const server = app.listen(0);
  servers.push(server);
  await new Promise<void>((r) => server.once('listening', r));
  const port = (server.address() as any).port;
  return new Promise((resolve, reject) => {
    const req = http.request({ hostname: '127.0.0.1', port, path, method }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode || 0));
    });
    req.on('error', reject);
    req.end();
  });
}

describe('security18: NODE_ENV guards fail closed', () => {
  it('debug endpoints refuse when NODE_ENV is unset or typo’d', async () => {
    for (const value of [undefined, 'Production', 'prod', 'staging']) {
      if (value === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = value;
      expect(await debugStatus('/api/debug/env'), `env NODE_ENV=${value}`).toBe(403);
      expect(await debugStatus('/api/debug/memory'), `memory NODE_ENV=${value}`).toBe(403);
      expect(await debugStatus('/api/debug/gc', 'POST'), `gc NODE_ENV=${value}`).toBe(403);
    }
  });

  it('control: debug endpoints still serve in explicit development/test', async () => {
    for (const value of ['development', 'test']) {
      process.env.NODE_ENV = value;
      expect(await debugStatus('/api/debug/env')).toBe(200);
      expect(await debugStatus('/api/debug/memory')).toBe(200);
      expect(await debugStatus('/api/debug/gc', 'POST')).toBe(200);
    }
  });

  it('demo seed is not allowed when NODE_ENV is unset or typo’d', () => {
    for (const value of [undefined, 'Production', 'prod', 'staging', 'production']) {
      const env: NodeJS.ProcessEnv = {};
      if (value !== undefined) env.NODE_ENV = value;
      expect(isDemoSeedAllowed(env), `NODE_ENV=${value}`).toBe(false);
    }
  });

  it('control: demo seed allowed in development/test and via explicit opt-in', () => {
    expect(isDemoSeedAllowed({ NODE_ENV: 'development' })).toBe(true);
    expect(isDemoSeedAllowed({ NODE_ENV: 'test' })).toBe(true);
    expect(isDemoSeedAllowed({ NODE_ENV: 'production', ALLOW_DEMO_SEED: 'true' })).toBe(true);
    expect(isDemoSeedAllowed({ ALLOW_DEMO_SEED: 'true' })).toBe(true);
  });

  it('dev-only widget secret is rejected when NODE_ENV is unset or typo’d', () => {
    process.env.WIDGET_SECRET = DEV_WIDGET_SECRET;
    const token = widgetToken(DEV_WIDGET_SECRET);
    for (const value of [undefined, 'Production', 'prod', 'staging', 'production']) {
      if (value === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = value;
      expect(verifyWidgetToken(token), `NODE_ENV=${value}`).toBeNull();
    }
  });

  it('control: dev widget secret still works in development/test; real secret works anywhere', () => {
    process.env.WIDGET_SECRET = DEV_WIDGET_SECRET;
    for (const value of ['development', 'test']) {
      process.env.NODE_ENV = value;
      expect(verifyWidgetToken(widgetToken(DEV_WIDGET_SECRET))?.tenantId).toBe('tenant-1');
    }
    process.env.WIDGET_SECRET = 'a-real-random-widget-secret-value-0123456789';
    delete process.env.NODE_ENV;
    expect(verifyWidgetToken(widgetToken(process.env.WIDGET_SECRET))?.tenantId).toBe('tenant-1');
  });

  it('completeness: no fail-open NODE_ENV production check remains on these guards', () => {
    const guardFiles = [
      join(__dirname, '..', 'middleware', 'auth.ts'),
      join(__dirname, '..', 'routes', 'widget.ts'),
      join(__dirname, '..', 'routes', 'hardening.ts'),
      join(__dirname, '..', '..', 'create-demo.js'),
    ];
    for (const file of guardFiles) {
      const src = readFileSync(file, 'utf8');
      expect(src, file).not.toMatch(/NODE_ENV\s*[!=]==\s*'production'/);
    }
    const orchestrator = readFileSync(
      join(__dirname, '..', '..', '..', 'pipeline-orchestrator', 'src', 'server.ts'), 'utf8');
    expect(orchestrator).toContain("seedDemoEnv !== 'development' && seedDemoEnv !== 'test'");
    expect(orchestrator).not.toContain("SEED_DEMO === 'true' && NODE_ENV === 'production'");
  });
});
