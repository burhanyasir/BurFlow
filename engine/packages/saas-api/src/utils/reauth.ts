import { comparePasswordAsync, hasUsablePassword } from '@conversation-engine/saas-core';

/**
 * Re-authentication for irreversible / ownership-changing actions
 * (account deletion, workspace deletion, ownership transfer).
 *
 * A bare access JWT is not enough: tokens live 7 days in localStorage,
 * so a stolen token must not be able to wipe an account or hand a
 * workspace to an attacker-controlled member.
 *
 * Rule:
 * - Account has a usable (real bcrypt) password -> the caller must
 *   re-enter that password. Typing the account email is NOT accepted:
 *   the email is inside the JWT payload, so it proves nothing.
 * - Account provably has no password (sentinel hash, see
 *   saas-core NO_PASSWORD_HASH_PREFIX — Google-created / pre-hijack
 *   rotated accounts) -> typing the account email exactly confirms.
 *   Legacy Google accounts hold a random bcrypt hash that looks usable;
 *   they follow the password path and can set a known password via
 *   password reset first.
 */
export async function verifyDestructiveConfirmation(
  user: { email: string; passwordHash: string },
  body: unknown,
): Promise<boolean> {
  const { password, confirmEmail } = (body || {}) as Record<string, unknown>;
  if (hasUsablePassword(user.passwordHash)) {
    return typeof password === 'string' && password.length > 0
      && await comparePasswordAsync(password, user.passwordHash);
  }
  return typeof confirmEmail === 'string'
    && confirmEmail.trim().toLowerCase() === user.email.toLowerCase();
}

export const DESTRUCTIVE_CONFIRMATION_ERROR =
  'Confirm with your password (Google sign-in accounts without a password: type your account email)';
