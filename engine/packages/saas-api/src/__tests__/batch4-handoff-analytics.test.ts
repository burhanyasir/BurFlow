import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  createDatabase, UserRepository, TenantRepository, ConversationRepository,
  HandoffRequestRepository, LeadRepository, WidgetConfigRepository,
} from '@conversation-engine/saas-core';
import { requestHandoff } from '../services/handoff-request';
import { applyBrandAdaptation, detectBusinessType, explicitBusinessType } from '../services/scan-brand-adapter';
import { getVisitorFunnelSummary, recordVisitorEvents } from '../services/visitor-behavior';
import { sweepStaleCrawlPagesDetailed } from '../utils/knowledge-indexing';

let db: any;
let tenantId: string;

beforeEach(() => {
  db = createDatabase(':memory:');
  const user = new UserRepository(db).create({ email: 'batch4@test.com', password: 'password123', name: 'Owner' });
  tenantId = new TenantRepository(db).create({ name: 'Batch4', ownerId: user.id }).id;
});
afterEach(() => { try { db.close(); } catch { /* closed */ } });

describe('batch4 handoff single path', () => {
  it('both entry points reuse one pending handoff, takeover + active', () => {
    const conversationRepo = new ConversationRepository(db);
    const handoffRepo = new HandoffRequestRepository(db);
    const leadRepo = new LeadRepository(db);
    const alerts: string[] = [];
    const deps = {
      conversationRepo, handoffRepo, leadRepo,
      onLeadCaptured: (lead: any) => alerts.push(lead.id),
    };
    // Button first: no contact details.
    const first = requestHandoff(deps, { tenantId, sessionId: 'sess-1', message: 'Talk to a human' });
    expect(first.created).toBe(true);
    expect(first.conversation.sessionState).toBe('human_takeover');
    expect(first.conversation.status).toBe('active');
    // Form second: contact details enrich the same pending request.
    const second = requestHandoff(deps, {
      tenantId, sessionId: 'sess-1', email: 'jane@example.com', phone: '0400000000', message: 'Please call me',
    });
    expect(second.created).toBe(false);
    expect(second.handoff.id).toBe(first.handoff.id);
    expect(second.handoff.visitorEmail).toBe('jane@example.com');
    expect(handoffRepo.listByTenant(tenantId, 'pending')).toHaveLength(1);
    expect(second.leadId).toBeTruthy();
    expect(alerts).toHaveLength(1);
    // Repeat submit: still one row, no second alert.
    const third = requestHandoff(deps, { tenantId, sessionId: 'sess-1', email: 'jane@example.com' });
    expect(third.created).toBe(false);
    expect(handoffRepo.listByTenant(tenantId, 'pending')).toHaveLength(1);
    expect(alerts).toHaveLength(1);
    // Agent inbox lists active conversations.
    expect(conversationRepo.listActiveByTenant(tenantId).map((c) => c.sessionId)).toContain('sess-1');
  });
});

describe('batch4 classification', () => {
  it('explicit type is never overwritten by scan classification', async () => {
    const widgetConfigRepo = new WidgetConfigRepository(db);
    widgetConfigRepo.upsert(tenantId, {
      businessProfile: { businessType: 'pet-store', business_type: 'pet-store' },
    } as any);
    const docs: any = [{
      content: 'Book an appointment at our clinic. Patients and healthcare and medical centre. Dashboard api saas free trial integrations subscription.',
      title: 'Home',
      metadata: { sourceUrl: 'https://acme.test/', brandSignals: { ogSiteName: 'Acme' } },
    }];
    await applyBrandAdaptation(tenantId, docs, widgetConfigRepo);
    const profile = (widgetConfigRepo.get(tenantId) as any).businessProfile;
    expect(profile.businessType).toBe('pet-store');
    expect(profile.business_type).toBe('pet-store');
  });

  it('scored detection: SaaS mentioning checkout is not a store', () => {
    const docs: any = [{
      content: 'Our saas dashboard with api integrations and a free trial. Subscription software platform. Checkout is handled by your payment provider.',
    }];
    expect(detectBusinessType(docs)).toBe('saas');
    expect(explicitBusinessType({ businessType: 'saas', _businessTypeSource: 'scan' })).toBeNull();
    expect(explicitBusinessType({ industry: 'clinic' })).toBe('clinic');
  });
});

