import { Router, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { UserRepository, TenantRepository, comparePasswordAsync, isValidBcryptHash } from '@conversation-engine/saas-core';
import type { AsyncSqlDatabase } from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { configuredOwnerEmail } from '../utils/owner-email';

const logger = createLogger('saas-api:owner-auth');
// ts-fix: User type has no 'role' field — owner role comes from JWT payload only

export function createOwnerAuthRoutes(
  userRepo: UserRepository,
  tenantRepo: TenantRepository,
  jwtSecret: string,
  asyncDb?: AsyncSqlDatabase | null,
): Router {
  // latency-1832: manual-JWT gate reads ride the async pool when
  // wired (same SQL/freshness, revocation still next-request); exact
  // sync fallback otherwise. Catch verdicts below are unchanged, so
  // a pool error lands in the same 401/500 the sync throw produced.
  const findUserById = async (id: string) => asyncDb && typeof userRepo.findByIdAsync === 'function'
    ? userRepo.findByIdAsync(asyncDb, id)
    : userRepo.findById(id);
  const findUserByEmail = async (email: string) => asyncDb && typeof userRepo.findByEmailAsync === 'function'
    ? userRepo.findByEmailAsync(asyncDb, email)
    : userRepo.findByEmail(email);
  const router = Router();

  // Trimmed like OWNER_EMAIL and both mail stacks: a whitespace-
  // wrapped paste passed preflight (which trims) and then crash-
  // looped boot on the anchored regex below.
  const OWNER_PASSWORD = (process.env.OWNER_PASSWORD || '').trim();
  if (!OWNER_PASSWORD) {
    throw new Error('OWNER_PASSWORD environment variable is required for owner authentication');
  }
  // No hardcoded fallback identity: the owner account is whoever the
  // operator configures. OWNER_PASSWORD must be a bcrypt hash (see
  // engine/.env.example) — a plaintext value would silently never match
  // comparePasswordAsync, so fail loudly at startup instead.
  // Normalised single mailbox (whitespace/display-name paste forms
  // included); whitespace-only is unset and fails closed at boot
  // like a missing value, malformed shapes never match a login.
  const OWNER_EMAIL = configuredOwnerEmail();
  if (!(process.env.OWNER_EMAIL || '').trim()) {
    throw new Error('OWNER_EMAIL environment variable is required for owner authentication');
  }
  // Full hash shape, not prefix only: a truncated paste, a cost
  // outside 04-31, or junk in the body passed the old prefix check
  // and preflight green while owner login could never succeed
  // (401 forever / bcrypt throw 500) — silent owner lockout.
  if (!isValidBcryptHash(OWNER_PASSWORD)) {
    throw new Error('OWNER_PASSWORD must be a complete bcrypt hash of the owner password (60 chars, $2b$<cost 04-31>$...), not plaintext or a truncated paste (see engine/.env.example)');
  }

  router.post('/login', async (req: Request, res: Response) => {
    try {
      const { email, password } = req.body;

      if (!email || typeof password !== 'string' || !password) {
        return res.status(400).json({ error: 'Email and password required' });
      }

      if (!OWNER_EMAIL || typeof email !== 'string' || email.trim().toLowerCase() !== OWNER_EMAIL) {
        // Same verdict + same bcrypt work as a wrong owner password:
        // a distinct 403 (or an instant return) was an oracle for the
        // platform-owner mailbox — anyone could test candidate
        // addresses against this endpoint until one answered 401.
        await comparePasswordAsync(password, OWNER_PASSWORD).catch(() => false);
        await comparePasswordAsync(password, OWNER_PASSWORD).catch(() => false);
        createContextLogger(logger).info({ email }, 'Owner login failed - invalid credentials');
        return res.status(401).json({ error: 'Invalid credentials' });
      }

      const user = await findUserByEmail(OWNER_EMAIL);
      if (!user) {
        await comparePasswordAsync(password, OWNER_PASSWORD).catch(() => false);
        await comparePasswordAsync(password, OWNER_PASSWORD).catch(() => false);
        createContextLogger(logger).info({ email }, 'Owner login failed - unknown email');
        return res.status(401).json({ error: 'Invalid credentials' });
      }

      // Check owner password (bcrypt) or user's own password. The
      // account-password path requires a verified email: public signup
      // accepts the OWNER_EMAIL address unverified with a caller-chosen
      // password, so without mailbox proof a pre-registered squatter
      // account (fresh deploy, rotated OWNER_EMAIL, deleted owner row)
      // would mint a full owner-panel token. The env OWNER_PASSWORD is
      // the operator recovery credential and stays usable unverified.
      const isOwnerPassword = await comparePasswordAsync(password, OWNER_PASSWORD);
      const isUserPassword = !!user.emailVerified && await comparePasswordAsync(password, user.passwordHash);
      if (!isOwnerPassword && !isUserPassword) {
        createContextLogger(logger).info({ email }, 'Owner login failed - wrong password');
        return res.status(401).json({ error: 'Invalid credentials' });
      }

      const loginUserId = user.id;
      const loginUserName = user.name;

      const token = jwt.sign(
        {
          sub: loginUserId,
          email,
          name: loginUserName,
          tenantId: undefined,
          role: 'owner',
          panel: 'owner',
          tv: user.tokenVersion ?? 0,
        },
        jwtSecret,
        { expiresIn: '24h', algorithm: 'HS256' },
      );

      createContextLogger(logger).info({ email, userId: loginUserId }, 'Owner panel login');

      res.json({
        token,
        user: { id: loginUserId, email, name: loginUserName },
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Owner login failed');
      res.status(500).json({ error: 'Login failed' });
    }
  });

  router.get('/me', async (req: Request, res: Response) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    try {
      const payload = jwt.verify(authHeader.slice(7), jwtSecret, { algorithms: ['HS256'] }) as any;
      if (payload.role !== 'owner' || payload.panel !== 'owner') {
        return res.status(403).json({ error: 'Owner access required' });
      }
      if (!OWNER_EMAIL || typeof payload.email !== 'string' || payload.email.trim().toLowerCase() !== OWNER_EMAIL) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      const user = await findUserById(payload.sub);
      // A deleted owner account must not keep reporting a live identity
      // from stale claims (owner-admin already 401s this token).
      if (!user || (payload.tv ?? 0) !== Number(user.tokenVersion ?? 0)) {
        return res.status(401).json({ error: 'Session revoked', code: 'SESSION_REVOKED' });
      }
      res.json({ id: user.id, email: user.email, name: user.name });
    } catch {
      res.status(401).json({ error: 'Invalid token' });
    }
  });

  return router;
}
