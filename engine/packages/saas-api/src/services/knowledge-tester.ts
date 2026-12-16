/**
 * Knowledge retrieval tester: owner-supplied questions run against the
 * tenant's own indexed knowledge, with an explainable verdict per case.
 *
 * A verdict is grounded only in what retrieval actually returned — this
 * module never invents an answer. When the owner supplies an expected
 * phrase (e.g. a price or a policy line), pass means that phrase (or all
 * of its meaningful terms) is present in the top retrieved chunks; fail
 * means it is not, which is exactly the gap the owner needs to fix.
 * Without an expected phrase the verdict falls back to query-term
 * coverage in the retrieved chunks, and says so in its reasons.
 *
 * Raw retrieval scores are reported but never thresholded: their scale
 * differs between the vector store and the durable keyword store, so a
 * fixed cut-off would quietly mean different things per deployment.
 */
import { tokenizeForSearch } from '../utils/knowledge-indexing';

export const TESTER_MAX_CASES = 10;
export const TESTER_MAX_QUERY_LENGTH = 500;
export const TESTER_MAX_EXPECTED_LENGTH = 200;
export const TESTER_EXCERPT_LENGTH = 400;

export interface TesterCaseInput {
  query: string;
  expected?: string;
}

export interface TesterChunk {
  content: string;
  score?: number;
  title?: string;
  sourceUrl?: string;
}

export type TesterVerdict = 'pass' | 'weak' | 'fail';

export interface TesterCaseResult {
  query: string;
  expected: string | null;
  verdict: TesterVerdict;
  reasons: string[];
  /** Distinct query terms found in the retrieved chunks, 0-1, or null. */
  termCoverage: number | null;
  matchedTerms: string[];
  missingTerms: string[];
  expectedFound: boolean | null;
  topScore: number | null;
  chunks: {
    rank: number;
    score: number | null;
    title: string;
    sourceUrl: string;
    excerpt: string;
  }[];
}

export type TesterRequestResult =
  | { ok: true; cases: TesterCaseInput[]; topK: number }
  | { ok: false; error: string };

/** Validate a tester request body. Accepts {cases:[...]} or {query, expected}. */
export function parseTesterRequest(body: unknown): TesterRequestResult {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, error: 'Request body must be a JSON object' };
  }
  const input = body as Record<string, unknown>;
  const rawCases: unknown[] = Array.isArray(input.cases)
    ? input.cases
    : typeof input.query === 'string'
      ? [{ query: input.query, expected: input.expected }]
      : [];
  if (rawCases.length === 0) {
    return { ok: false, error: 'Provide cases: [{query, expected?}] (or a single query)' };
  }
  if (rawCases.length > TESTER_MAX_CASES) {
    return { ok: false, error: `cases is limited to ${TESTER_MAX_CASES} per run` };
  }
  const cases: TesterCaseInput[] = [];
  for (const raw of rawCases) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return { ok: false, error: 'Each case must be an object with a query' };
    }
    const c = raw as Record<string, unknown>;
    if (typeof c.query !== 'string' || !c.query.trim()) {
      return { ok: false, error: 'Each case needs a non-empty query string' };
    }
    if (c.query.length > TESTER_MAX_QUERY_LENGTH) {
      return { ok: false, error: `query exceeds maximum length of ${TESTER_MAX_QUERY_LENGTH} characters` };
    }
    let expected: string | undefined;
    if (c.expected !== undefined && c.expected !== null && c.expected !== '') {
      if (typeof c.expected !== 'string') {
        return { ok: false, error: 'expected must be a string when provided' };
      }
      if (c.expected.length > TESTER_MAX_EXPECTED_LENGTH) {
        return { ok: false, error: `expected exceeds maximum length of ${TESTER_MAX_EXPECTED_LENGTH} characters` };
      }
      expected = c.expected.trim() || undefined;
    }
    cases.push({ query: c.query.trim(), expected });
  }
  const rawTopK = typeof input.topK === 'number' && Number.isFinite(input.topK)
    ? Math.floor(input.topK)
    : 5;
  return { ok: true, cases, topK: Math.max(1, Math.min(10, rawTopK)) };
}

