import { CacheConfig, GeneratorInput, GeneratorOutput } from './types';
import { createHash } from 'crypto';

interface CacheEntry {
  output: GeneratorOutput;
  expiresAt: number;
}

/** JSON with sorted object keys, so key order in session state
 *  cannot split one logical input into two entries. Throws on
 *  circular structures (caller treats that as uncacheable). */
function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? 'null';
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableStringify).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

/**
 * Tenant-scoped response cache.
 *
 * The cache key MUST include the tenantId: two tenants asking the
 * same question with the same persona/history shape previously
 * hashed to the same key, so tenant B could be served tenant A's
 * cached answer (with A's prices, CTA links and quick replies).
 * Inputs without a tenantId are never read from or written to the
 * cache (fail-closed) — an unscoped answer is not cacheable.
 *
 * The hash also covers the full message/history/knowledge text (the
 * old key truncated history to 100 chars and knowledge to 200, so
 * different long inputs collided within a tenant too) plus the CTA
 * and quick replies, which are echoed into the cached output.
 *
 * The key is a stable hash of the ENTIRE generator input, not a
 * hand-picked field list: the field list omitted contextStack (the
 * visitor's session memory — name, pet, prior answers) and
 * platformInstructions, so within the 60s TTL one visitor could be
 * served another visitor's personalised answer, and a low-confidence
 * guarded turn could replay an unguarded answer (security5). Any
 * field the prompt builder reads is in the input, so hashing all of
 * it cannot drift out of sync with the prompt again. Unserialisable
 * input (circular state) is never cached — fail-closed.
 */
export class ResponseCache {
  private store = new Map<string, CacheEntry>();
  private hits = 0;
  private misses = 0;

  constructor(private config: CacheConfig) {}

  private hash(input: GeneratorInput): string | null {
    const tenantId = typeof input.tenantId === 'string' ? input.tenantId.trim() : '';
    if (!tenantId) return null;
    let data: string;
    try {
      data = stableStringify({ ...input, tenantId });
    } catch {
      return null;
    }
    return createHash('sha256').update(data).digest('hex').slice(0, 32);
  }

  get(input: GeneratorInput): GeneratorOutput | null {
    if (!this.config.enabled) { this.misses++; return null; }
    const key = this.hash(input);
    if (!key) { this.misses++; return null; }
    const entry = this.store.get(key);
    if (!entry || Date.now() > entry.expiresAt) {
      if (entry) this.store.delete(key);
      this.misses++;
      return null;
    }
    this.hits++;
    return entry.output;
  }

  set(input: GeneratorInput, output: GeneratorOutput): void {
    if (!this.config.enabled) return;
    const key = this.hash(input);
    if (!key) return;
    if (!this.store.has(key) && this.store.size >= this.config.maxEntries) {
      const oldest = this.store.keys().next().value;
      if (oldest) this.store.delete(oldest);
    }
    this.store.set(key, { output, expiresAt: Date.now() + this.config.ttlMs });
  }

  clear(): void {
    this.store.clear();
    this.hits = 0;
    this.misses = 0;
  }

  stats(): { size: number; hits: number; misses: number; hitRate: number } {
    const total = this.hits + this.misses;
    return {
      size: this.store.size,
      hits: this.hits,
      misses: this.misses,
      hitRate: total > 0 ? this.hits / total : 0,
    };
  }
}
