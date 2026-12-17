import { describe, it, expect, vi, afterEach } from 'vitest';
import express from 'express';
import { createHmac } from 'crypto';
import { createWhatsAppRoutes } from '../routes/whatsapp';
import { validateWebhookUrl } from '../routes/webhooks';
import { postWebhookJson } from '../services/safe-webhook';
import { publicWidgetConfig, sanitizeWidgetConfig } from '../routes/widget';
import { createAgencyRoutes } from '../routes/agency';
import { createTenantRoutes } from '../routes/tenants';
import { createKnowledgeBaseRoutes } from '../routes/knowledge-base';

/**
 * Residuals from the 09:53 security hunt (batch B, 10:53 run):
 * 1. WhatsApp phone_number_id -> tenant binding
 * 2. Branding URL / CSS validation (widget + agency + tenant settings)
 * 3. Outbound webhook http (plaintext PII) — private IPs already blocked
 * 4. Public widget config read-time sanitization of legacy stored values
 * 5. Knowledge import sourceUrl scheme
 */

async function withServer(app: express.Express, fn: (base: string) => Promise<void>) {
  const server = app.listen(0);
  try {
    const addr = server.address() as any;
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    server.close();
  }
}

describe('1. WhatsApp phone_number_id binding', () => {
  const secret = 'test-app-secret';
  function buildApp(send: any) {
    const app = express();
    app.use(express.json({ verify: (req: any, _res, buf) => { req.rawBody = buf; } }));
    const conversation = { id: 'conv-1', messageCount: 0 };
    app.use('/wa', createWhatsAppRoutes({
      conversationRepo: {
        findBySession: () => conversation,
        create: () => conversation,
        incrementMessageCount: vi.fn(),
      } as any,
      messageRepo: { create: vi.fn() } as any,
      usageRepo: { incrementMessages: vi.fn() } as any,
      whatsappClient: { sendWhatsAppMessage: send } as any,
      appSecret: secret,
      tenantId: 'tenant-a',
      phoneNumberId: '111222333',
    } as any));
    return app;
  }
  function payload(phoneNumberId: string | undefined) {
    return {
      object: 'whatsapp_business_account',
      entry: [{
        id: 'waba-1',
        changes: [{
          field: 'messages',
          value: {
            messaging_product: 'whatsapp',
            metadata: { display_phone_number: '16505558888', ...(phoneNumberId ? { phone_number_id: phoneNumberId } : {}) },
            messages: [{
              from: '15551234567', id: `wamid.${Math.random()}`, timestamp: '1', type: 'text',
              // Emergency intercept replies without running the LLM pipeline.
              text: { body: 'help, chest pain, call an ambulance' },
            }],
          },
        }],
      }],
    };
  }
  async function post(app: express.Express, body: unknown) {
    let status = 0;
    await withServer(app, async (base) => {
      const raw = JSON.stringify(body);
      const res = await fetch(`${base}/wa`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-hub-signature-256': 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex'),
        },
        body: raw,
      });
      status = res.status;
    });
    return status;
  }

  it('ignores a signed payload for a different phone_number_id (no reply, ack 200)', async () => {
    const send = vi.fn(async () => ({ ok: true, status: 200 }));
    expect(await post(buildApp(send), payload('999888777'))).toBe(200);
    expect(send).not.toHaveBeenCalled();
  });

  it('ignores a signed payload with no phone_number_id when one is configured', async () => {
    const send = vi.fn(async () => ({ ok: true, status: 200 }));
    expect(await post(buildApp(send), payload(undefined))).toBe(200);
    expect(send).not.toHaveBeenCalled();
  });

  it('processes a payload for the configured phone_number_id', async () => {
    const send = vi.fn(async () => ({ ok: true, status: 200 }));
    expect(await post(buildApp(send), payload('111222333'))).toBe(200);
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('2. branding URL / CSS validation', () => {
  it('widget sanitize rejects javascript:/data:text/html logo and avatar URLs', () => {
    expect(sanitizeWidgetConfig({ logoUrl: 'javascript:alert(1)' }).ok).toBe(false);
    expect(sanitizeWidgetConfig({ avatarUrl: 'data:text/html,<script>alert(1)</script>' }).ok).toBe(false);
    expect(sanitizeWidgetConfig({ logoUrl: 'https://cdn.example.com/logo.png' }).ok).toBe(true);
    expect(sanitizeWidgetConfig({ logoUrl: 'data:image/png;base64,iVBORw0KGgo=' }).ok).toBe(true);
    expect(sanitizeWidgetConfig({ logoUrl: '' }).ok).toBe(true);
  });

  it('widget sanitize rejects customCss with url()/@import/image-set exfil vectors', () => {
    expect(sanitizeWidgetConfig({ customCss: '.x{background:url(https://evil.example/x)}' }).ok).toBe(false);
    expect(sanitizeWidgetConfig({ customCss: '@import "https://evil.example/x.css";' }).ok).toBe(false);
    expect(sanitizeWidgetConfig({ customCss: '.x{background:image-set("https://evil.example/x" 1x)}' }).ok).toBe(false);
    expect(sanitizeWidgetConfig({ customCss: '.cw-bubble{border-radius:4px}' }).ok).toBe(true);
  });

  it('agency branding rejects unsafe logo/favicon/css and overlong values', async () => {
    const tenantRepo: any = {
      roleForUser: () => 'owner',
      findByCustomDomain: () => null,
      updateBranding: (_id: string, data: any) => ({ id: 't1', name: 'T', slug: 't', plan: 'pro', subscriptionStatus: 'active', whiteLabelBranding: data.whiteLabelBranding }),
    };
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => { req.user = { sub: 'u1', role: 'owner' }; req.tenantId = 't1'; next(); });
    app.use('/agency', createAgencyRoutes({ tenantRepo, jwtSecret: 'x' }));
    await withServer(app, async (base) => {
      const put = (body: unknown) => fetch(`${base}/agency/branding`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      expect((await put({ logoUrl: 'javascript:alert(1)' })).status).toBe(400);
      expect((await put({ faviconUrl: 'data:text/html,hi' })).status).toBe(400);
      expect((await put({ customCss: '.x{background:url(https://evil.example)}' })).status).toBe(400);
      expect((await put({ customCss: 'x'.repeat(6000) })).status).toBe(400);
      expect((await put({ logoUrl: 'https://cdn.example.com/logo.png', primaryColor: '#123abc' })).status).toBe(200);
    });
  });

  it('tenant settings.branding rejects unsafe logoUrl / non-hex colors', async () => {
    const tenant: any = { id: 'tenant-1', ownerId: 'u1', name: 'T', slug: 't', settings: {} };
    const tenantRepo: any = {
      findById: () => tenant,
      update: (_id: string, data: any) => ({ ...tenant, ...data }),
    };
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => { req.user = { sub: 'u1', role: 'owner', tenantId: 'tenant-1' }; req.tenantId = 'tenant-1'; next(); });
    app.use('/tenants', createTenantRoutes(tenantRepo, {} as any));
    await withServer(app, async (base) => {
      const put = (body: unknown) => fetch(`${base}/tenants/tenant-1`, {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      expect((await put({ settings: { branding: { logoUrl: 'javascript:alert(1)' } } })).status).toBe(400);
      expect((await put({ settings: { branding: { primaryColor: 'red;}body{display:none' } } })).status).toBe(400);
      expect((await put({ settings: { branding: { logoUrl: 'https://cdn.example.com/l.png', primaryColor: '#123abc' } } })).status).toBe(200);
    });
  });
});

describe('3. outbound webhooks require https', () => {
  afterEach(() => { delete process.env.ALLOW_PRIVATE_WEBHOOK_URLS; });

  it('validateWebhookUrl rejects plaintext http', () => {
    expect(validateWebhookUrl('http://hooks.example.com/lead')).toBeTruthy();
    expect(validateWebhookUrl('https://hooks.example.com/lead')).toBeNull();
  });

  it('postWebhookJson refuses to send lead payloads over http', async () => {
    const fetchImpl = vi.fn(async () => new Response('ok', { status: 200 }));
    await expect(postWebhookJson('http://hooks.example.com/lead', { email: 'a@b.c' }, {
      fetchImpl: fetchImpl as any,
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
    })).rejects.toThrow(/https/i);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('4. public widget config read-time sanitization', () => {
  it('drops unsafe stored logo/avatar/color values and caps strings', () => {
    const out: any = publicWidgetConfig({
      theme: 'light', position: 'bottom-right',
      primaryColor: 'red;}<script>alert(1)</script>',
      accentColor: '#38f',
      logoUrl: 'javascript:alert(1)',
      avatarUrl: 'data:text/html,hi',
      companyName: 'x'.repeat(500),
      greeting: 'y'.repeat(2000),
      launcherText: 'z'.repeat(500),
      businessProfile: { phone: '+1 555', email: 'a@b.c', companyName: 'Acme' },
      customCss: '.x{background:url(https://evil.example/x)}',
      slackWebhookUrl: 'https://hooks.slack.com/secret',
      notificationEmail: 'owner@example.com',
      allowedDomains: ['example.com'],
    });
    expect(out.primaryColor).toBeUndefined();
    expect(out.accentColor).toBe('#38f');
    expect(out.logoUrl).toBeUndefined();
    expect(out.avatarUrl).toBeUndefined();
    expect(out.companyName.length).toBeLessThanOrEqual(100);
    expect(out.greeting.length).toBeLessThanOrEqual(500);
    expect(out.launcherText.length).toBeLessThanOrEqual(100);
    expect(out.businessProfile.phone).toBeUndefined();
    expect(out.businessProfile.email).toBeUndefined();
    expect(out.customCss).not.toContain('evil.example');
    expect(out.slackWebhookUrl).toBeUndefined();
    expect(out.notificationEmail).toBeUndefined();
    expect(out.allowedDomains).toBeUndefined();
  });
});

describe('5. knowledge import sourceUrl scheme', () => {
  it('rejects javascript: sourceUrl on KB document create', async () => {
    const kbRepo: any = { findById: () => ({ id: '11111111-1111-4111-8111-111111111111', tenantId: 't1' }) };
    const docRepo: any = { create: (d: any) => d };
    const app = express();
    app.use(express.json());
    app.use((req: any, _res, next) => { req.user = { sub: 'u1', role: 'owner', tenantId: 't1' }; req.tenantId = 't1'; next(); });
    app.use('/kb', createKnowledgeBaseRoutes(kbRepo, docRepo));
    await withServer(app, async (base) => {
      const post = (body: unknown) => fetch(`${base}/kb/11111111-1111-4111-8111-111111111111/documents`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
      });
      expect((await post({ filename: 'a.txt', sourceType: 'text', sourceUrl: 'javascript:alert(1)' })).status).toBe(400);
      expect((await post({ filename: 'a.txt', sourceType: 'text', sourceUrl: 'https://example.com/a.txt' })).status).toBe(201);
    });
  });
});
