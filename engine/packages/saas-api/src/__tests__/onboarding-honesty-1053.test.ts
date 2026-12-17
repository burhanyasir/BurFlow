import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import Database from 'better-sqlite3';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, UsageRepository, KbDocumentRepository,
  OnboardingProgressRepository, KnowledgeBaseRepository, WidgetConfigRepository, generateToken,
} from '@conversation-engine/saas-core';
import { createOnboardingRoutes } from '../routes/onboarding';
import { createWidgetRoutes } from '../routes/widget';

const TEST_DB = join(__dirname, '__test_onboarding_honesty_1053__.db');
const JWT_SECRET = '<redacted>';
let db: Database.Database; let app: express.Express; let token: string; let tenantId: string; let slug: string;

async function request(method: string, path: string, body?: any) {
  return new Promise<{ status: number; body: any; text: string }>((resolve, reject) => {
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request({ hostname: '127.0.0.1', port, path, method,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` } }, (res) => {
        let data = ''; res.on('data', (c: string) => { data += c; });
        res.on('end', () => { server.close(); let parsed: any = null; try { parsed = JSON.parse(data); } catch {} resolve({ status: res.statusCode || 0, body: parsed, text: data }); });
      });
      r.on('error', (e) => { server.close(); reject(e); });
      if (body) r.write(JSON.stringify(body)); r.end();
    });
  });
}

beforeAll(() => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  const userRepo = new UserRepository(db); const tenantRepo = new TenantRepository(db);
  const owner = userRepo.create({ email: 'o@acme.com', password: 'password123', name: 'Owner' });
  const tenant = tenantRepo.create({ name: 'Acme Pets', ownerId: owner.id, notificationEmail: owner.email });
  tenantId = tenant.id; slug = (tenant as any).slug;
  token = generateToken({ sub: owner.id, email: owner.email, name: owner.name, tenantId, role: 'owner' }, JWT_SECRET);
  app = express(); app.use(express.json());
  app.use('/api/onboarding', createOnboardingRoutes(
    new OnboardingProgressRepository(db), new ConversationRepository(db), new MessageRepository(db),
    new UsageRepository(db), new KbDocumentRepository(db), userRepo, JWT_SECRET,
    new KnowledgeBaseRepository(db), new WidgetConfigRepository(db), tenantRepo));
  app.use('/api/widget', createWidgetRoutes(new WidgetConfigRepository(db), JWT_SECRET, tenantRepo, db as any));
});
afterAll(() => { db.close(); if (existsSync(TEST_DB)) rmSync(TEST_DB); });

describe('onboarding honesty (1053)', () => {
  it('PUT cannot fake 100%/completed/installed; percentage is derived', async () => {
    const res = await request('PUT', '/api/onboarding/progress', {
      completedSteps: ['welcome', 'bogus-step'], completionPercentage: 100,
      onboardingStatus: 'completed', widgetInstalled: true,
      firstSuccessfulConversation: 'fake', demoDataLoaded: true,
    });
    expect(res.status).toBe(200);
    expect(res.body.progress.completedSteps).toEqual(['welcome']);
    expect(res.body.progress.completionPercentage).toBe(11);
    expect(res.body.progress.onboardingStatus).toBe('in_progress');
    expect(res.body.progress.widgetInstalled).toBeFalsy();
    expect(res.body.progress.firstSuccessfulConversation).toBeFalsy();
  });

  it('complete-step rejects invented step names', async () => {
    for (const step of ['x1', 'x2']) {
      const res = await request('POST', '/api/onboarding/progress/complete-step', { step });
      expect(res.status).toBe(400);
    }
    const ok = await request('POST', '/api/onboarding/progress/complete-step', { step: 'workspace' });
    expect(ok.status).toBe(200);
    expect(ok.body.progress.completionPercentage).toBe(22);
  });

  it('finishing wizard (success step) completes status with honest pct', async () => {
    const res = await request('PUT', '/api/onboarding/progress', {
      completedSteps: [0, 1, 'success'], currentStep: 'success',
    });
    expect(res.body.progress.completedSteps).toEqual(['welcome', 'workspace', 'success']);
    expect(res.body.progress.completionPercentage).toBe(33);
    expect(res.body.progress.onboardingStatus).toBe('completed');
    expect(res.body.progress.completedAt).toBeTruthy();
  });

  it('server snippet carries slug (verify-install compatible), no styles.css 404', async () => {
    const res = await request('GET', '/api/widget/snippet');
    expect(res.status).toBe(200);
    expect(res.text).toContain(`data-tenant-id', '${slug}'`);
    expect(res.text).not.toContain('styles.css');
  });
});
