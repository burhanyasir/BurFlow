import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { readFileSync } from 'fs';
import { join } from 'path';
import { credentialedNoStore } from '../middleware/structured-error';

/**
 * security147 (hunt 0553): credential-bearing API responses carried
 * no Cache-Control at all. Helmet does not emit one and Express only
 * adds an ETag, so every dashboard read (leads, conversations,
 * billing, team members) and every widget-token response was
 * storable by the browser's HTTP cache — bulk visitor PII and
 * tenant data persisted on disk after logout on a shared machine,
 * and any intermediary that heuristically caches could retain a
 * response minted for one tenant's credential. Prior hunts added
 * private/no-store per surface (exports security31, health ops0232,
 * audit/leads/conversations exports); the ordinary credentialed JSON
 * reads — the bulk of the PII — never got it. One early middleware
 * now stamps private, no-store on any request presenting a
 * credential (Authorization, x-api-key, x-widget-token,
 * x-session-id, or the legacy ?token= widget query), while public
 * responses (sitemap, public config, health) stay cacheable exactly
 * as before and a handler's own Cache-Control (SSE no-cache, export
 * private/no-store, sitemap public) still wins.
 */
describe('security147 credentialed responses are private, no-store', () => {
  let server: any;
  let base: string;

  beforeAll(async () => {
    const app = express();
    app.use(credentialedNoStore);
    app.get('/api/leads', (_req, res) => res.json({ leads: [{ email: 'v@example.com' }] }));
    app.get('/api/public-thing', (_req, res) => res.json({ ok: true }));
    app.get('/api/stream', (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.json({ ok: true });
    });
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => resolve());
    });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it.each([
    ['Authorization', { Authorization: 'Bearer some-jwt' }],
    ['x-api-key', { 'x-api-key': 'bf_live_example' }],
    ['x-widget-token', { 'x-widget-token': 'widget-token' }],
    ['x-session-id', { 'x-session-id': 'visitor-session' }],
  ])('%s responses carry private, no-store', async (_name, headers) => {
    const res = await fetch(`${base}/api/leads`, { headers });
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('legacy ?token= widget credential responses carry private, no-store', async () => {
    const res = await fetch(`${base}/api/leads?token=widget-token`);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('public responses without a credential stay cacheable (no header added)', async () => {
    const res = await fetch(`${base}/api/public-thing`);
    expect(res.headers.get('cache-control')).toBeNull();
  });

  it("a handler's own Cache-Control still wins (SSE no-cache)", async () => {
    const res = await fetch(`${base}/api/stream`, {
      headers: { Authorization: 'Bearer some-jwt' },
    });
    expect(res.headers.get('cache-control')).toBe('no-cache');
  });

  it('index.ts mounts the middleware before routing', () => {
    const index = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8');
    expect(index).toContain('app.use(credentialedNoStore)');
    expect(index.indexOf('app.use(credentialedNoStore)'))
      .toBeLessThan(index.indexOf("app.use('/api/widget', publicCors)"));
  });
});
