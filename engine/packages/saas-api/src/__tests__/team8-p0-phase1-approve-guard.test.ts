/**
 * Team 8 — P0 Phase 1 approve/draft/dismiss state-transition guard.
 *
 * Audit finding (2026-12-21, wired-dark stack): approve was check-then-act
 * (read status='active', await kbWriter, then unconditional UPDATE), and
 * dismiss had no status guard at all. With the flag ON that meant:
 *  - double-click / two tabs approving together -> kbWriter twice
 *    (duplicate KB documents; the kbWriter dedupe is itself check-then-write)
 *  - dismiss during an in-flight approve -> KB written anyway, row flipped
 *    dismissed -> applied behind the owner's back
 *  - dismiss after approve -> applied history rewritten to 'dismissed',
 *    gap re-draftable under a NEW suggestionId (dedupe cannot catch it)
 *  - concurrent drafts -> two active suggestions for one cluster
 * The fix is an atomic claim (UPDATE ... AND status='active', affected-row
 * check) before kbWriter, revert-to-active if kbWriter throws, a guarded
 * dismiss, and draft loser-cleanup. No migration, flag stays OFF.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import { createDatabase, AsyncSqliteDatabase } from '@conversation-engine/saas-core';
import {
  recordTurnQuality,
  recordTurnQualityAsync,
  rankedKnowledgeGaps,
  rankedKnowledgeGapsAsync,
  draftKbSuggestion,
  draftKbSuggestionAsync,
  approveKbSuggestion,
  approveKbSuggestionAsync,
  dismissKbSuggestion,
  dismissKbSuggestionAsync,
} from '../services/knowledge-quality/knowledge-quality-store';
import { createKnowledgeQualityRoutesAsync } from '../services/knowledge-quality/routes';

const TENANT_A = 'tenant-a';
const TENANT_B = 'tenant-b';
let db: any;
let asyncDb: any;

function seedTenant(id: string) {
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(`user-${id}`, `${id}@example.com`, 'x', id, now, now);
  db.prepare(
    'INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, id, id, `user-${id}`, now, now);
}

const gapInput = {
  tenantId: TENANT_A,
  conversationId: 'conv-guard',
  question: 'How long does shipping to Sydney take?',
  responseText: "I don't have that in the details listed here, but I can help with our products.",
  businessType: 'ecommerce',
};

function statusOf(suggestionId: string): string {
  return db.prepare('SELECT status FROM knowledge_suggestions WHERE id = ?').get(suggestionId).status;
}

async function seedDraftAsync() {
  await recordTurnQualityAsync(asyncDb, gapInput);
  const [gap] = await rankedKnowledgeGapsAsync(asyncDb, TENANT_A);
  return draftKbSuggestionAsync(asyncDb, TENANT_A, gap.clusterId);
}

beforeEach(() => {
  db = createDatabase(':memory:');
  seedTenant(TENANT_A);
  seedTenant(TENANT_B);
  asyncDb = new AsyncSqliteDatabase(db);
});

describe('approve guard — atomic claim (async production path)', () => {
  it('concurrent double-approve writes the KB exactly once', async () => {
    const draft = await seedDraftAsync();
    const writes: any[] = [];
    const kbWriter = async (e: any) => {
      writes.push(e);
      await new Promise((r) => setTimeout(r, 20));
    };
    const attempt = () =>
      approveKbSuggestionAsync(asyncDb, {
        tenantId: TENANT_A,
        suggestionId: draft.suggestionId,
        ownerAnswer: 'Ships in 3 days.',
        kbWriter,
      });
    const results = await Promise.allSettled([attempt(), attempt()]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    expect(rejected).toHaveLength(1);
    expect(String(rejected[0].reason?.message)).toMatch(/not active/);
    expect(writes).toHaveLength(1);
    expect(statusOf(draft.suggestionId)).toBe('applied');
    const resolved = db
      .prepare('SELECT COUNT(*) AS c FROM unanswered_questions WHERE resolved_at IS NOT NULL')
      .get().c;
    expect(resolved).toBe(1);
  });

  it('dismiss during an in-flight approve is refused, KB write completes once', async () => {
    const draft = await seedDraftAsync();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const writes: any[] = [];
    const approving = approveKbSuggestionAsync(asyncDb, {
      tenantId: TENANT_A,
      suggestionId: draft.suggestionId,
      ownerAnswer: 'Ships in 3 days.',
      kbWriter: async (e: any) => {
        writes.push(e);
        await gate;
      },
    });
    // Let approve reach kbWriter, then try to dismiss underneath it.
    await new Promise((r) => setTimeout(r, 10));
    await expect(
      dismissKbSuggestionAsync(asyncDb, TENANT_A, draft.suggestionId),
    ).rejects.toThrow(/not active/);
    release();
    await approving;
    expect(writes).toHaveLength(1);
    expect(statusOf(draft.suggestionId)).toBe('applied');
  });

  it('dismiss after approve / re-dismiss refused; approve after dismiss writes nothing', async () => {
    const draft = await seedDraftAsync();
    const writes: any[] = [];
    const kbWriter = (e: any) => writes.push(e);
    await approveKbSuggestionAsync(asyncDb, {
      tenantId: TENANT_A,
      suggestionId: draft.suggestionId,
      ownerAnswer: 'Ships in 3 days.',
      kbWriter,
    });
    await expect(
      dismissKbSuggestionAsync(asyncDb, TENANT_A, draft.suggestionId),
    ).rejects.toThrow(/not active/);
    expect(statusOf(draft.suggestionId)).toBe('applied');

    // Fresh gap -> draft -> dismiss -> approve must not write; re-dismiss refused.
    await recordTurnQualityAsync(asyncDb, { ...gapInput, conversationId: 'conv-guard-2' });
    const [gap2] = await rankedKnowledgeGapsAsync(asyncDb, TENANT_A);
    const draft2 = await draftKbSuggestionAsync(asyncDb, TENANT_A, gap2.clusterId);
    await dismissKbSuggestionAsync(asyncDb, TENANT_A, draft2.suggestionId);
    await expect(
      dismissKbSuggestionAsync(asyncDb, TENANT_A, draft2.suggestionId),
    ).rejects.toThrow(/not active/);
    await expect(
      approveKbSuggestionAsync(asyncDb, {
        tenantId: TENANT_A,
        suggestionId: draft2.suggestionId,
        ownerAnswer: 'Ships in 3 days.',
        kbWriter,
      }),
    ).rejects.toThrow(/not active/);
    expect(writes).toHaveLength(1);
    expect(statusOf(draft2.suggestionId)).toBe('dismissed');
  });

  it('kbWriter failure reverts the claim to active; retry succeeds', async () => {
    const draft = await seedDraftAsync();
    await expect(
      approveKbSuggestionAsync(asyncDb, {
        tenantId: TENANT_A,
        suggestionId: draft.suggestionId,
        ownerAnswer: 'Ships in 3 days.',
        kbWriter: () => {
          throw new Error('plan limit');
        },
      }),
    ).rejects.toThrow(/plan limit/);
    expect(statusOf(draft.suggestionId)).toBe('active');
    const writes: any[] = [];
    const res = await approveKbSuggestionAsync(asyncDb, {
      tenantId: TENANT_A,
      suggestionId: draft.suggestionId,
      ownerAnswer: 'Ships in 3 days.',
      kbWriter: (e: any) => writes.push(e),
    });
    expect(writes).toHaveLength(1);
    expect(res.resolvedQuestions).toBe(1);
    expect(statusOf(draft.suggestionId)).toBe('applied');
  });

  it('cross-tenant approve/dismiss still not-found and leaves the row untouched', async () => {
    const draft = await seedDraftAsync();
    const writes: any[] = [];
    await expect(
      approveKbSuggestionAsync(asyncDb, {
        tenantId: TENANT_B,
        suggestionId: draft.suggestionId,
        ownerAnswer: 'Ships in 3 days.',
        kbWriter: (e: any) => writes.push(e),
      }),
    ).rejects.toThrow(/not found/);
    await expect(
      dismissKbSuggestionAsync(asyncDb, TENANT_B, draft.suggestionId),
    ).rejects.toThrow(/not found/);
    expect(writes).toHaveLength(0);
    expect(statusOf(draft.suggestionId)).toBe('active');
  });

  it('concurrent drafts converge on one active suggestion', async () => {
    await recordTurnQualityAsync(asyncDb, gapInput);
    const [gap] = await rankedKnowledgeGapsAsync(asyncDb, TENANT_A);
    const [d1, d2] = await Promise.all([
      draftKbSuggestionAsync(asyncDb, TENANT_A, gap.clusterId),
      draftKbSuggestionAsync(asyncDb, TENANT_A, gap.clusterId),
    ]);
    expect(d1.suggestionId).toBe(d2.suggestionId);
    const active = db
      .prepare(
        "SELECT COUNT(*) AS c FROM knowledge_suggestions WHERE tenant_id = ? AND cluster_id = ? AND status = 'active'",
      )
      .get(TENANT_A, gap.clusterId).c;
    expect(active).toBe(1);
  });
});

describe('approve guard — sync mirror', () => {
  it('concurrent double-approve writes once; dismiss after approve refused', async () => {
    recordTurnQuality(db, gapInput);
    const [gap] = rankedKnowledgeGaps(db, TENANT_A);
    const draft = draftKbSuggestion(db, TENANT_A, gap.clusterId);
    const writes: any[] = [];
    const kbWriter = async (e: any) => {
      writes.push(e);
      await new Promise((r) => setTimeout(r, 20));
    };
    const attempt = () =>
      approveKbSuggestion(db, {
        tenantId: TENANT_A,
        suggestionId: draft.suggestionId,
        ownerAnswer: 'Ships in 3 days.',
        kbWriter,
      });
    const results = await Promise.allSettled([attempt(), attempt()]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(writes).toHaveLength(1);
    expect(() => dismissKbSuggestion(db, TENANT_A, draft.suggestionId)).toThrow(/not active/);
    expect(statusOf(draft.suggestionId)).toBe('applied');
  });
});

describe('approve guard — routes map not-active to 409', () => {
  it('second approve and dismiss-after-approve return 409, KB written once', async () => {
    const draft = await seedDraftAsync();
    const writes: any[] = [];
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => {
      req.tenantId = TENANT_A;
      next();
    });
    app.use(
      '/api/knowledge-quality',
      createKnowledgeQualityRoutesAsync(asyncDb, {
        kbWriter: (e: any) => writes.push(e),
        ownerGate: (_req: any, _res: any, next: any) => next(),
      }),
    );
    const server = app.listen(0);
    try {
      const port = (server.address() as any).port;
      const post = (path: string, body?: any) =>
        fetch(`http://127.0.0.1:${port}${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      const first = await post(`/api/knowledge-quality/suggestions/${draft.suggestionId}/approve`, {
        answer: 'Ships in 3 days.',
      });
      expect(first.status).toBe(200);
      const second = await post(`/api/knowledge-quality/suggestions/${draft.suggestionId}/approve`, {
        answer: 'Ships in 3 days.',
      });
      expect(second.status).toBe(409);
      const dismiss = await post(`/api/knowledge-quality/suggestions/${draft.suggestionId}/dismiss`);
      expect(dismiss.status).toBe(409);
      expect(writes).toHaveLength(1);
    } finally {
      server.close();
    }
  });
});

describe('approve guard — legacy /api/admin suggestion transitions (same class)', () => {
  it('legacy dismiss/apply cannot flip a non-active suggestion', async () => {
    const { KnowledgeSuggestionRepository } = await import('@conversation-engine/saas-core');
    const { createActivationRoutes } = await import('../routes/admin-activation');
    const draft = await seedDraftAsync();
    await approveKbSuggestionAsync(asyncDb, {
      tenantId: TENANT_A,
      suggestionId: draft.suggestionId,
      ownerAnswer: 'Ships in 3 days.',
      kbWriter: () => {},
    });
    expect(statusOf(draft.suggestionId)).toBe('applied');

    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => {
      req.tenantId = TENANT_A;
      req.user = { sub: `user-${TENANT_A}`, role: 'owner', tenantId: TENANT_A };
      next();
    });
    const stub: any = {};
    app.use(
      '/api/admin',
      createActivationRoutes(
        stub, stub, new KnowledgeSuggestionRepository(db), stub, stub,
        { roleForUser: () => 'owner' } as any, stub, stub, stub, stub,
      ),
    );
    const server = app.listen(0);
    try {
      const port = (server.address() as any).port;
      const put = (path: string) => fetch(`http://127.0.0.1:${port}${path}`, { method: 'PUT' });
      // Applied suggestion: legacy dismiss must not rewrite history.
      expect((await put(`/api/admin/knowledge/suggestions/${draft.suggestionId}/dismiss`)).status).toBe(409);
      expect(statusOf(draft.suggestionId)).toBe('applied');
      // Re-apply is likewise refused.
      expect((await put(`/api/admin/knowledge/suggestions/${draft.suggestionId}/apply`)).status).toBe(409);
      expect(statusOf(draft.suggestionId)).toBe('applied');
    } finally {
      server.close();
    }
  });
});
