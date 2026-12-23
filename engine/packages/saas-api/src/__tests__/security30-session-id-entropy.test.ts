import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';

// security30: session ids are bearer credentials within a tenant — chat
// accepts a client-supplied sessionId and joins it to the lead row
// (findBySession: STOP/opt-out writes, lead-capture merge, booking
// drafts), and the widget behavior sessionKey is the join key for a
// visitor's journey in the owner dashboard. Chat (server) and widget
// chat-ui already mint from the CSPRNG after noting timestamp + 8
// Math.random base36 chars (~41 bits, timestamp known) is
// brute-forceable online. Three mint sites still used Math.random:
//  - public lead capture: `public-${Date.now()}-${8 base36}` (~41 bits)
//  - staff lead webhook fallback: `webhook_${Date.now()}_${6 base36}`
//    (~31 bits) when the caller omits sessionId
//  - widget behavior sessionKey: `s_${10 base36}${timestamp}` — guessing
//    it injects bought/add-to-cart signals into another visitor's
//    journey. Server accepts /^[A-Za-z0-9_-]{8,128}$/, UUID fits.

const SRC = join(__dirname, '..');
const PACKAGES = join(__dirname, '..', '..', '..');

function read(...parts: string[]): string {
  return readFileSync(join(...parts), 'utf8');
}

describe('security30: bearer session ids must be CSPRNG-minted', () => {
  it('public lead capture mints sessionId from randomUUID, not Math.random', () => {
    const src = read(SRC, 'routes', 'public.ts');
    const mint = src.split('\n').filter((l) => /sessionId:/.test(l) && /public-/.test(l));
    expect(mint.length).toBeGreaterThan(0);
    for (const line of mint) {
      expect(line).not.toContain('Math.random');
      expect(line).toContain('randomUUID()');
    }
  });

  it('lead webhook fallback mints sessionId from randomUUID, not Math.random', () => {
    const src = read(SRC, 'routes', 'leads.ts');
    const mint = src.split('\n').filter((l) => /webhook_/.test(l) && /sessionId/.test(l));
    expect(mint.length).toBeGreaterThan(0);
    for (const line of mint) {
      expect(line).not.toContain('Math.random');
      expect(line).toContain('randomUUID()');
    }
  });

  it('widget behavior sessionKey is CSPRNG-minted and server-accepted', async () => {
    const behavior = await import('../../../widget/src/behavior');
    expect(typeof (behavior as any).generateBehaviorSessionKey).toBe('function');
    const keys = new Set<string>();
    for (let i = 0; i < 100; i++) {
      const key = (behavior as any).generateBehaviorSessionKey();
      // s_ + UUIDv4 from WebCrypto; SESSION_KEY_RE on the server is
      // /^[A-Za-z0-9_-]{8,128}$/.
      expect(key).toMatch(/^s_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
      expect(key).toMatch(/^[A-Za-z0-9_-]{8,128}$/);
      keys.add(key);
    }
    expect(keys.size).toBe(100);
    // Constructor must actually use the CSPRNG minter, not Math.random.
    const src = read(PACKAGES, 'widget', 'src', 'behavior.ts');
    const ctor = src.split('\n').filter((l) => /this\.sessionKey =/.test(l) && !/storageGet/.test(l));
    expect(ctor.length).toBeGreaterThan(0);
    for (const line of ctor) expect(line).not.toContain('Math.random');
  });

  it('control: chat session mint stays CSPRNG (peer pattern)', () => {
    const src = read(SRC, 'routes', 'chat.ts');
    expect(src).toContain('`session_${randomUUID()}`');
  });
});
