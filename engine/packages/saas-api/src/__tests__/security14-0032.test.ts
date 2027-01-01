import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import express from 'express';
import jwt from 'jsonwebtoken';
import { hashPassword } from '@conversation-engine/saas-core';
import { createOwnerAuthRoutes } from '../routes/owner-auth';
import { parsePreviewScanHtml } from '../routes/public';

// security14: owner-panel pre-hijack. Public signup accepts any email,
// including the configured OWNER_EMAIL, and creates the account
// unverified with an attacker-chosen password. Owner login accepted
// the account's own password without checking emailVerified, so a
// squatter who registered OWNER_EMAIL before the operator (fresh
// deploy, rotated OWNER_EMAIL, deleted owner account) minted a full
// panel:'owner' token with the password they just set. The env
// OWNER_PASSWORD path is the operator recovery credential and must
// keep working for an unverified account; the account-password path
// must require mailbox proof (emailVerified), matching the pre-hijack
// defences already on Google claim, password reset and invite accept.
const JWT_SECRET = 'security14-test-jwt-secret';
const OWNER_EMAIL = 'platform-owner-sec14@test.com';
const ACCOUNT_PASSWORD = 'squatter-chosen-password';
const ENV_OWNER_PASSWORD = 'env-owner-password';

let app: express.Express;
let ownerRow: any;
const savedEnv: Record<string, string | undefined> = {};

function request(method: string, path: string, body?: any) {
  return new Promise<{ status: number; body: any }>((resolve) => {
    const http = require('http');
    const server = app.listen(0, () => {
      const port = (server.address() as any).port;
      const r = http.request(
        { hostname: '127.0.0.1', port, path, method, headers: { 'Content-Type': 'application/json' } },
        (res: any) => {
          let data = '';
          res.on('data', (c: string) => (data += c));
          res.on('end', () => { server.close(); resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null }); });
        },
      );
      if (body) r.write(JSON.stringify(body));
      r.end();
    });
  });
}

beforeAll(() => {
  for (const k of ['OWNER_EMAIL', 'OWNER_PASSWORD']) savedEnv[k] = process.env[k];
  process.env.OWNER_EMAIL = OWNER_EMAIL;
  process.env.OWNER_PASSWORD = hashPassword(ENV_OWNER_PASSWORD);
  ownerRow = {
    id: 'owner-row-1',
    email: OWNER_EMAIL,
    name: 'Squatter',
    passwordHash: hashPassword(ACCOUNT_PASSWORD),
    emailVerified: false,
    tokenVersion: 0,
  };
  const userRepo: any = {
    findByEmail: (email: string) => (email.toLowerCase() === OWNER_EMAIL ? ownerRow : null),
    findById: (id: string) => (id === ownerRow.id ? ownerRow : null),
  };
  app = express();
  app.use(express.json());
  app.use('/api/owner/auth', createOwnerAuthRoutes(userRepo, {} as any, JWT_SECRET));
});

afterAll(() => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
});

describe('security14 owner-panel pre-hijack', () => {
  it('unverified OWNER_EMAIL account cannot mint panel token with its own password', async () => {
    ownerRow.emailVerified = false;
    const res = await request('POST', '/api/owner/auth/login', { email: OWNER_EMAIL, password: ACCOUNT_PASSWORD });
    expect(res.status).toBe(401);
    expect(res.body?.token).toBeUndefined();
  });

  it('control: verified account password still mints panel token', async () => {
    ownerRow.emailVerified = true;
    const res = await request('POST', '/api/owner/auth/login', { email: OWNER_EMAIL, password: ACCOUNT_PASSWORD });
    expect(res.status).toBe(200);
    const payload = jwt.verify(res.body.token, JWT_SECRET) as any;
    expect(payload.panel).toBe('owner');
    expect(payload.role).toBe('owner');
  });

  it('control: env OWNER_PASSWORD still works for unverified account (operator recovery)', async () => {
    ownerRow.emailVerified = false;
    const res = await request('POST', '/api/owner/auth/login', { email: OWNER_EMAIL, password: ENV_OWNER_PASSWORD });
    expect(res.status).toBe(200);
    expect(res.body?.token).toBeTruthy();
  });

  it('control: wrong password rejected for verified account', async () => {
    ownerRow.emailVerified = true;
    const res = await request('POST', '/api/owner/auth/login', { email: OWNER_EMAIL, password: 'not-the-password' });
    expect(res.status).toBe(401);
    expect(res.body?.token).toBeUndefined();
  });

  it('control: non-owner email rejected even with account password', async () => {
    ownerRow.emailVerified = true;
    const res = await request('POST', '/api/owner/auth/login', { email: 'someone-else@test.com', password: ACCOUNT_PASSWORD });
    // security-ops jan1: uniform 401, not 403 (owner-mailbox oracle).
    expect(res.status).toBe(401);
    expect(res.body?.token).toBeUndefined();
  });
});

