import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { createDatabase, LeadRepository, TenantRepository } from '@conversation-engine/saas-core';
import { createPublicRoutes } from '../routes/public';
import Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';

/**
 * security152 (hunt 1053): the tool-result fields (tool/toolName/
 * resultType/resultSummary) were length/type capped only when
 * source === 'tool', but they are stored in lead metadata and the
 * sales-notification email for EVERY source. An unauthenticated
 * caller could pick source 'contact'/'scan' and attach e.g. a
 * ~256KB resultSummary (the /api/public body cap) or a non-string
 * object, bypassing the caps the route already states for these
 * fields — the same store-and-email abuse the optionalCaps block
 * closed for company/message/websiteUrl.
 */

const TEST_DB = join(__dirname, '__test_security152__.db');

let db: Database.Database;
let leadRepo: LeadRepository;
let app: express.Express;

async function request(body: any) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        { hostname: '127.0.0.1', port, path: '/api/public/leads', method: 'POST', headers: { 'Content-Type': 'application/json' } },
        (res: any) => {
          let data = '';
          res.on('data', (c: string) => data += c);
          res.on('end', () => {
            server.close();
            resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
          });
        },
      );
      r.write(JSON.stringify(body));
      r.end();
    });
  });
}

beforeAll(() => {
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
  db = createDatabase(TEST_DB);
  leadRepo = new LeadRepository(db);
  const tenantRepo = new TenantRepository(db);
  app = express();
  app.use(express.json());
  app.use('/api/public', createPublicRoutes(leadRepo, tenantRepo));
});

afterAll(() => {
  try { db.close(); } catch {}
  if (existsSync(TEST_DB)) rmSync(TEST_DB);
});

describe('security152 public lead tool-field caps apply to every source', () => {
  it('rejects an oversized resultSummary riding a contact lead', async () => {
    const res = await request({
      source: 'contact', name: 'Cap Bypass', email: 'bypass1@acme.com',
      resultSummary: 'x'.repeat(5000),
    });
    expect(res.status).toBe(400);
    const leads = leadRepo.searchLeads('burflow-saas', {});
    expect(leads.leads.find((l: any) => l.email === 'bypass1@acme.com')).toBeFalsy();
  });

  it('rejects oversized tool/toolName riding a scan lead', async () => {
    const res = await request({
      source: 'scan', websiteUrl: 'https://cap-bypass.example',
      tool: 't'.repeat(500), toolName: 'n'.repeat(500),
    });
    expect(res.status).toBe(400);
  });

  it('rejects a non-string resultType riding a contact lead', async () => {
    const res = await request({
      source: 'contact', name: 'Type Bypass', email: 'bypass2@acme.com',
      resultType: { nested: 'object' },
    });
    expect(res.status).toBe(400);
  });

  it('still captures a tool lead within the caps', async () => {
    const res = await request({
      source: 'tool', email: 'tool-ok@acme.com', tool: 'roi-calculator',
      toolName: 'ROI Calculator', resultType: 'report', resultSummary: 'Saves 10h/week',
    });
    expect(res.status).toBe(201);
  });

  it('still captures an ordinary contact lead with no tool fields', async () => {
    const res = await request({
      source: 'contact', name: 'Ordinary Lead', email: 'ordinary@acme.com', message: 'Hello',
    });
    expect(res.status).toBe(201);
  });
});
