import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildSnapshot, validateSnapshot, hardShapeCoverage, ALLOWLIST,
} from '../snapshot/exporter.mjs';
import { loadCases, runSuite, summarize, exitCode } from '../runner.mjs';
import respond from '../fixtures/responder.mjs';

// Phase 1 slice C: KB snapshot fixtures (spec §6) + capability eval
// gate. Fixtures are prod-shaped (hard shapes present), stamped, and
// carry no secrets/PII; the capability suite passes critical-zero
// through the deterministic fixture responder, PARTIAL = FAIL.

const here = dirname(fileURLToPath(import.meta.url));
const snapDir = join(here, '..', 'fixtures', 'snapshots');
const snapshots = readdirSync(snapDir)
  .filter((f) => f.endsWith('.json')).sort()
  .map((f) => JSON.parse(readFileSync(join(snapDir, f), 'utf8')));

const EXPECTED = {
  'fixture-homepage': 'saas',
  'fixture-commerce': 'pet',
  'fixture-demo-fashion': 'ecommerce',
  'fixture-demo-electronics': 'ecommerce',
  'fixture-demo-furniture': 'home',
  'fixture-demo-dentist': 'clinic',
  'fixture-demo-consultant': 'services',
  'fixture-demo-restaurant': 'restaurant',
};

test('snapshot set: homepage + commerce + 6 demos, all valid + stamped', () => {
  assert.deepEqual(snapshots.map((s) => s.fixtureId).sort(),
    Object.keys(EXPECTED).sort());
  for (const s of snapshots) {
    assert.deepEqual(validateSnapshot(s), [], s.fixtureId);
    assert.equal(s.sourceDeployCommit, 'ea64325d', s.fixtureId);
    assert.equal(s.capability.config.vertical, EXPECTED[s.fixtureId], s.fixtureId);
    assert.ok(s.counts.kb_chunks >= 2, s.fixtureId);
    for (const table of Object.keys(s.tables)) {
      assert.ok(table in ALLOWLIST, `${s.fixtureId} table ${table}`);
    }
  }
});

test('hard shapes: full §6.3 coverage across the set', () => {
  const { covered, missing } = hardShapeCoverage(snapshots);
  assert.deepEqual(missing, []);
  assert.ok(covered.length >= 8);
  // Conflict rows actually present where the shape is claimed.
  const commerce = snapshots.find((s) => s.fixtureId === 'fixture-commerce');
  assert.ok(commerce.tables.tenant_catalogue.some((r) => r.status === 'conflict'));
  const fashion = snapshots.find((s) => s.fixtureId === 'fixture-demo-fashion');
  assert.ok(fashion.tables.tenant_catalogue.some((r) => r.status === 'conflict'));
});

test('no secrets/PII/real identifiers in any snapshot', () => {
  // exportReport names dropped tables/columns (schema names only,
  // no values) — the leak check runs over the fixture data itself.
  const blob = JSON.stringify(snapshots.map(({ exportReport, ...rest }) => rest));
  for (const bad of ['sk-', 'password', 'owner@', 'lead@', 'real.example',
    'burhan-s-organization', 'wagbreeze', 'burflow-1e3aad', 'stripe']) {
    assert.ok(!blob.toLowerCase().includes(bad), `leaked: ${bad}`);
  }
});

test('exporter is allowlist-only: planted secrets/PII/tables dropped', () => {
  const dump = {
    tenant: {
      id: 't1', slug: 'real-slug', name: 'Real Name', domain: 'real.example',
      owner_email: 'owner@real.example', business_type: 'dentist',
      settings: JSON.stringify({ apiKey: 'sk-planted-12345678' }),
    },
    tables: {
      users: [{ id: 'u1', password_hash: 'hash' }],
      leads: [{ name: 'Person', email: 'p@real.example' }],
      kb_chunks: [{
        id: 'c1', document_id: 'd1', knowledge_base_id: 'k1', tenant_id: 't1',
        content: 'Call +61 400 111 222 or mail a@real.example. api_key=sk-planted-12345678 Real Name',
        embedding: 'blob',
        metadata: { title: 'Real Name page', token: 'sk-planted-12345678' },
      }],
      tenant_catalogue: [],
    },
    capability: {
      version: 1,
      config: { vertical: 'clinic', tools: { booking: ['appointment'] } },
    },
  };
  const snap = buildSnapshot(dump, {
    fixtureId: 'fixture-test', sourceDeployCommit: 'ea64325d', exportedAt: '2027-01-01',
  });
  const blob = JSON.stringify(snap);
  for (const bad of ['sk-planted', 'owner@', 'p@real.example', 'a@real.example',
    'real-slug', 'Real Name', 'password_hash', '+61 400']) {
    assert.ok(!blob.includes(bad), `leaked: ${bad}`);
  }
  assert.deepEqual(snap.exportReport.droppedTables, ['leads', 'users']);
  assert.ok(snap.exportReport.droppedColumns.includes('owner_email'));
  assert.ok(snap.exportReport.redactions >= 3);
  assert.deepEqual(validateSnapshot(snap), []);
  // Deterministic: same dump + stamps, identical hash.
  const again = buildSnapshot(dump, {
    fixtureId: 'fixture-test', sourceDeployCommit: 'ea64325d', exportedAt: '2027-01-01',
  });
  assert.equal(again.contentHash, snap.contentHash);
});

test('capability eval gate: 20/20, critical-zero, exit 0', async () => {
  const cases = loadCases().filter((c) => c.category === 'capability');
  assert.equal(cases.length, 20);
  assert.ok(cases.filter((c) => c.critical).length >= 14);
  assert.ok(cases.some((c) => c.input.kind === 'chip'));
  const results = await runSuite(cases, respond);
  const summary = summarize(results);
  assert.equal(summary.gatedPass, 20,
    JSON.stringify(results.filter((r) => !r.pass), null, 2));
  assert.deepEqual(summary.criticalFails, []);
  assert.equal(exitCode(summary), 0);
});
