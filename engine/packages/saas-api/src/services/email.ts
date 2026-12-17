export interface EmailPayload {
  to: string;
  subject: string;
  text: string;
  html?: string;
}

export interface EmailService {
  /**
   * Resolves true only when the provider accepted the message, false when
   * delivery failed. Callers must not claim an email was sent on false —
   * a silently swallowed provider error previously left users waiting for
   * verification/reset mail that never left the building.
   */
  send(payload: EmailPayload): Promise<boolean>;
}

/**
 * Per-recipient cooldown for auth email (forgot-password / resend
 * verification). The per-IP rate limit alone lets rotating IPs bomb a
 * victim's inbox and repeatedly rotate their token so their own link
 * never works. Tokens carry no issued-at column, but issued-at is
 * expiry minus the token TTL, which is all the cooldown needs — no
 * schema change.
 */
export const EMAIL_RESEND_COOLDOWN_MS = 120_000;

export function tokenIssuedWithinCooldown(
  expiryIso: string | null | undefined,
  ttlMs: number,
  cooldownMs: number = EMAIL_RESEND_COOLDOWN_MS,
  nowMs: number = Date.now(),
): boolean {
  if (!expiryIso) return false;
  const expiryMs = new Date(expiryIso).getTime();
  if (Number.isNaN(expiryMs)) return false;
  const issuedMs = expiryMs - ttlMs;
  return issuedMs <= nowMs && nowMs - issuedMs < cooldownMs;
}

export function sanitizeEmailSubject(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
}

export class ConsoleEmailProvider implements EmailService {
  async send(payload: EmailPayload): Promise<boolean> {
    // Never log email bodies: auth emails carry live reset/verification
    // links. Metadata only, in every environment.
    console.log('=== Email Service (console provider, body not logged) ===');
    console.log(`To: ${payload.to}`);
    console.log(`Subject: ${payload.subject}`);
    console.log(`Body: ${payload.text.length} chars (redacted)`);
    console.log('=== End Email ===');
    return true;
  }
}

let _instance: EmailService = new ConsoleEmailProvider();

export function setEmailProvider(provider: EmailService): void {
  _instance = provider;
}

export function getEmailService(): EmailService {
  return _instance;
}

/**
 * True only when a real provider is installed. The console provider
 * resolves true without delivering anything, so scheduled senders
 * (booking reminders) must gate on this and skip honestly instead of
 * recording a reminder as "sent" that never left the building.
 */
export function isEmailConfigured(): boolean {
  return !(_instance instanceof ConsoleEmailProvider);
}
