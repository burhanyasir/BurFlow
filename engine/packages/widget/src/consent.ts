/**
 * Visitor consent choice for behavior signals (consent banner slice
 * 2026-12-31). The privacy gate (3b519737) collects only after an
 * explicit grant, but no grant path existed inside the widget: a site
 * without its own consent wiring got zero visitor signals forever.
 * This module owns the visitor's stored choice; chat-ui renders the
 * prompt and flips `window.BurFlowConsent`, which is the grant path
 * BehaviorTracker already polls. Nothing here records or sends
 * anything — the choice itself never leaves the browser.
 */

export type ConsentChoice = 'granted' | 'denied';

/** Per-tenant localStorage key: a choice on one business's site must
 *  never silently decide for another tenant embedded elsewhere. */
export function consentChoiceKey(tenantId?: string): string {
  return `burflow_consent_choice_${tenantId || 'site'}`;
}

export function readStoredConsentChoice(tenantId?: string): ConsentChoice | null {
  try {
    const value = window.localStorage.getItem(consentChoiceKey(tenantId));
    return value === 'granted' || value === 'denied' ? value : null;
  } catch {
    return null; // private mode / storage blocked: treat as undecided
  }
}

/** Returns false when the choice could not persist (private mode):
 *  it still applies for this page load via the BurFlowConsent flag,
 *  but the prompt may reappear on a later visit. */
export function storeConsentChoice(tenantId: string | undefined, choice: ConsentChoice): boolean {
  try {
    window.localStorage.setItem(consentChoiceKey(tenantId), choice);
    return true;
  } catch {
    return false;
  }
}

export interface ConsentPromptInputs {
  /** Owner turned visitor signals off entirely (data-behavior="off"). */
  behaviorEnabled?: boolean;
  /** Owner runs their own consent banner (data-consent-prompt="off"). */
  consentPromptEnabled?: boolean;
  /** Embed-config consent assertion (data-consent="granted|denied"). */
  configConsent?: 'granted' | 'denied';
  /** Site-set window.BurFlowConsent at decision time. */
  siteFlag?: unknown;
  /** The visitor's stored choice from an earlier visit, if any. */
  storedChoice: ConsentChoice | null;
  /** Do Not Track / Global Privacy Control in this browser. */
  browserOptedOut: boolean;
}

/**
 * Whether the widget owns the consent surface at all (prompt + footer
 * privacy link). Off when there is nothing to consent to (behavior
 * disabled, owner config-denied), when the owner runs their own
 * banner, or when the browser already opted out — an Accept button
 * that cannot start tracking (DNT/GPC wins in the tracker) would be
 * a dishonest control, so no surface is offered at all.
 */
export function consentFeatureActive(inputs: ConsentPromptInputs): boolean {
  if (inputs.behaviorEnabled === false) return false;
  if (inputs.consentPromptEnabled === false) return false;
  if (inputs.configConsent === 'denied') return false;
  if (inputs.browserOptedOut) return false;
  return true;
}

/**
 * Whether to auto-show the prompt on this page load: exactly once per
 * visitor. Never when a choice is stored (decline is never nagged),
 * never when consent was already asserted by embed config or the
 * site's own banner flag (either value — the site owns that flow and
 * a second banner would double-prompt), and never under DNT/GPC.
 */
export function shouldShowConsentPrompt(inputs: ConsentPromptInputs): boolean {
  if (!consentFeatureActive(inputs)) return false;
  if (inputs.storedChoice) return false;
  if (inputs.configConsent === 'granted') return false;
  if (inputs.siteFlag === 'granted' || inputs.siteFlag === 'denied') return false;
  return true;
}
