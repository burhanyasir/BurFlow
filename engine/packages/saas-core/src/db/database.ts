import Database from 'better-sqlite3';
import { existsSync, mkdirSync } from 'fs';
import { join, dirname } from 'path';

export function createDatabase(dbPath: string): Database.Database {
  const dir = dirname(dbPath);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true });

  const db = new Database(dbPath);
  configureSqliteConnection(db);
  migrate(db);
  startWalCheckpointing(db, dbPath);
  return db;
}

/**
 * Ops 1953: one WAL configuration for every SQLite file the process
 * opens. The prod knowledge-pipeline db (the only SQLite file when
 * the primary is PostgreSQL) was opened directly in saas-api with
 * journal_mode=WAL only — no journal_size_limit, so its WAL file
 * never shrank below the burst high-water mark of a crawl publish
 * for the whole process lifetime (SQLite default is -1 = unlimited),
 * and no checkpoint interval (below). Direct opens must go through
 * here so the two paths cannot drift again.
 */
export const WAL_JOURNAL_SIZE_LIMIT_BYTES = 64 * 1024 * 1024;

export function configureSqliteConnection(db: Database.Database): void {
  db.pragma('journal_mode = WAL');
  db.pragma('busy_timeout = 5000');
  db.pragma('synchronous = NORMAL');
  db.pragma('temp_store = MEMORY');
  db.pragma('foreign_keys = ON');
  db.pragma(`journal_size_limit = ${WAL_JOURNAL_SIZE_LIMIT_BYTES}`);
}

const WAL_CHECKPOINT_INTERVAL_MS = 15 * 60 * 1000;
const WAL_CHECKPOINT_INITIAL_DELAY_MS = 30 * 1000;

export interface WalCheckpointHandleStatus {
  attempts: number;
  consecutiveFailures: number;
  lastCheckpointAt: string | null;
  lastErrorAt: string | null;
  totalCheckpointedFrames: number;
  lastBusyFrames: number;
}

export interface WalCheckpointHandle {
  stop: () => void;
  status: () => WalCheckpointHandleStatus;
}

export interface WalCheckpointStatus {
  status: 'pending' | 'healthy' | 'degraded';
  databases: number;
  lastCheckpointAt: string | null;
  lastErrorAt: string | null;
  maxConsecutiveFailures: number;
}

// Ops 1953: registry of live checkpoint handles for health visibility.
// Counts/timestamps only — db paths never leave the process (the
// health endpoint is unauthenticated).
const walCheckpointHandles = new Set<WalCheckpointHandle>();

/**
 * Periodic PASSIVE WAL checkpoint for one SQLite connection.
 *
 * Autocheckpoint (default 1000 pages) only fires on later writes, so
 * after a crawl-publish burst the frames sit in the WAL indefinitely
 * and the main file stays stale; this folds them on a timer instead.
 * Every database gets its own interval — the previous module-global
 * boolean meant only the first database in the process ever got one,
 * and the directly-opened prod knowledge db got none at all.
 * Failures are recorded for walCheckpointStatus() (health), not just
 * logged. A closed db self-stops silently so shutdown/test teardown
 * never records phantom failures.
 */
export function startWalCheckpointing(
  db: Database.Database,
  dbPath: string,
  options: { intervalMs?: number; initialDelayMs?: number } = {},
): WalCheckpointHandle {
  const state: WalCheckpointHandleStatus = {
    attempts: 0,
    consecutiveFailures: 0,
    lastCheckpointAt: null,
    lastErrorAt: null,
    totalCheckpointedFrames: 0,
    lastBusyFrames: 0,
  };
  let stopped = false;
  let initialTimer: ReturnType<typeof setTimeout> | null = null;
  let interval: ReturnType<typeof setInterval> | null = null;

  const handle: WalCheckpointHandle = {
    stop: () => {
      if (stopped) return;
      stopped = true;
      if (initialTimer) clearTimeout(initialTimer);
      if (interval) clearInterval(interval);
      walCheckpointHandles.delete(handle);
    },
    status: () => ({ ...state }),
  };

  const tick = (): void => {
    if (stopped) return;
    if (!db.open) {
      handle.stop();
      return;
    }
    state.attempts += 1;
    try {
      const rows = db.pragma('wal_checkpoint(PASSIVE)') as Array<Record<string, unknown>>;
      let ckptFrames = 0;
      let busy = 0;
      for (const row of rows) {
        // Column is `checkpointed` — the old code read `ckpt`, which
        // is always undefined, so frame counts always read 0.
        ckptFrames += Number(row.checkpointed ?? row.ckpt ?? 0);
        busy += Number(row.busy ?? 0);
      }
      state.consecutiveFailures = 0;
      state.lastCheckpointAt = new Date().toISOString();
      state.totalCheckpointedFrames += ckptFrames;
      state.lastBusyFrames = busy;
      if (ckptFrames > 0) {
        console.warn(`[db] WAL checkpoint for ${dbPath} processed frames; busy=${busy}`);
      } else if (busy > 0) {
        console.warn(`[db] WAL checkpoint for ${dbPath} skipped ${busy} busy frames (could not checkpoint without contention)`);
      }
    } catch (error: unknown) {
      state.consecutiveFailures += 1;
      state.lastErrorAt = new Date().toISOString();
      const msg = error instanceof Error ? error.message : String(error);
      console.warn(`[db] WAL checkpoint failed for ${dbPath}: ${msg}`);
    }
  };

  initialTimer = setTimeout(tick, options.initialDelayMs ?? WAL_CHECKPOINT_INITIAL_DELAY_MS);
  initialTimer.unref?.();
  interval = setInterval(tick, options.intervalMs ?? WAL_CHECKPOINT_INTERVAL_MS);
  interval.unref?.();
  walCheckpointHandles.add(handle);
  return handle;
}

