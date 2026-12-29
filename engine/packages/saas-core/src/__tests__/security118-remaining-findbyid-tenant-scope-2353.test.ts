import { describe, it, expect, beforeEach } from 'vitest';
import { createDatabase } from '../db/database';
import {
  UserRepository, TenantRepository, ApiKeyRepository, UsageRepository,
  SubscriptionRepository, PaddleCustomerRepository, InvoiceRepository,
  PaymentRepository, BillingEventRepository, UptimeRepository,
  IncidentRepository, ComplianceDocumentRepository, SubprocessorRepository,
  ScannedPageRepository, WebsiteScanRepository,
} from '../db/repositories';

// security118 (2353): the last tenant-owned findById reads were still
// id-only (security108-115 scoped the rest; 2153 audit listed these as
// internal-requery-only, 2253/security117 scoped the provider-id
// upserts). The rows carry sensitive fields — plain api-key
// keyHash/salt (enhanced twin scoped in security112), customer email,
// billing-event payload, invoice/payment amounts, subscription
// provider ids, scanned-page full content, incident description — so
// any future route/worker that loads by a caller-supplied id would
// hand tenant B's row to tenant A before its own 404 check (the exact
// security102/105/112-114 shape). Optional tenantId scopes the SQL;
// unscoped legacy/internal callers stay exact-unchanged, and internal
// requeries that know the tenant now pass it.

let db: any;
let tenantA = '';
let tenantB = '';

beforeEach(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const ua = userRepo.create({ email: 'a118@test.com', password: 'password123', name: 'A' });
  const ub = userRepo.create({ email: 'b118@test.com', password: 'password123', name: 'B' });
  tenantA = tenantRepo.create({ name: 'A Shop', ownerId: ua.id }).id;
  tenantB = tenantRepo.create({ name: 'B Shop', ownerId: ub.id }).id;
});

describe('security118 remaining findById tenant scope', () => {
  it('plain api key: foreign scoped read refused, own exact, legacy unscoped', () => {
    const repo = new ApiKeyRepository(db);
    const { record } = repo.create(tenantB, 'B key', 'admin');
    expect((repo.findById as any)(record.id, tenantA)).toBeNull();
    expect((repo.findById as any)(record.id, tenantB)?.keyHash).toBe(record.keyHash);
    expect(repo.findById(record.id)?.id).toBe(record.id);
    expect((repo.findById as any)('missing', tenantB)).toBeNull();
  });

  it('usage + subscription: foreign scoped read refused', () => {
    const usage = new UsageRepository(db);
    const row = usage.getOrCreate(tenantB, '2026-12');
    expect((usage.findById as any)(row.id, tenantA)).toBeNull();
    expect((usage.findById as any)(row.id, tenantB)?.tenantId).toBe(tenantB);

    const subs = new SubscriptionRepository(db);
    const sub = subs.init(tenantB, 'pro');
    expect((subs.findById as any)(sub.id, tenantA)).toBeNull();
    expect((subs.findById as any)(sub.id, tenantB)?.plan).toBe('pro');
    expect(subs.findById(sub.id)?.id).toBe(sub.id);
  });

  it('billing rows: customer/invoice/payment/event foreign scoped read refused', () => {
    const customers = new PaddleCustomerRepository(db);
    customers.upsert({ customerId: 'cus_118', tenantId: tenantB, email: 'b118@test.com', name: 'B' });
    expect((customers.findById as any)('cus_118', tenantA)).toBeNull();
    expect((customers.findById as any)('cus_118', tenantB)?.email).toBe('b118@test.com');

    const subs = new SubscriptionRepository(db);
    const subB = subs.init(tenantB, 'pro');
    const invoices = new InvoiceRepository(db);
    const inv = invoices.upsert({
      tenantId: tenantB, paddleInvoiceId: 'pay_118', subscriptionId: subB.id,
      status: 'paid', amount: 49, currency: 'usd',
      periodStart: '2026-12-01T00:00:00.000Z', periodEnd: '2027-01-01T00:00:00.000Z',
    });
    expect((invoices.findById as any)(inv.id, tenantA)).toBeNull();
    expect((invoices.findById as any)(inv.id, tenantB)?.amount).toBe(49);

    const payments = new PaymentRepository(db);
    const pay = payments.create({
      tenantId: tenantB, paddlePaymentId: 'paym_118', invoiceId: inv.id,
      amount: 49, currency: 'usd', status: 'paid',
    });
    expect((payments.findById as any)(pay.id, tenantA)).toBeNull();
    expect((payments.findById as any)(pay.id, tenantB)?.amount).toBe(49);

    const events = new BillingEventRepository(db);
    const evt = events.create({
      tenantId: tenantB, paddleEventId: 'evt_118', eventType: 'payment.succeeded',
      status: 'processed', payload: '{"secret":"b"}',
    });
    expect((events.findById as any)(evt.id, tenantA)).toBeNull();
    expect((events.findById as any)(evt.id, tenantB)?.payload).toContain('secret');
    expect(events.findById(evt.id)?.id).toBe(evt.id);
  });

  it('trust rows: uptime/incident/compliance/subprocessor foreign scoped read refused', () => {
    const uptime = new UptimeRepository(db);
    const up = uptime.record(tenantB, '2026-12-28', 99.9, 12);
    expect((uptime.findById as any)(up.id, tenantA)).toBeNull();
    expect((uptime.findById as any)(up.id, tenantB)?.id).toBe(up.id);

    const incidents = new IncidentRepository(db);
    const inc = incidents.create(tenantB, 'B outage', 'B private detail', 'high' as any);
    expect((incidents.findById as any)(inc.id, tenantA)).toBeNull();
    expect((incidents.findById as any)(inc.id, tenantB)?.description).toBe('B private detail');
    // updateStatus already scoped; its requery stays exact for owner.
    expect(incidents.updateStatus(inc.id, tenantA, 'resolved' as any)).toBeNull();
    expect(incidents.updateStatus(inc.id, tenantB, 'resolved' as any)?.status).toBe('resolved');

    const compliance = new ComplianceDocumentRepository(db);
    const doc = compliance.create(tenantB, 'soc2', 'B SOC2', 'https://b.example/soc2', '1', '2026-01-01');
    expect((compliance.findById as any)(doc.id, tenantA)).toBeNull();
    expect((compliance.findById as any)(doc.id, tenantB)?.id).toBe(doc.id);

    const subs = new SubprocessorRepository(db);
    const sp = subs.create(tenantB, 'B Vendor', 'hosting', 'EU', 'emails');
    expect((subs.findById as any)(sp.id, tenantA)).toBeNull();
    expect((subs.findById as any)(sp.id, tenantB)?.name).toBe('B Vendor');
  });

  it('scanned page: foreign scoped read refused (full content row)', () => {
    const scans = new WebsiteScanRepository(db);
    const scan = scans.create({
      tenantId: tenantB, rootUrl: 'https://b.example',
      crawlMode: 'discover', schedule: 'manual',
    });
    const pages = new ScannedPageRepository(db);
    const page = pages.create({
      scanId: scan.id, tenantId: tenantB,
      url: 'https://b.example/private', title: 'B page',
      content: 'B full page content', status: 'added' as any,
    });
    expect((pages.findById as any)(page.id, tenantA)).toBeNull();
    expect((pages.findById as any)(page.id, tenantB)?.content).toBe('B full page content');
    expect(pages.findById(page.id)?.id).toBe(page.id);
  });
});
