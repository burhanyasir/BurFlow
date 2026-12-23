/**
 * Security33: the unauthenticated signup `websiteUrl` was the one
 * website write path with NO validation at all. The tenant create /
 * update routes normalize through normalizeWebsite (bare domain or
 * http(s) URL, dotted hostname, 2048 cap), and branding / widget URLs
 * are scheme-guarded at write and render — but handleSignup stored
 * the raw string verbatim in tenant settings AND signup_events, and
 * handed it to the crawl queue and the log line. signup_events is
 * what the owner SignupDashboard renders as
 * `<a href={item.website}>` in three places, so a stranger could sign
 * up with `data:text/html,...` (React 19 blocks javascript: hrefs,
 * not data:) or a credential-bearing / oversized URL and have it
 * stored and linkified in the operator's panel. Signup now runs the
 * same shared normalization as the tenant routes (invalid optional
 * website = 400, like tenants), stores/enqueues/logs only the
 * normalized URL, and the dashboard linkifies only http(s) values so
 * rows written before this fix stay inert text.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  WidgetConfigRepository, SignupEventRepository,
} from '@conversation-engine/saas-core';
import { createAuthRoutes } from '../routes/auth';

const JWT_SECRET = 'security33-test-secret';
let db: any;
let app: express.Express;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let signupRepo: SignupEventRepository;
const crawlJobs: any[] = [];

async function signup(body: any) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        { hostname: '127.0.0.1', port, path: '/api/auth/signup', method: 'POST', headers: { 'Content-Type': 'application/json' } },
        (res) => {
          let data = '';
          res.on('data', (c: string) => { data += c; });
          res.on('end', () => {
            server.close();
            let parsed: any = null;
            try { parsed = data ? JSON.parse(data) : null; } catch { /* text */ }
            resolve({ status: res.statusCode || 0, body: parsed });
          });
        },
      );
      r.on('error', (err) => { server.close(); reject(err); });
      r.write(JSON.stringify(body));
      r.end();
    });
  });
}

const base = (email: string) => ({ email, password: 'password123', name: 'Sec33 Founder' });

beforeAll(() => {
  db = createDatabase(':memory:');
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  signupRepo = new SignupEventRepository(db);
  const fakeQueue = {
    enqueueCrawl: (job: any) => { crawlJobs.push(job); return { id: 'job-sec33' }; },
  };
  app = express();
  app.use(express.json());
  app.use('/api/auth', createAuthRoutes(
    userRepo, tenantRepo, new RefreshTokenRepository(db), JWT_SECRET,
    new WidgetConfigRepository(db), fakeQueue as any, signupRepo,
  ));
});
afterAll(() => { db.close(); });

describe('security33 signup websiteUrl validation', () => {
  it('rejects a data: websiteUrl and stores nothing', async () => {
    const res = await signup({ ...base('data@sec33.test'), websiteUrl: 'data:text/html,<script>alert(1)</script>' });
    expect(res.status).toBe(400);
    expect(userRepo.findByEmail('data@sec33.test')).toBeFalsy();
    expect(signupRepo.list({ search: 'data@sec33.test' }).items).toHaveLength(0);
  });

  it('rejects a javascript: websiteUrl', async () => {
    const res = await signup({ ...base('js@sec33.test'), websiteUrl: 'javascript:alert(1)' });
    expect(res.status).toBe(400);
    expect(userRepo.findByEmail('js@sec33.test')).toBeFalsy();
  });

  it('rejects an oversized websiteUrl', async () => {
    const res = await signup({ ...base('big@sec33.test'), websiteUrl: `https://example.com/${'a'.repeat(2100)}` });
    expect(res.status).toBe(400);
    expect(userRepo.findByEmail('big@sec33.test')).toBeFalsy();
  });

  it('normalizes a bare domain everywhere it lands (tenant, signup event, crawl)', async () => {
    const res = await signup({ ...base('bare@sec33.test'), websiteUrl: 'bare-shop.example.com' });
    expect(res.status).toBe(201);
    const tenant = tenantRepo.findById(res.body.tenant.id);
    expect((tenant?.settings as any)?.business?.website).toBe('https://bare-shop.example.com/');
    const events = signupRepo.list({ search: 'bare@sec33.test' }).items;
    expect(events).toHaveLength(1);
    expect(events[0].website).toBe('https://bare-shop.example.com/');
    expect(crawlJobs[crawlJobs.length - 1].websiteUrl).toBe('https://bare-shop.example.com/');
  });

  it('strips embedded credentials from the stored website', async () => {
    const res = await signup({ ...base('creds@sec33.test'), websiteUrl: 'https://user:pass@creds-shop.example.com/' });
    expect(res.status).toBe(201);
    const tenant = tenantRepo.findById(res.body.tenant.id);
    expect((tenant?.settings as any)?.business?.website).toBe('https://creds-shop.example.com/');
    expect(signupRepo.list({ search: 'creds@sec33.test' }).items[0].website)
      .toBe('https://creds-shop.example.com/');
  });

  it('control: signup without a website still works', async () => {
    const res = await signup(base('none@sec33.test'));
    expect(res.status).toBe(201);
  });

  it('owner dashboard never linkifies the raw stored website', () => {
    const src = readFileSync(
      join(__dirname, '../../../../../frontend/src/pages/admin/owner/SignupDashboard.tsx'), 'utf8');
    expect(src).not.toContain('href={item.website}');
    expect(src).toContain('safeWebsiteHref');
  });
});
