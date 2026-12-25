import { describe, it, expect } from 'vitest';
import { dispatchLeadWebhookAsync } from '../services/webhook-dispatcher';

// Latency 2026-12-25 10:32 (Team 3): residual sync slice, reproduce-first.
// On a completed booking turn chat.ts calls dispatchLeadWebhook BEFORE
// the visitor reply; on a lead-capture turn it runs in the post-response
// setImmediate. Either way the sync chain is webhookRepo.listByTenant
// (1 sync-bridge Atomics.wait op even when the tenant has NO webhooks)
// + per matching webhook deliveryRepo.create (INSERT + findById
// requery = 2 more sync ops). A stalled op (3.5s watchdog + respawn
// init + retry in one block) freezes the event loop for every visitor
// — same class as the 10536ms lag max in the 09:53 probe. With the
// async pool present the enqueue must go through it; filtering,
// consent/session stripping, enqueued-count and per-webhook failure
// isolation must stay identical to the sync dispatcher.

const boom = (n: string) => () => { throw new Error(`sync ${n} must not run when asyncDb present`); };

function repos(opts: {
  webhooks: any[];
  failCreateFor?: string;
  failList?: boolean;
}) {
  const created: any[] = [];
  const webhookRepo: any = {
    listByTenant: boom('webhookRepo.listByTenant'),
    listByTenantAsync: async (_asyncDb: any, tenantId: string) => {
      if (opts.failList) throw new Error('pool down');
      expect(tenantId).toBe('tenant-1032');
      return opts.webhooks;
    },
  };
  const deliveryRepo: any = {
    create: boom('webhookDeliveryRepo.create'),
    createAsync: async (_asyncDb: any, webhookId: string, tenantId: string, eventType: string, body: string) => {
      if (webhookId === opts.failCreateFor) throw new Error('insert failed');
      created.push({ webhookId, tenantId, eventType, body: JSON.parse(body) });
      return { id: `d-${webhookId}` };
    },
  };
  return { webhookRepo, deliveryRepo, created };
}

const wh = (id: string, events: string[], isActive = true) => ({
  id, tenantId: 'tenant-1032', url: 'https://example.com/hook', events,
  signingSecret: 's', isActive, consecutiveFailures: 0,
  createdAt: '2026-12-25T00:00:00.000Z', updatedAt: '2026-12-25T00:00:00.000Z',
});

const payload = {
  id: 'lead-1032', tenantId: 'tenant-1032', sessionId: 'bearer-session',
  email: 'jane@acme.com', metadata: { consent: { granted: true }, note: 'keep' },
};

describe('async lead webhook dispatch (latency-1032)', () => {
  it('async pool: sync repos untouched, only active+matching enqueued, session/consent stripped', async () => {
    const { webhookRepo, deliveryRepo, created } = repos({
      webhooks: [
        wh('w-match', ['lead.captured']),
        wh('w-inactive', ['lead.captured'], false),
        wh('w-other-event', ['lead.qualified']),
      ],
    });
    const n = await dispatchLeadWebhookAsync(
      webhookRepo, deliveryRepo, { dialect: 'postgres' } as any,
      'tenant-1032', 'lead.captured', payload,
    );
    expect(n).toBe(1);
    expect(created).toHaveLength(1);
    expect(created[0].webhookId).toBe('w-match');
    expect(created[0].eventType).toBe('lead.captured');
    expect(created[0].body.event).toBe('lead.captured');
    expect(created[0].body.data.email).toBe('jane@acme.com');
    expect(created[0].body.data.sessionId).toBeUndefined();
    expect(created[0].body.data.metadata.consent).toBeUndefined();
    expect(created[0].body.data.metadata.note).toBe('keep');
  });

  it('no webhooks: zero enqueued, no delivery writes', async () => {
    const { webhookRepo, deliveryRepo, created } = repos({ webhooks: [] });
    const n = await dispatchLeadWebhookAsync(
      webhookRepo, deliveryRepo, { dialect: 'postgres' } as any,
      'tenant-1032', 'lead.captured', payload,
    );
    expect(n).toBe(0);
    expect(created).toHaveLength(0);
  });

  it('per-webhook insert failure isolated: count is actually-enqueued only', async () => {
    const { webhookRepo, deliveryRepo, created } = repos({
      webhooks: [wh('w-bad', ['lead.captured']), wh('w-good', ['lead.captured'])],
      failCreateFor: 'w-bad',
    });
    const n = await dispatchLeadWebhookAsync(
      webhookRepo, deliveryRepo, { dialect: 'postgres' } as any,
      'tenant-1032', 'lead.captured', payload,
    );
    expect(n).toBe(1);
    expect(created.map(c => c.webhookId)).toEqual(['w-good']);
  });

  it('webhook list failure: returns 0, never throws into the visitor turn', async () => {
    const { webhookRepo, deliveryRepo, created } = repos({ webhooks: [], failList: true });
    const n = await dispatchLeadWebhookAsync(
      webhookRepo, deliveryRepo, { dialect: 'postgres' } as any,
      'tenant-1032', 'lead.captured', payload,
    );
    expect(n).toBe(0);
    expect(created).toHaveLength(0);
  });
});
