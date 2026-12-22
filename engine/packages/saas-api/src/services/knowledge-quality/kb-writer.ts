/**
 * Team 8 — P0 Phase 1 kbWriter adapter (wired dark in index.ts behind
 * BURFLOW_KNOWLEDGE_QUALITY, default OFF — see wiring.ts).
 *
 * The store/routes take an injected kbWriter; until now no production
 * adapter existed, so wiring would have meant a stub (approve silently
 * broken behind the flag) or a brand-new KB write path. This adapter is
 * neither: it writes through the EXISTING pipeline objects index.ts
 * already constructs — KnowledgeBaseRepository / KbDocumentRepository /
 * KbChunkRepository (the same repos the website scanner and the
 * knowledge-base routes use), chunkText from saas-core, and
 * checkPlanLimit for the advertised per-plan caps.
 *
 * Decisions (each mirrors an existing precedent, none invents a path):
 *  - Which KB? The tenant's OLDEST knowledge base — the same rule
 *    knowledge-indexing's ensureKnowledgeBase uses for crawled pages, so
 *    owner answers land beside the knowledge the agent already reads
 *    instead of fragmenting into a new base per approval. Only a tenant
 *    with zero KBs gets one created ("Owner answers"), and only after
 *    the knowledgeBases plan check passes.
 *  - Plan limits are checked BEFORE any write (documents, and
 *    knowledgeBases when a base must be created), so a refused approval
 *    leaves no half-created KB/document behind. Refusal throws
 *    KbWriterPlanLimitError (code PLAN_LIMIT_EXCEEDED) for the routes to
 *    map to 402, matching refuseIfOverPlanLimit's shape.
 *  - The document is sourceType 'faq' (a VALID_DOC_SOURCE_TYPES member),
 *    chunked at the scanner's 1200/100, embedded in batches of 64 when a
 *    provider is injected; an embedding failure degrades to keyword
 *    ranking and never loses the owner's answer (scanner precedent).
 *  - Retry idempotency: chunk metadata carries the suggestionId, and a
 *    repeat call for the same suggestion (e.g. approve succeeded here
 *    but marking the suggestion applied failed, so the owner retries)
 *    writes no duplicate document/chunks. The knowledge-changed callback
 *    still runs on the retry so a failed cache clear is retried too.
 *  - Failure atomicity: if chunk insert / publish fails after the
 *    document row exists, its chunks are removed and the document is
 *    marked 'failed' — never left 'published' with partial content —
 *    and the error rethrows so the suggestion stays active for retry.
 *
 * Wiring (index.ts, only constructed when flag ON + async pool):
 *   const kbWriter = createKbWriter({ db, kbRepo, docRepo,
 *     chunkRepo: kbChunkRepo, subRepo,
 *     embedTexts: embeddingProviderFromEnv(),
 *     onKnowledgeChanged: clearTenantKnowledgeCache });
 * Migrate-first + sell-ready gates still apply before flag ON.
 */
import {
  KnowledgeBaseRepository,
  KbDocumentRepository,
  KbChunkRepository,
  SubscriptionRepository,
  chunkText,
  CLUSTER_TOPIC_MAX,
  SUGGESTION_TITLE_MAX,
} from '@conversation-engine/saas-core';
import { checkPlanLimit } from '../../utils/plan-enforcement';
import {
  OWNER_ANSWER_MAX,
  OwnerAnswerTooLargeError,
  EXAMPLE_QUESTION_MAX,
  RECORD_ID_MAX,
} from './knowledge-quality-store';
import type { KbWriter, QualityDb } from './knowledge-quality-store';

export class KbWriterPlanLimitError extends Error {
  readonly code = 'PLAN_LIMIT_EXCEEDED';
  readonly status = 402;
  constructor(
    readonly metric: 'documents' | 'knowledgeBases',
    readonly plan: string,
    readonly limit: number,
    readonly current: number,
  ) {
    super(
      `Plan limit reached for ${metric}: the ${plan} plan allows ${limit}, currently ${current}. ` +
        'Nothing was added to the knowledge base.',
    );
    this.name = 'KbWriterPlanLimitError';
  }
}

