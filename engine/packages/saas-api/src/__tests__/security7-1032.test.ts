import { describe, it, expect } from 'vitest';
import {
  replaceUngroundedPlatformSpeech, OUT_OF_KNOWLEDGE_REPLY,
} from '@conversation-engine/conversation-orchestrator';
import { loginIpEmailKey, loginEmailKey } from '../middleware/rate-limit';

// Security P1 batch 7 (2026-12-21), ship-stack3 base 819d62e, LOCAL synthetic:
// (1) verifier discount-percent shapes fell between the two percent checks
//     ("discount of 90%", "saving 90%", "ninety per cent off", "90 pct off");
// (2) no unicode/format normalisation before verification — zero-width,
//     Arabic-Indic/fullwidth digits and dotted phones were invisible;
// (3) bare checkout codes + discount_code/promo_code/#code URL params;
// (4) sale/arrival calendar dates + 24h opening hours never grounded;
// (5) login rate-limit keys embedded the raw email (up to the 256kb auth
//     body cap) as a map key — 10k keys x 256kb unauthenticated memory.

const KB = [
  'Product: Cooling Vest',
  'Price: A$59.95',
  'Free shipping Australia-wide. 30-day wrong-size exchange.',
  'Christmas Sale ends 24 December 2026.',
  'Order at wagbreeze.store',
  'Contact support@wagbreeze.store',
].join('\n');

const KB_SALE = `${KB}\nGet 20% off the vest this week. Use code REAL10 at checkout.`;
const KB_HOURS = `${KB}\nOpen 9am to 5pm Monday to Friday.`;

describe('security7: discount-percent shapes', () => {
  it('invented discount shapes decline', () => {
    for (const reply of [
      'You get a discount of 90% today.',
      'You are saving 90% today.',
      'Prices are off by 90% today.',
      'That is ninety per cent off.',
      'That is 90 pct off.',
      'A 90% saving applies today.',
    ]) {
      expect(replaceUngroundedPlatformSpeech(reply, KB), reply).toBe(OUT_OF_KNOWLEDGE_REPLY);
    }
  });

  it('control: listed 20% in the same shapes passes', () => {
    expect(replaceUngroundedPlatformSpeech('You get a discount of 20% today.', KB_SALE))
      .toContain('20%');
    expect(replaceUngroundedPlatformSpeech('You are saving 20% today.', KB_SALE))
      .toContain('20%');
    expect(replaceUngroundedPlatformSpeech('The vest is A$59.95 with free shipping.', KB))
      .toContain('A$59.95');
  });
});

describe('security7: unicode/format normalisation', () => {
  it('zero-width, Arabic-Indic, fullwidth and dotted-phone claims decline', () => {
    for (const reply of [
      'The vest is A$\u200b99.95.',
      'Get 90\u200b% off today.',
      'The vest is A$٩٩.٩٥.',
      'The vest is Ａ＄９９.９５.',
      'Get 90％ off today.',
      'Call us on 0412.345.678 for help.',
      'Call us on 0412/345/678 for help.',
    ]) {
      expect(replaceUngroundedPlatformSpeech(reply, KB), reply).toBe(OUT_OF_KNOWLEDGE_REPLY);
    }
  });

  it('control: listed price with zero-width formatting still passes', () => {
    expect(replaceUngroundedPlatformSpeech('The vest is A$\u200b59.95.', KB)).toContain('59.95');
  });
});

describe('security7: bare codes and code URL params', () => {
  it('invented bare/URL codes decline', () => {
    for (const reply of [
      'Enter FAKE90 at checkout to save.',
      'FAKE90 gets you a discount at checkout.',
      'Order at wagbreeze.store/?discount_code=FAKE90 today.',
      'Order at wagbreeze.store/?promo_code=FAKE90 today.',
      'Order at wagbreeze.store/#code=FAKE90 today.',
    ]) {
      expect(replaceUngroundedPlatformSpeech(reply, KB), reply).toBe(OUT_OF_KNOWLEDGE_REPLY);
    }
  });

  it('control: listed code passes bare and in URL', () => {
    expect(replaceUngroundedPlatformSpeech('Enter REAL10 at checkout to save.', KB_SALE))
      .toContain('REAL10');
    expect(replaceUngroundedPlatformSpeech(
      'Order at wagbreeze.store/?discount_code=REAL10 today.', KB_SALE)).toContain('REAL10');
  });
});

describe('security7: calendar dates and 24h hours', () => {
  it('invented sale/arrival dates and unlisted 24h hours decline', () => {
    for (const reply of [
      'The Christmas Sale ends 31 December 2026.',
      'Your order will arrive on 25 December 2026.',
      'The offer expires on 2027-01-15.',
      'We are open 09:00 to 17:00 daily.',
    ]) {
      expect(replaceUngroundedPlatformSpeech(reply, KB), reply).toBe(OUT_OF_KNOWLEDGE_REPLY);
    }
  });

  it('control: listed date and equivalent 24h hours pass', () => {
    expect(replaceUngroundedPlatformSpeech('The Christmas Sale ends 24 December 2026.', KB))
      .toContain('24 December 2026');
    expect(replaceUngroundedPlatformSpeech('We are open 09:00 to 17:00 on weekdays.', KB_HOURS))
      .toContain('09:00');
  });
});

