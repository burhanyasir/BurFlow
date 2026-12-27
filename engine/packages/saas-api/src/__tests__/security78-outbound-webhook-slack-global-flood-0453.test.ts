/**
 * security78 (team6 hunt 0453): outbound webhook / Slack dispatch has
 * NO flood ceiling at all — the last uncapped outbound channel class
 * after the mail channels (security73-77).
 *
 * Existing bounds verified first: SSRF guard + https + timeout on
 * every send (safe-webhook / delivery worker), 20 registered webhooks
 * per tenant (security58), replay 30/hour per tenant (security59),
 * handoff trigger 30/min per tenant (security63), worker batch
 * 50/pass. None of those bound sends to one target or in aggregate:
 * workspaces are mintable at the 120/15min account ceiling
 * (security71/72), so an attacker points a minted tenant's Slack /
 * custom webhook URL (and up to 20 registered webhooks) at a victim
 * URL and generates leads/handoffs on their own widget (distinct fake
 * visitors, rotating IPs) — unbounded POSTs to an arbitrary victim
 * endpoint from BurFlow's servers, x3 with alert retries, plus a
 * delivery queue that drains 50/pass into the same victim forever.
 * The lead-alert EMAIL on the same dispatch is capped (security76);
 * the Slack/webhook beside it was explicitly left firing.
 *
 * Fix (security73-77 pattern): per-target ceiling shared across the
 * direct alert dispatch (lead-notifier Slack/custom, lead-alert
 * service) and the registered-webhook delivery worker, plus a
 * separate global ceiling per channel class so neither flood locks
 * out the other. Claimed synchronously only when a real send is
 * about to happen (no config / threshold-suppressed / inactive /
 * missing-secret dispatches consume nothing); claimed slots are not
 * refunded on provider failure. Past the ceiling only the outbound
 * POST stops: the lead still captures, email still sends, and a
 * registered delivery is deferred (attempt not burned), not failed.
 * maybeTrigger's alert-email leg also joins the security76 budget —
 * it was the one lead-alert email path that bypassed it.
 */
import { describe, it, expect, afterAll, vi } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
  WebhookRepository, WebhookDeliveryRepository,
} from '@conversation-engine/saas-core';
import { dispatchLeadAlerts, dispatchLeadNotifications } from '../services/lead-notifier';
import { maybeTrigger } from '../services/lead-alert-service';
import { processPendingWebhookDeliveries } from '../workers/webhook-delivery-worker';
import { setEmailProvider, ConsoleEmailProvider } from '../services/email';

// Expected ceilings (fallbacks keep this suite runnable — and failing
// — on the uncapped base).
const PER_TARGET_CAP = 60;
const DIRECT_GLOBAL_CAP = 480;
const REGISTERED_GLOBAL_CAP = 480;
const LEAD_EMAIL_PER_RECIPIENT_CAP = 30;

const tick = (ms = 60) => new Promise((r) => setTimeout(r, ms));
let leadSeq = 0;
function makeLead(overrides: any = {}): any {
  leadSeq += 1;
  return {
    id: `lead-${leadSeq}`,
    tenantId: 'tenant-attacker',
    sessionId: `sess-${leadSeq}`,
    name: 'Fake Visitor',
    email: `visitor${leadSeq}@synthetic.example`,
    qualificationStatus: 'sales_qualified',
    leadScore: 90,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  };
}

function fakeMailer() {
  const sent: string[][] = [];
  return {
    sent,
    mailer: {
      isConfigured: true,
      sendLeadAlert: async (recipients: string[]) => { sent.push([...recipients]); },
    } as any,
  };
}

function fakeFetch() {
  return vi.fn(async () => ({
    ok: true, status: 200, headers: { get: () => null }, text: async () => 'ok',
  }));
}
const webhookOpts = (fetchMock: any) => ({
  fetchImpl: fetchMock,
  lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
});

// Budget consumption is in-process and cumulative across this file;
// track successful claims so the global tests can fill exactly to
// the ceiling.
let directConsumed = 0;
let registeredConsumed = 0;

