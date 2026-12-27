/**
 * Security80 (global layer): the per-tenant bulk-export budget
 * (20/15min, security80) multiplies across minted workspaces, so a
 * platform-wide ceiling caps aggregate heavy-export burn at
 * 120/15min regardless of tenant count or source IP. Six tenants
 * spending their full per-tenant budget exactly reach it; a seventh
 * tenant's first export — on any bulk route — is refused until the
 * window slides. Separate file for fresh module state.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, LeadRepository, generateToken,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createLeadRoutes } from '../routes/leads';
import { createConversationRoutes } from '../routes/conversations';

const JWT_SECRET = 'security80b-test-secret';

let server: any;
let base: string;
const tokens: string[] = [];

async function request(path: string, token: string) {
  const res = await fetch(`${base}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
  });
  await res.text();
  return res.status;
}

beforeAll(async () => {
  const db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const leadRepo = new LeadRepository(db);

  for (let i = 0; i < 7; i++) {
    const owner = userRepo.create({
      email: `owner${i}@security80b.test`, password: 'password123', name: `Owner ${i}`,
    });
    const tenant = tenantRepo.create({ name: `Security80b Co ${i}`, ownerId: owner.id });
    tokens.push(generateToken(
      { sub: owner.id, email: owner.email, name: owner.name, tenantId: tenant.id, role: 'owner' },
      JWT_SECRET,
    ));
  }

  const app = express();
  app.use(express.json());
  const auth = authMiddleware(JWT_SECRET);
  const tenantGuard = requireTenant(tenantRepo);
  app.use('/api/leads', auth, tenantGuard, createLeadRoutes(leadRepo));
  app.use(
    '/api/conversations', auth, tenantGuard,
    createConversationRoutes(new ConversationRepository(db), new MessageRepository(db)),
  );

  await new Promise<void>((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

afterAll(() => server?.close());

describe('security80b — global bulk-export ceiling', () => {
  it('exactly 120 exports platform-wide, then a fresh tenant is refused on any bulk route', async () => {
    let ok = 0;
    for (let t = 0; t < 6; t++) {
      for (let i = 0; i < 20; i++) {
        expect(await request('/api/leads/export', tokens[t])).toBe(200);
        ok++;
      }
    }
    expect(ok).toBe(120);
    // Seventh tenant has spent nothing per-tenant; the global
    // ceiling refuses both bulk routes it tries.
    expect(await request('/api/leads/export', tokens[6])).toBe(429);
    expect(await request('/api/conversations/export', tokens[6])).toBe(429);
    // Non-export reads are unaffected.
    expect(await request('/api/leads', tokens[6])).toBe(200);
  });
});
