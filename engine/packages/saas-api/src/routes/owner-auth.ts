import { Router, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { UserRepository, TenantRepository, comparePassword } from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';

const logger = createLogger('saas-api:owner-auth');
// ts-fix: User type has no 'role' field — owner role comes from JWT payload only

export function createOwnerAuthRoutes(
  userRepo: UserRepository,
  tenantRepo: TenantRepository,
  jwtSecret: string,
): Router {
  const router = Router();

  const OWNER_PASSWORD = process.env.OWNER_PASSWORD;
  if (!OWNER_PASSWORD) {
    throw new Error('OWNER_PASSWORD environment variable is required for owner authentication');
  }
  // No hardcoded fallback identity: the owner account is whoever the
  // operator configures. OWNER_PASSWORD must be a bcrypt hash (see
  // engine/.env.example) — a plaintext value would silently never match
  // comparePassword, so fail loudly at startup instead.
  const OWNER_EMAIL = process.env.OWNER_EMAIL;
  if (!OWNER_EMAIL) {
    throw new Error('OWNER_EMAIL environment variable is required for owner authentication');
  }
  if (!/^\$2[aby]\$\d{2}\$/.test(OWNER_PASSWORD)) {
    throw new Error('OWNER_PASSWORD must be a bcrypt hash of the owner password, not plaintext (see engine/.env.example)');
  }

  router.post('/login', (req: Request, res: Response) => {
    try {
      const { email, password } = req.body;

      if (!email || typeof password !== 'string' || !password) {
        return res.status(400).json({ error: 'Email and password required' });
      }

      if (typeof email !== 'string' || email.toLowerCase() !== OWNER_EMAIL.toLowerCase()) {
        return res.status(403).json({ error: 'Forbidden' });
      }

      const user = userRepo.findByEmail(email);
      if (!user) {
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
      const isOwnerPassword = comparePassword(password, OWNER_PASSWORD);
      const isUserPassword = !!user.emailVerified && comparePassword(password, user.passwordHash);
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

  router.get('/me', (req: Request, res: Response) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Not authenticated' });
    }
    try {
      const payload = jwt.verify(authHeader.slice(7), jwtSecret, { algorithms: ['HS256'] }) as any;
      if (payload.role !== 'owner' || payload.panel !== 'owner') {
        return res.status(403).json({ error: 'Owner access required' });
      }
      if (typeof payload.email !== 'string' || payload.email.toLowerCase() !== OWNER_EMAIL.toLowerCase()) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      const user = userRepo.findById(payload.sub);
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
