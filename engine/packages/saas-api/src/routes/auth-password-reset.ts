import { Router, Request, Response } from 'express';
import { UserRepository, RefreshTokenRepository, generateResetToken, hashPasswordAsync, isExpired } from '@conversation-engine/saas-core';
import { createLogger, createContextLogger, logAuditEvent } from '@conversation-engine/logger';
import { requireJsonObject, validateEmail, validateRequiredString, validationError, PASSWORD_MIN, PASSWORD_MAX } from '../middleware/validate';
import { getEmailService, tokenIssuedWithinCooldown, tryClaimAuthEmailSend, releaseAuthEmailSend, tryConsumeAuthEmailGlobal } from '../services/email';
import { frontendBaseUrl } from '../services/frontend-url';
import { purgePrehijackPersistence, type PrehijackPurgeDeps } from '../services/prehijack-purge';

const baseLogger = createLogger('saas-api:auth-password-reset');

// Must match generateResetToken's TTL (1h) — used to derive the
// issued-at time for the per-recipient resend cooldown.
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000;

export function createPasswordResetRoutes(userRepo: UserRepository, refreshTokenRepo?: RefreshTokenRepository, prehijackDeps?: PrehijackPurgeDeps): Router {
  const router = Router();

  router.post('/forgot-password', requireJsonObject, (req: Request, res: Response) => {
    try {
      const { email } = req.body;

      const errors = [validateEmail(email, 'email')].filter(Boolean);
      if (errors.length > 0) return validationError(res, errors as any);

      const generic = { message: 'If that email is registered, a reset link has been sent.' };
      const user = userRepo.findByEmail(email);
      if (!user) {
        return res.json(generic);
      }

      // Per-recipient cooldown: a reset link issued moments ago stays
      // valid and no second email goes out, whatever IP asked — rotating
      // IPs must not be able to bomb the inbox or invalidate the link.
      if (user.resetToken
        && tokenIssuedWithinCooldown(user.resetTokenExpiry, RESET_TOKEN_TTL_MS)) {
        return res.json(generic);
      }
      // Claim the send slot before the detached send starts: the new
      // token is only persisted after delivery, so without the claim
      // a parallel burst passes the cooldown check on every request
      // and sends one email per request (security61).
      const claimKey = `reset:${user.id}`;
      if (!tryClaimAuthEmailSend(claimKey)) {
        return res.json(generic);
      }
      // Shared global ceiling (security73): distinct-recipient
      // floods from rotating IPs are bounded in aggregate. Generic
      // response either way; release the per-user claim so this
      // user is not cooldown-locked by other people's flood.
      if (!tryConsumeAuthEmailGlobal()) {
        releaseAuthEmailSend(claimKey);
        return res.json(generic);
      }

      const { token, expiresAt } = generateResetToken();
      // Persist the new token only after the provider accepts the email:
      // rotating first would kill the old working link when delivery
      // fails. Runs detached so the generic response (and its timing)
      // does not reveal whether the account exists.
      void (async () => {
        const sent = await getEmailService().send({
          to: user.email,
          subject: 'Reset your password',
          text: `You requested a password reset. Use this link to reset your password:\n\n${frontendBaseUrl()}/reset-password?token=${token}\n\nThis link expires in 1 hour.\n\nIf you did not request this, please ignore this email.`,
          html: `<p>You requested a password reset. Use this link to reset your password:</p><p><a href="${frontendBaseUrl()}/reset-password?token=${token}">Reset Password</a></p><p>This link expires in 1 hour.</p><p>If you did not request this, please ignore this email.</p>`,
        });
        if (sent) {
          userRepo.update(user.id, { resetToken: token, resetTokenExpiry: expiresAt });
        } else {
          createContextLogger(baseLogger).error({ to: user.email }, 'Password reset email was not delivered; previous token left valid');
        }
      })().catch((err: any) => {
        createContextLogger(baseLogger).error({ err, to: user.email }, 'Password reset email failed (non-fatal)');
      }).finally(() => {
        // On success the persisted token's cooldown now applies; on
        // failure releasing lets the user retry.
        releaseAuthEmailSend(claimKey);
      });

      logAuditEvent(createContextLogger(baseLogger), { event: 'forgot_password', success: true, userId: user.id });
      res.json(generic);
    } catch (err: any) {
      createContextLogger(baseLogger).error({ err }, 'Forgot password failed');
      res.status(500).json({ error: 'Failed to process request' });
    }
  });

  router.post('/reset-password', requireJsonObject, async (req: Request, res: Response) => {
    try {
      const { token, password } = req.body;

      let tokenError: string | undefined;
      if (!token || typeof token !== 'string') tokenError = 'Token is required';
      const pwError = validateRequiredString(password, 'password', { minLength: PASSWORD_MIN, maxLength: PASSWORD_MAX });

      if (tokenError || pwError) return validationError(res, [tokenError, pwError].filter(Boolean) as any);

      const user = userRepo.findByResetToken(token);
      if (!user || !user.resetTokenExpiry) {
        return res.status(400).json({ error: 'Invalid or expired reset token' });
      }

      if (isExpired(user.resetTokenExpiry)) {
        return res.status(400).json({ error: 'Reset token has expired' });
      }

      // A reset link is delivered to the mailbox, so completing a reset
      // proves mailbox ownership exactly like the verification link:
      // mark the account verified and retire any verification token.
      // (Previously the account stayed unverified after a reset, so a
      // victim claiming a squatted account remained "unverified" and,
      // with REQUIRE_EMAIL_VERIFICATION on, locked out.)
      const wasUnverified = !user.emailVerified;
      userRepo.update(user.id, {
        passwordHash: await hashPasswordAsync(password),
        resetToken: null,
        resetTokenExpiry: null,
        emailVerified: true,
        verificationToken: null,
        verificationTokenExpiry: null,
      });
      // A reset may mean the account was compromised: revoke every
      // refresh session and bump the token version so outstanding
      // access JWTs die immediately instead of at their 7-day expiry.
      refreshTokenRepo?.revokeAllForUser(user.id);
      userRepo.incrementTokenVersion(user.id);
      if (wasUnverified && prehijackDeps) {
        // Pre-hijack claim: persistence a squatter planted with the
        // unverified signup session (API keys, accomplice member,
        // pending invites, exfil webhooks) must not survive the
        // mailbox owner taking the account over. Fail closed on a
        // purge error and restore the unverified flag so a retry
        // (fresh reset link) runs the purge instead of looking like
        // a normal verified reset.
        try {
          await purgePrehijackPersistence(prehijackDeps, user.id, user.email);
        } catch (err: any) {
          createContextLogger(baseLogger).error({ err, userId: user.id }, 'Pre-hijack persistence purge failed on password reset');
          try { userRepo.update(user.id, { emailVerified: false }); } catch { /* logged above */ }
          return res.status(500).json({ error: 'Failed to reset password' });
        }
      }

      logAuditEvent(createContextLogger(baseLogger), { event: 'reset_password', success: true, userId: user.id });
      res.json({ message: 'Password has been reset successfully' });
    } catch (err: any) {
      createContextLogger(baseLogger).error({ err }, 'Reset password failed');
      res.status(500).json({ error: 'Failed to reset password' });
    }
  });

  return router;
}
