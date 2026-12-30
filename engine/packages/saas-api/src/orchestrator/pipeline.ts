import { OrchestratorState, Strategy, ConversationStage } from './types';
import { stateManager } from './state-manager';
import { processRapportRepair } from './rapport-repair';
import { processPolicyEngine, PolicyDecision } from './policy-engine';
import { composeResponse, CompositionResult } from './response-composer';
import { TenantPolicy } from './types';
import { TAKEOVER_ACKNOWLEDGEMENT } from '@conversation-engine/saas-core';
import { KnowledgeBaseProvider, PayloadValidationError, UpstreamLLMError, resolveCapabilityProfile, optionAllowedForCapability, detectCrisis, chipLanguageFor, localizeChips } from '@conversation-engine/conversation-orchestrator';
import type { CrisisDetection } from '@conversation-engine/conversation-orchestrator';
import { randomUUID } from 'crypto';

export interface PipelineInput {
  message: string;
  sessionId: string;
  tenantId: string;
  brainFunction: (input: any) => any;
  policy?: Partial<TenantPolicy>;
  knowledgeBaseProvider?: KnowledgeBaseProvider;
  /** Tenant CTA/business profile from the widget config (business_profile JSON). */
  businessProfile?: Record<string, unknown>;
  /** Tenant's explicit currency (tenants.currency); null/absent = KB detection. */
  tenantCurrency?: string | null;
  /**
   * When a human agent has taken over this session, the pipeline skips the
   * LLM brain entirely and returns the takeover acknowledgement instead.
   * Defense-in-depth: the chat route also short-circuits, but this guard
   * protects any direct pipeline caller from burning LLM budget mid-handoff.
   */
  isHumanTookOver?: boolean;
}

export interface PipelineResult {
  response: string;
  strategy: Strategy;
  mood: string;
  trustScore: number;
  buyingIntentScore: number;
  stage: string;
  state: OrchestratorState;
  composition: CompositionResult;
  policy: PolicyDecision;
  isRapportHandled: boolean;
  /** True when the brain degraded to heuristic responses (LLM failure/unconfigured) for this turn. */
  isFallback: boolean;
  traceId: string;
  latencyMs: number;
  quickReplies: any[];
  uiState: any;
  cta: any;
  suggestedOptions: string[];
  productCards?: any[];
  citations?: any[];
  leadCapture?: { email?: string; phone?: string; name?: string; company?: string } | null;
  /** Set when the deterministic crisis intercept handled this turn. */
  crisis?: CrisisDetection;
  orderContext?: Record<string, unknown> | null;
}

const TRACE_LOG = true;

// Per-session mutex: ensures only one message is processed at a time per session.
// Prevents race conditions where concurrent messages corrupt conversation state.
// TTL: 60s — if a lock is held longer than this, evict it to prevent memory leaks.
const sessionLocks = new Map<string, Promise<void>>();
const sessionLockTimestamps = new Map<string, number>();
const SESSION_LOCK_TTL_MS = 60_000;

function evictStaleLocks(): void {
  const now = Date.now();
  for (const [id, ts] of sessionLockTimestamps) {
    if (now - ts > SESSION_LOCK_TTL_MS) {
      sessionLocks.delete(id);
      sessionLockTimestamps.delete(id);
    }
  }
}

const SESSION_LOCK_WAIT_MS = 12_000;

