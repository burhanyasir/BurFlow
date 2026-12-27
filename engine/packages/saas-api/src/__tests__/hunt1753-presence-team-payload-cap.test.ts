import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  MessageRepository, LeadRepository, WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { authMiddleware } from '../middleware/auth';
import { requireTenant } from '../middleware/tenant';
import { createCopilotAutopilotRoutes } from '../routes/copilot-autopilot';
import { PresenceStore } from '../services/copilot-autopilot';

// hunt1753 (dashboard): followups (1553) and SLA rows (1632) payloads
// are top-50 capped with pre-cap totals + capped flags, but the
// presence team list shipped whole on all three surfaces — overview
// `presence`, POST /presence `team` (polled every 30s by the hub) and
// GET /presence `team` — with no total, so a capped list could never
// be told from a complete one and the hub "Team online" count read
// the list itself. PresenceStore.list also sorted by agentId only, so
// a naive cap could keep 50 offline rows and hide everyone online.
// Fix: same top-50 cap + total/onlineTotal/capped on all three
// surfaces, list order online-first (then agentId) so the kept rows
// are the people available now, and the hub counts presenceOnlineTotal
// and says "+N more" instead of silently truncating the team line.

describe('presence team payload caps (hunt1753)', () => {
  const SECRET = 'hunt1753-test-secret';
  let db: any;
  let app: express.Express;
  const tokens: Record<string, string> = {};

  async function request(method: string, path: string, tok: string, body?: any) {
    return new Promise<{ status: number; body: any }>((resolve) => {
      const http = require('http');
      const server = app.listen(0, () => {
        const port = (server.address() as any).port;
        const r = http.request(
          {
            hostname: '127.0.0.1', port, path, method,
            headers: { Authorization: `Bearer ${tok}`, 'Content-Type': 'application/json' },
          },
          (res: any) => {
            let data = '';
            res.on('data', (c: string) => { data += c; });
            res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: JSON.parse(data) }); });
          },
        );
        if (body !== undefined) r.write(JSON.stringify(body));
        r.end();
      });
    });
  }

  beforeAll(() => {
    db = createDatabase(':memory:');
    const userRepo = new UserRepository(db);
    const tenantRepo = new TenantRepository(db);
    const conversationRepo = new ConversationRepository(db);
    const messageRepo = new MessageRepository(db);
    const leadRepo = new LeadRepository(db);
    const widgetConfigRepo = new WidgetConfigRepository(db);
    const presenceStore = new PresenceStore();

    const mkTenant = (key: string) => {
      const owner = userRepo.create({ email: `hunt1753-${key}@test.example`, password: 'password123', name: `Owner ${key}` });
      const tenantId = tenantRepo.create({ name: `Hunt1753-${key}`, ownerId: owner.id }).id;
      tokens[key] = jwt.sign(
        { sub: owner.id, email: owner.email, name: `Owner ${key}`, tenantId, role: 'owner' },
        SECRET, { expiresIn: '1h' },
      );
      return tenantId;
    };

    // 55 offline (heartbeat 3 min ago: past the 90s TTL, inside the
    // 6-min purge) with agentIds that sort FIRST, 5 online sorting
    // LAST — a plain agentId-order cap would hide everyone online.
    const seedBig = (tenantId: string, offline: number) => {
      const stale = new Date(Date.now() - 180_000);
      for (let i = 1; i <= offline; i += 1) {
        presenceStore.heartbeat(tenantId, `a-off-${String(i).padStart(2, '0')}`,
          { name: `Offline ${i}`, status: 'available' }, stale);
      }
      for (let i = 1; i <= 5; i += 1) {
        presenceStore.heartbeat(tenantId, `zz-on-${i}`, { name: `Online ${i}`, status: 'available' });
      }
    };

    seedBig(mkTenant('overview'), 55);
    seedBig(mkTenant('get'), 55);
    // POST adds the caller: 54 offline + 5 online + caller = 60.
    seedBig(mkTenant('post'), 54);

    const smallId = mkTenant('small');
    presenceStore.heartbeat(smallId, 'agent-a', { name: 'Small A', status: 'available' });
    presenceStore.heartbeat(smallId, 'agent-b', { name: 'Small B', status: 'busy' });
    presenceStore.heartbeat(smallId, 'agent-c', { name: 'Small C', status: 'available' },
      new Date(Date.now() - 180_000));

    app = express();
    app.use(express.json());
    app.use('/api/autopilot', authMiddleware(SECRET), requireTenant(tenantRepo), createCopilotAutopilotRoutes({
      tenantRepo, conversationRepo, messageRepo, leadRepo, widgetConfigRepo, presenceStore,
      sendEmail: async () => undefined,
      whatsappConfiguredFor: () => false,
    }));
  });

  afterAll(() => { try { db.close(); } catch { /* already closed */ } });

  it('overview caps presence at 50, online first, with totals + capped flag', async () => {
    const res = await request('GET', '/api/autopilot/overview', tokens.overview);
    expect(res.status).toBe(200);
    expect(res.body.presence).toHaveLength(50);
    expect(res.body.presenceTotal).toBe(60);
    expect(res.body.presenceOnlineTotal).toBe(5);
    expect(res.body.presenceCapped).toBe(true);
    // The 5 online survive the cap despite sorting last by agentId.
    expect(res.body.presence.slice(0, 5).map((p: any) => p.agentId))
      .toEqual(['zz-on-1', 'zz-on-2', 'zz-on-3', 'zz-on-4', 'zz-on-5']);
    expect(res.body.presence.filter((p: any) => p.status !== 'offline')).toHaveLength(5);
  });

  it('GET /presence caps team the same way', async () => {
    const res = await request('GET', '/api/autopilot/presence', tokens.get);
    expect(res.status).toBe(200);
    expect(res.body.team).toHaveLength(50);
    expect(res.body.teamTotal).toBe(60);
    expect(res.body.teamOnlineTotal).toBe(5);
    expect(res.body.teamCapped).toBe(true);
    expect(res.body.team.slice(0, 5).every((p: any) => p.status !== 'offline')).toBe(true);
  });

  it('POST /presence heartbeat still registers the caller and caps team', async () => {
    const res = await request('POST', '/api/autopilot/presence', tokens.post, { status: 'busy', activeConversations: 2 });
    expect(res.status).toBe(200);
    expect(res.body.presence.status).toBe('busy');
    expect(res.body.team).toHaveLength(50);
    expect(res.body.teamTotal).toBe(60);
    expect(res.body.teamOnlineTotal).toBe(6);
    expect(res.body.teamCapped).toBe(true);
    // Caller is online, so the online-first cap keeps them visible.
    expect(res.body.team.some((p: any) => p.agentId === res.body.presence.agentId)).toBe(true);
  });

  it('small tenant stays exact and uncapped, with no cross-tenant leak', async () => {
    const res = await request('GET', '/api/autopilot/presence', tokens.small);
    expect(res.status).toBe(200);
    expect(res.body.team).toHaveLength(3);
    expect(res.body.teamTotal).toBe(3);
    expect(res.body.teamOnlineTotal).toBe(2);
    expect(res.body.teamCapped).toBe(false);
    expect(res.body.team.map((p: any) => p.name)).toEqual(['Small A', 'Small B', 'Small C']);
    expect(JSON.stringify(res.body)).not.toContain('Offline');
    expect(JSON.stringify(res.body)).not.toContain('zz-on');
  });

  it('hub counts the pre-cap online total and names the hidden remainder', () => {
    const hub = readFileSync(
      join(__dirname, '../../../../../frontend/src/pages/admin/autopilot/AutopilotHubPage.tsx'),
      'utf8',
    );
    expect(hub).toContain('presenceOnlineTotal');
    expect(hub).toContain('presenceCapped');
    expect(hub).toMatch(/more/);
  });
});