describe('security78 outbound webhook/Slack flood', () => {
  afterAll(() => setEmailProvider(new ConsoleEmailProvider()));

  it('junk dispatches consume nothing; a legit Slack alert still sends', async () => {
    const { mailer } = fakeMailer();
    const fetchMock = fakeFetch();
    const victim = 'https://victim-junk.synthetic.example/hook';
    for (let i = 0; i < 50; i++) {
      // Threshold-suppressed (both dispatch paths), no config, and
      // maybeTrigger without config: none may burn budget.
      dispatchLeadAlerts(mailer, {
        config: { slackWebhookUrl: victim, notifyThreshold: 'sales_qualified_only' },
        lead: makeLead({ qualificationStatus: 'unqualified' }),
        webhookOpts: webhookOpts(fetchMock) as any, retryDelaysMs: [],
      });
      dispatchLeadNotifications(
        { slackWebhookUrl: victim, notifyThreshold: 'sales_qualified_only' },
        makeLead({ qualificationStatus: 'unqualified' }),
        { ...webhookOpts(fetchMock), retryDelaysMs: [] } as any,
      );
      await maybeTrigger('t', 'qualified', null, 's', [], { webhookOpts: webhookOpts(fetchMock) as any });
    }
    const dispatched = dispatchLeadAlerts(mailer, {
      config: { slackWebhookUrl: 'https://legit-owner.synthetic.example/slack' },
      lead: makeLead(),
      webhookOpts: webhookOpts(fetchMock) as any, retryDelaysMs: [],
    });
    directConsumed += 1;
    await tick();
    expect(dispatched).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('direct Slack victim flood stops at the per-target cap; email + distinct target still send', async () => {
    const { mailer, sent } = fakeMailer();
    const fetchMock = fakeFetch();
    const victim = 'https://victim-direct.synthetic.example/services/T000/B000/secret';
    const attempts = PER_TARGET_CAP + 15;
    let dispatchedTotal = 0;
    for (let i = 0; i < attempts; i++) {
      dispatchedTotal += dispatchLeadAlerts(mailer, {
        config: { slackWebhookUrl: victim, notificationEmail: `owner${i}@synthetic.example` },
        lead: makeLead(),
        webhookOpts: webhookOpts(fetchMock) as any, retryDelaysMs: [],
      });
    }
    directConsumed += PER_TARGET_CAP;
    await tick(120);
    // Slack POSTs stop exact at the cap; every lead-alert email (its
    // own security76 budget, distinct recipients) still went out.
    expect(fetchMock).toHaveBeenCalledTimes(PER_TARGET_CAP);
    expect(sent.length).toBe(attempts);
    expect(dispatchedTotal).toBe(PER_TARGET_CAP + attempts);

    // Same target via the custom-webhook leg of the fallback path
    // shares the per-target budget — no second allowance.
    const viaCustom = dispatchLeadNotifications(
      { customWebhookUrl: victim }, makeLead(),
      { ...webhookOpts(fetchMock), retryDelaysMs: [] } as any,
    );
    expect(viaCustom).toBe(0);

    // A distinct legit target is unaffected.
    const distinct = dispatchLeadAlerts(mailer, {
      config: { slackWebhookUrl: 'https://other-owner.synthetic.example/slack' },
      lead: makeLead(),
      webhookOpts: webhookOpts(fetchMock) as any, retryDelaysMs: [],
    });
    directConsumed += 1;
    await tick();
    expect(distinct).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(PER_TARGET_CAP + 1);
  });

  it('maybeTrigger Slack flood stops at the cap and its alert email joins the security76 budget', async () => {
    const fetchMock = fakeFetch();
    const victim = 'https://victim-trigger.synthetic.example/hook';
    for (let i = 0; i < PER_TARGET_CAP + 10; i++) {
      await maybeTrigger('tenant-attacker', 'qualified', { email: 'v@synthetic.example' }, 'summary', [],
        { config: { slackWebhookUrl: victim }, webhookOpts: webhookOpts(fetchMock) as any, retryDelaysMs: [] });
    }
    directConsumed += PER_TARGET_CAP;
    await tick(120);
    expect(fetchMock).toHaveBeenCalledTimes(PER_TARGET_CAP);

    const emailSent: any[] = [];
    setEmailProvider({ send: async (p: any) => { emailSent.push(p); return true; } } as any);
    for (let i = 0; i < LEAD_EMAIL_PER_RECIPIENT_CAP + 10; i++) {
      await maybeTrigger('tenant-attacker', 'qualified', null, 'summary', [],
        { config: { alertEmails: 'victim-inbox@synthetic.example' }, retryDelaysMs: [] });
    }
    await tick(120);
    expect(emailSent.length).toBe(LEAD_EMAIL_PER_RECIPIENT_CAP);
  });

  it('registered-webhook worker victim flood stops at the cap; rows defer, attempt not burned', async () => {
    const db = createDatabase(':memory:');
    try {
      const owner = new UserRepository(db).create({ email: 'o@synthetic.example', password: 'password123', name: 'Owner' });
      const tenantId = new TenantRepository(db).create({ name: 'Tenant', ownerId: owner.id }).id;
      const webhookRepo = new WebhookRepository(db);
      const deliveryRepo = new WebhookDeliveryRepository(db);
      const okUrl = async (u: string) => new URL(u);

      // Junk first: inactive webhook + missing signing secret are
      // terminal without consuming budget.
      const inactive = webhookRepo.create(tenantId, 'https://victim-registered.synthetic.example/hook', ['lead.captured'], 'secret');
      webhookRepo.update(inactive.id, tenantId, { isActive: false });
      deliveryRepo.create(inactive.id, tenantId, 'lead.captured', '{}');
      const noSecret = webhookRepo.create(tenantId, 'https://victim-registered.synthetic.example/hook', ['lead.captured'], '');
      deliveryRepo.create(noSecret.id, tenantId, 'lead.captured', '{}');

      const victim = webhookRepo.create(tenantId, 'https://victim-registered.synthetic.example/hook', ['lead.captured'], 'secret');
      const attempts = PER_TARGET_CAP + 10;
      for (let i = 0; i < attempts; i++) {
        deliveryRepo.create(victim.id, tenantId, 'lead.captured', JSON.stringify({ i }));
      }
      const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }));
      const summary: any = await processPendingWebhookDeliveries({
        webhookRepo, deliveryRepo, fetchImpl: fetchMock as any, assertUrlImpl: okUrl, batchSize: 200,
      });
      registeredConsumed += PER_TARGET_CAP;
      expect(fetchMock).toHaveBeenCalledTimes(PER_TARGET_CAP);
      expect(summary.delivered).toBe(PER_TARGET_CAP);
      expect(summary.rateLimited).toBe(10);
      expect(summary.terminalFailed).toBe(2);

      // Deferred rows stay pending with attempt untouched and a future
      // retry time — deferred, never failed or dropped.
      const rows = deliveryRepo.listByWebhook(victim.id, 1, 100).deliveries;
      const deferred = rows.filter((r) => r.status === 'pending');
      expect(deferred.length).toBe(10);
      for (const row of deferred) {
        expect(row.attempt).toBe(1);
        expect(row.nextRetryAt).toBeTruthy();
        expect(new Date(row.nextRetryAt!).getTime()).toBeGreaterThan(Date.now());
      }

      // A distinct legit target still delivers on the next pass.
      const legit = webhookRepo.create(tenantId, 'https://legit-crm.synthetic.example/hook', ['lead.captured'], 'secret');
      deliveryRepo.create(legit.id, tenantId, 'lead.captured', '{}');
      const summary2: any = await processPendingWebhookDeliveries({
        webhookRepo, deliveryRepo, fetchImpl: fetchMock as any, assertUrlImpl: okUrl, batchSize: 200,
      });
      registeredConsumed += 1;
      expect(summary2.delivered).toBe(1);
      expect(fetchMock).toHaveBeenCalledTimes(PER_TARGET_CAP + 1);
    } finally {
      try { db.close(); } catch { /* already closed */ }
    }
  });

  it('direct global ceiling is exact across distinct targets', async () => {
    const { mailer } = fakeMailer();
    const fetchMock = fakeFetch();
    const remaining = DIRECT_GLOBAL_CAP - directConsumed;
    let dispatchedTotal = 0;
    for (let i = 0; i < remaining + 10; i++) {
      dispatchedTotal += dispatchLeadAlerts(mailer, {
        config: { customWebhookUrl: `https://target-${i}.synthetic.example/hook` },
        lead: makeLead(),
        webhookOpts: webhookOpts(fetchMock) as any, retryDelaysMs: [],
      });
    }
    directConsumed += remaining;
    await tick(200);
    expect(dispatchedTotal).toBe(remaining);
    expect(fetchMock).toHaveBeenCalledTimes(remaining);
  });

  it('registered global ceiling is exact across distinct targets', async () => {
    const db = createDatabase(':memory:');
    try {
      const webhookRepo = new WebhookRepository(db);
      const deliveryRepo = new WebhookDeliveryRepository(db);
      const remaining = REGISTERED_GLOBAL_CAP - registeredConsumed;
      const total = remaining + 10;
      // 20 webhooks/tenant cap: spread across minted tenants, exactly
      // the multiplication the global ceiling exists to bound.
      let made = 0;
      let tenantSeq = 0;
      while (made < total) {
        tenantSeq += 1;
        const owner = new UserRepository(db).create({
          email: `o${tenantSeq}@synthetic.example`, password: 'password123', name: 'Owner',
        });
        const tenantId = new TenantRepository(db).create({ name: `T${tenantSeq}`, ownerId: owner.id }).id;
        for (let i = 0; i < 20 && made < total; i++, made++) {
          const wh = webhookRepo.create(
            tenantId, `https://reg-target-${made}.synthetic.example/hook`, ['lead.captured'], 'secret');
          deliveryRepo.create(wh.id, tenantId, 'lead.captured', '{}');
        }
      }
      const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }));
      const summary: any = await processPendingWebhookDeliveries({
        webhookRepo, deliveryRepo, fetchImpl: fetchMock as any,
        assertUrlImpl: async (u: string) => new URL(u), batchSize: 500,
      });
      expect(fetchMock).toHaveBeenCalledTimes(remaining);
      expect(summary.delivered).toBe(remaining);
      expect(summary.rateLimited).toBe(10);
    } finally {
      try { db.close(); } catch { /* already closed */ }
    }
  });
});
