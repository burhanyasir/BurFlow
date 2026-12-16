import { describe, it, expect, vi } from 'vitest';
import { postWebhookJson } from '../services/safe-webhook';
import { readBodyCapped, PREVIEW_SCAN_MAX_BYTES } from '../routes/public';

const publicLookup = async () => [{ address: '93.184.216.34', family: 4 }];
const privateLookup = async () => [{ address: '10.0.0.5', family: 4 }];

function okResponse(body = 'ok', status = 200, headers: Record<string, string> = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(headers),
    text: async () => body,
  } as any;
}

describe('postWebhookJson SSRF guard', () => {
  it('posts to a public webhook URL', async () => {
    const fetchImpl = vi.fn(async () => okResponse());
    const res = await postWebhookJson('https://hooks.example.com/lead', { a: 1 }, {
      fetchImpl: fetchImpl as any,
      lookupImpl: publicLookup,
    });
    expect(res.ok).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const init = (fetchImpl.mock.calls[0] as any)[1];
    expect(init.redirect).toBe('manual');
    expect(init.signal).toBeDefined();
  });

  it('blocks private, loopback, and metadata literal hosts without fetching', async () => {
    const fetchImpl = vi.fn(async () => okResponse());
    for (const url of [
      'https://127.0.0.1/admin',
      'https://169.254.169.254/latest/meta-data/',
      'https://10.0.0.5/hook',
      'https://localhost/hook',
      'https://[::1]/hook',
    ]) {
      await expect(postWebhookJson(url, {}, { fetchImpl: fetchImpl as any, lookupImpl: publicLookup }))
        .rejects.toThrow(/private|Local/i);
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('blocks a public name that resolves to a private address', async () => {
    const fetchImpl = vi.fn(async () => okResponse());
    await expect(postWebhookJson('https://sneaky.example.com/hook', {}, {
      fetchImpl: fetchImpl as any,
      lookupImpl: privateLookup,
    })).rejects.toThrow(/private/i);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('never bounces the payload to a private host', async () => {
    // Cross-origin 308: not followed at all (batch D), so the private
    // target is never contacted and the redirect surfaces to the caller.
    const fetchImpl = vi.fn(async () => okResponse('', 308, { location: 'https://127.0.0.1/admin' }));
    const res = await postWebhookJson('https://hooks.example.com/lead', {}, {
      fetchImpl: fetchImpl as any,
      lookupImpl: publicLookup,
    });
    expect(res.status).toBe(308);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('follows a same-origin 308 redirect', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(okResponse('', 308, { location: 'https://hooks.example.com/lead2' }))
      .mockResolvedValueOnce(okResponse('done'));
    const res = await postWebhookJson('https://hooks.example.com/lead', {}, {
      fetchImpl: fetchImpl as any,
      lookupImpl: publicLookup,
    });
    expect(res).toEqual({ ok: true, status: 200, bodyText: 'done' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('never forwards the payload on a cross-origin redirect (batch D)', async () => {
    // The payload carries lead PII: a bounce to another origin (or an
    // https->http downgrade) must surface the 308, not re-POST there.
    for (const location of [
      'https://hooks2.example.com/lead',
      'http://hooks.example.com/lead',
    ]) {
      const fetchImpl = vi.fn(async () => okResponse('', 308, { location }));
      const res = await postWebhookJson('https://hooks.example.com/lead', { email: 'a@b.c' }, {
        fetchImpl: fetchImpl as any,
        lookupImpl: publicLookup,
      });
      expect(res.status, location).toBe(308);
      expect(fetchImpl, location).toHaveBeenCalledTimes(1);
    }
  });

  it('blocks non-standard ports (batch D)', async () => {
    const fetchImpl = vi.fn(async () => okResponse());
    await expect(postWebhookJson('https://hooks.example.com:2379/lead', {}, {
      fetchImpl: fetchImpl as any, lookupImpl: publicLookup,
    })).rejects.toThrow(/port/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects non-http schemes and embedded credentials', async () => {
    const fetchImpl = vi.fn(async () => okResponse());
    await expect(postWebhookJson('file:///etc/passwd', {}, { fetchImpl: fetchImpl as any, lookupImpl: publicLookup }))
      .rejects.toThrow(/http/i);
    await expect(postWebhookJson('https://user:pass@hooks.example.com/', {}, { fetchImpl: fetchImpl as any, lookupImpl: publicLookup }))
      .rejects.toThrow(/credentials/i);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('readBodyCapped (preview-scan)', () => {
  it('stops reading at the byte cap instead of buffering the whole body', async () => {
    let cancelled = false;
    const chunk = new Uint8Array(1024 * 1024).fill(97);
    const res = {
      body: {
        getReader: () => ({
          read: async () => ({ done: false, value: chunk }),
          cancel: async () => { cancelled = true; },
        }),
      },
      text: async () => { throw new Error('must not buffer via text()'); },
    };
    const text = await readBodyCapped(res as any, 2 * 1024 * 1024);
    expect(text.length).toBeLessThanOrEqual(2 * 1024 * 1024);
    expect(cancelled).toBe(true);
    expect(PREVIEW_SCAN_MAX_BYTES).toBe(2 * 1024 * 1024);
  });
});
