/**
 * Weekly owner digest (SiteGPT-parity slice, comp-b dec30).
 *
 * SiteGPT emails owners a weekly digest whose actionable core is
 * the knowledge-gap list: questions the agent could not answer,
 * clustered, so the owner adds the missing FAQ. BurFlow already
 * captures + clusters those gaps (unanswered_questions /
 * unanswered_question_clusters) and already emails a scheduled ROI
 * report — but the two never met, so the gap list only existed
 * for owners who opened the dashboard. This module is the pure
 * join: gap clusters in, digest section out. The scheduled ROI
 * email appends it; counts are measured rows only, never invented,
 * and an empty week says so instead of padding.
 */

export interface KnowledgeGapClusterInput {
  topic: string;
  questionPattern: string;
  occurrenceCount: number;
  resolutionCount?: number | null;
  lastOccurrenceAt?: string | null;
}

export interface KnowledgeGapDigest {
  /** Unresolved asks across the listed clusters (measured). */
  unresolvedAsks: number;
  /** Clusters with at least one unresolved ask, most-asked first. */
  topGaps: Array<{
    topic: string;
    exampleQuestion: string;
    asked: number;
    unresolved: number;
    lastAskedAt: string | null;
    /** Owner next step, in owner words. */
    action: string;
  }>;
  /** True when the caller capped the cluster list. */
  truncated: boolean;
}

const MAX_TOP_GAPS = 5;
const MAX_QUESTION_CHARS = 160;

function cleanQuestion(value: string): string {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length > MAX_QUESTION_CHARS
    ? `${text.slice(0, MAX_QUESTION_CHARS - 1)}…`
    : text;
}

/**
 * Rank gap clusters by unresolved asks. A cluster whose asks are
 * all resolved is done — it never reappears in the digest as work.
 * Ties keep the caller's order (repo already sorts most-asked
 * first), so the digest and dashboard panel agree.
 */
export function buildKnowledgeGapDigest(
  clusters: KnowledgeGapClusterInput[],
  opts: { truncated?: boolean } = {},
): KnowledgeGapDigest {
  const rows = (clusters || [])
    .map((cluster, index) => {
      const asked = Math.max(0, Math.floor(Number(cluster.occurrenceCount) || 0));
      const resolved = Math.min(
        asked,
        Math.max(0, Math.floor(Number(cluster.resolutionCount) || 0)),
      );
      return { cluster, index, asked, unresolved: asked - resolved };
    })
    .filter((row) => row.unresolved > 0)
    .sort((a, b) => b.unresolved - a.unresolved || a.index - b.index);

  return {
    unresolvedAsks: rows.reduce((sum, row) => sum + row.unresolved, 0),
    topGaps: rows.slice(0, MAX_TOP_GAPS).map((row) => ({
      topic: String(row.cluster.topic || 'general').trim() || 'general',
      exampleQuestion: cleanQuestion(row.cluster.questionPattern),
      asked: row.asked,
      unresolved: row.unresolved,
      lastAskedAt: row.cluster.lastOccurrenceAt || null,
      action: 'Add this answer in Knowledge → Unanswered questions, '
        + 'and the agent will use it from the next chat.',
    })),
    truncated: opts.truncated === true,
  };
}

/** Plain-text digest section appended to the scheduled report email. */
export function renderKnowledgeGapDigestText(
  digest: KnowledgeGapDigest,
  periodDays: number,
): string {
  const lines = [
    '',
    `Knowledge gaps — questions your agent could not answer (last ${periodDays} days)`,
  ];
  if (!digest.topGaps.length) {
    lines.push('None. Every question in this period was answered from your knowledge.');
    return lines.join('\n');
  }
  lines.push(
    `${digest.unresolvedAsks} unanswered ask${digest.unresolvedAsks === 1 ? '' : 's'} `
    + `across ${digest.topGaps.length} topic${digest.topGaps.length === 1 ? '' : 's'}`
    + `${digest.truncated ? ' (top topics shown; more in the dashboard)' : ''}:`,
  );
  for (const gap of digest.topGaps) {
    lines.push(
      `- [${gap.topic}] "${gap.exampleQuestion}" — asked ${gap.unresolved}× unresolved`
      + `${gap.asked > gap.unresolved ? ` (${gap.asked} total, rest resolved)` : ''}`,
    );
  }
  lines.push(
    'Fix: open Knowledge → Unanswered questions and add the answer once; '
    + 'the agent uses it from the next chat.',
  );
  return lines.join('\n');
}