async function acquireSessionLock(tenantId: string, sessionId: string): Promise<() => void> {
  // Tenant-scoped: identical sessionIds under different tenants must not
  // serialize (or block) each other.
  sessionId = `${tenantId}\u0000${sessionId}`;
  evictStaleLocks();
  // Bounded wait: a wedged previous turn must not queue this visitor
  // forever (empty bubble, no error). After the wait budget, proceed
  // without the lock — a possible state race beats a silent hang.
  const waitDeadline = Date.now() + SESSION_LOCK_WAIT_MS;
  while (sessionLocks.has(sessionId)) {
    const remaining = waitDeadline - Date.now();
    if (remaining <= 0) {
      // No session-id suffix: client-chosen ids can be short, so the
      // last 8 chars could be most/all of a bearer credential.
      console.warn(`[ORCH] session lock wait exceeded ${SESSION_LOCK_WAIT_MS}ms for tenant ${tenantId} — proceeding unlocked`);
      break;
    }
    await Promise.race([
      sessionLocks.get(sessionId),
      new Promise((resolve) => setTimeout(resolve, remaining)),
    ]);
    evictStaleLocks();
  }
  // Create a new lock
  let releaseFn: () => void;
  const lockPromise = new Promise<void>((resolve) => {
    releaseFn = resolve;
  });
  sessionLocks.set(sessionId, lockPromise);
  sessionLockTimestamps.set(sessionId, Date.now());
  // Return release function
  return () => {
    // Identity check: only remove OUR lock. After a wait-timeout takeover
    // or TTL eviction the map may hold a newer turn's lock — deleting it
    // would let a third turn run concurrently with the second.
    if (sessionLocks.get(sessionId) === lockPromise) {
      sessionLocks.delete(sessionId);
      sessionLockTimestamps.delete(sessionId);
    }
    releaseFn!();
  };
}

