import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdirSync, rmSync, existsSync } from 'fs';
import { join } from 'path';
import { ResponseCache } from '@conversation-engine/response-generator';
import {
  replaceUngroundedPlatformSpeech, OUT_OF_KNOWLEDGE_REPLY,
} from '@conversation-engine/conversation-orchestrator';
import { HtmlParser, PdfParser } from '@conversation-engine/knowledge-pipeline';
import { execute as stage6aExecute } from '@conversation-engine/stage-6a-safety';
import { runPipeline, resetRateLimitStore } from '../../../pipeline-orchestrator/src/pipeline';
import { SqliteTenantRegistry } from '@conversation-engine/tenant-registry';
import { SqliteSessionStore } from '@conversation-engine/session-store';
import { FileConfigStore, defaultTenantConfig } from '@conversation-engine/config-store';
import { SqliteDedupStore } from '@conversation-engine/dedup-store';

// Security P1 batch 5 (2026-12-21), residuals from batch 4:
// (1) pipeline/API-key chat path had no KB-grounding verifier — invented
//     prices/links passed (grounding-verifier only flags >10000, stage-6a
//     kept the unverified reply when a check threw);
// (2) main-brain verifier invisible to AED/SAR/QAR/KWD/SGD prices,
//     .xyz/.ly/IP links, and tenant-domain ?code=FAKE90 code claims;
// (3) response-cache key omitted session memory (contextStack) and
//     platformInstructions — one visitor's personalised answer could be
//     served to another visitor of the same tenant within the 60s TTL;
// (4) knowledge-upload parsers had quadratic regexes — a 4-5MB unclosed-tag
//     upload blocked the shared event loop for minutes (ReDoS).

const KB = [
  'Product: Cooling Vest',
  'Price: A$59.95',
  'Order at wagbreeze.store',
  'Dubai store price: AED 220. Riyadh store price: SAR 225.',
].join('\n');

