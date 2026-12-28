import { describe, it, expect, beforeEach } from 'vitest';
import { createDatabase } from '../db/database';
import {
  UserRepository, TenantRepository, SubscriptionRepository,
  InvoiceRepository, BillingEventRepository, PaddleCustomerRepository,
} from '../db/repositories';

// security117 (2253): provider-id upserts are keyed by the provider id
// alone (customers.customer_id PK, invoices.paddle_invoice_id,
// billing_events.paddle_event_id). The Whop webhook is signature-
// verified, but tenant attribution inside it is buyer-influenced
// (checkout metadata) and the payment-tenant-mismatch guard exempts
// the activate action, so recordInvoice / the refund no-invoice
// branch / the customer mapping write can name another tenant's
// provider id. Defense in depth at the repository: an upsert naming
// a row owned by a different tenant must not mutate or reassign it,
// and an event upsert with no tenant must not strip attribution.
// Same-tenant refresh (webhook redelivery) keeps working.

let db: any;
let tenantA = '';
let tenantB = '';
let subA = '';
let subB = '';
let invoiceRepo: InvoiceRepository;
let eventRepo: BillingEventRepository;
let customerRepo: PaddleCustomerRepository;

const PERIOD = { periodStart: '2026-12-01T00:00:00.000Z', periodEnd: '2027-01-01T00:00:00.000Z' };

beforeEach(() => {
  db = createDatabase(':memory:');
  const userRepo = new UserRepository(db);
  const tenantRepo = new TenantRepository(db);
  const subRepo = new SubscriptionRepository(db);
  invoiceRepo = new InvoiceRepository(db);
  eventRepo = new BillingEventRepository(db);
  customerRepo = new PaddleCustomerRepository(db);
  const ua = userRepo.create({ email: 'a117@test.com', password: 'password123', name: 'A' });
  const ub = userRepo.create({ email: 'b117@test.com', password: 'password123', name: 'B' });
  tenantA = tenantRepo.create({ name: 'A Shop', ownerId: ua.id }).id;
  tenantB = tenantRepo.create({ name: 'B Shop', ownerId: ub.id }).id;
  subRepo.init(tenantA, 'pro');
  subRepo.init(tenantB, 'free');
  subA = subRepo.findByTenant(tenantA)!.id;
  subB = subRepo.findByTenant(tenantB)!.id;
});

describe('security117 provider-id upsert tenant scope', () => {
  it('invoice upsert cannot mutate another tenant invoice', () => {
    invoiceRepo.upsert({ tenantId: tenantA, paddleInvoiceId: 'pay_117', subscriptionId: subA, status: 'paid', amount: 49, currency: 'usd', ...PERIOD });
    const foreign = invoiceRepo.upsert({ tenantId: tenantB, paddleInvoiceId: 'pay_117', subscriptionId: subB, status: 'refunded', amount: 0, currency: 'eur', ...PERIOD });
    const row = invoiceRepo.findByPaddleInvoiceId('pay_117')!;
    expect(row.tenantId).toBe(tenantA);
    expect(row.status).toBe('paid');
    expect(row.amount).toBe(49);
    expect(row.currency).toBe('usd');
    expect(row.subscriptionId).toBe(subA);
    expect(foreign.tenantId).toBe(tenantA);
  });

  it('invoice upsert same-tenant refresh still works', () => {
    invoiceRepo.upsert({ tenantId: tenantA, paddleInvoiceId: 'pay_118', subscriptionId: subA, status: 'paid', amount: 0, currency: 'usd', ...PERIOD });
    const row = invoiceRepo.upsert({ tenantId: tenantA, paddleInvoiceId: 'pay_118', subscriptionId: subA, status: 'refunded', amount: 49, currency: 'usd', ...PERIOD });
    expect(row.status).toBe('refunded');
    expect(row.amount).toBe(49);
  });

  it('customer upsert cannot reassign mapping to another tenant', () => {
    customerRepo.upsert({ customerId: 'cus_117', tenantId: tenantA, email: 'a117@test.com', name: 'A' });
    customerRepo.upsert({ customerId: 'cus_117', tenantId: tenantB, email: 'b117@test.com', name: 'B' });
    const row = customerRepo.findById('cus_117')!;
    expect(row.tenantId).toBe(tenantA);
    expect(row.email).toBe('a117@test.com');
  });

  it('customer upsert same-tenant refresh still works', () => {
    customerRepo.upsert({ customerId: 'cus_118', tenantId: tenantA, email: 'old@test.com' });
    const row = customerRepo.upsert({ customerId: 'cus_118', tenantId: tenantA, email: 'new@test.com', name: 'A2' });
    expect(row.tenantId).toBe(tenantA);
    expect(row.email).toBe('new@test.com');
    expect(row.name).toBe('A2');
  });

  it('billing event upsert cannot move event to another tenant', () => {
    eventRepo.upsert({ tenantId: tenantA, paddleEventId: 'evt_117', eventType: 'payment.succeeded', status: 'processed', payload: '{"a":1}' });
    eventRepo.upsert({ tenantId: tenantB, paddleEventId: 'evt_117', eventType: 'payment.succeeded', status: 'dead_letter:x', payload: '{"b":2}' });
    const row = eventRepo.findByPaddleEventId('evt_117')!;
    expect(row.tenantId).toBe(tenantA);
    expect(row.status).toBe('processed');
    expect(row.payload).toBe('{"a":1}');
  });

  it('billing event upsert with no tenant does not strip attribution', () => {
    eventRepo.upsert({ tenantId: tenantA, paddleEventId: 'evt_118', eventType: 'payment.succeeded', status: 'dead_letter:tenant-unresolved', payload: '{}' });
    const row = eventRepo.upsert({ paddleEventId: 'evt_118', eventType: 'payment.succeeded', status: 'ignored', payload: '{}' });
    expect(row.tenantId).toBe(tenantA);
  });

  it('billing event upsert can attribute a previously unattributed event', () => {
    eventRepo.upsert({ paddleEventId: 'evt_119', eventType: 'payment.succeeded', status: 'dead_letter:tenant-unresolved', payload: '{}' });
    const row = eventRepo.upsert({ tenantId: tenantA, paddleEventId: 'evt_119', eventType: 'payment.succeeded', status: 'processed', payload: '{}' });
    expect(row.tenantId).toBe(tenantA);
    expect(row.status).toBe('processed');
  });
});
