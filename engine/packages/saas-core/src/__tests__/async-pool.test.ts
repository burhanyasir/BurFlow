import { describe, it, expect } from 'vitest';
import {
  AnalyticsRepository,
  AsyncSqliteDatabase,
  ConversationRepository,
  MessageRepository,
  PgPoolDatabase,
  TeamMemberRepository,
  TenantRepository,
  UnansweredQuestionRepository,
  UsageRepository,
  UserRepository,
  WebhookDeliveryRepository,
  WebhookRepository,
  WidgetConfigRepository,
  asyncDbPoolMax,
  createAsyncDatabase,
  createDatabase,
  isAsyncDbPoolEnabled,
} from '../index';
import type { PgPoolClientLike, PgPoolLike } from '../index';

/**
 * Stage-1 async pool seam. The pg side is tested against a fake pool
 * (no live Postgres in CI); the SQLite wrapper and repository parity run
 * against a real in-memory database. A live-Postgres concurrency check
 * remains a pre-merge gate on a real instance, per the migration plan.
 */

interface RecordedQuery {
  text: string;
  values?: unknown[];
  query_timeout?: number;
}

function makeFakePool(handler?: (q: RecordedQuery) => any) {
  const queries: RecordedQuery[] = [];
  const clientQueries: RecordedQuery[] = [];
  const releases: Array<Error | undefined> = [];
  let errorListener: ((err: Error) => void) | undefined;
  let endCalls = 0;

  const respond = (q: RecordedQuery) =>
    handler ? handler(q) : { rows: [], fields: [], rowCount: 0 };

  const client: PgPoolClientLike = {
    query: async (q) => {
      clientQueries.push(q);
      return respond(q);
    },
    release: (err) => {
      releases.push(err);
    },
  };

  const pool: PgPoolLike = {
    query: async (q) => {
      queries.push(q);
      return respond(q);
    },
    connect: async () => client,
    end: async () => {
      endCalls++;
    },
    on: (_event, listener) => {
      errorListener = listener;
    },
    totalCount: 3,
    idleCount: 2,
    waitingCount: 1,
  };

  return {
    pool,
    queries,
    clientQueries,
    releases,
    get errorListener() {
      return errorListener;
    },
    get endCalls() {
      return endCalls;
    },
  };
}

