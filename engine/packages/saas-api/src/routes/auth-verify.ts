import { Router, Request, Response } from 'express';
import { UserRepository, RefreshTokenRepository, generateVerificationToken, isExpired } from '@conversation-engine/saas-core';
import { purgePrehijackPersistence, type PrehijackPurgeDeps } from '../services/prehijack-purge';
import { createLogger, createContextLogger, logAuditEvent } from '@conversation-engine/logger';
import { requireJsonObject, validateEmail, validationError } from '../middleware/validate';
import { authMiddleware } from '../middleware/auth';
import { getEmailService, tokenIssuedWithinCooldown, tryClaimAuthEmailSend, releaseAuthEmailSend, tryConsumeAuthEmailGlobal } from '../services/email';
import { frontendBaseUrl } from '../services/frontend-url';

const baseLogger = createLogger('saas-api:auth-verify');

// Must match generateVerificationToken's TTL (24h) — used to derive the
// issued-at time for the per-recipient resend cooldown.
const VERIFICATION_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

export function createVerifyRoutes(userRepo: UserRepository, jwtSecret: string, refreshTokenRepo?: RefreshTokenRepository, prehijackDeps?: PrehijackPurgeDeps): Router {
  const router = Router();
  const auth = authMiddleware(jwtSecret, userRepo);

  router.post('/verify-email', requireJsonObject, async (req: Request, res: Response) => {
    try {
      const { token } = req.body;

      if (!token || typeof token !== 'string') {
        return res.status(400).json({ error: 'Verification token is required' });
      }

      const user = userRepo.findByVerificationToken(token);
      if (!user || !user.verificationTokenExpiry) {
        return res.status(400).json({ error: 'Invalid or expired verification token' });
      }

      if (isExpired(user.verificationTokenExpiry)) {
        return res.status(400).json({ error: 'Verification token has expired. Request a new one.' });
      }

      const wasUnverified = !user.emailVerified;
      // Raw presented token, not user.verificationToken: that field
      // is the at-rest hash, and update() hashes again on write.
      const claimedToken = token;
      const claimedTokenExpiry = user.verificationTokenExpiry;
      userRepo.update(user.id, {
        emailVerified: true,
        verificationToken: null as string | null,
        verificationTokenExpiry: null as string | null,
      });

      if (wasUnverified) {
        // The verification link is a mailbox-owner claim, like Google
        // sign-in and password reset: the unverified account may be a
        // squatter pre-registering this email, and flipping the flag
        // alone laundered the squat into a verified account — planted
        // persistence and live squatter sessions survived, and every
        // later claim saw a "verified" account and skipped the purge.
        // Revoke sessions and purge planted persistence (production
        // wiring passes prehijackDeps). The password is kept: the
        // legit signup -> verify -> login flow must not break, and a
        // squatter-chosen password is rotated by the reset/Google
        // claim paths. Fail closed on purge error and restore the
        // unverified flag AND the claimed token/expiry so the same
        // link can retry and re-run the purge (hunt2153: restoring
        // only the flag left the token consumed, so the retry the
        // comment promised got "Invalid or expired token").
        refreshTokenRepo?.revokeAllForUser(user.id);
        userRepo.incrementTokenVersion(user.id);
        if (prehijackDeps) {
          try {
            await purgePrehijackPersistence(prehijackDeps, user.id, user.email);
          } catch (err: any) {
            createContextLogger(baseLogger).error({ err, userId: user.id }, 'Pre-hijack persistence purge failed on email verification');
            try {
              userRepo.update(user.id, {
                emailVerified: false,
                verificationToken: claimedToken,
                verificationTokenExpiry: claimedTokenExpiry,
              });
            } catch { /* logged above */ }
            return res.status(500).json({ error: 'Failed to verify email' });
          }
        }
      }

      logAuditEvent(createContextLogger(baseLogger), { event: 'verify_email', success: true, userId: user.id });
      res.json({ message: 'Email verified successfully' });
    } catch (err: any) {
      createContextLogger(baseLogger).error({ err }, 'Email verification failed');
      res.status(500).json({ error: 'Failed to verify email' });
    }
  });

  // Unauthenticated resend by email — required so enforcing verification
  // at login can never lock a user out with an expired link. Response is
  // generic (no account enumeration); mount point rate-limits auth routes.
  router.post('/resend-verification-by-email', requireJsonObject, (req: Request, res: Response) => {
    try {
      const { email } = req.body;
      const errors = [validateEmail(email, 'email')].filter(Boolean);
      if (errors.length > 0) return validationError(res, errors as any);
      const generic = { message: 'If that email is registered and unverified, a verification link has been sent.' };
      const user = userRepo.findByEmail(email);
      if (!user || user.emailVerified) return res.json(generic);
      // Per-recipient cooldown: a token issued moments ago stays valid and
      // no second email goes out, whatever IP the request came from.
      if (user.verificationToken
        && tokenIssuedWithinCooldown(user.verificationTokenExpiry, VERIFICATION_TOKEN_TTL_MS)) {
        return res.json(generic);
      }
      // Claim before the detached send: the new token persists only
      // after delivery, so a parallel burst would otherwise pass the
      // cooldown check on every request (security61).
      const claimKey = `verify:${user.id}`;
      if (!tryClaimAuthEmailSend(claimKey)) {
        return res.json(generic);
      }
      // Shared global ceiling (security73), same budget as
      // forgot-password: alternating channels cannot double it.
      // Generic response either way; release the per-user claim.
      if (!tryConsumeAuthEmailGlobal()) {
        releaseAuthEmailSend(claimKey);
        return res.json(generic);
      }
      const { token, expiresAt } = generateVerificationToken();
      // Persist the new token only after the provider accepts the email:
      // rotating first would kill the old working link when delivery
      // fails. Runs detached so the generic response (and its timing)
      // does not reveal whether the account exists.
      void (async () => {
        const sent = await getEmailService().send({
          to: user.email,
          subject: 'Verify your email',
          text: `Use this link to verify your email:\n\n${frontendBaseUrl()}/verify-email?token=${token}\n\nThis link expires in 24 hours.`,
          html: `<p>Use this link to verify your email:</p><p><a href="${frontendBaseUrl()}/verify-email?token=${token}">Verify Email</a></p><p>This link expires in 24 hours.</p>`,
        });
        if (sent) {
          userRepo.update(user.id, { verificationToken: token, verificationTokenExpiry: expiresAt });
        } else {
          createContextLogger(baseLogger).error({ to: user.email }, 'Verification email was not delivered; previous token left valid');
        }
      })().catch((err: any) => {
        createContextLogger(baseLogger).error({ err }, 'Verification email failed (non-fatal)');
      }).finally(() => {
        releaseAuthEmailSend(claimKey);
      });
      logAuditEvent(createContextLogger(baseLogger), { event: 'resend_verification', success: true, userId: user.id });
      return res.json(generic);
    } catch (err: any) {
      createContextLogger(baseLogger).error({ err }, 'Resend verification by email failed');
      return res.status(500).json({ error: 'Failed to send verification email' });
    }
  });

  router.post('/resend-verification', auth, requireJsonObject, async (req: Request, res: Response) => {
    if (!req.user) {
      return res.status(401).json({ error: 'Not authenticated' });
    }

    try {
      const user = userRepo.findById(req.user.sub);
      if (!user) {
        return res.status(404).json({ error: 'User not found' });
      }

      if (user.emailVerified) {
        return res.status(400).json({ error: 'Email is already verified' });
      }

      if (user.verificationToken
        && tokenIssuedWithinCooldown(user.verificationTokenExpiry, VERIFICATION_TOKEN_TTL_MS)) {
        return res.status(429).json({
          error: 'A verification email was sent recently. Check your inbox, or wait a couple of minutes before requesting another.',
          code: 'EMAIL_COOLDOWN',
        });
      }

      // Same in-flight claim as the by-email path (shared key): a
      // parallel burst must not pass the cooldown check repeatedly
      // while the first send is still in flight (security61).
      const claimKey = `verify:${user.id}`;
      if (!tryClaimAuthEmailSend(claimKey)) {
        return res.status(429).json({
          error: 'A verification email was sent recently. Check your inbox, or wait a couple of minutes before requesting another.',
          code: 'EMAIL_COOLDOWN',
        });
      }
      // Shared global ceiling (security73): authenticated resend
      // draws from the same budget, reported honestly as 429.
      if (!tryConsumeAuthEmailGlobal()) {
        releaseAuthEmailSend(claimKey);
        return res.status(429).json({
          error: 'Too many verification emails are being sent right now. Please try again in a few minutes.',
          code: 'EMAIL_RATE_LIMITED',
        });
      }
      try {
      const { token, expiresAt } = generateVerificationToken();
      // Authenticated caller: report delivery honestly. The new token is
      // persisted only after the provider accepts the email, so a failed
      // send leaves the previous link working instead of rotating it away.
      const sent = await getEmailService().send({
        to: user.email,
        subject: 'Verify your email',
        text: `Use this link to verify your email:\n\n${frontendBaseUrl()}/verify-email?token=${token}\n\nThis link expires in 24 hours.`,
        html: `<p>Use this link to verify your email:</p><p><a href="${frontendBaseUrl()}/verify-email?token=${token}">Verify Email</a></p><p>This link expires in 24 hours.</p>`,
      }).catch((err: any) => {
        createContextLogger(baseLogger).error({ err, to: user.email }, 'Verification email failed');
        return false;
      });
      if (!sent) {
        logAuditEvent(createContextLogger(baseLogger), { event: 'resend_verification', success: false, userId: user.id });
        return res.status(502).json({ error: 'We could not send the verification email. Please try again in a few minutes.' });
      }
      userRepo.update(user.id, { verificationToken: token, verificationTokenExpiry: expiresAt });

      logAuditEvent(createContextLogger(baseLogger), { event: 'resend_verification', success: true, userId: user.id });
      res.json({ message: 'Verification email sent' });
      } finally {
        releaseAuthEmailSend(claimKey);
      }
    } catch (err: any) {
      createContextLogger(baseLogger).error({ err }, 'Resend verification failed');
      res.status(500).json({ error: 'Failed to send verification email' });
    }
  });

  return router;
}
