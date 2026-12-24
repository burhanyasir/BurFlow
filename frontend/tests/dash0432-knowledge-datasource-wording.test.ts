// Run: node --test tests/dash0432-knowledge-datasource-wording.test.ts (from frontend/)
// Knowledge (Business info) and DataSources (Connect your records)
// hardcoded store wording for every kind: a clinic/SaaS owner read
// "answer customer questions", "customer-facing records (not orders,
// customers...)", a "products: id, name, price, stock" example and
// "live records like stock, orders or bookings" — and a store owner
// was offered "bookings". Known booking/SaaS gets visitor wording and
// its own records, known store gets no booking, unknown (no recorded
// signal on these pages) gets neutral visitor/records wording.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  knowledgeQuestionsPhrase,
  dataSourceRecordsPhrase,
  dataSourceAllowlistPlaceholder,
  dataSourceQuotedHint,
} from '../src/lib/business-kind-core.ts';

test('knowledge questions phrase is per-kind', () => {
  assert.equal(knowledgeQuestionsPhrase('store'), 'customer questions');
  assert.equal(knowledgeQuestionsPhrase('booking'), 'visitor questions');
  assert.equal(knowledgeQuestionsPhrase('saas'), 'visitor questions');
  assert.equal(knowledgeQuestionsPhrase('unknown'), 'visitor questions');
});

test('data-source live-records phrase carries no cross-kind signal', () => {
  assert.match(dataSourceRecordsPhrase('store'), /stock/);
  assert.doesNotMatch(dataSourceRecordsPhrase('store'), /booking/);
  assert.match(dataSourceRecordsPhrase('booking'), /booking/);
  assert.doesNotMatch(dataSourceRecordsPhrase('booking'), /stock|orders/);
  assert.doesNotMatch(dataSourceRecordsPhrase('saas'), /stock|orders|booking/);
  assert.doesNotMatch(dataSourceRecordsPhrase('unknown'), /stock|orders|booking/);
});

test('data-source allowlist example is per-kind', () => {
  assert.match(dataSourceAllowlistPlaceholder('store'), /^products:/);
  assert.match(dataSourceAllowlistPlaceholder('store'), /stock/);
  assert.match(dataSourceAllowlistPlaceholder('booking'), /^services:/);
  assert.doesNotMatch(dataSourceAllowlistPlaceholder('booking'), /stock|products/);
  assert.match(dataSourceAllowlistPlaceholder('saas'), /^plans:/);
  assert.doesNotMatch(dataSourceAllowlistPlaceholder('saas'), /stock|products/);
  assert.doesNotMatch(dataSourceAllowlistPlaceholder('unknown'), /stock|products|plans|services/);
});

test('data-source quoted-records hint is per-kind', () => {
  assert.match(dataSourceQuotedHint('store'), /customer-facing/);
  assert.match(dataSourceQuotedHint('store'), /stock/);
  for (const kind of ['booking', 'saas', 'unknown'] as const) {
    assert.doesNotMatch(dataSourceQuotedHint(kind), /customer|stock|orders/, kind);
    assert.match(dataSourceQuotedHint(kind), /visitor-facing/, kind);
  }
  assert.doesNotMatch(dataSourceQuotedHint('store'), /booking/);
});
