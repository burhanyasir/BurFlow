import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import Database from 'better-sqlite3';
import { join } from 'path';
import { existsSync, rmSync } from 'fs';
import { createDatabase } from '../db/database';
import { LeadRepository } from '../db/repositories';

/**
 * Tenant P1 regression (hunt 2026-12-20 06:53, fix 07:53):
 * LeadRepository.upsertBySession used to fall back to
 * findByEmail(tenantId, email), so an unauthenticated widget handoff /
 * chat booking / lead capture carrying a victim's email overwrote the
 * victim lead's sessionId, conversationId, phone, name, company,
 * qualification and metadata.booking. Email typed into a public form
 * is unverified and must never act as identity.
 */
describe('lead email-merge hijack (tenant P1)', () => {
  const TEST_DB = join(__dirname, '__lead_email_hijack_0753_test__.db');
  let db: Database.Database;
  let repo: LeadRepository;
  const tenantId = 'tenant-hijack';

  beforeAll(() => {
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
    db = createDatabase(TEST_DB);
    repo = new LeadRepository(db);
    const now = new Date().toISOString();
    db.prepare(
      "INSERT INTO users (id, email, password_hash, name, email_verified, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)",
    ).run('u-hijack', 'owner@hijack.test', 'hash', 'Owner', now, now);
    db.prepare(
      "INSERT INTO tenants (id, name, slug, owner_id, plan, subscription_status, settings, created_at, updated_at) VALUES (?, ?, ?, ?, 'free', 'active', '{}', ?, ?)",
    ).run(tenantId, 'Hijack Co', 'slug-hijack', 'u-hijack', now, now);
  });

  afterAll(() => {
    try { db.close(); } catch { /* already closed */ }
    if (existsSync(TEST_DB)) rmSync(TEST_DB);
  });

  it('attacker session with victim email cannot overwrite the victim lead/booking', () => {
    const victim = repo.upsertBySession({
      tenantId, sessionId: 'victim-session', conversationId: 'victim-conv',
      email: 'Victim@Example.com', phone: '+61 400 000 001', name: 'Victim',
      company: 'Victim Co', qualificationStatus: 'sales_qualified',
      leadScore: 90, buyingIntent: 'high', source: 'chat',
      metadata: {
        booking: { id: 'bk-victim', status: 'requested', contact: 'victim@example.com' },
        bookingRequests: [{ id: 'bk-victim', status: 'requested' }],
        crm: { stage: 'qualified' },
      },
    });
    expect(victim.isNew).toBe(true);

    // The hunt's deterministic path: handoff-shaped submission with a
    // fresh attacker session, the victim's email, attacker contact.
    const attacker = repo.upsertBySession({
      tenantId, sessionId: 'attacker-session', conversationId: 'attacker-conv',
      email: 'victim@example.com', phone: '+61 400 999 999', name: 'Attacker',
      company: 'Attacker Co', qualificationStatus: 'sales_qualified',
      leadScore: 80, buyingIntent: 'high', source: 'chat',
      metadata: {
        handoff: true, message: 'call me instead',
        booking: { id: 'bk-attacker', status: 'requested', contact: '+61 400 999 999' },
      },
    });

    // Separate lead, flagged for staff review — not a merge.
    expect(attacker.isNew).toBe(true);
    expect(attacker.lead.id).not.toBe(victim.lead.id);
    expect(attacker.lead.sessionId).toBe('attacker-session');
    expect((attacker.lead.metadata as any).unverifiedEmailMatch).toBe(true);
    expect((attacker.lead.metadata as any).possibleDuplicateOfLeadId).toBe(victim.lead.id);
    // Nothing of the victim's leaked into the attacker's lead.
    expect((attacker.lead.metadata as any).crm).toBeUndefined();
    expect((attacker.lead.metadata as any).bookingRequests).toBeUndefined();

    // Victim lead byte-for-byte the same identity/contact/booking.
    const after = repo.findById(victim.lead.id)!;
    expect(after.sessionId).toBe('victim-session');
    expect(after.conversationId).toBe('victim-conv');
    expect(after.email).toBe('victim@example.com');
    expect(after.phone).toBe('+61 400 000 001');
    expect(after.name).toBe('Victim');
    expect(after.company).toBe('Victim Co');
    expect(after.leadScore).toBe(90);
    expect((after.metadata as any).booking.id).toBe('bk-victim');
    expect((after.metadata as any).bookingRequests).toEqual([{ id: 'bk-victim', status: 'requested' }]);
    expect((after.metadata as any).handoff).toBeUndefined();
    // Session lookup still resolves the victim, not the attacker.
    expect(repo.findBySession(tenantId, 'victim-session')?.id).toBe(victim.lead.id);
  });

  it('legit same-session flow still updates its own lead in place', () => {
    const first = repo.upsertBySession({
      tenantId, sessionId: 'legit-session', email: 'legit@example.com',
      name: 'Legit', qualificationStatus: 'unqualified', leadScore: 20,
      buyingIntent: 'low', source: 'chat',
      metadata: { bookingRequests: [{ id: 'bk-legit-1', status: 'requested' }] },
    });
    const second = repo.upsertBySession({
      tenantId, sessionId: 'legit-session', conversationId: 'legit-conv',
      phone: '+61 400 111 222', qualificationStatus: 'sales_qualified',
      leadScore: 85, buyingIntent: 'high', source: 'chat',
      metadata: { booking: { id: 'bk-legit-1', status: 'requested' } },
    });
    expect(second.isNew).toBe(false);
    expect(second.lead.id).toBe(first.lead.id);
    expect(second.lead.email).toBe('legit@example.com');
    expect(second.lead.phone).toBe('+61 400 111 222');
    expect(second.lead.name).toBe('Legit');
    expect(second.lead.leadScore).toBe(85);
    // Append-only booking history survives a same-session metadata merge.
    expect((second.lead.metadata as any).bookingRequests).toEqual([{ id: 'bk-legit-1', status: 'requested' }]);
    expect((second.lead.metadata as any).unverifiedEmailMatch).toBeUndefined();
  });

  it('returning visitor in a new session gets a flagged separate lead, original intact', () => {
    const again = repo.upsertBySession({
      tenantId, sessionId: 'legit-session-2', email: 'LEGIT@example.com',
      name: 'Legit', phone: '+61 400 111 222',
      qualificationStatus: 'sales_qualified', leadScore: 85,
      buyingIntent: 'high', source: 'chat', metadata: { handoff: true },
    });
    expect(again.isNew).toBe(true);
    expect((again.lead.metadata as any).unverifiedEmailMatch).toBe(true);
    expect(repo.findBySession(tenantId, 'legit-session')?.phone).toBe('+61 400 111 222');
  });

  it('provenance flags cannot be forged or cleared via incoming metadata', () => {
    const forged = repo.upsertBySession({
      tenantId, sessionId: 'forge-session', email: 'fresh@example.com',
      qualificationStatus: 'unqualified', leadScore: 10, buyingIntent: 'low',
      source: 'chat',
      metadata: { unverifiedEmailMatch: true, possibleDuplicateOfLeadId: 'someone-else' },
    });
    expect((forged.lead.metadata as any).unverifiedEmailMatch).toBeUndefined();
    expect((forged.lead.metadata as any).possibleDuplicateOfLeadId).toBeUndefined();

    // A flagged lead keeps its flag across same-session updates even if
    // the incoming blob tries to clear it.
    const flagged = repo.findBySession(tenantId, 'attacker-session')!;
    const updated = repo.upsertBySession({
      tenantId, sessionId: 'attacker-session',
      qualificationStatus: 'sales_qualified', leadScore: 80,
      buyingIntent: 'high', source: 'chat',
      metadata: { unverifiedEmailMatch: false, possibleDuplicateOfLeadId: null },
    });
    expect(updated.lead.id).toBe(flagged.id);
    expect((updated.lead.metadata as any).unverifiedEmailMatch).toBe(true);
    expect((updated.lead.metadata as any).possibleDuplicateOfLeadId)
      .toBe((flagged.metadata as any).possibleDuplicateOfLeadId);
  });
});