export async function executePipeline(input: PipelineInput): Promise<PipelineResult> {
  const startTime = Date.now();
  const { message, sessionId, tenantId, brainFunction, policy, knowledgeBaseProvider: kbProvider, businessProfile, tenantCurrency } = input;

  // Acquire per-session lock to prevent concurrent state corruption
  const releaseLock = await acquireSessionLock(tenantId, sessionId);
  try {
  // Random trace id — deriving it from the session id put a slice of
  // a bearer credential (all of it, for short client-chosen ids) in
  // every ORCH log line and in the returned result.
  const traceId = `${randomUUID().slice(0, 8)}-${Date.now() % 10000}`;

  // Step 1: Load conversation state
  const state = stateManager.getOrCreate(sessionId, tenantId, policy);

  // ─── Crisis / self-harm intercept ─────────────────────────────
  // Defense-in-depth for direct pipeline callers (the chat and
  // WhatsApp routes intercept even earlier): before rapport,
  // retrieval, lead capture and any LLM/brain call. No chips, no
  // CTA, no lead capture; flagged for owner handoff.
  const crisis = detectCrisis(message);
  if (crisis) {
    state.lastUserMessage = message;
    state.lastBotMessage = crisis.reply;
    stateManager.recordTurn(state, message, crisis.reply, []);
    console.warn(`[ORCH:${traceId}] CRISIS INTERCEPT — tenant=${tenantId} category=${crisis.category} ownerHandoff=true`);
    return {
      response: crisis.reply,
      strategy: 'crisis_redirect' as Strategy,
      mood: 'neutral',
      trustScore: state.trustScore,
      buyingIntentScore: 0,
      stage: 'crisis',
      state,
      composition: { text: crisis.reply, leakageDetected: false, duplicatesRemoved: 0 },
      policy: {
        strategy: 'crisis_redirect' as Strategy,
        priority: 1,
        buyingSignalDetected: false,
        canQualify: false,
        canShowCTA: false,
        detectedTopics: [],
        detectedUseCase: null,
        detectedIndustry: null,
      },
      isRapportHandled: false,
      isFallback: false,
      traceId,
      latencyMs: Date.now() - startTime,
      quickReplies: [],
      uiState: { state: 'crisis', buttons: [], suggestedActions: [] },
      cta: null,
      suggestedOptions: [],
      productCards: [],
      leadCapture: null,
      crisis,
    };
  }

  // ─── Human Takeover Guard ────────────────────────────────────
  // Skip ALL LLM execution while a human agent is driving the session.
  if (input.isHumanTookOver) {
    state.strategy = 'human_handoff';
    state.stage = 'human_handoff';
    state.lastStrategy = 'human_handoff';
    state.lastUserMessage = message;
    stateManager.recordTurn(state, message, TAKEOVER_ACKNOWLEDGEMENT, state.ledger.questionsAnswered);
    if (TRACE_LOG) {
      console.log(`[ORCH:${traceId}] Human takeover active — LLM skipped, acknowledgement returned`);
    }
    return {
      response: TAKEOVER_ACKNOWLEDGEMENT,
      strategy: 'human_handoff' as Strategy,
      mood: state.mood,
      trustScore: state.trustScore,
      buyingIntentScore: state.buyingIntentScore,
      stage: 'human_handoff',
      state,
      composition: { text: TAKEOVER_ACKNOWLEDGEMENT, leakageDetected: false, duplicatesRemoved: 0 },
      policy: {
        strategy: 'human_handoff' as Strategy,
        priority: 1,
        buyingSignalDetected: false,
        canQualify: false,
        canShowCTA: false,
        detectedTopics: [],
        detectedUseCase: null,
        detectedIndustry: null,
      },
      isRapportHandled: false,
      isFallback: false,
      traceId,
      latencyMs: Date.now() - startTime,
      quickReplies: [],
      uiState: { state: 'handoff', buttons: [], suggestedActions: [] },
      cta: null,
      suggestedOptions: [],
      leadCapture: null,
    };
  }

  if (TRACE_LOG) {
    console.log(`[ORCH:${traceId}] Stage=${state.stage} Mood=${state.mood} Turn=${state.turnCount} Trust=${state.trustScore} Buying=${state.buyingIntentScore}`);
  }

  // Step 2: Rapport & Repair Layer
  const rapportResult = processRapportRepair(message, state);
  if (TRACE_LOG && rapportResult.handled) {
    console.log(`[ORCH:${traceId}] Rapport handled — strategy=${rapportResult.strategy} mood=${rapportResult.mood}`);
  }

  if (rapportResult.handled) {
    state.strategy = rapportResult.strategy;
    // Prevent backward transition from substantive stages back to greeting
    if (!(state.stage !== 'greeting' && mapStrategyToStage(rapportResult.strategy) === 'greeting')) {
      state.stage = mapStrategyToStage(rapportResult.strategy);
    }
    state.lastStrategy = rapportResult.strategy;
    state.lastUserMessage = message;
    state.lastBotMessage = rapportResult.response;
    state.mood = rapportResult.mood;

    stateManager.recordTurn(state, message, rapportResult.response, []);

    // Generate quickReplies for rapport responses
    const rapportBrainInput = {
      message,
      // ONE BRAIN: rapport reply is already deterministic; the brain
      // only scores/chips here and must not burn an LLM generation
      // whose text would be discarded.
      scoringOnly: true,
      responseText: rapportResult.response,
      legacyMemory: {
        turns: (state.recentTurns || []).map((t) => ({ ...t, polarity: 0, frustration: 0.1, urgency: 0.1 })),
        turnCount: state.turnCount,
        persona: state.knownFacts.industry || 'small_business',
        funnelStage: state.stage,
        buyingIntentDetected: state.buyingIntentScore > 30,
        buyingIntentPhrase: state.knownFacts.buyingIntentPhrase || '',
        objections: state.knownFacts.objections,
        qualificationState: { completed: false, questionsAskedCount: 0 },
        repeatedPhraseCount: state.repeatedQuestionCount,
        topics: [],
        industry: state.knownFacts.industry || undefined,
        useCase: state.knownFacts.useCase || undefined,
      },
      tenantId,
      tenantCurrency,
      knowledgeBaseProvider: kbProvider,
      businessProfile,
    };
    let rapportQuickReplies: any[] = [];
    let rapportUiState: any = { buttons: [], suggestedActions: [] };
    let rapportLeadCapture: any = null;
    let rapportBrainOutputSuggested: string[] = [];
    try {
      const rapportBrainOutput = await brainFunction(rapportBrainInput);
      rapportQuickReplies = rapportBrainOutput?.quickReplies || [];
      rapportUiState = rapportBrainOutput?.uiState || rapportUiState;
      rapportLeadCapture = rapportBrainOutput?.extractedLead || null;
      rapportBrainOutputSuggested = rapportBrainOutput?.suggestedOptions || [];
    } catch {}

    const latencyMs = Date.now() - startTime;
    return {
      response: rapportResult.response,
      strategy: rapportResult.strategy,
      mood: state.mood,
      trustScore: state.trustScore,
      buyingIntentScore: state.buyingIntentScore,
      stage: state.stage,
      state,
      composition: { text: rapportResult.response, leakageDetected: false, duplicatesRemoved: 0 },
      policy: {
        strategy: rapportResult.strategy,
        priority: 1,
        buyingSignalDetected: false,
        canQualify: false,
        canShowCTA: false,
        detectedTopics: [],
        detectedUseCase: null,
        detectedIndustry: null,
      },
      isRapportHandled: true,
      isFallback: false,
      traceId,
      latencyMs,
      quickReplies: rapportQuickReplies,
      uiState: rapportUiState,
      cta: null,
      suggestedOptions: rapportBrainOutputSuggested,
      leadCapture: rapportLeadCapture,
    };
  }

  // Step 3: Policy Engine — decide ONE strategy
  const policyDecision = processPolicyEngine(message, state, { handled: false, strategy: 'answer' });
  state.strategy = policyDecision.strategy;
  state.stage = mapStrategyToStage(policyDecision.strategy);
  state.lastStrategy = policyDecision.strategy;

  if (TRACE_LOG) {
    console.log(`[ORCH:${traceId}] Policy → strategy=${policyDecision.strategy} priority=${policyDecision.priority} buying=${policyDecision.buyingSignalDetected} qual=${policyDecision.canQualify} cta=${policyDecision.canShowCTA}`);
  }

  // Step 4: Update state with detected info
  if (policyDecision.detectedUseCase && !state.knownFacts.useCase) {
    state.knownFacts.useCase = policyDecision.detectedUseCase;
  }
  if (policyDecision.detectedIndustry && !state.knownFacts.industry) {
    state.knownFacts.industry = policyDecision.detectedIndustry;
  }

  for (const topic of policyDecision.detectedTopics) {
    stateManager.addPendingTopic(state, topic);
  }

  // Step 5: Build brain input with full conversation context
  const brainInput = buildBrainInput(message, state, policyDecision, tenantId, kbProvider, businessProfile, tenantCurrency);

  // Step 6: Call frozen Conversation Engine
  let brainOutput: any;
  try {
    brainOutput = await brainFunction(brainInput);
  } catch (err: any) {
    // Typed payload (400) and upstream LLM (502) errors must surface to the route
    // layer instead of being masked as a graceful repair response.
    if (err instanceof PayloadValidationError || err instanceof UpstreamLLMError) throw err;
    console.log(`[ORCH:${traceId}] Brain threw: ${err.message}`);
    return {
      response: "Let me think about that differently. Could you rephrase your question?",
      strategy: 'repair_confusion',
      mood: state.mood,
      trustScore: state.trustScore,
      buyingIntentScore: state.buyingIntentScore,
      stage: state.stage,
      state,
      composition: { text: '', leakageDetected: false, duplicatesRemoved: 0 },
      policy: policyDecision,
      isRapportHandled: false,
      isFallback: true,
      traceId,
      latencyMs: Date.now() - startTime,
      quickReplies: [],
      uiState: { buttons: [], suggestedActions: [] },
      cta: null,
      suggestedOptions: [],
    };
  }

  const rawResponse = brainOutput?.responseText || '';
  if (TRACE_LOG) {
    console.log(`[ORCH:${traceId}] RAW(${policyDecision.strategy}): ${rawResponse.length} chars`);
    logBrainTrace(traceId, brainOutput);
  }

  // Step 7: Response Composer
  const composition = composeResponse(rawResponse, state, message);
  const finalResponse = composition.text;

  if (TRACE_LOG && composition.leakageDetected) {
    console.log(`[ORCH:${traceId}] LEAKAGE DETECTED and stripped`);
  }

  // Step 8: Qualification Manager check (embedded in policy engine)
  // Step 9: CTA Planner check (embedded in policy engine)

  // Step 10: Update state with brain output
  if (brainOutput && brainOutput.legacyMemory) {
    const updated = brainOutput.legacyMemory;
    stateManager.recordTurn(state, message, finalResponse, state.ledger.questionsAnswered);
    for (const t of (updated.topics || [])) {
      stateManager.addPendingTopic(state, t);
    }
    if (updated.funnelStage) state.stage = updated.funnelStage;
  } else {
    stateManager.recordTurn(state, message, finalResponse, state.ledger.questionsAnswered);
  }

  // Lead alerts are dispatched by the chat/whatsapp routes via
  // captureLeadFromTurn, gated on isNew/qualificationChanged and sent only
  // to the tenant's own configured channels. The pipeline must not fire a
  // global webhook here: it ran every turn for every tenant and shipped
  // lead PII (email/phone/summary) to one shared endpoint.
  // Log metrics
  stateManager.logMetrics(state, traceId);

  const latencyMs = Date.now() - startTime;
  return {
    response: finalResponse,
    strategy: policyDecision.strategy,
    mood: state.mood,
    trustScore: state.trustScore,
    buyingIntentScore: state.buyingIntentScore,
    stage: state.stage,
    state,
    composition,
    policy: policyDecision,
    isRapportHandled: false,
    isFallback: !!(brainOutput?.ciResult?.isFallback || brainOutput?.orchestratorResult?.isFallback),
    traceId,
    latencyMs,
    quickReplies: sanitizeQuickReplies(brainOutput?.quickReplies?.length ? brainOutput.quickReplies : generateStageFallbackQuickReplies(policyDecision.strategy, state, message))
      .filter((qr: any) => {
        if (isStoreBusinessProfile(input.businessProfile)
          && /trial|demo|pricing plan/i.test(`${qr?.label || ''} ${qr?.payload || ''}`)) return false;
        // SaaS funnel chips (Start Free / Book a Demo / pricing
        // plans) are SaaS-only on every surface, fallback included.
        if (input.businessProfile) {
          const capability = resolveCapabilityProfile(input.businessProfile);
          if (capability.vertical !== 'generic'
            && !optionAllowedForCapability(capability, String(qr?.label || ''))) return false;
        }
        return true;
      }),
    uiState: brainOutput?.uiState || { buttons: [], suggestedActions: [] },
    // Store tenants never receive platform funnel CTAs.
    cta: isStoreBusinessProfile(input.businessProfile)
      && /trial|demo|pricing plan|sign ?up/i.test(`${brainOutput?.cta?.label || ''} ${brainOutput?.cta?.link || ''}`)
      ? null
      : brainOutput?.cta || null,
    suggestedOptions: brainOutput?.suggestedOptions || [],
    productCards: brainOutput?.productCards || brainOutput?.uiState?.productCards || [],
    citations: brainOutput?.citations || brainOutput?.uiState?.citations || [],
    leadCapture: brainOutput?.extractedLead || null,
    orderContext: brainOutput?.orderContext || null,
  };
  } finally {
    releaseLock();
  }
}

