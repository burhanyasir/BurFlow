/**
 * Security75 (supervisor round 2026-12-27 02:32, fresh neighbour of
 * security62/73/74): the public demo-lead visitor email has no global
 * ceiling. POST /api/public/leads (source=demo) emails a booking
 * confirmation to the visitor-supplied address. security62 bounded
 * one inbox (10-minute per-recipient cooldown) and the sales inbox
 * (30/hour global), and the mount limiter is per-IP (15/min) — but
 * rotating IPs naming DISTINCT recipients stay inside every existing
 * bound while sending unbounded mail from BurFlow's domain to
 * arbitrary addresses: shared provider quota + sender reputation
 * burn, the same class security73 (auth resend) and security74
 * (team invite) closed for their channels. This unauthenticated
 * channel needs no account at all.
 * Fix: a global demo-visitor send budget claimed synchronously
 * together with the per-recipient cooldown (both or neither, so a
 * cooldown hit burns no global slot and a global refusal does not
 * cooldown-lock the recipient). Bound the SENDS, never the capture:
 * leads still persist and return 201 past the ceiling.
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
const CAP = 60;

class FakeEmailProvider implements EmailService {
  sent: EmailPayload[] = [];
  result = true;
  async send(payload: EmailPayload): Promise<boolean> {
    this.sent.push(payload);
    return this.result;
  }
  visitorMail(): EmailPayload[] {
    return this.sent.filter((p) => p.to !== SALES);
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
          'X-Forwarded-For': `198.51.101.${(ipCounter % 250) + 1}`,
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

const date = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
const demoLead = (email: string, time = '10:00') => ({
  source: 'demo', name: 'Synthetic Visitor', email,
  preferredDate: date, preferredTime: time,
});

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

describe('security75 demo visitor email global flood', () => {
  it('junk and cooldown hits consume no global budget; legit demo mail still sends', async () => {
    fake.sent = [];
    fake.result = true;
    await withApp(async (post) => {
      // Invalid demo leads: rejected, send nothing.
      for (let i = 0; i < 20; i += 1) {
        const res = await post({ source: 'demo', name: 'Synthetic Visitor', email: 'not-an-email' });
        expect(res.status).toBe(400);
      }
      // Non-demo leads never trigger visitor mail.
      for (let i = 0; i < 20; i += 1) {
        const res = await post({
          source: 'contact', name: 'Synthetic Lead',
          email: `contact${i}@synthetic.example`, message: 'hello',
        });
        expect(res.status).toBe(201);
      }
      // Same recipient repeatedly: one send, cooldown hits burn nothing.
      for (let i = 0; i < 20; i += 1) {
        const res = await post(demoLead('repeat@synthetic.example', `1${i % 10}:00`));
        expect(res.status).toBe(201);
      }
      // A fresh legit recipient still gets mail after all that junk.
      const res = await post(demoLead('legit@synthetic.example'));
      expect(res.status).toBe(201);
    });
    await flush();
    expect(fake.visitorMail().filter((p) => p.to === 'repeat@synthetic.example')).toHaveLength(1);
    expect(fake.visitorMail().filter((p) => p.to === 'legit@synthetic.example')).toHaveLength(1);
  });

  it('distinct-recipient flood stops visitor mail at the global cap, capture continues', async () => {
    fake.sent = [];
    fake.result = true;
    const total = CAP + 25;
    await withApp(async (post) => {
      for (let i = 0; i < total; i += 1) {
        const res = await post(demoLead(`flood${i}@synthetic.example`));
        expect(res.status).toBe(201);
      }
    });
    await flush();
    expect(fake.visitorMail()).toHaveLength(CAP);
    // Every lead was still captured, including the ones past the cap.
    const leads = leadRepo.searchLeads('burflow-saas', { limit: 1000 } as any).leads
      .filter((l: any) => String(l.email || '').startsWith('flood'));
    expect(leads).toHaveLength(total);
  });

  it('sales-notification budget is separate from the visitor budget', async () => {
    fake.sent = [];
    fake.result = true;
    await withApp(async (post) => {
      // Exhaust visitor mail first...
      for (let i = 0; i < CAP + 5; i += 1) {
        const res = await post(demoLead(`sep${i}@synthetic.example`));
        expect(res.status).toBe(201);
      }
      // ...sales notifications (own 30/hour budget) still flow.
      const res = await post({
        source: 'contact', name: 'Synthetic Lead',
        email: 'after@synthetic.example', message: 'hello',
      });
      expect(res.status).toBe(201);
    });
    await flush();
    expect(fake.visitorMail()).toHaveLength(CAP);
    expect(fake.sent.filter((p) => p.to === SALES).length).toBeGreaterThan(0);
  });
});
