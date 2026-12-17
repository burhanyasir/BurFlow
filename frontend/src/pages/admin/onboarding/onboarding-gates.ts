import type { OnboardingData } from './onboarding-context';

export interface ContinueGate {
  /** Non-null: Continue must not advance or mark the step complete. */
  blocker: string | null;
  /** Non-null: Continue may advance, but the user is told what is incomplete. */
  warning?: string;
}

const READY_STATUSES = ['ready', 'published', 'completed', 'indexed'];
const FAILED_STATUSES = ['error', 'failed'];

/**
 * Honest Continue gates for the onboarding wizard. A step is only
 * marked complete when its real precondition holds; otherwise the
 * caller shows `blocker` and stays put. Steps 0/1/6 are gated in
 * OnboardingPage itself (workspace creation / verify-or-skip).
 */
export function onboardingContinueGate(step: number, data: OnboardingData): ContinueGate {
  switch (step) {
    case 2: { // Knowledge
      const hasKnowledge = data.knowledge.files.length > 0
        || data.knowledge.websites.length > 0
        || data.knowledge.faqs.trim().length > 0;
      return hasKnowledge
        ? { blocker: null }
        : { blocker: 'Add at least one knowledge source first — a website, a document, or FAQs — so your agent has something real to answer from.' };
    }
    case 3: { // Processing
      const statuses = Object.values(data.processing.statuses);
      const ready = statuses.filter((s) => READY_STATUSES.includes(s)).length;
      const failedCount = statuses.filter((s) => FAILED_STATUSES.includes(s)).length;
      if (data.processing.sourceIds.length === 0 || statuses.length === 0) {
        return { blocker: 'No knowledge sources are being processed yet. Go back and add a source, then return here.' };
      }
      if (ready === 0 && failedCount === statuses.length) {
        return { blocker: 'All knowledge sources failed to process. Go back to the Knowledge step and re-add or re-crawl them — continuing now would leave your agent with no knowledge.' };
      }
      if (ready === 0) {
        return { blocker: 'Your knowledge is still processing. Wait for at least one source to finish indexing, then continue.' };
      }
      if (failedCount > 0 || ready < statuses.length) {
        return {
          blocker: null,
          warning: `${ready} of ${statuses.length} sources are indexed${failedCount > 0 ? `; ${failedCount} failed` : '; the rest are still processing'}. You can continue, but answers will only cover the indexed sources.`,
        };
      }
      return { blocker: null };
    }
    case 5: { // Embed — snippet is derived from the real workspace/agent id
      const hasAgent = !!data.embed.agentId && !data.embed.agentId.startsWith('local-');
      return hasAgent
        ? { blocker: null }
        : { blocker: 'Create your workspace first — the embed snippet is generated from it and does not exist yet.' };
    }
    case 7: { // First chat
      const sent = data.testMessages.some((m) => m.role === 'user');
      return sent
        ? { blocker: null }
        : { blocker: 'Send at least one test message first, so you have seen your agent answer before finishing setup.' };
    }
    default:
      return { blocker: null };
  }
}