/** Aggregate checkpoint health across registered SQLite files. */
export function walCheckpointStatus(): WalCheckpointStatus {
  let lastCheckpointAt: string | null = null;
  let lastErrorAt: string | null = null;
  let maxConsecutiveFailures = 0;
  for (const handle of walCheckpointHandles) {
    const s = handle.status();
    if (s.lastCheckpointAt && (!lastCheckpointAt || s.lastCheckpointAt > lastCheckpointAt)) {
      lastCheckpointAt = s.lastCheckpointAt;
    }
    if (s.lastErrorAt && (!lastErrorAt || s.lastErrorAt > lastErrorAt)) {
      lastErrorAt = s.lastErrorAt;
    }
    maxConsecutiveFailures = Math.max(maxConsecutiveFailures, s.consecutiveFailures);
  }
  return {
    status: maxConsecutiveFailures > 0
      ? 'degraded'
      : walCheckpointHandles.size === 0
        ? 'pending'
        : 'healthy',
    databases: walCheckpointHandles.size,
    lastCheckpointAt,
    lastErrorAt,
    maxConsecutiveFailures,
  };
}

const LEADS_TABLE_DDL = `
    CREATE TABLE IF NOT EXISTS leads (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL,
      conversation_id TEXT,
      email TEXT,
      phone TEXT,
      name TEXT,
      company TEXT,
      qualification_status TEXT DEFAULT 'unqualified' CHECK (qualification_status IN ('unqualified','marketing_qualified','sales_qualified','disqualified')),
      lead_score INTEGER DEFAULT 0,
      buying_intent TEXT DEFAULT 'low' CHECK (buying_intent IN ('low','medium','high')),
      source TEXT DEFAULT 'chat' CHECK (source IN ('chat','form','api','whatsapp')),
      metadata TEXT DEFAULT '{}',
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_leads_tenant ON leads(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_leads_session ON leads(session_id);
    CREATE INDEX IF NOT EXISTS idx_leads_email ON leads(email);
    CREATE INDEX IF NOT EXISTS idx_leads_qualification ON leads(qualification_status);
  `;