function normalize(text: string): string {
  return (text || '').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function evaluateTesterCase(
  input: TesterCaseInput,
  chunks: TesterChunk[],
): TesterCaseResult {
  const queryTerms = [...new Set(tokenizeForSearch(input.query))];
  const haystack = normalize(chunks.map((c) => `${c.title || ''} ${c.content}`).join('\n'));
  const chunkTerms = new Set(tokenizeForSearch(haystack));
  const matchedTerms = queryTerms.filter((t) => chunkTerms.has(t));
  const missingTerms = queryTerms.filter((t) => !chunkTerms.has(t));
  const termCoverage = queryTerms.length > 0
    ? Math.round((matchedTerms.length / queryTerms.length) * 1000) / 1000
    : null;

  let expectedFound: boolean | null = null;
  if (input.expected) {
    const phrase = normalize(input.expected);
    const expectedTerms = [...new Set(tokenizeForSearch(input.expected))];
    expectedFound = phrase.length > 0 && (
      haystack.includes(phrase)
      || (expectedTerms.length > 0 && expectedTerms.every((t) => chunkTerms.has(t)))
    );
  }

  const reasons: string[] = [];
  let verdict: TesterVerdict;
  if (chunks.length === 0) {
    verdict = 'fail';
    reasons.push('No knowledge chunks were retrieved for this question. The sales agent has nothing grounded to answer from — add or rescan a source covering it.');
  } else if (expectedFound === true) {
    verdict = 'pass';
    reasons.push('The expected phrase is present in the top retrieved chunks.');
  } else if (expectedFound === false) {
    verdict = 'fail';
    reasons.push('The expected phrase was not found in the top retrieved chunks. Retrieval surfaced other content, so the answer would miss this fact.');
  } else if (termCoverage === null) {
    verdict = 'weak';
    reasons.push('Chunks were retrieved, but the question has no distinctive terms to verify against them. Add an expected phrase for a firm pass/fail.');
  } else if (termCoverage >= 0.6) {
    verdict = 'pass';
    reasons.push(`Retrieved chunks cover ${Math.round(termCoverage * 100)}% of the question terms. Add an expected phrase to verify a specific fact.`);
  } else if (termCoverage >= 0.25) {
    verdict = 'weak';
    reasons.push(`Retrieved chunks cover only ${Math.round(termCoverage * 100)}% of the question terms (${missingTerms.join(', ')} missing). The answer may be partial.`);
  } else {
    verdict = 'fail';
    reasons.push(`Retrieved chunks cover only ${Math.round(termCoverage * 100)}% of the question terms (${missingTerms.join(', ')} missing) — they look unrelated to this question.`);
  }
  if (chunks.length > 0 && missingTerms.length > 0 && expectedFound === true) {
    reasons.push(`Note: question terms not seen in retrieved chunks: ${missingTerms.join(', ')}.`);
  }

  const topScore = chunks.length > 0 && typeof chunks[0].score === 'number' && Number.isFinite(chunks[0].score)
    ? Math.round(chunks[0].score * 1000) / 1000
    : null;

  return {
    query: input.query,
    expected: input.expected || null,
    verdict,
    reasons,
    termCoverage,
    matchedTerms,
    missingTerms,
    expectedFound,
    topScore,
    chunks: chunks.map((chunk, i) => ({
      rank: i + 1,
      score: typeof chunk.score === 'number' && Number.isFinite(chunk.score)
        ? Math.round(chunk.score * 1000) / 1000
        : null,
      title: chunk.title || '',
      sourceUrl: chunk.sourceUrl || '',
      excerpt: (chunk.content || '').replace(/\s+/g, ' ').trim().slice(0, TESTER_EXCERPT_LENGTH),
    })),
  };
}

export function summarizeTesterResults(results: TesterCaseResult[]): {
  total: number;
  pass: number;
  weak: number;
  fail: number;
} {
  return {
    total: results.length,
    pass: results.filter((r) => r.verdict === 'pass').length,
    weak: results.filter((r) => r.verdict === 'weak').length,
    fail: results.filter((r) => r.verdict === 'fail').length,
  };
}