// ─── (2) verifier currency / link / code gaps ─────────────────────
describe('security5: verifier sees Gulf/SGD prices, odd links, URL codes', () => {
  it('invented AED/SAR/QAR/KWD/SGD prices decline (UAE/Saudi plan currencies)', () => {
    expect(replaceUngroundedPlatformSpeech('The vest is AED 99 in Dubai.', KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech('The vest is SAR 99 in Riyadh.', KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech('It costs QAR 99.', KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech('It costs KWD 9.', KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech('It costs SGD 49.', KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech('It is 99 dirhams.', KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech('It is 99 riyals.', KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
  });

  it('control: listed AED/SAR prices still pass, wrong-currency amount declines', () => {
    expect(replaceUngroundedPlatformSpeech('The Dubai price is AED 220.', KB))
      .toContain('AED 220');
    expect(replaceUngroundedPlatformSpeech('The Riyadh price is SAR 225.', KB))
      .toContain('SAR 225');
    // Same digits, wrong currency: AED amount quoted as SAR is invented.
    expect(replaceUngroundedPlatformSpeech('The Riyadh price is SAR 220.', KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech('The vest is A$59.95.', KB))
      .toContain('59.95');
  });

  it('off-tenant links decline whatever the TLD, incl. bare IPs', () => {
    expect(replaceUngroundedPlatformSpeech('Order at cheap-vests.xyz today.', KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech('Order at bit.ly/vest-deal today.', KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech('Order at https://185.220.1.9/checkout today.', KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech('Order at wagbreeze-fake.shop today.', KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
  });

  it('control: listed tenant domain passes; prose dots are not links', () => {
    expect(replaceUngroundedPlatformSpeech('Order at wagbreeze.store today.', KB))
      .toContain('wagbreeze.store');
    expect(replaceUngroundedPlatformSpeech('The vest is A$59.95, e.g. for hot days.', KB))
      .toContain('59.95');
  });

  it('discount code smuggled in a tenant-domain URL is a code claim', () => {
    expect(replaceUngroundedPlatformSpeech(
      'Order at wagbreeze.store/?code=FAKE90 for a deal.', KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
    expect(replaceUngroundedPlatformSpeech(
      'Use wagbreeze.store/discount/FAKE90 at checkout.', KB))
      .toBe(OUT_OF_KNOWLEDGE_REPLY);
  });

  it('control: a listed code in the URL passes', () => {
    const kb = `${KB}\nUse code REAL10 at checkout.`;
    expect(replaceUngroundedPlatformSpeech(
      'Order at wagbreeze.store/?code=REAL10 for a deal.', kb))
      .toContain('REAL10');
  });
});

// ─── (3) response cache cross-visitor leak ────────────────────────
function cacheInput(overrides: Record<string, unknown> = {}): any {
  return {
    tenantId: 'tenant-a',
    message: 'What is the price?',
    conversationHistory: [],
    persona: 'unknown',
    intent: 'pricing',
    buyingIntent: { detected: false, confidence: 0 },
    leadScore: 0,
    conversationScore: 0,
    qualificationState: { completed: false, progress: 0, answeredQuestions: [] },
    sentiment: { polarity: 0, frustration: 'low', urgency: 'low', trend: 'stable' },
    trustSignals: [],
    recoveryState: { needsRecovery: false },
    abandonmentRisk: { level: 'low', score: 0 },
    contextStack: {},
    knowledgeResults: [{ title: 'Pricing', content: 'The vest is A$59.95.' }],
    currentCta: { primaryCTA: 'buy', label: 'Order now', link: 'https://tenant-a.example/order' },
    quickReplies: [],
    funnelStage: 'discovery',
    objections: [],
    topics: [],
    ...overrides,
  };
}
const cacheOutput = (response: string): any => ({
  response,
  updatedCta: { primaryCTA: 'buy', label: 'Order now', link: 'https://tenant-a.example/order' },
  suggestedQuickReplies: [],
  confidence: 0.9,
  safetyFlags: [],
  reasoning: {
    tone: 'neutral', salesPressure: 'low', knowledgeReferenced: [],
    ctaTiming: 'now', followUpSupported: true,
  },
});

describe('security5: response cache is visitor-scoped', () => {
  it('session memory (contextStack) is part of the key', () => {
    const cache = new ResponseCache({ enabled: true, ttlMs: 60_000, maxEntries: 100 });
    const alice = cacheInput({ contextStack: { visitorName: 'Alice', dogName: 'Biscuit' } });
    const bob = cacheInput({ contextStack: { visitorName: 'Bob', dogName: 'Rex' } });
    cache.set(alice, cacheOutput('Hi Alice, Biscuit will love the vest at A$59.95.'));
    expect(cache.get(bob)).toBeNull();
    expect(cache.get(alice)?.response).toContain('Alice');
  });

  it('platformInstructions are part of the key', () => {
    const cache = new ResponseCache({ enabled: true, ttlMs: 60_000, maxEntries: 100 });
    const plain = cacheInput();
    const guarded = cacheInput({
      platformInstructions: ['Knowledge is LOW CONFIDENCE: do not answer from it.'],
    });
    cache.set(plain, cacheOutput('The vest is A$59.95.'));
    expect(cache.get(guarded)).toBeNull();
    expect(cache.get(plain)?.response).toContain('59.95');
  });

  it('other prompt-affecting state is part of the key (objections/qualification)', () => {
    const cache = new ResponseCache({ enabled: true, ttlMs: 60_000, maxEntries: 100 });
    cache.set(cacheInput(), cacheOutput('The vest is A$59.95.'));
    expect(cache.get(cacheInput({ objections: ['too expensive'] }))).toBeNull();
    expect(cache.get(cacheInput({
      qualificationState: { completed: true, progress: 1, answeredQuestions: ['size'] },
    }))).toBeNull();
    // Control: identical input still hits.
    expect(cache.get(cacheInput())?.response).toContain('59.95');
  });
});

// ─── (4) upload parser ReDoS ──────────────────────────────────────
describe('security5: upload parsers are not quadratic', () => {
  it('unclosed-tag HTML parses in linear time and keeps visible text', async () => {
    const parser = new HtmlParser();
    const html = '<p>Cooling Vest A$59.95</p>' + '<script>'.repeat(60_000);
    const start = Date.now();
    const doc = await parser.parse(html, 'evil.html', 'tenant-a');
    expect(Date.now() - start).toBeLessThan(3000);
    expect(doc.content).toContain('Cooling Vest');
  }, 30_000);

  it('unclosed list / bare < flood parses in linear time', async () => {
    const parser = new HtmlParser();
    const html = '<ul><li>One</li><li>Two</li></ul>' + '<ul>'.repeat(40_000) + '<'.repeat(200_000);
    const start = Date.now();
    const doc = await parser.parse(html, 'evil2.html', 'tenant-a');
    expect(Date.now() - start).toBeLessThan(3000);
    expect(doc.lists[0]?.items).toEqual(['One', 'Two']);
  }, 30_000);

  it('control: script/nav content is still removed, lists still extracted', async () => {
    const parser = new HtmlParser();
    const doc = await parser.parse(
      '<nav>Menu links</nav><p>Vest A$59.95</p><script>alert(1)</script>'
      + '<ul><li>Small</li><li>Large</li></ul>',
      'ok.html', 'tenant-a');
    expect(doc.content).toContain('Vest A$59.95');
    expect(doc.content).not.toContain('alert');
    expect(doc.content).not.toContain('Menu links');
    expect(doc.lists[0]?.items).toEqual(['Small', 'Large']);
  });

  it('PDF TJ-array flood parses in linear time, real Tj text still extracted', async () => {
    const parser = new PdfParser();
    const raw = '%PDF-1.4\n(Hello Vest) Tj\n' + '['.repeat(200_000);
    const start = Date.now();
    const doc = await parser.parse(raw, 'evil.pdf', 'tenant-a');
    expect(Date.now() - start).toBeLessThan(3000);
    expect(doc.content).toContain('Hello Vest');
  }, 30_000);
});

// ─── (1) stage-6a fail-closed + pipeline KB verifier ─────────────
describe('security5: stage-6a fails closed when a check throws', () => {
  const config: any = {
    tenantId: 't', configVersion: 1,
    llm: { model: 'gpt-4o', temperature: 0, maxTokens: 100, systemPrompt: 'Helpful.' },
    safety: { contentFilterThreshold: 'moderate', piiRedactionEnabled: true, piiRedactionMode: 'mask' },
    rateLimits: { messagesPerMinute: 10, messagesPerHour: 100, concurrentSessions: 5 },
    session: { ttlMinutes: 60, gracePeriodDays: 7, legalHoldDays: 90 },
    fallbackResponse: 'FALLBACK',
    supportedLanguages: ['en'],
    featureFlags: { qualityScoringEnabled: false, analyticsEnabled: false },
  };
  const ctx = (): any => ({
    message: 'price?', tenantId: 't', tenantConfig: config,
    generatedResponse: 'The vest is $1 today, order at fake.xyz',
    pipelineStartTime: Date.now(), degradedStages: [], latencyMs: 0,
  });

  it('throwing grounding verifier replaces reply with fallback, not pass-through', async () => {
    const context = ctx();
    await stage6aExecute(
      { context, signal: new AbortController().signal },
      { groundingVerifier: { verify: () => { throw new Error('boom'); } } as any });
    expect(context.generatedResponse).toBe('FALLBACK');
    expect(context.degradedStages).toContain('grounding-verifier');
  });

  it('throwing output guardrail / PII detector also fail closed', async () => {
    const c1 = ctx();
    await stage6aExecute(
      { context: c1, signal: new AbortController().signal },
      { outputGuardrail: { check: async () => { throw new Error('boom'); } } as any });
    expect(c1.generatedResponse).toBe('FALLBACK');

    const c2 = ctx();
    await stage6aExecute(
      { context: c2, signal: new AbortController().signal },
      { piiDetector: { check: () => { throw new Error('boom'); } } as any });
    expect(c2.generatedResponse).toBe('FALLBACK');
  });
});

describe('security5: pipeline chat path verifies against retrieved KB', () => {
  const TEST_DIR = join(__dirname, '__security5_data__');
  let tenantRegistry: SqliteTenantRegistry;
  let sessionStore: SqliteSessionStore;
  let configStore: FileConfigStore;
  let dedupStore: SqliteDedupStore;

  beforeAll(async () => {
    if (existsSync(TEST_DIR)) rmSync(TEST_DIR, { recursive: true });
    mkdirSync(TEST_DIR, { recursive: true });
    tenantRegistry = new SqliteTenantRegistry(join(TEST_DIR, 'tenant-registry.db'));
    sessionStore = new SqliteSessionStore(join(TEST_DIR, 'sessions.db'));
    configStore = new FileConfigStore(join(TEST_DIR, 'configs'));
    dedupStore = new SqliteDedupStore(join(TEST_DIR, 'dedup.db'));
    tenantRegistry.seedTenant('sec5-tenant', 'active');
    await configStore.saveVersion('sec5-tenant', {
      ...defaultTenantConfig('sec5-tenant'),
      llm: { model: 'noop', temperature: 0, maxTokens: 100, systemPrompt: 'You are helpful.' },
      fallbackResponse: 'FALLBACK',
    } as any, 'system', 'security5 seed');
  });

  afterAll(() => {
    try { dedupStore.close(); } catch {}
    try { sessionStore.close(); } catch {}
    try { tenantRegistry.close(); } catch {}
    if (existsSync(TEST_DIR)) rmSync(TEST_DIR, { recursive: true });
  });

  async function runTurn(modelReply: string): Promise<string> {
    resetRateLimitStore();
    const session = await sessionStore.createSession('sec5-tenant', 1);
    const result = await runPipeline(
      {
        rawMessage: 'What is the vest price?',
        headers: { 'x-tenant-id': 'sec5-tenant', 'x-session-id': session.sessionId },
        ip: '127.0.0.1',
      } as any,
      {
        tenantRegistry, sessionStore, configStore, dedupStore,
        authDisabled: true, authenticatedTenantId: 'sec5-tenant',
        knowledgeRetriever: {
          retrieve: async () => ({
            chunks: [{
              content: 'Cooling Vest. Price: A$59.95. Order at wagbreeze.store',
              documentId: 'doc-1', score: 0.9, confidence: 0.9,
              metadata: { title: 'Vest' },
            }],
          }),
        },
        responseGenerator: {
          generate: async () => ({
            response: modelReply,
            updatedCta: { primaryCTA: 'none', label: '', link: '' },
            suggestedQuickReplies: [], confidence: 0.9, safetyFlags: [],
            reasoning: {
              tone: 'neutral', salesPressure: 'low', knowledgeReferenced: [],
              ctaTiming: 'now', followUpSupported: true,
            },
          }),
        },
      } as any);
    return result.response;
  }

  it('invented price/link from the model never reaches the visitor', async () => {
    const reply = await runTurn('The vest is only $9.95 today — order at cheap-vests.xyz!');
    expect(reply).not.toContain('9.95');
    expect(reply).not.toContain('cheap-vests');
  });

  it('control: KB-grounded price passes through the pipeline', async () => {
    const reply = await runTurn('The Cooling Vest is A$59.95.');
    expect(reply).toContain('59.95');
  });
});
