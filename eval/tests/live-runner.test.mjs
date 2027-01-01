import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLiveResponder, isLiveTenant, originForTenant,
  resolveLimit, runSuite, summarize, DEFAULT_LIVE_LIMIT } from '../runner.mjs';

const mkCase = (id, slug, kind = 'commerce-pet') => ({
  id, category: 'basket', tenant: { slug, kind },
  input: { kind: 'typed', text: 'hi' }, critical: true, status: 'verified',
  source: 'fixture', assertions: { mustContain: ['A$229.85'] },
});
const jsonRes = (status, body) => ({ ok: status >= 200 && status < 300,
  status, json: async () => body });

test('live: token fetched per tenant, cached, sent as x-widget-token with Origin', async () => {
  const calls = [];
  let n = 0;
  const fetchImpl = async (url, opts = {}) => {
    calls.push({ url, opts });
    if (url.includes('/api/widget/public-token')) return jsonRes(200, { token: `tok-${++n}` });
    return jsonRes(200, { response: 'Total A$229.85' });
  };
  const respond = createLiveResponder({ base: 'https://api.test/', fetchImpl });
  await respond(mkCase('a', 'burhan-s-organization-9ee3ad'));
  await respond(mkCase('b', 'burhan-s-organization-9ee3ad'));
  await respond(mkCase('c', 'burflow-1e3aad', 'saas-homepage'));

  const tokenCalls = calls.filter((c) => c.url.includes('public-token'));
  assert.equal(tokenCalls.length, 2); // one per tenant, cached after
  assert.match(tokenCalls[0].url, /tenantId=burhan-s-organization-9ee3ad$/);
  assert.equal(tokenCalls[0].opts.headers.Origin, 'https://wagbreeze.store');
  assert.equal(tokenCalls[1].opts.headers.Origin, 'https://bur-flow.vercel.app');

  const chats = calls.filter((c) => c.url.endsWith('/api/chat'));
  assert.equal(chats.length, 3);
  assert.equal(chats[0].opts.headers['x-widget-token'], 'tok-1');
  assert.equal(chats[1].opts.headers['x-widget-token'], 'tok-1'); // cache hit
  assert.equal(chats[2].opts.headers['x-widget-token'], 'tok-2');
  assert.equal(chats[0].opts.headers.Origin, 'https://wagbreeze.store');
  assert.equal(chats[0].opts.headers['x-tenant-slug'], undefined);
  assert.equal(JSON.parse(chats[0].opts.body).message, 'hi');
});

test('live: 401 refreshes token once and retries once', async () => {
  let tokens = 0, chats = 0;
  const fetchImpl = async (url) => {
    if (url.includes('public-token')) return jsonRes(200, { token: `tok-${++tokens}` });
    chats++;
    return chats === 1 ? jsonRes(401, {}) : jsonRes(200, { response: 'ok' });
  };
  const respond = createLiveResponder({ base: 'https://api.test', fetchImpl });
  const out = await respond(mkCase('a', 'burflow-1e3aad'));
  assert.equal(out.response, 'ok');
  assert.equal(tokens, 2);
  assert.equal(chats, 2);
});

test('live: second 401 fails after exactly one refresh; token never in error', async () => {
  let tokens = 0, chats = 0;
  const fetchImpl = async (url) => {
    if (url.includes('public-token')) return jsonRes(200, { token: `secret-${++tokens}` });
    chats++;
    return jsonRes(401, {});
  };
  const respond = createLiveResponder({ base: 'https://api.test', fetchImpl });
  await assert.rejects(() => respond(mkCase('a', 'burflow-1e3aad')),
    (e) => e.message === 'HTTP 401' && !e.message.includes('secret'));
  assert.equal(tokens, 2);
  assert.equal(chats, 2);
});

test('live: token fetch failure is named, body/token never surfaced', async () => {
  const fetchImpl = async () => jsonRes(403, { token: 'should-not-leak' });
  const respond = createLiveResponder({ base: 'https://api.test', fetchImpl });
  await assert.rejects(() => respond(mkCase('a', 'some-tenant')),
    (e) => /widget token fetch failed for tenant some-tenant: HTTP 403/.test(e.message)
      && !e.message.includes('should-not-leak'));
});

test('live: preset token used first, 401 falls back to fetched token', async () => {
  let tokens = 0; const seen = [];
  const fetchImpl = async (url, opts = {}) => {
    if (url.includes('public-token')) return jsonRes(200, { token: `fresh-${++tokens}` });
    seen.push(opts.headers['x-widget-token']);
    return seen.length === 1 ? jsonRes(401, {}) : jsonRes(200, { response: 'ok' });
  };
  const respond = createLiveResponder({ base: 'https://api.test', fetchImpl,
    presetHeaders: { 'x-widget-token': 'preset' } });
  await respond(mkCase('a', 'burflow-1e3aad'));
  assert.deepEqual(seen, ['preset', 'fresh-1']);
});

test('quota: live default limit small, explicit wins, junk rejected', () => {
  assert.equal(resolveLimit(['--live'], true), DEFAULT_LIVE_LIMIT);
  assert.equal(DEFAULT_LIVE_LIMIT, 3);
  assert.equal(resolveLimit(['--live', '--limit', '10'], true), 10);
  assert.equal(resolveLimit(['--mock'], false), undefined);
  assert.equal(resolveLimit(['--limit', '0'], true), null);
  assert.equal(resolveLimit(['--limit', 'abc'], true), null);
});

test('live tenant eligibility + origin overrides', () => {
  assert.equal(isLiveTenant('burflow-1e3aad'), true);
  assert.equal(isLiveTenant('fixture-demo-dentist'), false);
  assert.equal(isLiveTenant('demo-dentist-SLUG-UNVERIFIED'), false);
  assert.equal(originForTenant('demo-x'), 'https://bur-flow.vercel.app');
  assert.equal(originForTenant('demo-x', { 'demo-x': 'https://x.test' }), 'https://x.test');
  assert.equal(originForTenant('demo-x', {}, 'https://fallback.test'), 'https://fallback.test');
  // known tenant beats fallback, explicit override beats known
  assert.equal(originForTenant('burhan-s-organization-9ee3ad', {}, 'https://f.test'),
    'https://wagbreeze.store');
});

test('summarize: per-tenant/per-vertical, unavailable/leak counts, latency median/max', async () => {
  const cases = [mkCase('a', 't1', 'commerce-pet'), mkCase('b', 't1', 'commerce-pet'),
    mkCase('c', 't2', 'clinic')];
  cases[1].assertions = { leakTerms: ['wagbreeze'] };
  const replies = { a: 'Total A$229.85', b: 'wagbreeze leak', c: 'temporarily unavailable' };
  const results = await runSuite(cases, async (c) => replies[c.id]);
  const s = summarize(results);
  assert.deepEqual(s.byTenant.t1, { pass: 1, fail: 1, draftFail: 0 });
  assert.deepEqual(s.byTenant.t2, { pass: 0, fail: 1, draftFail: 0 });
  assert.deepEqual(s.byKind.clinic, { pass: 0, fail: 1, draftFail: 0 });
  assert.equal(s.unavailable, 1);
  assert.equal(s.leaks, 1);
  assert.ok(s.latencyMaxMs >= s.latencyMedianMs && s.latencyMedianMs >= 0);
  assert.equal(s.gatedPass, 1); // PARTIAL = FAIL still
});
