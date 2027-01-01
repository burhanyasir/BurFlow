import type { AsyncSqlDatabase, SqlDatabase } from './types';
import { User, Tenant, TenantApiKey, Conversation, Message, ConversationMessageSummary, UsageRecord, TenantSettings, KnowledgeBase, KbDocument, OnboardingProgress, OnboardingStatus, WidgetConfig, RefreshToken, AnalyticsEvent, Subscription, SubscriptionPlan, Invoice, Payment, BillingEvent, PaddleCustomer, UnansweredQuestion, UnansweredQuestionCluster, KnowledgeSuggestion, CitationAnalytics, ConversationInsights, UnansweredQuestionStats, UsageAlert, TeamMember, Invitation, ActivityEvent, AuditLogEntry, EnhancedApiKey, ApiKeyPermission, ApiKeyUsageStats, Webhook, WebhookDelivery, UptimeHistory, SecurityStatus, Incident, ComplianceDocument, DpaDocument, Subprocessor, TopicResponseTemplate, TeamRole, WebhookEvent, SecurityStatusType, IncidentSeverity, IncidentStatus, Lead, QualificationStatus, BuyingIntentLevel, LeadSource, SessionState, SessionNote, InboxPriority, ResolutionKind, INBOX_PRIORITIES, WebsiteScan, ScannedPage, ScanStatus, ScanCrawlMode, ScanSchedule, ScannedPageStatus } from '../types';
import { generateId, hashPassword, generateApiKey, generateApiKeyAsync, isValidBcryptHash, slugify, hashToken, isApiKeyExpired, normalizeApiKeyExpiry } from '../auth';
import { randomBytes } from 'crypto';
import { normalizeAllowedDomains, normalizeDomainEntry } from '../widget/allowed-domains';

const DEFAULT_SETTINGS: TenantSettings = {
  branding: { primaryColor: '#006248', companyName: 'My Company', welcomeMessage: 'Hello! How can I help you today?', offlineMessage: 'We are currently offline. Please leave a message.' },
  safety: { contentFilterThreshold: 'moderate', crisisResponseEnabled: true, piiRedactionMode: 'mask' },
  ai: { systemPrompt: 'You are a helpful customer support assistant.', model: 'gpt-4', temperature: 0.7, maxTokens: 1024, fallbackResponse: 'I apologize, but I am unable to process your request at this time.' },
  widget: { position: 'bottom-right', theme: 'light', autoOpen: false },
};

/**
 * Existence check for tables that only some deployments have (support /
 * subscription-request tables are created lazily by their routes on
 * SQLite and by migrations on PostgreSQL). Checked BEFORE opening a
 * transaction: on PostgreSQL a missing-table error inside a transaction
 * would poison every later statement in it.
 */
function tableExists(db: SqlDatabase, table: string): boolean {
  try {
    if (db.dialect === 'postgres') {
      const row = db.prepare(
        "SELECT 1 AS ok FROM information_schema.tables WHERE table_schema = current_schema() AND table_name = ?"
      ).get(table) as any;
      return !!row;
    }
    const row = db.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?"
    ).get(table) as any;
    return !!row;
  } catch {
    return false;
  }
}

/**
 * Tenant-scope guard (platform-dec30, problem 7): a tenant-scoped
 * repository call with an empty/missing tenantId must throw at the
 * data layer instead of inserting orphan rows (tenant_id='') or
 * silently matching nothing while the caller believes it scoped.
 * Access predicates (hasTenantAccess/roleForUser) are exempt: they
 * already fail closed with false/null. Optional-tenantId legacy
 * id-keyed reads are unchanged (security109 scoping stays opt-in
 * there; callers on public paths pass tenantId).
 */
export function assertTenantId(tenantId: unknown): asserts tenantId is string {
  if (typeof tenantId !== 'string' || tenantId.trim() === '') {
    throw new Error('tenantId is required for tenant-scoped data access');
  }
}

export class UserRepository {
  constructor(private db: SqlDatabase) {}

  // Verification/reset tokens are stored only as SHA-256 hashes (same
  // treatment as refresh tokens): a database leak must not hand out live
  // account-takeover links. Callers pass and receive the raw token only
  // via email; lookups hash before querying. Rows written before this
  // change hold plaintext — lookups fall back to a plaintext match so
  // in-flight links (1h reset / 24h verification) keep working until
  // they expire; every new write is hashed, so plaintext ages out.

  create(data: { email: string; password: string; name: string; verificationToken?: string; verificationTokenExpiry?: string; passwordHash?: string }): User {
    const id = generateId();
    const now = new Date().toISOString();
    // freeze-dec30: request-path callers pre-hash with
    // hashPasswordAsync so signup never freezes the loop on sync
    // bcrypt; a supplied hash must be a real bcrypt hash or the
    // sentinel shape, never plaintext silently stored.
    const passwordHash = data.passwordHash !== undefined
      ? (isValidBcryptHash(data.passwordHash) || data.passwordHash.startsWith('!no-password!')
        ? data.passwordHash
        : (() => { throw new Error('passwordHash must be a bcrypt hash or no-password sentinel'); })())
      : hashPassword(data.password);
    this.db.prepare(
      'INSERT INTO users (id, email, password_hash, name, verification_token, verification_token_expiry, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, data.email.trim().toLowerCase(), passwordHash, data.name, data.verificationToken ? hashToken(data.verificationToken) : null, data.verificationTokenExpiry || null, now, now);
    return this.findById(id)!;
  }

  findById(id: string): User | null {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as any;
    return row ? this.mapRow(row) : null;
  }

  /** Async-pool read: same row, same mapRow as `findById`, off the sync bridge. */
  async findByIdAsync(asyncDb: AsyncSqlDatabase, id: string): Promise<User | null> {
    const row = await asyncDb.get('SELECT * FROM users WHERE id = ?', [id]);
    return row ? this.mapRow(row) : null;
  }

  findByEmail(email: string): User | null {
    // Emails are case-insensitive identifiers: normalize on write (create)
    // and match case-insensitively here so legacy mixed-case rows and
    // Google sign-in (already lowercased) resolve to the same account
    // instead of provisioning a duplicate user + tenant.
    const row = this.db.prepare('SELECT * FROM users WHERE lower(email) = ?').get(email.trim().toLowerCase()) as any;
    return row ? this.mapRow(row) : null;
  }

  /** Async-pool twin of findByEmail (latency-1832): same SQL, same
   *  normalisation, same mapRow — owner login off the sync bridge. */
  async findByEmailAsync(asyncDb: AsyncSqlDatabase, email: string): Promise<User | null> {
    const row = await asyncDb.get('SELECT * FROM users WHERE lower(email) = ?', [email.trim().toLowerCase()]);
    return row ? this.mapRow(row) : null;
  }

  update(id: string, data: Partial<Pick<User, 'name' | 'avatarUrl' | 'emailVerified' | 'passwordHash' | 'googleSub'>> & { verificationToken?: string | null; verificationTokenExpiry?: string | null; resetToken?: string | null; resetTokenExpiry?: string | null; }): User | null {
    const sets: string[] = [];
    const vals: any[] = [];
    if (data.name !== undefined) { sets.push('name = ?'); vals.push(data.name); }
    if (data.avatarUrl !== undefined) { sets.push('avatar_url = ?'); vals.push(data.avatarUrl); }
    if (data.emailVerified !== undefined) { sets.push('email_verified = ?'); vals.push(data.emailVerified ? 1 : 0); }
    if (data.passwordHash !== undefined) { sets.push('password_hash = ?'); vals.push(data.passwordHash); }
    if (data.googleSub !== undefined) { sets.push('google_sub = ?'); vals.push(data.googleSub); }
    if (data.verificationToken !== undefined) { sets.push('verification_token = ?'); vals.push(data.verificationToken ? hashToken(data.verificationToken) : null); }
    if (data.verificationTokenExpiry !== undefined) { sets.push('verification_token_expiry = ?'); vals.push(data.verificationTokenExpiry); }
    if (data.resetToken !== undefined) { sets.push('reset_token = ?'); vals.push(data.resetToken ? hashToken(data.resetToken) : null); }
    if (data.resetTokenExpiry !== undefined) { sets.push('reset_token_expiry = ?'); vals.push(data.resetTokenExpiry); }
    if (sets.length === 0) return this.findById(id);
    sets.push('updated_at = ?');
    vals.push(new Date().toISOString());
    vals.push(id);
    this.db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
    return this.findById(id);
  }

  findByGoogleSub(googleSub: string): User | null {
    const row = this.db.prepare('SELECT * FROM users WHERE google_sub = ?').get(googleSub) as any;
    return row ? this.mapRow(row) : null;
  }

  /**
   * Revoke every outstanding access JWT for the user: tokens carry the
   * token version (`tv`) they were issued with and auth middleware
   * rejects any whose version no longer matches. Call on password
   * rotation/reset, Google link onto an unverified account, and logout.
   * Returns the refreshed user (with the new version) or null.
   */
  incrementTokenVersion(id: string): User | null {
    this.db.prepare(
      'UPDATE users SET token_version = COALESCE(token_version, 0) + 1, updated_at = ? WHERE id = ?'
    ).run(new Date().toISOString(), id);
    return this.findById(id);
  }

  // Hash-only lookup (security20): the former legacy-plaintext fallback
  // also accepted the stored hash itself as the bearer token, so a
  // database leak handed out live verify/reset links and defeated the
  // at-rest hashing. Legacy plaintext rows are long expired (hashing
  // landed 2026-12-09; TTLs are 24h/1h), so no fallback remains.
  findByVerificationToken(token: string): User | null {
    const row = this.db.prepare('SELECT * FROM users WHERE verification_token = ?').get(hashToken(token)) as any;
    return row ? this.mapRow(row) : null;
  }

  findByResetToken(token: string): User | null {
    const row = this.db.prepare('SELECT * FROM users WHERE reset_token = ?').get(hashToken(token)) as any;
    return row ? this.mapRow(row) : null;
  }

  /**
   * Permanently delete the user row and every user-scoped record that
   * does not cascade from it. Owned tenants must be deleted first
   * (tenants.owner_id has no ON DELETE CASCADE — by design, so a user
   * delete can never silently wipe workspaces the caller did not
   * enumerate). Email-keyed tables (support tickets, plan requests,
   * payment confirmations, signup events, pending invitations) hold
   * personal data with no user FK, so they are purged by email here;
   * without this, "delete my account" left the person's name, email
   * and messages behind indefinitely.
   */
  deleteAccount(id: string): boolean {
    const user = this.findById(id);
    if (!user) return false;
    const email = user.email;
    // Resolve existence outside the transaction (see tableExists).
    const optional = [
      'support_tickets', 'support_messages', 'payment_confirmations',
      'subscription_requests', 'signup_events',
    ].filter(t => tableExists(this.db, t));
    const has = (t: string) => optional.includes(t);
    return this.db.transaction(() => {
      if (has('support_messages') && has('support_tickets')) {
        this.db.prepare(
          'DELETE FROM support_messages WHERE ticket_id IN (SELECT id FROM support_tickets WHERE lower(user_email) = lower(?))'
        ).run(email);
      }
      if (has('support_tickets')) {
        this.db.prepare('DELETE FROM support_tickets WHERE lower(user_email) = lower(?)').run(email);
      }
      if (has('payment_confirmations')) {
        this.db.prepare('DELETE FROM payment_confirmations WHERE lower(user_email) = lower(?)').run(email);
      }
      if (has('subscription_requests')) {
        this.db.prepare('DELETE FROM subscription_requests WHERE lower(user_email) = lower(?)').run(email);
      }
      if (has('signup_events')) {
        this.db.prepare('DELETE FROM signup_events WHERE user_id = ? OR lower(email) = lower(?)').run(id, email);
      }
      // Pending invitations addressed to (or sent by) this person carry
      // their email/name in other tenants' workspaces.
      this.db.prepare('DELETE FROM invitations WHERE lower(email) = lower(?) OR invited_by = ?').run(email, id);
      this.db.prepare('DELETE FROM team_members WHERE user_id = ?').run(id);
      this.db.prepare('DELETE FROM refresh_tokens WHERE user_id = ?').run(id);
      const result = this.db.prepare('DELETE FROM users WHERE id = ?').run(id);
      return result.changes > 0;
    })();
  }

  private mapRow(row: any): User {
    return {
      id: row.id, email: row.email, passwordHash: row.password_hash,
      name: row.name, avatarUrl: row.avatar_url, emailVerified: !!row.email_verified,
      googleSub: row.google_sub ?? null, tokenVersion: Number(row.token_version ?? 0),
      verificationToken: row.verification_token, verificationTokenExpiry: row.verification_token_expiry,
      resetToken: row.reset_token, resetTokenExpiry: row.reset_token_expiry,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
}

/**
 * Owned-workspace count cap (security79): workspace creation had no
 * bound — POST /api/tenants and POST /api/agency/workspaces (children
 * are owned by the agency owner) minted a fresh workspace per call
 * behind only the per-IP limiter, and every workspace carries fresh
 * per-tenant allowances (free-plan quotas, API keys, webhooks, team
 * seats, mail budgets), multiplying every per-tenant ceiling from
 * one free account. 20 owned workspaces is far above real use (one
 * business, a few brands, a starting agency roster; same ceiling as
 * the security58 webhook/API-key caps). Enforced synchronously in
 * create() — count and insert have no await between them — so no
 * caller can bypass; routes surface ResourceLimitError as a 400.
 * Deleting a workspace frees a slot. createIdempotent below stays
 * exempt: one deterministic id per user cannot multiply, and Google
 * first-sign-in provisioning must never lock the owner out.
 */
export const MAX_WORKSPACES_PER_OWNER = 20;

export class TenantRepository {
  constructor(private db: SqlDatabase) {}

  countByOwner(ownerId: string): number {
    const row = this.db.prepare(
      'SELECT COUNT(*) as c FROM tenants WHERE owner_id = ?',
    ).get(ownerId) as any;
    return Number(row?.c ?? 0);
  }

  /** Every tenant id — scheduler enumeration (reminder 5-min tick,
   *  autopilot hourly tick). Verbatim SQL the schedulers inlined. */
  listIds(): string[] {
    return (this.db.prepare(TenantRepository.LIST_IDS_SQL).all() as Array<{ id: string }>)
      .map((r) => r.id);
  }

  /** Async-pool twin of listIds (latency-1653): same SQL, same set —
   *  both scheduler ticks enumerated tenants on the sync bridge before
   *  any per-tenant work, so one Neon stall froze visitor chat at the
   *  top of every tick even after the per-tenant scans went async. */
  async listIdsAsync(asyncDb: AsyncSqlDatabase): Promise<string[]> {
    const rows = await asyncDb.query<{ id: string }>(TenantRepository.LIST_IDS_SQL);
    return rows.map((r) => r.id);
  }

  private static readonly LIST_IDS_SQL = 'SELECT id FROM tenants';

  create(data: { name: string; ownerId: string; parentTenantId?: string; customDomain?: string; website?: string; industry?: string; notificationEmail?: string; currency?: string | null }): Tenant {
    if (this.countByOwner(data.ownerId) >= MAX_WORKSPACES_PER_OWNER) {
      throw new ResourceLimitError(
        `An account can own at most ${MAX_WORKSPACES_PER_OWNER} workspaces. Delete an unused workspace before creating another.`,
      );
    }
    return this.insertTenant(data, generateId(), false).tenant;
  }

  /**
   * Create a tenant under a caller-chosen deterministic id, atomically:
   * concurrent callers with the same id produce exactly one row
   * (ON CONFLICT DO NOTHING on the primary key, safe on SQLite and
   * PostgreSQL); losers adopt the winner's row. Used for first-workspace
   * provisioning on Google sign-in, where concurrent first sign-ins
   * previously each created a duplicate workspace.
   */
  createIdempotent(data: { id: string; name: string; ownerId: string; notificationEmail?: string; currency?: string | null }): { tenant: Tenant; created: boolean } {
    return this.insertTenant(data, data.id, true);
  }

  private insertTenant(
    data: { name: string; ownerId: string; parentTenantId?: string; customDomain?: string; website?: string; industry?: string; notificationEmail?: string; currency?: string | null },
    id: string,
    idempotent: boolean,
  ): { tenant: Tenant; created: boolean } {
    const now = new Date().toISOString();
    // Suffix from the id tail: deterministic ids share a common prefix,
    // so a head slice would collide on the unique slug.
    const slug = slugify(data.name) + '-' + id.slice(-6);
    const trialEnds = new Date(Date.now() + 14 * 86400000).toISOString();
    // Persist the onboarding business profile (website + industry) on the
    // tenant itself, and default lead notifications to the owner email so
    // captured leads alert someone from day one. tenants.notification_email
    // already exists in the schema — no migration needed.
    const settings: TenantSettings = {
      ...DEFAULT_SETTINGS,
      branding: { ...DEFAULT_SETTINGS.branding, companyName: data.name },
      business: {
        ...(data.website ? { website: data.website } : {}),
        ...(data.industry ? { industry: data.industry } : {}),
      },
    };
    const result = this.db.prepare(
      `INSERT INTO tenants (id, name, slug, owner_id, trial_ends_at, settings, parent_tenant_id, custom_domain, notification_email, currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)${idempotent ? ' ON CONFLICT (id) DO NOTHING' : ''}`
    ).run(id, data.name, slug, data.ownerId, trialEnds, JSON.stringify(settings), data.parentTenantId || null, data.customDomain || null, data.notificationEmail || null, TenantRepository.normalizeCurrency(data.currency), now, now);
    return { tenant: this.findById(id)!, created: result.changes > 0 };
  }

  /**
   * Idempotently bootstraps a demo tenant row so public demo widgets —
   * e.g. `burflow-saas` on the landing page — can persist conversations
   * before any seed has run. Safe to call on every demo request; becomes a
   * no-op once the row exists. Uses `ON CONFLICT DO NOTHING` so it is safe
   * to rerun on both SQLite and PostgreSQL.
   *
   * Security: the tenant row needs an owner (owner_id NOT NULL FK), but the
   * bootstrap must never create a login-able account. The system user is
   * therefore created unverified with a hash of a random, discarded
   * password — nobody knows a password that matches it, in any
   * environment. (Previously a committed hash for a known password was
   * used, giving anyone with repo access a verified login.)
   *
   * Self-healing: databases bootstrapped by the old code may still hold
   * that placeholder user as verified with the known-password hash. When
   * the default placeholder user is found verified, its password is
   * rotated to a random unknown one and it is unverified, exactly once
   * (afterwards email_verified = 0 and this is a plain lookup). Custom
   * opts identities are never touched.
   */
  ensureDemoTenant(demoTenantId: string, opts?: { demoUserId?: string; demoUserEmail?: string; tenantName?: string }): void {
    const demoUserId = opts?.demoUserId || 'user-burflow-demo';
    const demoUserEmail = opts?.demoUserEmail || 'burflow-demo@internal.local';
    const isDefaultPlaceholder = !opts?.demoUserId && !opts?.demoUserEmail;
    if (isDefaultPlaceholder) {
      const placeholder = this.db.prepare(
        'SELECT email, email_verified FROM users WHERE id = ?'
      ).get(demoUserId) as any;
      if (placeholder && placeholder.email === demoUserEmail && placeholder.email_verified) {
        this.db.prepare(
          'UPDATE users SET password_hash = ?, email_verified = 0, updated_at = ? WHERE id = ?'
        ).run(hashPassword(randomBytes(32).toString('hex')), new Date().toISOString(), demoUserId);
      }
    }
    if (this.findById(demoTenantId)) return;
    const tenantName = opts?.tenantName || 'BurFlow AI';
    const now = new Date().toISOString();
    // Hash of a random password that is immediately discarded: the system
    // user exists only to satisfy the owner FK and can never log in.
    const unusablePasswordHash = hashPassword(randomBytes(32).toString('hex'));
    this.db.transaction(() => {
      this.db.prepare(
        'INSERT INTO users (id, email, password_hash, name, email_verified, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?) ON CONFLICT (id) DO NOTHING'
      ).run(demoUserId, demoUserEmail, unusablePasswordHash, 'BurFlow Demo', now, now);
      this.db.prepare(
        'INSERT INTO tenants (id, name, slug, owner_id, plan, subscription_status, settings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (id) DO NOTHING'
      ).run(demoTenantId, tenantName, demoTenantId, demoUserId, 'free', 'trialing', JSON.stringify(DEFAULT_SETTINGS), now, now);
    })();
  }

  /**
   * True when the user owns the tenant or is a team member of it. Used by
   * the tenant guard to verify JWT tenant claims against the database
   * instead of trusting the claim alone.
   */
  hasTenantAccess(tenantId: string, userId: string): boolean {
    const row = this.db.prepare(
      `SELECT 1 AS ok FROM tenants WHERE id = ? AND owner_id = ?
       UNION ALL
       SELECT 1 AS ok FROM team_members WHERE tenant_id = ? AND user_id = ?
       LIMIT 1`
    ).get(tenantId, userId, tenantId, userId) as any;
    return !!row;
  }

  /** Async-pool twin of hasTenantAccess (latency-1553): same SQL/params,
   *  equally fresh (no cache) — the JWT tenant guard runs it on every
   *  dashboard request, where the sync bridge froze the event loop. */
  async hasTenantAccessAsync(asyncDb: AsyncSqlDatabase, tenantId: string, userId: string): Promise<boolean> {
    const row = await asyncDb.get(
      `SELECT 1 AS ok FROM tenants WHERE id = ? AND owner_id = ?
       UNION ALL
       SELECT 1 AS ok FROM team_members WHERE tenant_id = ? AND user_id = ?
       LIMIT 1`,
      [tenantId, userId, tenantId, userId],
    );
    return !!row;
  }

  /**
   * The user's actual role in a tenant: 'owner' for the tenant owner,
   * otherwise their team_members role, otherwise null. JWTs must carry
   * this value — hardcoding 'owner' at login let viewer/support members
   * invite people, mint API keys, reconfigure the widget and transfer
   * ownership.
   */
  roleForUser(tenantId: string, userId: string): TeamRole | null {
    const tenant = this.db.prepare('SELECT owner_id FROM tenants WHERE id = ?').get(tenantId) as any;
    if (!tenant) return null;
    if (tenant.owner_id === userId) return 'owner';
    const member = this.db.prepare(
      'SELECT role FROM team_members WHERE tenant_id = ? AND user_id = ?'
    ).get(tenantId, userId) as any;
    if (!member?.role) return null;
    // tenants.owner_id is the single source of ownership. A team row
    // claiming 'owner' for anyone else is legacy data (invited/promoted
    // as owner, or a transfer that never updated owner_id) and must not
    // mint a second owner — cap it at admin.
    return member.role === 'owner' ? 'admin' : member.role;
  }

  /** Async-pool twin of roleForUser (latency-1553): same queries/order
   *  and owner-cap, equally fresh — demotion still applies on the very
   *  next request, just without the sync-bridge block. */
  async roleForUserAsync(asyncDb: AsyncSqlDatabase, tenantId: string, userId: string): Promise<TeamRole | null> {
    const tenant = await asyncDb.get('SELECT owner_id FROM tenants WHERE id = ?', [tenantId]) as any;
    if (!tenant) return null;
    if (tenant.owner_id === userId) return 'owner';
    const member = await asyncDb.get(
      'SELECT role FROM team_members WHERE tenant_id = ? AND user_id = ?',
      [tenantId, userId],
    ) as any;
    if (!member?.role) return null;
    return member.role === 'owner' ? 'admin' : member.role;
  }

  findById(id: string): Tenant | null {
    const row = this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(id) as any;
    return row ? this.mapRow(row) : null;
  }

  /**
   * Async-pool read, exact id only. Callers holding a real tenant id
   * (lead notify) must not use findByIdOrSlugAsync: if the tenant row
   * were gone, a slug match on another tenant would alert the wrong
   * workspace. Same row, same mapRow as `findById`.
   */
  async findByIdAsync(asyncDb: AsyncSqlDatabase, id: string): Promise<Tenant | null> {
    const row = await asyncDb.get('SELECT * FROM tenants WHERE id = ?', [id]);
    return row ? this.mapRow(row) : null;
  }

  findBySlug(slug: string): Tenant | null {
    const row = this.db.prepare('SELECT * FROM tenants WHERE slug = ?').get(slug) as any;
    return row ? this.mapRow(row) : null;
  }

  /**
   * Async-pool read (stage 1): id first, then slug — the exact precedence
   * the widget config route used with findById/findBySlug, in one query.
   * Read-only; writes stay on the sync seam until this repository converts.
   */
  async findByIdOrSlugAsync(asyncDb: AsyncSqlDatabase, idOrSlug: string): Promise<Tenant | null> {
    const row = await asyncDb.get(
      'SELECT * FROM tenants WHERE id = ? OR slug = ? ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END LIMIT 1',
      [idOrSlug, idOrSlug, idOrSlug],
    );
    return row ? this.mapRow(row) : null;
  }

  findBySlugLike(pattern: string): Tenant | null {
    const row = this.db.prepare('SELECT * FROM tenants WHERE LOWER(slug) LIKE LOWER(?) LIMIT 1').get(pattern) as any;
    return row ? this.mapRow(row) : null;
  }

  findByNameLike(pattern: string): Tenant | null {
    const row = this.db.prepare('SELECT * FROM tenants WHERE LOWER(name) LIKE LOWER(?) LIMIT 1').get(pattern) as any;
    return row ? this.mapRow(row) : null;
  }

  findByOwner(ownerId: string): Tenant[] {
    // Deterministic oldest-first: callers take [0] as the primary
    // workspace, and an unordered SELECT let Postgres hand back an
    // arbitrary tenant — a multi-workspace owner landed in a newer
    // empty/test workspace instead of their established business
    // (WagBreeze/Dantal, 2027-01-01) with no switcher to escape.
    const rows = this.db.prepare(
      'SELECT * FROM tenants WHERE owner_id = ? ORDER BY created_at ASC, id ASC'
    ).all(ownerId) as any[];
    return rows.map(r => this.mapRow(r));
  }

  /** Async-pool twin of findByOwner (latency-1753): verbatim SQL and
   *  row order, equally fresh — widget/support auth tenant resolution
   *  without the sync-bridge block. */
  async findByOwnerAsync(asyncDb: AsyncSqlDatabase, ownerId: string): Promise<Tenant[]> {
    const rows = await asyncDb.query(
      'SELECT * FROM tenants WHERE owner_id = ? ORDER BY created_at ASC, id ASC', [ownerId]
    ) as any[];
    return rows.map(r => this.mapRow(r));
  }

  /** Tenants the user belongs to as a team member (not owner). */
  findByMember(userId: string): Tenant[] {
    const rows = this.db.prepare(
      'SELECT t.* FROM tenants t JOIN team_members tm ON tm.tenant_id = t.id WHERE tm.user_id = ? ORDER BY tm.created_at ASC'
    ).all(userId) as any[];
    return rows.map(r => this.mapRow(r));
  }

  /** Async-pool twin of findByMember (settings-async jan1): verbatim
   *  SQL and row order, equally fresh — /auth/me workspace list
   *  without the sync-bridge block. */
  async findByMemberAsync(asyncDb: AsyncSqlDatabase, userId: string): Promise<Tenant[]> {
    const rows = await asyncDb.query(
      'SELECT t.* FROM tenants t JOIN team_members tm ON tm.tenant_id = t.id WHERE tm.user_id = ? ORDER BY tm.created_at ASC',
      [userId],
    ) as any[];
    return rows.map(r => this.mapRow(r));
  }

  findSubTenantsByParentId(parentId: string): Tenant[] {
    const rows = this.db.prepare('SELECT * FROM tenants WHERE parent_tenant_id = ? ORDER BY created_at ASC').all(parentId) as any[];
    return rows.map(r => this.mapRow(r));
  }

  findByCustomDomain(domain: string): Tenant | null {
    const row = this.db.prepare('SELECT * FROM tenants WHERE custom_domain = ?').get(domain) as any;
    return row ? this.mapRow(row) : null;
  }

  updateBranding(id: string, data: { customDomain?: string | null; whiteLabelBranding?: Record<string, unknown> }): Tenant | null {
    const sets: string[] = [];
    const vals: any[] = [];
    if (data.customDomain !== undefined) { sets.push('custom_domain = ?'); vals.push(data.customDomain || null); }
    if (data.whiteLabelBranding !== undefined) {
      const current = this.findById(id)?.whiteLabelBranding || {};
      sets.push('white_label_branding = ?');
      vals.push(JSON.stringify({ ...current, ...data.whiteLabelBranding }));
    }
    if (sets.length === 0) return this.findById(id);
    sets.push('updated_at = ?');
    vals.push(new Date().toISOString());
    vals.push(id);
    this.db.prepare(`UPDATE tenants SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
    return this.findById(id);
  }

  list(page = 1, limit = 20): { tenants: Tenant[]; total: number } {
    const total = (this.db.prepare('SELECT COUNT(*) as c FROM tenants').get() as any).c;
    const rows = this.db.prepare('SELECT * FROM tenants ORDER BY created_at DESC LIMIT ? OFFSET ?')
      .all(limit, (page - 1) * limit) as any[];
    return { tenants: rows.map(r => this.mapRow(r)), total };
  }

  update(id: string, data: Partial<Pick<Tenant, 'name' | 'plan' | 'subscriptionStatus' | 'settings' | 'notificationEmail' | 'currency'>> & { paddleCustomerId?: string | null; stripeCustomerId?: string | null; stripeSubscriptionId?: string | null; subscriptionPeriodEnd?: string | null }): Tenant | null {
    const sets: string[] = [];
    const vals: any[] = [];
    if (data.name !== undefined) { sets.push('name = ?'); vals.push(data.name); }
    if (data.plan !== undefined) { sets.push('plan = ?'); vals.push(data.plan); }
    if (data.subscriptionStatus !== undefined) { sets.push('subscription_status = ?'); vals.push(data.subscriptionStatus); }
    if (data.settings !== undefined) { sets.push('settings = ?'); vals.push(JSON.stringify(data.settings)); }
    if (data.notificationEmail !== undefined) { sets.push('notification_email = ?'); vals.push(data.notificationEmail || null); }
    if (data.currency !== undefined) { sets.push('currency = ?'); vals.push(TenantRepository.normalizeCurrency(data.currency)); }
    if (data.paddleCustomerId !== undefined) { sets.push('paddle_customer_id = ?'); vals.push(data.paddleCustomerId); }
    if (data.stripeCustomerId !== undefined) { sets.push('stripe_customer_id = ?'); vals.push(data.stripeCustomerId); }
    if (data.stripeSubscriptionId !== undefined) { sets.push('stripe_subscription_id = ?'); vals.push(data.stripeSubscriptionId); }
    if (data.subscriptionPeriodEnd !== undefined) { sets.push('subscription_period_end = ?'); vals.push(data.subscriptionPeriodEnd); }
    if (sets.length === 0) return this.findById(id);
    sets.push('updated_at = ?');
    vals.push(new Date().toISOString());
    vals.push(id);
    this.db.prepare(`UPDATE tenants SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
    return this.findById(id);
  }

  /**
   * Compare-and-swap merge on the tenant settings JSON blob (same
   * pattern as LeadRepository.mergeLeadMetadata): `mutate` receives
   * the fresh settings and returns the settings to store, or null to
   * abort (guard failed — newer state wins). The write only lands if
   * the stored settings text is still exactly what was read, so a
   * claim made inside `mutate` (e.g. autopilot ROI nextRunAt advance)
   * is atomic against concurrent ticks/processes: exactly one caller
   * sees applied=true. On conflict, re-reads and re-runs `mutate`.
   */
  mergeTenantSettings(
    id: string,
    mutate: (settings: Record<string, any>) => Record<string, any> | null,
    maxAttempts = 3,
  ): { tenant: Tenant | null; applied: boolean } {
    for (let attempt = 0; attempt < Math.max(1, maxAttempts); attempt++) {
      const row = this.db.prepare('SELECT * FROM tenants WHERE id = ?').get(id) as any;
      if (!row) return { tenant: null, applied: false };
      const raw: string | null = row.settings ?? null;
      let parsed: Record<string, any> = {};
      if (raw) {
        try {
          const value = JSON.parse(raw);
          if (value && typeof value === 'object' && !Array.isArray(value)) parsed = value;
        } catch { /* corrupt blob: merge onto {} rather than crash */ }
      }
      const next = mutate(parsed);
      if (next === null) return { tenant: this.mapRow(row), applied: false };
      const result = this.db.prepare(
        `UPDATE tenants SET settings = ?, updated_at = ?
         WHERE id = ?
           AND (settings = ? OR (settings IS NULL AND ? IS NULL))`,
      ).run(JSON.stringify(next), new Date().toISOString(), id, raw, raw);
      if (result.changes > 0) return { tenant: this.findById(id), applied: true };
    }
    return { tenant: this.findById(id), applied: false };
  }

  /**
   * Delete a workspace and ALL of its data. Most tenant tables carry
   * ON DELETE CASCADE, but support tickets/messages, payment
   * confirmations, subscription requests, billing events, connected
   * data sources (encrypted connection strings), their synced
   * records and conversation quality turns (visitor question text)
   * have a bare tenant_id with no FK — deleting only the tenant row
   * left visitor names, emails, messages, payment payloads and
   * database credentials orphaned forever while the privacy policy
   * promised workspace deletion removes the workspace's data
   * (security96 added the last three). Those rows go first, in the same
   * transaction, so a failure cannot half-delete a workspace.
   * (Knowledge-pipeline stores live in a separate SQLite file when
   * the primary db is PostgreSQL; callers purge those via
   * purgeTenantKnowledgePipeline.)
   */
  delete(id: string): boolean {
    const optional = [
      'support_tickets', 'support_messages', 'payment_confirmations',
      'subscription_requests', 'billing_events',
      'tenant_synced_records', 'tenant_data_sources',
      'conversation_quality_turns',
    ].filter(t => tableExists(this.db, t));
    const has = (t: string) => optional.includes(t);
    return this.db.transaction(() => {
      // security145: agency children cascade-delete with the parent
      // (parent_tenant_id ON DELETE CASCADE), but the optional-table
      // purge below only ran for the named id — a deleted client
      // workspace's data-source credentials, synced records, quality
      // turns, tickets and billing rows survived. Collect every
      // descendant BEFORE the delete destroys the parent links
      // (cycle-safe BFS, same shape as collectTenantDeletionIds).
      const deletionIds = [id];
      const seen = new Set(deletionIds);
      for (let i = 0; i < deletionIds.length; i++) {
        let children: Array<{ id: string }> = [];
        try {
          children = this.db.prepare(
            'SELECT id FROM tenants WHERE parent_tenant_id = ?',
          ).all(deletionIds[i]) as Array<{ id: string }>;
        } catch { /* legacy schema without parent_tenant_id */ }
        for (const child of children) {
          if (!seen.has(child.id)) { seen.add(child.id); deletionIds.push(child.id); }
        }
      }
      for (const tenantId of deletionIds) {
        if (has('support_messages') && has('support_tickets')) {
          this.db.prepare(
            'DELETE FROM support_messages WHERE ticket_id IN (SELECT id FROM support_tickets WHERE tenant_id = ?)'
          ).run(tenantId);
        }
        if (has('support_tickets')) {
          this.db.prepare('DELETE FROM support_tickets WHERE tenant_id = ?').run(tenantId);
        }
        if (has('payment_confirmations')) {
          this.db.prepare('DELETE FROM payment_confirmations WHERE tenant_id = ?').run(tenantId);
        }
        if (has('subscription_requests')) {
          this.db.prepare('DELETE FROM subscription_requests WHERE tenant_id = ?').run(tenantId);
        }
        if (has('billing_events')) {
          this.db.prepare('DELETE FROM billing_events WHERE tenant_id = ?').run(tenantId);
        }
        if (has('tenant_synced_records')) {
          this.db.prepare('DELETE FROM tenant_synced_records WHERE tenant_id = ?').run(tenantId);
        }
        if (has('tenant_data_sources')) {
          this.db.prepare('DELETE FROM tenant_data_sources WHERE tenant_id = ?').run(tenantId);
        }
        if (has('conversation_quality_turns')) {
          this.db.prepare('DELETE FROM conversation_quality_turns WHERE tenant_id = ?').run(tenantId);
        }
      }
      const result = this.db.prepare('DELETE FROM tenants WHERE id = ?').run(id);
      return result.changes > 0;
    })();
  }

  /**
   * Stored JSON-object column -> plain object. dashboard1153: a
   * legacy/other-writer row whose settings (or white-label
   * branding) is malformed JSON, a JSON scalar/array, or already
   * an object (jsonb-style drivers) made JSON.parse throw inside
   * mapRow, so every tenant read — Settings load included —
   * 500'd for that workspace forever. Degrade that one column to
   * {} instead of taking the whole tenant row down with it.
   */
  private static parseJsonObject(value: unknown): Record<string, any> {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return value as Record<string, any>;
    }
    if (typeof value !== 'string' || !value) return {};
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  private mapRow(row: any): Tenant {
    return {
      id: row.id, name: row.name, slug: row.slug, ownerId: row.owner_id,
      plan: row.plan, subscriptionStatus: row.subscription_status,
      stripeCustomerId: row.stripe_customer_id, stripeSubscriptionId: row.stripe_subscription_id,
      subscriptionPeriodEnd: row.subscription_period_end || undefined,
      paddleCustomerId: row.paddle_customer_id,
      // Tenant.settings is typed string but has always carried the
      // parsed object at runtime (JSON.parse returned any).
      trialEndsAt: row.trial_ends_at,
      settings: TenantRepository.parseJsonObject(row.settings) as unknown as string,
      parentTenantId: row.parent_tenant_id || undefined,
      customDomain: row.custom_domain || undefined,
      whiteLabelBranding: row.white_label_branding
        ? TenantRepository.parseJsonObject(row.white_label_branding) : undefined,
      notificationEmail: row.notification_email || undefined,
      currency: row.currency || null,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }

  /**
   * Stored form of tenants.currency: uppercase ISO code, or null
   * (unset -> KB detection at answer time). Route validation uses
   * the canonical core-types table; this guard only keeps garbage
   * out of the column if a caller bypasses the route.
   */
  static normalizeCurrency(currency: string | null | undefined): string | null {
    if (typeof currency !== 'string') return null;
    const code = currency.trim().toUpperCase();
    return /^[A-Z]{3}$/.test(code) ? code : null;
  }
}

export class ApiKeyRepository {
  constructor(private db: SqlDatabase) {}

  // Positional signature matches EnhancedApiKeyRepository.create
  // (tenantId, label, role, createdBy, expiresAt, permissions): routes
  // wired with either repository must not have createdBy mistaken for an
  // expiry. createdBy/permissions are accepted for that compatibility;
  // the enhanced repository is the one that persists them.
  create(tenantId: string, label: string, role: TenantApiKey['role'] = 'end-user', _createdBy?: string, expiresAt?: string): { key: string; record: TenantApiKey } {
    const id = generateId();
    const now = new Date().toISOString();
    // Throws on an unparseable expiry: never mint a never-expiring key
    // when the caller asked for an expiring one.
    const normalizedExpiry = normalizeApiKeyExpiry(expiresAt);
    const { raw, prefix, hash, salt } = generateApiKey();
    this.db.prepare(
      'INSERT INTO tenant_api_keys (id, tenant_id, label, key_prefix, key_hash, salt, role, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, tenantId, label, prefix, hash, salt, role, normalizedExpiry, now);
    return { key: raw, record: this.findById(id, tenantId)! };
  }

  // security118: optional tenantId scopes the id-keyed read to the
  // row's own tenant; unscoped legacy/internal callers unchanged.
  findById(id: string, tenantId?: string): TenantApiKey | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM tenant_api_keys WHERE id = ? AND tenant_id = ?').get(id, tenantId)
      : this.db.prepare('SELECT * FROM tenant_api_keys WHERE id = ?').get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  findByTenant(tenantId: string): TenantApiKey[] {
    assertTenantId(tenantId);
    const rows = this.db.prepare('SELECT * FROM tenant_api_keys WHERE tenant_id = ? AND revoked_at IS NULL ORDER BY created_at DESC').all(tenantId) as any[];
    return rows.map(r => this.mapRow(r));
  }

  /**
   * The API-key AUTH lookup (publicChatAuth). Revoked and expired keys are
   * indistinguishable from unknown keys here, so no caller can accidentally
   * authenticate with a dead key by forgetting its own expiry check.
   * Expiry is judged by parsed instant (fail-closed on unparseable values),
   * not lexical string order, so legacy/offset-format rows cannot slip past.
   */
  findByPrefix(prefix: string): TenantApiKey | null {
    const row = this.db.prepare('SELECT * FROM tenant_api_keys WHERE key_prefix = ? AND revoked_at IS NULL').get(prefix) as any;
    if (!row || isApiKeyExpired(row.expires_at)) return null;
    return this.mapRow(row);
  }

  updateLastUsed(id: string, tenantId?: string): void {
    if (tenantId) {
      this.db.prepare('UPDATE tenant_api_keys SET last_used_at = ? WHERE id = ? AND tenant_id = ?')
        .run(new Date().toISOString(), id, tenantId);
      return;
    }
    this.db.prepare('UPDATE tenant_api_keys SET last_used_at = ? WHERE id = ?').run(new Date().toISOString(), id);
  }

  /** Async-pool twin of findByPrefix (latency-1632): verbatim SQL and
   *  the same fail-closed expiry judgement, equally fresh (revoked/
   *  expired still excluded on the very next request, no cache) —
   *  the API-key auth branch runs it per request, where the sync
   *  bridge froze the event loop. */
  async findByPrefixAsync(asyncDb: AsyncSqlDatabase, prefix: string): Promise<TenantApiKey | null> {
    const row = await asyncDb.get('SELECT * FROM tenant_api_keys WHERE key_prefix = ? AND revoked_at IS NULL', [prefix]) as any;
    if (!row || isApiKeyExpired(row.expires_at)) return null;
    return this.mapRow(row);
  }

  /** Async-pool twin of updateLastUsed (latency-1632): verbatim SQL.
   *  This write runs on EVERY API-key-authenticated request, so on
   *  the sync bridge it blocked the loop even when reads were cached. */
  async updateLastUsedAsync(asyncDb: AsyncSqlDatabase, id: string, tenantId?: string): Promise<void> {
    if (tenantId) {
      await asyncDb.run('UPDATE tenant_api_keys SET last_used_at = ? WHERE id = ? AND tenant_id = ?', [new Date().toISOString(), id, tenantId]);
      return;
    }
    await asyncDb.run('UPDATE tenant_api_keys SET last_used_at = ? WHERE id = ?', [new Date().toISOString(), id]);
  }

  revoke(id: string, tenantId?: string): boolean {
    if (tenantId) {
      const result = this.db.prepare('UPDATE tenant_api_keys SET revoked_at = ? WHERE id = ? AND tenant_id = ? AND revoked_at IS NULL')
        .run(new Date().toISOString(), id, tenantId);
      return result.changes > 0;
    }
    const result = this.db.prepare('UPDATE tenant_api_keys SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(new Date().toISOString(), id);
    return result.changes > 0;
  }

  /**
   * Revoke every live key of a tenant (pre-hijack claim purge: keys an
   * unverified squatter minted must not survive the mailbox owner
   * claiming the account). Returns the revoked records so callers can
   * also revoke the synced pipeline copies by prefix + id.
   */
  revokeAllForTenant(tenantId: string): Array<{ id: string; keyPrefix: string }> {
    const live = this.db.prepare(
      'SELECT id, key_prefix FROM tenant_api_keys WHERE tenant_id = ? AND revoked_at IS NULL'
    ).all(tenantId) as any[];
    if (live.length === 0) return [];
    this.db.prepare('UPDATE tenant_api_keys SET revoked_at = ? WHERE tenant_id = ? AND revoked_at IS NULL')
      .run(new Date().toISOString(), tenantId);
    return live.map((r) => ({ id: r.id, keyPrefix: r.key_prefix }));
  }

  private mapRow(row: any): TenantApiKey {
    return {
      id: row.id, tenantId: row.tenant_id, label: row.label,
      keyPrefix: row.key_prefix, keyHash: row.key_hash, salt: row.salt,
      role: row.role, lastUsedAt: row.last_used_at, expiresAt: row.expires_at,
      createdAt: row.created_at, revokedAt: row.revoked_at,
      createdBy: row.created_by, permissions: row.permissions ? JSON.parse(row.permissions) : undefined,
      totalRequests: row.total_requests, updatedAt: row.updated_at,
    };
  }
}

/** Storage bound (security54): conversation tags/notes are JSON
 * arrays on the conversation row, parsed on every dashboard
 * list/read. security52 capped them only in the admin routes
 * (tags 20 x 50 chars, notes 200 x 4000 chars); this repository
 * choke point stored whatever array it was handed, so any other
 * or future caller — or a legacy bloated row re-saved — could
 * grow one row without limit. Enforce the exact route limits
 * here so no caller can bypass them (security53 pattern). Tags
 * keep the caller's first 20 (lead-crm cleanTags order); notes
 * are append-only, so the newest 200 win. Small arrays and the
 * caller's own arrays are never mutated. */
export const MAX_CONVERSATION_TAGS = 20;
export const MAX_CONVERSATION_TAG_LENGTH = 50;
export const MAX_CONVERSATION_NOTES = 200;
export const MAX_CONVERSATION_NOTE_LENGTH = 4000;

export function capConversationTags(tags: string[]): string[] {
  if (!Array.isArray(tags)) return [];
  const clean = tags.filter((t) => typeof t === 'string');
  if (clean.length <= MAX_CONVERSATION_TAGS
    && clean.every((t) => t.length <= MAX_CONVERSATION_TAG_LENGTH)) {
    return tags;
  }
  return clean.slice(0, MAX_CONVERSATION_TAGS)
    .map((t) => t.slice(0, MAX_CONVERSATION_TAG_LENGTH));
}

export function capConversationNotes(notes: SessionNote[]): SessionNote[] {
  if (!Array.isArray(notes)) return [];
  const clean = notes.filter((n) => n && typeof n === 'object');
  if (clean.length <= MAX_CONVERSATION_NOTES
    && clean.every((n) => typeof n.content !== 'string'
      || n.content.length <= MAX_CONVERSATION_NOTE_LENGTH)) {
    return notes;
  }
  return clean.slice(-MAX_CONVERSATION_NOTES).map((n) => (
    typeof n.content === 'string' && n.content.length > MAX_CONVERSATION_NOTE_LENGTH
      ? { ...n, content: n.content.slice(0, MAX_CONVERSATION_NOTE_LENGTH) }
      : n
  ));
}

export class ConversationRepository {
  constructor(private db: SqlDatabase) {}

  create(tenantId: string, sessionId: string): Conversation {
    assertTenantId(tenantId);
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO conversations (id, tenant_id, session_id, started_at, status, session_state) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, tenantId, sessionId, now, 'active', 'ai_managed');
    // No requery: every sync op blocks the event loop in production.
    return { id, tenantId, sessionId, startedAt: now, messageCount: 0, status: 'active', sessionState: 'ai_managed', flagged: false, archived: false, tags: [], notes: [] } as Conversation;
  }

  /** Async-pool mirror of `create`: same INSERT, same no-requery return. */
  async createAsync(asyncDb: AsyncSqlDatabase, tenantId: string, sessionId: string): Promise<Conversation> {
    assertTenantId(tenantId);
    const id = generateId();
    const now = new Date().toISOString();
    await asyncDb.run(
      'INSERT INTO conversations (id, tenant_id, session_id, started_at, status, session_state) VALUES (?, ?, ?, ?, ?, ?)',
      [id, tenantId, sessionId, now, 'active', 'ai_managed'],
    );
    return { id, tenantId, sessionId, startedAt: now, messageCount: 0, status: 'active', sessionState: 'ai_managed', flagged: false, archived: false, tags: [], notes: [] } as Conversation;
  }

  // security109: optional tenantId scopes the id-keyed read to the
  // row's own tenant (sessionId/userId/tags/staff notes of another
  // tenant's conversation must not load before the caller's 404
  // check); unscoped legacy/owner callers unchanged.
  findById(id: string, tenantId?: string): Conversation | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM conversations WHERE id = ? AND tenant_id = ?').get(id, tenantId)
      : this.db.prepare('SELECT * FROM conversations WHERE id = ?').get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  /** Async-pool mirror of `findById` (hunt0753 leads webhook-trigger
   * guard read): same SQL, same mapRow. */
  async findByIdAsync(asyncDb: AsyncSqlDatabase, id: string, tenantId?: string): Promise<Conversation | null> {
    const row = tenantId
      ? await asyncDb.get('SELECT * FROM conversations WHERE id = ? AND tenant_id = ?', [id, tenantId])
      : await asyncDb.get('SELECT * FROM conversations WHERE id = ?', [id]);
    return row ? this.mapRow(row) : null;
  }

  findBySession(tenantId: string, sessionId: string): Conversation | null {
    assertTenantId(tenantId);
    const row = this.db.prepare('SELECT * FROM conversations WHERE tenant_id = ? AND session_id = ?')
      .get(tenantId, sessionId) as any;
    return row ? this.mapRow(row) : null;
  }

  /** Async-pool mirror of `findBySession`: same SQL, same mapRow. */
  async findBySessionAsync(asyncDb: AsyncSqlDatabase, tenantId: string, sessionId: string): Promise<Conversation | null> {
    assertTenantId(tenantId);
    const row = await asyncDb.get(
      'SELECT * FROM conversations WHERE tenant_id = ? AND session_id = ?',
      [tenantId, sessionId],
    );
    return row ? this.mapRow(row) : null;
  }

  /** Batch findById for dashboard enrichment (one query, bounded).
   * security109: optional tenantId scopes the batch in SQL instead
   * of loading foreign conversations to filter them out in JS. */
  findByIds(ids: string[], tenantId?: string): Map<string, Conversation> {
    const out = new Map<string, Conversation>();
    const clean = [...new Set(ids.filter(Boolean))].slice(0, 500);
    if (clean.length === 0) return out;
    const rows = this.db.prepare(
      `SELECT * FROM conversations WHERE id IN (${clean.map(() => '?').join(', ')})${tenantId ? ' AND tenant_id = ?' : ''}`,
    ).all(...clean, ...(tenantId ? [tenantId] : [])) as any[];
    for (const row of rows) out.set(row.id, this.mapRow(row));
    return out;
  }

  /** Batch findBySession within one tenant (one query, bounded). */
  findBySessions(tenantId: string, sessionIds: string[]): Map<string, Conversation> {
    assertTenantId(tenantId);
    const out = new Map<string, Conversation>();
    const ids = [...new Set(sessionIds.filter(Boolean))].slice(0, 500);
    if (ids.length === 0) return out;
    const rows = this.db.prepare(
      `SELECT * FROM conversations WHERE tenant_id = ? AND session_id IN (${ids.map(() => '?').join(', ')})`,
    ).all(tenantId, ...ids) as any[];
    for (const row of rows) if (!out.has(row.session_id)) out.set(row.session_id, this.mapRow(row));
    return out;
  }

  /** Async-pool mirror of `findByIds` (hunt1353 admin lead
   * enrichment): same SQL, same 500 cap, same mapRow. */
  async findByIdsAsync(asyncDb: AsyncSqlDatabase, ids: string[], tenantId?: string): Promise<Map<string, Conversation>> {
    const out = new Map<string, Conversation>();
    const clean = [...new Set(ids.filter(Boolean))].slice(0, 500);
    if (clean.length === 0) return out;
    const rows = await asyncDb.query(
      `SELECT * FROM conversations WHERE id IN (${clean.map(() => '?').join(', ')})${tenantId ? ' AND tenant_id = ?' : ''}`,
      tenantId ? [...clean, tenantId] : clean,
    ) as any[];
    for (const row of rows) out.set(row.id, this.mapRow(row));
    return out;
  }

  /** Async-pool mirror of `findBySessions` (hunt1353): same SQL,
   * same 500 cap, same first-row-per-session rule, same mapRow. */
  async findBySessionsAsync(asyncDb: AsyncSqlDatabase, tenantId: string, sessionIds: string[]): Promise<Map<string, Conversation>> {
    assertTenantId(tenantId);
    const out = new Map<string, Conversation>();
    const ids = [...new Set(sessionIds.filter(Boolean))].slice(0, 500);
    if (ids.length === 0) return out;
    const rows = await asyncDb.query(
      `SELECT * FROM conversations WHERE tenant_id = ? AND session_id IN (${ids.map(() => '?').join(', ')})`,
      [tenantId, ...ids],
    ) as any[];
    for (const row of rows) if (!out.has(row.session_id)) out.set(row.session_id, this.mapRow(row));
    return out;
  }

  /** Shared WHERE/SQL builder so sync/async listByTenant cannot drift. */
  private listByTenantQuery(
    tenantId: string, page: number, limit: number, status?: string, q?: string,
    opts?: { includeLastMessage?: boolean },
  ): { totalSql: string; rowsSql: string; params: any[] } {
    let whereClause = 'WHERE c.tenant_id = ?';
    const params: any[] = [tenantId];
    if (status) {
      whereClause += ' AND c.status = ?';
      params.push(status);
    }
    const term = (q || '').trim().slice(0, 200);
    if (term) {
      // Search message text and session id within this tenant only.
      // LOWER() on both sides keeps matching case-insensitive on
      // PostgreSQL as well as SQLite; LIKE metacharacters are escaped
      // so a literal % or _ in the query cannot widen the match.
      // security91: the EXISTS is tenant-scoped too — a planted
      // cross-tenant message row inside this tenant's conversation
      // must not make it match the other tenant's text.
      const pattern = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
      whereClause += ` AND (LOWER(c.session_id) LIKE LOWER(?) ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM messages sm WHERE sm.conversation_id = c.id AND sm.tenant_id = c.tenant_id AND LOWER(sm.content) LIKE LOWER(?) ESCAPE '\\'))`;
      params.push(pattern, pattern);
    }
    // security91: the last_message subquery drags the full
    // latest-message body of every row into JS. The heavy
    // consumers (autopilot loadEntries paging 5,000, the
    // analytics scan, admin sessions, count-only callers)
    // never read it, so they opt out; the staff list and
    // export keep it. Either way the subquery is
    // tenant-scoped: a planted cross-tenant row never
    // becomes this tenant's lastMessage.
    const lastMessageSelect = opts?.includeLastMessage === false
      ? ''
      : `, (SELECT m.content FROM messages m WHERE m.conversation_id = c.id AND m.tenant_id = c.tenant_id ORDER BY m.sequence_number DESC LIMIT 1) as last_message`;
    return {
      totalSql: `SELECT COUNT(*) as c FROM conversations c ${whereClause}`,
      rowsSql: `SELECT c.*${lastMessageSelect} FROM conversations c ${whereClause} ORDER BY c.started_at DESC LIMIT ? OFFSET ?`,
      params: [...params, limit, (page - 1) * limit],
    };
  }

  listByTenant(
    tenantId: string, page = 1, limit = 20, status?: string, q?: string,
    opts?: { includeLastMessage?: boolean },
  ): { conversations: (Conversation & { lastMessage?: string })[]; total: number } {
    const { totalSql, rowsSql, params } = this.listByTenantQuery(tenantId, page, limit, status, q, opts);
    const total = (this.db.prepare(totalSql).get(...params.slice(0, -2)) as any).c;
    const rows = this.db.prepare(rowsSql).all(...params) as any[];
    return { conversations: rows.map(r => ({ ...this.mapRow(r), lastMessage: r.last_message || undefined })), total };
  }

  /** Async-pool mirror of `listByTenant` (hunt1553 autopilot
   * loadEntries paging): same SQL builder, same ordering, same
   * lastMessage opt-out, same mapRow. */
  async listByTenantAsync(
    asyncDb: AsyncSqlDatabase,
    tenantId: string, page = 1, limit = 20, status?: string, q?: string,
    opts?: { includeLastMessage?: boolean },
  ): Promise<{ conversations: (Conversation & { lastMessage?: string })[]; total: number }> {
    const { totalSql, rowsSql, params } = this.listByTenantQuery(tenantId, page, limit, status, q, opts);
    const totalRow = await asyncDb.get(totalSql, params.slice(0, -2)) as any;
    const rows = await asyncDb.query(rowsSql, params) as any[];
    return {
      conversations: rows.map(r => ({ ...this.mapRow(r), lastMessage: r.last_message || undefined })),
      total: totalRow.c,
    };
  }

  /**
   * Period-started conversations over the newest `scanLimit`
   * window (security88): the ROI consumers read entries only
   * for conversations started in the report period
   * (buildRoiReport filters on startedAt first), yet paging
   * the newest 5,000 conversations and batch-loading up to
   * 500 messages for each was pure burn on a cold tenant.
   * Only rows inside the same window the paged scan read
   * (security83/85/86/87 window join) with started_at at or
   * after the report's exact cutoff cross into JS — started_at
   * is written as ISO text by the only insert path, so the
   * string cutoff is the JS Date cutoff, and buildRoiReport
   * re-applies it exact. `scanned` is the window size the
   * period filter considered, exactly what the paged scan
   * reported, so scan/truncated stay identical; a
   * conversation older than the window counts for nothing,
   * exactly as the full scan. Tenant-scoped throughout.
   */
  private static readonly PERIOD_WINDOW_SQL = `SELECT c.* FROM conversations c
       JOIN (
         SELECT id FROM conversations
         WHERE tenant_id = ?
         ORDER BY started_at DESC
         LIMIT ?
       ) AS conversation_window ON conversation_window.id = c.id
       WHERE c.tenant_id = ? AND c.started_at >= ?
       ORDER BY c.started_at DESC`;

  listPeriodInWindow(
    tenantId: string,
    scanLimit: number,
    cutoffIso: string,
  ): { conversations: Conversation[]; total: number; scanned: number } {
    const total = (this.db.prepare('SELECT COUNT(*) as c FROM conversations WHERE tenant_id = ?').get(tenantId) as any).c;
    const rows = this.db.prepare(ConversationRepository.PERIOD_WINDOW_SQL)
      .all(tenantId, scanLimit, tenantId, cutoffIso) as any[];
    return {
      conversations: rows.map((r) => this.mapRow(r)),
      total,
      scanned: Math.min(total, scanLimit),
    };
  }

  /** Async-pool mirror of `listPeriodInWindow` (hunt1553): same
   * window SQL, same total/scanned shaping. */
  async listPeriodInWindowAsync(
    asyncDb: AsyncSqlDatabase,
    tenantId: string,
    scanLimit: number,
    cutoffIso: string,
  ): Promise<{ conversations: Conversation[]; total: number; scanned: number }> {
    const totalRow = await asyncDb.get(
      'SELECT COUNT(*) as c FROM conversations WHERE tenant_id = ?', [tenantId],
    ) as any;
    const rows = await asyncDb.query(
      ConversationRepository.PERIOD_WINDOW_SQL, [tenantId, scanLimit, tenantId, cutoffIso],
    ) as any[];
    return {
      conversations: rows.map((r) => this.mapRow(r)),
      total: totalRow.c,
      scanned: Math.min(totalRow.c, scanLimit),
    };
  }

  // security100: optional tenantId scopes each id-keyed conversation
  // write to the row's own tenant (another tenant's conversation id
  // must not be ended/escalated/taken over/flagged/inflated, nor read
  // back through the return value); unscoped legacy callers unchanged.
  private findByIdScoped(id: string, tenantId?: string): Conversation | null {
    if (!tenantId) return this.findById(id);
    const row = this.db.prepare('SELECT * FROM conversations WHERE id = ? AND tenant_id = ?').get(id, tenantId) as any;
    return row ? this.mapRow(row) : null;
  }

  endConversation(id: string, tenantId?: string): Conversation | null {
    const scope = tenantId ? ' AND tenant_id = ?' : '';
    this.db.prepare(`UPDATE conversations SET ended_at = ?, status = ? WHERE id = ?${scope}`)
      .run(new Date().toISOString(), 'ended', id, ...(tenantId ? [tenantId] : []));
    return this.findByIdScoped(id, tenantId);
  }

  /**
   * Active (non-ended) conversations for the agent inbox, enriched with the
   * last message content and its timestamp for last-activity sorting.
   */
  listActiveByTenant(tenantId: string, limit = 50): (Conversation & { lastMessage?: string; lastActivityAt?: string })[] {
    // NOTE: the ORDER BY repeats the last-message subquery instead of
    // referencing the `last_activity_at` output alias — PostgreSQL cannot
    // resolve an output alias inside an ORDER BY expression (SQLite can), so
    // the alias form would fail on the PG backend.
    // security93: all three subqueries are tenant-scoped (the
    // security91 pattern) — a planted cross-tenant message row
    // inside this tenant's active conversation must not become
    // its lastMessage/lastActivityAt in the agent inbox, nor
    // float it up the last-activity ordering.
    const rows = this.db.prepare(
      `SELECT c.*,
        (SELECT m.content FROM messages m WHERE m.conversation_id = c.id AND m.tenant_id = c.tenant_id ORDER BY m.sequence_number DESC LIMIT 1) as last_message,
        (SELECT m.created_at FROM messages m WHERE m.conversation_id = c.id AND m.tenant_id = c.tenant_id ORDER BY m.sequence_number DESC LIMIT 1) as last_activity_at
       FROM conversations c
       WHERE c.tenant_id = ? AND c.status = 'active'
       ORDER BY COALESCE(
         (SELECT m.created_at FROM messages m WHERE m.conversation_id = c.id AND m.tenant_id = c.tenant_id ORDER BY m.sequence_number DESC LIMIT 1),
         c.started_at
       ) DESC
       LIMIT ?`
    ).all(tenantId, limit) as any[];
    return rows.map(r => ({ ...this.mapRow(r), lastMessage: r.last_message || undefined, lastActivityAt: r.last_activity_at || undefined }));
  }

  incrementMessageCount(id: string, amount = 1, tenantId?: string): void {
    // One UPDATE for a user+assistant pair (amount=2): the chat route
    // previously awaited two sequential increments per turn, doubling
    // DB round-trips (or sync-bridge blocks) for the same row.
    const n = Number.isInteger(amount) && amount > 0 ? amount : 1;
    const scope = tenantId ? ' AND tenant_id = ?' : '';
    this.db.prepare(`UPDATE conversations SET message_count = message_count + ? WHERE id = ?${scope}`)
      .run(n, id, ...(tenantId ? [tenantId] : []));
  }

  /** Async-pool mirror of `incrementMessageCount`: same UPDATE. */
  async incrementMessageCountAsync(asyncDb: AsyncSqlDatabase, id: string, amount = 1, tenantId?: string): Promise<void> {
    const n = Number.isInteger(amount) && amount > 0 ? amount : 1;
    const scope = tenantId ? ' AND tenant_id = ?' : '';
    await asyncDb.run(
      `UPDATE conversations SET message_count = message_count + ? WHERE id = ?${scope}`,
      tenantId ? [n, id, tenantId] : [n, id],
    );
  }

  updateStatus(id: string, status: string, tenantId?: string): Conversation | null {
    const scope = tenantId ? ' AND tenant_id = ?' : '';
    const tail = tenantId ? [tenantId] : [];
    if (status === 'ended' || status === 'escalated') {
      this.db.prepare(`UPDATE conversations SET status = ?, ended_at = ? WHERE id = ?${scope}`)
        .run(status, new Date().toISOString(), id, ...tail);
    } else {
      this.db.prepare(`UPDATE conversations SET status = ? WHERE id = ?${scope}`).run(status, id, ...tail);
    }
    return this.findByIdScoped(id, tenantId);
  }

  /**
   * Transitions the session state machine for a conversation.
   * 'human_takeover' records the assigned agent + takeover timestamp
   * (and last_takeover_at, dash1253); any other state clears the
   * assignment and current takeover timestamp but keeps
   * last_takeover_at, so historical handoff counts survive release.
   */
  setSessionState(id: string, state: SessionState, agentId?: string, tenantId?: string): Conversation | null {
    const now = new Date().toISOString();
    const scope = tenantId ? ' AND tenant_id = ?' : '';
    const tail = tenantId ? [tenantId] : [];
    if (state === 'human_takeover') {
      this.db.prepare(
        `UPDATE conversations SET session_state = ?, assigned_agent_id = ?, takeover_at = ?, last_takeover_at = ? WHERE id = ?${scope}`
      ).run(state, agentId || null, now, now, id, ...tail);
    } else {
      this.db.prepare(
        `UPDATE conversations SET session_state = ?, assigned_agent_id = NULL, takeover_at = NULL WHERE id = ?${scope}`
      ).run(state, id, ...tail);
    }
    return this.findByIdScoped(id, tenantId);
  }

  /**
   * Partial update for session-management fields (flag, archive, tags, notes,
   * agent assignment). Only the provided fields are written.
   */
  updateSessionMeta(
    id: string,
    data: { status?: Conversation['status']; assignedAgentId?: string | null; flagged?: boolean; archived?: boolean; tags?: string[]; notes?: SessionNote[]; priority?: InboxPriority; snoozedUntil?: string | null; resolvedAt?: string | null; resolution?: ResolutionKind | null; resolvedBy?: string | null },
    tenantId?: string,
  ): Conversation | null {
    const sets: string[] = ['updated_at = ?'];
    const vals: any[] = [new Date().toISOString()];
    if (data.status !== undefined) {
      sets.push('status = ?');
      vals.push(data.status);
      if (data.status === 'ended') { sets.push('ended_at = ?'); vals.push(new Date().toISOString()); }
    }
    if (data.assignedAgentId !== undefined) { sets.push('assigned_agent_id = ?'); vals.push(data.assignedAgentId); }
    if (data.flagged !== undefined) { sets.push('flagged = ?'); vals.push(data.flagged ? 1 : 0); }
    if (data.archived !== undefined) { sets.push('archived = ?'); vals.push(data.archived ? 1 : 0); }
    if (data.tags !== undefined) { sets.push('tags = ?'); vals.push(JSON.stringify(capConversationTags(data.tags))); }
    if (data.notes !== undefined) { sets.push('notes = ?'); vals.push(JSON.stringify(capConversationNotes(data.notes))); }
    if (data.priority !== undefined) { sets.push('priority = ?'); vals.push(INBOX_PRIORITIES.includes(data.priority) ? data.priority : 'normal'); }
    if (data.snoozedUntil !== undefined) { sets.push('snoozed_until = ?'); vals.push(data.snoozedUntil); }
    if (data.resolvedAt !== undefined) { sets.push('resolved_at = ?'); vals.push(data.resolvedAt); }
    if (data.resolution !== undefined) { sets.push('resolution = ?'); vals.push(data.resolution); }
    if (data.resolvedBy !== undefined) { sets.push('resolved_by = ?'); vals.push(data.resolvedBy); }
    if (sets.length === 1) return this.findByIdScoped(id, tenantId);
    vals.push(id);
    const scope = tenantId ? ' AND tenant_id = ?' : '';
    if (tenantId) vals.push(tenantId);
    this.db.prepare(`UPDATE conversations SET ${sets.join(', ')} WHERE id = ?${scope}`).run(...vals);
    return this.findByIdScoped(id, tenantId);
  }

  countTakeovers(tenantId: string): number {
    assertTenantId(tenantId);
    return (this.db.prepare(
      "SELECT COUNT(*) as c FROM conversations WHERE tenant_id = ? AND session_state = 'human_takeover'"
    ).get(tenantId) as any)?.c || 0;
  }

  /**
   * Conversations currently held by a specific agent (session_state =
   * 'human_takeover'). Used for seamless handback when the agent disconnects.
   */
  listTakeoversByAgent(tenantId: string, agentId: string): Conversation[] {
    assertTenantId(tenantId);
    const rows = this.db.prepare(
      "SELECT * FROM conversations WHERE tenant_id = ? AND assigned_agent_id = ? AND session_state = 'human_takeover'"
    ).all(tenantId, agentId) as any[];
    return rows.map(r => this.mapRow(r));
  }

  /**
   * Distinct visitor sessions that have chatted with this tenant
   * (dash0753). This counted DISTINCT user_id, but no writer ever
   * sets conversations.user_id — create/createAsync record only
   * session_id — so it was always 0 and the usage route's +1/floor
   * turned it into an invented constant 1 for every tenant.
   * session_id is NOT NULL on every conversation and is the visitor
   * identity the system actually records.
   */
  countActiveUsers(tenantId: string): number {
    assertTenantId(tenantId);
    return (this.db.prepare(
      'SELECT COUNT(DISTINCT session_id) as c FROM conversations WHERE tenant_id = ?'
    ).get(tenantId) as any)?.c || 0;
  }

  countByMonth(tenantId: string): Array<{ month: string; count: number }> {
    const rows = this.db.prepare(
      "SELECT substr(started_at, 1, 7) as month, COUNT(*) as count FROM conversations WHERE tenant_id = ? GROUP BY month ORDER BY month"
    ).all(tenantId) as any[];
    return rows.map(r => ({ month: r.month, count: r.count }));
  }

  /**
   * Delete one conversation and everything derived from it (visitor
   * erasure): messages cascade by FK, but handoff requests and
   * unanswered questions reference the conversation with no FK and
   * carry the visitor's own words, so they are removed explicitly.
   * Leads captured in the conversation are the workspace owner's
   * records and are deleted separately (DELETE /leads/:id).
   */
  delete(id: string, tenantId: string): boolean {
    assertTenantId(tenantId);
    const optional = ['handoff_requests', 'unanswered_questions']
      .filter(t => tableExists(this.db, t));
    // handoff_requests has no conversation_id column in the migrated
    // schema; it keys the visitor by session, like the conversation.
    const sessionId = (this.db.prepare(
      'SELECT session_id FROM conversations WHERE id = ? AND tenant_id = ?'
    ).get(id, tenantId) as any)?.session_id as string | undefined;
    return this.db.transaction(() => {
      if (optional.includes('unanswered_questions')) {
        this.db.prepare('DELETE FROM unanswered_questions WHERE conversation_id = ? AND tenant_id = ?').run(id, tenantId);
      }
      if (optional.includes('handoff_requests') && sessionId) {
        this.db.prepare('DELETE FROM handoff_requests WHERE session_id = ? AND tenant_id = ?').run(sessionId, tenantId);
      }
      this.db.prepare('DELETE FROM messages WHERE conversation_id = ? AND tenant_id = ?').run(id, tenantId);
      const result = this.db.prepare('DELETE FROM conversations WHERE id = ? AND tenant_id = ?').run(id, tenantId);
      return result.changes > 0;
    })();
  }

  private mapRow(row: any): Conversation {
    return {
      id: row.id, tenantId: row.tenant_id, sessionId: row.session_id,
      userId: row.user_id, startedAt: row.started_at, endedAt: row.ended_at,
      messageCount: row.message_count, status: row.status,
      sessionState: row.session_state || 'ai_managed',
      assignedAgentId: row.assigned_agent_id || undefined,
      takeoverAt: row.takeover_at || undefined,
      lastTakeoverAt: row.last_takeover_at || undefined,
      flagged: !!row.flagged,
      archived: !!row.archived,
      tags: row.tags ? JSON.parse(row.tags) : [],
      notes: row.notes ? JSON.parse(row.notes) : [],
      priority: INBOX_PRIORITIES.includes(row.priority) ? row.priority : 'normal',
      snoozedUntil: row.snoozed_until || undefined,
      resolvedAt: row.resolved_at || undefined,
      resolution: row.resolution === 'ai' || row.resolution === 'human' ? row.resolution : undefined,
      resolvedBy: row.resolved_by || undefined,
    };
  }
}

export class MessageRepository {
  constructor(private db: SqlDatabase) {}

  create(data: { conversationId: string; tenantId: string; role: Message['role']; content: string; sequenceNumber: number; tokenCount?: number; latencyMs?: number; safetyFlags?: string[]; sender?: 'agent' | 'bot'; idempotencyKey?: string }): Message {
    assertTenantId(data.tenantId);
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO messages (id, conversation_id, tenant_id, role, content, sequence_number, token_count, latency_ms, safety_flags, sender, idempotency_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, data.conversationId, data.tenantId, data.role, data.content, data.sequenceNumber, data.tokenCount || null, data.latencyMs || null, data.safetyFlags ? JSON.stringify(data.safetyFlags) : null, data.sender || null, data.idempotencyKey || null, now);
    return { id, conversationId: data.conversationId, tenantId: data.tenantId, role: data.role, content: data.content, sequenceNumber: data.sequenceNumber, tokenCount: data.tokenCount, latencyMs: data.latencyMs, safetyFlags: data.safetyFlags, sender: data.sender, createdAt: now } as Message;
  }

  /** Async-pool mirror of `create`: same INSERT, same no-requery return. */
  async createAsync(asyncDb: AsyncSqlDatabase, data: { conversationId: string; tenantId: string; role: Message['role']; content: string; sequenceNumber: number; tokenCount?: number; latencyMs?: number; safetyFlags?: string[]; sender?: 'agent' | 'bot'; idempotencyKey?: string }): Promise<Message> {
    assertTenantId(data.tenantId);
    const id = generateId();
    const now = new Date().toISOString();
    await asyncDb.run(
      'INSERT INTO messages (id, conversation_id, tenant_id, role, content, sequence_number, token_count, latency_ms, safety_flags, sender, idempotency_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, data.conversationId, data.tenantId, data.role, data.content, data.sequenceNumber, data.tokenCount || null, data.latencyMs || null, data.safetyFlags ? JSON.stringify(data.safetyFlags) : null, data.sender || null, data.idempotencyKey || null, now],
    );
    return { id, conversationId: data.conversationId, tenantId: data.tenantId, role: data.role, content: data.content, sequenceNumber: data.sequenceNumber, tokenCount: data.tokenCount, latencyMs: data.latencyMs, safetyFlags: data.safetyFlags, sender: data.sender, createdAt: now } as Message;
  }

  findById(id: string, tenantId?: string): Message | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM messages WHERE id = ? AND tenant_id = ?').get(id, tenantId)
      : this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  /**
   * Stored AI replies in [sinceIso, untilIso) (dash0853). Human
   * operator replies share role='assistant' but carry
   * sender='agent'; AI writers leave sender null or 'bot'. This is
   * the recorded-reply count — deliberately not the usage meter,
   * which increments on turns where no reply was stored.
   */
  countAiResponses(tenantId: string, sinceIso: string, untilIso: string): number {
    assertTenantId(tenantId);
    return (this.db.prepare(
      "SELECT COUNT(*) as c FROM messages WHERE tenant_id = ? AND role = 'assistant' AND (sender IS NULL OR sender <> 'agent') AND created_at >= ? AND created_at < ?"
    ).get(tenantId, sinceIso, untilIso) as any)?.c || 0;
  }

  /**
   * Oldest-window transcript read. When `tenantId` is given
   * (security95), rows and total are scoped to that tenant, so a
   * planted cross-tenant message inside the conversation never
   * surfaces and the page still fills with the tenant's own
   * messages — same pattern as listLatestByConversation
   * (dash1832) and listByConversations (security92). Callers
   * that omit it keep the previous unscoped behaviour.
   */
  listByConversation(conversationId: string, page = 1, limit = 50, tenantId?: string): { messages: Message[]; total: number } {
    const tenantClause = tenantId ? ' AND tenant_id = ?' : '';
    const scopeParams = tenantId ? [tenantId] : [];
    const total = (this.db.prepare(
      `SELECT COUNT(*) as c FROM messages WHERE conversation_id = ?${tenantClause}`,
    ).get(conversationId, ...scopeParams) as any).c;
    const rows = this.db.prepare(
      `SELECT * FROM messages WHERE conversation_id = ?${tenantClause} ORDER BY sequence_number ASC LIMIT ? OFFSET ?`
    ).all(conversationId, ...scopeParams, limit, (page - 1) * limit) as any[];
    return { messages: rows.map(r => this.mapRow(r)), total };
  }

  /**
   * Latest-window variant (sup1432): the last `limit` messages in
   * sequence order, with the full total. Page 1 of
   * listByConversation is the OLDEST window, so a consumer that
   * reasons about "the last message" (copilot drafts: topic,
   * waitingOn) silently went stale past `limit` messages.
   * When `tenantId` is given (dash1832 takeover summary), rows and
   * total are scoped to that tenant, so a planted cross-tenant
   * message inside the conversation never surfaces and the window
   * still fills with the tenant's own latest messages. Callers
   * that omit it keep the previous unscoped behaviour.
   */
  listLatestByConversation(conversationId: string, limit = 500, tenantId?: string): { messages: Message[]; total: number } {
    const tenantClause = tenantId ? ' AND tenant_id = ?' : '';
    const scopeParams = tenantId ? [tenantId] : [];
    const total = (this.db.prepare(
      `SELECT COUNT(*) as c FROM messages WHERE conversation_id = ?${tenantClause}`,
    ).get(conversationId, ...scopeParams) as any).c;
    const rows = this.db.prepare(
      `SELECT * FROM messages WHERE conversation_id = ?${tenantClause} ORDER BY sequence_number DESC LIMIT ?`,
    ).all(conversationId, ...scopeParams, limit) as any[];
    return { messages: rows.map(r => this.mapRow(r)).reverse(), total };
  }

  /**
   * Batch variant of listByConversation for dashboard aggregates: one
   * query for many conversations instead of N+1. Per-conversation cap
   * is applied in JS (portable across SQLite/PostgreSQL); callers must
   * bound the conversation id list themselves. When `tenantId` is
   * given (security92 plan/queue due-message loader), rows are
   * scoped to that tenant, so a planted cross-tenant message inside
   * the tenant's conversation never surfaces and the per-conversation
   * window still fills with the tenant's own messages. Callers that
   * omit it keep the previous unscoped behaviour.
   */
  listByConversations(conversationIds: string[], perConversationLimit = 500, tenantId?: string): Map<string, Message[]> {
    const out = new Map<string, Message[]>();
    const ids = [...new Set(conversationIds.filter(Boolean))].slice(0, 500);
    if (ids.length === 0) return out;
    const tenantClause = tenantId ? ' AND tenant_id = ?' : '';
    const rows = this.db.prepare(
      `SELECT * FROM messages WHERE conversation_id IN (${ids.map(() => '?').join(', ')})${tenantClause}
       ORDER BY conversation_id ASC, sequence_number ASC`,
    ).all(...ids, ...(tenantId ? [tenantId] : [])) as any[];
    for (const row of rows) {
      const list = out.get(row.conversation_id) || [];
      if (list.length < perConversationLimit) list.push(this.mapRow(row));
      out.set(row.conversation_id, list);
    }
    return out;
  }

  /** Async-pool mirror of `listByConversations` (hunt1353 admin
   * lead enrichment): same SQL, same 500-id cap, same tenant
   * clause, same per-conversation JS cap, same mapRow. */
  async listByConversationsAsync(
    asyncDb: AsyncSqlDatabase,
    conversationIds: string[],
    perConversationLimit = 500,
    tenantId?: string,
  ): Promise<Map<string, Message[]>> {
    const out = new Map<string, Message[]>();
    const ids = [...new Set(conversationIds.filter(Boolean))].slice(0, 500);
    if (ids.length === 0) return out;
    const tenantClause = tenantId ? ' AND tenant_id = ?' : '';
    const rows = await asyncDb.query(
      `SELECT * FROM messages WHERE conversation_id IN (${ids.map(() => '?').join(', ')})${tenantClause}
       ORDER BY conversation_id ASC, sequence_number ASC`,
      [...ids, ...(tenantId ? [tenantId] : [])],
    ) as any[];
    for (const row of rows) {
      const list = out.get(row.conversation_id) || [];
      if (list.length < perConversationLimit) list.push(this.mapRow(row));
      out.set(row.conversation_id, list);
    }
    return out;
  }

  /**
   * Per-conversation message summary for the overview/SLA/
   * channel/ROI aggregates (security90): those consumers read
   * only first-visitor time, first-reply time (first
   * non-visitor message in sequence order at/after the first
   * visitor message — computeSla's exact rule), last role,
   * last-visitor time + 140-char preview, max message time
   * and the window count, yet batch-loaded up to 500 full
   * messages for each of 5,000 scanned conversations. One
   * summary row per conversation crosses into JS now, over
   * the same first-`perConversationLimit` sequence window
   * listByConversations read (a message past the window
   * counts for nothing, exactly as the full load).
   * created_at is written as ISO text by the only insert
   * path, so the string threshold/MAX are the JS Date/string
   * comparisons. substr(content, 1, 140) then the caller's
   * slice(0, 140) is the original slice (prefix property,
   * astral characters included). Tenant-scoped in both the
   * conversation join and the message rows: a planted
   * cross-tenant message inside this tenant's conversation,
   * which the unscoped batch load silently counted, never
   * counts here. Ids are chunked at the repo's 500 bound;
   * conversations with no messages are absent from the map.
   */
  /** Shared summary SQL so sync/async summarize cannot drift. */
  private summarizeSql(chunkSize: number): string {
    return `WITH windowed AS (
           SELECT m.conversation_id, m.role, m.content, m.created_at, m.sequence_number,
             ROW_NUMBER() OVER (
               PARTITION BY m.conversation_id ORDER BY m.sequence_number ASC
             ) AS rn
           FROM messages m
           JOIN conversations c ON c.id = m.conversation_id AND c.tenant_id = ?
           WHERE m.tenant_id = ?
             AND m.conversation_id IN (${Array.from({ length: chunkSize }, () => '?').join(', ')})
         ),
         capped AS (
           SELECT * FROM windowed WHERE rn <= ?
         ),
         ranked AS (
           SELECT *,
             ROW_NUMBER() OVER (
               PARTITION BY conversation_id ORDER BY sequence_number DESC
             ) AS rn_desc,
             ROW_NUMBER() OVER (
               PARTITION BY conversation_id, (role = 'user')
               ORDER BY sequence_number ASC
             ) AS role_rn,
             ROW_NUMBER() OVER (
               PARTITION BY conversation_id, (role = 'user')
               ORDER BY sequence_number DESC
             ) AS role_rn_desc,
             MAX(CASE WHEN role <> 'user' THEN sequence_number END) OVER (
               PARTITION BY conversation_id
             ) AS last_reply_seq
           FROM capped
         ),
         message_summary AS (
           SELECT conversation_id,
             COUNT(*) AS message_count,
             MAX(created_at) AS max_created_at,
             MAX(CASE WHEN role = 'user' AND role_rn = 1 THEN created_at END) AS first_visitor_at,
             MAX(CASE WHEN rn_desc = 1 THEN role END) AS last_role,
             MAX(CASE WHEN role = 'user' AND role_rn_desc = 1 THEN created_at END) AS last_visitor_at,
             MAX(CASE WHEN role = 'user' AND role_rn_desc = 1
                      THEN substr(content, 1, 140) END) AS last_visitor_preview,
             MIN(CASE WHEN role = 'user'
                       AND (last_reply_seq IS NULL OR sequence_number > last_reply_seq)
                      THEN sequence_number END) AS waiting_since_seq
           FROM ranked
           GROUP BY conversation_id
         ),
         waiting_since AS (
           SELECT s.conversation_id, MIN(w.created_at) AS waiting_since_at
           FROM message_summary s
           JOIN capped w ON w.conversation_id = s.conversation_id
             AND w.sequence_number = s.waiting_since_seq
           GROUP BY s.conversation_id
         ),
         first_reply AS (
           SELECT w.conversation_id, w.created_at AS first_reply_at,
             ROW_NUMBER() OVER (
               PARTITION BY w.conversation_id ORDER BY w.sequence_number ASC
             ) AS reply_rn
           FROM capped w
           JOIN message_summary s ON s.conversation_id = w.conversation_id
           WHERE w.role <> 'user'
             AND s.first_visitor_at IS NOT NULL
             AND w.created_at >= s.first_visitor_at
         )
         SELECT s.conversation_id, s.message_count, s.max_created_at,
           s.first_visitor_at, s.last_role, s.last_visitor_at,
           s.last_visitor_preview, r.first_reply_at, ws.waiting_since_at
         FROM message_summary s
         LEFT JOIN first_reply r
           ON r.conversation_id = s.conversation_id AND r.reply_rn = 1
         LEFT JOIN waiting_since ws
           ON ws.conversation_id = s.conversation_id`;
  }

  private shapeSummaries(
    out: Map<string, ConversationMessageSummary>, rows: any[],
  ): void {
    for (const row of rows) {
      out.set(row.conversation_id, {
        messageCount: Number(row.message_count ?? 0),
        firstVisitorAt: row.first_visitor_at || null,
        firstReplyAt: row.first_reply_at || null,
        lastRole: row.last_role || null,
        lastVisitorAt: row.last_visitor_at || null,
        lastVisitorPreview: row.last_visitor_preview ?? null,
        maxCreatedAt: row.max_created_at || null,
        waitingSinceAt: row.waiting_since_at || null,
      });
    }
  }

  summarizeByConversations(
    tenantId: string,
    conversationIds: string[],
    perConversationLimit = 500,
  ): Map<string, ConversationMessageSummary> {
    const out = new Map<string, ConversationMessageSummary>();
    const ids = [...new Set(conversationIds.filter(Boolean))];
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const rows = this.db.prepare(this.summarizeSql(chunk.length))
        .all(tenantId, tenantId, ...chunk, perConversationLimit) as any[];
      this.shapeSummaries(out, rows);
    }
    return out;
  }

  /** Async-pool mirror of `summarizeByConversations` (hunt1553
   * autopilot overview/SLA/channels/ROI summaries): same SQL, same
   * 500-id chunking, same tenant scope, same shaping. */
  async summarizeByConversationsAsync(
    asyncDb: AsyncSqlDatabase,
    tenantId: string,
    conversationIds: string[],
    perConversationLimit = 500,
  ): Promise<Map<string, ConversationMessageSummary>> {
    const out = new Map<string, ConversationMessageSummary>();
    const ids = [...new Set(conversationIds.filter(Boolean))];
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const rows = await asyncDb.query(
        this.summarizeSql(chunk.length),
        [tenantId, tenantId, ...chunk, perConversationLimit],
      ) as any[];
      this.shapeSummaries(out, rows);
    }
    return out;
  }

  /** Operator messages after a sequence, one query (widget polls this). */
  listOperatorAfter(tenantId: string, sessionId: string, after: number, limit = 50): Message[] {
    assertTenantId(tenantId);
    const rows = this.db.prepare(
      `SELECT m.* FROM messages m JOIN conversations c ON c.id = m.conversation_id
       WHERE c.tenant_id = ? AND c.session_id = ? AND m.tenant_id = c.tenant_id AND m.sender = 'agent' AND m.sequence_number > ?
       ORDER BY m.sequence_number ASC LIMIT ?`
    ).all(tenantId, sessionId, after, limit) as any[];
    return rows.map(r => this.mapRow(r));
  }

  /** Async-pool mirror of `listOperatorAfter`: same SQL, same mapRow. */
  async listOperatorAfterAsync(asyncDb: AsyncSqlDatabase, tenantId: string, sessionId: string, after: number, limit = 50): Promise<Message[]> {
    assertTenantId(tenantId);
    const rows = await asyncDb.query(
      `SELECT m.* FROM messages m JOIN conversations c ON c.id = m.conversation_id
       WHERE c.tenant_id = ? AND c.session_id = ? AND m.tenant_id = c.tenant_id AND m.sender = 'agent' AND m.sequence_number > ?
       ORDER BY m.sequence_number ASC LIMIT ?`,
      [tenantId, sessionId, after, limit],
    );
    return rows.map(r => this.mapRow(r));
  }

  /**
   * The turn previously recorded under an idempotency key in this
   * conversation (security44): the keyed user message plus the first
   * assistant reply after it, or null when the key was never stored.
   * Tenant-scoped like every other message read, so a key from
   * another tenant's conversation can never replay here.
   */
  findTurnByIdempotencyKey(conversationId: string, tenantId: string, idempotencyKey: string): { user: Message; assistant: Message | null } | null {
    const userRow = this.db.prepare(
      'SELECT * FROM messages WHERE conversation_id = ? AND tenant_id = ? AND idempotency_key = ?'
    ).get(conversationId, tenantId, idempotencyKey) as any;
    if (!userRow) return null;
    const assistantRow = this.db.prepare(
      `SELECT * FROM messages WHERE conversation_id = ? AND tenant_id = ?
       AND role = 'assistant' AND sequence_number > ? ORDER BY sequence_number ASC LIMIT 1`
    ).get(conversationId, tenantId, userRow.sequence_number) as any;
    return { user: this.mapRow(userRow), assistant: assistantRow ? this.mapRow(assistantRow) : null };
  }

  /** Async-pool mirror of `findTurnByIdempotencyKey`: same SQL. */
  async findTurnByIdempotencyKeyAsync(asyncDb: AsyncSqlDatabase, conversationId: string, tenantId: string, idempotencyKey: string): Promise<{ user: Message; assistant: Message | null } | null> {
    const userRow = await asyncDb.get(
      'SELECT * FROM messages WHERE conversation_id = ? AND tenant_id = ? AND idempotency_key = ?',
      [conversationId, tenantId, idempotencyKey],
    ) as any;
    if (!userRow) return null;
    const assistantRow = await asyncDb.get(
      `SELECT * FROM messages WHERE conversation_id = ? AND tenant_id = ?
       AND role = 'assistant' AND sequence_number > ? ORDER BY sequence_number ASC LIMIT 1`,
      [conversationId, tenantId, userRow.sequence_number],
    ) as any;
    return { user: this.mapRow(userRow), assistant: assistantRow ? this.mapRow(assistantRow) : null };
  }

  listByTenant(tenantId: string, page = 1, limit = 50): { messages: Message[]; total: number } {
    const total = (this.db.prepare('SELECT COUNT(*) as c FROM messages WHERE tenant_id = ?').get(tenantId) as any).c;
    const rows = this.db.prepare(
      'SELECT * FROM messages WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?'
    ).all(tenantId, limit, (page - 1) * limit) as any[];
    return { messages: rows.map(r => this.mapRow(r)), total };
  }

  private mapRow(row: any): Message {
    return {
      id: row.id, conversationId: row.conversation_id, tenantId: row.tenant_id,
      role: row.role, content: row.content, sequenceNumber: row.sequence_number,
      tokenCount: row.token_count, latencyMs: row.latency_ms,
      safetyFlags: row.safety_flags ? JSON.parse(row.safety_flags) : undefined,
      sender: row.sender || undefined,
      createdAt: row.created_at,
    };
  }
}

export class UsageRepository {
  constructor(private db: SqlDatabase) {}

  getOrCreate(tenantId: string, period: string): UsageRecord {
    assertTenantId(tenantId);
    const existing = this.db.prepare('SELECT * FROM usage_records WHERE tenant_id = ? AND period = ?')
      .get(tenantId, period) as any;
    if (existing) return this.mapRow(existing);

    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO usage_records (id, tenant_id, period, recorded_at) VALUES (?, ?, ?, ?)'
    ).run(id, tenantId, period, now);
    return this.findById(id, tenantId)!;
  }

  /** Async-pool mirror of `getOrCreate`: same SELECT/INSERT/requery. */
  async getOrCreateAsync(asyncDb: AsyncSqlDatabase, tenantId: string, period: string): Promise<UsageRecord> {
    assertTenantId(tenantId);
    const existing = await asyncDb.get(
      'SELECT * FROM usage_records WHERE tenant_id = ? AND period = ?',
      [tenantId, period],
    );
    if (existing) return this.mapRow(existing);

    const id = generateId();
    const now = new Date().toISOString();
    await asyncDb.run(
      'INSERT INTO usage_records (id, tenant_id, period, recorded_at) VALUES (?, ?, ?, ?)',
      [id, tenantId, period, now],
    );
    const row = await asyncDb.get('SELECT * FROM usage_records WHERE id = ? AND tenant_id = ?', [id, tenantId]);
    return this.mapRow(row);
  }

  // security118: optional tenantId scopes the id-keyed read to the
  // row's own tenant; unscoped legacy/internal callers unchanged.
  findById(id: string, tenantId?: string): UsageRecord | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM usage_records WHERE id = ? AND tenant_id = ?').get(id, tenantId)
      : this.db.prepare('SELECT * FROM usage_records WHERE id = ?').get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  // FALSE POSITIVE: better-sqlite3 is synchronous; getOrCreate + increment is atomic
  // within a single call. TOCTOU race is theoretical only in multi-process scenarios.
  incrementMessages(tenantId: string, period: string, count = 1): void {
    assertTenantId(tenantId);
    const r = this.db.prepare('UPDATE usage_records SET messages_used = messages_used + ? WHERE tenant_id = ? AND period = ?').run(count, tenantId, period);
    if (!r.changes) { this.getOrCreate(tenantId, period); this.db.prepare('UPDATE usage_records SET messages_used = messages_used + ? WHERE tenant_id = ? AND period = ?').run(count, tenantId, period); }
  }

  /** Async-pool mirror of `incrementMessages`: same UPDATE + create-on-miss. */
  async incrementMessagesAsync(asyncDb: AsyncSqlDatabase, tenantId: string, period: string, count = 1): Promise<void> {
    assertTenantId(tenantId);
    const sql = 'UPDATE usage_records SET messages_used = messages_used + ? WHERE tenant_id = ? AND period = ?';
    const r = await asyncDb.run(sql, [count, tenantId, period]);
    if (!r.changes) { await this.getOrCreateAsync(asyncDb, tenantId, period); await asyncDb.run(sql, [count, tenantId, period]); }
  }

  incrementTokens(tenantId: string, period: string, count: number): void {
    assertTenantId(tenantId);
    const r = this.db.prepare('UPDATE usage_records SET tokens_used = tokens_used + ? WHERE tenant_id = ? AND period = ?').run(count, tenantId, period);
    if (!r.changes) { this.getOrCreate(tenantId, period); this.db.prepare('UPDATE usage_records SET tokens_used = tokens_used + ? WHERE tenant_id = ? AND period = ?').run(count, tenantId, period); }
  }

  incrementCost(tenantId: string, period: string, costUsd: number): void {
    assertTenantId(tenantId);
    const r = this.db.prepare('UPDATE usage_records SET cost_usd = cost_usd + ? WHERE tenant_id = ? AND period = ?').run(costUsd, tenantId, period);
    if (!r.changes) { this.getOrCreate(tenantId, period); this.db.prepare('UPDATE usage_records SET cost_usd = cost_usd + ? WHERE tenant_id = ? AND period = ?').run(costUsd, tenantId, period); }
  }

  /** Get total cost for a tenant in a given period. Returns 0 if no record exists. */
  getCostUsd(tenantId: string, period: string): number {
    assertTenantId(tenantId);
    const row = this.db.prepare(
      'SELECT cost_usd FROM usage_records WHERE tenant_id = ? AND period = ?'
    ).get(tenantId, period) as any;
    return row?.cost_usd || 0;
  }

  /** One UPDATE for a whole chat turn instead of three bridge ops. */
  incrementUsage(tenantId: string, period: string, d: { messages?: number; tokens?: number; costUsd?: number }): void {
    assertTenantId(tenantId);
    const sql = 'UPDATE usage_records SET messages_used = messages_used + ?, tokens_used = tokens_used + ?, cost_usd = cost_usd + ? WHERE tenant_id = ? AND period = ?';
    const args = [d.messages || 0, d.tokens || 0, d.costUsd || 0, tenantId, period];
    const r = this.db.prepare(sql).run(...args);
    if (!r.changes) { this.getOrCreate(tenantId, period); this.db.prepare(sql).run(...args); }
  }

  /** Async-pool mirror of `incrementUsage`: same UPDATE + create-on-miss. */
  async incrementUsageAsync(asyncDb: AsyncSqlDatabase, tenantId: string, period: string, d: { messages?: number; tokens?: number; costUsd?: number }): Promise<void> {
    assertTenantId(tenantId);
    const sql = 'UPDATE usage_records SET messages_used = messages_used + ?, tokens_used = tokens_used + ?, cost_usd = cost_usd + ? WHERE tenant_id = ? AND period = ?';
    const args = [d.messages || 0, d.tokens || 0, d.costUsd || 0, tenantId, period];
    const r = await asyncDb.run(sql, args);
    if (!r.changes) { await this.getOrCreateAsync(asyncDb, tenantId, period); await asyncDb.run(sql, args); }
  }

  incrementApiCalls(tenantId: string, period: string, count = 1): void {
    assertTenantId(tenantId);
    const r = this.db.prepare('UPDATE usage_records SET api_calls_used = api_calls_used + ? WHERE tenant_id = ? AND period = ?').run(count, tenantId, period);
    if (!r.changes) { this.getOrCreate(tenantId, period); this.db.prepare('UPDATE usage_records SET api_calls_used = api_calls_used + ? WHERE tenant_id = ? AND period = ?').run(count, tenantId, period); }
  }

  getCurrentMonthConversations(tenantId: string): number {
    assertTenantId(tenantId);
    const month = new Date().toISOString().slice(0, 7);
    return this.countByMonth(tenantId, month);
  }

  /** Async-pool mirror of `getCurrentMonthConversations`: same SQL.
   * The quota guard revalidates this count on cache miss / at-limit;
   * on the sync bridge that froze the event loop (Atomics.wait). */
  async getCurrentMonthConversationsAsync(asyncDb: AsyncSqlDatabase, tenantId: string): Promise<number> {
    assertTenantId(tenantId);
    const month = new Date().toISOString().slice(0, 7);
    const row = await asyncDb.get(
      "SELECT COUNT(*) as c FROM conversations WHERE tenant_id = ? AND substr(started_at, 1, 7) = ?",
      [tenantId, month],
    ) as any;
    return Number(row?.c) || 0;
  }

  /** Conversations started in a specific 'YYYY-MM' period. */
  countByMonth(tenantId: string, month: string): number {
    assertTenantId(tenantId);
    const row = this.db.prepare(
      "SELECT COUNT(*) as c FROM conversations WHERE tenant_id = ? AND substr(started_at, 1, 7) = ?"
    ).get(tenantId, month) as any;
    return row?.c || 0;
  }

  /**
   * One period's record, or null — a pure read. Unlike getOrCreate
   * this never mints a row, so dashboard/overview reads can ask for
   * the current month without writing usage state (dash2153).
   */
  findByPeriod(tenantId: string, period: string): UsageRecord | null {
    assertTenantId(tenantId);
    const row = this.db.prepare(
      'SELECT * FROM usage_records WHERE tenant_id = ? AND period = ?'
    ).get(tenantId, period) as any;
    return row ? this.mapRow(row) : null;
  }

  /**
   * Exact all-time message/token sums through `throughPeriod`
   * ('YYYY-MM', inclusive). Periods after it are excluded: usage is
   * only ever recorded for the then-current month, so a future row
   * is anomalous and must not inflate the headline totals.
   */
  getTotals(tenantId: string, throughPeriod: string): { messagesUsed: number; tokensUsed: number } {
    const row = this.db.prepare(
      `SELECT COALESCE(SUM(messages_used), 0) as messages,
              COALESCE(SUM(tokens_used), 0) as tokens
       FROM usage_records WHERE tenant_id = ? AND period <= ?`
    ).get(tenantId, throughPeriod) as any;
    return {
      messagesUsed: Number(row?.messages) || 0,
      tokensUsed: Number(row?.tokens) || 0,
    };
  }

  listByTenant(tenantId: string, page = 1, limit = 12): { records: UsageRecord[]; total: number } {
    const total = (this.db.prepare('SELECT COUNT(*) as c FROM usage_records WHERE tenant_id = ?').get(tenantId) as any).c;
    const rows = this.db.prepare(
      'SELECT * FROM usage_records WHERE tenant_id = ? ORDER BY period DESC LIMIT ? OFFSET ?'
    ).all(tenantId, limit, (page - 1) * limit) as any[];
    return { records: rows.map(r => this.mapRow(r)), total };
  }

  private mapRow(row: any): UsageRecord {
    return {
      id: row.id, tenantId: row.tenant_id, period: row.period,
      messagesUsed: row.messages_used, messagesLimit: row.messages_limit,
      tokensUsed: row.tokens_used, tokensLimit: row.tokens_limit,
      storageUsedMb: row.storage_used_mb, storageLimitMb: row.storage_limit_mb,
      apiCallsUsed: row.api_calls_used, apiCallsLimit: row.api_calls_limit, costUsd: row.cost_usd || 0,
      recordedAt: row.recorded_at,
    };
  }
}

export class KnowledgeBaseRepository {
  constructor(private db: SqlDatabase) {}

  create(tenantId: string, name: string, description?: string): KnowledgeBase {
    assertTenantId(tenantId);
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO knowledge_bases (id, tenant_id, name, description, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, tenantId, name, description || null, now, now);
    return this.findById(id, tenantId)!;
  }

  // security113: optional tenantId scopes the id-keyed read to the
  // row's own tenant (foreign name/description must not load before
  // the route 404); unscoped legacy callers unchanged.
  findById(id: string, tenantId?: string): KnowledgeBase | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM knowledge_bases WHERE id = ? AND tenant_id = ?').get(id, tenantId)
      : this.db.prepare('SELECT * FROM knowledge_bases WHERE id = ?').get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  listByTenant(tenantId: string): KnowledgeBase[] {
    assertTenantId(tenantId);
    const rows = this.db.prepare('SELECT * FROM knowledge_bases WHERE tenant_id = ? ORDER BY created_at DESC')
      .all(tenantId) as any[];
    return rows.map(r => this.mapRow(r));
  }

  // security99: optional tenantId scopes the id-keyed write to the
  // row's own tenant; unscoped legacy callers unchanged.
  delete(id: string, tenantId?: string): boolean {
    const result = tenantId
      ? this.db.prepare('DELETE FROM knowledge_bases WHERE id = ? AND tenant_id = ?').run(id, tenantId)
      : this.db.prepare('DELETE FROM knowledge_bases WHERE id = ?').run(id);
    return result.changes > 0;
  }

  updateStatus(id: string, status: KnowledgeBase['status'], documentCount?: number, tenantId?: string): void {
    const now = new Date().toISOString();
    const scope = tenantId ? ' AND tenant_id = ?' : '';
    const tail = tenantId ? [tenantId] : [];
    if (documentCount !== undefined) {
      this.db.prepare(
        `UPDATE knowledge_bases SET status = ?, document_count = ?, updated_at = ? WHERE id = ?${scope}`
      ).run(status, documentCount, now, id, ...tail);
    } else {
      this.db.prepare(
        `UPDATE knowledge_bases SET status = ?, updated_at = ? WHERE id = ?${scope}`
      ).run(status, now, id, ...tail);
    }
  }

  private mapRow(row: any): KnowledgeBase {
    return {
      id: row.id, tenantId: row.tenant_id, name: row.name, description: row.description,
      status: row.status, documentCount: row.document_count, totalChunks: row.total_chunks,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
}

/**
 * Canonical indexed status for a kb_documents row is 'published' (uploads,
 * crawl persistence). The website scanner historically wrote 'completed'
 * for the same state, so existing rows carry that value. Every count and
 * filter that means "indexed / published" must accept both, otherwise
 * scanned pages vanish from the dashboard stats and the Published tab
 * while still answering questions. New writes use 'published'.
 */
export const INDEXED_KB_DOCUMENT_STATUSES = ['published', 'completed'] as const;

/** Statuses that mean a document is still being ingested. */
export const PROCESSING_KB_DOCUMENT_STATUSES = [
  'pending', 'queued', 'processing', 'parsing', 'normalizing', 'chunking', 'embedding',
] as const;

function statusPlaceholders(statuses: readonly string[]): string {
  return statuses.map(() => '?').join(', ');
}

export class KbDocumentRepository {
  constructor(private db: SqlDatabase) {}

  create(data: { knowledgeBaseId: string; tenantId: string; filename: string; sourceType: KbDocument['sourceType']; sourceUrl?: string }): KbDocument {
    assertTenantId(data.tenantId);
    const id = generateId();
    const now = new Date().toISOString();
    // security111: linkage-create minting — refuse a knowledge base
    // that is not the document tenant's own, atomically in the
    // INSERT (security98/99 scoped the reads/writes that assumed a
    // planted cross-tenant row could exist; this stops minting
    // one). One generic error: foreign and missing KBs are
    // indistinguishable to the caller.
    const result = this.db.prepare(
      `INSERT INTO kb_documents (id, knowledge_base_id, tenant_id, filename, source_type, source_url, created_at, updated_at)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM knowledge_bases WHERE id = ? AND tenant_id = ?)`
    ).run(id, data.knowledgeBaseId, data.tenantId, data.filename, data.sourceType, data.sourceUrl || null, now, now,
      data.knowledgeBaseId, data.tenantId);
    if (result.changes === 0) {
      throw new Error('KbDocumentRepository.create: knowledge base not found for tenant');
    }
    return this.findById(id, data.tenantId)!;
  }

  // security113: optional tenantId scopes the id-keyed read to the
  // row's own tenant (foreign filename/sourceUrl must not load
  // before the route 404); unscoped legacy callers unchanged.
  findById(id: string, tenantId?: string): KbDocument | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM kb_documents WHERE id = ? AND tenant_id = ?').get(id, tenantId)
      : this.db.prepare('SELECT * FROM kb_documents WHERE id = ?').get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  listByKnowledgeBase(kbId: string, tenantId?: string): KbDocument[] {
    // security98: when tenantId is given, scope to it — the parent
    // KB ownership check alone let a planted cross-tenant document
    // under this KB leak its filename/sourceUrl into the dashboard
    // (and inflate the scanner's liveDocs count/status read).
    const rows = (tenantId
      ? this.db.prepare('SELECT * FROM kb_documents WHERE knowledge_base_id = ? AND tenant_id = ? ORDER BY created_at DESC')
        .all(kbId, tenantId)
      : this.db.prepare('SELECT * FROM kb_documents WHERE knowledge_base_id = ? ORDER BY created_at DESC')
        .all(kbId)) as any[];
    return rows.map(r => this.mapRow(r));
  }

  findBySourceUrl(tenantId: string, url: string): KbDocument | null {
    assertTenantId(tenantId);
    const row = this.db.prepare(
      'SELECT * FROM kb_documents WHERE tenant_id = ? AND source_url = ? ORDER BY created_at DESC LIMIT 1'
    ).get(tenantId, url) as any;
    return row ? this.mapRow(row) : null;
  }

  // security99: optional tenantId scopes each id-keyed write to the
  // row's own tenant (planted cross-tenant child rows / another
  // tenant's document id must not be flipped or deleted); unscoped
  // legacy callers unchanged.
  updateChunkCount(id: string, chunkCount: number, tenantId?: string): void {
    // Canonical indexed status; see INDEXED_KB_DOCUMENT_STATUSES for the
    // legacy 'completed' rows readers still accept.
    const scope = tenantId ? ' AND tenant_id = ?' : '';
    this.db.prepare(`UPDATE kb_documents SET chunk_count = ?, status = ?, error = NULL, updated_at = ? WHERE id = ?${scope}`)
      .run(chunkCount, 'published', new Date().toISOString(), id, ...(tenantId ? [tenantId] : []));
  }

  updateStatus(id: string, status: KbDocument['status'], error?: string, tenantId?: string): void {
    const scope = tenantId ? ' AND tenant_id = ?' : '';
    this.db.prepare(`UPDATE kb_documents SET status = ?, error = ?, updated_at = ? WHERE id = ?${scope}`)
      .run(status, error || null, new Date().toISOString(), id, ...(tenantId ? [tenantId] : []));
  }

  /** Deleted documents carry no chunks: count must not stay stale. */
  markDeleted(id: string, tenantId?: string): void {
    const scope = tenantId ? ' AND tenant_id = ?' : '';
    this.db.prepare(
      `UPDATE kb_documents SET status = 'deleted', chunk_count = 0, error = NULL, updated_at = ? WHERE id = ?${scope}`,
    ).run(new Date().toISOString(), id, ...(tenantId ? [tenantId] : []));
  }

  /** Remove a document's retrievable chunks (delete must stop answers). */
  deleteChunks(documentId: string, tenantId?: string): number {
    try {
      return tenantId
        ? this.db.prepare('DELETE FROM kb_chunks WHERE document_id = ? AND tenant_id = ?').run(documentId, tenantId).changes
        : this.db.prepare('DELETE FROM kb_chunks WHERE document_id = ?').run(documentId).changes;
    } catch { return 0; }
  }

  listByTenant(tenantId: string): KbDocument[] {
    assertTenantId(tenantId);
    const rows = this.db.prepare(
      "SELECT * FROM kb_documents WHERE tenant_id = ? AND status != 'deleted' ORDER BY created_at DESC"
    ).all(tenantId) as any[];
    return rows.map(r => this.mapRow(r));
  }

  countByStatus(tenantId: string): { total: number; published: number; failed: number; processing: number; queued: number; totalChunks: number; websiteDocuments: number } {
    const total = (this.db.prepare("SELECT COUNT(*) as c FROM kb_documents WHERE tenant_id = ? AND status != 'deleted'").get(tenantId) as any).c;
    const published = (this.db.prepare(`SELECT COUNT(*) as c FROM kb_documents WHERE tenant_id = ? AND status IN (${statusPlaceholders(INDEXED_KB_DOCUMENT_STATUSES)})`).get(tenantId, ...INDEXED_KB_DOCUMENT_STATUSES) as any).c;
    const failed = (this.db.prepare('SELECT COUNT(*) as c FROM kb_documents WHERE tenant_id = ? AND status = ?').get(tenantId, 'failed') as any).c;
    const processing = (this.db.prepare(`SELECT COUNT(*) as c FROM kb_documents WHERE tenant_id = ? AND status IN (${statusPlaceholders(PROCESSING_KB_DOCUMENT_STATUSES)})`).get(tenantId, ...PROCESSING_KB_DOCUMENT_STATUSES) as any).c;
    const queued = (this.db.prepare('SELECT COUNT(*) as c FROM kb_documents WHERE tenant_id = ? AND status = ?').get(tenantId, 'queued') as any).c;
    const chunkSum = (this.db.prepare("SELECT COALESCE(SUM(chunk_count), 0) as c FROM kb_documents WHERE tenant_id = ? AND status != 'deleted'").get(tenantId) as any).c;
    // Crawled pages are stored with source_type 'url' (website-scanner /
    // knowledge-indexing), never 'website'.
    const websiteDocuments = (this.db.prepare("SELECT COUNT(*) as c FROM kb_documents WHERE tenant_id = ? AND status != 'deleted' AND source_type IN ('url', 'website')").get(tenantId) as any).c;
    return { total, published, failed, processing, queued, totalChunks: chunkSum, websiteDocuments };
  }

  private mapRow(row: any): KbDocument {
    return {
      id: row.id, knowledgeBaseId: row.knowledge_base_id, tenantId: row.tenant_id,
      filename: row.filename, sourceType: row.source_type, sourceUrl: row.source_url,
      status: row.status, chunkCount: row.chunk_count, error: row.error,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
}

export class OnboardingProgressRepository {
  constructor(private db: SqlDatabase) {}

  get(tenantId: string): OnboardingProgress | null {
    assertTenantId(tenantId);
    const row = this.db.prepare('SELECT * FROM onboarding_progress WHERE tenant_id = ?').get(tenantId) as any;
    return row ? this.mapRow(row) : null;
  }

  init(tenantId: string): OnboardingProgress {
    assertTenantId(tenantId);
    const now = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO onboarding_progress (tenant_id, completed_steps, skipped_steps, completion_percentage, onboarding_status, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING'
    ).run(tenantId, '[]', '[]', 0, 'not_started', now, now);
    return this.get(tenantId)!;
  }

  update(tenantId: string, data: {
    completedSteps?: string[];
    skippedSteps?: string[];
    currentStep?: string | null;
    completionPercentage?: number;
    onboardingStatus?: OnboardingStatus;
    businessType?: string;
    primaryWebsite?: string;
    businessProfile?: Record<string, unknown>;
    demoDataLoaded?: boolean;
    widgetInstalled?: boolean;
    firstSuccessfulConversation?: string;
    completedAt?: string | null;
  }): OnboardingProgress | null {
    // Upsert: completion writes can arrive before any progress row exists
    // (fresh tenant, progress never fetched). A bare UPDATE would silently
    // drop the completion, so create the row first.
    this.init(tenantId);
    const sets: string[] = [];
    const vals: any[] = [];
    if (data.completedSteps !== undefined) { sets.push('completed_steps = ?'); vals.push(JSON.stringify(data.completedSteps)); }
    if (data.skippedSteps !== undefined) { sets.push('skipped_steps = ?'); vals.push(JSON.stringify(data.skippedSteps)); }
    if (data.currentStep !== undefined) { sets.push('current_step = ?'); vals.push(data.currentStep); }
    if (data.completionPercentage !== undefined) { sets.push('completion_percentage = ?'); vals.push(data.completionPercentage); }
    if (data.onboardingStatus !== undefined) { sets.push('onboarding_status = ?'); vals.push(data.onboardingStatus); }
    if (data.businessType !== undefined) { sets.push('business_type = ?'); vals.push(data.businessType); }
    if (data.primaryWebsite !== undefined) { sets.push('primary_website = ?'); vals.push(data.primaryWebsite); }
    if (data.businessProfile !== undefined) { sets.push('business_profile = ?'); vals.push(JSON.stringify(data.businessProfile)); }
    if (data.demoDataLoaded !== undefined) { sets.push('demo_data_loaded = ?'); vals.push(data.demoDataLoaded ? 1 : 0); }
    if (data.widgetInstalled !== undefined) { sets.push('widget_installed = ?'); vals.push(data.widgetInstalled ? 1 : 0); }
    if (data.firstSuccessfulConversation !== undefined) { sets.push('first_successful_conversation = ?'); vals.push(data.firstSuccessfulConversation); }
    if (data.completedAt !== undefined) { sets.push('completed_at = ?'); vals.push(data.completedAt); }
    if (sets.length === 0) return this.get(tenantId);
    sets.push('updated_at = ?');
    vals.push(new Date().toISOString());
    vals.push(tenantId);
    this.db.prepare(`UPDATE onboarding_progress SET ${sets.join(', ')} WHERE tenant_id = ?`).run(...vals);
    return this.get(tenantId);
  }

  markStepComplete(tenantId: string, step: string): OnboardingProgress | null {
    assertTenantId(tenantId);
    const progress = this.get(tenantId) || this.init(tenantId);
    const completed = progress.completedSteps.includes(step) ? progress.completedSteps : [...progress.completedSteps, step];
    const TOTAL_ONBOARDING_STEPS = 9;
    const pct = Math.round((completed.length / TOTAL_ONBOARDING_STEPS) * 100);
    const status: OnboardingStatus = completed.includes('success') || pct >= 100 ? 'completed' : 'in_progress';
    return this.update(tenantId, { completedSteps: completed, completionPercentage: pct, onboardingStatus: status });
  }

  skipStep(tenantId: string, step: string): OnboardingProgress | null {
    assertTenantId(tenantId);
    const progress = this.get(tenantId) || this.init(tenantId);
    const skipped = progress.skippedSteps.includes(step) ? progress.skippedSteps : [...progress.skippedSteps, step];
    return this.update(tenantId, { skippedSteps: skipped });
  }

  recordFirstConversation(tenantId: string, conversationId: string): OnboardingProgress | null {
    assertTenantId(tenantId);
    return this.update(tenantId, { firstSuccessfulConversation: conversationId, onboardingStatus: 'completed', completionPercentage: 100 });
  }

  getFirstSuccessDashboard(
    tenantId: string,
    options: { todayStart?: string; todayEnd?: string } = {},
  ): {
    knowledgeUploaded: boolean;
    documentsIndexed: number;
    widgetInstalled: boolean;
    conversationsToday: number;
    averageConfidence: number;
    groundedAnswerRate: number | null;
    firstUnansweredQuestion: string | null;
    completionPercentage: number;
    currentStep: string | null;
    onboardingStatus: string;
  } {
    const progress = this.get(tenantId);
    const docCount = (this.db.prepare(`SELECT COUNT(*) as c FROM kb_documents WHERE tenant_id = ? AND status IN (${statusPlaceholders(INDEXED_KB_DOCUMENT_STATUSES)})`).get(tenantId, ...INDEXED_KB_DOCUMENT_STATUSES) as any)?.c || 0;
    // "Chats today" is the owner's local day (dash2253, the dash2153
    // class): the route passes local-midnight UTC bounds for the
    // viewer's timezone. Absent/corrupt bounds keep the UTC day —
    // a zone is never invented here.
    const startMs = Date.parse(options.todayStart || '');
    const endMs = Date.parse(options.todayEnd || '');
    const utcDayStart = new Date();
    utcDayStart.setUTCHours(0, 0, 0, 0);
    const todayStart = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
      ? new Date(startMs).toISOString()
      : utcDayStart.toISOString();
    const todayEnd = Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs
      ? new Date(endMs).toISOString()
      : new Date(utcDayStart.getTime() + 86_400_000).toISOString();
    const convToday = (this.db.prepare('SELECT COUNT(*) as c FROM conversations WHERE tenant_id = ? AND started_at >= ? AND started_at < ?').get(tenantId, todayStart, todayEnd) as any)?.c || 0;
    const avgConf = (this.db.prepare('SELECT COALESCE(AVG(avg_confidence), 0) as c FROM conversation_insights WHERE tenant_id = ?').get(tenantId) as any)?.c || 0;
    const firstUnanswered = this.db.prepare(`SELECT substr(question, 1, ${UNANSWERED_QUESTION_MAX}) AS question FROM unanswered_questions WHERE tenant_id = ? ORDER BY created_at ASC LIMIT 1`).get(tenantId) as any;
    return {
      knowledgeUploaded: docCount > 0,
      documentsIndexed: docCount,
      widgetInstalled: !!progress?.widgetInstalled,
      conversationsToday: convToday,
      averageConfidence: Math.round(avgConf * 100) / 100,
      // dash2253: no per-answer grounded signal is stored on
      // messages. The old rate divided assistant rows whose
      // safety_flags column IS NOT NULL — '[]', 'fallback_triggered'
      // and 'output_guard_blocked' all counted as "answers from
      // your info". Not measured is null, never a fabricated
      // percent (the card renders "— / Not measured yet").
      groundedAnswerRate: null,
      firstUnansweredQuestion: firstUnanswered?.question
        ? String(firstUnanswered.question).slice(0, UNANSWERED_QUESTION_MAX)
        : null,
      completionPercentage: progress?.completionPercentage || 0,
      currentStep: progress?.currentStep || null,
      onboardingStatus: progress?.onboardingStatus || 'not_started',
    };
  }

  getActivationChecklist(tenantId: string): { items: Array<{ id: string; label: string; completed: boolean; order: number }> } {
    const progress = this.get(tenantId);
    const docCount = (this.db.prepare(`SELECT COUNT(*) as c FROM kb_documents WHERE tenant_id = ? AND status IN (${statusPlaceholders(INDEXED_KB_DOCUMENT_STATUSES)})`).get(tenantId, ...INDEXED_KB_DOCUMENT_STATUSES) as any)?.c || 0;
    const convCount = (this.db.prepare('SELECT COUNT(*) as c FROM conversations WHERE tenant_id = ?').get(tenantId) as any)?.c || 0;
    const teamCount = (this.db.prepare('SELECT COUNT(*) as c FROM team_members WHERE tenant_id = ?').get(tenantId) as any)?.c || 0;
    return {
      items: [
        { id: 'upload_docs', label: 'Upload documents', completed: docCount > 0, order: 1 },
        { id: 'publish_ai', label: 'Publish AI', completed: docCount > 0, order: 2 },
        { id: 'install_widget', label: 'Install widget', completed: !!progress?.widgetInstalled, order: 3 },
        { id: 'test_conversation', label: 'Test conversation', completed: convCount > 0, order: 4 },
        { id: 'invite_teammate', label: 'Invite teammate', completed: teamCount > 0, order: 5 },
        { id: 'go_live', label: 'Go live', completed: progress?.onboardingStatus === 'completed', order: 6 },
      ],
    };
  }

  private mapRow(row: any): OnboardingProgress {
    return {
      tenantId: row.tenant_id,
      completedSteps: JSON.parse(row.completed_steps || '[]'),
      skippedSteps: JSON.parse(row.skipped_steps || '[]'),
      currentStep: row.current_step,
      completionPercentage: row.completion_percentage || 0,
      onboardingStatus: row.onboarding_status || 'not_started',
      businessType: row.business_type,
      primaryWebsite: row.primary_website,
      businessProfile: row.business_profile ? JSON.parse(row.business_profile) : undefined,
      demoDataLoaded: !!row.demo_data_loaded,
      widgetInstalled: !!row.widget_installed,
      firstSuccessfulConversation: row.first_successful_conversation,
      startedAt: row.started_at,
      updatedAt: row.updated_at,
      completedAt: row.completed_at,
    };
  }
}

export class WidgetConfigRepository {
  constructor(private db: SqlDatabase) {}

  /**
   * Clear every lead/alert notification target (pre-hijack claim
   * purge: a squatter pointing lead alerts at their own inbox/Slack/
   * webhook must not keep receiving the claimed workspace's leads).
   */
  clearNotificationTargets(tenantId: string): void {
    assertTenantId(tenantId);
    this.db.prepare(
      'UPDATE widget_configs SET notification_email = NULL, slack_webhook_url = NULL, custom_webhook_url = NULL, alert_emails = NULL, updated_at = ? WHERE tenant_id = ?'
    ).run(new Date().toISOString(), tenantId);
  }

  get(tenantId: string): WidgetConfig | null {
    assertTenantId(tenantId);
    const row = this.db.prepare('SELECT * FROM widget_configs WHERE tenant_id = ?').get(tenantId) as any;
    return row ? this.mapRow(row) : null;
  }

  /**
   * Async-pool read (stage 1): same row, same mapRow as `get`, fetched
   * without blocking the event loop. Read-only; upsert stays sync.
   */
  async getAsync(asyncDb: AsyncSqlDatabase, tenantId: string): Promise<WidgetConfig | null> {
    assertTenantId(tenantId);
    const row = await asyncDb.get('SELECT * FROM widget_configs WHERE tenant_id = ?', [tenantId]);
    return row ? this.mapRow(row) : null;
  }

  upsert(tenantId: string, data: Partial<Omit<WidgetConfig, 'id' | 'tenantId' | 'createdAt' | 'updatedAt'>>): WidgetConfig {
    assertTenantId(tenantId);
    // Canonical allowed-domains write path: no caller can store an
    // entry that can never match an origin (scheme/path/port/wildcard
    // -port/unicode shapes normalize or drop here, whatever the
    // caller passed). allowedDomainsInvalid is a read-only flag.
    if (data.allowedDomains !== undefined) {
      data = { ...data, allowedDomains: normalizeAllowedDomains(data.allowedDomains) };
    }
    if ((data as any).allowedDomainsInvalid !== undefined) {
      const { allowedDomainsInvalid: _flag, ...rest } = data as any;
      data = rest;
    }
    const existing = this.get(tenantId);
    const now = new Date().toISOString();
    if (existing) {
      const sets: string[] = ['updated_at = ?'];
      const vals: any[] = [now];
      for (const [key, value] of Object.entries(data)) {
        const col = key.replace(/[A-Z]/g, m => '_' + m.toLowerCase());
        sets.push(`${col} = ?`);
        vals.push(typeof value === 'boolean' ? (value ? 1 : 0) : value !== null && typeof value === 'object' ? JSON.stringify(value) : value);
      }
      vals.push(tenantId);
      this.db.prepare(`UPDATE widget_configs SET ${sets.join(', ')} WHERE tenant_id = ?`).run(...vals);
      return this.get(tenantId)!;
    }
    const id = generateId();
    const cols = ['id', 'tenant_id', 'company_name', 'created_at', 'updated_at'];
    const vals: any[] = [id, tenantId, data.companyName || 'My Company', now, now];
    if (data.theme) { cols.push('theme'); vals.push(data.theme); }
    if (data.position) { cols.push('position'); vals.push(data.position); }
    if (data.primaryColor) { cols.push('primary_color'); vals.push(data.primaryColor); }
    if ((data as any).accentColor) { cols.push('accent_color'); vals.push((data as any).accentColor); }
    if (data.logoUrl) { cols.push('logo_url'); vals.push(data.logoUrl); }
    if (data.avatarUrl) { cols.push('avatar_url'); vals.push(data.avatarUrl); }
    if (data.greeting) { cols.push('greeting'); vals.push(data.greeting); }
    if (data.launcherText) { cols.push('launcher_text'); vals.push(data.launcherText); }
    if (data.allowedDomains) { cols.push('allowed_domains'); vals.push(JSON.stringify(data.allowedDomains)); }
    if (data.allowlistRequired !== undefined) { cols.push('allowlist_required'); vals.push(data.allowlistRequired ? 1 : 0); }
    if (data.widgetPaused !== undefined) { cols.push('widget_paused'); vals.push(data.widgetPaused ? 1 : 0); }
    if (data.autoOpen !== undefined) { cols.push('auto_open'); vals.push(data.autoOpen ? 1 : 0); }
    if (data.autoOpenDelay) { cols.push('auto_open_delay'); vals.push(data.autoOpenDelay); }
    if (data.businessProfile !== undefined) { cols.push('business_profile'); vals.push(JSON.stringify(data.businessProfile)); }
    if (data.starterOptions !== undefined) { cols.push('starter_options'); vals.push(JSON.stringify(data.starterOptions)); }
    if (data.suggestedActions !== undefined) { cols.push('suggested_actions'); vals.push(JSON.stringify(data.suggestedActions)); }
    if (data.customCss) { cols.push('custom_css'); vals.push(data.customCss); }
    if (data.notificationEmail) { cols.push('notification_email'); vals.push(data.notificationEmail); }
    if (data.slackWebhookUrl) { cols.push('slack_webhook_url'); vals.push(data.slackWebhookUrl); }
    if (data.customWebhookUrl) { cols.push('custom_webhook_url'); vals.push(data.customWebhookUrl); }
    if (data.alertEmails) { cols.push('alert_emails'); vals.push(data.alertEmails); }
    if (data.notifyThreshold !== undefined) { cols.push('notify_threshold'); vals.push(data.notifyThreshold); }
    if (data.locale !== undefined) { cols.push('locale'); vals.push(data.locale); }
    if ((data as any).detectedPrimaryColor) { cols.push('detected_primary_color'); vals.push((data as any).detectedPrimaryColor); }
    if ((data as any).detectedHeaderBg) { cols.push('detected_header_bg'); vals.push((data as any).detectedHeaderBg); }
    if ((data as any).customPrimaryColor) { cols.push('custom_primary_color'); vals.push((data as any).customPrimaryColor); }
    if ((data as any).customHeaderBg) { cols.push('custom_header_bg'); vals.push((data as any).customHeaderBg); }
    if ((data as any).autoDetectTheme !== undefined) { cols.push('auto_detect_theme'); vals.push((data as any).autoDetectTheme ? 1 : 0); }
    this.db.prepare(`INSERT INTO widget_configs (${cols.join(', ')}) VALUES (${vals.map(() => '?').join(', ')})`).run(...vals);
    return this.get(tenantId)!;
  }

  private mapRow(row: any): WidgetConfig {
    // Guarded allowed_domains parse: corrupt JSON used to throw here
    // (503-or-stale in the gate, bare 500 in widget routes) and
    // wrong-shape JSON (`"x"`, `[123]`) flowed into the gate as
    // allow-all or never-match. Now it reads as an explicit invalid
    // flag: gate fails closed coded, owner editor can re-save.
    let allowedDomains: string[] = [];
    let allowedDomainsInvalid = false;
    const rawAllowed = row.allowed_domains;
    if (Array.isArray(rawAllowed)) {
      allowedDomains = normalizeAllowedDomains(rawAllowed);
      allowedDomainsInvalid = rawAllowed.some((d: unknown) => normalizeDomainEntry(d) === null);
    } else if (typeof rawAllowed === 'string' && rawAllowed.trim()) {
      try {
        const parsed = JSON.parse(rawAllowed);
        if (Array.isArray(parsed)) {
          allowedDomains = normalizeAllowedDomains(parsed);
          allowedDomainsInvalid = parsed.some((d: unknown) => normalizeDomainEntry(d) === null);
        } else {
          allowedDomainsInvalid = true;
        }
      } catch {
        allowedDomainsInvalid = true;
      }
    } else if (rawAllowed !== null && rawAllowed !== undefined && rawAllowed !== '') {
      allowedDomainsInvalid = true;
    }
    if (allowedDomainsInvalid) {
      console.error(`[widget-config] corrupt allowed_domains for tenant ${row.tenant_id}; origin gate fail-closed until owner re-saves domains`);
    }
    return {
      id: row.id, tenantId: row.tenant_id,
      theme: row.theme, position: row.position,
      primaryColor: row.primary_color, accentColor: row.accent_color,
      logoUrl: row.logo_url, avatarUrl: row.avatar_url || undefined,
      companyName: row.company_name, greeting: row.greeting,
      launcherText: row.launcher_text,
      allowedDomains,
      ...(allowedDomainsInvalid ? { allowedDomainsInvalid: true } : {}),
      // Legacy rows (pre-migration-024 / column absent) read as false:
      // allow-all + not paused, exactly today's behaviour.
      allowlistRequired: row.allowlist_required === 1 || row.allowlist_required === true,
      widgetPaused: row.widget_paused === 1 || row.widget_paused === true,
      autoOpen: !!row.auto_open, autoOpenDelay: row.auto_open_delay,
      businessProfile: row.business_profile ? JSON.parse(row.business_profile) : undefined,
      starterOptions: row.starter_options ? JSON.parse(row.starter_options) : undefined,
      suggestedActions: row.suggested_actions ? JSON.parse(row.suggested_actions) : undefined,
      customCss: row.custom_css,
      notificationEmail: row.notification_email || undefined,
      slackWebhookUrl: row.slack_webhook_url || undefined,
      customWebhookUrl: row.custom_webhook_url || undefined,
      alertEmails: row.alert_emails || undefined,
      notifyThreshold: row.notify_threshold || 'all',
      locale: row.locale || undefined,
      detectedPrimaryColor: row.detected_primary_color || undefined,
      detectedHeaderBg: row.detected_header_bg || undefined,
      customPrimaryColor: row.custom_primary_color || undefined,
      customHeaderBg: row.custom_header_bg || undefined,
      autoDetectTheme: row.auto_detect_theme === 1,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
}

export class RefreshTokenRepository {
  constructor(private db: SqlDatabase) {}

  create(userId: string, rawToken: string, expiresAt: string): RefreshToken {
    const id = generateId();
    const now = new Date().toISOString();
    const tokenHash = hashToken(rawToken);
    this.db.prepare('INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, userId, tokenHash, expiresAt, now);
    return this.findById(id)!;
  }

  findById(id: string): RefreshToken | null {
    const row = this.db.prepare('SELECT * FROM refresh_tokens WHERE id = ?').get(id) as any;
    return row ? this.mapRow(row) : null;
  }

  findByTokenHash(tokenHash: string): RefreshToken | null {
    // Expiry is enforced here (not just revocation) so an expired refresh
    // token can never be exchanged, regardless of caller. expires_at is an
    // ISO-8601 UTC string, so lexical comparison against now is exact on
    // both SQLite and PostgreSQL.
    const row = this.db.prepare(
      'SELECT * FROM refresh_tokens WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ?'
    ).get(tokenHash, new Date().toISOString()) as any;
    return row ? this.mapRow(row) : null;
  }

  /**
   * Lookup including revoked rows, for reuse detection: presentation of
   * an already-rotated/revoked token is the signal that it was stolen
   * (one copy rotated legitimately, the other is being replayed).
   * findByTokenHash deliberately hides revoked rows from normal auth.
   */
  findByTokenHashIncludingRevoked(tokenHash: string): RefreshToken | null {
    const row = this.db.prepare('SELECT * FROM refresh_tokens WHERE token_hash = ?').get(tokenHash) as any;
    return row ? this.mapRow(row) : null;
  }

  /** Hard-delete one token row (consumes a reuse-detected token). */
  deleteById(id: string): void {
    this.db.prepare('DELETE FROM refresh_tokens WHERE id = ?').run(id);
  }

  findByUserId(userId: string): RefreshToken[] {
    const rows = this.db.prepare('SELECT * FROM refresh_tokens WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at DESC').all(userId) as any[];
    return rows.map(r => this.mapRow(r));
  }

  /**
   * Atomically exchange a refresh token for its replacement (single-use).
   *
   * The old handler did SELECT (findByTokenHash) -> revoke(id) -> create()
   * as three separate statements and ignored whether the revoke actually
   * claimed the row, so two concurrent exchanges of the same token (e.g.
   * two API instances sharing PostgreSQL, or a stolen token raced against
   * the real client) both passed the SELECT and both minted fresh
   * sessions. Here the claim is a conditional UPDATE
   * (`revoked_at IS NULL AND expires_at > now`): exactly one racer gets
   * changes=1, every other gets 0 and null. Claim + replacement INSERT run
   * in ONE transaction, so a failed insert rolls the claim back instead of
   * burning the user's only session, and no observer can see the old token
   * revoked without its replacement existing.
   *
   * Returns the claimed row's userId and the new token record, or null when
   * the token is unknown, revoked, expired, malformed, or already claimed.
   * Callers that must reject WITHOUT consuming the token (e.g. email
   * verification enforcement) peek with findByTokenHash first, then call
   * this as the authoritative claim.
   */
  rotate(tokenHash: string, newRawToken: string, newExpiresAt: string): { userId: string; record: RefreshToken } | null {
    return this.db.transaction(() => {
      const row = this.db.prepare('SELECT * FROM refresh_tokens WHERE token_hash = ?').get(tokenHash) as any;
      if (!row || row.revoked_at) return null;
      const expiryMs = new Date(row.expires_at).getTime();
      if (!Number.isFinite(expiryMs) || expiryMs <= Date.now()) return null;
      const now = new Date().toISOString();
      const claim = this.db.prepare(
        'UPDATE refresh_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL AND expires_at > ?'
      ).run(now, row.id, now);
      if (claim.changes !== 1) return null;
      const id = generateId();
      this.db.prepare('INSERT INTO refresh_tokens (id, user_id, token_hash, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(id, row.user_id, hashToken(newRawToken), newExpiresAt, now);
      return { userId: row.user_id as string, record: this.findById(id)! };
    })();
  }

  /** Conditional revoke: returns true only for the caller that claimed it. */
  revoke(id: string): boolean {
    const result = this.db.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL')
      .run(new Date().toISOString(), id);
    return result.changes > 0;
  }

  revokeAllForUser(userId: string): void {
    this.db.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').run(new Date().toISOString(), userId);
  }

  cleanExpired(): void {
    // Revoked rows are retained until their own expiry: deleting them
    // hourly (the old behaviour) destroyed the reuse-detection record
    // within an hour of rotation, so a stolen old token replayed later
    // looked merely unknown and the replacement session survived.
    // Rows are hashes only; growth is bounded by refresh count/30d.
    this.db.prepare('DELETE FROM refresh_tokens WHERE expires_at < ?').run(new Date().toISOString());
  }

  private mapRow(row: any): RefreshToken {
    return {
      id: row.id, userId: row.user_id, tokenHash: row.token_hash,
      expiresAt: row.expires_at, createdAt: row.created_at, revokedAt: row.revoked_at,
    };
  }
}

export class AnalyticsRepository {
  constructor(private db: SqlDatabase) {}

  record(tenantId: string, event: string, properties: Record<string, unknown> = {}): void {
    assertTenantId(tenantId);
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare('INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, tenantId, event, JSON.stringify(properties), now);
  }

  /** Async-pool mirror of `record`: same INSERT. */
  async recordAsync(asyncDb: AsyncSqlDatabase, tenantId: string, event: string, properties: Record<string, unknown> = {}): Promise<void> {
    assertTenantId(tenantId);
    const id = generateId();
    const now = new Date().toISOString();
    await asyncDb.run(
      'INSERT INTO analytics_events (id, tenant_id, event, properties, occurred_at) VALUES (?, ?, ?, ?, ?)',
      [id, tenantId, event, JSON.stringify(properties), now],
    );
  }

  query(tenantId: string, event?: string, from?: string, to?: string, page = 1, limit = 50): { events: AnalyticsEvent[]; total: number } {
    const conditions = ['tenant_id = ?'];
    const params: any[] = [tenantId];
    if (event) { conditions.push('event = ?'); params.push(event); }
    if (from) { conditions.push('occurred_at >= ?'); params.push(from); }
    if (to) { conditions.push('occurred_at <= ?'); params.push(to); }
    const where = conditions.join(' AND ');
    const total = (this.db.prepare(`SELECT COUNT(*) as c FROM analytics_events WHERE ${where}`).get(...params) as any).c;
    const rows = this.db.prepare(`SELECT * FROM analytics_events WHERE ${where} ORDER BY occurred_at DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, (page - 1) * limit) as any[];
    return { events: rows.map(r => this.mapRow(r)), total };
  }

  private mapRow(row: any): AnalyticsEvent {
    return {
      id: row.id, tenantId: row.tenant_id, event: row.event,
      properties: JSON.parse(row.properties || '{}'), occurredAt: row.occurred_at,
    };
  }
}

export class SubscriptionRepository {
  constructor(private db: SqlDatabase) {}

  init(tenantId: string, plan: SubscriptionPlan = 'free'): Subscription {
    assertTenantId(tenantId);
    const existing = this.findByTenant(tenantId);
    if (existing) return existing;
    const id = generateId();
    const now = new Date().toISOString();
    const periodEnd = new Date(Date.now() + 30 * 86400000).toISOString();
    this.db.prepare(
      'INSERT INTO subscriptions (id, tenant_id, plan, status, current_period_start, current_period_end, trial_start, trial_end, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, tenantId, plan, 'trialing', now, periodEnd, now, periodEnd, now, now);
    return this.findById(id, tenantId)!;
  }

  // security118: optional tenantId scopes the id-keyed read to the
  // row's own tenant; unscoped legacy/internal callers unchanged.
  findById(id: string, tenantId?: string): Subscription | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM subscriptions WHERE id = ? AND tenant_id = ?').get(id, tenantId)
      : this.db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  findByTenant(tenantId: string): Subscription | null {
    assertTenantId(tenantId);
    const row = this.db.prepare('SELECT * FROM subscriptions WHERE tenant_id = ?').get(tenantId) as any;
    return row ? this.mapRow(row) : null;
  }

  /** Async-pool mirror of `findByTenant`: same SQL, same mapRow.
   * The quota guard reads the subscription fresh on every chat POST
   * (plan changes apply immediately); freshness stays, the sync
   * bridge freeze (Atomics.wait) does not. */
  async findByTenantAsync(asyncDb: AsyncSqlDatabase, tenantId: string): Promise<Subscription | null> {
    assertTenantId(tenantId);
    const row = await asyncDb.get(
      'SELECT * FROM subscriptions WHERE tenant_id = ?',
      [tenantId],
    );
    return row ? this.mapRow(row) : null;
  }

  findByStripeSubscriptionId(stripeSubscriptionId: string): Subscription | null {
    const row = this.db.prepare('SELECT * FROM subscriptions WHERE stripe_subscription_id = ?').get(stripeSubscriptionId) as any;
    return row ? this.mapRow(row) : null;
  }

  findByStripeCustomerId(stripeCustomerId: string): Subscription | null {
    const row = this.db.prepare('SELECT * FROM subscriptions WHERE stripe_customer_id = ?').get(stripeCustomerId) as any;
    return row ? this.mapRow(row) : null;
  }

  findByPaddleSubscriptionId(paddleSubscriptionId: string): Subscription | null {
    const row = this.db.prepare('SELECT * FROM subscriptions WHERE paddle_subscription_id = ?').get(paddleSubscriptionId) as any;
    return row ? this.mapRow(row) : null;
  }

  findByPaddleCustomerId(paddleCustomerId: string): Subscription | null {
    const row = this.db.prepare('SELECT * FROM subscriptions WHERE paddle_customer_id = ?').get(paddleCustomerId) as any;
    return row ? this.mapRow(row) : null;
  }

  update(tenantId: string, data: Partial<Subscription>): Subscription | null {
    assertTenantId(tenantId);
    const sets: string[] = ['updated_at = ?'];
    const vals: any[] = [new Date().toISOString()];
    if (data.plan) { sets.push('plan = ?'); vals.push(data.plan); }
    if (data.status) { sets.push('status = ?'); vals.push(data.status); }
    if (data.stripeCustomerId) { sets.push('stripe_customer_id = ?'); vals.push(data.stripeCustomerId); }
    if (data.stripeSubscriptionId) { sets.push('stripe_subscription_id = ?'); vals.push(data.stripeSubscriptionId); }
    if (data.paddleCustomerId) { sets.push('paddle_customer_id = ?'); vals.push(data.paddleCustomerId); }
    if (data.paddleSubscriptionId) { sets.push('paddle_subscription_id = ?'); vals.push(data.paddleSubscriptionId); }
    if (data.paddlePriceId) { sets.push('paddle_price_id = ?'); vals.push(data.paddlePriceId); }
    if (data.paddleProductId) { sets.push('paddle_product_id = ?'); vals.push(data.paddleProductId); }
    if (data.scheduledChangeAction !== undefined) { sets.push('scheduled_change_action = ?'); vals.push(data.scheduledChangeAction ?? null); }
    if (data.scheduledChangeAt !== undefined) { sets.push('scheduled_change_at = ?'); vals.push(data.scheduledChangeAt ?? null); }
    if (data.stripePriceId) { sets.push('stripe_price_id = ?'); vals.push(data.stripePriceId); }
    if (data.currentPeriodStart) { sets.push('current_period_start = ?'); vals.push(data.currentPeriodStart); }
    if (data.currentPeriodEnd) { sets.push('current_period_end = ?'); vals.push(data.currentPeriodEnd); }
    // trialEnd/cancelledAt: null explicitly clears (activation/resume),
    // a string sets it, undefined leaves it untouched. Callers previously
    // passed undefined intending to clear, so stale dates survived.
    if (data.trialEnd !== undefined) { sets.push('trial_end = ?'); vals.push(data.trialEnd ?? null); }
    if (data.cancelledAt !== undefined) { sets.push('cancelled_at = ?'); vals.push(data.cancelledAt ?? null); }
    // chatLimitOverride: null explicitly clears back to the plan
    // limit, a number sets the owner cap, undefined leaves it.
    if (data.chatLimitOverride !== undefined) { sets.push('chat_limit_override = ?'); vals.push(data.chatLimitOverride ?? null); }
    vals.push(tenantId);
    this.db.prepare(`UPDATE subscriptions SET ${sets.join(', ')} WHERE tenant_id = ?`).run(...vals);
    return this.findByTenant(tenantId);
  }

  list(page = 1, limit = 20): { subscriptions: Subscription[]; total: number } {
    const total = (this.db.prepare('SELECT COUNT(*) as c FROM subscriptions').get() as any).c;
    const rows = this.db.prepare('SELECT * FROM subscriptions ORDER BY created_at DESC LIMIT ? OFFSET ?')
      .all(limit, (page - 1) * limit) as any[];
    return { subscriptions: rows.map(r => this.mapRow(r)), total };
  }

  private mapRow(row: any): Subscription {
    return {
      id: row.id, tenantId: row.tenant_id, plan: row.plan, status: row.status,
      stripeCustomerId: row.stripe_customer_id, stripeSubscriptionId: row.stripe_subscription_id,
      paddleCustomerId: row.paddle_customer_id, paddleSubscriptionId: row.paddle_subscription_id,
      paddlePriceId: row.paddle_price_id, paddleProductId: row.paddle_product_id,
      scheduledChangeAction: row.scheduled_change_action, scheduledChangeAt: row.scheduled_change_at,
      chatLimitOverride: row.chat_limit_override === null || row.chat_limit_override === undefined
        ? null : Number(row.chat_limit_override),
      stripePriceId: row.stripe_price_id,
      currentPeriodStart: row.current_period_start, currentPeriodEnd: row.current_period_end,
      trialStart: row.trial_start, trialEnd: row.trial_end, cancelledAt: row.cancelled_at,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
}

/**
 * Maps Paddle customer records to workspaces (upsert by Paddle customer id).
 * Used by the Paddle webhook fulfillment layer to resolve tenants.
 */
export class PaddleCustomerRepository {
  constructor(private db: SqlDatabase) {}

  upsert(data: { customerId: string; tenantId: string; email: string; name?: string }): PaddleCustomer {
    assertTenantId(data.tenantId);
    const now = new Date().toISOString();
    // security117: customer_id is the PK and webhook tenant attribution
    // is buyer-influenced (checkout metadata), so an upsert naming a
    // customer already mapped to another tenant must not reassign the
    // mapping (or overwrite its email/name) — same-tenant refresh only.
    this.db.prepare(
      `INSERT INTO customers (customer_id, tenant_id, email, name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(customer_id) DO UPDATE SET
         email = excluded.email,
         name = excluded.name,
         updated_at = excluded.updated_at
       WHERE customers.tenant_id = excluded.tenant_id`
    ).run(data.customerId, data.tenantId, data.email, data.name || null, now, now);
    return this.findById(data.customerId)!;
  }

  // security118: optional tenantId scopes the id-keyed read to the
  // row's own tenant; unscoped legacy/internal callers unchanged.
  findById(customerId: string, tenantId?: string): PaddleCustomer | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM customers WHERE customer_id = ? AND tenant_id = ?').get(customerId, tenantId)
      : this.db.prepare('SELECT * FROM customers WHERE customer_id = ?').get(customerId)) as any;
    return row ? this.mapRow(row) : null;
  }

  findByTenant(tenantId: string): PaddleCustomer | null {
    assertTenantId(tenantId);
    const row = this.db.prepare('SELECT * FROM customers WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1').get(tenantId) as any;
    return row ? this.mapRow(row) : null;
  }

  listByTenant(tenantId: string): PaddleCustomer[] {
    assertTenantId(tenantId);
    const rows = this.db.prepare('SELECT * FROM customers WHERE tenant_id = ? ORDER BY created_at DESC').all(tenantId) as any[];
    return rows.map(r => this.mapRow(r));
  }

  private mapRow(row: any): PaddleCustomer {
    return {
      customerId: row.customer_id,
      tenantId: row.tenant_id,
      email: row.email,
      name: row.name || undefined,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
}

export class InvoiceRepository {
  constructor(private db: SqlDatabase) {}

  // security118: optional tenantId scopes the id-keyed read to the
  // row's own tenant; unscoped legacy/internal callers unchanged.
  findById(id: string, tenantId?: string): Invoice | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM invoices WHERE id = ? AND tenant_id = ?').get(id, tenantId)
      : this.db.prepare('SELECT * FROM invoices WHERE id = ?').get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  findByTenant(tenantId: string, page = 1, limit = 20): { invoices: Invoice[]; total: number } {
    const total = (this.db.prepare('SELECT COUNT(*) as c FROM invoices WHERE tenant_id = ?').get(tenantId) as any).c;
    const rows = this.db.prepare('SELECT * FROM invoices WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?')
      .all(tenantId, limit, (page - 1) * limit) as any[];
    return { invoices: rows.map(r => this.mapRow(r)), total };
  }

  findByPaddleInvoiceId(paddleInvoiceId: string): Invoice | null {
    const row = this.db.prepare('SELECT * FROM invoices WHERE paddle_invoice_id = ?').get(paddleInvoiceId) as any;
    return row ? this.mapRow(row) : null;
  }

  upsert(data: { tenantId: string; paddleInvoiceId: string; subscriptionId: string; status: string; amount: number; currency: string; paidAt?: string; dueAt?: string; periodStart: string; periodEnd: string }): Invoice {
    assertTenantId(data.tenantId);
    const existing = this.findByPaddleInvoiceId(data.paddleInvoiceId);
    const now = new Date().toISOString();
    if (existing) {
      // security117: keyed by provider payment id alone — an upsert
      // attributed to another tenant (buyer-influenced metadata; the
      // webhook mismatch guard exempts activate/recordInvoice and the
      // refund no-invoice branch reaches here with a foreign row) must
      // not mutate the owning tenant's invoice.
      if (existing.tenantId !== data.tenantId) return existing;
      // Refresh amount/currency/subscription too: a reprocessed webhook
      // must be able to repair a row first written with amount 0.
      this.db.prepare(
        'UPDATE invoices SET status = ?, amount = ?, currency = ?, subscription_id = ?, paid_at = ?, due_at = ?, updated_at = ? WHERE id = ?'
      ).run(data.status, data.amount, data.currency, data.subscriptionId, data.paidAt || null, data.dueAt || null, now, existing.id);
      return this.findById(existing.id, data.tenantId)!;
    }
    const id = generateId();
    this.db.prepare(
      'INSERT INTO invoices (id, tenant_id, paddle_invoice_id, subscription_id, status, amount, currency, paid_at, due_at, period_start, period_end, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, data.tenantId, data.paddleInvoiceId, data.subscriptionId, data.status, data.amount, data.currency, data.paidAt || null, data.dueAt || null, data.periodStart, data.periodEnd, now, now);
    return this.findById(id, data.tenantId)!;
  }

  private mapRow(row: any): Invoice {
    return {
      id: row.id, tenantId: row.tenant_id, paddleInvoiceId: row.paddle_invoice_id,
      subscriptionId: row.subscription_id, status: row.status, amount: row.amount,
      currency: row.currency, paidAt: row.paid_at, dueAt: row.due_at,
      periodStart: row.period_start, periodEnd: row.period_end,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
}

export class PaymentRepository {
  constructor(private db: SqlDatabase) {}

  // security118: optional tenantId scopes the id-keyed read to the
  // row's own tenant; unscoped legacy/internal callers unchanged.
  findById(id: string, tenantId?: string): Payment | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM payments WHERE id = ? AND tenant_id = ?').get(id, tenantId)
      : this.db.prepare('SELECT * FROM payments WHERE id = ?').get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  findByTenant(tenantId: string, page = 1, limit = 20): { payments: Payment[]; total: number } {
    const total = (this.db.prepare('SELECT COUNT(*) as c FROM payments WHERE tenant_id = ?').get(tenantId) as any).c;
    const rows = this.db.prepare('SELECT * FROM payments WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?')
      .all(tenantId, limit, (page - 1) * limit) as any[];
    return { payments: rows.map(r => this.mapRow(r)), total };
  }

  findByPaddlePaymentId(paddlePaymentId: string): Payment | null {
    const row = this.db.prepare('SELECT * FROM payments WHERE paddle_payment_id = ?').get(paddlePaymentId) as any;
    return row ? this.mapRow(row) : null;
  }

  create(data: { tenantId: string; paddlePaymentId: string; invoiceId: string; amount: number; currency: string; status: string; method?: string; paidAt?: string }): Payment {
    assertTenantId(data.tenantId);
    const existing = this.findByPaddlePaymentId(data.paddlePaymentId);
    if (existing) return existing;
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO payments (id, tenant_id, paddle_payment_id, invoice_id, amount, currency, status, method, paid_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, data.tenantId, data.paddlePaymentId, data.invoiceId, data.amount, data.currency, data.status, data.method || null, data.paidAt || null, now);
    return this.findById(id, data.tenantId)!;
  }

  private mapRow(row: any): Payment {
    return {
      id: row.id, tenantId: row.tenant_id, paddlePaymentId: row.paddle_payment_id,
      invoiceId: row.invoice_id, amount: row.amount, currency: row.currency,
      status: row.status, method: row.method, paidAt: row.paid_at,
      createdAt: row.created_at,
    };
  }
}

export class BillingEventRepository {
  constructor(private db: SqlDatabase) {}

  findByPaddleEventId(paddleEventId: string): BillingEvent | null {
    const row = this.db.prepare('SELECT * FROM billing_events WHERE paddle_event_id = ?').get(paddleEventId) as any;
    return row ? this.mapRow(row) : null;
  }

  create(data: { tenantId?: string; paddleEventId: string; eventType: string; status: string; payload: string }): BillingEvent {
    const existing = this.findByPaddleEventId(data.paddleEventId);
    if (existing) return existing;
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO billing_events (id, tenant_id, paddle_event_id, event_type, status, payload, processed_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, data.tenantId || null, data.paddleEventId, data.eventType, data.status, data.payload, now, now);
    return this.findById(id, data.tenantId)!;
  }

  /**
   * Insert or transition an existing event record. Webhook redeliveries
   * carry the same event id, so a dead-lettered/ignored event that later
   * processes successfully must move to 'processed' instead of staying
   * stuck at its first outcome (create() above is first-write-wins).
   */
  upsert(data: { tenantId?: string; paddleEventId: string; eventType: string; status: string; payload: string }): BillingEvent {
    const existing = this.findByPaddleEventId(data.paddleEventId);
    const now = new Date().toISOString();
    if (existing) {
      // security117: keyed by provider event id alone — an upsert
      // attributed to a different tenant must not move/overwrite the
      // owning tenant's event record, and a tenant-less redelivery
      // (ignored / unresolved dead-letter) must not strip the
      // attribution manual recovery relies on. Attributing a
      // previously unattributed event stays allowed.
      if (existing.tenantId && data.tenantId && existing.tenantId !== data.tenantId) return existing;
      this.db.prepare(
        'UPDATE billing_events SET tenant_id = ?, event_type = ?, status = ?, payload = ?, processed_at = ? WHERE id = ?'
      ).run(data.tenantId || existing.tenantId || null, data.eventType, data.status, data.payload, now, existing.id);
      return this.findById(existing.id, data.tenantId || existing.tenantId || undefined)!;
    }
    const id = generateId();
    this.db.prepare(
      'INSERT INTO billing_events (id, tenant_id, paddle_event_id, event_type, status, payload, processed_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, data.tenantId || null, data.paddleEventId, data.eventType, data.status, data.payload, now, now);
    return this.findById(id, data.tenantId)!;
  }

  // security118: optional tenantId scopes the id-keyed read to the
  // row's own tenant; unscoped legacy/internal callers unchanged.
  findById(id: string, tenantId?: string): BillingEvent | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM billing_events WHERE id = ? AND tenant_id = ?').get(id, tenantId)
      : this.db.prepare('SELECT * FROM billing_events WHERE id = ?').get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  listByTenant(tenantId: string, page = 1, limit = 20): { events: BillingEvent[]; total: number } {
    const total = (this.db.prepare('SELECT COUNT(*) as c FROM billing_events WHERE tenant_id = ?').get(tenantId) as any).c;
    const rows = this.db.prepare('SELECT * FROM billing_events WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?')
      .all(tenantId, limit, (page - 1) * limit) as any[];
    return { events: rows.map(r => this.mapRow(r)), total };
  }

  private mapRow(row: any): BillingEvent {
    return {
      id: row.id, tenantId: row.tenant_id, paddleEventId: row.paddle_event_id,
      eventType: row.event_type, status: row.status, payload: row.payload,
      processedAt: row.processed_at, createdAt: row.created_at,
    };
  }
}

/** Size caps for the knowledge-gap strings owners read back (topic /
 *  suggestion title / suggestion description). Not every writer bounds
 *  them: deriveUnansweredTopic's fallback is words from the question
 *  itself, and an admin-recorded question can be ~10MB (JSON limit), so
 *  a cluster topic — and every suggestion title/description embedding
 *  it — could be megabytes in one dashboard response or one approve's
 *  KB chunk/embed work. Topic 100 = LABEL_MAX precedent; description
 *  2000 because draft descriptions legitimately carry 3 capped 500-char
 *  example questions. Writers cap on write, readers cap on read
 *  (pre-existing rows), same values everywhere. */
export const CLUSTER_TOPIC_MAX = 100;
export const SUGGESTION_TITLE_MAX = 200;
export const SUGGESTION_DESCRIPTION_MAX = 2_000;

/** Read cap for the gap question string itself, same reasoning: the
 *  count caps below bound row COUNT, but one admin-recorded question
 *  can be ~10MB, so a 500-row GET /unanswered was still gigabytes and
 *  the record echo / action-inbox detail / onboarding first question
 *  unbounded. 500 = EXAMPLE_QUESTION_MAX precedent; the P0 quality
 *  writer already stores gap questions capped at 500 and the convert
 *  flow caps a question override at 500, so no legitimate question is
 *  shortened. Capped in mapRow (list + findById + capture returns see
 *  the identical string — convert's duplicate matching compares the
 *  list against findById). Storage is not rewritten; a write cap on
 *  the live record path is a separate decision. Cluster
 *  questionPattern likewise: writers slice 200, readers cap 200. */
export const UNANSWERED_QUESTION_MAX = 500;
export const CLUSTER_QUESTION_PATTERN_MAX = 200;

/** Same read-side rule for the remaining gap text columns that neither
 *  schema nor writer bounds: conversation_id (admin POST
 *  /unanswered/record passes req.body.conversationId uncapped into
 *  capture/create — JSON limit 10mb, no CHECK/FK — and the 500-row
 *  list returned it verbatim), cluster_id on unanswered/suggestion
 *  rows (caller-supplied, no FK on unanswered_questions), and the
 *  timestamp strings (writer-set ISO, pre-existing rows unbounded).
 *  Id-like 128 = RECORD_ID_MAX precedent in the knowledge-quality
 *  store; timestamps 64 (ISO is 24). Status/type columns are
 *  CHECK-bounded and id/tenant_id are PK/FK, so those stay bare.
 *  Storage is not rewritten; normal values pass through unchanged. */
export const GAP_ID_MAX = 128;
export const GAP_TIMESTAMP_MAX = 64;

/** Count caps for the same owner-facing gap reads: per-row sizes above
 *  do not bound row COUNT, and the dashboard renders whole arrays, so
 *  an old tenant (or an admin-record loop) made GET /unanswered,
 *  /unanswered/clusters and /knowledge/suggestions unbounded responses
 *  and generateFromClusters unbounded writes in one POST. Lists return
 *  one bounded page, top rows kept by the existing ORDER BY (newest /
 *  occurrence / impact) — 500 = INSIGHTS_SCAN_LIMIT precedent; generate
 *  creates at most 100 per call (ranked-gaps max precedent) and repeat
 *  calls progress to the next clusters. Callers that must see every row
 *  (duplicate-resolve scan) page with limit/offset. */
export const KNOWLEDGE_GAP_LIST_MAX = 500;
export const SUGGESTION_GENERATE_MAX = 100;

/** NaN/Infinity-safe clamp (clampBoundedInt precedent in the
 *  knowledge-quality store): Math.min/max alone propagate NaN into
 *  SQL LIMIT. */
function clampGapLimit(value: number | undefined): number {
  const n = Math.trunc(Number(value ?? KNOWLEDGE_GAP_LIST_MAX));
  if (!Number.isFinite(n)) return KNOWLEDGE_GAP_LIST_MAX;
  return Math.min(Math.max(n, 1), KNOWLEDGE_GAP_LIST_MAX);
}

function clampGapOffset(value: number | undefined): number {
  const n = Math.trunc(Number(value ?? 0));
  if (!Number.isFinite(n)) return 0;
  return Math.max(n, 0);
}

/** dash0153: the gap dashboard's period window start (UTC date,
 *  same bounds listByTenant/getStats already used), or null for
 *  all-time / unknown values — an unrecognised period never
 *  invents a window. */
function gapPeriodStart(period: 'today' | 'week' | 'month' | undefined): string | null {
  const dayUtc = (daysAgo: number) => new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10);
  if (period === 'today') return dayUtc(0);
  if (period === 'week') return dayUtc(7);
  if (period === 'month') return dayUtc(30);
  return null;
}

/** SQL-level twin of the mapRow read caps below (knowledge-quality store
 *  precedent): explicit columns + substr so a pre-existing ~10MB stored
 *  title/description/topic/question_pattern never crosses into process
 *  memory just to be sliced in JS — listByTenant can return 500 rows, so
 *  SELECT * made one dashboard read gigabytes of transient memory even
 *  though the response was capped. substr(col,1,N) is identical in
 *  SQLite and Postgres. JS caps in mapRow stay as defense in depth. */
const CLUSTER_READ_COLS =
  `id, tenant_id, substr(topic, 1, ${CLUSTER_TOPIC_MAX}) AS topic, ` +
  `substr(question_pattern, 1, ${CLUSTER_QUESTION_PATTERN_MAX}) AS question_pattern, ` +
  'occurrence_count, avg_confidence, resolution_count, ' +
  `substr(last_occurrence_at, 1, ${GAP_TIMESTAMP_MAX}) AS last_occurrence_at, ` +
  `substr(created_at, 1, ${GAP_TIMESTAMP_MAX}) AS created_at`;
const SUGGESTION_READ_COLS =
  `id, tenant_id, substr(cluster_id, 1, ${GAP_ID_MAX}) AS cluster_id, suggestion_type, ` +
  `substr(title, 1, ${SUGGESTION_TITLE_MAX}) AS title, ` +
  `substr(description, 1, ${SUGGESTION_DESCRIPTION_MAX}) AS description, ` +
  'impact_score, status, occurrence_count, ' +
  `substr(created_at, 1, ${GAP_TIMESTAMP_MAX}) AS created_at`;
/** Same SQL-level cap for the question string itself: listByTenant
 *  returns up to 500 rows, so q.* loaded ~10MB per pre-existing row
 *  into memory just for mapRow to slice to 500. */
const UNANSWERED_READ_COLS =
  `id, tenant_id, substr(conversation_id, 1, ${GAP_ID_MAX}) AS conversation_id, ` +
  `substr(question, 1, ${UNANSWERED_QUESTION_MAX}) AS question, ` +
  'confidence, retrieval_status, escalation_status, ' +
  `substr(resolved_at, 1, ${GAP_TIMESTAMP_MAX}) AS resolved_at, ` +
  `substr(cluster_id, 1, ${GAP_ID_MAX}) AS cluster_id, ` +
  `substr(created_at, 1, ${GAP_TIMESTAMP_MAX}) AS created_at`;
const UNANSWERED_LIST_COLS =
  `q.id, q.tenant_id, substr(q.conversation_id, 1, ${GAP_ID_MAX}) AS conversation_id, ` +
  `substr(q.question, 1, ${UNANSWERED_QUESTION_MAX}) AS question, ` +
  'q.confidence, q.retrieval_status, q.escalation_status, ' +
  `substr(q.resolved_at, 1, ${GAP_TIMESTAMP_MAX}) AS resolved_at, ` +
  `substr(q.cluster_id, 1, ${GAP_ID_MAX}) AS cluster_id, ` +
  `substr(q.created_at, 1, ${GAP_TIMESTAMP_MAX}) AS created_at`;

const UNANSWERED_TOPIC_RULES: Array<[string, RegExp]> = [
  ['shipping', /\b(ship|shipping|deliver|delivery|dispatch|postage|tracking)\b/i],
  ['pricing', /\b(price|pricing|cost|charge|fee|quote|discount|offer|sale)\b/i],
  ['returns', /\b(return|refund|exchange|warranty|guarantee)\b/i],
  ['sizing', /\b(size|sizing|measure|measurement|fit|fits)\b/i],
  ['stock', /\b(stock|available|availability|sold out|in stock)\b/i],
  ['booking', /\b(book|booking|appointment|demo|schedule|trial)\b/i],
  ['integration', /\b(integrat\w*|api|connect|plugin|shopify|wordpress)\b/i],
  ['security', /\b(security|privacy|gdpr|data|password|login|sign in)\b/i],
  ['support', /\b(support|contact|human|agent|phone|email|help)\b/i],
];

/** Scan cap for topic derivation: capture/captureAsync pass the
 *  question uncapped (admin POST /unanswered/record, JSON limit
 *  10mb), and derivation regex-tested, lower-cased, replaced, split
 *  and filtered the WHOLE string — multi-megabyte copies plus a
 *  million-entry word array to produce a <=100-char topic.
 *  4,000 = QUESTION_SCAN_MAX precedent in the knowledge-quality
 *  turn-signals (MESSAGE_MAX); legitimate questions are <=500 stored,
 *  so normal topics are unchanged and repeat captures of the same
 *  huge question still converge on the same capped topic. Storage
 *  is not rewritten; a write cap on the live record path stays a
 *  separate decision. */
export const UNANSWERED_TOPIC_SCAN_MAX = 4_000;

/** Deterministic topic bucket for a knowledge-gap question, so similar
 *  unanswered questions cluster together at capture time. */
export function deriveUnansweredTopic(question: string): string {
  const text = (typeof question === 'string' ? question : '')
    .slice(0, UNANSWERED_TOPIC_SCAN_MAX)
    .trim();
  for (const [topic, re] of UNANSWERED_TOPIC_RULES) {
    if (re.test(text)) return topic;
  }
  const words = text.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
    .filter(w => w.length > 3 && !['what', 'when', 'where', 'which', 'does', 'have', 'your', 'with', 'this', 'that', 'about', 'there'].includes(w));
  // Cap before the topic is ever stored/looked up: one huge "word" from
  // an uncapped question must not become a megabyte cluster topic, and
  // normalizing here keeps repeat captures converging on the same row.
  return (words.slice(0, 2).join(' ') || 'general').slice(0, CLUSTER_TOPIC_MAX);
}

/**
 * security107: a cluster linkage is kept only when the cluster
 * exists under the same tenant. cluster_id on unanswered_questions
 * has no FK, so an unchecked caller-supplied id minted a
 * cross-tenant row whose cluster topic then leaked through the
 * list JOIN and whose resolution_count resolve() incremented.
 * Unknown/foreign ids drop the linkage only — the question or
 * suggestion itself is never lost.
 */
function tenantOwnedClusterId(
  db: SqlDatabase, tenantId: string, clusterId?: string | null,
): string | null {
  if (!clusterId) return null;
  const row = db.prepare(
    'SELECT tenant_id FROM unanswered_question_clusters WHERE id = ?',
  ).get(clusterId) as any;
  return row && row.tenant_id === tenantId ? clusterId : null;
}

export class UnansweredQuestionRepository {
  constructor(private db: SqlDatabase) {}

  /** Capture a knowledge gap AND its cluster in one step. Clusters were
   *  previously never created in production (findOrCreate had no caller),
   *  so the clusters panel and suggestion generation stayed empty. */
  capture(data: { tenantId: string; conversationId: string; question: string; confidence: number; retrievalStatus?: string; escalationStatus?: string }): UnansweredQuestion {
    assertTenantId(data.tenantId);
    const topic = deriveUnansweredTopic(data.question);
    const cluster = new UnansweredQuestionClusterRepository(this.db)
      .findOrCreate(data.tenantId, topic, data.question.slice(0, CLUSTER_QUESTION_PATTERN_MAX), data.confidence);
    return this.create({ ...data, clusterId: cluster.id });
  }

  /**
   * Async-pool mirror of `capture`: same topic derivation, same cluster
   * find-or-create SQL as UnansweredQuestionClusterRepository.findOrCreate
   * (only the cluster id is needed, so its requery is skipped), then the
   * same INSERT + requery as `create`.
   */
  async captureAsync(asyncDb: AsyncSqlDatabase, data: { tenantId: string; conversationId: string; question: string; confidence: number; retrievalStatus?: string; escalationStatus?: string }): Promise<UnansweredQuestion> {
    assertTenantId(data.tenantId);
    const topic = deriveUnansweredTopic(data.question);
    const existingCluster = await asyncDb.get(
      'SELECT id FROM unanswered_question_clusters WHERE tenant_id = ? AND topic = ?',
      [data.tenantId, topic],
    );
    let clusterId: string;
    if (existingCluster) {
      await asyncDb.run(
        'UPDATE unanswered_question_clusters SET occurrence_count = occurrence_count + 1, avg_confidence = (COALESCE(avg_confidence, 0) * occurrence_count + ?) / (occurrence_count + 1), last_occurrence_at = ? WHERE id = ? AND tenant_id = ?',
        [data.confidence, new Date().toISOString(), existingCluster.id, data.tenantId],
      );
      clusterId = existingCluster.id;
    } else {
      clusterId = generateId();
      const now = new Date().toISOString();
      await asyncDb.run(
        'INSERT INTO unanswered_question_clusters (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [clusterId, data.tenantId, topic, data.question.slice(0, CLUSTER_QUESTION_PATTERN_MAX), 1, data.confidence, now, now],
      );
    }
    const id = generateId();
    const now = new Date().toISOString();
    await asyncDb.run(
      'INSERT INTO unanswered_questions (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, data.tenantId, data.conversationId, data.question, data.confidence, data.retrievalStatus || 'unanswered', data.escalationStatus || 'none', clusterId, now],
    );
    const row = await asyncDb.get(`SELECT ${UNANSWERED_READ_COLS} FROM unanswered_questions WHERE id = ?`, [id]);
    return this.mapRow(row);
  }

  create(data: { tenantId: string; conversationId: string; question: string; confidence: number; retrievalStatus?: string; escalationStatus?: string; clusterId?: string }): UnansweredQuestion {
    assertTenantId(data.tenantId);
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO unanswered_questions (id, tenant_id, conversation_id, question, confidence, retrieval_status, escalation_status, cluster_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, data.tenantId, data.conversationId, data.question, data.confidence, data.retrievalStatus || 'unanswered', data.escalationStatus || 'none', tenantOwnedClusterId(this.db, data.tenantId, data.clusterId), now);
    return this.findById(id, data.tenantId)!;
  }

  // security114: optional tenantId scopes the id-keyed read to the
  // row's own tenant (foreign question text must not load before
  // the route 404); unscoped legacy callers unchanged.
  findById(id: string, tenantId?: string): UnansweredQuestion | null {
    const row = (tenantId
      ? this.db.prepare(`SELECT ${UNANSWERED_READ_COLS} FROM unanswered_questions WHERE id = ? AND tenant_id = ?`).get(id, tenantId)
      : this.db.prepare(`SELECT ${UNANSWERED_READ_COLS} FROM unanswered_questions WHERE id = ?`).get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  listByTenant(tenantId: string, filter?: { period?: 'today' | 'week' | 'month'; resolved?: boolean; limit?: number; offset?: number }): UnansweredQuestion[] {
    assertTenantId(tenantId);
    const conditions = ['tenant_id = ?'];
    const params: any[] = [tenantId];
    if (filter?.resolved !== undefined) {
      if (filter.resolved) { conditions.push('resolved_at IS NOT NULL'); }
      else { conditions.push('resolved_at IS NULL'); }
    }
    const dayUtc = (daysAgo: number) => new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10);
    if (filter?.period === 'today') { conditions.push('created_at >= ?'); params.push(dayUtc(0)); }
    else if (filter?.period === 'week') { conditions.push('created_at >= ?'); params.push(dayUtc(7)); }
    else if (filter?.period === 'month') { conditions.push('created_at >= ?'); params.push(dayUtc(30)); }
    // Bounded page (KNOWLEDGE_GAP_LIST_MAX); id tiebreak keeps
    // limit/offset paging stable when created_at ties.
    // security107: tenant-condition the cluster JOIN (same shape as
    // the ranked-gaps aggregate) so a legacy/planted question row
    // pointing at another tenant's cluster reads clusterTopic
    // undefined, never their topic.
    const rows = this.db.prepare(`SELECT ${UNANSWERED_LIST_COLS}, substr(c.topic, 1, ${CLUSTER_TOPIC_MAX}) AS cluster_topic FROM unanswered_questions q LEFT JOIN unanswered_question_clusters c ON c.id = q.cluster_id AND c.tenant_id = q.tenant_id WHERE ${conditions.map(c => c.replace('tenant_id', 'q.tenant_id').replace('resolved_at', 'q.resolved_at').replace('created_at', 'q.created_at')).join(' AND ')} ORDER BY q.created_at DESC, q.id DESC LIMIT ? OFFSET ?`).all(...params, clampGapLimit(filter?.limit), clampGapOffset(filter?.offset)) as any[];
    return rows.map(r => this.mapRow(r));
  }

  resolve(id: string, tenantId?: string): void {
    // security107: optional tenant scope (routes pass theirs, same
    // shape as security101) — an id-only write let a caller in
    // tenant A's context resolve tenant B's question, and the
    // cluster increment below bumped whichever tenant's cluster
    // the row pointed at.
    const existing = this.findById(id, tenantId);
    if (tenantId && (!existing || existing.tenantId !== tenantId)) return;
    const tenantClause = tenantId ? ' AND tenant_id = ?' : '';
    this.db.prepare(`UPDATE unanswered_questions SET resolved_at = ?, escalation_status = ? WHERE id = ?${tenantClause}`)
      .run(new Date().toISOString(), 'resolved', id, ...(tenantId ? [tenantId] : []));
    // Count each question's resolution once against its own
    // tenant's cluster only.
    if (existing && !existing.resolvedAt && existing.clusterId) {
      this.db.prepare('UPDATE unanswered_question_clusters SET resolution_count = COALESCE(resolution_count, 0) + 1 WHERE id = ? AND tenant_id = ?')
        .run(existing.clusterId, existing.tenantId);
    }
  }

  getStats(tenantId: string, period?: 'today' | 'week' | 'month'): UnansweredQuestionStats {
    assertTenantId(tenantId);
    const dayUtc = (daysAgo: number) => new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10);
    const startParam = period === 'today' ? dayUtc(0) : period === 'week' ? dayUtc(7) : period === 'month' ? dayUtc(30) : null;
    const dateFilter = startParam ? 'AND q.created_at >= ?' : '';
    const dateParams = startParam ? [startParam] : [];

    // One aggregate scan for total/resolved/avg (was three separate
    // tenant scans per stats load); SUM(CASE...) is identical in
    // SQLite and Postgres, COALESCE keeps the empty-tenant zeros.
    const aggRow = this.db.prepare(
      `SELECT COUNT(*) as total,
              COALESCE(SUM(CASE WHEN resolved_at IS NOT NULL THEN 1 ELSE 0 END), 0) as resolved,
              COALESCE(AVG(confidence), 0) as avg_confidence
         FROM unanswered_questions q WHERE tenant_id = ? ${dateFilter}`,
    ).get(tenantId, ...dateParams) as any;

    // dash0153: in a period the most-requested topic is counted
    // from the questions asked inside that window — the cluster's
    // lifetime occurrence_count named a topic nobody asked in the
    // selected period, beside totals that were period-filtered.
    // All-time keeps the lifetime leader (legacy clusters may have
    // occurrences with no surviving question row).
    const topTopic = startParam
      ? this.db.prepare(
        `SELECT substr(c.topic, 1, ${CLUSTER_TOPIC_MAX}) AS topic, COUNT(*) AS occurrence_count
           FROM unanswered_questions q
           JOIN unanswered_question_clusters c ON c.id = q.cluster_id AND c.tenant_id = q.tenant_id
          WHERE q.tenant_id = ? AND q.created_at >= ?
          GROUP BY c.id, c.topic
          ORDER BY occurrence_count DESC, c.id DESC LIMIT 1`,
      ).get(tenantId, startParam) as any
      : this.db.prepare(`SELECT substr(c.topic, 1, ${CLUSTER_TOPIC_MAX}) AS topic, c.occurrence_count FROM unanswered_question_clusters c WHERE c.tenant_id = ? ORDER BY c.occurrence_count DESC LIMIT 1`).get(tenantId) as any;

    // Newest 30 days, returned ascending: ORDER BY date ASC LIMIT 30
    // bound the OLDEST 30 days, freezing the trend on the tenant's
    // first month once it had >30 days of gaps.
    const trendRows = (this.db.prepare(`SELECT substr(created_at, 1, 10) as date, COUNT(*) as count FROM unanswered_questions q WHERE tenant_id = ? ${dateFilter} GROUP BY substr(created_at, 1, 10) ORDER BY date DESC LIMIT 30`).all(tenantId, ...dateParams) as any[]).reverse();

    const total = aggRow?.total || 0;
    const resolved = aggRow?.resolved || 0;
    return {
      totalUnanswered: total,
      // "Total Unanswered" in the UI means still-open gaps; resolved rows
      // must not inflate it.
      unresolvedCount: Math.max(0, total - resolved),
      resolvedCount: resolved,
      mostRequestedTopicCount: topTopic?.occurrence_count || 0,
      mostRequestedTopic: topTopic?.topic ? String(topTopic.topic).slice(0, CLUSTER_TOPIC_MAX) : null,
      resolutionRate: total > 0 ? (resolved / total) * 100 : 0,
      avgConfidence: aggRow?.avg_confidence || 0,
      topMissingDocuments: [],
      trend: trendRows.map(r => ({ date: r.date, count: r.count })),
    };
  }

  private mapRow(row: any): UnansweredQuestion {
    return {
      id: row.id, tenantId: row.tenant_id,
      conversationId: String(row.conversation_id ?? '').slice(0, GAP_ID_MAX),
      question: String(row.question ?? '').slice(0, UNANSWERED_QUESTION_MAX), confidence: row.confidence,
      retrievalStatus: row.retrieval_status, escalationStatus: row.escalation_status,
      resolvedAt: row.resolved_at ? String(row.resolved_at).slice(0, GAP_TIMESTAMP_MAX) : row.resolved_at,
      clusterId: row.cluster_id ? String(row.cluster_id).slice(0, GAP_ID_MAX) : row.cluster_id,
      clusterTopic: row.cluster_topic ? String(row.cluster_topic).slice(0, CLUSTER_TOPIC_MAX) : undefined,
      createdAt: String(row.created_at ?? '').slice(0, GAP_TIMESTAMP_MAX),
    };
  }
}

export class UnansweredQuestionClusterRepository {
  constructor(private db: SqlDatabase) {}

  findOrCreate(tenantId: string, topic: string, questionPattern: string, confidence: number): UnansweredQuestionCluster {
    assertTenantId(tenantId);
    // Normalize before lookup AND insert, so a huge caller-supplied topic
    // is stored capped and repeat captures still find the same cluster.
    topic = String(topic || 'general').slice(0, CLUSTER_TOPIC_MAX);
    questionPattern = String(questionPattern ?? '').slice(0, CLUSTER_QUESTION_PATTERN_MAX);
    const existing = this.db.prepare(`SELECT ${CLUSTER_READ_COLS} FROM unanswered_question_clusters WHERE tenant_id = ? AND topic = ?`).get(tenantId, topic) as any;
    const now = new Date().toISOString();
    if (existing) {
      this.db.prepare('UPDATE unanswered_question_clusters SET occurrence_count = occurrence_count + 1, avg_confidence = (COALESCE(avg_confidence, 0) * occurrence_count + ?) / (occurrence_count + 1), last_occurrence_at = ? WHERE id = ? AND tenant_id = ?').run(confidence, now, existing.id, tenantId);
      return this.findById(existing.id, tenantId)!;
    }
    const id = generateId();
    this.db.prepare(
      'INSERT INTO unanswered_question_clusters (id, tenant_id, topic, question_pattern, occurrence_count, avg_confidence, last_occurrence_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, tenantId, topic, questionPattern, 1, confidence, now, now);
    return this.findById(id, tenantId)!;
  }

  findById(id: string, tenantId?: string): UnansweredQuestionCluster | null {
    // security115: optional tenant scope (security114 pattern).
    const row = tenantId
      ? this.db.prepare(`SELECT ${CLUSTER_READ_COLS} FROM unanswered_question_clusters WHERE id = ? AND tenant_id = ?`).get(id, tenantId) as any
      : this.db.prepare(`SELECT ${CLUSTER_READ_COLS} FROM unanswered_question_clusters WHERE id = ?`).get(id) as any;
    return row ? this.mapRow(row) : null;
  }

  listByTenant(tenantId: string, limit?: number, offset?: number, period?: 'today' | 'week' | 'month'): UnansweredQuestionCluster[] {
    assertTenantId(tenantId);
    // dash0153: the dashboard sends ?period= with this list and its
    // empty state promises "in this period", but the route/repo
    // ignored it — under Today every all-time group rendered with
    // lifetime asked/answered counts. In a period, groups and
    // their counts come from the questions asked in that window
    // (answered = those questions now resolved, the getStats
    // definition); no period keeps the lifetime list unchanged.
    const start = gapPeriodStart(period);
    if (start) {
      const rows = this.db.prepare(
        `SELECT c.id, c.tenant_id, substr(c.topic, 1, ${CLUSTER_TOPIC_MAX}) AS topic,
                substr(c.question_pattern, 1, ${CLUSTER_QUESTION_PATTERN_MAX}) AS question_pattern,
                COUNT(*) AS occurrence_count, AVG(q.confidence) AS avg_confidence,
                COALESCE(SUM(CASE WHEN q.resolved_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS resolution_count,
                substr(MAX(q.created_at), 1, ${GAP_TIMESTAMP_MAX}) AS last_occurrence_at,
                substr(c.created_at, 1, ${GAP_TIMESTAMP_MAX}) AS created_at
           FROM unanswered_question_clusters c
           JOIN unanswered_questions q ON q.cluster_id = c.id AND q.tenant_id = c.tenant_id AND q.created_at >= ?
          WHERE c.tenant_id = ?
          GROUP BY c.id, c.tenant_id, c.topic, c.question_pattern, c.created_at
          ORDER BY occurrence_count DESC, c.id DESC LIMIT ? OFFSET ?`,
      ).all(start, tenantId, clampGapLimit(limit), clampGapOffset(offset)) as any[];
      return rows.map(r => this.mapRow(r));
    }
    const rows = this.db.prepare(`SELECT ${CLUSTER_READ_COLS} FROM unanswered_question_clusters WHERE tenant_id = ? ORDER BY occurrence_count DESC, id DESC LIMIT ? OFFSET ?`).all(tenantId, clampGapLimit(limit), clampGapOffset(offset)) as any[];
    return rows.map(r => this.mapRow(r));
  }

  private mapRow(row: any): UnansweredQuestionCluster {
    return {
      id: row.id, tenantId: row.tenant_id,
      topic: String(row.topic ?? '').slice(0, CLUSTER_TOPIC_MAX),
      questionPattern: String(row.question_pattern ?? '').slice(0, CLUSTER_QUESTION_PATTERN_MAX), occurrenceCount: row.occurrence_count,
      avgConfidence: row.avg_confidence, resolutionCount: row.resolution_count,
      lastOccurrenceAt: String(row.last_occurrence_at ?? '').slice(0, GAP_TIMESTAMP_MAX),
      createdAt: String(row.created_at ?? '').slice(0, GAP_TIMESTAMP_MAX),
    };
  }
}

export class KnowledgeSuggestionRepository {
  constructor(private db: SqlDatabase) {}

  create(data: { tenantId: string; clusterId?: string; suggestionType: string; title: string; description?: string; impactScore: number }): KnowledgeSuggestion {
    assertTenantId(data.tenantId);
    return this.insertSuggestion(
      data, tenantOwnedClusterId(this.db, data.tenantId, data.clusterId),
    );
  }

  private insertSuggestion(
    data: { tenantId: string; suggestionType: string; title: string; description?: string; impactScore: number },
    clusterId: string | null,
  ): KnowledgeSuggestion {
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO knowledge_suggestions (id, tenant_id, cluster_id, suggestion_type, title, description, impact_score, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      id, data.tenantId, clusterId, data.suggestionType,
      String(data.title ?? '').slice(0, SUGGESTION_TITLE_MAX),
      data.description ? String(data.description).slice(0, SUGGESTION_DESCRIPTION_MAX) : null,
      data.impactScore, now,
    );
    return this.findById(id, data.tenantId)!;
  }

  // security110: optional tenantId scopes the read in SQL — the
  // dismiss/apply routes compared tenantId only after loading the
  // foreign row (title/description derived from that tenant's
  // unanswered questions). Unscoped legacy calls unchanged.
  findById(id: string, tenantId?: string): KnowledgeSuggestion | null {
    const row = (tenantId
      ? this.db.prepare(`SELECT ${SUGGESTION_READ_COLS} FROM knowledge_suggestions WHERE id = ? AND tenant_id = ?`).get(id, tenantId)
      : this.db.prepare(`SELECT ${SUGGESTION_READ_COLS} FROM knowledge_suggestions WHERE id = ?`).get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  listByTenant(tenantId: string, status?: string, limit?: number, offset?: number): KnowledgeSuggestion[] {
    assertTenantId(tenantId);
    const conditions = ['tenant_id = ?'];
    const params: any[] = [tenantId];
    // The dashboard vocabulary is pending/applied/dismissed; stored rows
    // use 'active' for pending (schema default + CHECK constraint).
    const normalized = status === 'pending' ? 'active' : status;
    if (normalized) { conditions.push('status = ?'); params.push(normalized); }
    const rows = this.db.prepare(`SELECT ${SUGGESTION_READ_COLS} FROM knowledge_suggestions WHERE ${conditions.join(' AND ')} ORDER BY impact_score DESC, id DESC LIMIT ? OFFSET ?`).all(...params, clampGapLimit(limit), clampGapOffset(offset)) as any[];
    return rows.map(r => this.mapRow(r));
  }

  /** Active-only, tenant-scoped transitions (same guard as the
   *  knowledge-quality store): a non-active suggestion must never be
   *  flipped — dismissing an applied one rewrites history and makes the
   *  gap re-draftable, applying a dismissed one fakes a KB fix that never
   *  happened. Returns whether the transition actually happened. */
  dismiss(id: string, tenantId: string): boolean {
    assertTenantId(tenantId);
    const r: any = this.db.prepare(
      "UPDATE knowledge_suggestions SET status = 'dismissed' WHERE id = ? AND tenant_id = ? AND status = 'active'"
    ).run(id, tenantId);
    return Number(r?.changes ?? r?.rowCount ?? 0) === 1;
  }

  apply(id: string, tenantId: string): boolean {
    assertTenantId(tenantId);
    const r: any = this.db.prepare(
      "UPDATE knowledge_suggestions SET status = 'applied' WHERE id = ? AND tenant_id = ? AND status = 'active'"
    ).run(id, tenantId);
    return Number(r?.changes ?? r?.rowCount ?? 0) === 1;
  }

  generateFromClusters(tenantId: string): KnowledgeSuggestion[] {
    assertTenantId(tenantId);
    // Bounded batch: at most SUGGESTION_GENERATE_MAX creates per call.
    // Clusters already holding an active suggestion are excluded in SQL
    // (regenerating must not stack duplicate pending cards), so a repeat
    // call progresses to lower-occurrence clusters instead of
    // re-scanning the same suggested top rows and starving the rest.
    const clusters = this.db.prepare(
      `SELECT c.id, substr(c.topic, 1, ${CLUSTER_TOPIC_MAX}) AS topic, c.occurrence_count, c.avg_confidence FROM unanswered_question_clusters c
       WHERE c.tenant_id = ?
         AND NOT EXISTS (
           SELECT 1 FROM knowledge_suggestions s
           WHERE s.tenant_id = c.tenant_id AND s.cluster_id = c.id AND s.status = 'active'
         )
       ORDER BY c.occurrence_count DESC, c.id DESC LIMIT ?`
    ).all(tenantId, SUGGESTION_GENERATE_MAX) as any[];
    const suggestions: KnowledgeSuggestion[] = [];
    for (const cluster of clusters) {
      const topic = String(cluster.topic ?? '').slice(0, CLUSTER_TOPIC_MAX);
      const title = `Add documentation for "${topic}"`;
      const desc = `Customers have asked about "${topic}" ${cluster.occurrence_count} time(s). Consider adding knowledge base content.`;
      // Clusters above are already tenant-scoped in SQL, so the
      // linkage is verified — no per-row ownership probe per create.
      suggestions.push(this.insertSuggestion({
        tenantId,
        suggestionType: topic.includes('pricing') || topic.includes('cost') ? 'update_faq' : 'add_document',
        title, description: desc, impactScore: cluster.occurrence_count * (1 - cluster.avg_confidence),
      }, cluster.id));
    }
    return suggestions;
  }

  private mapRow(row: any): KnowledgeSuggestion {
    return {
      id: row.id, tenantId: row.tenant_id,
      clusterId: row.cluster_id ? String(row.cluster_id).slice(0, GAP_ID_MAX) : row.cluster_id,
      suggestionType: row.suggestion_type,
      // Read-side caps: rows stored before the write caps (or by another
      // writer) must not reach the dashboard verbatim.
      title: String(row.title ?? '').slice(0, SUGGESTION_TITLE_MAX),
      description: row.description ? String(row.description).slice(0, SUGGESTION_DESCRIPTION_MAX) : row.description,
      impactScore: row.impact_score,
      status: row.status, occurrenceCount: row.occurrence_count,
      createdAt: String(row.created_at ?? '').slice(0, GAP_TIMESTAMP_MAX),
    };
  }
}

export class CitationAnalyticsRepository {
  constructor(private db: SqlDatabase) {}

  recordCitation(tenantId: string, documentId: string, confidence: number): void {
    assertTenantId(tenantId);
    // security106: a document that exists under another tenant must
    // never mint/increment a citation row here — getOverview joins
    // the filename, so a cross-tenant row leaks the other tenant's
    // document name into this tenant's dashboard. Unknown ids keep
    // legacy behaviour (the FK rejects them on insert).
    const doc = this.db.prepare('SELECT tenant_id FROM kb_documents WHERE id = ?').get(documentId) as any;
    if (doc && doc.tenant_id !== tenantId) return;
    const existing = this.db.prepare('SELECT * FROM citation_analytics WHERE tenant_id = ? AND document_id = ?').get(tenantId, documentId) as any;
    const now = new Date().toISOString();
    // dash2353: count-weighted running mean. The old
    // (avg + new) / 2 decay gave the newest quote 50% weight
    // forever — 100 quotes at 0.9 read 50% after one 0.1.
    // SET RHS reads the pre-update row on sqlite and postgres,
    // so total_citations here is the old count. Same formula on
    // every unanswered-cluster twin.
    if (existing) {
      this.db.prepare('UPDATE citation_analytics SET total_citations = total_citations + 1, avg_confidence = (COALESCE(avg_confidence, 0) * total_citations + ?) / (total_citations + 1), last_cited_at = ? WHERE id = ? AND tenant_id = ?').run(confidence, now, existing.id, tenantId);
    } else {
      const id = generateId();
      this.db.prepare('INSERT INTO citation_analytics (id, tenant_id, document_id, total_citations, unique_conversations, avg_confidence, last_cited_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(id, tenantId, documentId, 1, 1, confidence, now, now);
    }
  }

  getOverview(tenantId: string): { totalCitations: number; avgConfidence: number | null; averageConfidence: number | null; uniqueDocuments: number; topDocuments: any[]; unusedDocuments: any[] } {
    const totalRow = this.db.prepare('SELECT COALESCE(SUM(total_citations), 0) as c FROM citation_analytics WHERE tenant_id = ?').get(tenantId) as any;
    // dash2353: citation-weighted mean, not AVG of per-document
    // averages (a 1-citation doc cancelled a 100-citation one).
    // No citations measured is null ("not measured"), never a
    // fabricated 0% match strength.
    const avgRow = this.db.prepare(
      `SELECT CASE WHEN COALESCE(SUM(total_citations), 0) > 0
         THEN SUM(COALESCE(avg_confidence, 0) * total_citations) * 1.0 / SUM(total_citations)
       END as c FROM citation_analytics WHERE tenant_id = ?`,
    ).get(tenantId) as any;
    const averageConfidence = avgRow?.c == null ? null : Number(avgRow.c);
    const uniqueRow = this.db.prepare('SELECT COUNT(DISTINCT document_id) as c FROM citation_analytics WHERE tenant_id = ?').get(tenantId) as any;
    // security106: tenant-condition the JOIN (same shape as every KB
    // retrieval JOIN) so a legacy/planted citation row pointing at
    // another tenant's document reads filename null, never theirs.
    const topDocs = this.db.prepare('SELECT c.*, d.filename FROM citation_analytics c LEFT JOIN kb_documents d ON d.id = c.document_id AND d.tenant_id = c.tenant_id WHERE c.tenant_id = ? ORDER BY c.total_citations DESC LIMIT 10').all(tenantId) as any[];
    const unusedDocs = this.db.prepare('SELECT d.id, d.filename FROM kb_documents d WHERE d.tenant_id = ? AND d.id NOT IN (SELECT document_id FROM citation_analytics WHERE tenant_id = ?)').all(tenantId, tenantId) as any[];
    return {
      totalCitations: totalRow?.c || 0,
      avgConfidence: averageConfidence,
      averageConfidence,
      uniqueDocuments: uniqueRow?.c || 0,
      topDocuments: topDocs.map(r => ({ id: r.id, filename: r.filename, documentName: r.filename, citationCount: r.total_citations, citations: r.total_citations, avgConfidence: r.avg_confidence, lastCited: r.last_cited_at })),
      unusedDocuments: unusedDocs.map(r => ({ id: r.id, filename: r.filename })),
    };
  }

  getConfidenceDistribution(tenantId: string): { range: string; count: number; documents: number }[] {
    // dash1653-dec29: count answers quoted, not documents. The
    // panel describes how closely quoted text matched each
    // question, but COUNT(*) weighted a document quoted once the
    // same as one quoted 1,000 times, so a mostly-weak answer
    // stream could render half strong. Documents are bucketed by
    // their lifetime average (the only per-answer signal stored),
    // weighted by total_citations; `documents` ships beside so
    // the panel can name both units. A NULL avg_confidence row
    // was never measured — it used to fall into ELSE and read as
    // a strong match; excluded, same null honesty as dash2353.
    const rows = this.db.prepare(`
      SELECT CASE WHEN avg_confidence < 0.3 THEN 'low' WHEN avg_confidence < 0.7 THEN 'medium' ELSE 'high' END as range,
             COALESCE(SUM(total_citations), 0) as count, COUNT(*) as documents
      FROM citation_analytics
      WHERE tenant_id = ? AND avg_confidence IS NOT NULL
      GROUP BY range
    `).all(tenantId) as any[];
    return rows.map(r => ({
      range: r.range,
      count: Number(r.count) || 0,
      documents: Number(r.documents) || 0,
    }));
  }
}

export class ConversationInsightsRepository {
  constructor(private db: SqlDatabase) {}

  upsertDaily(tenantId: string, date: string, data: Partial<ConversationInsights>): void {
    assertTenantId(tenantId);
    const existing = this.db.prepare('SELECT * FROM conversation_insights WHERE tenant_id = ? AND date = ?').get(tenantId, date) as any;
    const now = new Date().toISOString();
    if (existing) {
      const sets: string[] = [];
      const vals: any[] = [];
      if (data.totalConversations !== undefined) { sets.push('total_conversations = ?'); vals.push(data.totalConversations); }
      if (data.totalMessages !== undefined) { sets.push('total_messages = ?'); vals.push(data.totalMessages); }
      if (data.aiResponses !== undefined) { sets.push('ai_responses = ?'); vals.push(data.aiResponses); }
      if (data.humanEscalations !== undefined) { sets.push('human_escalations = ?'); vals.push(data.humanEscalations); }
      if (data.containmentRate !== undefined) { sets.push('containment_rate = ?'); vals.push(data.containmentRate); }
      if (data.avgConfidence !== undefined) { sets.push('avg_confidence = ?'); vals.push(data.avgConfidence); }
      if (data.avgConversationLength !== undefined) { sets.push('avg_conversation_length = ?'); vals.push(data.avgConversationLength); }
      if (data.avgSentiment !== undefined) { sets.push('avg_sentiment = ?'); vals.push(data.avgSentiment); }
      if (data.topIntents !== undefined) { sets.push('top_intents = ?'); vals.push(JSON.stringify(data.topIntents)); }
      if (sets.length === 0) return;
      sets.push('created_at = ?');
      vals.push(now);
      vals.push(existing.id);
      this.db.prepare(`UPDATE conversation_insights SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
    } else {
      const id = generateId();
      this.db.prepare(
        'INSERT INTO conversation_insights (id, tenant_id, date, total_conversations, total_messages, ai_responses, human_escalations, containment_rate, avg_confidence, avg_conversation_length, avg_sentiment, top_intents, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(id, tenantId, date, data.totalConversations || 0, data.totalMessages || 0, data.aiResponses || 0, data.humanEscalations || 0, data.containmentRate || 0, data.avgConfidence || 0, data.avgConversationLength || 0, data.avgSentiment || 0, JSON.stringify(data.topIntents || []), now);
    }
  }

  getOverview(tenantId: string, days = 30): ConversationInsights | { totalConversations: number; totalMessages: number; aiResponses: number; humanEscalations: number; containmentRate: number; avgConfidence: number; avgConversationLength: number; } {
    const rows = this.db.prepare('SELECT * FROM conversation_insights WHERE tenant_id = ? ORDER BY date DESC LIMIT ?').all(tenantId, days) as any[];
    if (rows.length === 0) {
      return { totalConversations: 0, totalMessages: 0, aiResponses: 0, humanEscalations: 0, containmentRate: 0, avgConfidence: 0, avgConversationLength: 0 };
    }
    const result: any = { totalConversations: 0, totalMessages: 0, aiResponses: 0, humanEscalations: 0, containmentRate: 0, avgConfidence: 0, avgConversationLength: 0 };
    for (const r of rows) {
      result.totalConversations += r.total_conversations;
      result.totalMessages += r.total_messages;
      result.aiResponses += r.ai_responses;
      result.humanEscalations += r.human_escalations;
      result.avgConfidence += r.avg_confidence;
      result.avgConversationLength += r.avg_conversation_length;
    }
    result.containmentRate = result.totalConversations > 0 ? ((result.totalConversations - result.humanEscalations) / result.totalConversations) * 100 : 0;
    result.avgConfidence = rows.length > 0 ? result.avgConfidence / rows.length : 0;
    result.avgConversationLength = rows.length > 0 ? result.avgConversationLength / rows.length : 0;
    return result;
  }

  getTrend(tenantId: string, days = 30): ConversationInsights[] {
    assertTenantId(tenantId);
    const rows = this.db.prepare('SELECT * FROM conversation_insights WHERE tenant_id = ? ORDER BY date ASC LIMIT ?').all(tenantId, days) as any[];
    return rows.map(r => ({
      id: r.id, tenantId: r.tenant_id, date: r.date,
      totalConversations: r.total_conversations, totalMessages: r.total_messages,
      aiResponses: r.ai_responses, humanEscalations: r.human_escalations,
      containmentRate: r.containment_rate, avgConfidence: r.avg_confidence,
      avgConversationLength: r.avg_conversation_length, avgSentiment: r.avg_sentiment,
      topIntents: JSON.parse(r.top_intents || '[]'), createdAt: r.created_at,
    }));
  }
}

export class TeamMemberRepository {
  constructor(private db: SqlDatabase) {}

  add(tenantId: string, userId: string, email: string, name: string, role: TeamRole, invitedBy: string): TeamMember {
    assertTenantId(tenantId);
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO team_members (id, tenant_id, user_id, email, name, role, invited_by, joined_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, tenantId, userId, email, name, role, invitedBy, now, now, now);
    return this.findById(id, tenantId)!;
  }

  // security114: optional tenantId scopes the id-keyed read to the
  // row's own tenant (foreign member email must not load before
  // the route 404); unscoped legacy callers unchanged.
  findById(id: string, tenantId?: string): TeamMember | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM team_members WHERE id = ? AND tenant_id = ?').get(id, tenantId)
      : this.db.prepare('SELECT * FROM team_members WHERE id = ?').get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  findByTenant(tenantId: string): TeamMember[] {
    assertTenantId(tenantId);
    const rows = this.db.prepare('SELECT * FROM team_members WHERE tenant_id = ? ORDER BY created_at ASC').all(tenantId) as any[];
    return rows.map(r => this.mapRow(r));
  }

  /** Async-pool read: same rows/order/mapRow as `findByTenant`, off the sync bridge. */
  async findByTenantAsync(asyncDb: AsyncSqlDatabase, tenantId: string): Promise<TeamMember[]> {
    assertTenantId(tenantId);
    const rows = await asyncDb.query(
      'SELECT * FROM team_members WHERE tenant_id = ? ORDER BY created_at ASC', [tenantId],
    );
    return rows.map(r => this.mapRow(r));
  }

  findByUser(userId: string): TeamMember[] {
    const rows = this.db.prepare('SELECT * FROM team_members WHERE user_id = ?').all(userId) as any[];
    return rows.map(r => this.mapRow(r));
  }

  findByTenantAndUser(tenantId: string, userId: string): TeamMember | null {
    assertTenantId(tenantId);
    const row = this.db.prepare('SELECT * FROM team_members WHERE tenant_id = ? AND user_id = ?').get(tenantId, userId) as any;
    return row ? this.mapRow(row) : null;
  }

  updateRole(id: string, role: TeamRole, tenantId?: string): TeamMember | null {
    // security103: optional tenant scope — a caller in tenant A's
    // context must not flip (or read back) tenant B's member by id.
    // Unscoped legacy callers keep the exact old behaviour.
    if (tenantId) {
      const result = this.db.prepare('UPDATE team_members SET role = ?, updated_at = ? WHERE id = ? AND tenant_id = ?')
        .run(role, new Date().toISOString(), id, tenantId);
      if (result.changes === 0) return null;
      return this.findById(id, tenantId);
    }
    this.db.prepare('UPDATE team_members SET role = ?, updated_at = ? WHERE id = ?').run(role, new Date().toISOString(), id);
    return this.findById(id);
  }

  remove(id: string, tenantId: string): boolean {
    assertTenantId(tenantId);
    const result = this.db.prepare('DELETE FROM team_members WHERE id = ? AND tenant_id = ?').run(id, tenantId);
    return result.changes > 0;
  }

  /**
   * Remove every member except the given user (pre-hijack claim purge:
   * an accomplice an unverified squatter seated as admin must not keep
   * access after the mailbox owner claims the account).
   */
  removeAllExcept(tenantId: string, keepUserId: string): number {
    assertTenantId(tenantId);
    const result = this.db.prepare('DELETE FROM team_members WHERE tenant_id = ? AND user_id != ?')
      .run(tenantId, keepUserId);
    return result.changes;
  }

  transferOwnership(tenantId: string, newOwnerUserId: string, newOwnerEmail: string, newOwnerName: string): TeamMember | null {
    assertTenantId(tenantId);
    const now = new Date().toISOString();
    const tenant = this.db.prepare('SELECT owner_id FROM tenants WHERE id = ?').get(tenantId) as any;
    if (!tenant) return null;
    const previousOwnerId: string | null = tenant.owner_id || null;
    this.db.transaction(() => {
      // tenants.owner_id is the source of ownership (roleForUser, tenant
      // update/delete, billing). The old implementation only flipped
      // team_members roles, so the previous owner kept full owner access
      // forever and the new owner could not manage the tenant row.
      this.db.prepare('UPDATE tenants SET owner_id = ?, updated_at = ? WHERE id = ?')
        .run(newOwnerUserId, now, tenantId);
      // Demote every other 'owner' team row, then promote the target
      // (inserting their row if they somehow do not have one yet).
      this.db.prepare('UPDATE team_members SET role = ?, updated_at = ? WHERE tenant_id = ? AND role = ? AND user_id != ?')
        .run('admin', now, tenantId, 'owner', newOwnerUserId);
      const target = this.findByTenantAndUser(tenantId, newOwnerUserId);
      if (target) {
        this.db.prepare('UPDATE team_members SET role = ?, email = ?, name = ?, updated_at = ?, joined_at = ? WHERE tenant_id = ? AND user_id = ?')
          .run('owner', newOwnerEmail, newOwnerName, now, now, tenantId, newOwnerUserId);
      } else {
        this.add(tenantId, newOwnerUserId, newOwnerEmail, newOwnerName, 'owner', previousOwnerId || newOwnerUserId);
      }
      // The previous owner becomes an admin instead of silently keeping
      // owner rights (via owner_id) or losing all access (signup owners
      // often have no team row at all).
      if (previousOwnerId && previousOwnerId !== newOwnerUserId
        && !this.findByTenantAndUser(tenantId, previousOwnerId)) {
        const prev = this.db.prepare('SELECT email, name FROM users WHERE id = ?').get(previousOwnerId) as any;
        if (prev) {
          this.add(tenantId, previousOwnerId, prev.email, prev.name, 'admin', newOwnerUserId);
        }
      }
    })();
    return this.findByTenantAndUser(tenantId, newOwnerUserId);
  }

  countByTenant(tenantId: string): number {
    assertTenantId(tenantId);
    const row = this.db.prepare('SELECT COUNT(*) as c FROM team_members WHERE tenant_id = ?').get(tenantId) as any;
    return row?.c || 0;
  }

  private mapRow(row: any): TeamMember {
    return {
      id: row.id, tenantId: row.tenant_id, userId: row.user_id, email: row.email, name: row.name,
      role: row.role, invitedBy: row.invited_by, joinedAt: row.joined_at,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
}

export class InvitationRepository {
  constructor(private db: SqlDatabase) {}

  create(tenantId: string, email: string, role: TeamRole, invitedBy: string, invitedByName: string, token: string, expiresAt: string): Invitation {
    assertTenantId(tenantId);
    const id = generateId();
    const now = new Date().toISOString();
    // Invite tokens are 7-day bearer credentials for joining a workspace,
    // so only the SHA-256 hash is stored (same treatment as verify/reset/
    // refresh tokens): a database leak must not hand out live join links.
    // The caller keeps the raw token to email/return once; the row this
    // returns therefore carries the hash, never the usable token. Emails
    // are normalized like user emails so case variants cannot duplicate.
    this.db.prepare(
      'INSERT INTO invitations (id, tenant_id, email, role, token, invited_by, invited_by_name, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, tenantId, email.trim().toLowerCase(), role, hashToken(token), invitedBy, invitedByName, expiresAt, now, now);
    return this.findById(id, tenantId)!;
  }

  findById(id: string, tenantId?: string): Invitation | null {
    // security115: optional tenant scope — row carries invitee email
    // + token hash; a tenant-known caller must not load a foreign one.
    const row = tenantId
      ? this.db.prepare('SELECT * FROM invitations WHERE id = ? AND tenant_id = ?').get(id, tenantId) as any
      : this.db.prepare('SELECT * FROM invitations WHERE id = ?').get(id) as any;
    return row ? this.mapRow(row) : null;
  }

  findByToken(token: string): Invitation | null {
    // Hash-only (security20, same rationale as verify/reset above):
    // the plaintext fallback accepted the stored hash as a live join
    // token. Pre-hashing invites carried a 7-day TTL from issue.
    const row = this.db.prepare('SELECT * FROM invitations WHERE token = ?').get(hashToken(token)) as any;
    return row ? this.mapRow(row) : null;
  }

  listByTenant(tenantId: string, status?: string): Invitation[] {
    assertTenantId(tenantId);
    if (status) {
      const rows = this.db.prepare('SELECT * FROM invitations WHERE tenant_id = ? AND status = ? ORDER BY created_at DESC').all(tenantId, status) as any[];
      return rows.map(r => this.mapRow(r));
    }
    const rows = this.db.prepare('SELECT * FROM invitations WHERE tenant_id = ? ORDER BY created_at DESC').all(tenantId) as any[];
    return rows.map(r => this.mapRow(r));
  }

  accept(id: string, tenantId?: string): boolean {
    // security103: optional tenant scope — a caller in tenant A's
    // context must not flip tenant B's pending invitation by id.
    // Unscoped legacy callers keep the exact old behaviour.
    if (tenantId) {
      const result = this.db.prepare('UPDATE invitations SET status = ?, updated_at = ? WHERE id = ? AND tenant_id = ?')
        .run('accepted', new Date().toISOString(), id, tenantId);
      return result.changes > 0;
    }
    const result = this.db.prepare('UPDATE invitations SET status = ?, updated_at = ? WHERE id = ?').run('accepted', new Date().toISOString(), id);
    return result.changes > 0;
  }

  cancel(id: string, tenantId: string): boolean {
    assertTenantId(tenantId);
    const result = this.db.prepare("UPDATE invitations SET status = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND status = 'pending'").run('cancelled', new Date().toISOString(), id, tenantId);
    return result.changes > 0;
  }

  /** Cancel every pending invite of a tenant (pre-hijack claim purge). */
  cancelPendingForTenant(tenantId: string): number {
    assertTenantId(tenantId);
    const result = this.db.prepare(
      "UPDATE invitations SET status = ?, updated_at = ? WHERE tenant_id = ? AND status = 'pending'"
    ).run('cancelled', new Date().toISOString(), tenantId);
    return result.changes;
  }

  expirePending(): number {
    const result = this.db.prepare("UPDATE invitations SET status = ?, updated_at = ? WHERE status = 'pending' AND expires_at < ?")
      .run('expired', new Date().toISOString(), new Date().toISOString());
    return result.changes;
  }

  private mapRow(row: any): Invitation {
    return {
      id: row.id, tenantId: row.tenant_id, email: row.email, role: row.role,
      token: row.token, invitedBy: row.invited_by, invitedByName: row.invited_by_name,
      status: row.status, expiresAt: row.expires_at, createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
}

export class ActivityRepository {
  constructor(private db: SqlDatabase) {}

  record(tenantId: string, userId: string, userName: string, action: string, entityType: string, entityId?: string, metadata: Record<string, unknown> = {}): ActivityEvent {
    assertTenantId(tenantId);
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO activity_history (id, tenant_id, user_id, user_name, action, entity_type, entity_id, metadata, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, tenantId, userId, userName, action, entityType, entityId || null, JSON.stringify(metadata), now);
    return this.findById(id, tenantId)!;
  }

  findById(id: string, tenantId?: string): ActivityEvent | null {
    // security115: optional tenant scope (security114 pattern).
    const row = tenantId
      ? this.db.prepare('SELECT * FROM activity_history WHERE id = ? AND tenant_id = ?').get(id, tenantId) as any
      : this.db.prepare('SELECT * FROM activity_history WHERE id = ?').get(id) as any;
    return row ? this.mapRow(row) : null;
  }

  listByTenant(tenantId: string, page = 1, limit = 20): { events: ActivityEvent[]; total: number } {
    page = Math.max(1, Math.floor(page) || 1);
    limit = Math.min(100, Math.max(1, Math.floor(limit) || 20));
    const total = (this.db.prepare('SELECT COUNT(*) as c FROM activity_history WHERE tenant_id = ?').get(tenantId) as any).c;
    const rows = this.db.prepare('SELECT * FROM activity_history WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?')
      .all(tenantId, limit, (page - 1) * limit) as any[];
    return { events: rows.map(r => this.mapRow(r)), total };
  }

  private mapRow(row: any): ActivityEvent {
    return {
      id: row.id, tenantId: row.tenant_id, userId: row.user_id, userName: row.user_name,
      action: row.action, entityType: row.entity_type, entityId: row.entity_id,
      metadata: JSON.parse(row.metadata || '{}'), createdAt: row.created_at,
    };
  }
}

export class AuditLogRepository {
  constructor(private db: SqlDatabase) {}

  record(tenantId: string, data: { userId?: string; userName?: string; eventType: string; resourceType: string; resourceId?: string; details?: string; ipAddress?: string; userAgent?: string }): AuditLogEntry {
    assertTenantId(tenantId);
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO audit_logs (id, tenant_id, user_id, user_name, event_type, resource_type, resource_id, details, ip_address, user_agent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, tenantId, data.userId || null, data.userName || null, data.eventType, data.resourceType, data.resourceId || null, data.details || '', data.ipAddress || null, data.userAgent || null, now);
    return this.findById(id, tenantId)!;
  }

  findById(id: string, tenantId?: string): AuditLogEntry | null {
    // security115: optional tenant scope — row carries details + IP.
    const row = tenantId
      ? this.db.prepare('SELECT * FROM audit_logs WHERE id = ? AND tenant_id = ?').get(id, tenantId) as any
      : this.db.prepare('SELECT * FROM audit_logs WHERE id = ?').get(id) as any;
    return row ? this.mapRow(row) : null;
  }

  listByTenant(tenantId: string, filter?: { eventType?: string; resourceType?: string; from?: string; to?: string; search?: string }, page = 1, limit = 50): { entries: AuditLogEntry[]; total: number } {
    const conditions = ['tenant_id = ?'];
    const params: any[] = [tenantId];
    if (filter?.eventType) { conditions.push('event_type = ?'); params.push(filter.eventType); }
    if (filter?.resourceType) { conditions.push('resource_type = ?'); params.push(filter.resourceType); }
    if (filter?.from) { conditions.push('created_at >= ?'); params.push(filter.from); }
    if (filter?.to) { conditions.push('created_at <= ?'); params.push(filter.to); }
    if (filter?.search) { conditions.push('(LOWER(details) LIKE LOWER(?) OR LOWER(user_name) LIKE LOWER(?) OR LOWER(resource_type) LIKE LOWER(?))'); const s = `%${filter.search}%`; params.push(s, s, s); }
    const where = conditions.join(' AND ');
    const total = (this.db.prepare(`SELECT COUNT(*) as c FROM audit_logs WHERE ${where}`).get(...params) as any).c;
    const rows = this.db.prepare(`SELECT * FROM audit_logs WHERE ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .all(...params, limit, (page - 1) * limit) as any[];
    return { entries: rows.map(r => this.mapRow(r)), total };
  }

  exportByTenant(tenantId: string, filter?: { eventType?: string; from?: string; to?: string }): AuditLogEntry[] {
    assertTenantId(tenantId);
    const conditions = ['tenant_id = ?'];
    const params: any[] = [tenantId];
    if (filter?.eventType) { conditions.push('event_type = ?'); params.push(filter.eventType); }
    if (filter?.from) { conditions.push('created_at >= ?'); params.push(filter.from); }
    if (filter?.to) { conditions.push('created_at <= ?'); params.push(filter.to); }
    const where = conditions.join(' AND ');
    // Bounded export: an unbounded audit export is one giant sync read.
    const rows = this.db.prepare(`SELECT * FROM audit_logs WHERE ${where} ORDER BY created_at DESC LIMIT 10000`).all(...params) as any[];
    return rows.map(r => this.mapRow(r));
  }

  private mapRow(row: any): AuditLogEntry {
    return {
      id: row.id, tenantId: row.tenant_id, userId: row.user_id, userName: row.user_name,
      eventType: row.event_type, resourceType: row.resource_type, resourceId: row.resource_id,
      details: row.details, ipAddress: row.ip_address, userAgent: row.user_agent, createdAt: row.created_at,
    };
  }
}

/**
 * Per-tenant count caps (security58): webhooks and API keys were the
 * last tenant-config rows with no count bound (KB/documents/data
 * sources/team seats are plan-capped). Unbounded webhooks fan every
 * event out to N delivery rows + N outbound sends; unbounded API
 * keys mint never-expiring credentials without limit. 20 each is far
 * above real use (7 webhook event types exist). Enforced in create()
 * so no caller can bypass; routes surface ResourceLimitError as 400.
 * Deleting a webhook / revoking a key frees a slot.
 */
export const MAX_WEBHOOKS_PER_TENANT = 20;
export const MAX_API_KEYS_PER_TENANT = 20;

export class ResourceLimitError extends Error {
  readonly code = 'RESOURCE_LIMIT';
  constructor(message: string) {
    super(message);
    this.name = 'ResourceLimitError';
  }
}

export class EnhancedApiKeyRepository {
  constructor(private db: SqlDatabase) {}

  countActiveByTenant(tenantId: string): number {
    assertTenantId(tenantId);
    const row = this.db.prepare(
      'SELECT COUNT(*) as c FROM tenant_api_keys WHERE tenant_id = ? AND revoked_at IS NULL',
    ).get(tenantId) as any;
    return Number(row?.c ?? 0);
  }

  create(tenantId: string, label: string, role: string, createdBy: string, expiresAt?: string, permissions?: ApiKeyPermission[]): { key: string; record: EnhancedApiKey } {
    return this.createWithGeneratedKey(tenantId, label, role, createdBy, expiresAt, permissions, null);
  }

  /** freeze-dec30: same create, key hashed off the sync bcrypt path. */
  async createAsync(tenantId: string, label: string, role: string, createdBy: string, expiresAt?: string, permissions?: ApiKeyPermission[]): Promise<{ key: string; record: EnhancedApiKey }> {
    return this.createWithGeneratedKey(tenantId, label, role, createdBy, expiresAt, permissions, await generateApiKeyAsync());
  }

  private createWithGeneratedKey(tenantId: string, label: string, role: string, createdBy: string, expiresAt: string | undefined, permissions: ApiKeyPermission[] | undefined, generated: { raw: string; prefix: string; hash: string; salt: string } | null): { key: string; record: EnhancedApiKey } {
    if (this.countActiveByTenant(tenantId) >= MAX_API_KEYS_PER_TENANT) {
      throw new ResourceLimitError(
        `A workspace can have at most ${MAX_API_KEYS_PER_TENANT} active API keys. Revoke one before creating another.`,
      );
    }
    const id = generateId();
    const now = new Date().toISOString();
    // Phase 1C root cause: expiresAt was accepted here and silently dropped
    // (INSERT had no expires_at), so every "expiring" key lived forever.
    // Normalize/validate first — an unparseable expiry throws instead of
    // minting a never-expiring key.
    const normalizedExpiry = normalizeApiKeyExpiry(expiresAt);
    const { raw, prefix, hash, salt } = generated ?? generateApiKey();
    this.db.prepare(
      'INSERT INTO tenant_api_keys (id, tenant_id, label, key_prefix, key_hash, salt, role, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, tenantId, label, prefix, hash, salt, role, normalizedExpiry, now);
    // Add created_by and permissions via additive columns (try-catch safe)
    try { this.db.prepare('ALTER TABLE tenant_api_keys ADD COLUMN created_by TEXT;').run(); } catch {}
    try { this.db.prepare('ALTER TABLE tenant_api_keys ADD COLUMN permissions TEXT DEFAULT \'[]\';').run(); } catch {}
    try { this.db.prepare('ALTER TABLE tenant_api_keys ADD COLUMN total_requests INTEGER DEFAULT 0;').run(); } catch {}
    try { this.db.prepare('ALTER TABLE tenant_api_keys ADD COLUMN updated_at TEXT;').run(); } catch {}
    this.db.prepare('UPDATE tenant_api_keys SET created_by = ?, permissions = ?, updated_at = ? WHERE id = ?')
      .run(createdBy, JSON.stringify(permissions || []), now, id);
    return { key: raw, record: this.findById(id, tenantId)! };
  }

  // security112: optional tenantId scopes the read in SQL — the
  // api-keys routes compared tenantId only after loading the
  // foreign row, whose mapRow carries keyHash + salt. Unscoped
  // legacy calls unchanged.
  findById(id: string, tenantId?: string): EnhancedApiKey | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM tenant_api_keys WHERE id = ? AND tenant_id = ?').get(id, tenantId)
      : this.db.prepare('SELECT * FROM tenant_api_keys WHERE id = ?').get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  findByTenant(tenantId: string): EnhancedApiKey[] {
    assertTenantId(tenantId);
    const rows = this.db.prepare('SELECT * FROM tenant_api_keys WHERE tenant_id = ? AND revoked_at IS NULL ORDER BY created_at DESC').all(tenantId) as any[];
    return rows.map(r => this.mapRow(r));
  }

  findAllByTenant(tenantId: string): EnhancedApiKey[] {
    assertTenantId(tenantId);
    const rows = this.db.prepare('SELECT * FROM tenant_api_keys WHERE tenant_id = ? ORDER BY created_at DESC').all(tenantId) as any[];
    return rows.map(r => this.mapRow(r));
  }

  /** freeze-dec30: same rotate, key hashed off the sync bcrypt path. */
  async rotateAsync(id: string, tenantId: string): Promise<{ key: string; record: EnhancedApiKey } | null> {
    const existing = this.findById(id, tenantId);
    if (!existing || existing.tenantId !== tenantId || existing.revokedAt || isApiKeyExpired(existing.expiresAt)) return null;
    return this.rotateWithGeneratedKey(id, tenantId, await generateApiKeyAsync());
  }

  rotate(id: string, tenantId: string): { key: string; record: EnhancedApiKey } | null {
    return this.rotateWithGeneratedKey(id, tenantId, null);
  }

  private rotateWithGeneratedKey(id: string, tenantId: string, generated: { raw: string; prefix: string; hash: string; salt: string } | null): { key: string; record: EnhancedApiKey } | null {
    const existing = this.findById(id, tenantId);
    // A revoked or expired key stays dead: rotation must not resurrect it
    // (the old UPDATE left revoked_at/expires_at untouched yet returned a
    // fresh secret, handing the caller a key that could never — or, before
    // expiry enforcement, always — authenticate). Issue a new key instead.
    if (!existing || existing.tenantId !== tenantId || existing.revokedAt || isApiKeyExpired(existing.expiresAt)) return null;
    const { raw, prefix, hash, salt } = generated ?? generateApiKey();
    const now = new Date().toISOString();
    const result = this.db.prepare(
      'UPDATE tenant_api_keys SET key_prefix = ?, key_hash = ?, salt = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND revoked_at IS NULL'
    ).run(prefix, hash, salt, now, id, tenantId);
    if (result.changes !== 1) return null;
    return { key: raw, record: this.findById(id, tenantId)! };
  }

  revoke(id: string, tenantId: string): boolean {
    assertTenantId(tenantId);
    const result = this.db.prepare('UPDATE tenant_api_keys SET revoked_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ? AND revoked_at IS NULL')
      .run(new Date().toISOString(), new Date().toISOString(), id, tenantId);
    return result.changes > 0;
  }

  incrementRequests(id: string, tenantId?: string): void {
    if (tenantId) {
      this.db.prepare('UPDATE tenant_api_keys SET total_requests = COALESCE(total_requests, 0) + 1, last_used_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ?')
        .run(new Date().toISOString(), new Date().toISOString(), id, tenantId);
      return;
    }
    this.db.prepare('UPDATE tenant_api_keys SET total_requests = COALESCE(total_requests, 0) + 1, last_used_at = ?, updated_at = ? WHERE id = ?')
      .run(new Date().toISOString(), new Date().toISOString(), id);
  }

  getUsageStats(tenantId: string): ApiKeyUsageStats {
    assertTenantId(tenantId);
    const allKeys = this.db.prepare('SELECT * FROM tenant_api_keys WHERE tenant_id = ?').all(tenantId) as any[];
    const activeKeys = allKeys.filter(k => !k.revoked_at && !isApiKeyExpired(k.expires_at));
    const revokedKeys = allKeys.filter(k => k.revoked_at);
    const totalRequests = allKeys.reduce((sum, k) => sum + (k.total_requests || 0), 0);
    const now = Date.now();
    const dayMs = 86400000;
    const last24h = activeKeys.filter(k => k.last_used_at && (now - new Date(k.last_used_at).getTime()) < dayMs).length;
    const last7d = activeKeys.filter(k => k.last_used_at && (now - new Date(k.last_used_at).getTime()) < dayMs * 7).length;
    const last30d = activeKeys.filter(k => k.last_used_at && (now - new Date(k.last_used_at).getTime()) < dayMs * 30).length;
    const never = activeKeys.filter(k => !k.last_used_at).length;
    const keysByRole: Record<string, number> = {};
    for (const k of allKeys) { keysByRole[k.role] = (keysByRole[k.role] || 0) + 1; }
    return {
      totalKeys: allKeys.length, activeKeys: activeKeys.length, revokedKeys: revokedKeys.length,
      totalRequests, averageRequestsPerKey: activeKeys.length > 0 ? Math.round(totalRequests / activeKeys.length) : 0,
      lastUsedDistribution: { last24h, last7d, last30d, never },
      keysByRole,
    };
  }

  private mapRow(row: any): EnhancedApiKey {
    return {
      id: row.id, tenantId: row.tenant_id, label: row.label,
      keyPrefix: row.key_prefix, keyHash: row.key_hash, salt: row.salt,
      role: row.role,
      permissions: row.permissions ? JSON.parse(row.permissions) : [],
      createdBy: row.created_by || '',
      lastUsedAt: row.last_used_at, expiresAt: row.expires_at,
      totalRequests: row.total_requests || 0,
      createdAt: row.created_at, updatedAt: row.updated_at || row.created_at, revokedAt: row.revoked_at,
    };
  }
}

export class WebhookRepository {
  constructor(private db: SqlDatabase) {}

  countByTenant(tenantId: string): number {
    assertTenantId(tenantId);
    const row = this.db.prepare(
      'SELECT COUNT(*) as c FROM webhooks WHERE tenant_id = ?',
    ).get(tenantId) as any;
    return Number(row?.c ?? 0);
  }

  create(tenantId: string, url: string, events: WebhookEvent[], signingSecret: string): Webhook {
    assertTenantId(tenantId);
    if (this.countByTenant(tenantId) >= MAX_WEBHOOKS_PER_TENANT) {
      throw new ResourceLimitError(
        `A workspace can have at most ${MAX_WEBHOOKS_PER_TENANT} webhooks. Delete one before creating another.`,
      );
    }
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO webhooks (id, tenant_id, url, events, signing_secret, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(id, tenantId, url, JSON.stringify(events), signingSecret, now, now);
    return this.findById(id, tenantId)!;
  }

  // security114: optional tenantId scopes the id-keyed read to the
  // row's own tenant (foreign signingSecret must not load before
  // the route 404); unscoped legacy callers (delivery worker)
  // unchanged.
  findById(id: string, tenantId?: string): Webhook | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM webhooks WHERE id = ? AND tenant_id = ?').get(id, tenantId)
      : this.db.prepare('SELECT * FROM webhooks WHERE id = ?').get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  listByTenant(tenantId: string): Webhook[] {
    assertTenantId(tenantId);
    const rows = this.db.prepare('SELECT * FROM webhooks WHERE tenant_id = ? ORDER BY created_at DESC').all(tenantId) as any[];
    return rows.map(r => this.mapRow(r));
  }

  /** Async-pool mirror of `listByTenant`: same SQL/order, same mapRow.
   * Lead/booking webhook dispatch ran the sync variant inside the
   * visitor turn (even for tenants with no webhooks), freezing the
   * event loop on the Atomics.wait bridge. */
  async listByTenantAsync(asyncDb: AsyncSqlDatabase, tenantId: string): Promise<Webhook[]> {
    assertTenantId(tenantId);
    const rows = await asyncDb.query(
      'SELECT * FROM webhooks WHERE tenant_id = ? ORDER BY created_at DESC',
      [tenantId],
    );
    return rows.map(r => this.mapRow(r));
  }

  update(id: string, tenantId: string, data: { url?: string; events?: WebhookEvent[]; isActive?: boolean; signingSecret?: string }): Webhook | null {
    assertTenantId(tenantId);
    const sets: string[] = ['updated_at = ?'];
    const vals: any[] = [new Date().toISOString()];
    if (data.url !== undefined) { sets.push('url = ?'); vals.push(data.url); }
    if (data.events !== undefined) { sets.push('events = ?'); vals.push(JSON.stringify(data.events)); }
    if (data.isActive !== undefined) { sets.push('is_active = ?'); vals.push(data.isActive ? 1 : 0); }
    if (data.signingSecret !== undefined) { sets.push('signing_secret = ?'); vals.push(data.signingSecret); }
    vals.push(id, tenantId);
    this.db.prepare(`UPDATE webhooks SET ${sets.join(', ')} WHERE id = ? AND tenant_id = ?`).run(...vals);
    // security102: scoped requery — the id-only findById handed back
    // another tenant's webhook (incl. signing secret) on a
    // wrong-tenant update even though the UPDATE itself was scoped.
    const row = this.db.prepare('SELECT * FROM webhooks WHERE id = ? AND tenant_id = ?').get(id, tenantId) as any;
    return row ? this.mapRow(row) : null;
  }

  delete(id: string, tenantId: string): boolean {
    assertTenantId(tenantId);
    const result = this.db.prepare('DELETE FROM webhooks WHERE id = ? AND tenant_id = ?').run(id, tenantId);
    return result.changes > 0;
  }

  /**
   * Disable (not delete, so the owner can see what was planted) every
   * active webhook of a tenant — pre-hijack claim purge: an exfil
   * webhook an unverified squatter registered must stop receiving
   * lead/conversation payloads the moment the mailbox owner claims
   * the account. The dispatcher only sends to is_active rows.
   */
  disableAllForTenant(tenantId: string): number {
    assertTenantId(tenantId);
    const result = this.db.prepare(
      'UPDATE webhooks SET is_active = 0, updated_at = ? WHERE tenant_id = ? AND is_active != 0'
    ).run(new Date().toISOString(), tenantId);
    return result.changes;
  }

  // security102: optional tenantId scopes the id-keyed write to the
  // row's own tenant (unscoped legacy callers exact-unchanged).
  recordSuccess(id: string, tenantId?: string): void {
    const tenantClause = tenantId ? ' AND tenant_id = ?' : '';
    const scope = tenantId ? [tenantId] : [];
    this.db.prepare(`UPDATE webhooks SET last_success_at = ?, consecutive_failures = 0, updated_at = ? WHERE id = ?${tenantClause}`)
      .run(new Date().toISOString(), new Date().toISOString(), id, ...scope);
  }

  recordFailure(id: string, tenantId?: string): void {
    const tenantClause = tenantId ? ' AND tenant_id = ?' : '';
    const scope = tenantId ? [tenantId] : [];
    this.db.prepare(`UPDATE webhooks SET last_failure_at = ?, consecutive_failures = consecutive_failures + 1, updated_at = ? WHERE id = ?${tenantClause}`)
      .run(new Date().toISOString(), new Date().toISOString(), id, ...scope);
  }

  private mapRow(row: any): Webhook {
    return {
      id: row.id, tenantId: row.tenant_id, url: row.url,
      events: JSON.parse(row.events || '[]'), signingSecret: row.signing_secret,
      isActive: !!row.is_active, lastSuccessAt: row.last_success_at,
      lastFailureAt: row.last_failure_at, consecutiveFailures: row.consecutive_failures || 0,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
}

export class WebhookDeliveryRepository {
  constructor(private db: SqlDatabase) {}

  create(webhookId: string, tenantId: string, eventType: WebhookEvent, payload: string, maxAttempts = 3): WebhookDelivery {
    assertTenantId(tenantId);
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO webhook_deliveries (id, webhook_id, tenant_id, event_type, payload, max_attempts, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(id, webhookId, tenantId, eventType, payload, maxAttempts, now);
    return this.findById(id, tenantId)!;
  }

  /** Async-pool mirror of `create`: same INSERT, then the same
   * findById requery on the pool (schema defaults for status/attempt
   * stay whatever the DB stored — never guessed here). */
  async createAsync(asyncDb: AsyncSqlDatabase, webhookId: string, tenantId: string, eventType: WebhookEvent, payload: string, maxAttempts = 3): Promise<WebhookDelivery> {
    assertTenantId(tenantId);
    const id = generateId();
    const now = new Date().toISOString();
    await asyncDb.run(
      'INSERT INTO webhook_deliveries (id, webhook_id, tenant_id, event_type, payload, max_attempts, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [id, webhookId, tenantId, eventType, payload, maxAttempts, now],
    );
    const row = await asyncDb.get('SELECT * FROM webhook_deliveries WHERE id = ?', [id]);
    return this.mapRow(row);
  }

  // security114: optional tenantId scopes the id-keyed read to the
  // row's own tenant (foreign payload must not load before the
  // replay route 404); unscoped legacy callers unchanged.
  findById(id: string, tenantId?: string): WebhookDelivery | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM webhook_deliveries WHERE id = ? AND tenant_id = ?').get(id, tenantId)
      : this.db.prepare('SELECT * FROM webhook_deliveries WHERE id = ?').get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  listByWebhook(webhookId: string, page = 1, limit = 20, tenantId?: string): { deliveries: WebhookDelivery[]; total: number } {
    // security98: when tenantId is given, scope rows and total to
    // it — the parent webhook ownership check alone let a planted
    // cross-tenant delivery under this webhook leak its payload and
    // response_body into the dashboard.
    const tenantClause = tenantId ? ' AND tenant_id = ?' : '';
    const scope = tenantId ? [tenantId] : [];
    const total = (this.db.prepare(`SELECT COUNT(*) as c FROM webhook_deliveries WHERE webhook_id = ?${tenantClause}`).get(webhookId, ...scope) as any).c;
    const rows = this.db.prepare(`SELECT * FROM webhook_deliveries WHERE webhook_id = ?${tenantClause} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .all(webhookId, ...scope, limit, (page - 1) * limit) as any[];
    return { deliveries: rows.map(r => this.mapRow(r)), total };
  }

  listPendingRetry(limit = 50): WebhookDelivery[] {
    // Includes 'delivering' rows whose lease (next_retry_at, set by
    // claim/markDelivering) has expired: a worker that crashed mid-send
    // must not strand the delivery in 'delivering' forever.
    const rows = this.db.prepare(
      "SELECT * FROM webhook_deliveries WHERE attempt <= max_attempts AND (" +
      "(status IN ('pending','failed') AND (next_retry_at IS NULL OR next_retry_at <= ?)) " +
      "OR (status = 'delivering' AND next_retry_at IS NOT NULL AND next_retry_at <= ?)" +
      ") ORDER BY created_at ASC LIMIT ?",
    ).all(new Date().toISOString(), new Date().toISOString(), Math.max(1, Math.min(limit, 500))) as any[];
    return rows.map(r => this.mapRow(r));
  }

  /**
   * Due-delivery backlog for ops health (ops 1232): uncapped count +
   * oldest due-since instant, using the exact listPendingRetry due
   * predicate so health can never disagree with what the worker
   * would claim. Due-since is next_retry_at when set (backoff expiry
   * / expired delivering lease — the wait clock starts when the row
   * became claimable, so legit backoff never trips the backlog
   * threshold) else created_at (never-attempted pending). Counts and
   * one timestamp only — no tenant/delivery ids leave this query.
   */
  dueDeliveryBacklog(nowIso: string = new Date().toISOString()): { dueCount: number; oldestDueAt: string | null } {
    const row = this.db.prepare(
      "SELECT COUNT(*) AS c, MIN(COALESCE(next_retry_at, created_at)) AS oldest FROM webhook_deliveries " +
      "WHERE attempt <= max_attempts AND (" +
      "(status IN ('pending','failed') AND (next_retry_at IS NULL OR next_retry_at <= ?)) " +
      "OR (status = 'delivering' AND next_retry_at IS NOT NULL AND next_retry_at <= ?))",
    ).get(nowIso, nowIso) as any;
    return { dueCount: row?.c ?? 0, oldestDueAt: row?.oldest ?? null };
  }

  /**
   * Atomically claim a delivery for sending (conditional UPDATE, so two
   * workers/processes cannot both send it). Sets a 5-minute lease in
   * next_retry_at; an expired lease makes the row claimable again.
   * Returns false when another worker already holds it or it is done.
   */
  claimDelivery(id: string, leaseMs = 300000, tenantId?: string): boolean {
    const now = new Date().toISOString();
    const leaseUntil = new Date(Date.now() + leaseMs).toISOString();
    // security102: optional tenantId (see recordSuccess).
    const tenantClause = tenantId ? ' AND tenant_id = ?' : '';
    const scope = tenantId ? [tenantId] : [];
    const result = this.db.prepare(
      "UPDATE webhook_deliveries SET status = 'delivering', next_retry_at = ? WHERE id = ? AND attempt <= max_attempts AND (" +
      "(status IN ('pending','failed') AND (next_retry_at IS NULL OR next_retry_at <= ?)) " +
      `OR (status = 'delivering' AND next_retry_at IS NOT NULL AND next_retry_at <= ?))${tenantClause}`,
    ).run(leaseUntil, id, now, now, ...scope);
    return result.changes > 0;
  }

  /**
   * Release a claimed delivery back to pending for a later pass
   * without burning an attempt (security78 flood deferral: the send
   * never happened, so it must not count toward max_attempts or be
   * recorded as a failure). Only a row still in 'delivering' moves.
   */
  deferDelivery(id: string, delayMs: number, tenantId?: string): boolean {
    const nextRetry = new Date(Date.now() + Math.max(0, delayMs)).toISOString();
    const tenantClause = tenantId ? ' AND tenant_id = ?' : '';
    const scope = tenantId ? [tenantId] : [];
    const result = this.db.prepare(
      `UPDATE webhook_deliveries SET status = 'pending', next_retry_at = ? WHERE id = ? AND status = 'delivering'${tenantClause}`,
    ).run(nextRetry, id, ...scope);
    return result.changes > 0;
  }

  /** Terminal failure (non-retryable response, inactive/missing webhook, SSRF block). */
  markTerminalFailed(id: string, responseCode?: number, responseBody?: string, tenantId?: string): void {
    const now = new Date().toISOString();
    const tenantClause = tenantId ? ' AND tenant_id = ?' : '';
    const scope = tenantId ? [tenantId] : [];
    this.db.prepare(
      `UPDATE webhook_deliveries SET status = 'failed', response_code = ?, response_body = ?, attempt = max_attempts + 1, next_retry_at = NULL, completed_at = ? WHERE id = ?${tenantClause}`,
    ).run(responseCode || null, responseBody || null, now, id, ...scope);
  }

  markDelivering(id: string, tenantId?: string): void {
    const tenantClause = tenantId ? ' AND tenant_id = ?' : '';
    const scope = tenantId ? [tenantId] : [];
    this.db.prepare(`UPDATE webhook_deliveries SET status = 'delivering', next_retry_at = ? WHERE id = ?${tenantClause}`)
      .run(new Date(Date.now() + 300000).toISOString(), id, ...scope);
  }

  markDelivered(id: string, responseCode: number, responseBody?: string, tenantId?: string): void {
    const tenantClause = tenantId ? ' AND tenant_id = ?' : '';
    const scope = tenantId ? [tenantId] : [];
    this.db.prepare(`UPDATE webhook_deliveries SET status = 'delivered', response_code = ?, response_body = ?, completed_at = ? WHERE id = ?${tenantClause}`)
      .run(responseCode, responseBody || null, new Date().toISOString(), id, ...scope);
  }

  markFailed(id: string, responseCode?: number, responseBody?: string, tenantId?: string): void {
    const now = new Date().toISOString();
    // security102: scope the attempt read as well as the write, so a
    // wrong-tenant call cannot even derive backoff from B's row.
    const tenantClause = tenantId ? ' AND tenant_id = ?' : '';
    const scope = tenantId ? [tenantId] : [];
    const row = this.db.prepare(`SELECT attempt, max_attempts FROM webhook_deliveries WHERE id = ?${tenantClause}`).get(id, ...scope) as any;
    const nextRetry = row && row.attempt < row.max_attempts ? new Date(Date.now() + Math.pow(2, row.attempt) * 60000).toISOString() : null;
    // attempt is 1-based (schema default 1): attempts 1..max_attempts are
    // real sends; after the last one the row is exhausted (attempt > max).
    this.db.prepare(`UPDATE webhook_deliveries SET status = 'failed', response_code = ?, response_body = ?, attempt = attempt + 1, next_retry_at = ?, completed_at = ? WHERE id = ?${tenantClause}`)
      .run(responseCode || null, responseBody || null, nextRetry, row && row.attempt >= row.max_attempts ? now : null, id, ...scope);
  }

  replay(id: string, tenantId?: string): WebhookDelivery {
    // security102: scoped lookup — a wrong-tenant replay must not copy
    // (and thereby re-send) another tenant's payload.
    const existingRow = tenantId
      ? this.db.prepare('SELECT * FROM webhook_deliveries WHERE id = ? AND tenant_id = ?').get(id, tenantId) as any
      : null;
    const existing = tenantId
      ? (existingRow ? this.mapRow(existingRow) : null)
      : this.findById(id);
    if (!existing) throw new Error('Delivery not found');
    const newId = generateId();
    const now = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO webhook_deliveries (id, webhook_id, tenant_id, event_type, payload, attempt, max_attempts, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(newId, existing.webhookId, existing.tenantId, existing.eventType, existing.payload, 1, existing.maxAttempts, now);
    return this.findById(newId)!;
  }

  private mapRow(row: any): WebhookDelivery {
    return {
      id: row.id, webhookId: row.webhook_id, tenantId: row.tenant_id,
      eventType: row.event_type, payload: row.payload, status: row.status,
      responseCode: row.response_code, responseBody: row.response_body,
      attempt: row.attempt, maxAttempts: row.max_attempts, nextRetryAt: row.next_retry_at,
      createdAt: row.created_at, completedAt: row.completed_at,
    };
  }
}

export class UptimeRepository {
  constructor(private db: SqlDatabase) {}

  record(tenantId: string, date: string, uptimePercentage: number, downtimeSeconds: number): UptimeHistory {
    assertTenantId(tenantId);
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO uptime_history (id, tenant_id, date, uptime_percentage, downtime_seconds, created_at) VALUES (?, ?, ?, ?, ?, ?)'
    ).run(id, tenantId, date, uptimePercentage, downtimeSeconds, now);
    return this.findById(id, tenantId)!;
  }

  // security118: optional tenantId scopes the id-keyed read to the
  // row's own tenant; unscoped legacy/internal callers unchanged.
  findById(id: string, tenantId?: string): UptimeHistory | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM uptime_history WHERE id = ? AND tenant_id = ?').get(id, tenantId)
      : this.db.prepare('SELECT * FROM uptime_history WHERE id = ?').get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  listByTenant(tenantId: string, days = 90): UptimeHistory[] {
    assertTenantId(tenantId);
    const rows = this.db.prepare('SELECT * FROM uptime_history WHERE tenant_id = ? ORDER BY date DESC LIMIT ?').all(tenantId, days) as any[];
    return rows.map(r => this.mapRow(r));
  }

  getAggregate(tenantId: string, days = 30): { avgUptime: number; totalDowntime: number; daysRecorded: number } {
    const rows = this.db.prepare('SELECT * FROM uptime_history WHERE tenant_id = ? ORDER BY date DESC LIMIT ?').all(tenantId, days) as any[];
    if (rows.length === 0) return { avgUptime: 100, totalDowntime: 0, daysRecorded: 0 };
    const avgUptime = rows.reduce((s, r) => s + r.uptime_percentage, 0) / rows.length;
    const totalDowntime = rows.reduce((s, r) => s + r.downtime_seconds, 0);
    return { avgUptime: Math.round(avgUptime * 100) / 100, totalDowntime, daysRecorded: rows.length };
  }

  private mapRow(row: any): UptimeHistory {
    return {
      id: row.id, tenantId: row.tenant_id, date: row.date,
      uptimePercentage: row.uptime_percentage, downtimeSeconds: row.downtime_seconds, createdAt: row.created_at,
    };
  }
}

export class SecurityStatusRepository {
  constructor(private db: SqlDatabase) {}

  upsert(tenantId: string, status: SecurityStatusType, findings: string[]): SecurityStatus {
    assertTenantId(tenantId);
    const existing = this.db.prepare('SELECT * FROM security_status WHERE tenant_id = ?').get(tenantId) as any;
    const now = new Date().toISOString();
    if (existing) {
      this.db.prepare('UPDATE security_status SET status = ?, last_scan_at = ?, findings = ?, updated_at = ? WHERE tenant_id = ?')
        .run(status, now, JSON.stringify(findings), now, tenantId);
      return this.findByTenant(tenantId)!;
    }
    const id = generateId();
    this.db.prepare(
      'INSERT INTO security_status (id, tenant_id, status, last_scan_at, findings, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(id, tenantId, status, now, JSON.stringify(findings), now, now);
    return this.findByTenant(tenantId)!;
  }

  findByTenant(tenantId: string): SecurityStatus | null {
    assertTenantId(tenantId);
    const row = this.db.prepare('SELECT * FROM security_status WHERE tenant_id = ?').get(tenantId) as any;
    return row ? this.mapRow(row) : null;
  }

  private mapRow(row: any): SecurityStatus {
    return {
      id: row.id, tenantId: row.tenant_id, status: row.status,
      lastScanAt: row.last_scan_at, findings: row.findings,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
}

export class IncidentRepository {
  constructor(private db: SqlDatabase) {}

  create(tenantId: string, title: string, description: string, severity: IncidentSeverity): Incident {
    assertTenantId(tenantId);
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO incidents (id, tenant_id, title, description, severity, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(id, tenantId, title, description, severity, now, now);
    return this.findById(id, tenantId)!;
  }

  // security118: optional tenantId scopes the id-keyed read to the
  // row's own tenant; unscoped legacy/internal callers unchanged.
  findById(id: string, tenantId?: string): Incident | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM incidents WHERE id = ? AND tenant_id = ?').get(id, tenantId)
      : this.db.prepare('SELECT * FROM incidents WHERE id = ?').get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  listByTenant(tenantId: string, status?: string): Incident[] {
    assertTenantId(tenantId);
    if (status) {
      const rows = this.db.prepare('SELECT * FROM incidents WHERE tenant_id = ? AND status = ? ORDER BY created_at DESC').all(tenantId, status) as any[];
      return rows.map(r => this.mapRow(r));
    }
    const rows = this.db.prepare('SELECT * FROM incidents WHERE tenant_id = ? ORDER BY created_at DESC').all(tenantId) as any[];
    return rows.map(r => this.mapRow(r));
  }

  updateStatus(id: string, tenantId: string, status: IncidentStatus): Incident | null {
    assertTenantId(tenantId);
    const now = new Date().toISOString();
    const resolvedAt = status === 'resolved' ? now : null;
    const result = this.db.prepare(
      'UPDATE incidents SET status = ?, resolved_at = ?, updated_at = ? WHERE id = ? AND tenant_id = ?'
    ).run(status, resolvedAt, now, id, tenantId) as { changes?: number };
    if (!result.changes) return null;
    return this.findById(id, tenantId);
  }

  private mapRow(row: any): Incident {
    return {
      id: row.id, tenantId: row.tenant_id, title: row.title, description: row.description,
      severity: row.severity, status: row.status, resolvedAt: row.resolved_at,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
}

export class ComplianceDocumentRepository {
  constructor(private db: SqlDatabase) {}

  create(tenantId: string, documentType: string, title: string, fileUrl: string, version: string, effectiveDate: string): ComplianceDocument {
    assertTenantId(tenantId);
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO compliance_documents (id, tenant_id, document_type, title, file_url, version, effective_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, tenantId, documentType, title, fileUrl, version, effectiveDate, now, now);
    return this.findById(id, tenantId)!;
  }

  // security118: optional tenantId scopes the id-keyed read to the
  // row's own tenant; unscoped legacy/internal callers unchanged.
  findById(id: string, tenantId?: string): ComplianceDocument | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM compliance_documents WHERE id = ? AND tenant_id = ?').get(id, tenantId)
      : this.db.prepare('SELECT * FROM compliance_documents WHERE id = ?').get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  listByTenant(tenantId: string): ComplianceDocument[] {
    assertTenantId(tenantId);
    const rows = this.db.prepare('SELECT * FROM compliance_documents WHERE tenant_id = ? ORDER BY effective_date DESC').all(tenantId) as any[];
    return rows.map(r => this.mapRow(r));
  }

  private mapRow(row: any): ComplianceDocument {
    return {
      id: row.id, tenantId: row.tenant_id, documentType: row.document_type,
      title: row.title, fileUrl: row.file_url, version: row.version,
      effectiveDate: row.effective_date, createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
}

export class DpaRepository {
  constructor(private db: SqlDatabase) {}

  upsert(tenantId: string, version: string, fileUrl: string, signedAt?: string, expiresAt?: string): DpaDocument {
    assertTenantId(tenantId);
    const existing = this.db.prepare('SELECT * FROM dpa_documents WHERE tenant_id = ?').get(tenantId) as any;
    const now = new Date().toISOString();
    if (existing) {
      this.db.prepare('UPDATE dpa_documents SET version = ?, file_url = ?, signed_at = ?, expires_at = ?, updated_at = ? WHERE tenant_id = ?')
        .run(version, fileUrl, signedAt || null, expiresAt || null, now, tenantId);
      return this.findByTenant(tenantId)!;
    }
    const id = generateId();
    this.db.prepare(
      'INSERT INTO dpa_documents (id, tenant_id, version, signed_at, expires_at, file_url, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, tenantId, version, signedAt || null, expiresAt || null, fileUrl, now, now);
    return this.findByTenant(tenantId)!;
  }

  findByTenant(tenantId: string): DpaDocument | null {
    assertTenantId(tenantId);
    const row = this.db.prepare('SELECT * FROM dpa_documents WHERE tenant_id = ?').get(tenantId) as any;
    return row ? this.mapRow(row) : null;
  }

  private mapRow(row: any): DpaDocument {
    return {
      id: row.id, tenantId: row.tenant_id, version: row.version,
      signedAt: row.signed_at, expiresAt: row.expires_at, fileUrl: row.file_url,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
}

export class SubprocessorRepository {
  constructor(private db: SqlDatabase) {}

  create(tenantId: string, name: string, purpose: string, location: string, dataProcessed: string): Subprocessor {
    assertTenantId(tenantId);
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO subprocessors (id, tenant_id, name, purpose, location, data_processed, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, tenantId, name, purpose, location, dataProcessed, now, now);
    return this.findById(id, tenantId)!;
  }

  // security118: optional tenantId scopes the id-keyed read to the
  // row's own tenant; unscoped legacy/internal callers unchanged.
  findById(id: string, tenantId?: string): Subprocessor | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM subprocessors WHERE id = ? AND tenant_id = ?').get(id, tenantId)
      : this.db.prepare('SELECT * FROM subprocessors WHERE id = ?').get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  listByTenant(tenantId: string): Subprocessor[] {
    assertTenantId(tenantId);
    const rows = this.db.prepare('SELECT * FROM subprocessors WHERE tenant_id = ? ORDER BY name ASC').all(tenantId) as any[];
    return rows.map(r => this.mapRow(r));
  }

  update(id: string, tenantId: string, data: { name?: string; purpose?: string; location?: string; dataProcessed?: string; status?: 'active' | 'retired' }): Subprocessor | null {
    assertTenantId(tenantId);
    const sets: string[] = ['updated_at = ?'];
    const vals: any[] = [new Date().toISOString()];
    if (data.name !== undefined) { sets.push('name = ?'); vals.push(data.name); }
    if (data.purpose !== undefined) { sets.push('purpose = ?'); vals.push(data.purpose); }
    if (data.location !== undefined) { sets.push('location = ?'); vals.push(data.location); }
    if (data.dataProcessed !== undefined) { sets.push('data_processed = ?'); vals.push(data.dataProcessed); }
    if (data.status !== undefined) { sets.push('status = ?'); vals.push(data.status); }
    vals.push(id, tenantId);
    this.db.prepare(`UPDATE subprocessors SET ${sets.join(', ')} WHERE id = ? AND tenant_id = ?`).run(...vals);
    // security105: scoped requery — the id-only findById handed back
    // another tenant's subprocessor on a wrong-tenant update even
    // though the UPDATE itself was scoped (security102 webhook class),
    // so the trust route answered 200 with tenant B's record instead
    // of 404. Null here is what makes the route 404.
    return this.findById(id, tenantId);
  }

  delete(id: string, tenantId: string): boolean {
    assertTenantId(tenantId);
    const result = this.db.prepare('DELETE FROM subprocessors WHERE id = ? AND tenant_id = ?').run(id, tenantId);
    return result.changes > 0;
  }

  private mapRow(row: any): Subprocessor {
    return {
      id: row.id, tenantId: row.tenant_id, name: row.name, purpose: row.purpose,
      location: row.location, dataProcessed: row.data_processed, status: row.status,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
}

export class TopicResponseTemplateRepository {
  constructor(private db: SqlDatabase) {}

  upsert(tenantId: string, topic: string, depth: number, answer: string, sources?: string[]): TopicResponseTemplate {
    assertTenantId(tenantId);
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO topic_response_templates (id, tenant_id, topic, depth, answer, sources, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id, topic, depth) DO UPDATE SET answer = excluded.answer, sources = excluded.sources, updated_at = excluded.updated_at
    `).run(id, tenantId, topic, depth, answer, JSON.stringify(sources || []), now, now);
    return this.findByTenantTopic(tenantId, topic).find(r => r.depth === depth)!;
  }

  findByTenantTopic(tenantId: string, topic: string): TopicResponseTemplate[] {
    assertTenantId(tenantId);
    const rows = this.db.prepare('SELECT * FROM topic_response_templates WHERE tenant_id = ? AND topic = ? ORDER BY depth ASC')
      .all(tenantId, topic) as any[];
    return rows.map(r => this.mapRow(r));
  }

  findByTenant(tenantId: string): TopicResponseTemplate[] {
    assertTenantId(tenantId);
    const rows = this.db.prepare('SELECT * FROM topic_response_templates WHERE tenant_id = ? ORDER BY topic, depth')
      .all(tenantId) as any[];
    return rows.map(r => this.mapRow(r));
  }

  deleteByTenantTopic(tenantId: string, topic: string): void {
    assertTenantId(tenantId);
    this.db.prepare('DELETE FROM topic_response_templates WHERE tenant_id = ? AND topic = ?').run(tenantId, topic);
  }

  private mapRow(row: any): TopicResponseTemplate {
    return {
      id: row.id, tenantId: row.tenant_id, topic: row.topic, depth: row.depth,
      answer: row.answer, sources: row.sources,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
}

export interface HandoffRequest {
  id: string;
  tenantId: string;
  sessionId: string;
  visitorEmail?: string;
  conversationSummary?: string;
  status: 'pending' | 'resolved';
  createdAt: string;
  resolvedAt?: string;
  resolvedBy?: string;
}

export class HandoffRequestRepository {
  constructor(private db: SqlDatabase) {}

  create(data: { tenantId: string; sessionId: string; visitorEmail?: string; conversationSummary?: string }): HandoffRequest {
    assertTenantId(data.tenantId);
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO handoff_requests (id, tenant_id, session_id, visitor_email, conversation_summary, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(id, data.tenantId, data.sessionId, data.visitorEmail || null, data.conversationSummary || null, 'pending', now);
    return this.findById(id, data.tenantId)!;
  }

  findById(id: string, tenantId?: string): HandoffRequest | null {
    // security115: optional tenant scope — row carries visitor email
    // + conversation summary.
    const row = tenantId
      ? this.db.prepare('SELECT * FROM handoff_requests WHERE id = ? AND tenant_id = ?').get(id, tenantId) as any
      : this.db.prepare('SELECT * FROM handoff_requests WHERE id = ?').get(id) as any;
    return row ? this.mapRow(row) : null;
  }

  findBySession(tenantId: string, sessionId: string): HandoffRequest | null {
    assertTenantId(tenantId);
    const row = this.db.prepare('SELECT * FROM handoff_requests WHERE tenant_id = ? AND session_id = ? ORDER BY created_at DESC LIMIT 1').get(tenantId, sessionId) as any;
    return row ? this.mapRow(row) : null;
  }

  /**
   * One pending handoff per tenant+session, whichever entry point the
   * visitor used. A second request enriches the pending row (contact
   * details arriving after a bare "talk to a human") instead of
   * minting a duplicate the team must triage twice.
   */
  createOrReusePending(data: { tenantId: string; sessionId: string; visitorEmail?: string; conversationSummary?: string }): { handoff: HandoffRequest; created: boolean } {
    const existing = this.findBySession(data.tenantId, data.sessionId);
    if (existing && existing.status === 'pending') {
      const email = data.visitorEmail || existing.visitorEmail || null;
      const summary = data.conversationSummary || existing.conversationSummary || null;
      if (email !== (existing.visitorEmail || null) || summary !== (existing.conversationSummary || null)) {
        this.db.prepare(
          'UPDATE handoff_requests SET visitor_email = ?, conversation_summary = ? WHERE id = ? AND tenant_id = ?',
        ).run(email, summary, existing.id, data.tenantId);
        return { handoff: this.findById(existing.id, data.tenantId)!, created: false };
      }
      return { handoff: existing, created: false };
    }
    return { handoff: this.create(data), created: true };
  }

  listByTenant(tenantId: string, status?: string): HandoffRequest[] {
    assertTenantId(tenantId);
    let sql = 'SELECT * FROM handoff_requests WHERE tenant_id = ?';
    const params: any[] = [tenantId];
    if (status) {
      sql += ' AND status = ?';
      params.push(status);
    }
    sql += ' ORDER BY created_at DESC';
    const rows = this.db.prepare(sql).all(...params) as any[];
    return rows.map(r => this.mapRow(r));
  }

  resolve(id: string, tenantId: string, resolvedBy: string): HandoffRequest | null {
    assertTenantId(tenantId);
    const result = this.db.prepare(
      "UPDATE handoff_requests SET status = 'resolved', resolved_at = ?, resolved_by = ? WHERE id = ? AND tenant_id = ?"
    ).run(new Date().toISOString(), resolvedBy, id, tenantId) as { changes?: number };
    if (!result.changes) return null;
    return this.findById(id, tenantId);
  }

  private mapRow(row: any): HandoffRequest {
    return {
      id: row.id, tenantId: row.tenant_id, sessionId: row.session_id,
      visitorEmail: row.visitor_email, conversationSummary: row.conversation_summary,
      status: row.status, createdAt: row.created_at,
      resolvedAt: row.resolved_at, resolvedBy: row.resolved_by,
    };
  }
}

/** Storage bound (security53): bookingRequests is append-only history
 * on the lead metadata row — chat and WhatsApp append one entry per
 * completed booking in a session and upsertBySession union-merges
 * prior+next, so without a cap one session grows the row forever and
 * every dashboard/reminder read parses the whole blob. 50 matches
 * lead-crm MAX_ACTIVITY. Newest entries win; staff-confirmed bookings
 * (with their queued reminders) are retained ahead of visitor-
 * requested entries so spam cannot evict a real confirmed booking.
 * Original order is preserved. */
export const MAX_BOOKING_REQUESTS_PER_LEAD = 50;

export function capBookingRequests(requests: any[]): any[] {
  if (!Array.isArray(requests) || requests.length <= MAX_BOOKING_REQUESTS_PER_LEAD) {
    return requests;
  }
  const keep = new Set<number>();
  for (let i = requests.length - 1; i >= 0 && keep.size < MAX_BOOKING_REQUESTS_PER_LEAD; i--) {
    if (requests[i]?.status === 'confirmed') keep.add(i);
  }
  for (let i = requests.length - 1; i >= 0 && keep.size < MAX_BOOKING_REQUESTS_PER_LEAD; i--) {
    keep.add(i);
  }
  return requests.filter((_, i) => keep.has(i));
}

/** Storage bound (security55): metadata.crm tags/activity were
 * capped only in the lead-crm service (20 tags of 40 chars, newest
 * 50 activity entries, activity notes 2000 chars). The repository
 * stored whatever it was handed, so another/future caller — or a
 * legacy bloated row carried through a widget upsert merge, a
 * mergeLeadMetadata CAS write, or an update re-save — could grow
 * one lead row without limit, parsed whole on every dashboard /
 * CRM-filter / export read. Same limits as lead-crm, enforced at
 * this choke point so no caller can bypass them. */
export const MAX_CRM_TAGS_PER_LEAD = 20;
export const MAX_CRM_TAG_LENGTH = 40;
export const MAX_CRM_ACTIVITY_PER_LEAD = 50;
export const MAX_CRM_ACTIVITY_DETAIL_LENGTH = 2000;

function capCrmTags(tags: any[]): any[] {
  const capped = tags.length > MAX_CRM_TAGS_PER_LEAD
    ? tags.slice(0, MAX_CRM_TAGS_PER_LEAD) : tags;
  if (!capped.some(t => typeof t === 'string' && t.length > MAX_CRM_TAG_LENGTH)) {
    return capped;
  }
  return capped.map(t => (typeof t === 'string' && t.length > MAX_CRM_TAG_LENGTH
    ? t.slice(0, MAX_CRM_TAG_LENGTH) : t));
}

function capCrmActivity(activity: any[]): any[] {
  const capped = activity.length > MAX_CRM_ACTIVITY_PER_LEAD
    ? activity.slice(-MAX_CRM_ACTIVITY_PER_LEAD) : activity;
  const oversized = (a: any) => a && typeof a === 'object'
    && typeof a.detail === 'string' && a.detail.length > MAX_CRM_ACTIVITY_DETAIL_LENGTH;
  if (!capped.some(oversized)) return capped;
  return capped.map(a => (oversized(a)
    ? { ...a, detail: a.detail.slice(0, MAX_CRM_ACTIVITY_DETAIL_LENGTH) } : a));
}

/** Storage bound (security56): booking statusHistory is append-only
 * (one entry per staff decision, no cap anywhere) and its length
 * doubled as the ICS calendar SEQUENCE, so it could not simply be
 * truncated. The booking now carries a separate `sequence` counter
 * (booking-calendar.ts bookingSequence/nextBookingSequence); this
 * choke point caps stored history at the newest 50 entries — in
 * bookingRequests entries and the legacy metadata.booking copy
 * alike — and stamps sequence = max(existing sane counter, original
 * history length) whenever it truncates, so SEQUENCE never moves
 * backwards for legacy bloated rows. Entry strings are bounded too
 * (status/at/by are server-written, but a legacy or foreign caller
 * could store megabyte strings in one entry). Within-limit bookings
 * are returned unchanged. */
export const MAX_BOOKING_STATUS_HISTORY = 50;
export const MAX_BOOKING_HISTORY_STATUS_LENGTH = 32;
export const MAX_BOOKING_HISTORY_AT_LENGTH = 64;
export const MAX_BOOKING_HISTORY_BY_LENGTH = 254;

function boundBookingHistory(booking: any): any {
  if (!booking || typeof booking !== 'object' || Array.isArray(booking)) return booking;
  const history = booking.statusHistory;
  if (!Array.isArray(history)) return booking;
  const oversizedEntry = (e: any) => e && typeof e === 'object' && (
    (typeof e.status === 'string' && e.status.length > MAX_BOOKING_HISTORY_STATUS_LENGTH)
    || (typeof e.at === 'string' && e.at.length > MAX_BOOKING_HISTORY_AT_LENGTH)
    || (typeof e.by === 'string' && e.by.length > MAX_BOOKING_HISTORY_BY_LENGTH));
  const truncated = history.length > MAX_BOOKING_STATUS_HISTORY;
  if (!truncated && !history.some(oversizedEntry)) return booking;
  let capped = truncated ? history.slice(-MAX_BOOKING_STATUS_HISTORY) : history;
  if (capped.some(oversizedEntry)) {
    capped = capped.map((e: any) => (oversizedEntry(e) ? {
      ...e,
      ...(typeof e.status === 'string'
        ? { status: e.status.slice(0, MAX_BOOKING_HISTORY_STATUS_LENGTH) } : {}),
      ...(typeof e.at === 'string'
        ? { at: e.at.slice(0, MAX_BOOKING_HISTORY_AT_LENGTH) } : {}),
      ...(typeof e.by === 'string'
        ? { by: e.by.slice(0, MAX_BOOKING_HISTORY_BY_LENGTH) } : {}),
    } : e));
  }
  if (!truncated) return { ...booking, statusHistory: capped };
  const counter = booking.sequence;
  const sane = typeof counter === 'number' && Number.isFinite(counter) && counter >= 0
    ? Math.floor(counter) : 0;
  return {
    ...booking,
    statusHistory: capped,
    sequence: Math.max(sane, history.length),
  };
}

/** Parse the stored metadata text for a CAS merge (shared by the
 *  sync/async twins so they cannot drift): corrupt or non-object
 *  blobs merge onto {} rather than crash. */
function parseLeadMetadataRaw(raw: string | null): Record<string, any> {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch { /* corrupt blob: merge onto {} rather than crash */ }
  return {};
}

/** Apply the bookingRequests (security53), crm tags/activity
 * (security55) and booking statusHistory (security56) bounds to a
 * metadata blob about to be stored, without mutating the caller's
 * object. Within-limit blobs are returned unchanged. */
function boundLeadMetadata<T extends Record<string, unknown>>(metadata: T): T {
  let next: Record<string, unknown> = metadata;
  const requests = (metadata as any)?.bookingRequests;
  if (Array.isArray(requests)) {
    const capped = capBookingRequests(requests);
    const bounded = capped.map(boundBookingHistory);
    if (bounded.some((b, i) => b !== capped[i]) || capped !== requests) {
      next = { ...next, bookingRequests: bounded };
    }
  }
  const legacyBooking = (metadata as any)?.booking;
  if (legacyBooking && typeof legacyBooking === 'object' && !Array.isArray(legacyBooking)) {
    const bounded = boundBookingHistory(legacyBooking);
    if (bounded !== legacyBooking) next = { ...next, booking: bounded };
  }
  const crm = (metadata as any)?.crm;
  if (crm && typeof crm === 'object' && !Array.isArray(crm)) {
    const tags = Array.isArray(crm.tags) ? capCrmTags(crm.tags) : crm.tags;
    const activity = Array.isArray(crm.activity) ? capCrmActivity(crm.activity) : crm.activity;
    if (tags !== crm.tags || activity !== crm.activity) {
      next = { ...next, crm: { ...crm, tags, activity } };
    }
  }
  return next as T;
}

export interface LeadUpsertData {
  tenantId: string;
  sessionId: string;
  conversationId?: string;
  email?: string;
  phone?: string;
  name?: string;
  company?: string;
  qualificationStatus: QualificationStatus;
  leadScore: number;
  buyingIntent: BuyingIntentLevel;
  source: LeadSource;
  metadata?: Record<string, unknown>;
}

export interface LeadUpsertOutcome {
  lead: Lead;
  isNew: boolean;
  qualificationChanged: boolean;
}

export class LeadRepository {
  constructor(private db: SqlDatabase) {}

  /** Lead emails are identity for dedup: trim + lowercase everywhere,
   * matching user-account normalization. Mixed-case duplicates were
   * separate leads and findByEmail missed them. */
  private normalizeEmail(email?: string | null): string | null {
    const normalized = typeof email === 'string' ? email.trim().toLowerCase() : '';
    return normalized || null;
  }

  create(data: {
    tenantId: string;
    sessionId: string;
    conversationId?: string;
    email?: string;
    phone?: string;
    name?: string;
    company?: string;
    qualificationStatus: QualificationStatus;
    leadScore: number;
    buyingIntent: BuyingIntentLevel;
    source: LeadSource;
    metadata?: Record<string, unknown>;
  }): Lead {
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO leads (id, tenant_id, session_id, conversation_id, email, phone, name, company, qualification_status, lead_score, buying_intent, source, metadata, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, data.tenantId, data.sessionId, data.conversationId || null,
      this.normalizeEmail(data.email), data.phone || null, data.name || null, data.company || null,
      data.qualificationStatus, data.leadScore, data.buyingIntent, data.source,
      JSON.stringify(boundLeadMetadata(data.metadata || {})), now, now,
    );
    return this.findById(id)!;
  }

  /** security108: optional tenantId scopes the read in SQL, so a
   *  tenant-known caller never even loads another tenant's lead
   *  PII relying on a post-load comparison. Unscoped stays for
   *  internal create-requery/test use. */
  findById(id: string, tenantId?: string): Lead | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM leads WHERE id = ? AND tenant_id = ?').get(id, tenantId)
      : this.db.prepare('SELECT * FROM leads WHERE id = ?').get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  /**
   * Candidate leads whose metadata JSON carries `"id":<bookingId>`
   * (security81). Bookings live inside lead metadata, so a
   * single-booking lookup used to page the whole tenant into JS
   * (1000 rows at a time, metadata parsed per row) — a nonexistent
   * id forced that full scan on every request. This tenant-scoped
   * LIKE needle (same shape as kb_chunks deleteBySourceUrl) keeps
   * the scan inside the DB and returns only candidate rows; the
   * caller MUST verify each candidate exactly (the needle can
   * match an unrelated metadata field) and fall back to the exact
   * paged scan on a miss, since legacy metadata with different
   * JSON spacing will not match the needle. LIKE metacharacters
   * in the id are escaped so `%`/`_` in an id stay literal.
   */
  findBookingCandidates(tenantId: string, bookingId: string, limit = 50): Lead[] {
    assertTenantId(tenantId);
    const needle = `"id":${JSON.stringify(bookingId)}`
      .replace(/[\\%_]/g, (c) => '\\' + c);
    const rows = this.db.prepare(
      `SELECT * FROM leads
       WHERE tenant_id = ? AND metadata LIKE ? ESCAPE '\\'
       ORDER BY created_at DESC LIMIT ?`,
    ).all(tenantId, `%${needle}%`, Math.max(1, Math.min(limit, 500))) as any[];
    return rows.map((r) => this.mapRow(r));
  }

  findBySession(tenantId: string, sessionId: string): Lead | null {
    assertTenantId(tenantId);
    const row = this.db.prepare('SELECT * FROM leads WHERE tenant_id = ? AND session_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(tenantId, sessionId) as any;
    return row ? this.mapRow(row) : null;
  }

  /** Async-pool mirror of `findBySession`: same SQL, same mapRow.
   * Chat booking-draft restore ran the sync variant on nearly every
   * turn (no in-memory draft), freezing the event loop on the
   * Atomics.wait bridge before the brain even started. */
  async findBySessionAsync(asyncDb: AsyncSqlDatabase, tenantId: string, sessionId: string): Promise<Lead | null> {
    assertTenantId(tenantId);
    const row = await asyncDb.get(
      'SELECT * FROM leads WHERE tenant_id = ? AND session_id = ? ORDER BY created_at DESC LIMIT 1',
      [tenantId, sessionId],
    );
    return row ? this.mapRow(row) : null;
  }

  /** Async-pool mirror of `findById` (lat0153 lead writes). */
  async findByIdAsync(asyncDb: AsyncSqlDatabase, id: string, tenantId?: string): Promise<Lead | null> {
    const row = tenantId
      ? await asyncDb.get('SELECT * FROM leads WHERE id = ? AND tenant_id = ?', [id, tenantId])
      : await asyncDb.get('SELECT * FROM leads WHERE id = ?', [id]);
    return row ? this.mapRow(row) : null;
  }

  /** Async-pool mirror of `findByEmail` (lat0153 lead writes). */
  async findByEmailAsync(asyncDb: AsyncSqlDatabase, tenantId: string, email: string): Promise<Lead | null> {
    assertTenantId(tenantId);
    const normalized = this.normalizeEmail(email);
    if (!normalized) return null;
    const row = await asyncDb.get(
      'SELECT * FROM leads WHERE tenant_id = ? AND LOWER(email) = ? ORDER BY created_at DESC LIMIT 1',
      [tenantId, normalized],
    );
    return row ? this.mapRow(row) : null;
  }

  /** Async-pool mirror of `create` (lat0153 lead writes): same row,
   *  same requery, no sync bridge. */
  async createAsync(asyncDb: AsyncSqlDatabase, data: Parameters<LeadRepository['create']>[0]): Promise<Lead> {
    const id = generateId();
    const now = new Date().toISOString();
    await asyncDb.run(
      `INSERT INTO leads (id, tenant_id, session_id, conversation_id, email, phone, name, company, qualification_status, lead_score, buying_intent, source, metadata, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id, data.tenantId, data.sessionId, data.conversationId || null,
        this.normalizeEmail(data.email), data.phone || null, data.name || null, data.company || null,
        data.qualificationStatus, data.leadScore, data.buyingIntent, data.source,
        JSON.stringify(boundLeadMetadata(data.metadata || {})), now, now,
      ],
    );
    return (await this.findByIdAsync(asyncDb, id))!;
  }

  /** Batch variant of findBySession: latest lead per session, one query. */
  findBySessions(tenantId: string, sessionIds: string[]): Map<string, Lead> {
    assertTenantId(tenantId);
    const out = new Map<string, Lead>();
    const ids = [...new Set(sessionIds.filter(Boolean))].slice(0, 500);
    if (ids.length === 0) return out;
    const rows = this.db.prepare(
      `SELECT * FROM leads WHERE tenant_id = ? AND session_id IN (${ids.map(() => '?').join(', ')})
       ORDER BY created_at DESC`,
    ).all(tenantId, ...ids) as any[];
    for (const row of rows) {
      if (!out.has(row.session_id)) out.set(row.session_id, this.mapRow(row));
    }
    return out;
  }

  findByEmail(tenantId: string, email: string): Lead | null {
    assertTenantId(tenantId);
    const normalized = this.normalizeEmail(email);
    if (!normalized) return null;
    const row = this.db.prepare('SELECT * FROM leads WHERE tenant_id = ? AND LOWER(email) = ? ORDER BY created_at DESC LIMIT 1')
      .get(tenantId, normalized) as any;
    return row ? this.mapRow(row) : null;
  }

  /**
   * Candidate leads that can attach to a scanned conversation set
   * (security85): conversation_id in the scanned ids OR session_id
   * in the scanned sessions, drawn only from the newest
   * `scanLimit` leads — the same window a paged findByTenant scan
   * to that bound would read (security83 window join). The SLA
   * consumer discards the lead list and reads only the attached
   * lead's score, so paging 50k leads with metadata into JS to
   * attach scores to at most 5k conversations was pure burn;
   * only attachable rows cross now. Returned newest-first
   * (created_at DESC, the findByTenant order) so the caller's
   * map-overwrite winner is unchanged, plus the tenant total so
   * scanned/total/truncated honesty needs no second read. Ids
   * are chunked at the repo's 500 bound; a lead matching both
   * arms (or two chunks) is returned once.
   */
  /** Shared candidate-arm SQL so sync/async cannot drift. */
  private candidateArmSql(column: string, chunkSize: number): string {
    return `SELECT l.* FROM leads l
           JOIN (
             SELECT id FROM leads
             WHERE tenant_id = ?
             ORDER BY created_at DESC
             LIMIT ?
           ) AS lead_window ON lead_window.id = l.id
           WHERE l.tenant_id = ? AND l.${column} IN (${Array.from({ length: chunkSize }, () => '?').join(', ')})
           ORDER BY l.created_at DESC`;
  }

  private candidateArms(
    conversationIds: string[], sessionIds: string[],
  ): Array<{ column: string; ids: string[] }> {
    return [
      { column: 'conversation_id', ids: [...new Set(conversationIds.filter(Boolean))] },
      { column: 'session_id', ids: [...new Set(sessionIds.filter(Boolean))] },
    ];
  }

  private shapeCandidates(byId: Map<string, Lead>, total: number): { leads: Lead[]; total: number } {
    // Chunked arms return per-chunk newest-first; restore the one
    // global newest-first order the paged scan produced.
    const leads = [...byId.values()]
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
    return { leads, total };
  }

  findCandidatesForConversations(
    tenantId: string,
    conversationIds: string[],
    sessionIds: string[],
    scanLimit: number,
  ): { leads: Lead[]; total: number } {
    const total = (this.db.prepare('SELECT COUNT(*) as c FROM leads WHERE tenant_id = ?').get(tenantId) as any).c;
    const byId = new Map<string, Lead>();
    for (const { column, ids } of this.candidateArms(conversationIds, sessionIds)) {
      for (let i = 0; i < ids.length; i += 500) {
        const chunk = ids.slice(i, i + 500);
        const rows = this.db.prepare(this.candidateArmSql(column, chunk.length))
          .all(tenantId, scanLimit, tenantId, ...chunk) as any[];
        for (const row of rows) {
          if (!byId.has(row.id)) byId.set(row.id, this.mapRow(row));
        }
      }
    }
    return this.shapeCandidates(byId, total);
  }

  /** Async-pool mirror of `findCandidatesForConversations`
   * (hunt1553): same window SQL, same 500-id chunking, same
   * first-row-wins + global newest-first shaping. */
  async findCandidatesForConversationsAsync(
    asyncDb: AsyncSqlDatabase,
    tenantId: string,
    conversationIds: string[],
    sessionIds: string[],
    scanLimit: number,
  ): Promise<{ leads: Lead[]; total: number }> {
    const totalRow = await asyncDb.get(
      'SELECT COUNT(*) as c FROM leads WHERE tenant_id = ?', [tenantId],
    ) as any;
    const byId = new Map<string, Lead>();
    for (const { column, ids } of this.candidateArms(conversationIds, sessionIds)) {
      for (let i = 0; i < ids.length; i += 500) {
        const chunk = ids.slice(i, i + 500);
        const rows = await asyncDb.query(
          this.candidateArmSql(column, chunk.length),
          [tenantId, scanLimit, tenantId, ...chunk],
        ) as any[];
        for (const row of rows) {
          if (!byId.has(row.id)) byId.set(row.id, this.mapRow(row));
        }
      }
    }
    return this.shapeCandidates(byId, totalRow.c);
  }

  /**
   * Email-channel lead aggregates over the newest `scanLimit`
   * window (security86): the /channels consumer reads the lead
   * list only for count-with-email, count autopilot-queued and
   * max updated_at over the same window the paged scan read
   * (security83/85 window join), so paging 50k leads with
   * metadata into JS for three aggregates was pure burn.
   * Email/updated_at are plain columns — the aggregate is
   * exact (empty-string email is falsy in JS and excluded;
   * updated_at is written as ISO text, so MAX is the string
   * sort's last element). Queued lives in the metadata JSON:
   * only rows whose metadata text contains the literal
   * 'queued' cross into JS (a true queued status always
   * carries that literal — every app write is JSON.stringify,
   * legacy spacing/key-order/nesting included) and each
   * candidate is verified by exact parse, so nested decoys,
   * note text and capitalised variants never count. A lead
   * older than the window counts for nothing, exactly as the
   * full scan. Tenant-scoped throughout.
   */
  private static readonly LEAD_WINDOW_JOIN = `JOIN (
             SELECT id FROM leads
             WHERE tenant_id = ?
             ORDER BY created_at DESC
             LIMIT ?
           ) AS lead_window ON lead_window.id = l.id`;

  channelLeadSummary(
    tenantId: string,
    scanLimit: number,
  ): { emailCount: number; queuedCount: number; lastUpdatedAt: string | null } {
    const windowJoin = LeadRepository.LEAD_WINDOW_JOIN;
    const agg = this.db.prepare(
      `SELECT
         SUM(CASE WHEN l.email IS NOT NULL AND l.email <> '' THEN 1 ELSE 0 END) AS email_count,
         MAX(l.updated_at) AS last_updated_at
       FROM leads l
       ${windowJoin}
       WHERE l.tenant_id = ?`,
    ).get(tenantId, scanLimit, tenantId) as any;
    const candidates = this.db.prepare(
      `SELECT l.metadata FROM leads l
       ${windowJoin}
       WHERE l.tenant_id = ? AND l.metadata LIKE '%queued%'`,
    ).all(tenantId, scanLimit, tenantId) as any[];
    return this.shapeChannelSummary(agg, candidates);
  }

  private shapeChannelSummary(
    agg: any, candidates: any[],
  ): { emailCount: number; queuedCount: number; lastUpdatedAt: string | null } {
    let queuedCount = 0;
    for (const row of candidates) {
      const metadata = row.metadata ? JSON.parse(row.metadata) : {};
      const state = metadata?.autopilot;
      if (state && typeof state === 'object' && state.status === 'queued') {
        queuedCount += 1;
      }
    }
    return {
      emailCount: Number(agg?.email_count ?? 0),
      queuedCount,
      lastUpdatedAt: agg?.last_updated_at || null,
    };
  }

  /** Async-pool mirror of `channelLeadSummary` (hunt1553): same
   * window join, same aggregates, same exact-parse verification. */
  async channelLeadSummaryAsync(
    asyncDb: AsyncSqlDatabase,
    tenantId: string,
    scanLimit: number,
  ): Promise<{ emailCount: number; queuedCount: number; lastUpdatedAt: string | null }> {
    const windowJoin = LeadRepository.LEAD_WINDOW_JOIN;
    const agg = await asyncDb.get(
      `SELECT
         SUM(CASE WHEN l.email IS NOT NULL AND l.email <> '' THEN 1 ELSE 0 END) AS email_count,
         MAX(l.updated_at) AS last_updated_at
       FROM leads l
       ${windowJoin}
       WHERE l.tenant_id = ?`,
      [tenantId, scanLimit, tenantId],
    ) as any;
    const candidates = await asyncDb.query(
      `SELECT l.metadata FROM leads l
       ${windowJoin}
       WHERE l.tenant_id = ? AND l.metadata LIKE '%queued%'`,
      [tenantId, scanLimit, tenantId],
    ) as any[];
    return this.shapeChannelSummary(agg, candidates);
  }

  /**
   * ROI-report lead aggregates over the newest `scanLimit`
   * window (security87): the ROI consumers (report, dry-run,
   * scheduled/manual send) read the lead list only for
   * period-cohort counts plus three metadata arms over the
   * same window the paged scan read (security83/85/86 window
   * join), so paging 50k leads with metadata into JS for a
   * 7-day report was pure burn. Cohort/qualified/source are
   * plain columns — the aggregate is exact (created_at is
   * written as ISO text, so the string cutoff is the JS
   * Date cutoff; website = period minus whatsapp, matching
   * source !== 'whatsapp'). Booking/queued/sent live in the
   * metadata JSON: only rows whose metadata text contains
   * 'booking', 'queued' or 'lastSentAt' cross into JS (a true
   * hit always carries its literal — every app write is
   * JSON.stringify, legacy spacing/key-order/nesting
   * included) and each candidate is verified by exact parse
   * replicating buildRoiReport, so nested decoys, note text,
   * declined/cancelled and pre-period requests never count.
   * A lead older than the window counts for nothing, exactly
   * as the full scan. Tenant-scoped throughout.
   */
  roiLeadSummary(
    tenantId: string,
    scanLimit: number,
    cutoffIso: string,
  ): {
    periodLeads: number;
    qualifiedLeads: number;
    websiteLeads: number;
    whatsappLeads: number;
    bookingRequests: number;
    queuedCount: number;
    sentCount: number;
  } {
    const windowJoin = LeadRepository.LEAD_WINDOW_JOIN;
    const agg = this.db.prepare(
      `SELECT
         SUM(CASE WHEN l.created_at >= ? THEN 1 ELSE 0 END) AS period_leads,
         SUM(CASE WHEN l.created_at >= ?
                   AND l.qualification_status = 'sales_qualified' THEN 1 ELSE 0 END) AS qualified_leads,
         SUM(CASE WHEN l.created_at >= ?
                   AND l.source = 'whatsapp' THEN 1 ELSE 0 END) AS whatsapp_leads
       FROM leads l
       ${windowJoin}
       WHERE l.tenant_id = ?`,
    ).get(cutoffIso, cutoffIso, cutoffIso, tenantId, scanLimit, tenantId) as any;
    const candidates = this.db.prepare(
      `SELECT l.metadata, l.created_at FROM leads l
       ${windowJoin}
       WHERE l.tenant_id = ?
         AND (l.metadata LIKE '%booking%'
              OR l.metadata LIKE '%queued%'
              OR l.metadata LIKE '%lastSentAt%')`,
    ).all(tenantId, scanLimit, tenantId) as any[];
    return this.shapeRoiSummary(agg, candidates, cutoffIso);
  }

  private shapeRoiSummary(
    agg: any, candidates: any[], cutoffIso: string,
  ): ReturnType<LeadRepository['roiLeadSummary']> {
    const cutoff = new Date(cutoffIso).getTime();
    let bookingRequests = 0;
    let queuedCount = 0;
    let sentCount = 0;
    for (const row of candidates) {
      const metadata = (row.metadata ? JSON.parse(row.metadata) : {}) as Record<string, any>;
      const requests = Array.isArray(metadata.bookingRequests)
        ? metadata.bookingRequests : metadata.booking ? [metadata.booking] : [];
      if (requests.some((b: any) => {
        if (!['requested', 'confirmed', 'completed', 'no_show'].includes(b?.status)) return false;
        const at = typeof b.requestedAt === 'string' && b.requestedAt ? b.requestedAt : row.created_at;
        return new Date(at).getTime() >= cutoff;
      })) bookingRequests += 1;
      const state = metadata?.autopilot;
      if (state && typeof state === 'object') {
        if (state.status === 'queued') queuedCount += 1;
        if (state.lastSentAt && new Date(state.lastSentAt).getTime() >= cutoff) sentCount += 1;
      }
    }
    const periodLeads = Number(agg?.period_leads ?? 0);
    const whatsappLeads = Number(agg?.whatsapp_leads ?? 0);
    return {
      periodLeads,
      qualifiedLeads: Number(agg?.qualified_leads ?? 0),
      websiteLeads: periodLeads - whatsappLeads,
      whatsappLeads,
      bookingRequests,
      queuedCount,
      sentCount,
    };
  }

  /** Async-pool mirror of `roiLeadSummary` (hunt1553): same window
   * join, same aggregates, same exact-parse verification. */
  async roiLeadSummaryAsync(
    asyncDb: AsyncSqlDatabase,
    tenantId: string,
    scanLimit: number,
    cutoffIso: string,
  ): Promise<ReturnType<LeadRepository['roiLeadSummary']>> {
    const windowJoin = LeadRepository.LEAD_WINDOW_JOIN;
    const agg = await asyncDb.get(
      `SELECT
         SUM(CASE WHEN l.created_at >= ? THEN 1 ELSE 0 END) AS period_leads,
         SUM(CASE WHEN l.created_at >= ?
                   AND l.qualification_status = 'sales_qualified' THEN 1 ELSE 0 END) AS qualified_leads,
         SUM(CASE WHEN l.created_at >= ?
                   AND l.source = 'whatsapp' THEN 1 ELSE 0 END) AS whatsapp_leads
       FROM leads l
       ${windowJoin}
       WHERE l.tenant_id = ?`,
      [cutoffIso, cutoffIso, cutoffIso, tenantId, scanLimit, tenantId],
    ) as any;
    const candidates = await asyncDb.query(
      `SELECT l.metadata, l.created_at FROM leads l
       ${windowJoin}
       WHERE l.tenant_id = ?
         AND (l.metadata LIKE '%booking%'
              OR l.metadata LIKE '%queued%'
              OR l.metadata LIKE '%lastSentAt%')`,
      [tenantId, scanLimit, tenantId],
    ) as any[];
    return this.shapeRoiSummary(agg, candidates, cutoffIso);
  }

  findByTenant(tenantId: string, page = 1, limit = 20): { leads: Lead[]; total: number } {
    const total = (this.db.prepare('SELECT COUNT(*) as c FROM leads WHERE tenant_id = ?').get(tenantId) as any).c;
    const rows = this.db.prepare('SELECT * FROM leads WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?')
      .all(tenantId, limit, (page - 1) * limit) as any[];
    return { leads: rows.map(r => this.mapRow(r)), total };
  }

  /** Async-pool mirror of `findByTenant` (hunt1553 autopilot lead
   * paging): same SQL, same ordering, same mapRow. */
  async findByTenantAsync(
    asyncDb: AsyncSqlDatabase, tenantId: string, page = 1, limit = 20,
  ): Promise<{ leads: Lead[]; total: number }> {
    const totalRow = await asyncDb.get(
      'SELECT COUNT(*) as c FROM leads WHERE tenant_id = ?', [tenantId],
    ) as any;
    const rows = await asyncDb.query(
      'SELECT * FROM leads WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?',
      [tenantId, limit, (page - 1) * limit],
    ) as any[];
    return { leads: rows.map(r => this.mapRow(r)), total: totalRow.c };
  }

  update(id: string, data: Partial<{
    sessionId: string;
    conversationId: string;
    email: string;
    phone: string;
    name: string;
    company: string;
    qualificationStatus: QualificationStatus;
    leadScore: number;
    buyingIntent: BuyingIntentLevel;
    metadata: Record<string, unknown>;
    notes: string;
  }>, tenantId?: string): Lead | null {
    const { sets, vals } = this.buildUpdateSets(data);
    // security108: tenant-known callers scope the UPDATE itself —
    // an id-only write would overwrite another tenant's lead
    // PII/metadata if any caller missed its post-load check.
    if (tenantId) {
      vals.push(id, tenantId);
      this.db.prepare(`UPDATE leads SET ${sets.join(', ')} WHERE id = ? AND tenant_id = ?`).run(...vals);
    } else {
      vals.push(id);
      this.db.prepare(`UPDATE leads SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
    }
    return this.findById(id, tenantId);
  }

  /** Shared SET-clause builder so sync/async update cannot drift. */
  private buildUpdateSets(data: Parameters<LeadRepository['update']>[1]): { sets: string[]; vals: any[] } {
    const sets: string[] = ['updated_at = ?'];
    const vals: any[] = [new Date().toISOString()];
    if (data.sessionId !== undefined) { sets.push('session_id = ?'); vals.push(data.sessionId); }
    if (data.conversationId !== undefined) { sets.push('conversation_id = ?'); vals.push(data.conversationId); }
    if (data.email !== undefined) { sets.push('email = ?'); vals.push(this.normalizeEmail(data.email)); }
    if (data.phone !== undefined) { sets.push('phone = ?'); vals.push(data.phone); }
    if (data.name !== undefined) { sets.push('name = ?'); vals.push(data.name); }
    if (data.company !== undefined) { sets.push('company = ?'); vals.push(data.company); }
    if (data.qualificationStatus !== undefined) { sets.push('qualification_status = ?'); vals.push(data.qualificationStatus); }
    if (data.leadScore !== undefined) { sets.push('lead_score = ?'); vals.push(data.leadScore); }
    if (data.buyingIntent !== undefined) { sets.push('buying_intent = ?'); vals.push(data.buyingIntent); }
    if (data.metadata !== undefined) { sets.push('metadata = ?'); vals.push(JSON.stringify(boundLeadMetadata(data.metadata))); }
    if (data.notes !== undefined) { sets.push('notes = ?'); vals.push(data.notes); }
    return { sets, vals };
  }

  /** Async-pool mirror of `update` (lat0153 lead writes). */
  async updateAsync(
    asyncDb: AsyncSqlDatabase,
    id: string,
    data: Parameters<LeadRepository['update']>[1],
    tenantId?: string,
  ): Promise<Lead | null> {
    const { sets, vals } = this.buildUpdateSets(data);
    if (tenantId) {
      vals.push(id, tenantId);
      await asyncDb.run(`UPDATE leads SET ${sets.join(', ')} WHERE id = ? AND tenant_id = ?`, vals);
    } else {
      vals.push(id);
      await asyncDb.run(`UPDATE leads SET ${sets.join(', ')} WHERE id = ?`, vals);
    }
    return this.findByIdAsync(asyncDb, id, tenantId);
  }

  updateLead(id: string, tenantId: string, updates: Partial<Lead>): Lead | null {
    assertTenantId(tenantId);
    const existing = this.findById(id, tenantId);
    if (!existing || existing.tenantId !== tenantId) return null;
    const { sets, vals } = this.buildUpdateLeadSets(updates);
    if (sets.length === 1) return existing;
    vals.push(id, tenantId);
    this.db.prepare(`UPDATE leads SET ${sets.join(', ')} WHERE id = ? AND tenant_id = ?`).run(...vals);
    return this.findById(id, tenantId);
  }

  /** Async-pool mirror of `updateLead` (lat0153): same tenant guard,
   *  same no-op-returns-existing, no sync bridge. Chat STOP opt-out
   *  ran the sync variant inside the visitor turn. */
  async updateLeadAsync(
    asyncDb: AsyncSqlDatabase,
    id: string,
    tenantId: string,
    updates: Partial<Lead>,
  ): Promise<Lead | null> {
    const existing = await this.findByIdAsync(asyncDb, id, tenantId);
    if (!existing || existing.tenantId !== tenantId) return null;
    const { sets, vals } = this.buildUpdateLeadSets(updates);
    if (sets.length === 1) return existing;
    vals.push(id, tenantId);
    await asyncDb.run(`UPDATE leads SET ${sets.join(', ')} WHERE id = ? AND tenant_id = ?`, vals);
    return this.findByIdAsync(asyncDb, id, tenantId);
  }

  /** Shared SET-clause builder so sync/async updateLead cannot drift. */
  private buildUpdateLeadSets(updates: Partial<Lead>): { sets: string[]; vals: any[] } {
    const sets: string[] = ['updated_at = ?'];
    const vals: any[] = [new Date().toISOString()];
    if (updates.email !== undefined) {
      updates = { ...updates, email: (this.normalizeEmail(updates.email) ?? null) as unknown as string };
    }
    const fieldMap: [keyof Lead, string][] = [
      ['email', 'email'],
      ['phone', 'phone'],
      ['name', 'name'],
      ['company', 'company'],
      ['qualificationStatus', 'qualification_status'],
      ['leadScore', 'lead_score'],
      ['buyingIntent', 'buying_intent'],
      ['notes', 'notes'],
    ];
    for (const [key, col] of fieldMap) {
      if (updates[key] !== undefined) {
        sets.push(`${col} = ?`);
        vals.push(updates[key] as string | number);
      }
    }
    if (updates.metadata !== undefined) {
      sets.push('metadata = ?');
      vals.push(JSON.stringify(boundLeadMetadata(updates.metadata as Record<string, unknown>)));
    }
    return { sets, vals };
  }

  /**
   * Compare-and-swap metadata merge: the only safe way to write one
   * slice of the lead metadata JSON blob (booking status, reminder
   * entries, notification outcomes) without clobbering a concurrent
   * writer. Booking state lives inside this blob, so a plain
   * read-modify-write through updateLead resurrects whatever the
   * writer read before an await — a staff confirm lost to a demo
   * email outcome, a cancelled booking flipped back to confirmed by
   * a reminder claim, a sent reminder re-queued.
   *
   * Reads the raw stored metadata text, hands a parsed clone to
   * `mutate`, and writes back only if the stored text is still
   * exactly what was read (metadata is TEXT on both SQLite and
   * Postgres, so text equality is a true CAS token — no schema
   * change needed). On conflict it re-reads and re-runs `mutate`
   * against the fresh state, up to `maxAttempts`. `mutate` must
   * therefore be a pure function of the metadata it is given, and
   * returns null to abort (guard failed: e.g. the booking status it
   * was about to touch has already changed — the newer state wins).
   *
   * Returns the lead as stored after the call (fresh on abort /
   * exhausted retries, null when the lead does not exist for this
   * tenant) and whether the mutation was applied.
   */
  mergeLeadMetadata(
    id: string,
    tenantId: string,
    mutate: (metadata: Record<string, any>) => Record<string, any> | null,
    maxAttempts = 3,
  ): { lead: Lead | null; applied: boolean } {
    for (let attempt = 0; attempt < Math.max(1, maxAttempts); attempt++) {
      const row = this.db.prepare('SELECT * FROM leads WHERE id = ? AND tenant_id = ?')
        .get(id, tenantId) as any;
      if (!row) return { lead: null, applied: false };
      const raw: string | null = row.metadata ?? null;
      const next = mutate(parseLeadMetadataRaw(raw));
      if (next === null) return { lead: this.mapRow(row), applied: false };
      const result = this.db.prepare(
        `UPDATE leads SET metadata = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?
           AND (metadata = ? OR (metadata IS NULL AND ? IS NULL))`,
      ).run(JSON.stringify(boundLeadMetadata(next)), new Date().toISOString(), id, tenantId, raw, raw);
      if (result.changes > 0) return { lead: this.findById(id, tenantId), applied: true };
      // Lost the race: another writer landed between read and write.
      // Loop re-reads and re-runs mutate on the fresh state.
    }
    return { lead: this.findById(id, tenantId), applied: false };
  }

  /** Async-pool mirror of `mergeLeadMetadata` (sup1632): verbatim
   *  CAS SQL, attempts and abort semantics, no sync bridge. Reminder
   *  claim/outcome/patch merges ran the sync variant per due entry
   *  on the 5-min scheduler tick + manual run, freezing visitors
   *  behind each read+CAS+re-read. */
  async mergeLeadMetadataAsync(
    asyncDb: AsyncSqlDatabase,
    id: string,
    tenantId: string,
    mutate: (metadata: Record<string, any>) => Record<string, any> | null,
    maxAttempts = 3,
  ): Promise<{ lead: Lead | null; applied: boolean }> {
    for (let attempt = 0; attempt < Math.max(1, maxAttempts); attempt++) {
      const row = await asyncDb.get(
        'SELECT * FROM leads WHERE id = ? AND tenant_id = ?', [id, tenantId]) as any;
      if (!row) return { lead: null, applied: false };
      const raw: string | null = row.metadata ?? null;
      const next = mutate(parseLeadMetadataRaw(raw));
      if (next === null) return { lead: this.mapRow(row), applied: false };
      const result = await asyncDb.run(
        `UPDATE leads SET metadata = ?, updated_at = ?
         WHERE id = ? AND tenant_id = ?
           AND (metadata = ? OR (metadata IS NULL AND ? IS NULL))`,
        [JSON.stringify(boundLeadMetadata(next)), new Date().toISOString(), id, tenantId, raw, raw],
      );
      if (result.changes > 0) {
        return { lead: await this.findByIdAsync(asyncDb, id, tenantId), applied: true };
      }
      // Lost the race: another writer landed between read and write.
      // Loop re-reads and re-runs mutate on the fresh state.
    }
    return { lead: await this.findByIdAsync(asyncDb, id, tenantId), applied: false };
  }

  searchLeads(
    tenantId: string,
    params: Parameters<LeadRepository['buildSearchLeadsQuery']>[1] = {},
  ): { leads: Lead[]; total: number } {
    const { whereSql, vals, limit, offset } = this.buildSearchLeadsQuery(tenantId, params);
    const total = (this.db.prepare(`SELECT COUNT(*) as c FROM leads WHERE ${whereSql}`).get(...vals) as any).c;
    const rows = this.db.prepare(`SELECT * FROM leads WHERE ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .all(...vals, limit, offset) as any[];
    return { leads: rows.map(r => this.mapRow(r)), total };
  }

  /** Async-pool mirror of `searchLeads` (sup1032): same SQL, same
   *  mapRow, no sync bridge. Staff list/export ran the sync variant
   *  (export up to 10,000 rows in one bridge read), freezing every
   *  visitor behind a dashboard/export burst. */
  async searchLeadsAsync(
    asyncDb: AsyncSqlDatabase,
    tenantId: string,
    params: Parameters<LeadRepository['buildSearchLeadsQuery']>[1] = {},
  ): Promise<{ leads: Lead[]; total: number }> {
    const { whereSql, vals, limit, offset } = this.buildSearchLeadsQuery(tenantId, params);
    const countRow = await asyncDb.get(`SELECT COUNT(*) as c FROM leads WHERE ${whereSql}`, vals) as any;
    const rows = await asyncDb.query(
      `SELECT * FROM leads WHERE ${whereSql} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      [...vals, limit, offset],
    ) as any[];
    return { leads: rows.map(r => this.mapRow(r)), total: Number(countRow?.c ?? 0) };
  }

  /** Shared WHERE/paging builder so sync/async searchLeads cannot drift. */
  private buildSearchLeadsQuery(
    tenantId: string,
    params: {
      status?: string;
      minScore?: number;
      startDate?: string;
      endDate?: string;
      search?: string;
      page?: number;
      limit?: number;
      /** Internal only: export path raises the page-size ceiling. */
      maxLimit?: number;
    } = {},
  ): { whereSql: string; vals: any[]; limit: number; offset: number } {
    const page = Math.max(1, params.page || 1);
    const limit = Math.min(Math.max(1, params.limit || 20), params.maxLimit ?? 100);
    const where: string[] = ['tenant_id = ?'];
    const vals: any[] = [tenantId];

    if (params.status) {
      where.push('qualification_status = ?');
      vals.push(params.status);
    }
    if (typeof params.minScore === 'number' && !isNaN(params.minScore)) {
      where.push('lead_score >= ?');
      vals.push(params.minScore);
    }
    if (params.startDate) {
      where.push('created_at >= ?');
      vals.push(params.startDate.length === 10 ? `${params.startDate}T00:00:00.000Z` : params.startDate);
    }
    if (params.endDate) {
      where.push('created_at <= ?');
      vals.push(params.endDate.length === 10 ? `${params.endDate}T23:59:59.999Z` : params.endDate);
    }
    if (params.search) {
      const term = `%${params.search}%`;
      where.push('(LOWER(name) LIKE LOWER(?) OR LOWER(email) LIKE LOWER(?) OR LOWER(company) LIKE LOWER(?))');
      vals.push(term, term, term);
    }

    return { whereSql: where.join(' AND '), vals, limit, offset: (page - 1) * limit };
  }

  upsertBySession(data: LeadUpsertData): LeadUpsertOutcome {
    // Session is the only identity an unauthenticated widget/booking/
    // handoff submission proves. An email address typed into a public
    // form is unverified: falling back to findByEmail let any visitor
    // who knew (or guessed) a customer's email overwrite that lead's
    // session/conversation linkage, phone, name, company and booking
    // metadata with their own — a lead/booking hijack. So a new
    // session NEVER merges into an email-matched lead. It creates its
    // own lead (flagged below as an unverified possible duplicate for
    // staff review); merging requires proof of email ownership, which
    // no current caller supplies. Same-session updates are unchanged,
    // so booking-draft restore, handoff repeats and in-session lead
    // capture keep working exactly as before.
    const existing = this.findBySession(data.tenantId, data.sessionId);
    if (existing) {
      const updated = this.update(existing.id, this.existingLeadUpdate(existing, data), data.tenantId);
      return {
        lead: updated!,
        isNew: false,
        qualificationChanged: updated!.qualificationStatus !== existing.qualificationStatus,
      };
    }
    // New session: if the (unverified) email matches an existing lead
    // in this tenant, record that provenance on the NEW lead so staff
    // can review/merge manually — the matched lead is left untouched.
    const emailMatch = data.email ? this.findByEmail(data.tenantId, data.email) : null;
    const created = this.create({ ...data, metadata: this.newLeadMetadata(data.metadata, emailMatch?.id) });
    return { lead: created, isNew: true, qualificationChanged: true };
  }

  /**
   * Async-pool twin of `upsertBySession` (lat0153): identical
   * session-only identity, metadata merge/union, provenance and
   * outcome semantics (shared helpers below), but no sync-bridge
   * Atomics.wait inside the visitor turn. The sync bridge also
   * serialised same-session upserts by accident; leads has no
   * (tenant, session) unique constraint, so the twin runs in one
   * transaction and, on PostgreSQL, takes a transaction-scoped
   * advisory lock on tenant+session first — concurrent turns for
   * one session still produce one lead. SQLite's wrapper mutex
   * serialises the transaction the same way.
   */
  async upsertBySessionAsync(
    asyncDb: AsyncSqlDatabase,
    data: LeadUpsertData,
  ): Promise<LeadUpsertOutcome> {
    return asyncDb.withTransaction(async (tx) => {
      if (tx.dialect === 'postgres') {
        await tx.query('SELECT pg_advisory_xact_lock(hashtext(?))', [
          `lead:${data.tenantId}:${data.sessionId}`,
        ]);
      }
      const existing = await this.findBySessionAsync(tx, data.tenantId, data.sessionId);
      if (existing) {
        const updated = await this.updateAsync(tx, existing.id, this.existingLeadUpdate(existing, data), data.tenantId);
        return {
          lead: updated!,
          isNew: false,
          qualificationChanged: updated!.qualificationStatus !== existing.qualificationStatus,
        };
      }
      const emailMatch = data.email ? await this.findByEmailAsync(tx, data.tenantId, data.email) : null;
      const created = await this.createAsync(tx, {
        ...data,
        metadata: this.newLeadMetadata(data.metadata, emailMatch?.id),
      });
      return { lead: created, isNew: true, qualificationChanged: true };
    });
  }

  /** Update payload for a same-session upsert (shared sync/async). */
  private existingLeadUpdate(
    existing: Lead,
    data: LeadUpsertData,
  ): Parameters<LeadRepository['update']>[1] {
    // bookingRequests is append-only history: a shallow metadata
    // merge from a turn that never saw earlier requests silently
    // deleted them. Union by booking id.
    const priorRequests = Array.isArray((existing.metadata as any)?.bookingRequests)
      ? (existing.metadata as any).bookingRequests : [];
    const nextRequests = Array.isArray((data.metadata as any)?.bookingRequests)
      ? (data.metadata as any).bookingRequests : null;
    const mergedMetadata: Record<string, unknown> = {
      ...(existing.metadata || {}), ...(data.metadata || {}),
    };
    if (nextRequests && priorRequests.length) {
      const byId = new Map<string, any>();
      for (const r of priorRequests) if (r?.id) byId.set(r.id, r);
      for (const r of nextRequests) if (r?.id) byId.set(r.id, r);
      mergedMetadata.bookingRequests = [...byId.values()];
    }
    // Storage bound (security53): cap whichever copy survived the
    // merge — union result, next-only array, or a legacy bloated
    // prior row carried through a turn with no bookingRequests.
    if (Array.isArray(mergedMetadata.bookingRequests)) {
      mergedMetadata.bookingRequests = capBookingRequests(mergedMetadata.bookingRequests);
    }
    // Provenance flags are server-set (see create path below): an
    // incoming metadata blob must not forge or clear them.
    delete mergedMetadata.unverifiedEmailMatch;
    delete mergedMetadata.possibleDuplicateOfLeadId;
    if ((existing.metadata as any)?.unverifiedEmailMatch) {
      mergedMetadata.unverifiedEmailMatch = true;
      mergedMetadata.possibleDuplicateOfLeadId =
        (existing.metadata as any).possibleDuplicateOfLeadId;
    }
    return {
      sessionId: data.sessionId,
      conversationId: data.conversationId,
      email: data.email !== undefined ? data.email : existing.email,
      phone: data.phone !== undefined ? data.phone : existing.phone,
      name: data.name !== undefined ? data.name : existing.name,
      company: data.company !== undefined ? data.company : existing.company,
      qualificationStatus: data.qualificationStatus,
      leadScore: Math.max(existing.leadScore, data.leadScore),
      buyingIntent: data.buyingIntent,
      metadata: mergedMetadata,
    };
  }

  /** Metadata for a new-session lead (shared sync/async): capped,
   *  provenance flags server-set from the unverified email match. */
  private newLeadMetadata(
    dataMetadata: Record<string, unknown> | undefined,
    emailMatchId: string | undefined,
  ): Record<string, unknown> {
    const metadata: Record<string, unknown> = { ...(dataMetadata || {}) };
    if (Array.isArray(metadata.bookingRequests)) {
      metadata.bookingRequests = capBookingRequests(metadata.bookingRequests);
    }
    delete metadata.unverifiedEmailMatch;
    delete metadata.possibleDuplicateOfLeadId;
    if (emailMatchId) {
      metadata.unverifiedEmailMatch = true;
      metadata.possibleDuplicateOfLeadId = emailMatchId;
    }
    return metadata;
  }

  delete(id: string, tenantId: string): boolean {
    assertTenantId(tenantId);
    const result = this.db.prepare('DELETE FROM leads WHERE id = ? AND tenant_id = ?').run(id, tenantId);
    return result.changes > 0;
  }

  /** Async-pool mirror of `delete` (sup1032): same tenant guard. */
  async deleteAsync(asyncDb: AsyncSqlDatabase, id: string, tenantId: string): Promise<boolean> {
    assertTenantId(tenantId);
    const result = await asyncDb.run('DELETE FROM leads WHERE id = ? AND tenant_id = ?', [id, tenantId]);
    return result.changes > 0;
  }

  private mapRow(row: any): Lead {
    return {
      id: row.id, tenantId: row.tenant_id, sessionId: row.session_id,
      conversationId: row.conversation_id || undefined,
      email: row.email || undefined, phone: row.phone || undefined,
      name: row.name || undefined, company: row.company || undefined,
      qualificationStatus: row.qualification_status,
      leadScore: row.lead_score, buyingIntent: row.buying_intent,
      source: row.source,
      metadata: row.metadata ? JSON.parse(row.metadata) : {},
      notes: row.notes || undefined,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
}

export class WebsiteScanRepository {
  constructor(private db: SqlDatabase) {}

  create(data: {
    tenantId: string; rootUrl: string; crawlMode: ScanCrawlMode; schedule: ScanSchedule;
    maxDepth?: number; pageLimit?: number; nextScanAt?: string;
  }): WebsiteScan {
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO website_scans
        (id, tenant_id, root_url, crawl_mode, schedule, max_depth, page_limit, primary_ctas, next_scan_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, '[]', ?, ?, ?)`
    ).run(id, data.tenantId, data.rootUrl, data.crawlMode, data.schedule,
      data.maxDepth ?? 3, data.pageLimit ?? 50, data.nextScanAt || null, now, now);
    return this.findById(id, data.tenantId)!;
  }

  // security114: optional tenantId scopes the id-keyed read to the
  // row's own tenant (foreign rootUrl must not load before the
  // scan-status route 404); unscoped legacy callers (scanner
  // service) unchanged.
  findById(id: string, tenantId?: string): WebsiteScan | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM website_scans WHERE id = ? AND tenant_id = ?').get(id, tenantId)
      : this.db.prepare('SELECT * FROM website_scans WHERE id = ?').get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  listByTenant(tenantId: string, limit = 50): WebsiteScan[] {
    assertTenantId(tenantId);
    const rows = this.db.prepare(
      'SELECT * FROM website_scans WHERE tenant_id = ? ORDER BY created_at DESC LIMIT ?'
    ).all(tenantId, limit) as any[];
    return rows.map(r => this.mapRow(r));
  }

  findLatestByTenant(tenantId: string): WebsiteScan | null {
    assertTenantId(tenantId);
    const row = this.db.prepare(
      'SELECT * FROM website_scans WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 1'
    ).get(tenantId) as any;
    return row ? this.mapRow(row) : null;
  }

  findLatestByTenantAndUrl(tenantId: string, rootUrl: string): WebsiteScan | null {
    assertTenantId(tenantId);
    const row = this.db.prepare(
      'SELECT * FROM website_scans WHERE tenant_id = ? AND root_url = ? ORDER BY created_at DESC LIMIT 1'
    ).get(tenantId, rootUrl) as any;
    return row ? this.mapRow(row) : null;
  }

  listDueScans(nowIso: string, limit = 20): WebsiteScan[] {
    // Bounded + oldest-first: an unbounded due list let one tick queue
    // every tenant's rescan behind the slowest crawl (scanner P1-1).
    const capped = Math.max(1, Math.min(100, Math.floor(limit) || 20));
    const rows = this.db.prepare(
      `SELECT * FROM website_scans
       WHERE next_scan_at IS NOT NULL AND next_scan_at <= ? AND status IN ('queued','completed','failed')
       ORDER BY next_scan_at ASC, created_at ASC
       LIMIT ?`
    ).all(nowIso, capped) as any[];
    return rows.map(r => this.mapRow(r));
  }

  /**
   * Due-scan backlog facts (ops 1032): count + oldest next_scan_at
   * over the exact listDueScans due predicate, uncapped. Health
   * previously had no scan-backlog signal: a tick throwing before
   * claiming anything (caught + logged, heartbeat refreshed) or
   * due intake beating the sequential 20-per-tick drain left every
   * tenant's recurring scan un-run behind a healthy snapshot.
   * Crawling rows are excluded (the stuck-scan signal owns them);
   * cancelled/future/manual-null rows are not due work.
   */
  dueScanBacklog(nowIso: string): { dueCount: number; oldestDueAtMs: number | null } {
    const row = this.db.prepare(
      `SELECT COUNT(*) as c, MIN(next_scan_at) as oldest FROM website_scans
       WHERE next_scan_at IS NOT NULL AND next_scan_at <= ? AND status IN ('queued','completed','failed')`
    ).get(nowIso) as any;
    const parsed = typeof row?.oldest === 'string' ? Date.parse(row.oldest) : NaN;
    return {
      dueCount: typeof row?.c === 'number' ? row.c : 0,
      oldestDueAtMs: Number.isFinite(parsed) ? parsed : null,
    };
  }

  listByStatus(statuses: ScanStatus[]): WebsiteScan[] {
    const placeholders = statuses.map(() => '?').join(',');
    const rows = this.db.prepare(
      `SELECT * FROM website_scans WHERE status IN (${placeholders}) ORDER BY created_at DESC`
    ).all(...statuses) as any[];
    return rows.map(r => this.mapRow(r));
  }

  cancelRunning(tenantId: string): number {
    assertTenantId(tenantId);
    const now = new Date().toISOString();
    const result = this.db.prepare(
      `UPDATE website_scans SET status = 'cancelled', updated_at = ? WHERE tenant_id = ? AND status IN ('queued','crawling')`
    ).run(now, tenantId);
    return result.changes;
  }

  /**
   * Conditional claim (bg-jobs P1-1): only a queued scan, a due
   * completed/failed scheduled scan, or a crawling scan whose lease
   * has expired (crashed/deployed mid-crawl) may transition to
   * crawling. Returns false when another tick/process already owns
   * the scan, it was cancelled, or it is not due yet — the caller
   * must not crawl. Previously unconditional, so two processes (or a
   * scheduler tick racing a manual start) crawled the same scan
   * concurrently, and a crashed scan stayed 'crawling' forever.
   * Lease default 30m: crawl deadline caps at 10m, the rest covers
   * the indexing/sync phase.
   */
  markRunning(id: string, opts: { now?: Date; staleCrawlingMs?: number; tenantId?: string } = {}): boolean {
    const now = opts.now ?? new Date();
    const staleBefore = new Date(now.getTime() - (opts.staleCrawlingMs ?? 30 * 60 * 1000)).toISOString();
    const nowIso = now.toISOString();
    // security101: when tenantId is given, scope the claim to that
    // tenant's own scan — an id-only claim let a caller in tenant A's
    // context claim (and then crawl/overwrite) tenant B's scan.
    const tenantClause = opts.tenantId ? ' AND tenant_id = ?' : '';
    const result = this.db.prepare(
      `UPDATE website_scans SET status = 'crawling', started_at = ?, last_error = NULL, updated_at = ?
       WHERE id = ?${tenantClause} AND (
         status = 'queued'
         OR (status IN ('completed','failed') AND next_scan_at IS NOT NULL AND next_scan_at <= ?)
         OR (status = 'crawling' AND (started_at IS NULL OR started_at <= ?))
       )`
    ).run(nowIso, nowIso, id, ...(opts.tenantId ? [opts.tenantId] : []), nowIso, staleBefore);
    return result.changes > 0;
  }

  /**
   * Reclaim scans stuck in 'crawling' past their lease (crash/deploy
   * mid-scan; bg-jobs P1-1). Scheduled scans go back to 'queued' due
   * immediately so the scheduler retries them; manual scans are
   * parked 'failed' with a visible error instead of spinning in
   * 'crawling' forever in the dashboard. Returns rows reclaimed.
   */
  reclaimStaleCrawling(now = new Date(), staleCrawlingMs = 30 * 60 * 1000): number {
    const staleBefore = new Date(now.getTime() - staleCrawlingMs).toISOString();
    const nowIso = now.toISOString();
    const scheduled = this.db.prepare(
      `UPDATE website_scans SET status = 'queued', next_scan_at = ?, updated_at = ?
       WHERE status = 'crawling' AND schedule IN ('daily','weekly')
         AND (started_at IS NULL OR started_at <= ?)`
    ).run(nowIso, nowIso, staleBefore);
    const manual = this.db.prepare(
      `UPDATE website_scans SET status = 'failed',
         last_error = 'Scan was interrupted (process restarted mid-crawl). Please run it again.',
         completed_at = ?, next_scan_at = NULL, updated_at = ?
       WHERE status = 'crawling' AND schedule NOT IN ('daily','weekly')
         AND (started_at IS NULL OR started_at <= ?)`
    ).run(nowIso, nowIso, staleBefore);
    return scheduled.changes + manual.changes;
  }

  setCounts(id: string, counts: Partial<{
    pagesDiscovered: number; pagesScanned: number; pagesIndexed: number;
    pagesUnchanged: number; pagesAdded: number; pagesUpdated: number; pagesDeleted: number;
  }>, tenantId?: string): void {
    const columns: string[] = [];
    const values: (string | number)[] = [];
    const colMap: Record<string, string> = {
      pagesDiscovered: 'pages_discovered', pagesScanned: 'pages_scanned', pagesIndexed: 'pages_indexed',
      pagesUnchanged: 'pages_unchanged', pagesAdded: 'pages_added',
      pagesUpdated: 'pages_updated', pagesDeleted: 'pages_deleted',
    };
    for (const [key, value] of Object.entries(counts)) {
      if (typeof value === 'number' && colMap[key]) {
        columns.push(`${colMap[key]} = ?`);
        values.push(value);
      }
    }
    if (columns.length === 0) return;
    values.push(new Date().toISOString(), id);
    // security101: optional tenant scope (see markRunning).
    const tenantClause = tenantId ? ' AND tenant_id = ?' : '';
    if (tenantId) values.push(tenantId);
    this.db.prepare(`UPDATE website_scans SET ${columns.join(', ')}, updated_at = ? WHERE id = ?${tenantClause}`).run(...values);
  }

  markCompleted(id: string, data: {
    counts: Partial<{
      pagesDiscovered: number; pagesScanned: number; pagesIndexed: number;
      pagesUnchanged: number; pagesAdded: number; pagesUpdated: number; pagesDeleted: number;
    }>;
    brandTone?: string; primaryCtas?: string[]; confidenceScore?: number; nextScanAt?: string;
    /** Non-fatal warning shown on the completed scan (stored in last_error). */
    warning?: string;
  }, tenantId?: string): void {
    this.setCounts(id, data.counts, tenantId);
    const now = new Date().toISOString();
    // security101: optional tenant scope (see markRunning).
    const tenantClause = tenantId ? ' AND tenant_id = ?' : '';
    this.db.prepare(
      `UPDATE website_scans SET status = 'completed', completed_at = ?, brand_tone = ?, primary_ctas = ?, confidence_score = ?, next_scan_at = ?, last_error = ?, updated_at = ? WHERE id = ?${tenantClause}`
    ).run(now, data.brandTone || null,
      data.primaryCtas ? JSON.stringify(data.primaryCtas) : '[]',
      data.confidenceScore ?? null, data.nextScanAt || null, data.warning || null, now, id,
      ...(tenantId ? [tenantId] : []));
  }

  markFailed(id: string, error: string, tenantId?: string): void {
    const now = new Date();
    // Advance next_scan_at on failure (scanner P1-1): leaving it in the
    // past made the 60s scheduler re-crawl a failing site every tick
    // forever, starving other tenants. Scheduled scans retry after a
    // backoff shorter than their cadence (daily -> 6h, weekly -> 24h)
    // so a transient outage still recovers the same day/week; manual
    // scans clear the due time and never auto-retry.
    // security101: scope both the schedule read and the status write
    // when tenantId is given — otherwise a wrong-tenant caller could
    // fail tenant B's scan and move its retry time.
    const tenantClause = tenantId ? ' AND tenant_id = ?' : '';
    const row = this.db.prepare(
      `SELECT schedule FROM website_scans WHERE id = ?${tenantClause}`,
    ).get(id, ...(tenantId ? [tenantId] : [])) as any;
    const backoffMs = row?.schedule === 'daily' ? 6 * 60 * 60 * 1000
      : row?.schedule === 'weekly' ? 24 * 60 * 60 * 1000
      : null;
    const nextScanAt = backoffMs === null ? null : new Date(now.getTime() + backoffMs).toISOString();
    this.db.prepare(
      `UPDATE website_scans SET status = 'failed', last_error = ?, completed_at = ?, next_scan_at = ?, updated_at = ? WHERE id = ?${tenantClause}`
    ).run(error, now.toISOString(), nextScanAt, now.toISOString(), id,
      ...(tenantId ? [tenantId] : []));
  }

  updateSchedule(id: string, schedule: ScanSchedule, nextScanAt?: string, tenantId?: string): void {
    const now = new Date().toISOString();
    // security101: optional tenant scope (see markRunning).
    const tenantClause = tenantId ? ' AND tenant_id = ?' : '';
    this.db.prepare(
      `UPDATE website_scans SET schedule = ?, next_scan_at = ?, updated_at = ? WHERE id = ?${tenantClause}`
    ).run(schedule, nextScanAt || null, now, id, ...(tenantId ? [tenantId] : []));
  }

  private mapRow(row: any): WebsiteScan {
    return {
      id: row.id, tenantId: row.tenant_id, rootUrl: row.root_url,
      status: row.status, crawlMode: row.crawl_mode, schedule: row.schedule,
      maxDepth: row.max_depth, pageLimit: row.page_limit,
      pagesDiscovered: row.pages_discovered, pagesScanned: row.pages_scanned,
      pagesIndexed: row.pages_indexed, pagesUnchanged: row.pages_unchanged,
      pagesAdded: row.pages_added, pagesUpdated: row.pages_updated,
      pagesDeleted: row.pages_deleted,
      brandTone: row.brand_tone || undefined,
      primaryCtas: row.primary_ctas ? JSON.parse(row.primary_ctas) : [],
      confidenceScore: row.confidence_score ?? undefined,
      nextScanAt: row.next_scan_at || undefined,
      lastError: row.last_error || undefined,
      startedAt: row.started_at || undefined,
      completedAt: row.completed_at || undefined,
      createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
}

/** Stored scanned-page title cap: a hostile page's <title> can be MBs. */
export const MAX_SCANNED_PAGE_TITLE_CHARS = 1000;

export class ScannedPageRepository {
  constructor(private db: SqlDatabase) {}

  create(data: {
    scanId: string; tenantId: string; url: string;
    title?: string; content?: string; contentHash?: string; status: ScannedPageStatus;
  }): ScannedPage {
    const id = generateId();
    // Strictly monotonic created_at per tenant+URL: fast rescans can
    // insert two versions in the same millisecond, and "latest"
    // ordering (listLatestByTenant / prune) must never tie. Portable
    // across SQLite and PostgreSQL (no rowid on PG).
    const prev = this.db.prepare(
      'SELECT MAX(created_at) AS m FROM scanned_pages WHERE tenant_id = ? AND url = ?'
    ).get(data.tenantId, data.url) as any;
    const prevMs = prev?.m ? Date.parse(prev.m) : 0;
    const now = new Date(Math.max(Date.now(), prevMs + 1)).toISOString();
    this.db.prepare(
      `INSERT INTO scanned_pages (id, scan_id, tenant_id, url, title, content, content_hash, status, crawled_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, data.scanId, data.tenantId, data.url,
      data.title ? data.title.slice(0, MAX_SCANNED_PAGE_TITLE_CHARS) : null,
      data.content || null, data.contentHash || null, data.status, now, now, now);
    return this.findById(id, data.tenantId)!;
  }

  /**
   * Per-tenant storage bound (hunt 1253): drop the full page content
   * of superseded rows (a newer row exists for the same tenant+URL)
   * and of deleted pages. History metadata (url/title/hash/status)
   * stays for scan history; the baseline diff only reads the latest
   * row, and status polling is metadata-only, so dead copies were
   * pure unbounded growth — up to the 16M-char scan text budget of
   * retained content per rescan, forever, on daily schedules.
   * Returns rows whose content was dropped.
   */
  pruneSupersededContent(tenantId: string): number {
    assertTenantId(tenantId);
    const result = this.db.prepare(
      `UPDATE scanned_pages SET content = NULL
       WHERE tenant_id = ? AND content IS NOT NULL
         AND (status = 'deleted' OR EXISTS (
           SELECT 1 FROM scanned_pages newer
           WHERE newer.tenant_id = scanned_pages.tenant_id
             AND newer.url = scanned_pages.url
             AND (newer.created_at > scanned_pages.created_at
               OR (newer.created_at = scanned_pages.created_at
                 AND newer.id > scanned_pages.id))
         ))`
    ).run(tenantId) as any;
    return result.changes || 0;
  }

  // security118: optional tenantId scopes the id-keyed read to the
  // row's own tenant; unscoped legacy/internal callers unchanged.
  findById(id: string, tenantId?: string): ScannedPage | null {
    const row = (tenantId
      ? this.db.prepare('SELECT * FROM scanned_pages WHERE id = ? AND tenant_id = ?').get(id, tenantId)
      : this.db.prepare('SELECT * FROM scanned_pages WHERE id = ?').get(id)) as any;
    return row ? this.mapRow(row) : null;
  }

  listByScan(scanId: string, tenantId?: string): ScannedPage[] {
    // security98: when tenantId is given, scope to it — the parent
    // scan ownership check alone let a planted cross-tenant page
    // under this scan leak its url/title/content.
    const rows = (tenantId
      ? this.db.prepare(
        'SELECT * FROM scanned_pages WHERE scan_id = ? AND tenant_id = ? ORDER BY crawled_at ASC'
      ).all(scanId, tenantId)
      : this.db.prepare(
        'SELECT * FROM scanned_pages WHERE scan_id = ? ORDER BY crawled_at ASC'
      ).all(scanId)) as any[];
    return rows.map(r => this.mapRow(r));
  }

  /** Page metadata only (no full content) for status polling (P2-5). */
  listMetadataByScan(scanId: string, tenantId?: string): ScannedPage[] {
    const tenantClause = tenantId ? ' AND tenant_id = ?' : '';
    const rows = this.db.prepare(
      `SELECT id, scan_id, tenant_id, url, title, content_hash, status,
              crawled_at, created_at, updated_at
       FROM scanned_pages WHERE scan_id = ?${tenantClause} ORDER BY crawled_at ASC`
    ).all(...(tenantId ? [scanId, tenantId] : [scanId])) as any[];
    return rows.map(r => this.mapRow(r));
  }

  listLatestByTenant(tenantId: string): ScannedPage[] {
    assertTenantId(tenantId);
    // Exactly one row per URL: the old MAX(created_at) join returned
    // BOTH rows when fast rescans inserted two versions in the same
    // millisecond (baseline map then picked one arbitrarily).
    // create() keeps created_at strictly monotonic per tenant+URL;
    // the id tiebreak also covers legacy tied rows. Portable across
    // SQLite and PostgreSQL (no rowid on PG).
    const rows = this.db.prepare(
      `SELECT sp.* FROM scanned_pages sp
       WHERE sp.tenant_id = ? AND NOT EXISTS (
         SELECT 1 FROM scanned_pages newer
         WHERE newer.tenant_id = sp.tenant_id
           AND newer.url = sp.url
           AND (newer.created_at > sp.created_at
             OR (newer.created_at = sp.created_at AND newer.id > sp.id))
       )`
    ).all(tenantId) as any[];
    return rows.map(r => this.mapRow(r));
  }

  updateStatus(id: string, status: ScannedPageStatus, tenantId?: string): void {
    // security101: optional tenant scope — an id-only write let a
    // caller in tenant A's context mark tenant B's page deleted.
    const tenantClause = tenantId ? ' AND tenant_id = ?' : '';
    this.db.prepare(
      `UPDATE scanned_pages SET status = ?, updated_at = ? WHERE id = ?${tenantClause}`
    ).run(status, new Date().toISOString(), id, ...(tenantId ? [tenantId] : []));
  }

  private mapRow(row: any): ScannedPage {
    return {
      id: row.id, scanId: row.scan_id, tenantId: row.tenant_id, url: row.url,
      title: row.title || undefined, contentHash: row.content_hash || undefined,
      content: row.content || undefined, status: row.status,
      crawledAt: row.crawled_at, createdAt: row.created_at, updatedAt: row.updated_at,
    };
  }
}

export interface KbChunkInsert {
  content: string;
  metadata?: Record<string, unknown>;
  /** Embedding vector; stored as little-endian float32. Omit when no provider. */
  embedding?: number[] | Buffer | null;
}

export class KbChunkRepository {
  constructor(private db: SqlDatabase) {}

  insertMany(knowledgeBaseId: string, tenantId: string, documentId: string, chunks: KbChunkInsert[]): number {
    assertTenantId(tenantId);
    // security111: linkage-create minting — both parents must be the
    // chunk tenant's own rows, or tenant-A chunks plant under
    // tenant B's KB/document. Same-tenant KB/document mismatch
    // stays allowed (scanner reuses a findBySourceUrl document
    // minted under another own KB); only cross-tenant linkage and
    // missing parents refuse, with one generic error.
    const kb = this.db.prepare(
      'SELECT 1 AS ok FROM knowledge_bases WHERE id = ? AND tenant_id = ?',
    ).get(knowledgeBaseId, tenantId);
    const doc = this.db.prepare(
      'SELECT 1 AS ok FROM kb_documents WHERE id = ? AND tenant_id = ?',
    ).get(documentId, tenantId);
    if (!kb || !doc) {
      throw new Error('KbChunkRepository.insertMany: knowledge base or document not found for tenant');
    }
    const now = new Date().toISOString();
    const insert = this.db.prepare(
      `INSERT INTO kb_chunks (id, document_id, knowledge_base_id, tenant_id, content, embedding, metadata, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertMany = this.db.transaction((rows: KbChunkInsert[]) => {
      for (const chunk of rows) {
        let embedding: Buffer | null = null;
        if (Buffer.isBuffer(chunk.embedding)) {
          embedding = chunk.embedding;
        } else if (Array.isArray(chunk.embedding) && chunk.embedding.length > 0) {
          const floats = new Float32Array(chunk.embedding);
          embedding = Buffer.from(floats.buffer, floats.byteOffset, floats.byteLength);
        }
        insert.run(generateId(), documentId, knowledgeBaseId, tenantId, chunk.content,
          embedding, JSON.stringify(chunk.metadata || {}), now);
      }
    });
    insertMany(chunks);
    return chunks.length;
  }

  // security99: optional tenantId scopes to the chunk's own tenant.
  deleteByDocument(documentId: string, tenantId?: string): number {
    const result = tenantId
      ? this.db.prepare('DELETE FROM kb_chunks WHERE document_id = ? AND tenant_id = ?').run(documentId, tenantId)
      : this.db.prepare('DELETE FROM kb_chunks WHERE document_id = ?').run(documentId);
    return result.changes;
  }

  /**
   * Replace-by-sourceUrl: remove a tenant's chunks for one page URL,
   * covering both per-page kb_documents and legacy rows whose URL only
   * lives in chunk metadata.
   */
  deleteBySourceUrl(tenantId: string, sourceUrl: string): number {
    assertTenantId(tenantId);
    const byDocument = this.db.prepare(
      `DELETE FROM kb_chunks
       WHERE tenant_id = ?
         AND document_id IN (
           SELECT id FROM kb_documents WHERE tenant_id = ? AND source_url = ?
         )`,
    ).run(tenantId, tenantId, sourceUrl);
    let byMetadata = 0;
    try {
      const needle = `"sourceUrl":${JSON.stringify(sourceUrl)}`
        .replace(/[\\%_]/g, (c) => '\\' + c);
      byMetadata = this.db.prepare(
        `DELETE FROM kb_chunks WHERE tenant_id = ? AND metadata LIKE ? ESCAPE '\\'`,
      ).run(tenantId, `%${needle}%`).changes;
    } catch { /* legacy cleanup is best-effort */ }
    return byDocument.changes + byMetadata;
  }

  countByDocument(documentId: string, tenantId?: string): number {
    const row = tenantId
      ? this.db.prepare('SELECT COUNT(*) as c FROM kb_chunks WHERE document_id = ? AND tenant_id = ?').get(documentId, tenantId) as any
      : this.db.prepare('SELECT COUNT(*) as c FROM kb_chunks WHERE document_id = ?').get(documentId) as any;
    return row?.c || 0;
  }

  countByTenant(tenantId: string): number {
    assertTenantId(tenantId);
    const row = this.db.prepare('SELECT COUNT(*) as c FROM kb_chunks WHERE tenant_id = ?').get(tenantId) as any;
    return row?.c || 0;
  }

  /**
   * Strip superseded sale-end sentences (Claude D17): keepScores is
   * the set of sale-end dates the fresh crawl evidences — ANY other
   * stored sale end is superseded, including a LATER date when the
   * sale was shortened (the old later-only purge kept it quotable).
   * keepScores=null purges every sale record (complete crawl found
   * no sale: it was removed/ended). Yearless stored dates match a
   * yeared incoming date on month/day. Returns chunks changed.
   */
  purgeSupersededSaleChunks(
    tenantId: string, keepScores: number[] | null, keepAutoExtend = true,
  ): number {
    const MONTHS: Record<string, number> = { jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,sept:9,oct:10,nov:11,dec:12 };
    const scores = (text: string) => { const out: number[] = []; const re = /\b(?:sale|current period) ends?\s+(?:on\s+)?(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*(?:\s+((?:19|20)\d{2}))?|\b(?:sale|current period) ends?\s+(?:on\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+(\d{1,2})(?:,?\s+((?:19|20)\d{2}))?/gi; let m: RegExpExecArray | null; while ((m = re.exec(text)) !== null) { const day=m[1]?+m[1]:+m[5]; const mon=MONTHS[(m[2]||m[4]).toLowerCase()]; const yr=m[3]?+m[3]:m[6]?+m[6]:0; if(day&&mon) out.push(yr*10000+mon*100+day); } for (const sm of text.matchAll(/Sale ends at:\s*(\d{4})-(\d{2})-(\d{2})/gi)) out.push(+sm[1]*10000+(+sm[2])*100+(+sm[3])); return out; };
    const isKept = (score: number) => keepScores !== null && keepScores.some((k) =>
      k === score || k % 10000 === score % 10000 && (k < 10000 || score < 10000));
    let changed = 0;
    try {
      const rows = this.db.prepare(`SELECT id, content FROM kb_chunks WHERE tenant_id = ? AND (LOWER(content) LIKE '%sale end%' OR LOWER(content) LIKE '%sale ends at:%' OR LOWER(content) LIKE '%current period end%' OR LOWER(content) LIKE '%sale auto-extends%')`).all(tenantId) as Array<{id:string;content:string}>;
      for (const row of rows) {
        const rowScores = scores(row.content);
        // Same anchor date, extension withdrawn on the fresh crawl:
        // the stored roll must die too, or the KB keeps the sale
        // alive weekly after the owner stopped publishing it.
        const stripAuto = !keepAutoExtend && /sale auto-extends|week[- ]to[- ]week/i.test(row.content);
        if ((!rowScores.length || rowScores.every(isKept)) && !stripAuto) continue;
        const keptSaleRemains = rowScores.some(isKept);
        const cleaned = row.content.split(/(?<=[.!?])\s+|\n+/).filter((sent) => {
          const sc = scores(sent);
          if (sc.length && sc.every((x) => !isKept(x))) return false;
          // Orphan structured fields of a fully superseded sale.
          if (!keptSaleRemains && /^Sale (starts at|ends at|timezone|auto-extends)/i.test(sent.trim())) return false;
          if (stripAuto && /^Sale auto-extends/i.test(sent.trim())) return false;
          return true;
        }).map((sent) => stripAuto
          ? sent.replace(/[,\s—-]*(?:extended|auto-extends|renewed|rolls over)\s+week[- ]to[- ]week(?:\s+while it remains on)?/i, '')
          : sent).join('\n').trim();
        if (cleaned === row.content.trim()) continue;
        if (cleaned.length < 20) this.db.prepare('DELETE FROM kb_chunks WHERE id = ? AND tenant_id = ?').run(row.id, tenantId);
        else this.db.prepare('UPDATE kb_chunks SET content = ? WHERE id = ? AND tenant_id = ?').run(cleaned, row.id, tenantId);
        changed++;
      }
    } catch { /* best-effort */ }
    return changed;
  }

  /** Labelled product-record chunks (price-conflict comparison). */
  listProductRecordChunks(tenantId: string, limit = 200): string[] {
    try {
      const rows = this.db.prepare(
        `SELECT content FROM kb_chunks WHERE tenant_id = ? AND content LIKE '%Product:%' LIMIT ?`,
      ).all(tenantId, Math.max(1, Math.min(1000, limit))) as Array<{ content: string }>;
      return rows.map((r) => r.content);
    } catch { return []; }
  }

  /** Strip older sale-end sentences when crawl evidences later end. */
  purgeStaleSaleChunks(tenantId: string, incomingMax: number): number {
    assertTenantId(tenantId);
    if (!incomingMax) return 0;
    const MONTHS: Record<string, number> = { jan:1,feb:2,mar:3,apr:4,may:5,jun:6,jul:7,aug:8,sep:9,sept:9,oct:10,nov:11,dec:12 };
    const scores = (text: string) => { const out: number[] = []; const re = /\b(?:sale|current period) ends?\s+(?:on\s+)?(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*(?:\s+((?:19|20)\d{2}))?|\b(?:sale|current period) ends?\s+(?:on\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+(\d{1,2})(?:,?\s+((?:19|20)\d{2}))?/gi; let m: RegExpExecArray | null; while ((m = re.exec(text)) !== null) { const day=m[1]?+m[1]:+m[5]; const mon=MONTHS[(m[2]||m[4]).toLowerCase()]; const yr=m[3]?+m[3]:m[6]?+m[6]:0; if(day&&mon) out.push(yr*10000+mon*100+day); } return out; };
    const isStale = (s: number) => (incomingMax < 300 && s >= 1100 && s < 10000) ? true : (s < 300 && incomingMax >= 1100 && incomingMax < 10000) ? false : s < incomingMax;
    let changed = 0;
    try {
      const rows = this.db.prepare(`SELECT id, content FROM kb_chunks WHERE tenant_id = ? AND LOWER(content) LIKE '%sale end%'`).all(tenantId) as Array<{id:string;content:string}>;
      for (const row of rows) {
        if (!scores(row.content).some(isStale)) continue;
        const cleaned = row.content.split(/(?<=[.!?])\s+|\n+/).filter((sent) => { const s=scores(sent); return !(s.length && s.every(isStale)); }).join('\n').trim();
        if (cleaned === row.content.trim()) continue;
        if (cleaned.length < 20) this.db.prepare('DELETE FROM kb_chunks WHERE id = ? AND tenant_id = ?').run(row.id, tenantId);
        else this.db.prepare('UPDATE kb_chunks SET content = ? WHERE id = ? AND tenant_id = ?').run(cleaned, row.id, tenantId);
        changed++;
      }
    } catch { /* best-effort */ }
    return changed;
  }
}

export class SignupEventRepository {
  constructor(private db: SqlDatabase) {}

  create(data: { userId?: string; email: string; name?: string; companyName?: string; websiteUrl?: string; plan?: string }): void {
    const id = generateId();
    const now = new Date().toISOString();
    this.db.prepare(
      'INSERT INTO signup_events (id, user_id, email, name, company_name, website_url, plan, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, data.userId || null, data.email, data.name || null, data.companyName || null, data.websiteUrl || null, data.plan || 'free', now);
  }

  list(opts: { page?: number; limit?: number; search?: string } = {}): { items: any[]; total: number; page: number; totalPages: number } {
    const page = Math.max(1, Math.floor(opts.page || 1));
    const limit = Math.min(100, Math.max(1, Math.floor(opts.limit || 20)));
    const offset = (page - 1) * limit;
    const search = opts.search ? `%${opts.search}%` : null;

    let where = '';
    let params: any[] = [];
    if (search) {
      where = 'WHERE email LIKE ? OR name LIKE ? OR company_name LIKE ? OR website_url LIKE ?';
      params = [search, search, search, search];
    }

    const total = (this.db.prepare(`SELECT COUNT(*) as c FROM signup_events ${where}`).get(...params) as any).c;
    const rows = this.db.prepare(`SELECT * FROM signup_events ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`).all(...params, limit, offset) as any[];
    const items = rows.map((r) => ({
      id: r.id, userId: r.user_id, email: r.email, name: r.name,
      company: r.company_name, website: r.website_url, plan: r.plan,
      createdAt: r.created_at,
      // No per-signup scan record exists; do not claim scanned/pending.
      scanned: null,
    }));
    return { items, total, page, totalPages: Math.ceil(total / limit) };
  }

  getTodayCount(): number {
    const today = new Date().toISOString().slice(0, 10);
    return (this.db.prepare("SELECT COUNT(*) as c FROM signup_events WHERE created_at >= ?").get(today + 'T00:00:00.000Z') as any).c;
  }

  getTotalCount(): number {
    return (this.db.prepare('SELECT COUNT(*) as c FROM signup_events').get() as any).c;
  }
}
