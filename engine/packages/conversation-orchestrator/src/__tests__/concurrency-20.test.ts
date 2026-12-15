import { describe, it, expect } from 'vitest';
import { processConversationBrain } from '../conversation-brain';
import { extractPriceAmounts } from '../tenant-grounding';

// Local-only concurrency probe (overnight batch 6): 20 chat turns fired at
// once against the in-process brain — no HTTP server, no production traffic,
// no LLM. Each turn is a different synthetic tenant/session with its own
// price, so any shared-state bleed shows up as a wrong price or a foreign
// tenant name in a reply. This tests the code path, not infra capacity:
// DB pool, rate limiters and the LLM provider are out of scope here.
const N = 20;

function tenant(i: number) {
  const price = (10 + i).toFixed(2); // 10.00 .. 29.00, unique per tenant
  return {
    name: `Concurrent Store ${i}`,
    price,
    knowledge: [
      `[Widget${i}] Product: Gadget Number ${i} | Price: AUD ${price} | URL: https://store${i}.example/products/gadget-${i}`,
      `[Shipping] Shipping is free within Australia. Delivery takes 7-17 days after dispatch.`,
    ].join('\n'),
  };
}

async function ask(i: number) {
  const t = tenant(i);
  const provider: any = {
    hasOwnKnowledge: () => true,
    getRelevantKnowledge: async () => t.knowledge,
    getBusinessKnowledge: () => t.knowledge,
    getAvailableTopics: () => [],
    getTopicResponse: () => null,
    resolveTopic: () => null,
  };
  const memory: any = {
    turns: [], persona: 'unknown', funnelStage: 'greeting',
    buyingIntentDetected: false, objections: [],
    qualificationState: { questionsAskedCount: 0, completed: false },
    repeatedPhraseCount: 0, topics: [],
  };
  const started = Date.now();
  const out: any = await processConversationBrain({
    message: `How much is gadget number ${i}?`,
    responseText: '', legacyMemory: memory,
    tenantId: `concurrent-tenant-${i}`, knowledgeBaseProvider: provider,
    businessProfile: { companyName: t.name, businessType: 'E-commerce store' },
  } as any);
  return { i, price: t.price, name: t.name, text: String(out.responseText || ''), ms: Date.now() - started };
}

describe('20 concurrent local chat turns (unit-level load probe)', () => {
  it('all 20 complete with own-tenant price and no cross-tenant leak', async () => {
    // Sequential baseline first (also warms JIT/caches), same 20 turns.
    const seqStarted = Date.now();
    for (let i = 0; i < N; i++) await ask(i);
    const seqWallMs = Date.now() - seqStarted;
    const started = Date.now();
    const results = await Promise.all(Array.from({ length: N }, (_, i) => ask(i)));
    const wallMs = Date.now() - started;
    // Diagnostic only; printed so a load run leaves numbers in the log.
    console.log(
      `concurrency-20: wall=${wallMs}ms per-turn min=${Math.min(...results.map((r) => r.ms))}ms ` +
      `max=${Math.max(...results.map((r) => r.ms))}ms sequential-wall=${seqWallMs}ms`,
    );
    expect(results).toHaveLength(N);
    for (const r of results) {
      expect(r.text.length, `empty reply for tenant ${r.i}`).toBeGreaterThan(0);
      const amounts = extractPriceAmounts(r.text);
      for (const amt of amounts) {
        expect(amt, `tenant ${r.i} quoted foreign amount ${amt}: ${r.text}`).toBe(r.price);
      }
      for (let j = 0; j < N; j++) {
        if (j !== r.i) expect(r.text).not.toContain(`Concurrent Store ${j}`);
      }
    }
  }, 60_000);
});
