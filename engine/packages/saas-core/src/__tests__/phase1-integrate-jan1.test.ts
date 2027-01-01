/**
 * Phase 1 integration (2027-01-01) — slices A+B+C on one branch.
 * Pins: one canonical confidence table / record-kind vocabulary
 * (no duplicated definitions), extractor -> store bridge writes
 * plan/policy/booking records the regrouping reader returns,
 * flag off (default) is a strict no-op, shadow writes, invalid /
 * colliding records are counted skips never silent winners.
 * Fixture data only.
 */
import { describe, expect, it } from 'vitest';
import { createRequire } from 'module';
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite');
import type { SqlDatabase } from '../db/types';
import {
  CONFIDENCE,
  QUOTE_CONFIDENCE_FLOOR as EXTRACT_FLOOR,
  canGroundClaim as extractCanGround,
  extractTypedRecords,
} from '../catalogue/typed-extractors';
import {
  QUOTE_CONFIDENCE_FLOOR,
  RECORD_KINDS,
  SOURCE_SHAPE_CONFIDENCE,
  canGroundClaim,
} from '../catalogue/typed-records';
import { RECORD_KINDS as CORE_RECORD_KINDS } from '@conversation-engine/core-types';
import { getTypedRecords } from '../catalogue/typed-store';
import {
  syncTypedRecordsFromTexts,
  writeExtractedTypedRecords,
} from '../catalogue/typed-extract-store';
import { resolveTypedPlanMode } from '../catalogue/typed-plan-mode';

function memoryDb(): SqlDatabase {
  const raw = new DatabaseSync(':memory:');
  return {
    dialect: 'sqlite',
    prepare: (sql: string) => {
      const stmt = raw.prepare(sql);
      return {
        get: (...p: unknown[]) => stmt.get(...(p as any[])),
        all: (...p: unknown[]) => stmt.all(...(p as any[])),
        run: (...p: unknown[]) => {
          const r = stmt.run(...(p as any[]));
          return { changes: Number(r.changes), lastInsertRowid: r.lastInsertRowid };
        },
      };
    },
    exec: (sql: string) => raw.exec(sql),
    transaction: (fn: () => void) => () => {
      raw.exec('BEGIN');
      try { fn(); raw.exec('COMMIT'); }
      catch (err) { raw.exec('ROLLBACK'); throw err; }
    },
  } as unknown as SqlDatabase;
}

const TENANT = 'fixture-tenant-integrate';
const PRICING = [
  'Plan: Starter',
  'Monthly price: USD 29',
  'Annual price: USD 290/year (billed annually)',
  'Trial: 14 days',
  '',
  'Shipping policy: Free shipping Australia-wide.',
  '',
  'Booking: Book a demo',
  'Fields: name, contact, date, time',
].join('\n');
const OPTS = {
  tenantId: TENANT,
  currencyHint: 'USD',
  sourceUrl: 'https://fixture.example/pricing',
  observedAt: '2027-01-01T00:00:00.000Z',
  referenceDate: new Date('2027-01-01T00:00:00.000Z'),
};

describe('canonical vocabulary (A/B/C dedupe)', () => {
  it('one confidence table: extractor CONFIDENCE derives from slice A', () => {
    expect(CONFIDENCE.ownerEntry).toBe(SOURCE_SHAPE_CONFIDENCE['owner-entry']);
    expect(CONFIDENCE.feedOrJsonLd)
      .toBe(SOURCE_SHAPE_CONFIDENCE['feed-or-jsonld-offer']);
    expect(CONFIDENCE.labelledExplicitCurrency)
      .toBe(SOURCE_SHAPE_CONFIDENCE['labelled-record']);
    expect(CONFIDENCE.labelledCurrencyHint)
      .toBe(SOURCE_SHAPE_CONFIDENCE['labelled-record-tenant-currency']);
    expect(CONFIDENCE.policyProse).toBe(SOURCE_SHAPE_CONFIDENCE['policy-prose']);
    expect(CONFIDENCE.descriptionOnlyPrice)
      .toBe(SOURCE_SHAPE_CONFIDENCE['description-only-price']);
    expect(EXTRACT_FLOOR).toBe(QUOTE_CONFIDENCE_FLOOR);
    expect(extractCanGround).toBe(canGroundClaim);
  });

  it('one record-kind vocabulary: slice A re-exports core-types (slice C)', () => {
    expect(RECORD_KINDS).toBe(CORE_RECORD_KINDS);
    expect([...RECORD_KINDS]).toEqual(
      ['product', 'service', 'plan', 'policy', 'booking-option']);
  });
});

