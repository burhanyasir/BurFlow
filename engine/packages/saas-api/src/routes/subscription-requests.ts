import { Router, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { UserRepository, TenantRepository, SubscriptionRepository, type SqlDatabase, type AsyncSqlDatabase } from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { randomBytes } from 'crypto';
import { normalizeBillingPeriod, billingPeriodFromBody, approvalPeriodEnd } from '../utils/billing-period';
import { isValidEntityId } from '../middleware/validate';
import { checkTokenVersionAsync } from '../middleware/auth';
import { isConfiguredOwnerEmail } from '../utils/owner-email';

const logger = createLogger('saas-api:subscription-requests');

function generateId(): string {
  return randomBytes(16).toString('hex');
}

// Request IDs are minted above as 32-char hex (no dashes); the shared
// entity-ID validator accepts that and dashed UUIDs (legacy rows).
const isValidRequestId = isValidEntityId;

/** Legacy rows stored 'monthly'/'yearly'/'annual'; serve canonical month/year. */
function withCanonicalPeriod<T extends Record<string, any>>(row: T): T {
  if (!row) return row;
  const period = normalizeBillingPeriod(row.billingPeriod ?? row.billing_period) ?? 'month';
  return { ...row, ...(row.billingPeriod !== undefined ? { billingPeriod: period } : {}), ...(row.billing_period !== undefined ? { billing_period: period } : {}) };
}

export function createSubscriptionRequestRoutes(
  userRepo: UserRepository,
  tenantRepo: TenantRepository,
  subRepo: SubscriptionRepository,
  jwtSecret: string,
  db: SqlDatabase,
  // Latency-1753: async pool for the manual-JWT auth reads below
  // (token-version / user / role). Null/absent = exact sync fallback.
  asyncDb?: AsyncSqlDatabase | null,
): Router {
  const findUser = async (userId: string) => asyncDb && typeof userRepo.findByIdAsync === 'function'
    ? userRepo.findByIdAsync(asyncDb, userId)
    : userRepo.findById(userId);
  const roleForUser = async (tenantId: string, userId: string) => asyncDb && typeof tenantRepo.roleForUserAsync === 'function'
    ? tenantRepo.roleForUserAsync(asyncDb, tenantId, userId)
    : tenantRepo.roleForUser(tenantId, userId);
  const router = Router();

  // Table ships via PG migration 003 only — ensure it exists on
  // SQLite/dev too, or every plan request 500s there.
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS subscription_requests (
      id TEXT PRIMARY KEY, tenant_id TEXT, user_email TEXT NOT NULL, user_name TEXT,
      requested_plan TEXT NOT NULL, billing_period TEXT DEFAULT 'monthly',
      status TEXT DEFAULT 'pending', owner_notes TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_subscription_requests_status ON subscription_requests(status)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_subscription_requests_tenant ON subscription_requests(tenant_id)`);
  } catch (err: any) {
    console.error('[subscription-requests] Failed to ensure table:', err?.message);
  }

  // ─── USER: Submit a plan request ─────────────────────────────────────
  // Any authenticated user can request a plan upgrade
  router.post('/request', async (req: Request, res: Response) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader?.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Authentication required' });
      }

      let userId: string;
      let tenantId: string;
      let payload: any;
      try {
        payload = jwt.verify(authHeader.slice(7), jwtSecret, { algorithms: ['HS256'] }) as any;
        userId = payload.sub;
        tenantId = payload.tenantId;
      } catch {
        return res.status(401).json({ error: 'Invalid token' });
      }
      // Manual JWT checks must honour token-version revocation like
      // authMiddleware does; a revoked admin token is not a billing actor.
      const version = await checkTokenVersionAsync(payload, userRepo, asyncDb);
      if (version === 'unavailable') return res.status(503).json({ error: 'Session check unavailable' });
      if (version === 'revoked') return res.status(401).json({ error: 'Session revoked', code: 'SESSION_REVOKED' });

      const { plan } = req.body;
      const VALID = ['starter', 'pro', 'advanced'];
      if (!plan || !VALID.includes(plan)) {
        return res.status(400).json({ error: `Invalid plan. Must be one of: ${VALID.join(', ')}` });
      }
      const billingPeriod = billingPeriodFromBody(req.body);
      if (!billingPeriod) {
        return res.status(400).json({ error: 'Invalid billingPeriod. Must be month or year' });
      }

      const user = await findUser(userId);
      if (!user) return res.status(404).json({ error: 'User not found' });
      // Plan requests are billing actions for the claim tenant: the
      // caller must currently be its owner/admin in the database, not
      // merely hold an old token naming the tenant.
      const role = tenantId ? await roleForUser(tenantId, userId) : null;
      if (!role || !['owner', 'admin'].includes(role)) {
        return res.status(403).json({ error: 'Insufficient permissions' });
      }

      const now = new Date().toISOString();

      // Check for existing pending request
      const existing = db.prepare(
        'SELECT id FROM subscription_requests WHERE tenant_id = ? AND status = ?'
      ).get(tenantId, 'pending') as any;
      if (existing) {
        return res.status(409).json({ error: 'You already have a pending plan request. Wait for the owner to review it.' });
      }

      const id = generateId();
      db.prepare(
        'INSERT INTO subscription_requests (id, tenant_id, user_email, user_name, requested_plan, billing_period, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(id, tenantId, user.email, user.name, plan, billingPeriod, 'pending', now, now);

      createContextLogger(logger).info({ tenantId, email: user.email, plan }, 'Plan request submitted');
      res.json({ ok: true, billingPeriod, message: 'Your plan request has been submitted. The owner will review it shortly.' });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Plan request failed');
      res.status(500).json({ error: 'Failed to submit request' });
    }
  });

  // ─── USER: Check own pending request ─────────────────────────────────
  router.get('/pending', async (req: Request, res: Response) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader?.startsWith('Bearer ')) return res.status(401).json({ error: 'Authentication required' });

      let tenantId: string;
      let userId: string;
      let payload: any;
      try {
        payload = jwt.verify(authHeader.slice(7), jwtSecret, { algorithms: ['HS256'] }) as any;
        tenantId = payload.tenantId;
        userId = payload.sub;
      } catch { return res.status(401).json({ error: 'Invalid token' }); }
      const version = await checkTokenVersionAsync(payload, userRepo, asyncDb);
      if (version === 'unavailable') return res.status(503).json({ error: 'Session check unavailable' });
      if (version === 'revoked') return res.status(401).json({ error: 'Session revoked', code: 'SESSION_REVOKED' });
      // Viewing the pending state is read-only billing info every tenant
      // member sees on the billing page; only submitting is owner/admin.
      const role = tenantId ? await roleForUser(tenantId, userId) : null;
      if (!role) {
        return res.status(403).json({ error: 'Insufficient permissions' });
      }

      const row = db.prepare(
        'SELECT id, requested_plan as "plan", billing_period as "billingPeriod", status, created_at as "createdAt" FROM subscription_requests WHERE tenant_id = ? AND status = ? ORDER BY created_at DESC LIMIT 1'
      ).get(tenantId, 'pending') as any;

      res.json({ request: row ? withCanonicalPeriod(row) : null });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to check pending request' });
    }
  });

  // ─── OWNER: List all requests ────────────────────────────────────────
  const ownerOnly = async (req: Request, res: Response, next: Function) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) return res.status(401).json({ error: 'Authentication required' });
    try {
      const payload = jwt.verify(authHeader.slice(7), jwtSecret, { algorithms: ['HS256'] }) as any;
      if (payload.role !== 'owner' || payload.panel !== 'owner') return res.status(403).json({ error: 'Owner access required' });
      // Approving a request activates a paid plan, so require the configured
      // platform-owner identity too (mirrors owner-admin.ts); fail closed.
      if (!isConfiguredOwnerEmail(payload.email)) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      const version = await checkTokenVersionAsync(payload, userRepo, asyncDb);
      if (version === 'unavailable') return res.status(503).json({ error: 'Session check unavailable' });
      if (version === 'revoked') return res.status(401).json({ error: 'Session revoked', code: 'SESSION_REVOKED' });
      next();
    } catch { return res.status(401).json({ error: 'Invalid token' }); }
  };

  // Bounded like every other owner list: these two shipped the whole
  // table in one synchronous read. Waiting requests come oldest
  // first (the queue the owner works through — same order as the
  // support inbox), history newest first; the exact total ships so
  // the panel names the cut instead of posing as complete.
  const REQUEST_LIST_LIMIT = 200;
  const requestTotal = (where: string, args: any[] = []): number => {
    try {
      return Number((db.prepare(
        `SELECT COUNT(*) AS n FROM subscription_requests${where}`,
      ).get(...args) as any)?.n) || 0;
    } catch { return 0; }
  };

  router.get('/list', ownerOnly, (_req: Request, res: Response) => {
    try {
      const status = (_req.query.status as string) || 'pending';
      const order = status === 'pending' ? 'created_at ASC, id ASC' : 'created_at DESC, id DESC';
      const rows = db.prepare(
        `SELECT * FROM subscription_requests WHERE status = ? ORDER BY ${order} LIMIT ${REQUEST_LIST_LIMIT}`
      ).all(status) as any[];
      res.json({
        requests: rows.map(withCanonicalPeriod),
        total: requestTotal(' WHERE status = ?', [status]),
      });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to list requests' });
    }
  });

  router.get('/all', ownerOnly, (_req: Request, res: Response) => {
    try {
      const rows = db.prepare(
        `SELECT * FROM subscription_requests ORDER BY created_at DESC, id DESC LIMIT ${REQUEST_LIST_LIMIT}`
      ).all() as any[];
      res.json({ requests: rows.map(withCanonicalPeriod), total: requestTotal('') });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to list requests' });
    }
  });

  // ─── OWNER: Approve a request → activate plan ───────────────────────
  router.post('/:id/approve', ownerOnly, (req: Request, res: Response) => {
    try {
      if (!isValidRequestId(req.params.id)) return res.status(400).json({ error: 'Must be a valid request id', field: 'id' });

      const { id } = req.params;
      const row = db.prepare('SELECT * FROM subscription_requests WHERE id = ?').get(id) as any;
      if (!row) return res.status(404).json({ error: 'Request not found' });
      if (row.status !== 'pending') return res.status(400).json({ error: 'Request is not pending' });

      if (!row.tenant_id || !tenantRepo.findById(row.tenant_id)) {
        return res.status(404).json({ error: 'Tenant not found' });
      }
      const now = new Date().toISOString();
      // Yearly requests activate for a year, not the old fixed 30 days.
      const periodEnd = approvalPeriodEnd(row.billing_period);

      // Activate the plan on the tenant — ensure subscription row exists first
      subRepo.init(row.tenant_id, row.requested_plan as any);
      subRepo.update(row.tenant_id, {
        plan: row.requested_plan,
        status: 'active',
        currentPeriodStart: now,
        currentPeriodEnd: periodEnd,
        trialEnd: null,
        cancelledAt: null,
      });
      tenantRepo.update(row.tenant_id, {
        plan: row.requested_plan,
        subscriptionStatus: 'active',
        subscriptionPeriodEnd: periodEnd,
      });

      // Update request status
      db.prepare('UPDATE subscription_requests SET status = ?, updated_at = ? WHERE id = ?').run('approved', now, id);

      createContextLogger(logger).info({ requestId: id, tenantId: row.tenant_id, plan: row.requested_plan }, 'Plan request approved');
      res.json({ ok: true, plan: row.requested_plan, billingPeriod: normalizeBillingPeriod(row.billing_period) ?? 'month', periodEnd });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Approve request failed');
      res.status(500).json({ error: 'Failed to approve request' });
    }
  });

  // ─── OWNER: Reject a request ─────────────────────────────────────────
  router.post('/:id/reject', ownerOnly, (req: Request, res: Response) => {
    try {
      if (!isValidRequestId(req.params.id)) return res.status(400).json({ error: 'Must be a valid request id', field: 'id' });

      const { id } = req.params;
      const row = db.prepare('SELECT status FROM subscription_requests WHERE id = ?').get(id) as any;
      if (!row) return res.status(404).json({ error: 'Request not found' });
      if (row.status !== 'pending') return res.status(400).json({ error: 'Request is not pending' });
      const now = new Date().toISOString();
      db.prepare('UPDATE subscription_requests SET status = ?, owner_notes = ?, updated_at = ? WHERE id = ?')
        .run('rejected', req.body.reason || '', now, id);
      res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to reject request' });
    }
  });

  return router;
}
