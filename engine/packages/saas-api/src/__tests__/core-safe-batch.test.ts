import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository,
  WebhookRepository, WebhookDeliveryRepository, LeadRepository,
  TopicResponseTemplateRepository, SsrfBlockedError,
} from '@conversation-engine/saas-core';
import { escapeCsvField } from '../utils/csv-formatter';
import { processPendingWebhookDeliveries } from '../workers/webhook-delivery-worker';
import { validateWebhookUrl } from '../routes/webhooks';
import { DbKnowledgeBaseProvider } from '../orchestrator/knowledge-base-db-provider';
import { aggregateAnalytics } from '../services/conversation-intel';

let db: any;
let tenantId: string;
let webhookRepo: WebhookRepository;
let deliveryRepo: WebhookDeliveryRepository;

beforeEach(() => {
  db = createDatabase(':memory:');
  const owner = new UserRepository(db).create({ email: 'o@unit.test', password: 'password123', name: 'Owner' });
  tenantId = new TenantRepository(db).create({ name: 'Tenant', ownerId: owner.id }).id;
  webhookRepo = new WebhookRepository(db);
  deliveryRepo = new WebhookDeliveryRepository(db);
});
afterEach(() => { try { db.close(); } catch { /* already closed */ } });

const okUrl = async (u: string) => new URL(u);

describe('CSV formula injection escape', () => {
  it('neutralises formula-leading cells, keeps plain data', () => {
    expect(escapeCsvField('=2+5')).toBe("'=2+5");
    expect(escapeCsvField('+SUM(A1:A9)')).toBe("'+SUM(A1:A9)");
    expect(escapeCsvField('@cmd')).toBe("'@cmd");
    expect(escapeCsvField('-2+3')).toBe("'-2+3");
    expect(escapeCsvField('\t=2+5')).toBe("'\t=2+5");
    expect(escapeCsvField('  =2+5')).toBe("'  =2+5");
    expect(escapeCsvField('-42')).toBe('-42');
    expect(escapeCsvField('plain')).toBe('plain');
    expect(escapeCsvField('a=b')).toBe('a=b');
  });
});

describe('lead export page-size ceiling', () => {
  it('searchLeads honours maxLimit for export, defaults to 100', () => {
    const leadRepo = new LeadRepository(db);
    for (let i = 0; i < 105; i++) {
      leadRepo.create({
        tenantId, sessionId: `s-${i}`, email: `l${i}@x.io`, name: `L${i}`,
        qualificationStatus: 'unqualified', leadScore: 1, buyingIntent: 'low', source: 'chat',
      });
    }
    expect(leadRepo.searchLeads(tenantId, { page: 1, limit: 10000 }).leads).toHaveLength(100);
    const exported = leadRepo.searchLeads(tenantId, { page: 1, limit: 10000, maxLimit: 10000 });
    expect(exported.leads).toHaveLength(105);
    expect(exported.total).toBe(105);
  });
});

