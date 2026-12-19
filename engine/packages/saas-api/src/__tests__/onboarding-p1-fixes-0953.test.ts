import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import Database from 'better-sqlite3';
import {
  createDatabase, UserRepository, TenantRepository, RefreshTokenRepository,
  ConversationRepository, MessageRepository, UsageRepository, KbDocumentRepository,
  OnboardingProgressRepository, KnowledgeBaseRepository, WidgetConfigRepository,
  generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { createTenantRoutes } from '../routes/tenants';
import { createOnboardingRoutes } from '../routes/onboarding';
import { createAuthRoutes } from '../routes/auth';
import { createWidgetRoutes, mergeBusinessProfile } from '../routes/widget';

/**
 * Onboarding P1 fixes (2026-12-19 hunt):
 *  P1-1 Step 5 save must not wipe scan-derived widget profile/starters.
 *  P1-2 Step 2 industry edits on the auto-created tenant must persist
 *       as the explicit canonical business type.
 *  P1-3 Signup websiteUrl reaches the backend (allowlist + crawl seed).
 */
const TEST_DB = join(__dirname, '__test_onboarding_p1_0953__.db');
const JWT_SECRET = 'test-secret-onboarding-p1-0953';

let db: Database.Database;
let tenantRepo: TenantRepository;
let widgetRepo: WidgetConfigRepository;
let app: express.Express;
let ownerToken: string;
let tenantId: string;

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
          let parsed: any = null;
          try { parsed = data ? JSON.parse(data) : null; } catch { /* text */ }
          resolve({ status: res.statusCode || 0, body: parsed });
        });
      });
      r.on('error', (err) => { server.close(); reject(err); });
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

const SCAN_PROFILE = {
  businessType: 'pet', business_type: 'pet', _businessTypeSource: 'scan',
  systemPromptHint: 'Pet store hint', description: 'Cooling vests for dogs',
  ctaTexts: ['Shop vests'],
};

beforeAll(() => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  const userRepo = new UserRepository(db);
  tenantRepo = new TenantRepository(db);
  widgetRepo = new WidgetConfigRepository(db);
  const owner = userRepo.create({ email: 'owner@p1.com', password: 'password123', name: 'P1 Owner' });
  const tenant = tenantRepo.create({ name: 'P1 Pets', ownerId: owner.id, notificationEmail: owner.email });
  tenantId = tenant.id;
  ownerToken = generateToken(
    { sub: owner.id, email: owner.email, name: owner.name, tenantId: tenant.id, role: 'owner' },
    JWT_SECRET,
  );
  // Scan already ran: vertical type, prompt hint, starters, brand colour.
  widgetRepo.upsert(tenantId, {
    companyName: 'P1 Pets', primaryColor: '#123456', greeting: 'Woof! Need a vest?',
    starterOptions: ['Check a price', 'Size help'],
    businessProfile: { ...SCAN_PROFILE },
  });

  app = express();
  app.use(express.json());
  app.use('/api/tenants', authMiddleware(JWT_SECRET),
    createTenantRoutes(tenantRepo, userRepo, JWT_SECRET, { widgetConfigRepo: widgetRepo }));
  app.use('/api/onboarding', createOnboardingRoutes(
    new OnboardingProgressRepository(db), new ConversationRepository(db), new MessageRepository(db),
    new UsageRepository(db), new KbDocumentRepository(db), userRepo, JWT_SECRET,
    new KnowledgeBaseRepository(db), widgetRepo, tenantRepo));
  app.use('/api/widget', createWidgetRoutes(widgetRepo, JWT_SECRET, tenantRepo, db as any));
  app.use('/api/auth', createAuthRoutes(userRepo, tenantRepo, new RefreshTokenRepository(db), JWT_SECRET, widgetRepo));
});
afterAll(() => { db.close(); if (existsSync(TEST_DB)) rmSync(TEST_DB); });

