import { parseMailbox } from '../services/email';

/**
 * The configured platform-owner identity (OWNER_EMAIL), normalised.
 *
 * OWNER_EMAIL used to be compared raw (case only) at every owner
 * gate, so a pasted value with surrounding whitespace or in the
 * EMAIL_FROM display-name form ("Owner <owner@…>") locked the
 * platform owner out of every owner surface while preflight —
 * which trims and only checked includes('@') — passed it. Parse
 * exactly one strict mailbox (same parser as EMAIL_FROM/REPLY_TO)
 * and lowercase it; anything else (two addresses, trailing junk,
 * CRLF, malformed shape) is undefined, so every gate fails closed
 * and preflight reports it as an error. The value is never logged.
 */
export function configuredOwnerEmail(
  raw: string | null | undefined = process.env.OWNER_EMAIL,
): string | undefined {
  return parseMailbox(raw)?.toLowerCase();
}

/** True only when `email` is the configured owner identity. */
export function isConfiguredOwnerEmail(email: unknown): boolean {
  const owner = configuredOwnerEmail();
  return !!owner && typeof email === 'string'
    && email.trim().toLowerCase() === owner;
}
