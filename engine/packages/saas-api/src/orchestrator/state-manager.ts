import {
  OrchestratorState,
  ConversationLedger,
  KnownFacts,
  ConversationQualityMetrics,
  ConversationMood,
  TenantPolicy,
  DEFAULT_TENANT_POLICY,
} from './types';
import { registerTenantDeletionCacheClearer } from '../utils/tenant-deletion-caches';

export function createInitialState(sessionId: string, tenantId: string, policy?: Partial<TenantPolicy>): OrchestratorState {
  return {
    sessionId,
    tenantId,
    stage: 'greeting',
    strategy: 'greeting',
    mood: 'neutral',
    trustScore: 20,
    buyingIntentScore: 0,
    lastUserMessage: '',
    lastBotMessage: '',
    lastUnansweredQuestion: '',
    turnCount: 0,
    policy: policy ? { ...DEFAULT_TENANT_POLICY, ...policy } : DEFAULT_TENANT_POLICY,
    knownFacts: {
      integrations: [],
      objections: [],
    },
    ledger: {
      topicsCovered: [],
      topicsPending: [],
      questionsAnswered: [],
      questionsSkipped: [],
      trustSignalsShown: [],
      proofShown: [],
      featuresExplained: [],
      pricingDiscussed: false,
      integrationsDiscussed: false,
      securityDiscussed: false,
      objectionsEncountered: [],
      ctasShown: [],
    },
    metrics: {
      answerFirstCompliance: 100,
      questionRepetitionRate: 0,
      qualificationTiming: 0,
      internalLeakageCount: 0,
      memoryConsistency: 100,
      topicCoherence: 100,
      trustBuildingCompliance: 100,
      ctaTiming: 100,
      conversationCompletion: 0,
      userInterruptionRate: 0,
      conversationLength: 0,
      fallbackFrequency: 0,
    },
    pendingQualificationQuestions: [],
    askedQualificationQuestions: [],
    pendingFollowUpTopics: [],
    previousCta: null,
    qualificationAttempts: 0,
    turnsSinceLastQualification: 0,
    repeatedQuestionCount: 0,
    conversationSummary: '',
    recentTurns: [],
    lastStrategy: null,
  };
}

export const MAX_RECENT_TURNS = 8;
export const MAX_RECENT_TURN_CHARS = 1000;

export class ConversationStateManager {
  // Keyed by tenant+session: sessionIds are client-supplied and only unique
  // within a tenant, so a sessionId-only key lets one tenant's state bleed
  // into another tenant that reuses the same sessionId.
  private static key(tenantId: string, sessionId: string): string {
    return `${tenantId}\u0000${sessionId}`;
  }
  private stores = new Map<string, OrchestratorState>();
  private timestamps = new Map<string, number>();
  private static readonly TTL_MS = 30 * 60 * 1000; // 30 minutes
  private static readonly MAX_ENTRIES = 1000;

  getOrCreate(sessionId: string, tenantId: string, policy?: Partial<TenantPolicy>): OrchestratorState {
    this.evictStale();
    const key = ConversationStateManager.key(tenantId, sessionId);
    let state = this.stores.get(key);
    if (!state) {
      if (this.stores.size >= ConversationStateManager.MAX_ENTRIES) {
        this.evictOldest();
      }
      state = createInitialState(sessionId, tenantId, policy);
      this.stores.set(key, state);
      this.timestamps.set(key, Date.now());
    } else {
      this.timestamps.set(key, Date.now());
    }
    return state;
  }

  get(sessionId: string, tenantId: string): OrchestratorState | undefined {
    this.evictStale();
    return this.stores.get(ConversationStateManager.key(tenantId, sessionId));
  }

  save(sessionId: string, state: OrchestratorState): void {
    const key = ConversationStateManager.key(state.tenantId, sessionId);
    // Same bound as getOrCreate: save() with a fresh session id must not
    // bypass MAX_ENTRIES (session ids are client-supplied).
    if (!this.stores.has(key) && this.stores.size >= ConversationStateManager.MAX_ENTRIES) {
      this.evictStale();
      if (this.stores.size >= ConversationStateManager.MAX_ENTRIES) this.evictOldest();
    }
    this.stores.set(key, state);
    this.timestamps.set(key, Date.now());
  }