describe('PgPoolDatabase — bridge parity', () => {
  it('rewrites ? placeholders, binds bigint params as strings, normalises numerics and Dates', async () => {
    const fake = makeFakePool(() => ({
      rows: [{ id: 't1', total: '42', ratio: '1.5', created_at: new Date('2026-12-15T00:00:00.000Z') }],
      fields: [
        { name: 'id', dataTypeID: 25 },
        { name: 'total', dataTypeID: 20 },
        { name: 'ratio', dataTypeID: 1700 },
        { name: 'created_at', dataTypeID: 1184 },
      ],
      rowCount: 1,
    }));
    const db = new PgPoolDatabase('postgresql://unused', { poolFactory: () => fake.pool });

    const row = await db.get('SELECT * FROM tenants WHERE id = ? AND n > ?', ['t1', 7n]);

    expect(fake.queries[0].text).toBe('SELECT * FROM tenants WHERE id = $1 AND n > $2');
    expect(fake.queries[0].values).toEqual(['t1', '7']);
    expect(row).toEqual({
      id: 't1',
      total: 42,
      ratio: 1.5,
      created_at: '2026-12-15T00:00:00.000Z',
    });
    await db.close();
  });

  it('passes timeoutMs as query_timeout and applies the lat1432 default when omitted', async () => {
    const fake = makeFakePool();
    const db = new PgPoolDatabase('postgresql://unused', { poolFactory: () => fake.pool });
    await db.query('SELECT 1', [], { timeoutMs: 2000 });
    await db.query('SELECT 1');
    await db.query('SELECT 1', [], { timeoutMs: null });
    expect(fake.queries[0].query_timeout).toBe(2000);
    expect(fake.queries[1].query_timeout).toBe(5000);
    expect(fake.queries[2].query_timeout).toBeUndefined();
    await db.close();
  });

  it('run returns changes from rowCount; exec sends SQL unrewritten', async () => {
    const fake = makeFakePool(() => ({ rows: [], fields: [], rowCount: 3 }));
    const db = new PgPoolDatabase('postgresql://unused', { poolFactory: () => fake.pool });
    await expect(db.run('UPDATE t SET a = ? WHERE id = ?', [1, 'x'])).resolves.toEqual({ changes: 3 });
    await db.exec("CREATE TABLE t (note TEXT DEFAULT '?')");
    expect(fake.queries[1].text).toContain("DEFAULT '?'");
    await db.close();
  });

  it('attaches a pool error listener so an idle-client drop cannot crash the process', async () => {
    const errors: Error[] = [];
    const fake = makeFakePool();
    const db = new PgPoolDatabase('postgresql://unused', {
      poolFactory: () => fake.pool,
      onPoolError: (err) => errors.push(err),
    });
    expect(fake.errorListener).toBeTypeOf('function');
    fake.errorListener!(new Error('idle client dropped'));
    expect(errors.map((e) => e.message)).toEqual(['idle client dropped']);
    await db.close();
  });

  it('poolStats mirrors pool occupancy; close is idempotent and later queries reject', async () => {
    const fake = makeFakePool();
    const db = new PgPoolDatabase('postgresql://unused', { poolFactory: () => fake.pool });
    expect(db.poolStats()).toEqual({ total: 3, idle: 2, waiting: 1 });
    await db.close();
    await db.close();
    expect(fake.endCalls).toBe(1);
    await expect(db.query('SELECT 1')).rejects.toThrow(/closed/);
  });

  it('parallel queries truly interleave instead of serialising', async () => {
    const fake = makeFakePool(async () => {
      await new Promise((r) => setTimeout(r, 30));
      return { rows: [{ ok: 1 }], fields: [], rowCount: 1 };
    });
    const db = new PgPoolDatabase('postgresql://unused', { poolFactory: () => fake.pool });
    const start = Date.now();
    const results = await Promise.all(
      Array.from({ length: 20 }, () => db.query('SELECT 1')),
    );
    const elapsed = Date.now() - start;
    expect(results).toHaveLength(20);
    // Serial would take ~600ms; pooled async should finish in ~one delay.
    expect(elapsed).toBeLessThan(300);
    await db.close();
  });
});