describe('batch4 analytics funnel truth labels', () => {
  it('stage ratio is null when stage sessions exceed page-view sessions', () => {
    recordVisitorEvents(db, tenantId, {
      sessionHash: 'hash-a',
      events: [{ type: 'page_view', path: '/', pageType: 'home' } as any],
    });
    recordVisitorEvents(db, tenantId, {
      sessionHash: 'hash-b',
      events: [{ type: 'widget_open', path: '/', pageType: 'home' } as any],
    });
    recordVisitorEvents(db, tenantId, {
      sessionHash: 'hash-c',
      events: [{ type: 'widget_open', path: '/', pageType: 'home' } as any],
    });
    const summary = getVisitorFunnelSummary(db, tenantId, 30);
    const widgetOpen = summary.stages.find((s) => s.type === 'widget_open')!;
    expect(widgetOpen.sessions).toBe(2);
    expect(widgetOpen.conversionFromPageViewPct).toBeNull();
    expect(widgetOpen.basis).toBe('any_session');
    const booking = summary.engagementFunnel.stages.find((s) => s.type === 'booking')!;
    expect(booking.unit).toBe('leads_with_booking');
    expect(booking.conversionFromPreviousPct).toBeNull();
    // dash2232 wording: the note names exactly which booking requests
    // count (stood) and which do not (declined/cancelled), and that
    // recorded stages cannot be joined to an anonymous session.
    expect(summary.engagementFunnel.note).toContain(
      'Booking counts leads whose booking request stood (requested, confirmed, completed or no-show; declined or cancelled requests do not count)',
    );
    expect(summary.engagementFunnel.note).toContain(
      'they cannot be joined to an anonymous session, so no sequential conversion is shown for them',
    );
  });
});

describe('batch4 stale sweep', () => {
  it('www/apex are one site and mass-delete guard reports stale kept', () => {
    const now = new Date().toISOString();
    const insertDoc = (id: string, url: string) => db.prepare(
      `INSERT INTO kb_documents (id, knowledge_base_id, tenant_id, filename, source_type, source_url, status, chunk_count, created_at, updated_at)
       VALUES (?, 'kb1', ?, ?, 'url', ?, 'published', 1, ?, ?)`,
    ).run(id, tenantId, url, url, now, now);
    // Knowledge base row for FK-free sqlite schema compatibility.
    try {
      db.prepare(
        `INSERT INTO knowledge_bases (id, tenant_id, name, created_at, updated_at) VALUES ('kb1', ?, 'Site', ?, ?)`,
      ).run(tenantId, now, now);
    } catch { /* already present */ }
    insertDoc('d1', 'https://www.shop.example/a');
    insertDoc('d2', 'https://www.shop.example/b');
    insertDoc('d3', 'https://www.shop.example/c');
    insertDoc('d4', 'https://www.shop.example/d');
    // Crawl from apex sees one page: 3 of 4 stale -> guard blocks, reported.
    const blocked = sweepStaleCrawlPagesDetailed(db, tenantId, 'https://shop.example/', ['https://shop.example/a']);
    expect(blocked.swept).toBe(0);
    expect(blocked.staleFound).toBe(3);
    expect(blocked.blockedByMassDeleteGuard).toBe(true);
    // Crawl sees most pages: the one missing www page is swept.
    const swept = sweepStaleCrawlPagesDetailed(db, tenantId, 'https://shop.example/', [
      'https://shop.example/a', 'https://www.shop.example/b', 'https://www.shop.example/c',
    ]);
    expect(swept.swept).toBe(1);
  });
});
