import { describe, it, expect } from 'vitest';
import express from 'express';
import { createDatabase } from '@conversation-engine/saas-core';
import { createHealthRoutes } from '../routes/health';
import { createHardeningRoutes } from '../routes/hardening';
import {
  AppError, errorHandler, requestContextMiddleware,
  createNotFoundHandler, resolveRequestId,
} from '../middleware/structured-error';

/**
 * Batch M (2026-12-17): API health/readiness, error shapes,
 * request-id/correlation, 404/405, JSON parse errors.
 * The test app mirrors index.ts wiring order: request context first,
 * then parsers/routes, then JSON 404/405, then the error handler.
 */

interface Resp { status: number; headers: Record<string, any>; body: any; raw: string }

function request(
  app: express.Express, method: string, path: string,
  body?: string, headers: Record<string, string> = {},
): Promise<Resp> {
  return new Promise((resolve, reject) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res: any) => {
        let data = '';
        res.on('data', (c: string) => { data += c; });
        res.on('end', () => {
          server.close();
          let parsed: any = null;
          try { parsed = data ? JSON.parse(data) : null; } catch { /* raw only */ }
          resolve({ status: res.statusCode, headers: res.headers, body: parsed, raw: data });
        });
      });
      r.on('error', reject);
      if (body) r.write(body);
      r.end();
    });
  });
}

function buildApp(db: any) {
  const app = express();
  app.use(requestContextMiddleware);
  app.use(express.json({ limit: '1kb' }));
  const things = express.Router();
  things.get('/:id', (_req, res) => res.json({ ok: true }));
  things.post('/:id', (_req, res) => res.json({ ok: true }));
  app.use('/api/things', things);
  app.get('/api/plain-error', (_req, res) => res.status(404).json({ error: 'Thing not found' }));
  app.get('/api/validation', (_req, res) => res.status(400).json({
    error: 'Validation failed', details: [{ field: 'name', message: 'Required' }],
  }));
  app.get('/api/coded', (_req, res) => res.status(409).json({ error: 'Nope', code: 'custom_code' }));
  app.get('/api/boom', () => { throw new Error('secret internal detail'); });
  app.get('/api/app-error', (_req, _res, next) => next(new AppError('TEAPOT', 'Short and stout', 418)));
  app.use('/api', createHardeningRoutes(() => [
    { name: 'database', check: () => ({ status: 'healthy', latencyMs: 1 }) },
    { name: 'metrics', check: () => ({ status: 'healthy', latencyMs: 0 }) },
  ]));
  app.use(createHealthRoutes(db));
  app.use('/api', createHealthRoutes(db));
  app.use(createNotFoundHandler(app));
  app.use((err: any, req: any, res: any, next: any) => errorHandler(err, req, res, next));
  return app;
}

describe('request id / correlation', () => {
  it('echoes a valid client id in header and error body', async () => {
    const db = createDatabase(':memory:');
    const res = await request(buildApp(db), 'GET', '/api/plain-error', undefined, { 'x-request-id': 'abc-123_XYZ' });
    expect(res.headers['x-request-id']).toBe('abc-123_XYZ');
    expect(res.body.requestId).toBe('abc-123_XYZ');
    db.close();
  });

  it('replaces invalid/oversized ids instead of reflecting them', async () => {
    const db = createDatabase(':memory:');
    const app = buildApp(db);
    for (const bad of ['has spaces', 'x'.repeat(200), '-leading-dash', 'semi;colon']) {
      const res = await request(app, 'GET', '/api/plain-error', undefined, { 'x-request-id': bad });
      expect(res.headers['x-request-id']).not.toBe(bad);
      expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
      expect(res.body.requestId).toBe(res.headers['x-request-id']);
    }
    db.close();
  });

  it('generates an id when absent, on success too', async () => {
    const db = createDatabase(':memory:');
    const res = await request(buildApp(db), 'GET', '/health');
    expect(res.status).toBe(200);
    expect(res.headers['x-request-id']).toMatch(/^[0-9a-f-]{36}$/);
    db.close();
  });

  it('resolveRequestId rejects arrays and non-strings', () => {
    expect(resolveRequestId(['a', 'b'])).toMatch(/^[0-9a-f-]{36}$/);
    expect(resolveRequestId(undefined)).toMatch(/^[0-9a-f-]{36}$/);
    expect(resolveRequestId('ok.id:1')).toBe('ok.id:1');
  });
});