describe('extractor -> store bridge', () => {
  it('extracted plan/policy/booking round-trip through the store', () => {
    const db = memoryDb();
    const result = extractTypedRecords(PRICING, OPTS);
    const write = writeExtractedTypedRecords(db, TENANT, result);
    expect(write.skipped).toEqual([]);
    expect(write.records).toBe(
      result.plans.length + result.policies.length
      + result.bookingOptions.length);
    expect(write.records).toBeGreaterThanOrEqual(3);

    const stored = getTypedRecords(db, TENANT);
    const plan = stored.find((r) => r.kind === 'plan');
    expect(plan?.kind).toBe('plan');
    if (plan?.kind === 'plan') {
      expect(plan.planId).toBe('starter');
      expect(plan.options.map((o) => [o.period, o.priceCents, o.currency]))
        .toEqual(expect.arrayContaining([
          ['monthly', 2900, 'USD'], ['annual', 29000, 'USD'],
        ]));
      expect(plan.trialDays).toBe(14);
      expect(plan.confidence).toBe(CONFIDENCE.labelledExplicitCurrency);
      expect(canGroundClaim(plan)).toBe(true);
    }
    const policy = stored.find((r) => r.kind === 'policy');
    if (policy?.kind === 'policy') {
      expect(policy.topic).toBe('shipping');
      expect(policy.freeShipping).toBe(true);
    } else {
      throw new Error('shipping policy record missing after round-trip');
    }
    const booking = stored.find((r) => r.kind === 'booking-option');
    if (booking?.kind === 'booking-option') {
      expect(booking.bookingKind).toBe('demo');
      expect(booking.confirmation).toBe('request-only');
      expect(booking.fields.length).toBeGreaterThan(0);
    } else {
      throw new Error('booking-option record missing after round-trip');
    }
  });

  it('conflicting ladders reach the store as conflict, never a winner', () => {
    const db = memoryDb();
    const text = [
      'Plan: Starter', 'Monthly price: USD 29', '',
      'Plan: Starter', 'Monthly price: USD 39',
    ].join('\n');
    const write = writeExtractedTypedRecords(
      db, TENANT, extractTypedRecords(text, OPTS));
    expect(write.conflicts.length).toBeGreaterThan(0);
    const plan = getTypedRecords(db, TENANT).find((r) => r.kind === 'plan');
    expect(plan?.status).toBe('conflict');
  });

  it('same-topic policies with differing payloads: counted skip, no silent overwrite', () => {
    const db = memoryDb();
    const text = [
      'Shipping policy: Free shipping Australia-wide.',
      '',
      'Delivery policy: Free shipping worldwide.',
    ].join('\n');
    const extracted = extractTypedRecords(text, OPTS);
    const write = writeExtractedTypedRecords(db, TENANT, extracted);
    const stored = getTypedRecords(db, TENANT)
      .filter((r) => r.kind === 'policy');
    // Either both survive as distinct/conflicting rows, or one is a
    // counted skip — never one silently replacing the other.
    expect(stored.length + write.skipped.length)
      .toBe(extracted.policies.length);
    if (write.skipped.length) {
      expect(write.skipped[0].reason).toMatch(/collision|invalid|tenant/);
    }
  });
});

describe('flag discipline / rollback', () => {
  it('default mode is off and sync is a strict no-op', () => {
    expect(resolveTypedPlanMode({ env: {} })).toBe('off');
    expect(resolveTypedPlanMode({ env: { BURFLOW_TYPED_PLAN_MODE: 'bogus' } }))
      .toBe('off');
    const db = memoryDb();
    const r = syncTypedRecordsFromTexts(db, TENANT,
      [{ text: PRICING, sourceUrl: OPTS.sourceUrl }],
      { currencyHint: 'USD', mode: 'off' });
    expect(r.mode).toBe('off');
    expect(r.written).toBe(0);
    expect(r.extracted).toBe(0);
    expect(getTypedRecords(db, TENANT)).toEqual([]);
  });

  it('shadow writes records; flipping back off writes nothing more', () => {
    const db = memoryDb();
    const shadow = syncTypedRecordsFromTexts(db, TENANT,
      [{ text: PRICING, sourceUrl: OPTS.sourceUrl }],
      { currencyHint: 'USD', mode: 'shadow' });
    expect(shadow.mode).toBe('shadow');
    expect(shadow.written).toBeGreaterThan(0);
    const before = getTypedRecords(db, TENANT).length;
    expect(before).toBeGreaterThan(0);
    const off = syncTypedRecordsFromTexts(db, TENANT,
      [{ text: 'Plan: Pro\nMonthly price: USD 49' }],
      { currencyHint: 'USD', mode: 'off' });
    expect(off.written).toBe(0);
    expect(getTypedRecords(db, TENANT)).toHaveLength(before);
  });

  it('empty extraction in shadow writes nothing (no stale-marking)', () => {
    const db = memoryDb();
    syncTypedRecordsFromTexts(db, TENANT,
      [{ text: PRICING, sourceUrl: OPTS.sourceUrl }],
      { currencyHint: 'USD', mode: 'shadow' });
    const before = getTypedRecords(db, TENANT);
    const r = syncTypedRecordsFromTexts(db, TENANT,
      [{ text: 'Welcome to our site. We love what we do.' }],
      { currencyHint: 'USD', mode: 'shadow' });
    expect(r.written).toBe(0);
    expect(r.staleMarked).toBe(0);
    expect(getTypedRecords(db, TENANT)).toHaveLength(before.length);
  });
});