function mapStrategyToStage(strategy: Strategy): ConversationStage {
  const map: Record<string, ConversationStage> = {
    greeting: 'greeting',
    repair_confusion: 'discovery',
    answer: 'discovery',
    educate: 'education',
    clarify: 'discovery',
    retrieve_knowledge: 'discovery',
    qualify: 'qualification',
    trust_building: 'evaluation',
    objection_handling: 'objection_handling',
    buying_discussion: 'buying_discussion',
    booking: 'closing',
    human_handoff: 'human_handoff',
    close_conversation: 'finished',
  };
  return map[strategy] || 'discovery';
}

function buildBrainInput(message: string, state: OrchestratorState, policy: PolicyDecision, tenantId?: string, kbProvider?: KnowledgeBaseProvider, businessProfile?: Record<string, unknown>, tenantCurrency?: string | null): any {
  // Multi-turn memory: hand the brain the bounded last-N turns for
  // THIS tenant+visitor (state is keyed tenant+session), not just the
  // previous turn. Fall back to lastUser/lastBot for state objects
  // created before recentTurns existed.
  const turns = (state.recentTurns && state.recentTurns.length > 0)
    ? state.recentTurns.map((t) => ({ ...t, polarity: 0, frustration: 0, urgency: 0 }))
    : state.turnCount > 0
      ? [{ message: state.lastUserMessage || '', response: state.lastBotMessage || '', polarity: 0, frustration: 0, urgency: 0, timestamp: Date.now() }]
      : [];

  return {
    message,
    responseText: '',
    tenantId,
    tenantCurrency,
    knowledgeBaseProvider: kbProvider,
    businessProfile,
    legacyMemory: {
      turns,
      turnCount: state.turnCount,
      persona: state.knownFacts.industry || 'small_business',
      funnelStage: state.stage,
      buyingIntentDetected: state.buyingIntentScore > 30,
      buyingIntentPhrase: state.knownFacts.buyingIntentPhrase || '',
      objections: state.knownFacts.objections,
      qualificationState: {
        completed: state.ledger.questionsAnswered.length > 0 || state.policy.qualification.maxQuestions <= state.qualificationAttempts,
        questionsAskedCount: state.qualificationAttempts,
      },
      repeatedPhraseCount: state.repeatedQuestionCount,
      topics: [...state.ledger.topicsCovered, ...state.ledger.topicsPending],
      industry: state.knownFacts.industry || undefined,
      useCase: state.knownFacts.useCase || undefined,
    },
  };
}