describe('JSON parse / body errors carry the request id', () => {
  it('malformed JSON is 400 INVALID_JSON with correlable id (not "unknown")', async () => {
    const db = createDatabase(':memory:');
    const res = await request(buildApp(db), 'POST', '/api/things/1', '{bad', {
      'Content-Type': 'application/json', 'x-request-id': 'parse-1',
    });
    expect(res.status).toBe(400);
    expect(res.body).toMatchObject({ error: 'Invalid JSON in request body', code: 'INVALID_JSON', requestId: 'parse-1' });
    expect(res.headers['x-request-id']).toBe('parse-1');
    db.close();
  });

  it('oversized body is 413 PAYLOAD_TOO_LARGE', async () => {
    const db = createDatabase(':memory:');
    const res = await request(buildApp(db), 'POST', '/api/things/1', JSON.stringify({ x: 'y'.repeat(5000) }), {
      'Content-Type': 'application/json',
    });
    expect(res.status).toBe(413);
    expect(res.body.code).toBe('PAYLOAD_TOO_LARGE');
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
    db.close();
  });

  it('unsupported charset is 415, not 500', async () => {
    const db = createDatabase(':memory:');
    const res = await request(buildApp(db), 'POST', '/api/things/1', '{}', {
      'Content-Type': 'application/json; charset=iso-8859-99',
    });
    expect(res.status).toBe(415);
    expect(res.body.code).toBe('UNSUPPORTED_CHARSET');
    db.close();
  });
});

describe('error shape normalization (additive)', () => {
  it('fills code + requestId on plain { error } route replies', async () => {
    const db = createDatabase(':memory:');
    const res = await request(buildApp(db), 'GET', '/api/plain-error');
    expect(res.status).toBe(404);
    expect(res.body.error).toBe('Thing not found');
    expect(res.body.code).toBe('NOT_FOUND');
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
    db.close();
  });

  it('validation details map to VALIDATION_ERROR', async () => {
    const db = createDatabase(':memory:');
    const res = await request(buildApp(db), 'GET', '/api/validation');
    expect(res.body.code).toBe('VALIDATION_ERROR');
    expect(res.body.details).toHaveLength(1);
    db.close();
  });

  it('never overwrites an existing code', async () => {
    const db = createDatabase(':memory:');
    const res = await request(buildApp(db), 'GET', '/api/coded');
    expect(res.body.code).toBe('custom_code');
    expect(res.body.requestId).toBeTruthy();
    db.close();
  });

  it('success bodies are untouched', async () => {
    const db = createDatabase(':memory:');
    const res = await request(buildApp(db), 'GET', '/api/things/42');
    expect(res.body).toEqual({ ok: true });
    db.close();
  });

  it('unknown thrown errors are generic 500s with no internal leak', async () => {
    const db = createDatabase(':memory:');
    const res = await request(buildApp(db), 'GET', '/api/boom');
    expect(res.status).toBe(500);
    expect(res.body).toMatchObject({ error: 'Internal server error', code: 'INTERNAL_ERROR' });
    expect(res.raw).not.toContain('secret internal detail');
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
    db.close();
  });

  it('AppError keeps its code/status', async () => {
    const db = createDatabase(':memory:');
    const res = await request(buildApp(db), 'GET', '/api/app-error');
    expect(res.status).toBe(418);
    expect(res.body).toMatchObject({ error: 'Short and stout', code: 'TEAPOT' });
    db.close();
  });

  it('malformed URL param (URIError 400) is 400, not 500', async () => {
    const db = createDatabase(':memory:');
    const res = await request(buildApp(db), 'GET', '/api/things/%E0%A4%A');
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('BAD_REQUEST');
    db.close();
  });

  it('errorHandler delegates when headers already sent (SSE)', () => {
    const req: any = { headers: {}, requestId: 'sse-1' };
    const res: any = { headersSent: true, getHeader: () => undefined, setHeader: () => undefined };
    let delegated: any = null;
    const err = new Error('mid-stream');
    errorHandler(err, req, res, ((e: any) => { delegated = e; }) as any);
    expect(delegated).toBe(err);
  });
});