describe('P1-1 mergeBusinessProfile', () => {
  it('preserves scan-derived keys, incoming wins per-key', () => {
    const merged = mergeBusinessProfile({ ...SCAN_PROFILE }, { industry: 'Pet' });
    expect(merged.systemPromptHint).toBe('Pet store hint');
    expect(merged.ctaTexts).toEqual(['Shop vests']);
    expect(merged.business_type).toBe('pet');
    expect(merged.industry).toBe('Pet');
  });

  it('owner type change is marked explicit; same-type round-trip keeps scan source', () => {
    expect(mergeBusinessProfile({ ...SCAN_PROFILE }, { industry: 'E-commerce' })._businessTypeSource)
      .toBe('explicit');
    expect(mergeBusinessProfile({ ...SCAN_PROFILE }, { businessType: 'pet' })._businessTypeSource)
      .toBe('scan');
  });
});

describe('P1-1 widget config save does not wipe the scan', () => {
  it('partial save (greeting only) keeps starters, colour and profile', async () => {
    const res = await request('PUT', '/api/widget/config', { greeting: 'Hello from Step 5' }, ownerToken);
    expect(res.status).toBe(200);
    const cfg = widgetRepo.get(tenantId)!;
    expect(cfg.greeting).toBe('Hello from Step 5');
    expect(cfg.starterOptions).toEqual(['Check a price', 'Size help']);
    expect(cfg.primaryColor).toBe('#123456');
    expect((cfg.businessProfile as any).systemPromptHint).toBe('Pet store hint');
    expect((cfg.businessProfile as any).business_type).toBe('pet');
  });

  it('businessProfile payload merges instead of replacing', async () => {
    const res = await request('PUT', '/api/widget/config',
      { businessProfile: { industry: 'Pet' } }, ownerToken);
    expect(res.status).toBe(200);
    const profile = widgetRepo.get(tenantId)!.businessProfile as any;
    expect(profile.industry).toBe('Pet');
    expect(profile.systemPromptHint).toBe('Pet store hint');
    expect(profile.description).toBe('Cooling vests for dogs');
    expect(profile._businessTypeSource).toBe('explicit');
  });
});

describe('P1-2 Step 2 industry persists as explicit canonical type', () => {
  it('PUT tenant industry maps to canonical vertical, scan fields survive', async () => {
    const res = await request('PUT', `/api/tenants/${tenantId}`,
      { name: 'P1 Home', website: 'https://p1home.example.com', industry: 'Home & Living' }, ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.tenant.industry).toBe('Home & Living');
    const profile = widgetRepo.get(tenantId)!.businessProfile as any;
    expect(profile.business_type).toBe('home');
    expect(profile.businessType).toBe('home');
    expect(profile.industry).toBe('Home & Living');
    expect(profile._businessTypeSource).toBe('explicit');
    expect(profile.systemPromptHint).toBe('Pet store hint');
  });

  it('POST tenant with industry writes explicit type immediately', async () => {
    const res = await request('POST', '/api/tenants',
      { name: 'P1 Beauty', website: 'https://p1beauty.example.com', industry: 'Beauty' }, ownerToken);
    expect(res.status).toBe(201);
    const profile = widgetRepo.get(res.body.tenant.id)!.businessProfile as any;
    expect(profile.business_type).toBe('beauty');
    expect(profile._businessTypeSource).toBe('explicit');
  });

  it('onboarding progress stores canonical businessType, not the raw label', async () => {
    const res = await request('PUT', '/api/onboarding/progress',
      { completedSteps: ['welcome', 'workspace', 'success'], currentStep: 'success', businessType: 'Home & Living' },
      ownerToken);
    expect(res.status).toBe(200);
    expect(res.body.progress.businessType).toBe('home');
  });
});

describe('P1-3 signup websiteUrl reaches the backend', () => {
  it('seeds the widget domain allowlist from the signup website', async () => {
    const res = await request('POST', '/api/auth/signup', {
      email: 'founder@p1scan.com', password: 'password123', name: 'Scan Founder',
      companyName: 'P1 Scan', websiteUrl: 'https://p1scan.example.com/',
    });
    expect(res.status).toBe(201);
    const cfg = widgetRepo.get(res.body.tenant.id)!;
    expect(cfg.allowedDomains).toContain('p1scan.example.com');
    const tenant = tenantRepo.findById(res.body.tenant.id);
    expect((tenant?.settings as any)?.business?.website).toBe('https://p1scan.example.com/');
  });
});