function logBrainTrace(traceId: string, output: any): void {
  if (!output) return;
  const plan = output.plan || {};
  const strategy = output.strategy || {};
  console.log(`[ORCH:${traceId}] Plan: intent=${plan.customerIntent || '?'} goal=${plan.goal || '?'} topics=${JSON.stringify(plan.topicsToDiscuss || [])}`);
  console.log(`[ORCH:${traceId}] Strat: primary=${strategy.primaryGoal || '?'} topic=${strategy.topicToAnswer || '?'} follow=${strategy.followUpTopic || '?'}`);
}

export function getState(sessionId: string, tenantId: string): OrchestratorState | undefined {
  return stateManager.get(sessionId, tenantId);
}

const BANNED_QUICK_REPLY_KEYWORDS = ['human', 'person', 'contact', 'support', 'talk', 'representative', 'agent', 'team', 'help', 'speak to', 'call us', 'reach out', 'talk later'];

function sanitizeQuickReplies(replies: any[]): any[] {
  return replies.filter(reply => {
    const text = (typeof reply === 'string' ? reply : (reply.label || reply.text || '')).toLowerCase();
    return !BANNED_QUICK_REPLY_KEYWORDS.some(keyword => {
      const kw = keyword.includes(' ') ? keyword : `\\b${keyword}\\b`;
      return new RegExp(kw, 'i').test(text);
    });
  });
}

