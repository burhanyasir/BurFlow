/**
 * Security35: onboarding `businessProfile` was stored as raw client
 * JSON with no shape/size cap. PUT /onboarding/progress passed it
 * straight into onboarding_progress.business_profile (JSON.stringify
 * in the repository, JSON.parse on every read): a scalar/array/null
 * value broke the Record<string, unknown> contract every reader
 * assumes, an admin could park ~1MB (the authed body limit) of
 * arbitrary nested JSON per tenant row that GET /progress then
 * parses and echoes forever, and dangerous keys (__proto__ etc.)
 * were persisted verbatim for any future merge/spread consumer.
 * Admin-gated and own-tenant, so lower severity — but the only real
 * producer (frontend completeOnboarding) sends the derived
 * BusinessIntelligenceSnapshot: ~18 flat keys, strings / string[] /
 * numbers, ~1-2KB. A plain-object + serialized-size + depth +
 * dangerous-key guard therefore cannot break a normal profile.
 * Invalid = 400 and the stored profile is untouched; absent leaves
 * it untouched (progress writes without a profile stay legal).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import {
  createDatabase, UserRepository, TenantRepository,
  ConversationRepository, MessageRepository, UsageRepository,
  KbDocumentRepository, OnboardingProgressRepository,
  KnowledgeBaseRepository, WidgetConfigRepository, generateToken,
} from '@conversation-engine/saas-core';
import { createOnboardingRoutes } from '../routes/onboarding';

const JWT_SECRET = 'sec35-test-value';

let db: any;
let app: express.Express;
let onboardingRepo: OnboardingProgressRepository;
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
      if (body !== undefined) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

const put = (body: any) => request('PUT', '/api/onboarding/progress', body, ownerToken);

// Shape of the real producer: frontend deriveBusinessIntelligenceSnapshot.
const NORMAL_PROFILE = {
  businessName: 'Sec35 Pets', industry: 'Pet retail',
  productsAndServices: ['Product discovery', 'Shipping & returns guidance'],
  pricingModel: 'guided offer selection',
  idealCustomer: 'Visitors evaluating pet retail solutions',
  trustSignals: ['website-grounded guidance'],
  conversionOpportunities: ['Clarify pricing and plan options'],
  missingWebsiteContent: ['social proof and testimonials'],
  intelligenceScore: 40, conversionScore: 33, trustScore: 33, salesReadinessScore: 25,
  evidenceCount: 2, evidenceTotal: 5,
  evidenceSignals: ['documents uploaded', 'website added'],
  recommendedNextAction: 'Install the widget and make the first message point visitors toward products.',
  welcomeMessage: 'Welcome to Sec35 Pets 👋 I can help you choose the right product discovery.',
  suggestedQuestions: ['View Products', 'Compare Plans', 'Pricing'],
};

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  onboardingRepo = new OnboardingProgressRepository(db);
  const owner = userRepo.create({ email: 'owner@sec35.com', password: 'password123', name: 'Sec35 Owner' });
  const tenant = tenantRepo.create({ name: 'Sec35 Pets', ownerId: owner.id, notificationEmail: owner.email });
  tenantId = tenant.id;
  ownerToken = generateToken(
    { sub: owner.id, email: owner.email, name: owner.name, tenantId: tenant.id, role: 'owner' },
    JWT_SECRET,
  );
  app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/onboarding', createOnboardingRoutes(
    onboardingRepo, new ConversationRepository(db), new MessageRepository(db),
    new UsageRepository(db), new KbDocumentRepository(db), userRepo, JWT_SECRET,
    new KnowledgeBaseRepository(db), new WidgetConfigRepository(db), tenantRepo,
  ));
});
afterAll(() => { db.close(); });

describe('security35 onboarding businessProfile shape/size guard', () => {
  it('control: normal derived snapshot is stored and returned', async () => {
    const res = await put({ completedSteps: ['success'], businessProfile: NORMAL_PROFILE });
    expect(res.status).toBe(200);
    expect(res.body.progress.businessProfile).toEqual(NORMAL_PROFILE);
  });

  it('oversized profile is rejected, stored profile untouched', async () => {
    const res = await put({ businessProfile: { blob: 'a'.repeat(100_000) } });
    expect(res.status).toBe(400);
    expect(onboardingRepo.get(tenantId)?.businessProfile).toEqual(NORMAL_PROFILE);
  });

  it('scalar profile is rejected (contract is a record)', async () => {
    const res = await put({ businessProfile: 'not-an-object' });
    expect(res.status).toBe(400);
    expect(onboardingRepo.get(tenantId)?.businessProfile).toEqual(NORMAL_PROFILE);
  });

  it('array profile is rejected', async () => {
    const res = await put({ businessProfile: [{ businessName: 'x' }] });
    expect(res.status).toBe(400);
    expect(onboardingRepo.get(tenantId)?.businessProfile).toEqual(NORMAL_PROFILE);
  });

  it('null profile is rejected, not stored as a wipe', async () => {
    const res = await put({ businessProfile: null });
    expect(res.status).toBe(400);
    expect(onboardingRepo.get(tenantId)?.businessProfile).toEqual(NORMAL_PROFILE);
  });

  it('deeply nested profile is rejected', async () => {
    let deep: any = { leaf: true };
    for (let i = 0; i < 30; i++) deep = { nested: deep };
    const res = await put({ businessProfile: deep });
    expect(res.status).toBe(400);
    expect(onboardingRepo.get(tenantId)?.businessProfile).toEqual(NORMAL_PROFILE);
  });

  it('dangerous keys are rejected, top-level and nested', async () => {
    const top = await put({ businessProfile: JSON.parse('{"__proto__":{"polluted":true}}') });
    expect(top.status).toBe(400);
    const nested = await put({ businessProfile: JSON.parse('{"a":{"constructor":{"prototype":{"polluted":true}}}}') });
    expect(nested.status).toBe(400);
    expect(({} as any).polluted).toBeUndefined();
    expect(onboardingRepo.get(tenantId)?.businessProfile).toEqual(NORMAL_PROFILE);
  });

  it('absent businessProfile leaves the stored profile untouched', async () => {
    const res = await put({ completedSteps: ['workspace'] });
    expect(res.status).toBe(200);
    expect(res.body.progress.businessProfile).toEqual(NORMAL_PROFILE);
  });

  it('empty object profile is legal (no snapshot derived yet)', async () => {
    const res = await put({ businessProfile: {} });
    expect(res.status).toBe(200);
    expect(res.body.progress.businessProfile).toEqual({});
  });
});
