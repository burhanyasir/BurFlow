/**
 * Security62 (supervisor round 2026-12-26 04:32, next unchecked
 * surface: unauthenticated public lead-capture email sends).
 * POST /api/public/leads is bounded only per IP (15/min). Every
 * captured lead sends a sales-notification email to the single
 * SALES_NOTIFY_EMAIL inbox, and a source=demo lead additionally sends
 * a booking email to the visitor-supplied address. The only dedupe is
 * same email + source + slot inside 10 minutes, so rotating IPs past
 * the per-IP limiter (and varying the demo slot) sends one email per
 * request: the sales inbox and any victim address named in demo
 * leads can be bombed, burning shared email quota/reputation.
 * Fix: bound the SENDS, never the capture — leads still persist and
 * return 201; sales notifications get a global hourly budget and
 * demo visitor mail a per-recipient cooldown claimed synchronously
 * before sending (parallel-safe, released on a failed send so a
 * legitimate retry can still mail).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import http from 'http';
import { createDatabase, LeadRepository, TenantRepository } from '@conversation-engine/saas-core';
import { createPublicRoutes } from '../routes/public';
import {
  setEmailProvider, ConsoleEmailProvider, EmailPayload, EmailService,
} from '../services/email';

const SALES = 'sales@synthetic.example';
const VICTIM = 'victim@synthetic.example';

class FakeEmailProvider implements EmailService {
  sent: EmailPayload[] = [];
  result = true;
  async send(payload: EmailPayload): Promise<boolean> {
    this.sent.push(payload);
    return this.result;
  }
  to(email: string): EmailPayload[] {
    return this.sent.filter((p) => p.to === email);
  }
}

let db: any;
let leadRepo: LeadRepository;
let tenantRepo: TenantRepository;
const fake = new FakeEmailProvider();
const prevSalesEnv = process.env.SALES_NOTIFY_EMAIL;
let ipCounter = 0;

async function withApp(fn: (post: (body: any) => Promise<{ status: number; body: any }>) => Promise<void>) {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use('/api/public', createPublicRoutes(leadRepo, tenantRepo));
  const server = app.listen(0);
  const port = (server.address() as any).port;
  const post = (body: any) => new Promise<{ status: number; body: any }>((resolve, reject) => {
    const data = JSON.stringify(body);
    // Rotating source IPs: the per-IP limiter must not be the bound.
    ipCounter += 1;
    const r = http.request(
      {
        hostname: '127.0.0.1', port, path: '/api/public/leads', method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': String(Buffer.byteLength(data)),
          'X-Forwarded-For': `198.51.100.${(ipCounter % 250) + 1}`,
        },
      },
      (res) => {
        let out = '';
        res.on('data', (c) => { out += c; });
        res.on('end', () => resolve({ status: res.statusCode || 0, body: out ? JSON.parse(out) : null }));
      },
    );
    r.on('error', reject);
    r.end(data);
  });
  try {
    await fn(post);
  } finally {
    server.close();
  }
}

async function flush(): Promise<void> {
  await new Promise((r) => setTimeout(r, 75));
}

beforeAll(() => {
  db = createDatabase(':memory:');
  leadRepo = new LeadRepository(db);
  tenantRepo = new TenantRepository(db);
  process.env.SALES_NOTIFY_EMAIL = SALES;
  setEmailProvider(fake);
});

afterAll(() => {
  setEmailProvider(new ConsoleEmailProvider());
  if (prevSalesEnv === undefined) delete process.env.SALES_NOTIFY_EMAIL;
  else process.env.SALES_NOTIFY_EMAIL = prevSalesEnv;
  try { db.close(); } catch { /* already closed */ }
});

describe('security62 public lead email flood', () => {
  it('demo leads naming one victim with varying slots send one visitor email, capture all', async () => {
    fake.sent = [];
    fake.result = true;
    const date = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await withApp(async (post) => {
      for (let i = 0; i < 6; i += 1) {
        const res = await post({
          source: 'demo', name: 'Synthetic Visitor', email: VICTIM,
          preferredDate: date, preferredTime: `1${i}:00`,
        });
        expect(res.status).toBe(201);
      }
    });
    await flush();
    expect(fake.to(VICTIM)).toHaveLength(1);
    const leads = leadRepo.searchLeads('burflow-saas', {}).leads
      .filter((l: any) => l.email === VICTIM);
    expect(leads).toHaveLength(6);
  });

  it('sales notifications are globally budgeted while capture continues', async () => {
    fake.sent = [];
    fake.result = true;
    await withApp(async (post) => {
      for (let i = 0; i < 40; i += 1) {
        const res = await post({
          source: 'contact', name: 'Synthetic Lead',
          email: `lead${i}@synthetic.example`, message: 'hello',
        });
        expect(res.status).toBe(201);
      }
    });
    await flush();
    expect(fake.to(SALES).length).toBeLessThanOrEqual(30);
    expect(fake.to(SALES).length).toBeGreaterThan(0);
  });

  it('legitimate distinct recipients still get their demo email', async () => {
    fake.sent = [];
    fake.result = true;
    const date = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await withApp(async (post) => {
      for (const email of ['one@synthetic.example', 'two@synthetic.example']) {
        const res = await post({
          source: 'demo', name: 'Synthetic Visitor', email,
          preferredDate: date, preferredTime: '10:00',
        });
        expect(res.status).toBe(201);
      }
    });
    await flush();
    expect(fake.to('one@synthetic.example')).toHaveLength(1);
    expect(fake.to('two@synthetic.example')).toHaveLength(1);
  });

  it('a failed demo send releases the claim so a retry can mail', async () => {
    fake.sent = [];
    const date = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await withApp(async (post) => {
      fake.result = false;
      const first = await post({
        source: 'demo', name: 'Synthetic Visitor', email: 'retry@synthetic.example',
        preferredDate: date, preferredTime: '09:00',
      });
      expect(first.status).toBe(201);
      await flush();
      fake.result = true;
      const second = await post({
        source: 'demo', name: 'Synthetic Visitor', email: 'retry@synthetic.example',
        preferredDate: date, preferredTime: '11:00',
      });
      expect(second.status).toBe(201);
    });
    await flush();
    expect(fake.to('retry@synthetic.example')).toHaveLength(2);
  });
});