function isStoreBusinessProfile(profile?: Record<string, unknown>): boolean {
  if (!profile) return false;
  // Same canonical resolution as the brain/widget: joining the
  // conflicting aliases made the homepage SaaS tenant (ecommerce
  // type, SaaS industry) read as a store here while the brain read
  // SaaS, so funnel CTAs were stripped on one surface only.
  const capability = resolveCapabilityProfile(profile);
  if (capability.vertical !== 'generic') {
    return capability.ordering && capability.vertical !== 'restaurant';
  }
  const domain = String(profile.domain || profile.website || '').toLowerCase();
  return /myshopify\.com|shopify|\.store\b|shop\./.test(domain);
}

function generateStageFallbackQuickReplies(strategy: string, state: any, message = ''): any[] {
  const stageChips: Record<string, Array<{id: string; label: string; action: string; payload: string; variant: string; category: string; score: number}>> = {
    greeting: [
      { id: 'fb_features', label: 'See Features', action: 'send_text', payload: 'What features do you offer?', variant: 'secondary', category: 'info', score: 50 },
      { id: 'fb_pricing', label: 'View Pricing Plans', action: 'send_text', payload: 'What are the pricing plans?', variant: 'secondary', category: 'pricing', score: 45 },
      { id: 'fb_demo', label: 'Book a Demo', action: 'navigate', payload: '/signup', variant: 'primary', category: 'demo', score: 55 },
      { id: 'fb_trial', label: 'Start Free', action: 'navigate', payload: '/signup', variant: 'primary', category: 'action', score: 52 },
      { id: 'fb_how', label: 'How It Works', action: 'send_text', payload: 'How does this work?', variant: 'secondary', category: 'info', score: 42 },
    ],
    discovery: [
      { id: 'fb_pricing', label: 'View Pricing Plans', action: 'send_text', payload: 'Tell me about pricing', variant: 'secondary', category: 'pricing', score: 45 },
      { id: 'fb_features', label: 'Explore Features', action: 'send_text', payload: 'What features do you offer?', variant: 'secondary', category: 'info', score: 50 },
      { id: 'fb_demo', label: 'Book a Demo', action: 'navigate', payload: '/signup', variant: 'primary', category: 'demo', score: 55 },
      { id: 'fb_trial', label: 'Start Free', action: 'navigate', payload: '/signup', variant: 'primary', category: 'action', score: 52 },
      { id: 'fb_how', label: 'How It Works', action: 'send_text', payload: 'How does this work?', variant: 'secondary', category: 'info', score: 42 },
    ],
    qualification: [
      { id: 'fb_features', label: 'See Features', action: 'send_text', payload: 'Show me the key features', variant: 'secondary', category: 'info', score: 50 },
      { id: 'fb_pricing', label: 'View Pricing Plans', action: 'send_text', payload: 'What are the pricing plans?', variant: 'secondary', category: 'pricing', score: 45 },
      { id: 'fb_demo', label: 'Book a Demo', action: 'navigate', payload: '/signup', variant: 'primary', category: 'demo', score: 55 },
      { id: 'fb_trial', label: 'Start Free', action: 'navigate', payload: '/signup', variant: 'primary', category: 'action', score: 52 },
      { id: 'fb_compare', label: 'Compare Plans', action: 'send_text', payload: 'Compare the different plan options', variant: 'secondary', category: 'pricing', score: 43 },
    ],
    booking: [
      { id: 'fb_demo', label: 'Book a Demo', action: 'navigate', payload: '/signup', variant: 'primary', category: 'demo', score: 60 },
      { id: 'fb_pricing', label: 'See Pricing Details', action: 'send_text', payload: 'What are the pricing details?', variant: 'secondary', category: 'pricing', score: 45 },
      { id: 'fb_trial', label: 'Start Free', action: 'navigate', payload: '/signup', variant: 'primary', category: 'action', score: 52 },
      { id: 'fb_features', label: 'View Features', action: 'send_text', payload: 'What features do you offer?', variant: 'secondary', category: 'info', score: 50 },
      { id: 'fb_how', label: 'How It Works', action: 'send_text', payload: 'How does this work?', variant: 'secondary', category: 'info', score: 42 },
    ],
    consultation: [
      { id: 'fb_demo', label: 'Book a Demo', action: 'navigate', payload: '/signup', variant: 'primary', category: 'demo', score: 55 },
      { id: 'fb_pricing', label: 'Compare Plan Options', action: 'send_text', payload: 'Compare the different plan options', variant: 'secondary', category: 'pricing', score: 45 },
      { id: 'fb_trial', label: 'Start Free', action: 'navigate', payload: '/signup', variant: 'primary', category: 'action', score: 52 },
      { id: 'fb_features', label: 'See Features', action: 'send_text', payload: 'What features do you offer?', variant: 'secondary', category: 'info', score: 50 },
      { id: 'fb_how', label: 'How It Works', action: 'send_text', payload: 'How does this work?', variant: 'secondary', category: 'info', score: 42 },
    ],
    general: [
      { id: 'fb_demo', label: 'Book a Demo', action: 'navigate', payload: '/signup', variant: 'primary', category: 'demo', score: 55 },
      { id: 'fb_pricing', label: 'See Pricing', action: 'send_text', payload: 'What are the pricing plans?', variant: 'secondary', category: 'pricing', score: 45 },
      { id: 'fb_trial', label: 'Start Free', action: 'navigate', payload: '/signup', variant: 'primary', category: 'action', score: 52 },
      { id: 'fb_features', label: 'View Features', action: 'send_text', payload: 'What features do you offer?', variant: 'secondary', category: 'info', score: 50 },
      { id: 'fb_how', label: 'How It Works', action: 'send_text', payload: 'How does this work?', variant: 'secondary', category: 'info', score: 42 },
    ],
  };
  // Brain178: fallback chips are what an EU-language visitor saw
  // under a Spanish reply ("How It Works") — the brain's EU
  // intercept returns no chips. Labels follow the visitor's
  // language; payloads stay English routing keys.
  const history = (state?.recentTurns || []).map((t: any) => t?.message).filter(Boolean);
  return localizeChips(
    sanitizeQuickReplies(stageChips[strategy] || stageChips.general),
    chipLanguageFor(message, history),
  );
}
