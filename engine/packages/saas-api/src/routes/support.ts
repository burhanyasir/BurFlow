import { Router, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { UserRepository, TenantRepository, ConversationRepository, MessageRepository, SubscriptionRepository, WidgetConfigRepository, TeamMemberRepository, HandoffRequestRepository, LeadRepository, normalizePlanId, isPrivateHostname, type SqlDatabase, type AsyncSqlDatabase, MailerService } from '@conversation-engine/saas-core';
import { createLogger, createContextLogger } from '@conversation-engine/logger';
import { randomBytes } from 'crypto';
import { verifyWidgetToken, checkAllowedOrigin, isServableTenant, isDemoTenantId, isDemoSeedAllowed, checkTokenVersionAsync } from '../middleware/auth';
import { validateEntityId, isValidSessionId } from '../middleware/validate';
import { createRateLimit } from '../middleware/rate-limit';
import { normalizeBillingPeriod, billingPeriodFromBody, approvalPeriodEnd } from '../utils/billing-period';
import { dispatchLeadAlerts, LeadNotificationConfig } from '../services/lead-notifier';
import { requestHandoff } from '../services/handoff-request';
import { widgetHandoffTenantLimiter } from './widget-handoff';
import { configuredOwnerEmail, isConfiguredOwnerEmail } from '../utils/owner-email';

const logger = createLogger('saas-api:support');
function generateId(): string { return randomBytes(16).toString('hex'); }

// Support tickets, payment confirmations, and handoff conversations are
// minted above as 32-char hex (no dashes), so dashed-UUID validation
// rejected every real ID: owner ticket/payment actions always 400'd and
// manual payment approval was dead. Accept the minted format and dashed
// UUIDs (core conversation rows) alike — same fix subscription-requests
// already carries.
const SUPPORT_ID_RE = /^(?:[0-9a-f]{32}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
function validateSupportId(value: unknown, field: string): { field: string; message: string } | null {
  return typeof value === 'string' && SUPPORT_ID_RE.test(value)
    ? null
    : { field, message: 'Must be a valid id' };
}
const VALID_PAYMENT_PLANS = ['free', 'starter', 'pro', 'professional', 'advanced', 'enterprise'];

// security16: this router stored ticket/payment fields with no type or
// length check — an object subject/amount/content reached the DB bind
// and 500'd, a body-cap-sized subject/message was stored verbatim for
// the owner inbox, and screenshotUrl accepted any scheme even though
// the owner inbox renders it as an <img src> (same stored-URL class the
// knowledge-base sourceUrl guard exists for). Caps are generous versus
// the dashboard form; they bound storage/rendering, not real use.
const MAX_SUBJECT_LENGTH = 200;
const MAX_MESSAGE_LENGTH = 10_000;
const MAX_SOURCE_LENGTH = 32;
const MAX_AMOUNT_LENGTH = 32;
const MAX_WALLET_LENGTH = 128;
const MAX_SCREENSHOT_URL_LENGTH = 2048;
const MAX_NOTES_LENGTH = 2000;

/**
 * Payment-proof screenshot URL safe to auto-load as an <img> in the
 * platform owner's inbox (security131): public http(s) only, no
 * embedded credentials, and never a private/loopback/link-local/local
 * host — `http://127.0.0.1:2375/...` or `http://169.254.169.254/...`
 * turned opening a payment into an intranet probe from the owner's
 * browser. A proof the owner can view is hosted publicly by
 * definition. Applied at submit AND when listing, so legacy rows
 * written before the write-side guard (or by another writer) are
 * nulled instead of fetched. Returns the trimmed URL or null.
 */
function publicScreenshotUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  let parsed: URL;
  try { parsed = new URL(value.trim()); } catch { return null; }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    || parsed.username || parsed.password
    || isPrivateHostname(parsed.hostname)) return null;
  return value.trim();
}
// Same bound the aggregated owner inbox already uses; the ticket and
// payment lists returned the whole table in one synchronous read.
const SUPPORT_LIST_LIMIT = 200;

// dash1853: newest-first + LIMIT cut the queue, not history — 200
// newer closed tickets / approved payments pushed the oldest
// still-waiting item out of the owner inbox page, and the FE badges
// (derived from the loaded page) read zero waiting / "All clear"
// while a customer or payment sat unanswered; a pending payment
// hidden that way never gets approved. Waiting items sort first,
// oldest waiting first (the order OwnerInbox already renders), then
// the rest newest-first, so the cap only cuts history. Exact totals
// ship alongside so badges never undercount past the cap.
const TICKET_QUEUE_ORDER = `CASE status WHEN 'open' THEN 0 WHEN 'replied' THEN 1 ELSE 2 END,
  CASE WHEN status = 'open' THEN updated_at ELSE '' END ASC, updated_at DESC, id ASC`;
const PAYMENT_QUEUE_ORDER = `CASE status WHEN 'pending' THEN 0 ELSE 1 END,
  CASE WHEN status = 'pending' THEN created_at ELSE '' END ASC, created_at DESC, id ASC`;