export interface KbWriterDeps {
  /** Sync bridge DB (same handle the repos use); read-only dedupe lookup. */
  db: QualityDb;
  kbRepo: Pick<KnowledgeBaseRepository, 'listByTenant' | 'create'>;
  docRepo: Pick<
    KbDocumentRepository,
    'create' | 'countByStatus' | 'updateChunkCount' | 'updateStatus' | 'deleteChunks'
  >;
  chunkRepo: Pick<KbChunkRepository, 'insertMany'>;
  /** Production always passes it; omitted = enforcement not wired. */
  subRepo?: SubscriptionRepository;
  /** Real embedding provider only; omitted/failing = keyword ranking. */
  embedTexts?: ((texts: string[]) => Promise<number[][]>) | null;
  /** e.g. clearTenantKnowledgeCache — called after every successful write. */
  onKnowledgeChanged?: (tenantId: string) => void;
}

const OWNER_ANSWERS_KB_NAME = 'Owner answers';
const FILENAME_MAX = 100; // LABEL_MAX in middleware/validate

function alreadyWritten(db: QualityDb, tenantId: string, suggestionId: string): boolean {
  // Tenant-scoped metadata lookup, same LIKE-escape pattern as
  // KbChunkRepository.deleteBySourceUrl.
  const needle = `"suggestionId":${JSON.stringify(suggestionId)}`.replace(/[\\%_]/g, (c) => '\\' + c);
  const row = db
    .prepare(
      `SELECT COUNT(*) AS c FROM kb_chunks
        WHERE tenant_id = ? AND metadata LIKE ? ESCAPE '\\'`,
    )
    .get(tenantId, `%${needle}%`) as { c: number } | undefined;
  return Number(row?.c || 0) > 0;
}