// security14b: preview-scan quadratic regex DoS. The unauthenticated
// preview-scan fetches an attacker-chosen public URL (2MB body cap,
// 5/min/IP) and parsed it with global lazy regexes
// (`<p[^>]*>([\s\S]*?)</p>` etc.). Every unclosed open tag rescanned
// to end-of-input: 40KB of '<p' repeats took ~2.4s pre-fix, so a
// capped 2MB evil page blocked the event loop for minutes per request.
// Extraction is now linear indexOf scanning with result/text caps.
describe('security14 preview-scan HTML extraction', () => {
  const base = 'https://example.com/';

  it('unclosed-tag flood parses in linear time, not quadratic', () => {
    const evil = '<p'.repeat(500_000) + '<h1'.repeat(200_000) + '<a '.repeat(200_000);
    const started = Date.now();
    const parsed = parsePreviewScanHtml(evil, base);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(parsed.paragraphs).toEqual([]);
    expect(parsed.headings).toEqual([]);
  });

  it('many complete elements are capped, not unbounded', () => {
    const html = '<p>This is a reasonably long paragraph of text.</p>'.repeat(5000)
      + '<li>List item text here</li>'.repeat(5000);
    const started = Date.now();
    const parsed = parsePreviewScanHtml(html, base);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(parsed.paragraphs.length).toBeLessThanOrEqual(30);
    expect(parsed.lists.length).toBeLessThanOrEqual(30);
  });

  it('control: normal page extraction unchanged', () => {
    const html = `<html><head><title>Acme Pets</title>
      <meta name="description" content="Cooling gear for dogs">
      <script type="application/ld+json">{"@type":"Product","name":"Cooling Vest"}</script>
      </head><body>
      <h1>Summer Cooling for Dogs</h1><h2>Our Range</h2>
      <p>The cooling vest keeps your dog comfortable on hot summer walks.</p>
      <ul><li>Free shipping Australia wide</li></ul>
      <a href="/products">Products</a><a href="https://other.example/x">External</a>
      </body></html>`;
    const parsed = parsePreviewScanHtml(html, base);
    expect(parsed.title).toBe('Acme Pets');
    expect(parsed.description).toBe('Cooling gear for dogs');
    expect(parsed.headings).toContain('Summer Cooling for Dogs');
    expect(parsed.paragraphs[0]).toContain('cooling vest keeps');
    expect(parsed.lists[0]).toContain('Free shipping');
    expect(parsed.links).toContain('/products');
    expect(parsed.jsonLd).toContain('Cooling Vest');
  });

  it('control: og:title fallback and nested markup in headings', () => {
    const html = '<meta property="og:title" content="OG Title Here">'
      + '<h1>Best <span>Dog</span> Gear</h1>';
    const parsed = parsePreviewScanHtml(html, base);
    expect(parsed.title).toBe('OG Title Here');
    expect(parsed.headings).toContain('Best Dog Gear');
  });
});

// Same ReDoS class on the authenticated scanner surfaces (5MB body
// cap): cleanHtml STRIP_TAGS/comments/all-tags, structured-data
// JSON-LD, extractTitle and sitemap loc parsing were lazy-regex
// quadratic on unclosed-tag pages. security5 fixed the
// knowledge-pipeline parsers; these were the missed copies.
import { cleanHtml, extractJsonLdText, extractTitle } from '@conversation-engine/saas-core';

describe('security14 scanner HTML cleaning', () => {
  it('unclosed script/comment/tag flood cleans in linear time', () => {
    const evil = '<script'.repeat(200_000) + '<!--'.repeat(200_000) + '<'.repeat(500_000);
    const started = Date.now();
    const cleaned = cleanHtml(evil);
    expect(Date.now() - started).toBeLessThan(2000);
    expect(typeof cleaned).toBe('string');
  });

  it('unclosed JSON-LD script flood extracts in linear time', () => {
    const evil = '<script type="application/ld+json">'.repeat(50_000);
    const started = Date.now();
    expect(extractJsonLdText(evil)).toBe('');
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('deeply nested JSON-LD does not overflow the stack', () => {
    const deep = '{"child":'.repeat(5000)
      + '{"@type":"Product","name":"Deep Widget"}' + '}'.repeat(5000);
    const html = `<script type="application/ld+json">${deep}</script>`;
    expect(() => extractJsonLdText(html)).not.toThrow();
  });

  it('control: cleanHtml still strips script/nav/comments and keeps text', () => {
    const html = '<html><head><title>T</title><script>var x=1;</script></head>'
      + '<body><nav>Menu links</nav><!-- hidden --><p>Hello &amp; welcome</p></body></html>';
    const cleaned = cleanHtml(html);
    expect(cleaned).toContain('Hello & welcome');
    expect(cleaned).not.toContain('var x');
    expect(cleaned).not.toContain('Menu links');
    expect(cleaned).not.toContain('hidden');
  });

  it('control: JSON-LD product facts and title still extract', () => {
    const html = '<title>Acme Store</title>'
      + '<script type="application/ld+json">{"@type":"Product","name":"Cooling Vest",'
      + '"offers":{"@type":"Offer","price":"59.95","priceCurrency":"AUD"}}</script>';
    expect(extractTitle(html)).toBe('Acme Store');
    const facts = extractJsonLdText(html);
    expect(facts).toContain('Product: Cooling Vest');
    expect(facts).toContain('59.95');
  });
});
