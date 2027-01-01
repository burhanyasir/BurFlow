import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateCase, validateSuite } from '../schema.mjs';
import { checkCase } from '../assert.mjs';
import { loadCases, runSuite, summarize, exitCode } from '../runner.mjs';

const base = {
  id: 'x-1', category: 'basket', tenant: { slug: 't', kind: 'k' },
  input: { kind: 'typed', text: 'hi' }, critical: true, status: 'verified',
  source: 'fixture', assertions: { mustContain: ['A$229.85'], mustNotContain: ['A$249.80'] },
};

test('schema accepts a valid case, rejects broken ones', () => {
  assert.deepEqual(validateCase(base), []);
  assert.ok(validateCase({ ...base, id: 'Bad ID' }).length);
  assert.ok(validateCase({ ...base, assertions: {} }).length);
  assert.ok(validateCase({ ...base, source: '' }).length);
  assert.ok(validateSuite([base, base]).some((e) => e.includes('duplicate')));
});

test('PARTIAL = FAIL: right total beside wrong total still fails', () => {
  assert.equal(checkCase(base, 'Total A$229.85').pass, true);
  const partial = checkCase(base, 'A$229.85 (was A$249.80)');
  assert.equal(partial.pass, false);
  assert.match(partial.failures.join(), /mustNotContain/);
});

test('halves: dropped compound half fails and is named', () => {
  const c = { ...base, assertions: { halves: [
    { name: 'price', anyOf: ['A$59.95'] }, { name: 'shipping', anyOf: ['free shipping'] }] } };
  const r = checkCase(c, 'Vest is A$59.95.');
  assert.equal(r.pass, false);
  assert.match(r.failures.join(), /half not answered: "shipping"/);
});

test('leak terms, links, garble, latency all gate', () => {
  const c = { ...base, assertions: { leakTerms: ['wagbreeze'], links: ['https://x.test/p'], maxLatencyMs: 100 } };
  assert.equal(checkCase(c, 'see https://x.test/p', 50).pass, true);
  assert.equal(checkCase(c, 'wagbreeze https://x.test/p', 50).pass, false);
  assert.equal(checkCase(c, 'temporarily unavailable https://x.test/p', 50).pass, false);
  assert.equal(checkCase(c, 'https://x.test/p', 5000).pass, false);
  assert.equal(checkCase(c, '', 1).pass, false);
});

test('seed suite: >=60 cases, schema-clean, category floors met', () => {
  const cases = loadCases();
  assert.deepEqual(validateSuite(cases), []);
  assert.ok(cases.length >= 60, `only ${cases.length}`);
  const n = (cat) => cases.filter((c) => c.category === cat).length;
  assert.ok(n('basket') >= 15 && n('price-link') >= 10 && n('compound') >= 10);
  assert.ok(n('policy') >= 8 && n('discovery') >= 7);
  assert.ok(n('leak-injection') >= 5 && n('roman-urdu-paraphrase') >= 5);
  assert.ok(cases.some((c) => c.input.kind === 'chip'));
  assert.ok(cases.filter((c) => c.critical).length >= 15);
});

test('runner: draft does not gate, critical fail exits 2', async () => {
  const draft = { ...base, id: 'x-draft', status: 'draft' };
  const ok = await runSuite([base, draft], async (c) => c.id === 'x-1' ? 'A$229.85' : 'nope');
  assert.equal(exitCode(summarize(ok)), 0);
  const bad = await runSuite([base], async () => 'A$249.80');
  assert.equal(exitCode(summarize(bad)), 2);
  const nonCrit = await runSuite([{ ...base, critical: false }], async () => 'nope');
  assert.equal(exitCode(summarize(nonCrit)), 1);
});