describe('webhook delivery worker', () => {
  function enqueue(url = 'https://example.com/hook') {
    const wh = webhookRepo.create(tenantId, url, ['lead.captured'], 'test-signing-secret');
    const delivery = deliveryRepo.create(wh.id, tenantId, 'lead.captured', JSON.stringify({ event: 'lead.captured' }));
    return { wh, delivery };
  }

  it('delivers a pending row with signature headers and marks it delivered', async () => {
    const { delivery } = enqueue();
    const fetchImpl = vi.fn(async () => new Response('ok', { status: 200 }));
    const summary = await processPendingWebhookDeliveries({
      webhookRepo, deliveryRepo, fetchImpl: fetchImpl as any, assertUrlImpl: okUrl,
    });
    expect(summary.delivered).toBe(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [, init] = fetchImpl.mock.calls[0] as any[];
    expect(init.method).toBe('POST');
    expect(init.headers['X-BurFlow-Event']).toBe('lead.captured');
    expect(init.headers['X-BurFlow-Signature']).toMatch(/^[0-9a-f]{64}$/);
    const row = deliveryRepo.findById(delivery.id)!;
    expect(row.status).toBe('delivered');
    expect(row.responseCode).toBe(200);
  });

  it('schedules a retry on 5xx and does not resend before it is due', async () => {
    const { delivery } = enqueue();
    const fetchImpl = vi.fn(async () => new Response('err', { status: 503 }));
    const summary = await processPendingWebhookDeliveries({
      webhookRepo, deliveryRepo, fetchImpl: fetchImpl as any, assertUrlImpl: okUrl,
    });
    expect(summary.retryScheduled).toBe(1);
    const row = deliveryRepo.findById(delivery.id)!;
    expect(row.status).toBe('failed');
    expect(row.nextRetryAt).toBeTruthy();
    expect(deliveryRepo.listPendingRetry()).toHaveLength(0);
  });

  it('terminally fails on non-retryable 4xx', async () => {
    const { delivery } = enqueue();
    const fetchImpl = vi.fn(async () => new Response('gone', { status: 410 }));
    const summary = await processPendingWebhookDeliveries({
      webhookRepo, deliveryRepo, fetchImpl: fetchImpl as any, assertUrlImpl: okUrl,
    });
    expect(summary.terminalFailed).toBe(1);
    expect(deliveryRepo.findById(delivery.id)!.status).toBe('failed');
    expect(deliveryRepo.listPendingRetry()).toHaveLength(0);
  });

  it('never sends to an SSRF-blocked target', async () => {
    const { delivery } = enqueue('https://169.254.169.254/latest/meta-data');
    const fetchImpl = vi.fn(async () => new Response('ok', { status: 200 }));
    const summary = await processPendingWebhookDeliveries({
      webhookRepo, deliveryRepo, fetchImpl: fetchImpl as any,
      assertUrlImpl: async () => { throw new SsrfBlockedError('private'); },
    });
    expect(summary.terminalFailed).toBe(1);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(deliveryRepo.findById(delivery.id)!.responseBody).toContain('blocked');
  });

  it('re-validates redirect hops and blocks a redirect to a private host', async () => {
    enqueue();
    const fetchImpl = vi.fn(async () => new Response(null, {
      status: 302, headers: { location: 'http://127.0.0.1/admin' },
    }));
    const assertUrlImpl = async (u: string) => {
      if (u.includes('127.0.0.1')) throw new SsrfBlockedError('private');
      return new URL(u);
    };
    const summary = await processPendingWebhookDeliveries({
      webhookRepo, deliveryRepo, fetchImpl: fetchImpl as any, assertUrlImpl,
    });
    expect(summary.terminalFailed).toBe(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('never forwards the signed payload cross-origin or on 301/302/303 (batch D)', async () => {
    for (const [status, location] of [
      [307, 'https://other.example.com/hook'],
      [308, 'http://example.com/hook'],
      [302, 'https://example.com/hook2'],
      [303, 'https://example.com/hook2'],
    ] as const) {
      const { delivery } = enqueue();
      const fetchImpl = vi.fn(async () => new Response(null, { status, headers: { location } }));
      const summary = await processPendingWebhookDeliveries({
        webhookRepo, deliveryRepo, fetchImpl: fetchImpl as any, assertUrlImpl: okUrl,
      });
      expect(fetchImpl, `${status} ${location}`).toHaveBeenCalledTimes(1);
      expect(summary.delivered, `${status} ${location}`).toBe(0);
      expect(deliveryRepo.findById(delivery.id)!.status).toBe('failed');
    }
  });

  it('follows a same-origin 307 redirect with the signature intact', async () => {
    enqueue();
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 307, headers: { location: 'https://example.com/hook2' } }))
      .mockResolvedValueOnce(new Response('ok', { status: 200 }));
    const summary = await processPendingWebhookDeliveries({
      webhookRepo, deliveryRepo, fetchImpl: fetchImpl as any, assertUrlImpl: okUrl,
    });
    expect(summary.delivered).toBe(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    const [, init2] = fetchImpl.mock.calls[1] as any[];
    expect(init2.headers['X-BurFlow-Signature']).toMatch(/^[0-9a-f]{64}$/);
  });

  it('caps a huge/slow response body instead of buffering it whole (batch D)', async () => {
    const { delivery } = enqueue();
    const chunk = new Uint8Array(1024 * 1024).fill(97);
    const fetchImpl = vi.fn(async () => ({
      ok: true, status: 200,
      headers: new Headers(),
      body: {
        getReader: () => ({
          read: async () => ({ done: false, value: chunk }),
          cancel: async () => {},
        }),
        cancel: async () => {},
      },
      text: async () => { throw new Error('must not buffer via text()'); },
    }));
    const summary = await processPendingWebhookDeliveries({
      webhookRepo, deliveryRepo, fetchImpl: fetchImpl as any, assertUrlImpl: okUrl,
    });
    expect(summary.delivered).toBe(1);
    expect((deliveryRepo.findById(delivery.id)!.responseBody || '').length)
      .toBeLessThanOrEqual(2000);
  });

  it('claim is atomic and an expired delivering lease is reclaimable', () => {
    const { delivery } = enqueue();
    expect(deliveryRepo.claimDelivery(delivery.id)).toBe(true);
    expect(deliveryRepo.claimDelivery(delivery.id)).toBe(false);
    // Simulate a crashed worker: lease in the past.
    db.prepare("UPDATE webhook_deliveries SET next_retry_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 1000).toISOString(), delivery.id);
    expect(deliveryRepo.listPendingRetry().map(d => d.id)).toContain(delivery.id);
    expect(deliveryRepo.claimDelivery(delivery.id)).toBe(true);
  });

  it('validateWebhookUrl rejects private/credential/non-http URLs', () => {
    expect(validateWebhookUrl('https://example.com/hook')).toBeNull();
    expect(validateWebhookUrl('http://127.0.0.1/hook')).toBeTruthy();
    expect(validateWebhookUrl('https://169.254.169.254/')).toBeTruthy();
    expect(validateWebhookUrl('https://user:pass@example.com/')).toBeTruthy();
    expect(validateWebhookUrl('file:///etc/passwd')).toBeTruthy();
    expect(validateWebhookUrl('not a url')).toBeTruthy();
    expect(validateWebhookUrl('https://example.com:2379/hook')).toBeTruthy();
    expect(validateWebhookUrl('https://example.com:443/hook')).toBeNull();
  });
});

describe('retrieval relevance prefilter', () => {
  it('surfaces an old relevant chunk buried under newer generic chunks', async () => {
    const now = '2026-01-01T00:00:00.000Z';
    db.prepare('INSERT INTO knowledge_bases (id, tenant_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('kb-1', tenantId, 'KB', now, now);
    // status must be 'published': schema default is 'pending' and the
    // provider deliberately excludes in-progress docs (pending/queued/
    // processing/...) so half-indexed knowledge never serves. Real
    // writers (kb-writer, onboarding, knowledge-indexing) set
    // 'published' once chunks are indexed.
    db.prepare('INSERT INTO kb_documents (id, knowledge_base_id, tenant_id, filename, source_type, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run('doc-1', 'kb-1', tenantId, 'site', 'url', 'published', now, now);
    const insert = db.prepare(
      'INSERT INTO kb_chunks (id, document_id, knowledge_base_id, tenant_id, content, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    // Old, relevant chunk first.
    insert.run('old-1', 'doc-1', 'kb-1', tenantId,
      'Zebraquilt warranty covers five years of stitching defects.',
      JSON.stringify({ title: 'Warranty', sourceUrl: 'https://example.com/warranty' }),
      '2025-01-01T00:00:00.000Z');
    // 450 newer generic chunks push it past the newest-400 cap.
    for (let i = 0; i < 450; i++) {
      insert.run(`new-${i}`, 'doc-1', 'kb-1', tenantId,
        `Generic homepage navigation text number ${i} with links and banners.`,
        JSON.stringify({ title: 'Home', sourceUrl: 'https://example.com/' }),
        `2026-01-01T00:${String(i % 60).padStart(2, '0')}:00.000Z`);
    }
    const provider = new DbKnowledgeBaseProvider(
      new TopicResponseTemplateRepository(db), db, undefined, db,
    );
    const text = await provider.getRelevantKnowledge('zebraquilt warranty stitching', tenantId);
    expect(text).toContain('Zebraquilt warranty');
  });

  it('deleted document chunks do not resurrect via the prefilter', async () => {
    const now = '2026-01-02T00:00:00.000Z';
    db.prepare('INSERT INTO knowledge_bases (id, tenant_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run('kb-1', tenantId, 'KB', now, now);
    db.prepare('INSERT INTO kb_documents (id, knowledge_base_id, tenant_id, filename, source_type, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run('doc-live', 'kb-1', tenantId, 'site', 'url', 'published', now, now);
    db.prepare(
      'INSERT INTO kb_chunks (id, document_id, knowledge_base_id, tenant_id, content, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('live-1', 'doc-live', 'kb-1', tenantId,
      'Liveproduct everyday price is A$19.99 with free shipping.',
      JSON.stringify({ title: 'Liveproduct', sourceUrl: 'https://example.com/live' }), now);
    db.prepare('INSERT INTO kb_documents (id, knowledge_base_id, tenant_id, filename, source_type, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run('doc-deleted', 'kb-1', tenantId, 'old-page', 'url', 'deleted', now, now);
    db.prepare(
      'INSERT INTO kb_chunks (id, document_id, knowledge_base_id, tenant_id, content, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('deleted-1', 'doc-deleted', 'kb-1', tenantId,
      'Ghostproduct clearance price is A$9.99 for a limited time.',
      JSON.stringify({ title: 'Ghostproduct', sourceUrl: 'https://example.com/ghost' }), now);
    const provider = new DbKnowledgeBaseProvider(
      new TopicResponseTemplateRepository(db), db, undefined, db,
    );
    // In-progress doc: chunks exist but status never reached
    // 'published' — must not serve either.
    db.prepare('INSERT INTO kb_documents (id, knowledge_base_id, tenant_id, filename, source_type, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run('doc-pending', 'kb-1', tenantId, 'draft-page', 'url', 'pending', now, now);
    db.prepare(
      'INSERT INTO kb_chunks (id, document_id, knowledge_base_id, tenant_id, content, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    ).run('pending-1', 'doc-pending', 'kb-1', tenantId,
      'Draftproduct unreleased price is A$7.99 pending review.',
      JSON.stringify({ title: 'Draftproduct', sourceUrl: 'https://example.com/draft' }), now);
    const text = await provider.getRelevantKnowledge('ghostproduct clearance price', tenantId);
    expect(text).not.toContain('Ghostproduct');
    expect(provider.getBusinessKnowledge(tenantId)).not.toContain('Ghostproduct');
    // Non-vacuous: the published live chunk IS retrievable, so the
    // exclusions above are status filtering, not an empty corpus.
    const liveText = await provider.getRelevantKnowledge('liveproduct everyday price shipping', tenantId);
    expect(liveText).toContain('Liveproduct');
    expect(liveText).not.toContain('Draftproduct');
    const draftText = await provider.getRelevantKnowledge('draftproduct unreleased price', tenantId);
    expect(draftText).not.toContain('Draftproduct');
  });
});

describe('analytics honesty fields', () => {
  it('reports leadScoreCount and null sentiment; no fabricated funnel entry', () => {
    const empty = aggregateAnalytics([]);
    expect(empty.leadScoreCount).toBe(0);
    expect(empty.avgSentiment).toBeNull();
    expect(empty.mostCommonFunnelEntry).toBe('unknown');
  });
});
