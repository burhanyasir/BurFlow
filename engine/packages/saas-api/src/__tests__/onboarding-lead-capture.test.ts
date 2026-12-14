import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import express from 'express';
import http from 'http';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import Database from 'better-sqlite3';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  ConversationRepository, MessageRepository, UsageRepository, KbDocumentRepository,
  OnboardingProgressRepository, LeadRepository, HandoffRequestRepository, KnowledgeBaseRepository,
  generateToken, verifyToken,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { createTenantRoutes } from '../routes/tenants';
import { createOnboardingRoutes } from '../routes/onboarding';
import { createAuthRoutes } from '../routes/auth';
import { createWidgetHandoffHandler } from '../routes/widget-handoff';

const TEST_DB = join(__dirname, '__test_onboarding_lead_capture__.db');
const JWT_SECRET = 'test-secret-onboarding-lead-capture';

let db: Database.Database;
let userRepo: UserRepository;
let tenantRepo: TenantRepository;
let leadRepo: LeadRepository;
let app: express.Express;
let ownerToken: string;
let ownerId: string;
let firstTenantId: string;
const capturedAlerts: Array<{ leadId: string; message: string }> = [];

async function request(method: string, path: string, body?: any, token?: string) {
  return new Promise<{ status: number; body: any }>((resolve, reject) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (token) headers.Authorization = `Bearer ${token}`;
      const r = http.request({ hostname: '127.0.0.1', port, path, method, headers }, (res) => {
        let data = '';
        res.on('data', (c: string) => { data += c; });
        res.on('end', () => {
          server.close();
          resolve({ status: res.statusCode || 0, body: data ? JSON.parse(data) : null });
        });
      });
      r.on('error', (err) => { server.close(); reject(err); });
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

beforeAll(() => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  leadRepo = new LeadRepository(db);
  const conversationRepo = new ConversationRepository(db);
  const handoffRepo = new HandoffRequestRepository(db);

  const owner = userRepo.create({ email: 'owner@acme.com', password: 'password123', name: 'Acme Owner' });
  ownerId = owner.id;
  const first = tenantRepo.create({ name: 'Acme First', ownerId: owner.id, notificationEmail: owner.email });
  firstTenantId = first.id;
  ownerToken = generateToken(
    { sub: owner.id, email: owner.email, name: owner.name, tenantId: first.id, role: 'owner' },
    JWT_SECRET,
  );

  app = express();
  app.use(express.json());
  app.use('/api/tenants', authMiddleware(JWT_SECRET), createTenantRoutes(tenantRepo, userRepo, JWT_SECRET));
  app.use('/api/onboarding', createOnboardingRoutes(
    new OnboardingProgressRepository(db), conversationRepo, new MessageRepository(db),
    new UsageRepository(db), new KbDocumentRepository(db), userRepo, JWT_SECRET, new KnowledgeBaseRepository(db),
  ));
  app.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, new RefreshTokenRepository(db), JWT_SECRET));
  // Simulate the widget-token auth result: tenant context on the request.
  app.post('/api/widget/handoff', (req: any, _res: any, next: any) => {
    req.tenantId = firstTenantId;
    next();
  }, createWidgetHandoffHandler({
    conversationRepo,
    handoffRepo,
    leadRepo,
    onLeadCaptured: (lead, message) => capturedAlerts.push({ leadId: lead.id, message }),
  }));
});

afterEach(() => {
  delete process.env.ALLOW_DEMO_SEED;
  if (process.env.NODE_ENV === 'production') delete process.env.NODE_ENV;
});