  delete(sessionId: string, tenantId: string): void {
    const key = ConversationStateManager.key(tenantId, sessionId);
    this.stores.delete(key);
    this.timestamps.delete(key);
  }

  /** Drop every session state for one tenant (security97 deletion). */
  clearTenant(tenantId: string): void {
    const prefix = `${tenantId}\u0000`;
    for (const key of this.stores.keys()) {
      if (key.startsWith(prefix)) this.stores.delete(key);
    }
    for (const key of this.timestamps.keys()) {
      if (key.startsWith(prefix)) this.timestamps.delete(key);
    }
  }

  private evictStale(): void {
    const now = Date.now();
    for (const [id, ts] of this.timestamps) {
      if (now - ts > ConversationStateManager.TTL_MS) {
        this.stores.delete(id);
        this.timestamps.delete(id);
      }
    }
  }

  private evictOldest(): void {
    let oldestKey: string | null = null;
    let oldestTs = Infinity;
    for (const [id, ts] of this.timestamps) {
      if (ts < oldestTs) { oldestTs = ts; oldestKey = id; }
    }
    if (oldestKey) { this.stores.delete(oldestKey); this.timestamps.delete(oldestKey); }
  }

  recordTurn(
    state: OrchestratorState,
    userMessage: string,
    botResponse: string,
    questionsAnswered: string[],
  ): void {
    state.turnCount++;
    state.lastUserMessage = userMessage;
    state.lastBotMessage = botResponse;
    // Bounded multi-turn memory: last N turns, each field capped, so
    // a long chat cannot grow state (or the brain prompt) unbounded.
    if (!Array.isArray(state.recentTurns)) state.recentTurns = [];
    state.recentTurns.push({
      message: String(userMessage || '').slice(0, MAX_RECENT_TURN_CHARS),
      response: String(botResponse || '').slice(0, MAX_RECENT_TURN_CHARS),
      timestamp: Date.now(),
    });
    if (state.recentTurns.length > MAX_RECENT_TURNS) {
      state.recentTurns = state.recentTurns.slice(-MAX_RECENT_TURNS);
    }
    state.turnsSinceLastQualification++;
    state.metrics.conversationLength = state.turnCount;

    if (state.lastStrategy === 'answer') {
      for (const q of questionsAnswered) {
        if (!state.ledger.questionsAnswered.includes(q)) {
          state.ledger.questionsAnswered.push(q);
        }
      }
    }

    const summaryLen = state.conversationSummary.length;
    if (summaryLen < 2000) {
      const addition = `User: ${userMessage.slice(0, 80)} Bot: ${botResponse.slice(0, 80)}. `;
      state.conversationSummary += addition;
      if (state.conversationSummary.length > 2500) {
        state.conversationSummary = state.conversationSummary.slice(-2000);
      }
    }
  }

  recordTrustSignal(state: OrchestratorState, signal: string): void {
    if (!state.ledger.trustSignalsShown.includes(signal)) {
      state.ledger.trustSignalsShown.push(signal);
    }
    state.trustScore = Math.min(100, state.trustScore + 10);
  }

  recordProof(state: OrchestratorState, proof: string): void {
    if (!state.ledger.proofShown.includes(proof)) {
      state.ledger.proofShown.push(proof);
    }
  }

  recordTopicCovered(state: OrchestratorState, topic: string): void {
    if (!state.ledger.topicsCovered.includes(topic)) {
      state.ledger.topicsCovered.push(topic);
    }
    state.ledger.topicsPending = state.ledger.topicsPending.filter(t => t !== topic);
  }

  addPendingTopic(state: OrchestratorState, topic: string): void {
    if (!state.ledger.topicsCovered.includes(topic) && !state.ledger.topicsPending.includes(topic)) {
      state.ledger.topicsPending.push(topic);
    }
  }

  logMetrics(state: OrchestratorState, traceId: string): void {
    console.log(`[METRICS:${traceId}] answerFirst=${state.metrics.answerFirstCompliance}% repRate=${state.metrics.questionRepetitionRate}% qualTiming=${state.metrics.qualificationTiming} leakage=${state.metrics.internalLeakageCount} trustScore=${state.trustScore} buyingScore=${state.buyingIntentScore}`);
  }
}

export const stateManager = new ConversationStateManager();
// security97: tenant deletion drops its in-memory conversation state.
registerTenantDeletionCacheClearer((tenantId) => stateManager.clearTenant(tenantId));