describe('PgPoolDatabase — transactions pin one client', () => {
  it('BEGIN, SET LOCAL, statements, COMMIT all run on the pinned client', async () => {
    const fake = makeFakePool(() => ({ rows: [{ id: 'x' }], fields: [], rowCount: 1 }));
    const db = new PgPoolDatabase('postgresql://unused', { poolFactory: () => fake.pool });

    const out = await db.withTransaction(
      async (tx) => {
        await tx.run('UPDATE t SET a = ? WHERE id = ?', [1, 'x']);
        return tx.get('SELECT * FROM t WHERE id = ?', ['x']);
      },
      { statementTimeoutMs: 5000 },
    );

    expect(out).toEqual({ id: 'x' });
    expect(fake.clientQueries.map((q) => q.text)).toEqual([
      'BEGIN',
      'SET LOCAL statement_timeout = 5000',
      'UPDATE t SET a = $1 WHERE id = $2',
      'SELECT * FROM t WHERE id = $1',
      'COMMIT',
    ]);
    expect(fake.queries).toHaveLength(0); // nothing leaked to the pool
    expect(fake.releases).toEqual([undefined]);
    await db.close();
  });

  it('rolls back and rethrows on callback error, releasing the client cleanly', async () => {
    const fake = makeFakePool();
    const db = new PgPoolDatabase('postgresql://unused', { poolFactory: () => fake.pool });
    await expect(
      db.withTransaction(async () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(fake.clientQueries.map((q) => q.text)).toEqual(['BEGIN', 'ROLLBACK']);
    expect(fake.releases).toEqual([undefined]);
    await db.close();
  });

  it('destroys the client when rollback itself fails', async () => {
    const fake = makeFakePool((q) => {
      if (q.text === 'ROLLBACK') throw new Error('connection gone');
      return { rows: [], fields: [], rowCount: 0 };
    });
    const db = new PgPoolDatabase('postgresql://unused', { poolFactory: () => fake.pool });
    await expect(
      db.withTransaction(async () => {
        throw new Error('original');
      }),
    ).rejects.toThrow('original');
    expect(fake.releases).toHaveLength(1);
    expect(fake.releases[0]).toBeInstanceOf(Error);
    await db.close();
  });

  it('nested withTransaction rejects instead of silently joining', async () => {
    const fake = makeFakePool();
    const db = new PgPoolDatabase('postgresql://unused', { poolFactory: () => fake.pool });
    await expect(
      db.withTransaction(async (tx) => tx.withTransaction(async () => 1)),
    ).rejects.toThrow(/Nested/);
    expect(fake.clientQueries.map((q) => q.text)).toEqual(['BEGIN', 'ROLLBACK']);
    await db.close();
  });
});

describe('AsyncSqliteDatabase — real SQLite, serialised', () => {
  it('query/get/run/exec round-trip', async () => {
    const sync = createDatabase(':memory:');
    const db = new AsyncSqliteDatabase(sync);
    await db.exec('CREATE TABLE t (id TEXT PRIMARY KEY, n INTEGER)');
    await expect(db.run('INSERT INTO t (id, n) VALUES (?, ?)', ['a', 2])).resolves.toMatchObject({ changes: 1 });
    await expect(db.get('SELECT * FROM t WHERE id = ?', ['a'])).resolves.toEqual({ id: 'a', n: 2 });
    await expect(db.query('SELECT * FROM t')).resolves.toHaveLength(1);
    await expect(db.get('SELECT * FROM t WHERE id = ?', ['missing'])).resolves.toBeUndefined();
    await db.close();
    sync.close();
  });

  it('transaction commits, and rolls back on throw', async () => {
    const sync = createDatabase(':memory:');
    const db = new AsyncSqliteDatabase(sync);
    await db.exec('CREATE TABLE t (id TEXT PRIMARY KEY)');
    await db.withTransaction(async (tx) => {
      await tx.run('INSERT INTO t (id) VALUES (?)', ['kept']);
    });
    await expect(
      db.withTransaction(async (tx) => {
        await tx.run('INSERT INTO t (id) VALUES (?)', ['dropped']);
        throw new Error('nope');
      }),
    ).rejects.toThrow('nope');
    const rows = await db.query('SELECT id FROM t ORDER BY id');
    expect(rows.map((r: any) => r.id)).toEqual(['kept']);
    await db.close();
    sync.close();
  });

  it('outer operations cannot interleave inside an open transaction', async () => {
    const sync = createDatabase(':memory:');
    const db = new AsyncSqliteDatabase(sync);
    await db.exec('CREATE TABLE t (id TEXT PRIMARY KEY)');
    const order: string[] = [];
    const txPromise = db.withTransaction(async (tx) => {
      order.push('tx-start');
      await new Promise((r) => setTimeout(r, 30));
      await tx.run('INSERT INTO t (id) VALUES (?)', ['inside']);
      order.push('tx-end');
    });
    const outerPromise = db.run('INSERT INTO t (id) VALUES (?)', ['outside']).then(() => {
      order.push('outer');
    });
    await Promise.all([txPromise, outerPromise]);
    expect(order).toEqual(['tx-start', 'tx-end', 'outer']);
    await db.close();
    sync.close();
  });

  it('close leaves the shared sync database usable unless closeUnderlying is set', async () => {
    const sync = createDatabase(':memory:');
    const db = new AsyncSqliteDatabase(sync);
    await db.close();
    await expect(db.query('SELECT 1')).rejects.toThrow(/closed/);
    expect(sync.prepare('SELECT 1 AS one').get()).toEqual({ one: 1 });
    sync.close();
  });
});

describe('createAsyncDatabase — flag gate', () => {
  it('no DATABASE_URL and no flag returns null; explicit opt-out wins over DATABASE_URL', () => {
    const sync = createDatabase(':memory:');
    expect(createAsyncDatabase({ syncDb: sync, env: {} })).toBeNull();
    for (const v of ['0', 'false', 'no', 'off', ' OFF ']) {
      expect(
        createAsyncDatabase({
          syncDb: sync,
          databaseUrl: 'postgresql://unused',
          env: { BURFLOW_ASYNC_DB_POOL: v },
        }),
      ).toBeNull();
    }
    sync.close();
  });

  it('default ON when DATABASE_URL is present (opts or env), no flag needed', () => {
    const sync = createDatabase(':memory:');
    const fakeAsync = new AsyncSqliteDatabase(sync);
    const seen: string[] = [];
    const factory = (url: string) => {
      seen.push(url);
      return fakeAsync;
    };
    expect(
      createAsyncDatabase({ syncDb: sync, databaseUrl: 'postgresql://unused/db', env: {}, asyncFactory: factory }),
    ).toBe(fakeAsync);
    expect(
      createAsyncDatabase({ syncDb: sync, env: { DATABASE_URL: 'postgresql://unused/env-db' }, asyncFactory: factory }),
    ).toBe(fakeAsync);
    expect(seen).toEqual(['postgresql://unused/db', 'postgresql://unused/env-db']);
    sync.close();
  });

  it('flag variants and pool max clamping', () => {
    for (const v of ['1', 'true', 'TRUE', 'yes', 'on', ' 1 ']) {
      expect(isAsyncDbPoolEnabled({ BURFLOW_ASYNC_DB_POOL: v })).toBe(true);
    }
    for (const v of ['', '0', 'false', 'no', 'off', 'enabled']) {
      expect(isAsyncDbPoolEnabled({ BURFLOW_ASYNC_DB_POOL: v })).toBe(false);
    }
    // Unset flag + DATABASE_URL → on; opt-outs and junk stay off even then.
    expect(isAsyncDbPoolEnabled({ DATABASE_URL: 'postgresql://unused' })).toBe(true);
    expect(isAsyncDbPoolEnabled({ DATABASE_URL: '  ' })).toBe(false);
    for (const v of ['0', 'false', 'no', 'off', 'enabled']) {
      expect(
        isAsyncDbPoolEnabled({ BURFLOW_ASYNC_DB_POOL: v, DATABASE_URL: 'postgresql://unused' }),
      ).toBe(false);
    }
    expect(asyncDbPoolMax({})).toBe(5);
    expect(asyncDbPoolMax({ BURFLOW_ASYNC_DB_POOL_MAX: '3' })).toBe(3);
    expect(asyncDbPoolMax({ BURFLOW_ASYNC_DB_POOL_MAX: '99' })).toBe(10);
    expect(asyncDbPoolMax({ BURFLOW_ASYNC_DB_POOL_MAX: '0' })).toBe(1);
    expect(asyncDbPoolMax({ BURFLOW_ASYNC_DB_POOL_MAX: 'junk' })).toBe(5);
  });

  it('flag on without DATABASE_URL wraps the sync SQLite primary', async () => {
    const sync = createDatabase(':memory:');
    const db = createAsyncDatabase({ syncDb: sync, env: { BURFLOW_ASYNC_DB_POOL: '1' } });
    expect(db?.dialect).toBe('sqlite');
    await expect(db!.get('SELECT 1 AS one')).resolves.toEqual({ one: 1 });
    await db!.close();
    sync.close();
  });

  it('flag on with DATABASE_URL builds the pool with the clamped max; malformed URL throws', async () => {
    const sync = createDatabase(':memory:');
    let captured: { url: string; max: number } | undefined;
    const fakeAsync = new AsyncSqliteDatabase(sync);
    const db = createAsyncDatabase({
      syncDb: sync,
      databaseUrl: 'postgresql://unused/db',
      env: { BURFLOW_ASYNC_DB_POOL: '1', BURFLOW_ASYNC_DB_POOL_MAX: '50' },
      asyncFactory: (url, max) => {
        captured = { url, max };
        return fakeAsync;
      },
    });
    expect(db).toBe(fakeAsync);
    expect(captured).toEqual({ url: 'postgresql://unused/db', max: 10 });
    expect(() =>
      createAsyncDatabase({
        syncDb: sync,
        databaseUrl: 'not-a-url',
        env: { BURFLOW_ASYNC_DB_POOL: '1' },
      }),
    ).toThrow(/postgres/);
    sync.close();
  });
});

describe('repository async reads — parity with sync', () => {
  it('WidgetConfigRepository.getAsync and TenantRepository.findByIdOrSlugAsync match sync reads', async () => {
    const sync = createDatabase(':memory:');
    const users = new UserRepository(sync);
    const tenants = new TenantRepository(sync);
    const widgets = new WidgetConfigRepository(sync);
    const user = users.create({ email: 'owner@example.com', password: 'secret123', name: 'Owner' });
    const tenant = tenants.create({ name: 'Acme Pets', ownerId: user.id });
    widgets.upsert(tenant.id, { companyName: 'Acme Pets', greeting: 'Hello there' });

    const asyncDb = new AsyncSqliteDatabase(sync);
    await expect(widgets.getAsync(asyncDb, tenant.id)).resolves.toEqual(widgets.get(tenant.id));
    await expect(widgets.getAsync(asyncDb, 'missing')).resolves.toBeNull();
    await expect(tenants.findByIdOrSlugAsync(asyncDb, tenant.id)).resolves.toEqual(
      tenants.findById(tenant.id),
    );
    await expect(tenants.findByIdOrSlugAsync(asyncDb, tenant.slug)).resolves.toEqual(
      tenants.findBySlug(tenant.slug),
    );
    await expect(tenants.findByIdOrSlugAsync(asyncDb, 'missing')).resolves.toBeNull();
    // Latency-0832 lead-notify reads: exact-id tenant (never slug),
    // owner user, team members — async twins match sync reads.
    const teams = new TeamMemberRepository(sync);
    teams.add(tenant.id, user.id, 'owner@example.com', 'Owner', 'owner', user.id);
    await expect(tenants.findByIdAsync(asyncDb, tenant.id)).resolves.toEqual(tenants.findById(tenant.id));
    await expect(tenants.findByIdAsync(asyncDb, tenant.slug)).resolves.toBeNull();
    await expect(users.findByIdAsync(asyncDb, user.id)).resolves.toEqual(users.findById(user.id));
    await expect(users.findByIdAsync(asyncDb, 'missing')).resolves.toBeNull();
    await expect(teams.findByTenantAsync(asyncDb, tenant.id)).resolves.toEqual(teams.findByTenant(tenant.id));
    await expect(teams.findByTenantAsync(asyncDb, 'missing')).resolves.toEqual([]);
    // Latency-1032 webhook dispatch: list + delivery create async
    // twins match sync rows/order and stored schema defaults.
    const webhooks = new WebhookRepository(sync);
    const deliveries = new WebhookDeliveryRepository(sync);
    const hook = webhooks.create(tenant.id, 'https://example.com/hook', ['lead.captured'], 'secret');
    await expect(webhooks.listByTenantAsync(asyncDb, tenant.id)).resolves.toEqual(webhooks.listByTenant(tenant.id));
    await expect(webhooks.listByTenantAsync(asyncDb, 'missing')).resolves.toEqual([]);
    const delivery = await deliveries.createAsync(asyncDb, hook.id, tenant.id, 'lead.captured', '{"event":"lead.captured"}');
    expect(deliveries.findById(delivery.id)).toEqual(delivery);
    expect(delivery).toMatchObject({ webhookId: hook.id, tenantId: tenant.id, eventType: 'lead.captured', maxAttempts: 3 });
    await asyncDb.close();
    sync.close();
  });
});

describe('chat repository async writes — parity with sync', () => {
  it('conversation/message/usage/analytics/unanswered async methods match sync behaviour', async () => {
    const sync = createDatabase(':memory:');
    const users = new UserRepository(sync);
    const tenants = new TenantRepository(sync);
    const conversations = new ConversationRepository(sync);
    const messages = new MessageRepository(sync);
    const usage = new UsageRepository(sync);
    const analytics = new AnalyticsRepository(sync);
    const unanswered = new UnansweredQuestionRepository(sync);
    const user = users.create({ email: 'chat@example.com', password: 'secret123', name: 'Chat' });
    const tenant = tenants.create({ name: 'Chat Pets', ownerId: user.id });
    const asyncDb = new AsyncSqliteDatabase(sync);

    // Conversation: createAsync + findBySessionAsync + increment.
    const conv = await conversations.createAsync(asyncDb, tenant.id, 'sess-1');
    expect(conv).toMatchObject({ tenantId: tenant.id, sessionId: 'sess-1', messageCount: 0, status: 'active' });
    await expect(conversations.findBySessionAsync(asyncDb, tenant.id, 'sess-1')).resolves.toEqual(
      conversations.findBySession(tenant.id, 'sess-1'),
    );
    await expect(conversations.findBySessionAsync(asyncDb, tenant.id, 'missing')).resolves.toBeNull();
    await conversations.incrementMessageCountAsync(asyncDb, conv.id);
    await conversations.incrementMessageCountAsync(asyncDb, conv.id);
    expect(conversations.findById(conv.id)?.messageCount).toBe(2);

    // Messages: createAsync (visitor + operator) + listOperatorAfterAsync.
    const visitor = await messages.createAsync(asyncDb, {
      conversationId: conv.id, tenantId: tenant.id, role: 'user', content: 'price?', sequenceNumber: 1,
    });
    expect(messages.findById(visitor.id)?.content).toBe('price?');
    await messages.createAsync(asyncDb, {
      conversationId: conv.id, tenantId: tenant.id, role: 'assistant', content: 'operator here',
      sequenceNumber: 2, sender: 'agent', safetyFlags: ['ok'],
    });
    await messages.createAsync(asyncDb, {
      conversationId: conv.id, tenantId: tenant.id, role: 'assistant', content: 'bot here', sequenceNumber: 3, sender: 'bot',
    });
    const operator = await messages.listOperatorAfterAsync(asyncDb, tenant.id, 'sess-1', 0);
    expect(operator).toEqual(messages.listOperatorAfter(tenant.id, 'sess-1', 0));
    expect(operator.map((m) => m.content)).toEqual(['operator here']);
    await expect(messages.listOperatorAfterAsync(asyncDb, tenant.id, 'sess-1', 2)).resolves.toEqual([]);

    // Usage: getOrCreateAsync (create + existing), increments incl. create-on-miss.
    const created = await usage.getOrCreateAsync(asyncDb, tenant.id, '2026-12');
    expect(created).toEqual(usage.getOrCreate(tenant.id, '2026-12'));
    await usage.incrementMessagesAsync(asyncDb, tenant.id, '2026-12', 3);
    await usage.incrementUsageAsync(asyncDb, tenant.id, '2026-12', { messages: 1, tokens: 10, costUsd: 0.5 });
    expect(usage.getOrCreate(tenant.id, '2026-12')).toMatchObject({ messagesUsed: 4, tokensUsed: 10, costUsd: 0.5 });
    await usage.incrementMessagesAsync(asyncDb, tenant.id, '2027-01');
    await usage.incrementUsageAsync(asyncDb, tenant.id, '2027-02', { messages: 2, tokens: 5 });
    expect(usage.getOrCreate(tenant.id, '2027-01').messagesUsed).toBe(1);
    expect(usage.getOrCreate(tenant.id, '2027-02')).toMatchObject({ messagesUsed: 2, tokensUsed: 5 });

    // Analytics: recordAsync lands the same row shape sync query reads.
    await analytics.recordAsync(asyncDb, tenant.id, 'chat_turn', { ok: true });
    await analytics.recordAsync(asyncDb, tenant.id, 'chat_turn');
    const events = analytics.query(tenant.id, 'chat_turn');
    expect(events.total).toBe(2);
    expect(events.events.map((e) => e.properties)).toContainEqual({ ok: true });

    // Unanswered: captureAsync creates cluster, second capture reuses + counts it.
    const first = await unanswered.captureAsync(asyncDb, {
      tenantId: tenant.id, conversationId: conv.id, question: 'How long is shipping?', confidence: 0.2,
    });
    expect(first).toMatchObject({ question: 'How long is shipping?', retrievalStatus: 'unanswered', escalationStatus: 'none' });
    expect(first.clusterId).toBeTruthy();
    expect(unanswered.findById(first.id)).toEqual(first);
    const second = await unanswered.captureAsync(asyncDb, {
      tenantId: tenant.id, conversationId: conv.id, question: 'Do you deliver on weekends?', confidence: 0.4,
    });
    expect(second.clusterId).toBe(first.clusterId);
    const cluster = sync.prepare('SELECT * FROM unanswered_question_clusters WHERE id = ?').get(first.clusterId) as any;
    expect(cluster).toMatchObject({ topic: 'shipping', occurrence_count: 2 });
    expect(cluster.avg_confidence).toBeCloseTo(0.3);

    await asyncDb.close();
    sync.close();
  });
});