describe('404 / 405', () => {
  it('unknown API route is JSON 404, not HTML', async () => {
    const db = createDatabase(':memory:');
    const res = await request(buildApp(db), 'GET', '/api/nope');
    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toContain('application/json');
    expect(res.body).toMatchObject({ error: 'Route not found', code: 'NOT_FOUND' });
    expect(res.body.requestId).toBe(res.headers['x-request-id']);
    db.close();
  });

  it('wrong method on a known param route is 405 with Allow', async () => {
    const db = createDatabase(':memory:');
    const res = await request(buildApp(db), 'DELETE', '/api/things/42');
    expect(res.status).toBe(405);
    expect(res.body.code).toBe('METHOD_NOT_ALLOWED');
    expect(res.headers.allow).toContain('GET');
    expect(res.headers.allow).toContain('POST');
    expect(res.headers.allow).toContain('HEAD');
    db.close();
  });

  it('wrong method on health is 405; unknown path stays 404 for any method', async () => {
    const db = createDatabase(':memory:');
    const app = buildApp(db);
    expect((await request(app, 'DELETE', '/api/health')).status).toBe(405);
    expect((await request(app, 'DELETE', '/api/definitely-not-here')).status).toBe(404);
    db.close();
  });

  it('OPTIONS on a known path returns Allow (router auto-OPTIONS or 204)', async () => {
    const db = createDatabase(':memory:');
    const res = await request(buildApp(db), 'OPTIONS', '/api/things/42');
    expect([200, 204]).toContain(res.status);
    expect(res.headers.allow).toContain('GET');
    db.close();
  });
});

describe('health / readiness honesty', () => {
  it('/api/health/detailed is ok (not permanently degraded) when deps are healthy', async () => {
    const db = createDatabase(':memory:');
    const res = await request(buildApp(db), 'GET', '/api/health/detailed');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.version).toBe('1.0.0');
    db.close();
  });

  it('/api/health/ready is ready/200 when the database check is healthy', async () => {
    const db = createDatabase(':memory:');
    const res = await request(buildApp(db), 'GET', '/api/health/ready');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ready');
    db.close();
  });

  it('hardening detailed/ready are 503 (not 200) when a dependency is down, without leaking its error', async () => {
    const app = express();
    app.use(requestContextMiddleware);
    app.use('/api', createHardeningRoutes(() => [
      { name: 'database', check: () => ({ status: 'unavailable', latencyMs: 3, error: 'connect ECONNREFUSED 10.0.0.9:5432' }) },
    ]));
    const detailed = await request(app, 'GET', '/api/health/detailed');
    expect(detailed.status).toBe(503);
    expect(detailed.body.status).toBe('degraded');
    expect(detailed.raw).not.toContain('10.0.0.9');
    const ready = await request(app, 'GET', '/api/health/ready');
    expect(ready.status).toBe(503);
    expect(ready.body.status).toBe('not_ready');
    expect(ready.raw).not.toContain('10.0.0.9');
  });

  it('a throwing dependency check is 503, not 200/500 with a leaked message', async () => {
    const app = express();
    app.use('/api', createHardeningRoutes(() => [
      { name: 'database', check: () => { throw new Error('driver exploded at 10.0.0.9'); } },
    ]));
    const detailed = await request(app, 'GET', '/api/health/detailed');
    expect(detailed.status).toBe(503);
    expect(detailed.body.checks.database.status).toBe('error');
    expect(detailed.raw).not.toContain('10.0.0.9');
    const ready = await request(app, 'GET', '/api/health/ready');
    expect(ready.status).toBe(503);
    expect(ready.raw).not.toContain('10.0.0.9');
  });

  it('/health liveness stays 200 but reports a closed SQLite db as degraded/disconnected', async () => {
    const db = createDatabase(':memory:');
    const app = buildApp(db);
    db.close();
    const res = await request(app, 'GET', '/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('degraded');
    expect(res.body.database).toBe('disconnected');
  });

  it('/ready 503 and /health/detailed 503 do not leak raw driver errors', async () => {
    const db = createDatabase(':memory:');
    const app = buildApp(db);
    db.close();
    const ready = await request(app, 'GET', '/ready');
    expect(ready.status).toBe(503);
    expect(ready.body.error).toBe('database_unreachable');
    expect(ready.body.errorMessage).toBeUndefined();
    const detailed = await request(app, 'GET', '/health/detailed');
    expect(detailed.status).toBe(503);
    expect(detailed.body.checks.database.status).toBe('unavailable');
    expect(detailed.body.checks.database.error).toBeUndefined();
  });
});
