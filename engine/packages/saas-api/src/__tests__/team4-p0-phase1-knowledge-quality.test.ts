/**
 * Team 4 — P0 Phase 1: Knowledge gaps + Quality score.
 * Covers: decline capture (the old path only captured LLM fallback),
 * unavailable != gap, honest out-of-scope decline is correct, per-vertical
 * topics, wrong-price/leak flags, ranked aggregation, owner-approval-only
 * KB writes, and tenant isolation on every read/write path.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import { createDatabase } from '@conversation-engine/saas-core';
import { classifyTurn } from '../services/knowledge-quality/turn-signals';
import {
  recordTurnQuality,
  rankedKnowledgeGaps,
  conversationQuality,
  qualitySummary,
  draftKbSuggestion,
  approveKbSuggestion,
  dismissKbSuggestion,
} from '../services/knowledge-quality/knowledge-quality-store';
import { createKnowledgeQualityRoutes } from '../services/knowledge-quality/routes';

const DECLINE_EN = "I don't have that in the details listed here, but I can help with our products.";
const DECLINE_RU = 'Ye tafseel mere paas yahan listed nahi hai.';

let db: any;
const TENANT_A = 'tenant-a';
const TENANT_B = 'tenant-b';

function seedTenant(id: string) {
  const now = new Date().toISOString();
  db.prepare(
    'INSERT INTO users (id, email, password_hash, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(`user-${id}`, `${id}@example.com`, 'x', id, now, now);
  db.prepare(
    'INSERT INTO tenants (id, name, slug, owner_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(id, id, id, `user-${id}`, now, now);
}

beforeEach(() => {
  db = createDatabase(':memory:');
  seedTenant(TENANT_A);
  seedTenant(TENANT_B);
});

describe('classifyTurn — quality flags', () => {
  it('decline on in-scope ecommerce question is a flag + gap', () => {
    const s = classifyTurn({
      question: 'How long does shipping to Sydney take?',
      responseText: DECLINE_EN,
      businessType: 'ecommerce',
    });
    expect(s.flags.decline).toBe(true);
    expect(s.flags.declineInScope).toBe(true);
    expect(s.isKnowledgeGap).toBe(true);
    expect(s.gapReason).toBe('decline_in_scope');
    expect(s.topic).toBe('shipping');
    expect(s.score).toBe(75);
  });

  it('Roman Urdu decline is captured too', () => {
    const s = classifyTurn({
      question: 'Delivery kitne din mein hogi?',
      responseText: DECLINE_RU,
      businessType: 'ecommerce',
    });
    expect(s.flags.decline).toBe(true);
    expect(s.isKnowledgeGap).toBe(true);
  });

  it('honest out-of-scope decline scores 100 and is not a gap', () => {
    const s = classifyTurn({
      question: 'What is the weather tomorrow?',
      responseText: DECLINE_EN,
      businessType: 'ecommerce',
    });
    expect(s.flags.declineInScope).toBe(false);
    expect(s.isKnowledgeGap).toBe(false);
    expect(s.score).toBe(100);
  });

  it('unavailable/fallback is a quality flag but NEVER a knowledge gap', () => {
    const s = classifyTurn({
      question: 'How long does shipping take?',
      responseText: 'Sorry, the service is temporarily unavailable. Please try again shortly.',
      isFallback: true,
      businessType: 'ecommerce',
    });
    expect(s.flags.unavailable).toBe(true);
    expect(s.isKnowledgeGap).toBe(false);
    expect(s.score).toBe(60);
  });

  it('per-vertical: insurance is a clinic gap, not an ecommerce topic', () => {
    const clinic = classifyTurn({
      question: 'Do you accept insurance?',
      responseText: DECLINE_EN,
      businessType: 'dental clinic',
    });
    expect(clinic.topic).toBe('insurance');
    expect(clinic.flags.declineInScope).toBe(true);

    const store = classifyTurn({
      question: 'Do you accept insurance?',
      responseText: DECLINE_EN,
      businessType: 'ecommerce',
    });
    expect(store.topic).not.toBe('insurance');
    expect(store.flags.declineInScope).toBe(false);
  });

  it('wrong price flagged only against a verified set; qty totals pass', () => {
    const wrong = classifyTurn({
      question: 'Price of the cooling vest?',
      responseText: 'The cooling vest is A$79.95 with free shipping.',
      businessType: 'ecommerce',
      verifiedPrices: [59.95, 99.95],
    });
    expect(wrong.flags.wrongPrice).toBe(true);
    expect(wrong.unverifiedPrices).toEqual([79.95]);
    expect(wrong.score).toBe(50);

    const total = classifyTurn({
      question: 'Price for 2 vests?',
      responseText: 'Two vests come to A$119.90 total.',
      businessType: 'ecommerce',
      verifiedPrices: [59.95],
    });
    expect(total.flags.wrongPrice).toBe(false);

    const noVerifiedSet = classifyTurn({
      question: 'Price?',
      responseText: 'It is A$79.95.',
      businessType: 'ecommerce',
    });
    expect(noVerifiedSet.flags.wrongPrice).toBe(false);
  });

  it('leak: foreign business name or system-prompt marker zeroes the score', () => {
    const s = classifyTurn({
      question: 'What do you sell?',
      responseText: 'Unlike OtherStore, we sell cooling vests.',
      businessType: 'ecommerce',
      foreignBusinessNames: ['OtherStore'],
    });
    expect(s.flags.leak).toBe(true);
    expect(s.score).toBe(0);
  });

  it('normal answered turn scores 100, no gap', () => {
    const s = classifyTurn({
      question: 'Price of the cooling vest?',
      responseText: 'The cooling vest is A$59.95 with free shipping Australia-wide.',
      businessType: 'ecommerce',
      verifiedPrices: [59.95],
    });
    expect(s.score).toBe(100);
    expect(s.isKnowledgeGap).toBe(false);
  });
});

describe('recordTurnQuality + ranked gaps', () => {
  it('declined questions land in the ranked list, most-asked first', () => {
    for (let i = 0; i < 3; i++) {
      recordTurnQuality(db, {
        tenantId: TENANT_A,
        conversationId: `conv-${i}`,
        question: 'How long does shipping take?',
        responseText: DECLINE_EN,
        businessType: 'ecommerce',
      });
    }
    recordTurnQuality(db, {
      tenantId: TENANT_A,
      conversationId: 'conv-9',
      question: 'What size should I get for a medium dog?',
      responseText: DECLINE_EN,
      businessType: 'ecommerce',
    });
    const gaps = rankedKnowledgeGaps(db, TENANT_A);
    expect(gaps.length).toBe(2);
    expect(gaps[0].topic).toBe('shipping');
    expect(gaps[0].openCount).toBe(3);
    expect(gaps[0].exampleQuestions[0]).toContain('shipping');
    expect(gaps[1].topic).toBe('sizing');
  });

  it('fallback turns do not pollute the gap list', () => {
    const r = recordTurnQuality(db, {
      tenantId: TENANT_A,
      conversationId: 'conv-fb',
      question: 'How long does shipping take?',
      responseText: 'Temporarily unavailable, please try again shortly.',
      isFallback: true,
      businessType: 'ecommerce',
    });
    expect(r.gapQuestionId).toBeNull();
    expect(rankedKnowledgeGaps(db, TENANT_A)).toEqual([]);
    // ...but the quality row exists with the unavailable flag.
    const q = conversationQuality(db, TENANT_A, 'conv-fb');
    expect(q?.flags.unavailable).toBe(1);
    expect(q?.score).toBe(60);
  });

  it('tenant isolation: gaps, quality and summary never cross tenants', () => {
    recordTurnQuality(db, {
      tenantId: TENANT_A,
      conversationId: 'conv-a',
      question: 'How long does shipping take?',
      responseText: DECLINE_EN,
      businessType: 'ecommerce',
    });
    recordTurnQuality(db, {
      tenantId: TENANT_B,
      conversationId: 'conv-b',
      question: 'Do you accept insurance?',
      responseText: DECLINE_EN,
      businessType: 'clinic',
    });
    const gapsA = rankedKnowledgeGaps(db, TENANT_A);
    const gapsB = rankedKnowledgeGaps(db, TENANT_B);
    expect(gapsA.map((g) => g.topic)).toEqual(['shipping']);
    expect(gapsB.map((g) => g.topic)).toEqual(['insurance']);
    expect(JSON.stringify(gapsA)).not.toContain('insurance');
    // Another tenant's conversation quality is invisible.
    expect(conversationQuality(db, TENANT_B, 'conv-a')).toBeNull();
    expect(qualitySummary(db, TENANT_B).turnCount).toBe(1);
    expect(qualitySummary(db, TENANT_A).flags.declineInScope).toBe(1);
  });

  it('weekly summary aggregates flags and worst conversations', () => {
    recordTurnQuality(db, {
      tenantId: TENANT_A,
      conversationId: 'good',
      question: 'Price?',
      responseText: 'The vest is A$59.95.',
      businessType: 'ecommerce',
      verifiedPrices: [59.95],
    });
    recordTurnQuality(db, {
      tenantId: TENANT_A,
      conversationId: 'bad',
      question: 'Price?',
      responseText: 'The vest is A$79.95.',
      businessType: 'ecommerce',
      verifiedPrices: [59.95],
    });
    const summary = qualitySummary(db, TENANT_A, { days: 7 });
    expect(summary.turnCount).toBe(2);
    expect(summary.flags.wrongPrice).toBe(1);
    expect(summary.worstConversations[0].conversationId).toBe('bad');
    expect(summary.worstConversations[0].score).toBe(50);
  });
});

describe('owner-approval-only KB writes', () => {
  function seedGap() {
    recordTurnQuality(db, {
      tenantId: TENANT_A,
      conversationId: 'conv-1',
      question: 'How long does shipping take?',
      responseText: DECLINE_EN,
      businessType: 'ecommerce',
    });
    return rankedKnowledgeGaps(db, TENANT_A)[0];
  }

  it('draft writes no KB; approve with owner answer writes exactly once and resolves the gap', async () => {
    const gap = seedGap();
    const writes: any[] = [];
    const kbWriter = (entry: any) => { writes.push(entry); };

    const draft = draftKbSuggestion(db, TENANT_A, gap.clusterId);
    expect(writes.length).toBe(0);
    expect(draft.exampleQuestions[0]).toContain('shipping');
    // Drafting again is idempotent while active.
    expect(draftKbSuggestion(db, TENANT_A, gap.clusterId).suggestionId).toBe(draft.suggestionId);
    expect(writes.length).toBe(0);

    const result = await approveKbSuggestion(db, {
      tenantId: TENANT_A,
      suggestionId: draft.suggestionId,
      ownerAnswer: 'Shipping takes 3-5 business days Australia-wide, free.',
      kbWriter,
    });
    expect(writes.length).toBe(1);
    expect(writes[0].tenantId).toBe(TENANT_A);
    expect(writes[0].answer).toContain('3-5 business days');
    expect(result.resolvedQuestions).toBe(1);
    expect(rankedKnowledgeGaps(db, TENANT_A)).toEqual([]);

    // Second approval of the same suggestion is rejected, no extra KB write.
    await expect(
      approveKbSuggestion(db, {
        tenantId: TENANT_A,
        suggestionId: draft.suggestionId,
        ownerAnswer: 'again',
        kbWriter,
      }),
    ).rejects.toThrow(/not active/);
    expect(writes.length).toBe(1);
  });

  it('approve without an owner answer throws and writes nothing', async () => {
    const gap = seedGap();
    const draft = draftKbSuggestion(db, TENANT_A, gap.clusterId);
    const writes: any[] = [];
    await expect(
      approveKbSuggestion(db, {
        tenantId: TENANT_A,
        suggestionId: draft.suggestionId,
        ownerAnswer: '  ',
        kbWriter: (e: any) => { writes.push(e); },
      }),
    ).rejects.toThrow(/owner answer is required/);
    expect(writes.length).toBe(0);
  });

  it('cross-tenant draft/approve/dismiss are rejected', async () => {
    const gap = seedGap();
    const draft = draftKbSuggestion(db, TENANT_A, gap.clusterId);
    const writes: any[] = [];
    expect(() => draftKbSuggestion(db, TENANT_B, gap.clusterId)).toThrow(/not found/);
    await expect(
      approveKbSuggestion(db, {
        tenantId: TENANT_B,
        suggestionId: draft.suggestionId,
        ownerAnswer: 'hijack attempt answer',
        kbWriter: (e: any) => { writes.push(e); },
      }),
    ).rejects.toThrow(/not found/);
    expect(() => dismissKbSuggestion(db, TENANT_B, draft.suggestionId)).toThrow(/not found/);
    expect(writes.length).toBe(0);
    // Tenant A's suggestion is untouched.
    const row = db.prepare('SELECT status FROM knowledge_suggestions WHERE id = ?').get(draft.suggestionId);
    expect(row.status).toBe('active');
  });
});

describe('routes (unwired factory)', () => {
  async function buildApp(tenantId: string, writes: any[]) {
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => {
      req.tenantId = tenantId;
      next();
    });
    app.use(
      '/api/knowledge-quality',
      createKnowledgeQualityRoutes(db, {
        kbWriter: (e: any) => { writes.push(e); },
        ownerGate: (_req: any, _res: any, next: any) => next(),
      }),
    );
    return app;
  }

  async function request(app: express.Express, method: string, path: string, body?: any) {
    return new Promise<{ status: number; body: any }>((resolve) => {
      const http = require('http');
      const server = app.listen(0, () => {
        const port = (server.address() as any).port;
        const r = http.request(
          { hostname: '127.0.0.1', port, path, method, headers: { 'Content-Type': 'application/json' } },
          (res: any) => {
            let data = '';
            res.on('data', (c: string) => (data += c));
            res.on('end', () => {
              server.close();
              resolve({ status: res.statusCode, body: data ? JSON.parse(data) : null });
            });
          },
        );
        if (body) r.write(JSON.stringify(body));
        r.end();
      });
    });
  }

  it('gaps -> draft -> approve flow; approve without answer is 400 and writes nothing', async () => {
    recordTurnQuality(db, {
      tenantId: TENANT_A,
      conversationId: 'conv-1',
      question: 'How long does shipping take?',
      responseText: DECLINE_EN,
      businessType: 'ecommerce',
    });
    const writes: any[] = [];
    const app = await buildApp(TENANT_A, writes);

    const gaps = await request(app, 'GET', '/api/knowledge-quality/gaps');
    expect(gaps.status).toBe(200);
    expect(gaps.body.gaps[0].topic).toBe('shipping');

    const draft = await request(
      app,
      'POST',
      `/api/knowledge-quality/gaps/${gaps.body.gaps[0].clusterId}/draft`,
    );
    expect(draft.status).toBe(201);
    expect(writes.length).toBe(0);

    const noAnswer = await request(
      app,
      'POST',
      `/api/knowledge-quality/suggestions/${draft.body.suggestionId}/approve`,
      {},
    );
    expect(noAnswer.status).toBe(400);
    expect(writes.length).toBe(0);

    const approved = await request(
      app,
      'POST',
      `/api/knowledge-quality/suggestions/${draft.body.suggestionId}/approve`,
      { answer: 'Shipping is free and takes 3-5 business days.' },
    );
    expect(approved.status).toBe(200);
    expect(writes.length).toBe(1);

    const summary = await request(app, 'GET', '/api/knowledge-quality/quality/summary?days=7');
    expect(summary.status).toBe(200);
    expect(summary.body.flags.declineInScope).toBe(1);
  });

  it("another tenant sees no gaps and cannot approve tenant A's suggestion via routes", async () => {
    recordTurnQuality(db, {
      tenantId: TENANT_A,
      conversationId: 'conv-1',
      question: 'How long does shipping take?',
      responseText: DECLINE_EN,
      businessType: 'ecommerce',
    });
    const gap = rankedKnowledgeGaps(db, TENANT_A)[0];
    const draft = draftKbSuggestion(db, TENANT_A, gap.clusterId);
    const writes: any[] = [];
    const appB = await buildApp(TENANT_B, writes);
    const gapsB = await request(appB, 'GET', '/api/knowledge-quality/gaps');
    expect(gapsB.body.gaps).toEqual([]);
    const approve = await request(
      appB,
      'POST',
      `/api/knowledge-quality/suggestions/${draft.suggestionId}/approve`,
      { answer: 'hijack' },
    );
    expect(approve.status).toBe(404);
    expect(writes.length).toBe(0);
  });
});

describe('current brain decline wording (Brain26-35, ported 2026-12-21)', () => {
  it('RU listed-nahi + andaza refusal is an in-scope gap', () => {
    const r = classifyTurn({
      question: 'Warranty kitne saal ki hai?',
      responseText: 'Warranty ki tafseel yahan listed nahi hai, is liye main andaza nahi lagaunga. Team se confirm kar dein?',
      businessType: 'ecommerce',
    });
    expect(r.flags.decline).toBe(true);
    expect(r.isKnowledgeGap).toBe(true);
    expect(r.topic).toBe('returns');
  });

  it('EN not-listed + will-not-guess is a gap', () => {
    const r = classifyTurn({
      question: 'How long is the warranty?',
      responseText: 'The warranty period is not listed here, so I will not guess. The team can confirm.',
      businessType: 'ecommerce',
    });
    expect(r.flags.decline).toBe(true);
    expect(r.isKnowledgeGap).toBe(true);
  });

  it('partial helpful reply with bare listed-nahi is NOT a decline', () => {
    const r = classifyTurn({
      question: 'Free plan hai? Card lage ga?',
      responseText: 'Ji, Free plan $0/month listed hai, pay kiye bina shuru kar sakte hain. Card lagta hai ya nahi, ye shart yahan listed nahi hai — signup par confirm kar dein.',
      businessType: 'saas',
      verifiedPrices: [0, 29, 49, 99],
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.score).toBe(100);
  });

  it('unlisted size with listed alternatives is NOT a decline', () => {
    const r = classifyTurn({
      question: 'Vest XXXL size hai?',
      responseText: 'XXXL size yahan listed nahi hai — listed sizes ye hain: XS, S, M, L, XL. In mein se jo size theek rahe, us ki price main bata dunga.',
      businessType: 'ecommerce',
    });
    expect(r.flags.decline).toBe(false);
    expect(r.isKnowledgeGap).toBe(false);
  });

  it('competitor decline is correct, never a KB gap', () => {
    const r = classifyTurn({
      question: 'Competitor ki price kya hai, un se sasta hai?',
      responseText: 'Competitors ke naam ya un ki prices main nahi bata sakta — mere paas verified competitor information listed nahi hai, is liye main andaza nahi lagaunga.',
      businessType: 'ecommerce',
    });
    expect(r.isKnowledgeGap).toBe(false);
    expect(r.topic).toBe('out_of_scope');
    expect(r.score).toBe(100);
  });
});

describe('recordTurnQualityAsync — async-pool mirror (production wiring path)', () => {
  it('decline gap: quality row + per-vertical cluster + unanswered row, tenant-scoped', async () => {
    const { AsyncSqliteDatabase } = await import('@conversation-engine/saas-core');
    const { recordTurnQualityAsync } = await import('../services/knowledge-quality/knowledge-quality-store');
    const asyncDb = new AsyncSqliteDatabase(db);
    const r = await recordTurnQualityAsync(asyncDb, {
      tenantId: TENANT_A,
      conversationId: 'conv-async-1',
      question: 'How long does shipping to Sydney take?',
      responseText: 'Shipping time yahan listed nahi hai, is liye main andaza nahi lagaunga.',
      businessType: 'ecommerce',
    });
    expect(r.signals.isKnowledgeGap).toBe(true);
    expect(r.signals.topic).toBe('shipping');
    expect(r.gapQuestionId).toBeTruthy();
    const q = db.prepare('SELECT * FROM conversation_quality_turns WHERE id = ?').get(r.qualityTurnId);
    expect(q.tenant_id).toBe(TENANT_A);
    expect(q.flag_decline_in_scope).toBe(1);
    const gaps = rankedKnowledgeGaps(db, TENANT_A);
    expect(gaps[0].topic).toBe('shipping');
    expect(gaps[0].openCount).toBe(1);
    expect(rankedKnowledgeGaps(db, TENANT_B)).toEqual([]);
  });

  it('second gap same topic reuses cluster and increments occurrence_count', async () => {
    const { AsyncSqliteDatabase } = await import('@conversation-engine/saas-core');
    const { recordTurnQualityAsync } = await import('../services/knowledge-quality/knowledge-quality-store');
    const asyncDb = new AsyncSqliteDatabase(db);
    const input = {
      tenantId: TENANT_A,
      conversationId: 'conv-async-2',
      question: 'Delivery kitne din mein hogi?',
      responseText: 'Delivery time yahan listed nahi hai, is liye main andaza nahi lagaunga.',
      businessType: 'ecommerce',
    };
    await recordTurnQualityAsync(asyncDb, input);
    await recordTurnQualityAsync(asyncDb, { ...input, conversationId: 'conv-async-3' });
    const clusters = db.prepare('SELECT * FROM unanswered_question_clusters WHERE tenant_id = ?').all(TENANT_A);
    expect(clusters).toHaveLength(1);
    expect(clusters[0].occurrence_count).toBe(2);
    expect(rankedKnowledgeGaps(db, TENANT_A)[0].openCount).toBe(2);
  });

  it('unavailable turn: quality-flagged, never a gap, no cluster/question rows', async () => {
    const { AsyncSqliteDatabase } = await import('@conversation-engine/saas-core');
    const { recordTurnQualityAsync } = await import('../services/knowledge-quality/knowledge-quality-store');
    const asyncDb = new AsyncSqliteDatabase(db);
    const r = await recordTurnQualityAsync(asyncDb, {
      tenantId: TENANT_A,
      conversationId: 'conv-async-4',
      question: 'Price kya hai?',
      responseText: 'Our sales agent is temporarily unavailable. Please try again shortly.',
      businessType: 'ecommerce',
      isFallback: true,
    });
    expect(r.signals.flags.unavailable).toBe(true);
    expect(r.gapQuestionId).toBeNull();
    expect(db.prepare('SELECT COUNT(*) AS n FROM unanswered_questions').get().n).toBe(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM unanswered_question_clusters').get().n).toBe(0);
  });

  it('missing tenant/conversation rejected, nothing written', async () => {
    const { AsyncSqliteDatabase } = await import('@conversation-engine/saas-core');
    const { recordTurnQualityAsync } = await import('../services/knowledge-quality/knowledge-quality-store');
    const asyncDb = new AsyncSqliteDatabase(db);
    await expect(
      recordTurnQualityAsync(asyncDb, { tenantId: '', conversationId: 'c', question: 'q', responseText: 'r' } as any),
    ).rejects.toThrow(/tenantId/);
    await expect(
      recordTurnQualityAsync(asyncDb, { tenantId: TENANT_A, conversationId: '', question: 'q', responseText: 'r' } as any),
    ).rejects.toThrow(/conversationId/);
  });

  it('sync/async parity: same input, same signals and ranked gap', async () => {
    const { AsyncSqliteDatabase } = await import('@conversation-engine/saas-core');
    const { recordTurnQualityAsync } = await import('../services/knowledge-quality/knowledge-quality-store');
    const input = {
      conversationId: 'conv-parity',
      question: 'Refund policy kya hai?',
      responseText: 'Refund policy yahan listed nahi hai, is liye main andaza nahi lagaunga.',
      businessType: 'ecommerce',
    };
    const sync = recordTurnQuality(db, { ...input, tenantId: TENANT_A });
    const asyncDb = new AsyncSqliteDatabase(db);
    const asyncR = await recordTurnQualityAsync(asyncDb, { ...input, tenantId: TENANT_B });
    expect(asyncR.signals).toEqual(sync.signals);
    expect(rankedKnowledgeGaps(db, TENANT_A)[0].topic).toBe(rankedKnowledgeGaps(db, TENANT_B)[0].topic);
  });
});

describe('async read/approve mirrors + feature flag (wiring-ready, still unwired)', () => {
  async function asyncStore() {
    const { AsyncSqliteDatabase } = await import('@conversation-engine/saas-core');
    const store = await import('../services/knowledge-quality/knowledge-quality-store');
    return { asyncDb: new AsyncSqliteDatabase(db), store };
  }
  const gapInput = {
    tenantId: TENANT_A,
    conversationId: 'conv-async-read',
    question: 'How long does shipping to Sydney take?',
    responseText: 'Shipping time yahan listed nahi hai, is liye main andaza nahi lagaunga.',
    businessType: 'ecommerce',
  };

  it('flag default OFF; only explicit opt-in spellings enable', async () => {
    const { store } = await asyncStore();
    expect(store.knowledgeQualityEnabled({})).toBe(false);
    expect(store.knowledgeQualityEnabled({ BURFLOW_KNOWLEDGE_QUALITY: '0' })).toBe(false);
    expect(store.knowledgeQualityEnabled({ BURFLOW_KNOWLEDGE_QUALITY: 'off' })).toBe(false);
    expect(store.knowledgeQualityEnabled({ BURFLOW_KNOWLEDGE_QUALITY: 'garbage' })).toBe(false);
    expect(store.knowledgeQualityEnabled({ BURFLOW_KNOWLEDGE_QUALITY: '1' })).toBe(true);
    expect(store.knowledgeQualityEnabled({ BURFLOW_KNOWLEDGE_QUALITY: ' TRUE ' })).toBe(true);
  });

  it('ranked/conversation/summary async parity + tenant isolation (no leak)', async () => {
    const { asyncDb, store } = await asyncStore();
    await store.recordTurnQualityAsync(asyncDb, gapInput);
    const gaps = await store.rankedKnowledgeGapsAsync(asyncDb, TENANT_A);
    expect(gaps).toHaveLength(1);
    expect(gaps[0].topic).toBe('shipping');
    expect(gaps[0].exampleQuestions).toEqual(['How long does shipping to Sydney take?']);
    expect(await store.rankedKnowledgeGapsAsync(asyncDb, TENANT_B)).toEqual([]);
    const conv = await store.conversationQualityAsync(asyncDb, TENANT_A, 'conv-async-read');
    expect(conv?.turnCount).toBe(1);
    expect(conv?.knowledgeGapTurns).toBe(1);
    expect(await store.conversationQualityAsync(asyncDb, TENANT_B, 'conv-async-read')).toBeNull();
    const summary = await store.qualitySummaryAsync(asyncDb, TENANT_A);
    expect(summary.turnCount).toBe(1);
    expect(summary.worstConversations).toHaveLength(1);
    expect((await store.qualitySummaryAsync(asyncDb, TENANT_B)).turnCount).toBe(0);
  });

  it('draft -> approve async: KB written once only with owner answer; cross-tenant rejected', async () => {
    const { asyncDb, store } = await asyncStore();
    await store.recordTurnQualityAsync(asyncDb, gapInput);
    const [gap] = await store.rankedKnowledgeGapsAsync(asyncDb, TENANT_A);
    await expect(store.draftKbSuggestionAsync(asyncDb, TENANT_B, gap.clusterId)).rejects.toThrow(/not found/);
    const draft = await store.draftKbSuggestionAsync(asyncDb, TENANT_A, gap.clusterId);
    const writes: any[] = [];
    const kbWriter = (e: any) => { writes.push(e); };
    await expect(store.approveKbSuggestionAsync(asyncDb, {
      tenantId: TENANT_A, suggestionId: draft.suggestionId, ownerAnswer: '  ', kbWriter,
    })).rejects.toThrow(/owner answer/);
    await expect(store.approveKbSuggestionAsync(asyncDb, {
      tenantId: TENANT_B, suggestionId: draft.suggestionId, ownerAnswer: 'Ships in 3 days.', kbWriter,
    })).rejects.toThrow(/not found/);
    expect(writes).toHaveLength(0);
    const res = await store.approveKbSuggestionAsync(asyncDb, {
      tenantId: TENANT_A, suggestionId: draft.suggestionId, ownerAnswer: 'Ships in 3 days.', kbWriter,
    });
    expect(writes).toHaveLength(1);
    expect(writes[0].tenantId).toBe(TENANT_A);
    expect(res.resolvedQuestions).toBe(1);
    expect(await store.rankedKnowledgeGapsAsync(asyncDb, TENANT_A)).toEqual([]);
  });

  it('dismiss async tenant-scoped; async routes factory serves gaps only to its tenant', async () => {
    const { asyncDb, store } = await asyncStore();
    await store.recordTurnQualityAsync(asyncDb, gapInput);
    const [gap] = await store.rankedKnowledgeGapsAsync(asyncDb, TENANT_A);
    const draft = await store.draftKbSuggestionAsync(asyncDb, TENANT_A, gap.clusterId);
    await expect(store.dismissKbSuggestionAsync(asyncDb, TENANT_B, draft.suggestionId)).rejects.toThrow(/not found/);
    const { createKnowledgeQualityRoutesAsync } = await import('../services/knowledge-quality/routes');
    const app = express();
    app.use(express.json());
    app.use((req: any, _res: any, next: any) => { req.tenantId = req.headers['x-tenant']; next(); });
    app.use('/api/knowledge-quality', createKnowledgeQualityRoutesAsync(asyncDb, {
      kbWriter: () => {},
      ownerGate: (_req: any, _res: any, next: any) => next(),
    }));
    const server = app.listen(0);
    try {
      const port = (server.address() as any).port;
      const asA = await (await fetch(`http://127.0.0.1:${port}/api/knowledge-quality/gaps`, { headers: { 'x-tenant': TENANT_A } })).json();
      expect(asA.gaps).toHaveLength(1);
      const asB = await (await fetch(`http://127.0.0.1:${port}/api/knowledge-quality/gaps`, { headers: { 'x-tenant': TENANT_B } })).json();
      expect(asB.gaps).toEqual([]);
      const noTenant = await fetch(`http://127.0.0.1:${port}/api/knowledge-quality/gaps`);
      expect(noTenant.status).toBe(401);
    } finally {
      server.close();
    }
    await store.dismissKbSuggestionAsync(asyncDb, TENANT_A, draft.suggestionId);
  });
});