function countRows(db: SqlDatabase, sql: string, args: any[] = []): number {
  const row = db.prepare(sql).get(...args) as any;
  return Number(row?.n) || 0;
}

/** Trimmed string within cap, or null when missing/wrong type/oversized. */
function boundedString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= maxLength ? trimmed : null;
}

/** Optional field: undefined/empty -> '', valid string -> trimmed, else null. */
function optionalBoundedString(value: unknown, maxLength: number): string | null {
  if (value === undefined || value === null || value === '') return '';
  return boundedString(value, maxLength);
}

export function createSupportRoutes(
  userRepo: UserRepository,
  tenantRepo: TenantRepository,
  conversationRepo: ConversationRepository,
  messageRepo: MessageRepository,
  subRepo: SubscriptionRepository,
  widgetConfigRepo: WidgetConfigRepository,
  teamMemberRepo: TeamMemberRepository,
  db: SqlDatabase,
  jwtSecret: string,
  mailer: MailerService,
  // Latency-1753: async pool for the manual-JWT auth reads below
  // (token-version / user / tenant / role). Null/absent = sync fallback.
  asyncDb?: AsyncSqlDatabase | null,
): Router {
  const findUser = async (userId: string) => asyncDb && typeof userRepo.findByIdAsync === 'function'
    ? userRepo.findByIdAsync(asyncDb, userId)
    : userRepo.findById(userId);
  const findTenant = async (tenantId: string) => asyncDb && typeof tenantRepo.findByIdAsync === 'function'
    ? tenantRepo.findByIdAsync(asyncDb, tenantId)
    : tenantRepo.findById(tenantId);
  const roleForUser = async (tenantId: string, userId: string) => asyncDb && typeof tenantRepo.roleForUserAsync === 'function'
    ? tenantRepo.roleForUserAsync(asyncDb, tenantId, userId)
    : tenantRepo.roleForUser(tenantId, userId);
  const findByOwner = async (ownerId: string) => asyncDb && typeof tenantRepo.findByOwnerAsync === 'function'
    ? tenantRepo.findByOwnerAsync(asyncDb, ownerId)
    : tenantRepo.findByOwner(ownerId);
  const router = Router();

  // Auto-create tables if they don't exist (for PostgreSQL where 001 was already applied)
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS support_tickets (
      id TEXT PRIMARY KEY, tenant_id TEXT, user_email TEXT NOT NULL, user_name TEXT,
      subject TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'dashboard', status TEXT DEFAULT 'open',
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
    db.exec(`CREATE TABLE IF NOT EXISTS support_messages (
      id TEXT PRIMARY KEY, ticket_id TEXT NOT NULL,
      sender_type TEXT NOT NULL, sender_email TEXT, content TEXT NOT NULL,
      attachment_url TEXT, created_at TEXT NOT NULL)`);
    db.exec(`CREATE TABLE IF NOT EXISTS payment_confirmations (
      id TEXT PRIMARY KEY, tenant_id TEXT, user_email TEXT NOT NULL, requested_plan TEXT NOT NULL,
      billing_period TEXT DEFAULT 'month', amount TEXT NOT NULL, currency TEXT DEFAULT 'PKR',
      wallet_account TEXT NOT NULL, screenshot_url TEXT, status TEXT DEFAULT 'pending',
      owner_notes TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
    // subscription_requests ships via PG migration 003 only; without this
    // the inbox query and payment approval 500 on SQLite/dev databases.
    db.exec(`CREATE TABLE IF NOT EXISTS subscription_requests (
      id TEXT PRIMARY KEY, tenant_id TEXT, user_email TEXT NOT NULL, user_name TEXT,
      requested_plan TEXT NOT NULL, billing_period TEXT DEFAULT 'monthly',
      status TEXT DEFAULT 'pending', owner_notes TEXT,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_support_tickets_status ON support_tickets(status)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_support_tickets_user ON support_tickets(user_email)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_support_tickets_tenant ON support_tickets(tenant_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_support_tickets_source ON support_tickets(source)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_support_messages_ticket ON support_messages(ticket_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_payment_confirmations_status ON payment_confirmations(status)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_payment_confirmations_tenant ON payment_confirmations(tenant_id)`);
  } catch (err: any) {
    console.error('[support] Failed to ensure tables:', err?.message);
  }

  const ownerOnly = async (req: Request, res: Response, next: Function) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) return res.status(401).json({ error: 'Auth required' });
    try {
      const payload = jwt.verify(authHeader.slice(7), jwtSecret, { algorithms: ['HS256'] }) as any;
      if (payload.role !== 'owner' || payload.panel !== 'owner') return res.status(403).json({ error: 'Owner access required' });
      // Approving a payment activates a paid plan: require the configured
      // platform-owner identity too (mirrors owner-admin); fail closed.
      if (!isConfiguredOwnerEmail(payload.email)) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      // Revocation applies here too (mirrors owner-admin): a password
      // change/logout bumps token_version and must kill this token's
      // payment-approval and inbox access, not just dashboard access.
      const version = await checkTokenVersionAsync(payload, userRepo, asyncDb);
      if (version === 'unavailable') return res.status(503).json({ error: 'Session check unavailable' });
      if (version === 'revoked') return res.status(401).json({ error: 'Session revoked', code: 'SESSION_REVOKED' });
      next();
    } catch { return res.status(401).json({ error: 'Invalid token' }); }
  };

  const userAuth = async (req: Request, res: Response, next: Function) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith('Bearer ')) return res.status(401).json({ error: 'Auth required' });
    try {
      const payload = jwt.verify(authHeader.slice(7), jwtSecret, { algorithms: ['HS256'] }) as any;
      const version = await checkTokenVersionAsync(payload, userRepo, asyncDb);
      if (version === 'unavailable') return res.status(503).json({ error: 'Session check unavailable' });
      if (version === 'revoked') return res.status(401).json({ error: 'Session revoked', code: 'SESSION_REVOKED' });
      req.user = payload;
      next();
    } catch { return res.status(401).json({ error: 'Invalid token' }); }
  };

  // security43: ticket creation had no per-account cap (only the
  // global per-IP budget), so one free account could flood the
  // platform-owner inbox and grow the DB with 10k-char tickets.
  // 10/hour per user is generous for real support use.
  const ticketCreateLimit = createRateLimit({
    windowMs: 3600000,
    max: 10,
    keyFn: (req: Request) => `support-ticket:${req.user?.sub || req.ip || 'unknown'}`,
    message: 'Too many support tickets. Please try again later.',
  });

  // security50: payment confirmations had no per-account cap and no
  // pending dedupe (unlike plan requests), so one free account could
  // bury real payments under unbounded pending rows in the owner
  // inbox. Same generous bucket as ticket creation.
  const paymentConfirmLimit = createRateLimit({
    windowMs: 3600000,
    max: 10,
    keyFn: (req: Request) => `support-payment-confirm:${req.user?.sub || req.ip || 'unknown'}`,
    message: 'Too many payment confirmations. Please try again later.',
  });

  // ─── OWNER: Inbox — aggregated view ─────────────────────────────────
  router.get('/inbox', ownerOnly, (_req: Request, res: Response) => {
    try {
      // Bounded: this owner inbox previously returned every row of three
      // tables in one synchronous bridge read. 200 of each, waiting
      // first (dash1853) so the cap cuts history, never the queue;
      // exact totals ship so nothing is silently truncated.
      const tickets = db.prepare(`SELECT * FROM support_tickets ORDER BY ${TICKET_QUEUE_ORDER} LIMIT ${SUPPORT_LIST_LIMIT}`).all();
      const payments = (db.prepare(`SELECT * FROM payment_confirmations ORDER BY ${PAYMENT_QUEUE_ORDER} LIMIT ${SUPPORT_LIST_LIMIT}`).all() as any[])
        // security131: same stored-screenshot nulling as GET /payments.
        .map(r => ({ ...r, screenshot_url: publicScreenshotUrl(r.screenshot_url) }));
      const subRequests = db.prepare(`SELECT * FROM subscription_requests WHERE status = ? ORDER BY created_at ASC, id ASC LIMIT ${SUPPORT_LIST_LIMIT}`).all('pending');

      res.json({
        tickets, payments, subRequests,
        ticketsTotal: countRows(db, 'SELECT COUNT(*) AS n FROM support_tickets'),
        ticketsWaitingTotal: countRows(db, "SELECT COUNT(*) AS n FROM support_tickets WHERE status = 'open'"),
        paymentsTotal: countRows(db, 'SELECT COUNT(*) AS n FROM payment_confirmations'),
        paymentsWaitingTotal: countRows(db, "SELECT COUNT(*) AS n FROM payment_confirmations WHERE status = 'pending'"),
        subRequestsTotal: countRows(db, "SELECT COUNT(*) AS n FROM subscription_requests WHERE status = 'pending'"),
      });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Inbox load failed');
      res.status(500).json({ error: 'Failed to load inbox' });
    }
  });

  // ─── OWNER: Agent conversations (from all tenants) ────────────────
  router.get('/agent-conversations', ownerOnly, (req: Request, res: Response) => {
    try {
      // Clamp both ends: a negative LIMIT is 'no limit' in SQLite.
      const limit = Math.min(200, Math.max(1, parseInt(req.query.limit as string) || 50));
      const rows = db.prepare(`
        SELECT c.id, c.session_id, c.tenant_id, c.started_at, c.message_count, c.status,
               t.name as tenant_name,
               (SELECT content FROM messages WHERE conversation_id = c.id AND tenant_id = c.tenant_id ORDER BY created_at DESC LIMIT 1) as last_message,
               (SELECT created_at FROM messages WHERE conversation_id = c.id AND tenant_id = c.tenant_id ORDER BY created_at DESC LIMIT 1) as last_message_at
        FROM conversations c
        LEFT JOIN tenants t ON t.id = c.tenant_id
        ORDER BY last_message_at DESC
        LIMIT ?
      `).all(limit);
      // dash1953: exact total like tickets/payments (dash1853) — the
      // panel was guessing truncation from page size, claiming older
      // chats might be hidden even when the page held every chat.
      const total = countRows(db, 'SELECT COUNT(*) AS n FROM conversations');
      res.json({ conversations: rows, total });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed to load conversations' });
    }
  });

  // ─── OWNER: Messages for a conversation ─────────────────────────────
  router.get('/agent-conversations/:convId/messages', ownerOnly, (req: Request, res: Response) => {
    const err = validateEntityId(req.params.convId, 'convId');
    if (err) return res.status(400).json({ error: err.message, field: err.field });
    try {
      const conversation = conversationRepo.findById(req.params.convId);
      if (!conversation) return res.status(404).json({ error: 'Conversation not found' });
      // security95: owner sees every tenant, but only the
      // conversation's own tenant rows belong to its transcript.
      // dash1353: latest window, not page 1 (oldest) — past 100
      // messages the owner replying from the inbox never saw the
      // visitor's latest message. Exact total ships so the cut
      // can be named instead of posing as the whole chat.
      const { messages, total } = messageRepo.listLatestByConversation(req.params.convId, 100, conversation.tenantId);
      res.json({ messages, total });
    } catch (err: any) {
      res.status(500).json({ error: 'Failed' });
    }
  });

  // ─── USER: Create support ticket ────────────────────────────────────
  router.post('/tickets', userAuth, ticketCreateLimit, async (req: Request, res: Response) => {
    try {
      const authHeader = req.headers.authorization!;
      const payload = jwt.verify(authHeader.slice(7), jwtSecret, { algorithms: ['HS256'] }) as any;
      const user = await findUser(payload.sub);
      const tenants = user ? await findByOwner(user.id) : [];
      const tenant = tenants[0];

      const subject = boundedString(req.body?.subject, MAX_SUBJECT_LENGTH);
      const message = boundedString(req.body?.message, MAX_MESSAGE_LENGTH);
      const source = optionalBoundedString(req.body?.source, MAX_SOURCE_LENGTH);
      if (!subject || !message || source === null) {
        return res.status(400).json({ error: 'Subject and message required (subject max 200 chars, message max 10000 chars)' });
      }

      const id = generateId();
      const now = new Date().toISOString();
      db.prepare(
        'INSERT INTO support_tickets (id, tenant_id, user_email, user_name, subject, source, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(id, tenant?.id || null, user?.email || payload.email, user?.name || '', subject, source || 'dashboard', 'open', now, now);

      db.prepare(
        'INSERT INTO support_messages (id, ticket_id, sender_type, sender_email, content, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(generateId(), id, 'user', user?.email || payload.email, message, now);

      createContextLogger(logger).info({ ticketId: id, email: user?.email }, 'Support ticket created');
      res.json({ ok: true, ticketId: id });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Create ticket failed');
      res.status(500).json({ error: 'Failed to create ticket' });
    }
  });

  // ─── List tickets: platform owner sees all, a signed-in user sees
  // only their own (the billing page's "Your messages" list used to hit
  // the owner-only route and always 403). ─────────────────────────────
  router.get('/tickets', userAuth, (req: Request, res: Response) => {
    try {
      const payload = jwt.verify(req.headers.authorization!.slice(7), jwtSecret, { algorithms: ['HS256'] }) as any;
      // Same identity bar as ownerOnly: panel claims alone are not the
      // platform owner (OWNER_EMAIL may have rotated since minting).
      const isPlatformOwner = payload.role === 'owner' && payload.panel === 'owner'
        && isConfiguredOwnerEmail(payload.email);
      const status = (req.query.status as string) || 'all';
      const clauses: string[] = [];
      const args: any[] = [];
      if (!isPlatformOwner) { clauses.push('user_email = ?'); args.push(typeof payload.email === 'string' ? payload.email : ''); }
      if (status !== 'all') { clauses.push('status = ?'); args.push(status); }
      const where = clauses.length ? ` WHERE ${clauses.join(' AND ')}` : '';
      const sql = `SELECT * FROM support_tickets${where} ORDER BY ${TICKET_QUEUE_ORDER} LIMIT ${SUPPORT_LIST_LIMIT}`;
      const rows = db.prepare(sql).all(...args);
      // dash1853: total = exact filtered count; waitingTotal = exact
      // open count in the caller's scope (independent of the status
      // filter) so the owner badge never undercounts past the cap.
      const total = countRows(db, `SELECT COUNT(*) AS n FROM support_tickets${where}`, args);
      const waitingClauses = isPlatformOwner ? [] : ['user_email = ?'];
      const waitingArgs = isPlatformOwner ? [] : [typeof payload.email === 'string' ? payload.email : ''];
      const waitingTotal = countRows(db,
        `SELECT COUNT(*) AS n FROM support_tickets WHERE ${[...waitingClauses, "status = 'open'"].join(' AND ')}`,
        waitingArgs);
      res.json({ tickets: rows, total, waitingTotal });
    } catch (err: any) { res.status(500).json({ error: 'Failed' }); }
  });

  // ─── OWNER: Get ticket messages ─────────────────────────────────────
  router.get('/tickets/:ticketId', ownerOnly, (req: Request, res: Response) => {
    const err = validateEntityId(req.params.ticketId, 'ticketId');
    if (err) return res.status(400).json({ error: err.message, field: err.field });
    try {
      const ticket = db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(req.params.ticketId);
      if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
      // dash2053: latest window, not the whole thread — this was the
      // last unbounded owner-inbox read (every message, up to 10k
      // chars each, in one synchronous payload OwnerInbox rendered
      // in full). Same shape as the visitor transcript (dash1353):
      // newest SUPPORT_LIST_LIMIT messages in thread order, exact
      // total alongside so the panel names the cut. id breaks
      // same-timestamp ties deterministically.
      const total = countRows(db,
        'SELECT COUNT(*) AS n FROM support_messages WHERE ticket_id = ?', [req.params.ticketId]);
      const messages = (db.prepare(
        `SELECT * FROM support_messages WHERE ticket_id = ?
         ORDER BY created_at DESC, id DESC LIMIT ${SUPPORT_LIST_LIMIT}`,
      ).all(req.params.ticketId) as any[]).reverse();
      res.json({ ticket, messages, total });
    } catch (err: any) { res.status(500).json({ error: 'Failed' }); }
  });

  // ─── OWNER: Send message ────────────────────────────────────────────
  router.post('/tickets/:ticketId/messages', ownerOnly, (req: Request, res: Response) => {
    const err = validateEntityId(req.params.ticketId, 'ticketId');
    if (err) return res.status(400).json({ error: err.message, field: err.field });
    try {
      const content = boundedString(req.body?.content, MAX_MESSAGE_LENGTH);
      if (!content) return res.status(400).json({ error: 'Message required (max 10000 chars)' });
      if (!db.prepare('SELECT id FROM support_tickets WHERE id = ?').get(req.params.ticketId)) {
        return res.status(404).json({ error: 'Ticket not found' });
      }
      const now = new Date().toISOString();
      db.prepare(
        'INSERT INTO support_messages (id, ticket_id, sender_type, sender_email, content, created_at) VALUES (?, ?, ?, ?, ?, ?)'
      ).run(generateId(), req.params.ticketId, 'owner', configuredOwnerEmail() || 'support@burflow.com', content, now);
      db.prepare('UPDATE support_tickets SET status = ?, updated_at = ? WHERE id = ?').run('replied', now, req.params.ticketId);
      res.json({ ok: true });
    } catch (err: any) { res.status(500).json({ error: 'Failed' }); }
  });

  // ─── OWNER: Close ticket ────────────────────────────────────────────
  router.post('/tickets/:ticketId/close', ownerOnly, (req: Request, res: Response) => {
    const err = validateEntityId(req.params.ticketId, 'ticketId');
    if (err) return res.status(400).json({ error: err.message, field: err.field });
    try {
      if (!db.prepare('SELECT id FROM support_tickets WHERE id = ?').get(req.params.ticketId)) {
        return res.status(404).json({ error: 'Ticket not found' });
      }
      db.prepare('UPDATE support_tickets SET status = ?, updated_at = ? WHERE id = ?').run('closed', new Date().toISOString(), req.params.ticketId);
      res.json({ ok: true });
    } catch (err: any) { res.status(500).json({ error: 'Failed' }); }
  });

  // ─── USER: Submit payment confirmation ──────────────────────────────
  router.post('/payment-confirm', userAuth, paymentConfirmLimit, async (req: Request, res: Response) => {
    try {
      const authHeader = req.headers.authorization!;
      const payload = jwt.verify(authHeader.slice(7), jwtSecret, { algorithms: ['HS256'] }) as any;
      const user = await findUser(payload.sub);
      // Payment confirmation is a billing action on the claim tenant:
      // owner/admin in the database only (a viewer/support token, or a
      // removed member's stale token, must not submit payments).
      const tenant = payload.tenantId ? await findTenant(payload.tenantId) : null;
      const role = tenant && user ? await roleForUser(tenant.id, user.id) : null;
      if (!tenant || !role || !['owner', 'admin'].includes(role)) {
        return res.status(403).json({ error: 'Insufficient permissions' });
      }

      const rawAmount = req.body?.amount;
      const amount = rawAmount === undefined || rawAmount === null || rawAmount === ''
        ? '0'
        : boundedString(typeof rawAmount === 'number' ? String(rawAmount) : rawAmount, MAX_AMOUNT_LENGTH);
      const walletAccount = optionalBoundedString(req.body?.walletAccount, MAX_WALLET_LENGTH);
      const screenshotUrl = optionalBoundedString(req.body?.screenshotUrl, MAX_SCREENSHOT_URL_LENGTH);
      if (amount === null || walletAccount === null || screenshotUrl === null) {
        return res.status(400).json({ error: 'Invalid amount, walletAccount or screenshotUrl' });
      }
      // Rendered as an <img src> in the owner inbox: public http(s)
      // only, no embedded credentials, no private/local host
      // (security131 — the owner's browser must never be aimed at an
      // intranet address by a customer-submitted proof URL).
      if (screenshotUrl && !publicScreenshotUrl(screenshotUrl)) {
        return res.status(400).json({ error: 'screenshotUrl must be a public http(s) URL' });
      }
      const requestedPlan = typeof req.body.requestedPlan === 'string' ? req.body.requestedPlan : '';
      if (!requestedPlan) return res.status(400).json({ error: 'Plan required' });
      if (!VALID_PAYMENT_PLANS.includes(requestedPlan)) {
        return res.status(400).json({ error: `Invalid plan. Must be one of: ${VALID_PAYMENT_PLANS.join(', ')}` });
      }
      const billingPeriod = billingPeriodFromBody(req.body);
      if (!billingPeriod) return res.status(400).json({ error: 'Invalid billingPeriod. Must be month or year' });

      const id = generateId();
      const now = new Date().toISOString();
      db.prepare(
        'INSERT INTO payment_confirmations (id, tenant_id, user_email, requested_plan, billing_period, amount, currency, wallet_account, screenshot_url, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(id, tenant?.id || null, user?.email || payload.email, normalizePlanId(requestedPlan), billingPeriod, amount, 'PKR', walletAccount || process.env.DEFAULT_WALLET_ACCOUNT || '', screenshotUrl || null, 'pending', now, now);

      createContextLogger(logger).info({ paymentId: id, email: user?.email, plan: requestedPlan }, 'Payment confirmation submitted');
      res.json({ ok: true, paymentId: id, billingPeriod });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Payment confirm failed');
      res.status(500).json({ error: 'Failed' });
    }
  });

  // ─── OWNER: List payments ───────────────────────────────────────────
  router.get('/payments', ownerOnly, (req: Request, res: Response) => {
    try {
      const status = (req.query.status as string) || 'all';
      const sql = status === 'all'
        ? `SELECT * FROM payment_confirmations ORDER BY ${PAYMENT_QUEUE_ORDER} LIMIT ${SUPPORT_LIST_LIMIT}`
        : `SELECT * FROM payment_confirmations WHERE status = ? ORDER BY ${PAYMENT_QUEUE_ORDER} LIMIT ${SUPPORT_LIST_LIMIT}`;
      const rows = (status === 'all' ? db.prepare(sql).all() : db.prepare(sql).all(status)) as any[];
      const total = status === 'all'
        ? countRows(db, 'SELECT COUNT(*) AS n FROM payment_confirmations')
        : countRows(db, 'SELECT COUNT(*) AS n FROM payment_confirmations WHERE status = ?', [status]);
      const waitingTotal = countRows(db, "SELECT COUNT(*) AS n FROM payment_confirmations WHERE status = 'pending'");
      res.json({
        // security131: never hand the owner inbox a stored screenshot
        // URL it would auto-fetch from a private/local host (or with
        // credentials / a scriptable scheme) — legacy rows included.
        payments: rows.map(r => ({
          ...r,
          billing_period: normalizeBillingPeriod(r.billing_period) ?? 'month',
          screenshot_url: publicScreenshotUrl(r.screenshot_url),
        })),
        total, waitingTotal,
      });
    } catch (err: any) { res.status(500).json({ error: 'Failed' }); }
  });

  // ─── OWNER: Approve payment ─────────────────────────────────────────
  router.post('/payments/:id/approve', ownerOnly, (req: Request, res: Response) => {
    const err = validateEntityId(req.params.id, 'id');
    if (err) return res.status(400).json({ error: err.message, field: err.field });
    // Validate notes before touching the row: previously an object
    // notes value activated the plan first and only then failed the
    // DB bind, leaving a 500 with the upgrade already applied.
    const notes = optionalBoundedString(req.body?.notes, MAX_NOTES_LENGTH);
    if (notes === null) return res.status(400).json({ error: 'notes must be a string (max 2000 chars)' });
    try {
      const { id } = req.params;
      const row = db.prepare('SELECT * FROM payment_confirmations WHERE id = ?').get(id) as any;
      if (!row) return res.status(404).json({ error: 'Payment not found' });
      if (row.status !== 'pending') return res.status(400).json({ error: 'Already processed' });

      if (!row.tenant_id || !tenantRepo.findById(row.tenant_id)) {
        return res.status(404).json({ error: 'Tenant not found' });
      }
      if (!VALID_PAYMENT_PLANS.includes(row.requested_plan)) {
        return res.status(400).json({ error: 'Payment requests an unknown plan' });
      }
      const plan = normalizePlanId(row.requested_plan);
      const now = new Date().toISOString();
      // Yearly payments activate for a year, not the old fixed 30 days.
      const periodEnd = approvalPeriodEnd(row.billing_period);

      // Activate plan on tenant — ensure subscription row exists first
      subRepo.init(row.tenant_id, plan as any);
      subRepo.update(row.tenant_id, {
        plan: plan as any,
        status: 'active',
        currentPeriodStart: now,
        currentPeriodEnd: periodEnd,
        trialEnd: null,
        cancelledAt: null,
      });

      db.prepare(
        'UPDATE tenants SET plan = ?, subscription_status = ?, subscription_period_end = ?, updated_at = ? WHERE id = ?'
      ).run(plan, 'active', periodEnd, now, row.tenant_id);

      // Also approve the subscription request if one exists
      db.prepare(
        'UPDATE subscription_requests SET status = ?, updated_at = ? WHERE tenant_id = ? AND status = ?'
      ).run('approved', now, row.tenant_id, 'pending');

      db.prepare(
        'UPDATE payment_confirmations SET status = ?, owner_notes = ?, updated_at = ? WHERE id = ?'
      ).run('approved', notes, now, id);

      createContextLogger(logger).info({ paymentId: id, plan }, 'Payment approved');
      res.json({ ok: true });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Approve payment failed');
      res.status(500).json({ error: 'Failed' });
    }
  });

  // ─── OWNER: Reject payment ──────────────────────────────────────────
  router.post('/payments/:id/reject', ownerOnly, (req: Request, res: Response) => {
    const err = validateEntityId(req.params.id, 'id');
    if (err) return res.status(400).json({ error: err.message, field: err.field });
    const reason = optionalBoundedString(req.body?.reason, MAX_NOTES_LENGTH);
    if (reason === null) return res.status(400).json({ error: 'reason must be a string (max 2000 chars)' });
    try {
      const row = db.prepare('SELECT status FROM payment_confirmations WHERE id = ?').get(req.params.id) as any;
      if (!row) return res.status(404).json({ error: 'Payment not found' });
      if (row.status !== 'pending') return res.status(400).json({ error: 'Already processed' });
      const now = new Date().toISOString();
      db.prepare(
        'UPDATE payment_confirmations SET status = ?, owner_notes = ?, updated_at = ? WHERE id = ?'
      ).run('rejected', reason, now, req.params.id);
      res.json({ ok: true });
    } catch (err: any) { res.status(500).json({ error: 'Failed' }); }
  });

  // ─── WIDGET: Visitor requests human agent ──────────────────────────
  // Same spam class as /api/widget/handoff: each unique session creates
  // a conversation + handoff + tenant alert. Tenant is only known after
  // token verification inside the handler, so the mount limiter keys on
  // IP; 10/min is far above legitimate use. security63: the per-IP
  // bound alone was bypassed by IP rotation, so once the tenant is
  // verified the handler also consumes the SAME per-tenant budget
  // (30/min) as /api/widget/handoff — switching endpoints must not
  // double a tenant's handoff/alert flood budget.
  const requestHumanLimiter = createRateLimit({
    windowMs: 60_000,
    max: 10,
    keyFn: (req) => `request-human:${req.ip || 'unknown'}`,
    message: 'Too many handoff requests. Please wait a moment.',
  });
  router.post('/request-human', requestHumanLimiter, (req: Request, res: Response) => {
    try {
      const { sessionId, message } = req.body || {};
      const bodyTenantId = typeof req.body?.tenantId === 'string' ? req.body.tenantId : undefined;
      if (!sessionId) return res.status(400).json({ error: 'sessionId is required' });
      if (!isValidSessionId(sessionId)) return res.status(400).json({ error: 'sessionId is invalid' });

      // A valid widget token is always required: a tenantId in the body is
      // an unauthenticated claim, and accepting it let anyone create
      // handoff tickets/conversations (and trigger tenant notifications)
      // for any tenant. The token's tenant is authoritative; a body
      // tenantId that resolves to a different tenant is rejected.
      const widgetToken = (req.headers['x-widget-token'] as string) || '';
      if (!widgetToken) return res.status(401).json({ error: 'Widget token required' });
      const origin = req.get('Origin') || req.get('Referer') || undefined;
      const verified = verifyWidgetToken(widgetToken, origin);
      if (!verified) return res.status(401).json({ error: 'Invalid or expired widget token' });
      const tenantRow = tenantRepo.findById(verified.tenantId) || tenantRepo.findBySlug(verified.tenantId);
      if (!tenantRow) return res.status(401).json({ error: 'Invalid or expired widget token' });
      // Same servable/demo gate as chat and handoff: a token minted
      // before suspension must not keep creating handoffs and alerts.
      if (!isServableTenant(tenantRow as any)
        || ((isDemoTenantId(tenantRow.id) || isDemoTenantId((tenantRow as any).slug)) && !isDemoSeedAllowed())) {
        return res.status(403).json({ error: 'Tenant is not active' });
      }
      const tenantId = tenantRow.id;
      if (bodyTenantId && bodyTenantId !== tenantId) {
        const claimed = tenantRepo.findById(bodyTenantId) || tenantRepo.findBySlug(bodyTenantId);
        if (!claimed || claimed.id !== tenantId) {
          return res.status(403).json({ error: 'tenantId does not match widget token' });
        }
      }
      const originCheck = checkAllowedOrigin(widgetConfigRepo, tenantId, req);
      if (!originCheck.ok) return res.status(originCheck.status).json({ error: originCheck.error });

      // security63: consume the shared per-tenant handoff budget only
      // after token/tenant/origin validation, so invalid requests
      // cannot burn a tenant's budget. The limiter is synchronous:
      // it either calls next() or has already sent the 429.
      req.tenantId = tenantId;
      let tenantBudgetOk = false;
      widgetHandoffTenantLimiter(req, res, () => { tenantBudgetOk = true; });
      if (!tenantBudgetOk) return;

      const now = new Date().toISOString();
      const note = typeof message === 'string' && message.trim()
        ? message.trim().slice(0, 2000)
        : "I'd like to talk to a human agent.";

      // Single handoff path (shared with the widget follow-up form):
      // one pending handoff row, takeover state, lead/alert wiring.
      // No separate support ticket — that duplicate was invisible to
      // the agent inbox and action inbox.
      const { handoff, created, conversation } = requestHandoff(
        {
          conversationRepo,
          handoffRepo: new HandoffRequestRepository(db),
          leadRepo: new LeadRepository(db),
          onHandoffCreated: (handoff, conversation) => {
            try {
              // No early return when the widget config row is missing:
              // tenant/team fallback below is exactly for that tenant.
              const wc = widgetConfigRepo.get(tenantId);
              const tenant = tenantRepo.findById(tenantId);
              const tenantSettings: Record<string, unknown> =
                (tenant?.settings && typeof tenant.settings === 'object') ? tenant.settings as any : {};
              const config: LeadNotificationConfig = {
                notificationEmail: wc?.notificationEmail,
                slackWebhookUrl: wc?.slackWebhookUrl
                  || (typeof tenantSettings.slackWebhookUrl === 'string' && tenantSettings.slackWebhookUrl
                    ? tenantSettings.slackWebhookUrl : undefined),
                customWebhookUrl: wc?.customWebhookUrl,
                alertEmails: wc?.alertEmails,
                notifyThreshold: wc?.notifyThreshold,
                emailLeadAlerts: tenantSettings.emailLeadAlerts !== false,
              };
              const teamMembers = teamMemberRepo ? teamMemberRepo.findByTenant(tenantId) : [];
              dispatchLeadAlerts(mailer, {
                config,
                tenantNotificationEmail: tenant?.notificationEmail,
                teamMembers,
                ownerEmail: tenant?.ownerId ? userRepo.findById(tenant.ownerId)?.email : undefined,
                // A human was explicitly requested: never suppressed
                // by the sales-qualified lead-alert threshold.
                bypassThreshold: true,
                lead: {
                  id: handoff.id,
                  tenantId,
                  sessionId,
                  conversationId: conversation.id,
                  // Honest fields only: no invented email/score.
                  name: 'Website Visitor (human requested)',
                  buyingIntent: 'high',
                  source: 'widget_handoff',
                  createdAt: now,
                  updatedAt: now,
                } as any,
                tenantName: tenant?.name || 'Tenant',
                // Never embed the session id: it is a bearer credential
                // inside the tenant (security26/27) and this summary
                // lands in alert email bodies that get forwarded. The
                // handoff/conversation ids identify the thread safely.
                conversationSummary: note.slice(0, 500),
              });
            } catch (err: any) {
              createContextLogger(logger).error({ err, tenantId }, 'Human handoff notification dispatch failed');
            }
          },
        },
        { tenantId, sessionId, message: note },
      );

      if (created) {
        try {
          const msgId = generateId();
          db.prepare(
            'INSERT INTO messages (id, conversation_id, tenant_id, role, content, sequence_number, sender, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
          ).run(msgId, conversation.id, tenantId, 'user', note, (conversation.messageCount || 0) + 1, 'visitor', now);
          db.prepare('UPDATE conversations SET message_count = message_count + 1 WHERE id = ? AND tenant_id = ?').run(conversation.id, tenantId);
        } catch { /* non-critical */ }
      }

      createContextLogger(logger).info(
        { handoffId: handoff.id, created, sessionId, tenantId },
        'Human agent requested from widget',
      );
      res.json({ ok: true, handoffId: handoff.id, ticketId: handoff.id, created });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Request human agent failed');
      res.status(500).json({ error: 'Failed' });
    }
  });

  // ─── OWNER: Reply to agent conversation ──────────────────────────
  router.post('/agent-conversations/:convId/reply', ownerOnly, (req: Request, res: Response) => {
    const err = validateEntityId(req.params.convId, 'convId');
    if (err) return res.status(400).json({ error: err.message, field: err.field });
    try {
      const { convId } = req.params;
      const content = boundedString(req.body?.content, MAX_MESSAGE_LENGTH);
      if (!content) return res.status(400).json({ error: 'Content required (max 10000 chars)' });

      const conv = conversationRepo.findById(convId);
      if (!conv) return res.status(404).json({ error: 'Conversation not found' });

      const msg = messageRepo.create({
        conversationId: conv.id,
        tenantId: conv.tenantId,
        role: 'assistant',
        content,
        sequenceNumber: conv.messageCount + 1,
        sender: 'agent',
      });
      conversationRepo.incrementMessageCount(conv.id, 1, conv.tenantId);

      createContextLogger(logger).info({ convId, contentLength: content.length }, 'Owner replied to conversation');
      res.json({ ok: true, messageId: msg.id });
    } catch (err: any) {
      createContextLogger(logger).error({ err }, 'Reply to conversation failed');
      res.status(500).json({ error: 'Failed' });
    }
  });

  return router;
}