export function createKbWriter(deps: KbWriterDeps): KbWriter {
  return async (entry) => {
    // Last-gate shape/id bounds (write-consistency audit): malformed
    // fields must reject/degrade cleanly, never TypeError, and ids are
    // bounded at the same 128 cap as the record path — an over-long
    // suggestionId would become a huge LIKE needle in the dedupe
    // lookup and be stored in every chunk's metadata. Ids are rejected
    // over the cap, never truncated: a truncated suggestionId could
    // false-dedupe a different suggestion and silently drop its answer.
    const raw: any = entry ?? {};
    const tenantId = typeof raw.tenantId === 'string' ? raw.tenantId.trim() : '';
    if (!tenantId) throw new Error('kbWriter: tenantId is required');
    if (tenantId.length > RECORD_ID_MAX) {
      throw new Error(`kbWriter: tenantId exceeds ${RECORD_ID_MAX} characters`);
    }
    let suggestionId: string | undefined;
    if (raw.suggestionId !== undefined && raw.suggestionId !== null && raw.suggestionId !== '') {
      if (typeof raw.suggestionId !== 'string' || raw.suggestionId.trim().length === 0) {
        throw new Error('kbWriter: suggestionId must be a non-empty string');
      }
      if (raw.suggestionId.length > RECORD_ID_MAX) {
        throw new Error(`kbWriter: suggestionId exceeds ${RECORD_ID_MAX} characters`);
      }
      suggestionId = raw.suggestionId;
    }
    const answer = typeof raw.answer === 'string' ? raw.answer.trim() : '';
    if (answer.length < 3) {
      throw new Error('kbWriter: owner answer is required — KB is never auto-filled');
    }
    // Defense in depth: store already caps, but kbWriter is the last gate
    // before chunk/embed work — never chunk an unbounded answer.
    if (answer.length > OWNER_ANSWER_MAX) {
      throw new OwnerAnswerTooLargeError(OWNER_ANSWER_MAX, answer.length);
    }
    // Title/topic capped at the same shared limits as the store: title
    // goes into the document content AND every chunk's metadata, topic
    // into metadata — an uncapped suggestion title (megabyte cluster
    // topic embedded by another writer) would otherwise dwarf the
    // capped owner answer in chunk/embed work. Filename was already
    // capped at 100; content/metadata now are too.
    const title =
      (typeof raw.title === 'string' ? raw.title.trim().slice(0, SUGGESTION_TITLE_MAX) : '') ||
      'Owner answer';
    const topic =
      (typeof raw.topic === 'string' ? raw.topic.trim().slice(0, CLUSTER_TOPIC_MAX) : '') ||
      'general';
    // Count AND per-example length capped: store already caps at read,
    // but this is the last gate before chunk/embed work — 3 uncapped
    // examples (admin-recorded rows can be ~10MB each) would otherwise
    // dwarf the capped owner answer in the KB document. Non-string
    // examples are dropped, never String()-coerced into the KB.
    const exampleQuestions = (Array.isArray(raw.exampleQuestions) ? raw.exampleQuestions : [])
      .filter((q: unknown): q is string => typeof q === 'string')
      .map((q: string) => q.trim().slice(0, EXAMPLE_QUESTION_MAX))
      .filter(Boolean)
      .slice(0, 3);

    // Retry of an already-applied approval: no duplicate write, but the
    // cache-clear still runs (it may be what failed last time).
    if (suggestionId && alreadyWritten(deps.db, tenantId, suggestionId)) {
      deps.onKnowledgeChanged?.(tenantId);
      return;
    }

    // Oldest KB wins (ensureKnowledgeBase precedent); listByTenant is
    // newest-first, so sort explicitly with an id tiebreak.
    const existing = deps.kbRepo
      .listByTenant(tenantId)
      .slice()
      .sort((a, b) =>
        a.createdAt === b.createdAt ? a.id.localeCompare(b.id) : a.createdAt.localeCompare(b.createdAt),
      );
    const targetKb = existing[0] || null;

    // Every plan check before the first write.
    const docCheck = checkPlanLimit(deps.subRepo, tenantId, 'documents', () =>
      deps.docRepo.countByStatus(tenantId).total,
    );
    if (!docCheck.allowed) {
      throw new KbWriterPlanLimitError('documents', docCheck.plan, docCheck.limit, docCheck.current);
    }
    if (!targetKb) {
      const kbCheck = checkPlanLimit(deps.subRepo, tenantId, 'knowledgeBases', existing.length);
      if (!kbCheck.allowed) {
        throw new KbWriterPlanLimitError('knowledgeBases', kbCheck.plan, kbCheck.limit, kbCheck.current);
      }
    }

    const kb =
      targetKb ||
      deps.kbRepo.create(
        tenantId,
        OWNER_ANSWERS_KB_NAME,
        'Answers the owner approved from knowledge-gap suggestions.',
      );

    const content = [
      title,
      ...(exampleQuestions.length
        ? ['', 'Customers asked:', ...exampleQuestions.map((q) => `- ${q}`)]
        : []),
      '',
      `Answer: ${answer}`,
    ].join('\n');
    const pieces = chunkText(content, 1200, 100).filter((c) => c.trim());
    if (pieces.length === 0) throw new Error('kbWriter: nothing to write');

    // Embed up front; a provider failure must not lose the answer.
    let embeddings: Array<number[] | null> = pieces.map(() => null);
    if (deps.embedTexts) {
      for (let i = 0; i < pieces.length; i += 64) {
        const batch = pieces.slice(i, i + 64);
        try {
          const vectors = await deps.embedTexts(batch);
          batch.forEach((_, j) => {
            const v = vectors[j];
            embeddings[i + j] = Array.isArray(v) && v.length > 0 ? v : null;
          });
        } catch {
          // embeddings stay null for this batch — keyword ranking only
        }
      }
    }

    const doc = deps.docRepo.create({
      knowledgeBaseId: kb.id,
      tenantId,
      filename: `Owner answer: ${title}`.slice(0, FILENAME_MAX),
      sourceType: 'faq',
    });
    try {
      deps.chunkRepo.insertMany(
        kb.id,
        tenantId,
        doc.id,
        pieces.map((piece, i) => ({
          content: piece,
          embedding: embeddings[i],
          metadata: {
            source: 'knowledge-quality',
            ...(suggestionId ? { suggestionId } : {}),
            topic,
            title,
            chunkIndex: i,
          },
        })),
      );
      // Canonical indexed status ('published') + chunk count, one update.
      deps.docRepo.updateChunkCount(doc.id, pieces.length);
    } catch (err) {
      try { deps.docRepo.deleteChunks(doc.id); } catch { /* best effort */ }
      try {
        deps.docRepo.updateStatus(doc.id, 'failed' as any, 'Knowledge-quality approval failed to index');
      } catch { /* best effort — original error is the one that matters */ }
      throw err;
    }

    deps.onKnowledgeChanged?.(tenantId);
  };
}