afterAll(() => {
  try { db.close(); } catch {}
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('B8 — onboarding workspace creation', () => {
  it('persists website + industry on the tenant and returns a JWT scoped to the new tenant', async () => {
    const res = await request('POST', '/api/tenants', {
      name: 'Acme Sales',
      website: 'acme.example.com',
      industry: 'SaaS',
    }, ownerToken);
    expect(res.status).toBe(201);
    expect(res.body.tenant.website).toBe('https://acme.example.com/');
    expect(res.body.tenant.industry).toBe('SaaS');
    expect(res.body.token).toBeTruthy();

    const payload = verifyToken(res.body.token, JWT_SECRET);
    expect(payload?.tenantId).toBe(res.body.tenant.id);
    expect(payload?.tenantId).not.toBe(firstTenantId);
    expect(payload?.sub).toBe(ownerId);

    const stored = tenantRepo.findById(res.body.tenant.id);
    expect((stored?.settings as any)?.business?.website).toBe('https://acme.example.com/');
    expect((stored?.settings as any)?.business?.industry).toBe('SaaS');
    // Lead notifications default to the owner email.
    expect(stored?.notificationEmail).toBe('owner@acme.com');
  });

  it('rejects an invalid website instead of silently dropping it', async () => {
    const res = await request('POST', '/api/tenants', { name: 'Bad Site', website: 'not a url' }, ownerToken);
    expect(res.status).toBe(400);
  });

  it('lists tenants with their carried website + industry for restore', async () => {
    const res = await request('GET', '/api/tenants', undefined, ownerToken);
    expect(res.status).toBe(200);
    const created = res.body.tenants.find((t: any) => t.name === 'Acme Sales');
    expect(created.website).toBe('https://acme.example.com/');
    expect(created.industry).toBe('SaaS');
  });

  it('signup defaults tenant notification email to the owner and persists the website', async () => {
    const res = await request('POST', '/api/auth/signup', {
      email: 'founder@newco.com', password: 'password123', name: 'New Founder',
      companyName: 'NewCo', websiteUrl: 'https://newco.example.com',
    });
    expect(res.status).toBe(201);
    const tenant = tenantRepo.findById(res.body.tenant.id);
    expect(tenant?.notificationEmail).toBe('founder@newco.com');
    expect((tenant?.settings as any)?.business?.website).toBe('https://newco.example.com');
  });
});

describe('B8 — seed-demo gate', () => {
  it('refuses to seed fake conversations in production by default', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.ALLOW_DEMO_SEED;
    const res = await request('POST', '/api/onboarding/seed-demo-data', {}, ownerToken);
    expect(res.status).toBe(403);
    expect(leadRepo.findByTenant(firstTenantId).total).toBe(0);
  });

  it('allows seeding in production only with explicit ALLOW_DEMO_SEED=true', async () => {
    process.env.NODE_ENV = 'production';
    process.env.ALLOW_DEMO_SEED = 'true';
    const res = await request('POST', '/api/onboarding/seed-demo-data', {}, ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.conversations).toBeGreaterThan(0);
  });
});

describe('B3 — widget handoff lead capture', () => {
  it('upserts a lead with email + phone and fires the tenant alert', async () => {
    const res = await request('POST', '/api/widget/handoff', {
      sessionId: 'sess-handoff-1',
      visitorEmail: 'buyer@prospect.com',
      phone: '+1 555 010 2030',
      message: 'Want a demo this week',
    });
    expect(res.status).toBe(200);
    expect(res.body.leadId).toBeTruthy();

    const lead = leadRepo.findBySession(firstTenantId, 'sess-handoff-1');
    expect(lead?.email).toBe('buyer@prospect.com');
    expect(lead?.phone).toBe('+1 555 010 2030');
    expect(lead?.buyingIntent).toBe('high');
    expect(lead?.metadata?.handoff).toBe(true);
    expect(capturedAlerts.some((a) => a.leadId === lead?.id)).toBe(true);
  });

  it('updates the same lead on a second handoff instead of duplicating it', async () => {
    const res = await request('POST', '/api/widget/handoff', {
      sessionId: 'sess-handoff-1',
      visitorEmail: 'buyer@prospect.com',
      phone: '+1 555 999 8888',
    });
    expect(res.status).toBe(200);
    const { leads, total } = leadRepo.findByTenant(firstTenantId);
    const matches = leads.filter((l) => l.sessionId === 'sess-handoff-1');
    expect(matches).toHaveLength(1);
    expect(matches[0].phone).toBe('+1 555 999 8888');
    expect(total).toBe(1);
  });

  it('rejects an invalid email', async () => {
    const res = await request('POST', '/api/widget/handoff', {
      sessionId: 'sess-handoff-2',
      visitorEmail: 'not-an-email',
    });
    expect(res.status).toBe(400);
  });
});
