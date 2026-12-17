/**
 * Re-export shim: the quarantine implementation moved to core-types so
 * every prompt-building package shares it. Existing imports keep working.
 */
export {
  INSTRUCTION_HIERARCHY,
  neutralizeDelimiters,
  hasInstructionInjection,
  stripInstructionSentences,
  quarantineUntrusted,
  wrapVisitorMessage,
  sanitizeProfileField,
  guardModelOutput,
  LEAKAGE_FALLBACK_REPLY,
} from '@conversation-engine/core-types';
export type { OutputGuardResult } from '@conversation-engine/core-types';