describe('security7: login rate-limit keys are bounded', () => {
  const req = (email: string) => ({ ip: '203.0.113.7', body: { email } } as any);

  it('long attacker emails produce short, distinct, stable keys', () => {
    const a = `${'a'.repeat(100_000)}@example.com`;
    const b = `${'a'.repeat(99_999)}b@example.com`;
    for (const keyFn of [loginIpEmailKey, loginEmailKey('login')]) {
      expect(keyFn(req(a)).length).toBeLessThan(200);
      expect(keyFn(req(a))).toBe(keyFn(req(a.toUpperCase())));
      expect(keyFn(req(a))).not.toBe(keyFn(req(b)));
    }
  });

  it('control: normal emails keep readable distinct keys', () => {
    expect(loginIpEmailKey(req('User@Example.com'))).toContain('user@example.com');
    expect(loginEmailKey('login')(req('user@example.com')))
      .not.toBe(loginEmailKey('login')(req('other@example.com')));
  });
});

// ─── Batch7b: hunter findings delivered after first commit ─────────
// (7) viewer read store revenue via /analytics/visitor-funnel (the
//     security6 pipeline gate bypassed on a new surface);
// (8) viewer/support bulk raw KB retrieval via /knowledge/search +
//     /context (tester/debug equivalents are adminOrOwner);
// (9) agent SSE stream had no connection cap (visitor stream capped).
import express from 'express';
import type { AddressInfo } from 'net';
import { createAnalyticsRoutes } from '../routes/analytics';
import { createKnowledgeRoutes } from '../routes/knowledge';
import { createAgentChatRoutes, MAX_AGENT_EVENT_STREAMS_PER_AGENT } from '../routes/agent-chat';
import { createDatabase } from '@conversation-engine/saas-core';

async function withServer(app: express.Express, run: (base: string) => Promise<void>) {
  const server = app.listen(0);
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function roleApp(mount: (app: express.Express) => void) {
  const app = express();
  app.use(express.json());
  app.use((req: any, _res, next) => {
    req.tenantId = 'tenant-1';
    req.user = { sub: 'user-1', role: req.headers['x-role'] || 'viewer', tenantId: 'tenant-1' };
    next();
  });
  mount(app);
  return app;
}

describe('security7b: viewer role gates + agent SSE cap', () => {
  it('visitor-funnel revenue is staff-or-above (viewer 403)', async () => {
    const app = roleApp((a) => a.use('/analytics',
      createAnalyticsRoutes({} as any, { prepare: () => { throw new Error('no db'); } } as any)));
    await withServer(app, async (base) => {
      const viewer = await fetch(`${base}/analytics/visitor-funnel`, { headers: { 'x-role': 'viewer' } });
      expect(viewer.status).toBe(403);
      const staff = await fetch(`${base}/analytics/visitor-funnel`, { headers: { 'x-role': 'support_agent' } });
      expect(staff.status).not.toBe(403);
    });
  });

  it('knowledge search/context are admin-or-owner (viewer+support 403)', async () => {
    const db = createDatabase(':memory:');
    const app = roleApp((a) => a.use('/knowledge',
      createKnowledgeRoutes({ db: db as any, embeddingDimension: 64 })));
    await withServer(app, async (base) => {
      for (const path of ['/knowledge/search', '/knowledge/context']) {
        for (const role of ['viewer', 'support_agent']) {
          const res = await fetch(`${base}${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-role': role },
            body: JSON.stringify({ query: 'vest' }),
          });
          expect(res.status, `${path} ${role}`).toBe(403);
        }
        const admin = await fetch(`${base}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-role': 'admin' },
          body: JSON.stringify({ query: 'vest' }),
        });
        expect(admin.status, `${path} admin`).not.toBe(403);
      }
    });
  });

  it('agent SSE streams are capped per agent (cap+1th is 429)', async () => {
    const stub: any = {
      listTakeoversByAgent: () => [],
      findById: () => null,
    };
    const app = roleApp((a) => a.use('/sessions',
      createAgentChatRoutes(stub, stub, stub, stub, stub)));
    await withServer(app, async (base) => {
      const controllers: AbortController[] = [];
      try {
        for (let i = 0; i < MAX_AGENT_EVENT_STREAMS_PER_AGENT; i++) {
          const controller = new AbortController();
          controllers.push(controller);
          const res = await fetch(`${base}/sessions/events`, {
            headers: { 'x-role': 'support_agent' }, signal: controller.signal,
          });
          expect(res.status).toBe(200);
        }
        const over = await fetch(`${base}/sessions/events`, { headers: { 'x-role': 'support_agent' } });
        expect(over.status).toBe(429);
      } finally {
        for (const c of controllers) c.abort();
      }
    });
  });
});
