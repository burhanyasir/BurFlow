import { CacheConfig, GeneratorInput, GeneratorOutput } from './types';
import { createHash } from 'crypto';

interface CacheEntry {
  output: GeneratorOutput;
  expiresAt: number;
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
 */
export class ResponseCache {
  private store = new Map<string, CacheEntry>();
  private hits = 0;
  private misses = 0;

  constructor(private config: CacheConfig) {}

  private hash(input: GeneratorInput): string | null {
    const tenantId = typeof input.tenantId === 'string' ? input.tenantId.trim() : '';
    if (!tenantId) return null;
    const data = JSON.stringify({
      t: tenantId,
      m: input.message,
      p: input.persona,
      f: input.funnelStage,
      i: input.intent,
      bi: input.buyingIntent.detected,
      ls: input.leadScore,
      cs: input.conversationScore,
      sp: input.systemPrompt,
      h: input.conversationHistory.map(m => `${m.role}:${m.content}`),
      k: input.knowledgeResults.map(k => `${k.title}\n${k.content}`),
      cta: input.currentCta,
      qr: input.quickReplies,
      model: input.tenantConfig?.model,
      pt: input.sentiment.polarity.toFixed(2),
    });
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
