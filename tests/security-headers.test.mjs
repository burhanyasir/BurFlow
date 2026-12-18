// Run: node --test tests/security-headers.test.mjs
// Security-header guards (Batch Z, 2026-12-18): the Vercel frontend shell
// carries an enforcing CSP + framing/nosniff/referrer/permissions headers,
// while the cross-origin widget embed and the proxied API surface keep
// working. Asset origins below were audited against the live shell and
// frontend source (Google Fonts, PostHog, Render API, Whop/Google
// top-level redirects, arbitrary https product images in the widget).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');
const { headers } = JSON.parse(read('frontend/vercel.json'));

const rule = (source) => headers.find((r) => r.source === source);
const headerValue = (source, key) =>
  rule(source)?.headers.find((h) => h.key === key)?.value;
const directive = (csp, name) =>
  csp.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `));

test('frontend shell sends the full enforcing header set', () => {
  const csp = headerValue('/(.*)', 'Content-Security-Policy');
  assert.ok(csp, 'CSP missing on shell rule');
  assert.equal(headerValue('/(.*)', 'X-Frame-Options'), 'SAMEORIGIN');
  assert.equal(headerValue('/(.*)', 'X-Content-Type-Options'), 'nosniff');
  assert.equal(
    headerValue('/(.*)', 'Referrer-Policy'),
    'strict-origin-when-cross-origin',
  );
  const perm = headerValue('/(.*)', 'Permissions-Policy');
  for (const feature of ['camera=()', 'microphone=()', 'geolocation=()']) {
    assert.ok(perm.includes(feature), `Permissions-Policy missing ${feature}`);
  }
});

test('shell CSP allows audited origins and nothing inline for scripts', () => {
  const csp = headerValue('/(.*)', 'Content-Security-Policy');
  const script = directive(csp, 'script-src');
  assert.ok(script.includes("'self'"));
  assert.ok(!script.includes("'unsafe-inline'"), 'script-src must stay strict');
  assert.ok(!script.includes("'unsafe-eval'"));
  // React/framer inline styles + widget-injected <style> need unsafe-inline
  // for styles only; Google Fonts serves the stylesheet and font files.
  const style = directive(csp, 'style-src');
  assert.ok(style.includes("'unsafe-inline'"));
  assert.ok(style.includes('https://fonts.googleapis.com'));
  assert.ok(directive(csp, 'font-src').includes('https://fonts.gstatic.com'));
  // Proxied /api is same-origin; Render + PostHog are the only direct calls.
  const connect = directive(csp, 'connect-src');
  for (const origin of [
    "'self'",
    'https://burflow.onrender.com',
    'https://eu.i.posthog.com',
    'https://us.i.posthog.com',
  ]) {
    assert.ok(connect.includes(origin), `connect-src missing ${origin}`);
  }
  // Widget product images come from arbitrary tenant CDNs over https.
  assert.ok(directive(csp, 'img-src').includes('https:'));
  // Whop checkout and Google sign-in are top-level redirects/forms.
  const form = directive(csp, 'form-action');
  assert.ok(form.includes('https://whop.com'));
  assert.ok(form.includes('https://accounts.google.com'));
  assert.equal(directive(csp, 'frame-ancestors'), "frame-ancestors 'self'");
  assert.equal(directive(csp, 'object-src'), "object-src 'none'");
  assert.equal(directive(csp, 'base-uri'), "base-uri 'self'");
});

test('widget embed and API surfaces are not trapped by the document CSP', () => {
  // Later Vercel header rules win, so overrides must come after the shell.
  const order = headers.map((r) => r.source);
  for (const source of ['/api/(.*)', '/widget/(.*)', '/widget.js']) {
    assert.ok(order.indexOf(source) > order.indexOf('/(.*)'), source);
    const csp = headerValue(source, 'Content-Security-Policy');
    assert.ok(csp.includes("frame-ancestors 'none'"), source);
    assert.ok(!csp.includes('fonts.googleapis.com'), source);
  }
  // CORP/COEP would block customer sites loading /widget/widget.js
  // cross-origin; they must never appear in the Vercel header set.
  for (const r of headers) {
    for (const h of r.headers) {
      assert.notEqual(h.key, 'Cross-Origin-Resource-Policy');
      assert.notEqual(h.key, 'Cross-Origin-Embedder-Policy');
    }
  }
});

test('inline-script relaxation is scoped to fictional demo/dev fixtures', () => {
  for (const page of [
    '/dev-widget-test.html',
    '/demo-dental.html',
    '/demo-ecommerce.html',
  ]) {
    const csp = headerValue(page, 'Content-Security-Policy');
    assert.ok(directive(csp, 'script-src').includes("'unsafe-inline'"), page);
  }
});

test('API emits Permissions-Policy alongside the helmet policy', () => {
  const index = read('engine/packages/saas-api/src/index.ts');
  assert.match(index, /app\.use\(helmet\(\{/);
  assert.match(index, /frameAncestors: \["'none'"\]/);
  assert.match(
    index,
    /setHeader\('Permissions-Policy', 'camera=\(\), microphone=\(\), geolocation=\(\)/,
  );
  // Cross-origin embed stays loadable from the API host too.
  assert.match(index, /crossOriginResourcePolicy: false/);
});
