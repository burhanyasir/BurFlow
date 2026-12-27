import { describe, it, expect } from 'vitest';
import { assertPublicUrl, SsrfBlockedError } from '../parsers/ssrf';

// Ops hunt 0953 mirror: this package's ssrf.ts mirrors saas-core's
// guard; the DNS bound must land in both or the knowledge-worker
// crawl keeps the unbounded-resolver wedge.

describe('ops 0953 DNS bound (knowledge-pipeline mirror)', () => {
  it('hung resolver fails closed', async () => {
    const started = Date.now();
    await expect(Promise.race([
      assertPublicUrl('https://slow-dns.test/', {
        lookupImpl: (() => new Promise<never>(() => { /* wedged */ })) as any,
        dnsTimeoutMs: 50,
      } as any),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error('did not settle')), 2000)),
    ])).rejects.toBeInstanceOf(SsrfBlockedError);
    expect(Date.now() - started).toBeLessThan(1500);
  });

  it('within-budget public resolution still passes', async () => {
    const url = await assertPublicUrl('https://example.com/page', {
      lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
      dnsTimeoutMs: 2000,
    } as any);
    expect(url.hostname).toBe('example.com');
  });
});
