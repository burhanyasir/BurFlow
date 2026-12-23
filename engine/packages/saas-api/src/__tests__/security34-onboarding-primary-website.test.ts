/**
 * Security34: onboarding `primaryWebsite` was the last website write
 * path storing the raw client string verbatim. Signup (security33),
 * tenant create/update and branding/widget URLs all normalize or
 * scheme-guard, but PUT /onboarding/progress passed `primaryWebsite`
 * straight into onboarding_progress: `data:text/html,...`,
 * credential-bearing (`https://trusted@evil`) and unbounded-length
 * values were stored and handed back by GET /progress, and a
 * non-string value (object/array) hit the SQLite binder and 500'd.
 * Admin-gated and own-tenant, so lower severity than signup — but it
 * is the same stored-raw-URL class, and any future surface that
 * linkifies progress.primaryWebsite would inherit it. It now runs
 * the shared normalizeWebsiteUrl (bare domain or http(s), dotted
 * host, 2048 cap, credentials stripped): invalid non-empty = 400
 * like signup/tenants, empty/absent = leave stored value untouched
 * (completeOnboarding sends '' when no website was entered), and the
 * allowlist seed only ever sees a normalized URL, so pre-fix rows
 * stay inert.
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

const JWT_SECRET = 'sec34-test-value';

let db: any;
let app: express.Express;
let onboardingRepo: OnboardingProgressRepository;
let widgetRepo: WidgetConfigRepository;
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

beforeAll(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  onboardingRepo = new OnboardingProgressRepository(db);
  widgetRepo = new WidgetConfigRepository(db);
  const owner = userRepo.create({ email: 'owner@sec34.com', password: 'password123', name: 'Sec34 Owner' });
  const tenant = tenantRepo.create({ name: 'Sec34 Pets', ownerId: owner.id, notificationEmail: owner.email });
  tenantId = tenant.id;
  ownerToken = generateToken(
    { sub: owner.id, email: owner.email, name: owner.name, tenantId: tenant.id, role: 'owner' },
    JWT_SECRET,
  );
  app = express();
  app.use(express.json());
  app.use('/api/onboarding', createOnboardingRoutes(
    onboardingRepo, new ConversationRepository(db), new MessageRepository(db),
    new UsageRepository(db), new KbDocumentRepository(db), userRepo, JWT_SECRET,
    new KnowledgeBaseRepository(db), widgetRepo, tenantRepo,
  ));
});
afterAll(() => { db.close(); });

describe('security34 onboarding primaryWebsite normalization', () => {
  it('control: bare domain is stored normalized and seeds the allowlist', async () => {
    const res = await put({ completedSteps: ['workspace'], primaryWebsite: 'shop.example.com' });
    expect(res.status).toBe(200);
    expect(res.body.progress.primaryWebsite).toBe('https://shop.example.com/');
    expect(widgetRepo.get(tenantId)?.allowedDomains).toContain('shop.example.com');
  });

  it('data: URL is rejected, not stored', async () => {
    const res = await put({ primaryWebsite: 'data:text/html,<script>alert(1)</script>' });
    expect(res.status).toBe(400);
    expect(onboardingRepo.get(tenantId)?.primaryWebsite).toBe('https://shop.example.com/');
  });

  it('javascript: URL is rejected, not stored', async () => {
    const res = await put({ primaryWebsite: 'javascript:alert(1)' });
    expect(res.status).toBe(400);
    expect(onboardingRepo.get(tenantId)?.primaryWebsite).toBe('https://shop.example.com/');
  });

  it('embedded credentials are stripped', async () => {
    const res = await put({ primaryWebsite: 'https://trusted.example@evil.example/path' });
    expect(res.status).toBe(200);
    expect(res.body.progress.primaryWebsite).toBe('https://evil.example/path');
  });

  it('oversized value is rejected, not stored unbounded', async () => {
    const res = await put({ primaryWebsite: `https://example.com/${'a'.repeat(3000)}` });
    expect(res.status).toBe(400);
    expect(onboardingRepo.get(tenantId)?.primaryWebsite).toBe('https://evil.example/path');
  });

  it('non-string value is a 400, not a binder 500', async () => {
    const res = await put({ primaryWebsite: { href: 'https://example.com' } });
    expect(res.status).toBe(400);
    expect(onboardingRepo.get(tenantId)?.primaryWebsite).toBe('https://evil.example/path');
  });

  it('empty string (completeOnboarding, no website entered) keeps the stored value', async () => {
    const res = await put({ completedSteps: ['success'], primaryWebsite: '' });
    expect(res.status).toBe(200);
    expect(res.body.progress.primaryWebsite).toBe('https://evil.example/path');
    expect(res.body.progress.onboardingStatus).toBe('completed');
  });

  it('absent primaryWebsite leaves the stored value untouched', async () => {
    const res = await put({ completedSteps: ['workspace'] });
    expect(res.status).toBe(200);
    expect(res.body.progress.primaryWebsite).toBe('https://evil.example/path');
  });

  it('pre-fix raw row does not seed the allowlist on a later progress write', async () => {
    // Simulate a row written before this fix.
    onboardingRepo.update(tenantId, { primaryWebsite: 'data:text/html,<script>alert(1)</script>' });
    widgetRepo.upsert(tenantId, { allowedDomains: [] });
    const res = await put({ completedSteps: ['embed'] });
    expect(res.status).toBe(200);
    expect(widgetRepo.get(tenantId)?.allowedDomains ?? []).toEqual([]);
  });
});
