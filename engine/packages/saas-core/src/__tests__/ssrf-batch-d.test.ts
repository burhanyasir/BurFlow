import { describe, it, expect, afterAll } from 'vitest';
import * as http from 'http';
import * as zlib from 'zlib';
import { assertPublicUrl, isPrivateIpAddress, SsrfBlockedError } from '../services/ssrf-guard';
import { fetchPublicUrl } from '../services/safe-fetch';

/**
 * Batch D (deep audit P0 #5): weak crawler regex guard, DNS rebinding
 * TOCTOU, no port restriction, slow-drip body hang.
 * The same vectors run against the knowledge-pipeline mirror in
 * packages/knowledge-pipeline/src/__tests__/ssrf.test.ts.
 */

const BLOCKED = [
  // IPv4 reserved/private beyond the classic RFC1918 set
  '192.88.99.1', '192.31.196.1', '198.18.0.1', '198.51.100.1',
  '203.0.113.1', '240.0.0.1', '255.255.255.255', '100.100.0.1',
  // IPv6 forms the old regex guard missed
  '::', '::1', 'fe80::1', 'fe90::1', 'febf::1', 'fec0::1', 'ff02::1',
  'fd00::1', 'fc00::1', '2001:db8::1', '2001::1', '2001:2::1',
  '2001:20::1', '100::1', '5f00::1',
  // NAT64 embeds an IPv4 the translator can reach
  '64:ff9b::a9fe:a9fe', '64:ff9b::169.254.169.254', '64:ff9b:1::a9fe:a9fe',
  // IPv4-mapped / compatible / translated, dotted and hex
  '::ffff:127.0.0.1', '::ffff:7f00:1', '::7f00:1', '::ffff:0:7f00:1',
  '::ffff:a9fe:a9fe',
  // 6to4 with a private embedded IPv4
  '2002:7f00:1::1', '2002:a9fe:a9fe::1',
];
const PUBLIC = [
  '8.8.8.8', '93.184.216.34', '2606:4700:4700::1111',
  '2001:4860:4860::8888', '2002:0808:0808::1', '::ffff:808:808',
];

describe('SSRF IP classification (batch D vectors)', () => {
  it('blocks private/reserved/embedded-private addresses', () => {
    for (const ip of BLOCKED) expect(isPrivateIpAddress(ip), ip).toBe(true);
  });
  it('allows genuinely public addresses', () => {
    for (const ip of PUBLIC) expect(isPrivateIpAddress(ip), ip).toBe(false);
  });
  it('blocks bracketed IPv6 literals and NAT64 in URLs', async () => {
    await expect(assertPublicUrl('http://[64:ff9b::a9fe:a9fe]/latest/meta-data'))
      .rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(assertPublicUrl('http://[::ffff:7f00:1]/admin'))
      .rejects.toBeInstanceOf(SsrfBlockedError);
    await expect(assertPublicUrl('http://[fe90::1]/'))
      .rejects.toBeInstanceOf(SsrfBlockedError);
  });
  it('blocks DNS answers that are NAT64 / mapped-private', async () => {
    for (const address of ['64:ff9b::a9fe:a9fe', '::ffff:7f00:1', 'fe90::1']) {
      await expect(assertPublicUrl('https://sneaky.example.com/', {
        lookupImpl: async () => [{ address, family: 6 }],
      })).rejects.toThrow(/private/);
    }
  });
});

describe('SSRF port restriction', () => {
  const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
  it('blocks non-standard ports (service probing)', async () => {
    for (const url of [
      'https://example.com:2379/v2/keys', 'https://example.com:6379/',
      'http://example.com:8080/admin', 'https://example.com:80/',
      'http://example.com:443/', 'https://93.184.216.34:9200/',
    ]) {
      await expect(assertPublicUrl(url, { lookupImpl: publicLookup }), url)
        .rejects.toThrow(/port/);
    }
  });
  it('allows the scheme standard port, explicit or implicit', async () => {
    await expect(assertPublicUrl('https://example.com:443/hook', { lookupImpl: publicLookup }))
      .resolves.toBeInstanceOf(URL);
    await expect(assertPublicUrl('http://example.com:80/page', { lookupImpl: publicLookup }))
      .resolves.toBeInstanceOf(URL);
  });
  it('operator escape hatch allows non-standard ports', async () => {
    await expect(assertPublicUrl('https://example.com:5678/hook', {
      lookupImpl: publicLookup, allowedPorts: 'any',
    })).resolves.toBeInstanceOf(URL);
  });
});

describe('fetchPublicUrl pinning (DNS rebinding)', () => {
  let server: http.Server;
  let port = 0;
  const seenHosts: string[] = [];

  afterAll(async () => { await new Promise((r) => server?.close(r)); });

  it('connects to the validated address, not a re-resolved one', async () => {
    server = http.createServer((req, res) => {
      seenHosts.push(String(req.headers.host || ''));
      if (req.url === '/gzip') {
        res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
        res.end(zlib.gzipSync('<html>gzipped</html>'));
        return;
      }
      if (req.url === '/redirect') {
        res.writeHead(302, { location: 'http://169.254.169.254/latest/meta-data/' });
        res.end();
        return;
      }
      if (req.url === '/drip') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.write('<html>partial');
        return; // never ends: slow-drip
      }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<html>pinned</html>');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    port = (server.address() as any).port;

    // 'pinned.example' does not resolve in public DNS; the only way
    // this connects is via the validated address set (the pin). A
    // check-then-fetch implementation would re-resolve and fail — or,
    // with a rebinding resolver, connect somewhere else entirely.
    const lookupImpl = async () => [{ address: '127.0.0.1', family: 4 }];
    const res = await fetchPublicUrl(`http://pinned.example:${port}/`, {}, {
      allowPrivateHosts: true, lookupImpl,
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('pinned');
    expect(seenHosts[0]).toBe(`pinned.example:${port}`);

    const gz = await fetchPublicUrl(`http://pinned.example:${port}/gzip`, {}, {
      allowPrivateHosts: true, lookupImpl,
    });
    expect(await gz.text()).toContain('gzipped');

    // Redirects are never followed automatically.
    const redir = await fetchPublicUrl(`http://pinned.example:${port}/redirect`, {}, {
      allowPrivateHosts: true, lookupImpl,
    });
    expect(redir.status).toBe(302);
    await redir.body?.cancel();
  });

  it('aborting the signal kills a slow-drip body', async () => {
    const lookupImpl = async () => [{ address: '127.0.0.1', family: 4 }];
    const started = Date.now();
    const res = await fetchPublicUrl(`http://pinned.example:${port}/drip`, {
      signal: AbortSignal.timeout(300),
    }, { allowPrivateHosts: true, lookupImpl });
    await expect(res.text()).rejects.toThrow();
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('refuses automatic redirect following', async () => {
    await expect(fetchPublicUrl('https://example.com/', { redirect: 'follow' }))
      .rejects.toThrow(/manual/);
  });
});
