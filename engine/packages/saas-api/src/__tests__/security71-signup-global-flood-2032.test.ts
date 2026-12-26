/**
 * Security71 (supervisor Team 6, 2026-12-26 20:32 PKT): unauthenticated
 * account creation was bounded only per source IP (10/15min on
 * /api/auth/signup and /api/auth/register in index.ts), so rotating
 * source IPs drove unbounded signups. Each accepted signup is
 * expensive and externally visible: a bcrypt-12 password hash, user +
 * tenant + widget-config + signup-event rows, a verification email
 * (shared sender quota/reputation), and — when websiteUrl is present
 * — a background crawl job (20 pages) against an attacker-chosen
 * site. Twins already carry constant/tenant ceilings (health probes
 * 600/min security70, widget bootstrap, chat history); signup, the
 * most expensive unauthenticated write, had none.
 * Fix: one shared constant bucket across BOTH aliases (alternating
 * /signup and /register must not double the ceiling), mounted in
 * index.ts beside the per-IP limiters. 120/15min = 480/hour is far
 * above legitimate signup cadence for a pre-scale SaaS while bounding
 * hash/email/crawl burn to 8/min sustained. Login and every other
 * auth surface are untouched, so a signup flood cannot lock existing
 * users out.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createAuthRoutes } from '../routes/auth';
import * as rateLimitModule from '../middleware/rate-limit';
import { setEmailProvider, ConsoleEmailProvider } from '../services/email';

const JWT_SECRET = 'security71-test-secret';
const EXPECTED_CAP = 120;
const CAP =
  (rateLimitModule as any).SIGNUP_GLOBAL_MAX_PER_15MIN ?? EXPECTED_CAP;
// On the unfixed base the shared ceiling does not exist: fall through
// so the flood below demonstrates the defect behaviourally (every
// rotating-IP signup accepted) instead of failing on a missing import.
const signupGlobalRateLimit =
  (rateLimitModule as any).signupGlobalRateLimit ??
  ((_req: any, _res: any, next: any) => next());

let server: http.Server;
let port = 0;
let ipCounter = 0;
let usersCreated = 0;
let crawlJobs = 0;
let emailsSent = 0;

function request(path: string, body: any): Promise<number> {
  ipCounter += 1;
  const ip = `198.51.${Math.floor(ipCounter / 250) % 250}.${(ipCounter % 250) + 1}`;
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const r = http.request(
      {
        hostname: '127.0.0.1', port, path, method: 'POST',
        // Rotating source IPs: the per-IP limiter must not be the bound.
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
          'X-Forwarded-For': ip,
        },
        agent: false,
      },
      (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode || 0));
      },
    );
    r.on('error', reject);
    r.end(payload);
  });
}

beforeAll(async () => {
  setEmailProvider({
    send: async () => { emailsSent += 1; return true; },
  } as any);
  const userRepo = {
    findByEmail: () => null,
    create: (input: any) => {
      usersCreated += 1;
      return {
        id: `user-${usersCreated}`, email: input.email, name: input.name,
        emailVerified: false, tokenVersion: 0,
      };
    },
  };
  const tenantRepo = {
    create: (input: any) => ({
      id: `tenant-${usersCreated}`, name: input.name,
      slug: `tenant-${usersCreated}`, plan: 'free',
    }),
    roleForUser: () => 'owner',
  };
  const refreshTokenRepo = { create: () => ({}) };
  const widgetConfigRepo = { upsert: () => ({}) };
  const kbJobQueue = {
    enqueueCrawl: () => { crawlJobs += 1; return { id: `job-${crawlJobs}` }; },
  };
  const signupEventRepo = { create: () => ({}) };

  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  // Mirror index.ts: the shared ceiling on both signup aliases.
  app.use('/api/auth/signup', signupGlobalRateLimit);
  app.use('/api/auth/register', signupGlobalRateLimit);
  app.use('/api/auth', createAuthRoutes(
    userRepo as any, tenantRepo as any, refreshTokenRepo as any, JWT_SECRET,
    widgetConfigRepo as any, kbJobQueue as any, signupEventRepo as any,
  ));
  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      port = (server.address() as any).port;
      resolve();
    });
  });
});

afterAll(async () => {
  setEmailProvider(new ConsoleEmailProvider());
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('security71 signup global flood ceiling', () => {
  it('index.ts mounts the shared ceiling on both signup aliases', () => {
    const indexSource = readFileSync(join(__dirname, '..', 'index.ts'), 'utf8');
    expect(indexSource).toMatch(/app\.use\('\/api\/auth\/signup', signupGlobalRateLimit\)/);
    expect(indexSource).toMatch(/app\.use\('\/api\/auth\/register', signupGlobalRateLimit\)/);
  });

  it('caps rotating-IP signups across alternating aliases at the shared ceiling', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < CAP + 5; i += 1) {
      const path = i % 2 === 0 ? '/api/auth/signup' : '/api/auth/register';
      statuses.push(await request(path, {
        email: `flood-${i}@sec71.test`,
        password: 'password123',
        name: 'Sec71 Founder',
        websiteUrl: `https://shop-${i}.example.com`,
      }));
    }
    expect(statuses.filter((s) => s === 201)).toHaveLength(CAP);
    expect(statuses.filter((s) => s === 429)).toHaveLength(5);
    // Nothing expensive happens past the ceiling: no user row (bcrypt),
    // no crawl job, no verification email.
    expect(usersCreated).toBe(CAP);
    expect(crawlJobs).toBe(CAP);
    expect(emailsSent).toBe(CAP);
  });

  it('does not lock existing users out: login stays reachable after the flood', async () => {
    const status = await request('/api/auth/login', {
      email: 'nobody@sec71.test', password: 'password123',
    });
    expect(status).toBe(401);
  });
});