function migrate(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      name TEXT NOT NULL,
      avatar_url TEXT,
      email_verified INTEGER DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tenants (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT UNIQUE NOT NULL,
      owner_id TEXT NOT NULL REFERENCES users(id),
      plan TEXT DEFAULT 'free' CHECK (plan IN ('free','starter','professional','enterprise','pro','advanced')),
      subscription_status TEXT DEFAULT 'trialing' CHECK (subscription_status IN ('active','trialing','past_due','cancelled','expired','paused')),
      stripe_customer_id TEXT,
      stripe_subscription_id TEXT,
      subscription_period_end TEXT,
      trial_ends_at TEXT,
      settings TEXT DEFAULT '{}',
      parent_tenant_id TEXT REFERENCES tenants(id) ON DELETE CASCADE,
      custom_domain TEXT,
      white_label_branding TEXT DEFAULT '{}',
      notification_email TEXT,
      currency TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tenant_api_keys (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      key_prefix TEXT NOT NULL,
      key_hash TEXT NOT NULL,
      salt TEXT NOT NULL,
      role TEXT DEFAULT 'end-user' CHECK (role IN ('admin','operator','service','end-user')),
      last_used_at TEXT,
      expires_at TEXT,
      created_at TEXT NOT NULL,
      revoked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL,
      user_id TEXT,
      started_at TEXT NOT NULL,
      ended_at TEXT,
      message_count INTEGER DEFAULT 0,
      status TEXT DEFAULT 'active' CHECK (status IN ('active','ended','escalated')),
      session_state TEXT DEFAULT 'ai_managed' CHECK (session_state IN ('ai_managed','human_takeover','closed')),
      assigned_agent_id TEXT,
      takeover_at TEXT,
      last_takeover_at TEXT,
      updated_at TEXT,
      flagged INTEGER DEFAULT 0,
      archived INTEGER DEFAULT 0,
      tags TEXT DEFAULT '[]',
      notes TEXT DEFAULT '[]'
    );

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK (role IN ('user','assistant','system')),
      content TEXT NOT NULL,
      sequence_number INTEGER NOT NULL,
      token_count INTEGER,
      latency_ms INTEGER,
      safety_flags TEXT,
      sender TEXT CHECK (sender IN ('agent','bot')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS usage_records (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      period TEXT NOT NULL,
      messages_used INTEGER DEFAULT 0,
      messages_limit INTEGER DEFAULT 100,
      tokens_used INTEGER DEFAULT 0,
      tokens_limit INTEGER DEFAULT 100000,
      storage_used_mb REAL DEFAULT 0,
      storage_limit_mb REAL DEFAULT 100,
      api_calls_used INTEGER DEFAULT 0,
      api_calls_limit INTEGER DEFAULT 1000,
      recorded_at TEXT NOT NULL,
      UNIQUE(tenant_id, period)
    );

    CREATE TABLE IF NOT EXISTS knowledge_bases (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT,
      status TEXT DEFAULT 'pending' CHECK (status IN ('pending','processing','completed','failed','published','queued','deleted')),
      document_count INTEGER DEFAULT 0,
      total_chunks INTEGER DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kb_documents (
      id TEXT PRIMARY KEY,
      knowledge_base_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      source_type TEXT NOT NULL CHECK (source_type IN ('pdf','docx','url','faq','text')),
      source_url TEXT,
      status TEXT DEFAULT 'pending' CHECK (status IN ('pending','processing','completed','failed','published','queued','deleted')),
      chunk_count INTEGER DEFAULT 0,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS kb_chunks (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
      knowledge_base_id TEXT NOT NULL REFERENCES knowledge_bases(id) ON DELETE CASCADE,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      embedding BLOB,
      metadata TEXT DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_tenants_owner ON tenants(owner_id);
    CREATE INDEX IF NOT EXISTS idx_tenants_slug ON tenants(slug);
    CREATE INDEX IF NOT EXISTS idx_api_keys_tenant ON tenant_api_keys(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_api_keys_prefix ON tenant_api_keys(key_prefix);
    CREATE INDEX IF NOT EXISTS idx_conversations_tenant ON conversations(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id);
    CREATE INDEX IF NOT EXISTS idx_messages_tenant ON messages(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_usage_tenant_period ON usage_records(tenant_id, period);
    CREATE INDEX IF NOT EXISTS idx_kb_tenant ON knowledge_bases(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_kb_doc_tenant ON kb_documents(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_kb_chunks_document ON kb_chunks(document_id);
    CREATE INDEX IF NOT EXISTS idx_kb_chunks_tenant ON kb_chunks(tenant_id);

    -- Onboarding progress
    CREATE TABLE IF NOT EXISTS onboarding_progress (
      tenant_id TEXT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
      completed_steps TEXT NOT NULL DEFAULT '[]',
      skipped_steps TEXT NOT NULL DEFAULT '[]',
      current_step TEXT,
      completion_percentage INTEGER DEFAULT 0,
      onboarding_status TEXT DEFAULT 'not_started',
      business_type TEXT,
      primary_website TEXT,
      business_profile TEXT,
      demo_data_loaded INTEGER DEFAULT 0,
      widget_installed INTEGER DEFAULT 0,
      first_successful_conversation TEXT,
      started_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      completed_at TEXT
    );

    CREATE TABLE IF NOT EXISTS widget_configs (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
      theme TEXT DEFAULT 'light' CHECK (theme IN ('light','dark','auto')),
      position TEXT DEFAULT 'right' CHECK (position IN ('right','left','bottom-right','bottom-left')),
      primary_color TEXT DEFAULT '#006248',
      logo_url TEXT,
      company_name TEXT NOT NULL,
      greeting TEXT DEFAULT 'Hello! How can I help you today?',
      launcher_text TEXT DEFAULT 'Chat with us',
      allowed_domains TEXT DEFAULT '[]',
      allowlist_required INTEGER NOT NULL DEFAULT 0,
      widget_paused INTEGER NOT NULL DEFAULT 0,
      auto_open INTEGER DEFAULT 0,
      auto_open_delay INTEGER DEFAULT 3,
      business_profile TEXT,
      starter_options TEXT,
      custom_css TEXT,
      notification_email TEXT,
      slack_webhook_url TEXT,
      custom_webhook_url TEXT,
      alert_emails TEXT,
      notify_threshold TEXT DEFAULT 'all' CHECK (notify_threshold IN ('all','sales_qualified_only')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS refresh_tokens (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      revoked_at TEXT
    );

    CREATE TABLE IF NOT EXISTS analytics_events (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      event TEXT NOT NULL,
      properties TEXT DEFAULT '{}',
      occurred_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
      plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free','starter','professional','enterprise')),
      status TEXT NOT NULL DEFAULT 'trialing' CHECK (status IN ('active','trialing','past_due','cancelled','expired')),
      stripe_customer_id TEXT,
      stripe_subscription_id TEXT,
      stripe_price_id TEXT,
      current_period_start TEXT NOT NULL,
      current_period_end TEXT NOT NULL,
      trial_start TEXT,
      trial_end TEXT,
      cancelled_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON refresh_tokens(user_id);
    CREATE INDEX IF NOT EXISTS idx_analytics_tenant_event ON analytics_events(tenant_id, event);
    CREATE INDEX IF NOT EXISTS idx_subscriptions_tenant ON subscriptions(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_subscriptions_stripe ON subscriptions(stripe_subscription_id);
  `);

  // Onboarding columns (additive, safe to re-run)
  try { db.exec(`ALTER TABLE onboarding_progress ADD COLUMN skipped_steps TEXT NOT NULL DEFAULT '[]';`); } catch {}
  try { db.exec(`ALTER TABLE onboarding_progress ADD COLUMN completion_percentage INTEGER DEFAULT 0;`); } catch {}
  try { db.exec(`ALTER TABLE onboarding_progress ADD COLUMN onboarding_status TEXT DEFAULT 'not_started' CHECK (onboarding_status IN ('not_started','in_progress','completed','skipped'));`); } catch {}
  try { db.exec(`ALTER TABLE onboarding_progress ADD COLUMN business_profile TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE onboarding_progress ADD COLUMN first_successful_conversation TEXT;`); } catch {}

  // Message sender column (additive, safe to re-run) — distinguishes operator
  // replies (sender='agent') from AI-generated assistant messages.
  try { db.exec(`ALTER TABLE messages ADD COLUMN sender TEXT CHECK (sender IN ('agent','bot'));`); } catch {}

  // Session management columns (additive, safe to re-run)
  try { db.exec(`ALTER TABLE conversations ADD COLUMN updated_at TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE conversations ADD COLUMN flagged INTEGER DEFAULT 0;`); } catch {}
  try { db.exec(`ALTER TABLE conversations ADD COLUMN archived INTEGER DEFAULT 0;`); } catch {}
  try { db.exec(`ALTER TABLE conversations ADD COLUMN tags TEXT DEFAULT '[]';`); } catch {}
  try { db.exec(`ALTER TABLE conversations ADD COLUMN notes TEXT DEFAULT '[]';`); } catch {}

  // Relax the conversations.status CHECK to also accept the CRM pipeline
  // statuses agents set from the admin detail page (new/working/qualified/
  // won/lost) alongside the engine lifecycle states (active/ended/escalated).
  // SQLite can't ALTER a CHECK, so rebuild the table when the old constraint is
  // present. Runs once per database, then no-ops.
  const convDdl = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='conversations'`).get() as { sql: string } | undefined;
  if (convDdl && convDdl.sql.includes(`CHECK (status IN ('active','ended','escalated'))`)) {
    db.exec(`
      PRAGMA foreign_keys=OFF;
      BEGIN;
      CREATE TABLE conversations_migrated (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL,
        user_id TEXT,
        started_at TEXT NOT NULL,
        ended_at TEXT,
        message_count INTEGER DEFAULT 0,
        status TEXT DEFAULT 'active' CHECK (status IN ('active','ended','escalated','new','working','qualified','won','lost')),
        session_state TEXT DEFAULT 'ai_managed' CHECK (session_state IN ('ai_managed','human_takeover','closed')),
        assigned_agent_id TEXT,
        takeover_at TEXT,
        last_takeover_at TEXT,
        updated_at TEXT,
        flagged INTEGER DEFAULT 0,
        archived INTEGER DEFAULT 0,
        tags TEXT DEFAULT '[]',
        notes TEXT DEFAULT '[]'
      );
      INSERT INTO conversations_migrated SELECT id, tenant_id, session_id, user_id, started_at, ended_at, message_count, status, session_state, assigned_agent_id, takeover_at, takeover_at, updated_at, flagged, archived, tags, notes FROM conversations;
      DROP TABLE conversations;
      ALTER TABLE conversations_migrated RENAME TO conversations;
      CREATE INDEX IF NOT EXISTS idx_conversations_tenant ON conversations(tenant_id);
      COMMIT;
      PRAGMA foreign_keys=ON;
    `);
  }

  // Shared-inbox / resolution columns (comp-d, additive, safe to
  // re-run; after the status-CHECK rebuild above so a rebuilt table
  // cannot drop them). priority = Crisp-style triage, snoozed_until
  // hides a chat from the waiting queue until it wakes, resolved_*
  // stamps who closed it (ai|human) for resolution analytics.
  try { db.exec(`ALTER TABLE conversations ADD COLUMN priority TEXT DEFAULT 'normal';`); } catch {}
  try { db.exec(`ALTER TABLE conversations ADD COLUMN snoozed_until TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE conversations ADD COLUMN resolved_at TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE conversations ADD COLUMN resolution TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE conversations ADD COLUMN resolved_by TEXT;`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_conversations_tenant_priority ON conversations(tenant_id, priority);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_conversations_tenant_resolved ON conversations(tenant_id, resolved_at);`); } catch {}

  // Inbox workflow rules (Intercom-style automation): tenant-scoped
  // condition -> action rules evaluated over open conversations.
  // conditions/actions are JSON-as-TEXT on both backends.
  db.exec(`
    CREATE TABLE IF NOT EXISTS inbox_workflow_rules (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      enabled INTEGER DEFAULT 1,
      conditions TEXT NOT NULL DEFAULT '{}',
      actions TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_inbox_workflows_tenant ON inbox_workflow_rules(tenant_id);
  `);

  // Paddle billing tables
  db.exec(`
    CREATE TABLE IF NOT EXISTS invoices (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      paddle_invoice_id TEXT UNIQUE NOT NULL,
      subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'pending',
      amount REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'USD',
      paid_at TEXT,
      due_at TEXT,
      period_start TEXT NOT NULL,
      period_end TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS payments (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      paddle_payment_id TEXT UNIQUE NOT NULL,
      invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      amount REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'USD',
      status TEXT NOT NULL DEFAULT 'pending',
      method TEXT,
      paid_at TEXT,
      created_at TEXT NOT NULL
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS billing_events (
      id TEXT PRIMARY KEY,
      tenant_id TEXT,
      paddle_event_id TEXT UNIQUE NOT NULL,
      event_type TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'received',
      payload TEXT NOT NULL DEFAULT '{}',
      processed_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  // Paddle columns (additive, safe to re-run)
  try { db.exec(`ALTER TABLE tenants ADD COLUMN paddle_customer_id TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE tenants ADD COLUMN subscription_period_end TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE subscriptions ADD COLUMN paddle_customer_id TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE subscriptions ADD COLUMN paddle_subscription_id TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE subscriptions ADD COLUMN paddle_price_id TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE subscriptions ADD COLUMN stripe_price_id TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE subscriptions ADD COLUMN paddle_product_id TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE subscriptions ADD COLUMN scheduled_change_action TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE subscriptions ADD COLUMN scheduled_change_at TEXT;`); } catch {}

  // Paddle customers — maps a Paddle customer (id + email) to a workspace so
  // webhook events can resolve the tenant even without custom_data.
  db.exec(`
    CREATE TABLE IF NOT EXISTS customers (
      customer_id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      name TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_customers_tenant ON customers(tenant_id);
  `);

  // Relax the subscriptions CHECK constraints: the modern Paddle catalog uses
  // plan ids 'pro'/'advanced', and Paddle reports 'paused' subscriptions.
  // SQLite can't ALTER a CHECK, so rebuild the table when the old constraint is
  // present (mirrors the conversations.status rebuild above).
  const subDdl = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='subscriptions'`).get() as { sql: string } | undefined;
  if (subDdl && subDdl.sql.includes(`CHECK (plan IN ('free','starter','professional','enterprise'))`)) {
    db.exec(`
      PRAGMA foreign_keys=OFF;
      BEGIN;
      CREATE TABLE subscriptions_migrated (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL UNIQUE REFERENCES tenants(id) ON DELETE CASCADE,
        plan TEXT NOT NULL DEFAULT 'free' CHECK (plan IN ('free','starter','professional','enterprise','pro','advanced')),
        status TEXT NOT NULL DEFAULT 'trialing' CHECK (status IN ('active','trialing','past_due','cancelled','expired','paused')),
        stripe_customer_id TEXT,
        stripe_subscription_id TEXT,
        stripe_price_id TEXT,
        paddle_customer_id TEXT,
        paddle_subscription_id TEXT,
        paddle_price_id TEXT,
        paddle_product_id TEXT,
        scheduled_change_action TEXT,
        scheduled_change_at TEXT,
        current_period_start TEXT NOT NULL,
        current_period_end TEXT NOT NULL,
        trial_start TEXT,
        trial_end TEXT,
        cancelled_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      INSERT INTO subscriptions_migrated SELECT id, tenant_id, plan, status, stripe_customer_id, stripe_subscription_id, stripe_price_id, paddle_customer_id, paddle_subscription_id, paddle_price_id, paddle_product_id, scheduled_change_action, scheduled_change_at, current_period_start, current_period_end, trial_start, trial_end, cancelled_at, created_at, updated_at FROM subscriptions;
      DROP TABLE subscriptions;
      ALTER TABLE subscriptions_migrated RENAME TO subscriptions;
      CREATE INDEX IF NOT EXISTS idx_subscriptions_tenant ON subscriptions(tenant_id);
      CREATE INDEX IF NOT EXISTS idx_subscriptions_stripe ON subscriptions(stripe_subscription_id);
      CREATE INDEX IF NOT EXISTS idx_subscriptions_paddle ON subscriptions(paddle_subscription_id);
      COMMIT;
      PRAGMA foreign_keys=ON;
    `);
  }

  // Same relaxation for tenants.plan / tenants.subscription_status: they
  // kept the legacy CHECKs, so writing the modern 'pro'/'advanced' ids or
  // the 'paused' status (valid on subscriptions, offered in the owner
  // panel) to the tenant row failed with a constraint error after the
  // subscription row had already updated — a 500 with split state.
  // Rebuild from the live DDL so any columns added by later ALTERs are
  // preserved verbatim.
  const tenantDdl = db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='tenants'`).get() as { sql: string } | undefined;
  if (tenantDdl && (tenantDdl.sql.includes(`CHECK (plan IN ('free','starter','professional','enterprise'))`)
    || tenantDdl.sql.includes(`CHECK (subscription_status IN ('active','trialing','past_due','cancelled','expired'))`))) {
    const columns = (db.prepare(`PRAGMA table_info(tenants)`).all() as { name: string }[])
      .map(c => `"${c.name}"`).join(', ');
    const indexes = (db.prepare(
      `SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name='tenants' AND sql IS NOT NULL`,
    ).all() as { sql: string }[]).map(r => r.sql);
    const migratedDdl = tenantDdl.sql
      .replace(/CREATE TABLE (?:IF NOT EXISTS )?tenants\b/i, 'CREATE TABLE tenants_migrated')
      .replace(
        `CHECK (plan IN ('free','starter','professional','enterprise'))`,
        `CHECK (plan IN ('free','starter','professional','enterprise','pro','advanced'))`,
      )
      .replace(
        `CHECK (subscription_status IN ('active','trialing','past_due','cancelled','expired'))`,
        `CHECK (subscription_status IN ('active','trialing','past_due','cancelled','expired','paused'))`,
      );
    db.exec(`
      PRAGMA foreign_keys=OFF;
      BEGIN;
      ${migratedDdl};
      INSERT INTO tenants_migrated (${columns}) SELECT ${columns} FROM tenants;
      DROP TABLE tenants;
      ALTER TABLE tenants_migrated RENAME TO tenants;
      ${indexes.map(sql => `${sql};`).join('\n      ')}
      COMMIT;
      PRAGMA foreign_keys=ON;
    `);
  }

  // Auth feature columns (additive, safe to re-run with try-catch)
  try { db.exec(`ALTER TABLE users ADD COLUMN verification_token TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE users ADD COLUMN verification_token_expiry TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE users ADD COLUMN reset_token TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE users ADD COLUMN reset_token_expiry TEXT;`); } catch {}
  // Google subject binding + access-JWT revocation (migration 019 on PG)
  try { db.exec(`ALTER TABLE users ADD COLUMN google_sub TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE users ADD COLUMN token_version INTEGER NOT NULL DEFAULT 0;`); } catch {}
  try { db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub ON users(google_sub) WHERE google_sub IS NOT NULL;`); } catch {}

  // Starter options column (additive, safe to re-run)
  try { db.exec(`ALTER TABLE widget_configs ADD COLUMN starter_options TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE widget_configs ADD COLUMN suggested_actions TEXT;`); } catch {}

  // Lead notification columns (additive, safe to re-run)
  try { db.exec(`ALTER TABLE widget_configs ADD COLUMN notification_email TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE widget_configs ADD COLUMN slack_webhook_url TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE widget_configs ADD COLUMN notify_threshold TEXT DEFAULT 'all';`); } catch {}

  // Branding column (additive, safe to re-run)
  try { db.exec(`ALTER TABLE widget_configs ADD COLUMN avatar_url TEXT;`); } catch {}

  // Theme detection columns (Part 1 — additive, safe to re-run)
  try { db.exec(`ALTER TABLE widget_configs ADD COLUMN detected_primary_color TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE widget_configs ADD COLUMN detected_header_bg TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE widget_configs ADD COLUMN custom_primary_color TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE widget_configs ADD COLUMN custom_header_bg TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE widget_configs ADD COLUMN auto_detect_theme INTEGER DEFAULT 1;`); } catch {}

  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_invoices_tenant ON invoices(tenant_id);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_payments_tenant ON payments(tenant_id);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_billing_events_paddle ON billing_events(paddle_event_id);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_subscriptions_paddle ON subscriptions(paddle_subscription_id);`); } catch {}

  // ─── Customer Activation ─────────────────────────────────────

  db.exec(`
    CREATE TABLE IF NOT EXISTS unanswered_questions (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      conversation_id TEXT NOT NULL,
      question TEXT NOT NULL,
      confidence REAL NOT NULL DEFAULT 0,
      retrieval_status TEXT DEFAULT 'unanswered' CHECK (retrieval_status IN ('unanswered','partial','retrieved')),
      escalation_status TEXT DEFAULT 'none' CHECK (escalation_status IN ('none','pending','escalated','resolved')),
      resolved_at TEXT,
      cluster_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS unanswered_question_clusters (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      topic TEXT NOT NULL,
      question_pattern TEXT NOT NULL,
      occurrence_count INTEGER DEFAULT 1,
      avg_confidence REAL DEFAULT 0,
      resolution_count INTEGER DEFAULT 0,
      last_occurrence_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS knowledge_suggestions (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      cluster_id TEXT REFERENCES unanswered_question_clusters(id) ON DELETE SET NULL,
      suggestion_type TEXT NOT NULL CHECK (suggestion_type IN ('add_document','update_faq','improve_answer','new_topic')),
      title TEXT NOT NULL,
      description TEXT,
      impact_score REAL DEFAULT 0,
      status TEXT DEFAULT 'active' CHECK (status IN ('active','applied','dismissed')),
      occurrence_count INTEGER DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS citation_analytics (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      document_id TEXT NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
      total_citations INTEGER DEFAULT 0,
      unique_conversations INTEGER DEFAULT 0,
      avg_confidence REAL DEFAULT 0,
      last_cited_at TEXT,
      created_at TEXT NOT NULL,
      UNIQUE(tenant_id, document_id)
    );

    CREATE TABLE IF NOT EXISTS conversation_insights (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      total_conversations INTEGER DEFAULT 0,
      total_messages INTEGER DEFAULT 0,
      ai_responses INTEGER DEFAULT 0,
      human_escalations INTEGER DEFAULT 0,
      containment_rate REAL DEFAULT 0,
      avg_confidence REAL DEFAULT 0,
      avg_conversation_length REAL DEFAULT 0,
      avg_sentiment REAL DEFAULT 0,
      top_intents TEXT DEFAULT '[]',
      created_at TEXT NOT NULL,
      UNIQUE(tenant_id, date)
    );

    CREATE INDEX IF NOT EXISTS idx_unanswered_tenant ON unanswered_questions(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_unanswered_created ON unanswered_questions(created_at);
    CREATE INDEX IF NOT EXISTS idx_unanswered_cluster ON unanswered_questions(cluster_id);
    CREATE INDEX IF NOT EXISTS idx_unanswered_clusters_tenant ON unanswered_question_clusters(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_kb_suggestions_tenant ON knowledge_suggestions(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_citation_document ON citation_analytics(document_id);
    CREATE INDEX IF NOT EXISTS idx_citation_tenant ON citation_analytics(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_insights_tenant_date ON conversation_insights(tenant_id, date);
  `);

  // ─── Enterprise Tables ─────────────────────────────────────

  db.exec(`
    CREATE TABLE IF NOT EXISTS team_members (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('owner','admin','support_agent','viewer')),
      invited_by TEXT NOT NULL,
      joined_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(tenant_id, user_id)
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS invitations (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('owner','admin','support_agent','viewer')),
      token TEXT UNIQUE NOT NULL,
      invited_by TEXT NOT NULL,
      invited_by_name TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','accepted','expired','cancelled')),
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS activity_history (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL,
      user_name TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      metadata TEXT DEFAULT '{}',
      created_at TEXT NOT NULL
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      user_id TEXT,
      user_name TEXT,
      event_type TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT,
      details TEXT NOT NULL DEFAULT '',
      ip_address TEXT,
      user_agent TEXT,
      created_at TEXT NOT NULL
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS webhooks (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      url TEXT NOT NULL,
      events TEXT NOT NULL DEFAULT '[]',
      signing_secret TEXT NOT NULL,
      is_active INTEGER DEFAULT 1,
      last_success_at TEXT,
      last_failure_at TEXT,
      consecutive_failures INTEGER DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id TEXT PRIMARY KEY,
      webhook_id TEXT NOT NULL REFERENCES webhooks(id) ON DELETE CASCADE,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      payload TEXT NOT NULL,
      status TEXT DEFAULT 'pending' CHECK (status IN ('pending','delivering','delivered','failed')),
      response_code INTEGER,
      response_body TEXT,
      attempt INTEGER DEFAULT 1,
      max_attempts INTEGER DEFAULT 3,
      next_retry_at TEXT,
      created_at TEXT NOT NULL,
      completed_at TEXT
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS uptime_history (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      date TEXT NOT NULL,
      uptime_percentage REAL NOT NULL DEFAULT 100,
      downtime_seconds INTEGER DEFAULT 0,
      created_at TEXT NOT NULL
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS security_status (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'secure' CHECK (status IN ('secure','ats_risk','needs_attention','critical')),
      last_scan_at TEXT NOT NULL,
      findings TEXT DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(tenant_id)
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS incidents (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('low','medium','high','critical')),
      status TEXT DEFAULT 'investigating' CHECK (status IN ('investigating','identified','monitoring','resolved')),
      resolved_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS compliance_documents (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      document_type TEXT NOT NULL,
      title TEXT NOT NULL,
      file_url TEXT NOT NULL,
      version TEXT NOT NULL,
      effective_date TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS dpa_documents (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      version TEXT NOT NULL,
      signed_at TEXT,
      expires_at TEXT,
      file_url TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS subprocessors (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      purpose TEXT NOT NULL,
      location TEXT NOT NULL,
      data_processed TEXT NOT NULL,
      status TEXT DEFAULT 'active' CHECK (status IN ('active','retired')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);

  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_team_members_tenant ON team_members(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_team_members_user ON team_members(user_id);
    CREATE INDEX IF NOT EXISTS idx_invitations_tenant ON invitations(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_invitations_token ON invitations(token);
    CREATE INDEX IF NOT EXISTS idx_invitations_email ON invitations(email);
    CREATE INDEX IF NOT EXISTS idx_activity_tenant ON activity_history(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_activity_created ON activity_history(created_at);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant ON audit_logs(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_event_type ON audit_logs(event_type);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at);
    CREATE INDEX IF NOT EXISTS idx_webhooks_tenant ON webhooks(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_webhook ON webhook_deliveries(webhook_id);
    CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_status ON webhook_deliveries(status);
    CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_next_retry ON webhook_deliveries(next_retry_at);
    CREATE INDEX IF NOT EXISTS idx_uptime_tenant_date ON uptime_history(tenant_id, date);
    CREATE INDEX IF NOT EXISTS idx_incidents_tenant ON incidents(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_compliance_docs_tenant ON compliance_documents(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_subprocessors_tenant ON subprocessors(tenant_id);
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS topic_response_templates (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      topic TEXT NOT NULL,
      depth INTEGER NOT NULL,
      answer TEXT NOT NULL,
      sources TEXT DEFAULT '[]',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(tenant_id, topic, depth)
    );
    CREATE INDEX IF NOT EXISTS idx_trt_tenant_topic ON topic_response_templates(tenant_id, topic);
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS handoff_requests (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL,
      visitor_email TEXT,
      conversation_summary TEXT,
      status TEXT DEFAULT 'pending' CHECK (status IN ('pending','resolved')),
      created_at TEXT NOT NULL,
      resolved_at TEXT,
      resolved_by TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_handoff_tenant ON handoff_requests(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_handoff_status ON handoff_requests(status);
    CREATE INDEX IF NOT EXISTS idx_handoff_session ON handoff_requests(session_id);
  `);

  db.exec(`
    CREATE TABLE IF NOT EXISTS leads (
      id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL,
      conversation_id TEXT,
      email TEXT,
      phone TEXT,
      name TEXT,
      company TEXT,
      qualification_status TEXT DEFAULT 'unqualified' CHECK (qualification_status IN ('unqualified','marketing_qualified','sales_qualified','disqualified')),
      lead_score INTEGER DEFAULT 0,
      buying_intent TEXT DEFAULT 'low' CHECK (buying_intent IN ('low','medium','high')),
      source TEXT DEFAULT 'chat' CHECK (source IN ('chat','form','api','whatsapp')),
      metadata TEXT DEFAULT '{}',
      notes TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_leads_tenant ON leads(tenant_id);
    CREATE INDEX IF NOT EXISTS idx_leads_session ON leads(session_id);
    CREATE INDEX IF NOT EXISTS idx_leads_email ON leads(email);
    CREATE INDEX IF NOT EXISTS idx_leads_qualification ON leads(qualification_status);
  `);

  // WhatsApp channel source — rebuild the table only when a legacy DB still
  // carries the old CHECK constraint that rejects 'whatsapp' (additive, safe).
  try {
    const leadDdl: string = (db.prepare(`SELECT sql FROM sqlite_master WHERE type='table' AND name='leads'`).get() as any)?.sql || '';
    if (leadDdl.includes('CHECK (source IN') && !leadDdl.includes('whatsapp')) {
      db.exec(`
        PRAGMA foreign_keys = OFF;
        ALTER TABLE leads RENAME TO leads_legacy;
        ${LEADS_TABLE_DDL};
        INSERT INTO leads SELECT * FROM leads_legacy;
        DROP TABLE leads_legacy;
        PRAGMA foreign_keys = ON;
      `);
    }
  } catch (err: any) {
    console.warn(`[db] leads source migration skipped: ${err?.message || err}`);
  }

  // Analytics query indexes (additive, safe to re-run)
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_conversations_tenant_started ON conversations(tenant_id, started_at);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_messages_tenant_created ON messages(tenant_id, created_at);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_leads_tenant_created_score ON leads(tenant_id, created_at, lead_score);`); } catch {}
  // Hot-path indexes (migration 021 mirror for the SQLite path, which
  // builds its schema here instead of running engine/migrations).
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_users_lower_email ON users(lower(email));`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_users_verification_token ON users(verification_token);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_users_reset_token ON users(reset_token);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_refresh_tokens_hash ON refresh_tokens(token_hash);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_conversations_tenant_session ON conversations(tenant_id, session_id);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_conversations_tenant_agent ON conversations(tenant_id, assigned_agent_id);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_messages_conversation_created ON messages(conversation_id, created_at);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_kb_chunks_tenant_created ON kb_chunks(tenant_id, created_at);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_kb_documents_kb ON kb_documents(knowledge_base_id);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_team_members_tenant_user ON team_members(tenant_id, user_id);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_subscriptions_stripe_customer ON subscriptions(stripe_customer_id);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_subscriptions_paddle_customer ON subscriptions(paddle_customer_id);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_leads_tenant_session ON leads(tenant_id, session_id);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_leads_tenant_email ON leads(tenant_id, email);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_unanswered_tenant_resolved_created ON unanswered_questions(tenant_id, resolved_at, created_at);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_handoff_tenant_status_created ON handoff_requests(tenant_id, status, created_at);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_status_retry ON webhook_deliveries(status, next_retry_at);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_analytics_tenant_occurred ON analytics_events(tenant_id, occurred_at);`); } catch {}

  // Lead notes column (additive, safe to re-run)
  try { db.exec(`ALTER TABLE leads ADD COLUMN notes TEXT;`); } catch {}

  // Session handoff columns (additive, safe to re-run)
  try { db.exec(`ALTER TABLE conversations ADD COLUMN session_state TEXT DEFAULT 'ai_managed' CHECK (session_state IN ('ai_managed','human_takeover','closed'));`); } catch {}
  try { db.exec(`ALTER TABLE conversations ADD COLUMN assigned_agent_id TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE conversations ADD COLUMN takeover_at TEXT;`); } catch {}
  // dash1253: last takeover kept after release for honest handoff
  // history; backfill from the current takeover where one is held.
  try { db.exec(`ALTER TABLE conversations ADD COLUMN last_takeover_at TEXT;`); } catch {}
  try { db.exec(`UPDATE conversations SET last_takeover_at = takeover_at WHERE last_takeover_at IS NULL AND takeover_at IS NOT NULL;`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_conversations_tenant_session_state ON conversations(tenant_id, session_state);`); } catch {}

  // Website scanner tables (additive, safe to re-run)
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS website_scans (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        root_url TEXT NOT NULL,
        status TEXT DEFAULT 'queued' CHECK (status IN ('queued','crawling','completed','failed','cancelled')),
        crawl_mode TEXT DEFAULT 'discover' CHECK (crawl_mode IN ('discover','update')),
        schedule TEXT DEFAULT 'manual' CHECK (schedule IN ('manual','daily','weekly')),
        max_depth INTEGER DEFAULT 3,
        page_limit INTEGER DEFAULT 50,
        pages_discovered INTEGER DEFAULT 0,
        pages_scanned INTEGER DEFAULT 0,
        pages_indexed INTEGER DEFAULT 0,
        pages_unchanged INTEGER DEFAULT 0,
        pages_added INTEGER DEFAULT 0,
        pages_updated INTEGER DEFAULT 0,
        pages_deleted INTEGER DEFAULT 0,
        brand_tone TEXT,
        primary_ctas TEXT DEFAULT '[]',
        confidence_score REAL,
        next_scan_at TEXT,
        last_error TEXT,
        started_at TEXT,
        completed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS scanned_pages (
        id TEXT PRIMARY KEY,
        scan_id TEXT NOT NULL REFERENCES website_scans(id) ON DELETE CASCADE,
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        url TEXT NOT NULL,
        title TEXT,
        content_hash TEXT,
        content TEXT,
        status TEXT DEFAULT 'unchanged' CHECK (status IN ('unchanged','added','updated','deleted')),
        crawled_at TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_website_scans_tenant ON website_scans(tenant_id);
      CREATE INDEX IF NOT EXISTS idx_website_scans_next_scan ON website_scans(next_scan_at);
      CREATE INDEX IF NOT EXISTS idx_scanned_pages_scan ON scanned_pages(scan_id);
      CREATE INDEX IF NOT EXISTS idx_scanned_pages_tenant ON scanned_pages(tenant_id);
      CREATE INDEX IF NOT EXISTS idx_scanned_pages_url ON scanned_pages(tenant_id, url);
    `);
  } catch (err: any) {
    console.warn(`[db] website scanner schema skipped: ${err?.message || err}`);
  }

  // Agency workspace columns (additive, safe to re-run)
  try { db.exec(`ALTER TABLE tenants ADD COLUMN parent_tenant_id TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE tenants ADD COLUMN custom_domain TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE tenants ADD COLUMN white_label_branding TEXT DEFAULT '{}';`); } catch {}
  try { db.exec(`ALTER TABLE tenants ADD COLUMN notification_email TEXT;`); } catch {}
  // Tenant currency (migration 026 on PG; slice A dec30). Nullable,
  // no default: unset tenants resolve from KB detection at answer
  // time, so this column alone changes nothing for existing rows.
  try { db.exec(`ALTER TABLE tenants ADD COLUMN currency TEXT;`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_tenants_parent_tenant ON tenants(parent_tenant_id);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_tenants_custom_domain ON tenants(custom_domain);`); } catch {}

  // tenant_api_keys extended columns (additive, safe to re-run)
  try { db.exec(`ALTER TABLE tenant_api_keys ADD COLUMN created_by TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE tenant_api_keys ADD COLUMN permissions TEXT DEFAULT '[]';`); } catch {}
  try { db.exec(`ALTER TABLE tenant_api_keys ADD COLUMN total_requests INTEGER DEFAULT 0;`); } catch {}
  try { db.exec(`ALTER TABLE tenant_api_keys ADD COLUMN updated_at TEXT;`); } catch {}
  // C6: Per-tenant cost instrumentation
  try { db.exec(`ALTER TABLE usage_records ADD COLUMN cost_usd REAL DEFAULT 0;`); } catch {}
  try { db.exec(`ALTER TABLE messages ADD COLUMN tokens_used INTEGER DEFAULT 0;`); } catch {}
  try { db.exec(`ALTER TABLE messages ADD COLUMN cost_usd REAL DEFAULT 0;`); } catch {}
  // S1: Idempotency — prevent duplicate messages from retries
  try { db.exec(`ALTER TABLE messages ADD COLUMN idempotency_key TEXT;`); } catch {}
  try { db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_idempotency ON messages(conversation_id, idempotency_key) WHERE idempotency_key IS NOT NULL;`); } catch {}

  // Signup event tracking
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS signup_events (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        email TEXT NOT NULL,
        name TEXT,
        company_name TEXT,
        website_url TEXT,
        plan TEXT DEFAULT 'free',
        created_at TEXT NOT NULL
      );
    `);
  } catch (err: any) {
    console.warn(`[db] signup_events table creation skipped: ${err?.message || err}`);
  }
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_signup_events_email ON signup_events(email);`); } catch {}
  try { db.exec(`CREATE INDEX IF NOT EXISTS idx_signup_events_created ON signup_events(created_at);`); } catch {}

  // Widget locale (migration 014 on PG; was missing here, so saving a
  // widget locale failed on the SQLite backend only).
  try { db.exec(`ALTER TABLE widget_configs ADD COLUMN locale TEXT;`); } catch {}
  try { db.exec(`ALTER TABLE widget_configs ADD COLUMN accent_color TEXT;`); } catch {}

  // Allowlist fail-closed flag + owner kill-switch (migration 024 on
  // PG). DEFAULT 0 keeps every legacy tenant on today's allow-all
  // behaviour; only tenants created after this change set the flag.
  try { db.exec(`ALTER TABLE widget_configs ADD COLUMN allowlist_required INTEGER NOT NULL DEFAULT 0;`); } catch {}
  try { db.exec(`ALTER TABLE widget_configs ADD COLUMN widget_paused INTEGER NOT NULL DEFAULT 0;`); } catch {}

  // KB indexing job queue (migration 011 on PG). There was no SQLite
  // ensure for this table at all, so KbJobQueue enqueue/poll and the
  // kb-status route failed on every local/SQLite deployment.
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS kb_jobs (
        id              TEXT PRIMARY KEY,
        tenant_id       TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        job_type        TEXT NOT NULL DEFAULT 'crawl',
        status          TEXT NOT NULL DEFAULT 'pending',
        website_url     TEXT,
        max_depth       INTEGER NOT NULL DEFAULT 2,
        max_pages       INTEGER NOT NULL DEFAULT 20,
        payload         TEXT DEFAULT '{}',
        result          TEXT,
        error_message   TEXT,
        retry_count     INTEGER NOT NULL DEFAULT 0,
        max_retries     INTEGER NOT NULL DEFAULT 3,
        next_retry_at   TEXT,
        started_at      TEXT,
        completed_at    TEXT,
        created_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
        updated_at      TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_kb_jobs_status ON kb_jobs(status);
      CREATE INDEX IF NOT EXISTS idx_kb_jobs_tenant ON kb_jobs(tenant_id);
      CREATE INDEX IF NOT EXISTS idx_kb_jobs_pending ON kb_jobs(status, next_retry_at);
      CREATE INDEX IF NOT EXISTS idx_kb_jobs_tenant_status_created ON kb_jobs(tenant_id, status, created_at);
      CREATE INDEX IF NOT EXISTS idx_kb_jobs_tenant_url_status ON kb_jobs(tenant_id, website_url, status);
    `);
  } catch (err: any) {
    console.warn(`[db] kb_jobs table creation skipped: ${err?.message || err}`);
  }

  // Owner power admin (migration 029 on PG): chat-limit override
  // column + announcements / per-tenant flag overrides / platform
  // owner audit. NULL override = plan limit, so existing rows keep
  // today's behaviour.
  try { db.exec(`ALTER TABLE subscriptions ADD COLUMN chat_limit_override INTEGER;`); } catch {}
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS owner_announcements (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        audience TEXT NOT NULL DEFAULT 'all',
        created_by TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_owner_announcements_created
        ON owner_announcements(created_at DESC);
      CREATE TABLE IF NOT EXISTS tenant_feature_flag_overrides (
        tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        flag_key TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 0,
        value TEXT,
        updated_by TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, flag_key)
      );
      CREATE TABLE IF NOT EXISTS owner_audit_logs (
        id TEXT PRIMARY KEY,
        actor_email TEXT,
        action TEXT NOT NULL,
        tenant_id TEXT,
        tenant_name TEXT,
        before_summary TEXT,
        after_summary TEXT,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_owner_audit_logs_created
        ON owner_audit_logs(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_owner_audit_logs_tenant
        ON owner_audit_logs(tenant_id);
    `);
  } catch (err: any) {
    console.warn(`[db] owner power admin tables creation skipped: ${err?.message || err}`);
  }
  // Typed-plan per-tenant mode value (migration 031 on PG): a
  // pre-031 SQLite table gains the nullable value column; existing
  // boolean-only rows keep value NULL = no mode override.
  try { db.exec(`ALTER TABLE tenant_feature_flag_overrides ADD COLUMN value TEXT;`); } catch {}
}
