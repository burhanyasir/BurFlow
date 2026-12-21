import { OutputGuardrailEngine } from '@conversation-engine/output-guardrail';
import { GroundingVerifier } from '@conversation-engine/grounding-verifier';
import { PiiDetector } from '@conversation-engine/pii-detector';

export interface Stage6aDeps {
  outputGuardrail?: OutputGuardrailEngine;
  groundingVerifier?: GroundingVerifier;
  piiDetector?: PiiDetector;
  /**
   * KB-grounding verifier for the generated reply: returns the reply
   * to serve (the reply itself, a sanitised form, or an honest
   * decline). The pipeline wires the same verifier the main brain
   * uses, grounded in this turn's retrieved knowledge — without it
   * the API-key chat path served invented prices/links that the
   * widget brain would have declined (security5).
   */
  knowledgeVerifier?: (response: string) => string;
}
