/**
 * Team 8 — Competitor P0 Phase 1 owner surface (pure core, no React).
 *
 * The backend (knowledge gaps + quality score) ships dark behind
 * BURFLOW_KNOWLEDGE_QUALITY: flag OFF mounts no routes, so both reads
 * answer 404 and the panel renders nothing — the live dashboard is
 * unchanged until Burhan flips the flag after the sell-ready gates.
 * Flag ON, the owner finally sees what the recorder stored: weekly
 * quality summary, worst conversations, ranked knowledge gaps.
 *
 * Honesty rules mirrored from the backend: zero measured turns is
 * "not measured yet" (null score), never a fake 0; a partial load
 * failure is an error state, never an empty-looking panel; truncation
 * metadata from the API is surfaced, not hidden.
 */

export type KnowledgeQualityPanelState = 'hidden' | 'ready' | 'error';

/** Both 404 = flag OFF / routes not mounted = hide. Anything else
 *  non-200 is a real failure the owner should see (with retry). */
export function panelStateForStatuses(
  summaryStatus: number,
  gapsStatus: number,
): KnowledgeQualityPanelState {
  if (summaryStatus === 404 && gapsStatus === 404) return 'hidden';
  if (summaryStatus === 200 && gapsStatus === 200) return 'ready';
  return 'error';
}

export interface QualityFlags {
  unavailable: number;
  declineInScope: number;
  wrongPrice: number;
  leak: number;
}

export interface WorstConversation {
  conversationId: string;
  turns: number;
  avgScore: number;
  flags: QualityFlags;
  knowledgeGapTurns: number;
}

export interface QualitySummaryView {
  days: number;
  turnCount: number;
  conversationCount: number;
  /** Null when nothing was measured — render "—", never 0. */
  avgScore: number | null;
  flags: QualityFlags;
  knowledgeGapTurns: number;
  worst: WorstConversation[];
  worstTruncated: boolean;
}

export interface RankedGapView {
  clusterId: string;
  topic: string;
  openCount: number;
  totalCount: number;
  lastSeenAt: string | null;
  exampleQuestions: string[];
  exampleQuestionsTruncated: boolean;
}

export interface RankedGapsView {
  gaps: RankedGapView[];
  totalOpenClusters: number;
  hasMore: boolean;
  candidatesTruncated: boolean;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asCount(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function parseFlags(value: unknown): QualityFlags {
  const f = asRecord(value);
  return {
    unavailable: asCount(f.unavailable),
    declineInScope: asCount(f.declineInScope),
    wrongPrice: asCount(f.wrongPrice),
    leak: asCount(f.leak),
  };
}

export function parseQualitySummary(data: unknown): QualitySummaryView {
  const d = asRecord(data);
  const turnCount = asCount(d.turnCount);
  const worstRaw = Array.isArray(d.worstConversations) ? d.worstConversations : [];
  const worst: WorstConversation[] = [];
  for (const row of worstRaw) {
    const r = asRecord(row);
    if (typeof r.conversationId !== 'string' || !r.conversationId) continue;
    worst.push({
      conversationId: r.conversationId,
      turns: asCount(r.turns),
      avgScore: asCount(r.avgScore),
      flags: parseFlags(r.flags),
      knowledgeGapTurns: asCount(r.knowledgeGapTurns),
    });
  }
  return {
    days: asCount(d.days) || 7,
    turnCount,
    conversationCount: asCount(d.conversationCount),
    avgScore: turnCount === 0 ? null : asCount(d.avgScore),
    flags: parseFlags(d.flags),
    knowledgeGapTurns: asCount(d.knowledgeGapTurns),
    worst,
    worstTruncated: d.worstConversationsTruncated === true,
  };
}

export function parseRankedGaps(data: unknown): RankedGapsView {
  const d = asRecord(data);
  const gapsRaw = Array.isArray(d.gaps) ? d.gaps : [];
  const gaps: RankedGapView[] = [];
  for (const row of gapsRaw) {
    const r = asRecord(row);
    if (typeof r.clusterId !== 'string' || !r.clusterId) continue;
    gaps.push({
      clusterId: r.clusterId,
      topic: typeof r.topic === 'string' && r.topic ? r.topic : 'general',
      openCount: asCount(r.openCount),
      totalCount: asCount(r.totalCount),
      lastSeenAt: typeof r.lastSeenAt === 'string' ? r.lastSeenAt : null,
      exampleQuestions: (Array.isArray(r.exampleQuestions) ? r.exampleQuestions : [])
        .filter((q): q is string => typeof q === 'string' && q.length > 0)
        .slice(0, 3),
      exampleQuestionsTruncated: r.exampleQuestionsTruncated === true,
    });
  }
  return {
    gaps,
    totalOpenClusters: asCount(d.totalOpenClusters),
    hasMore: d.hasMore === true,
    candidatesTruncated: d.candidatesTruncated === true,
  };
}

export function scoreLabel(score: number | null): string {
  if (score === null) return 'Not measured yet';
  if (score >= 70) return 'Healthy';
  if (score >= 40) return 'Needs attention';
  return 'Critical';
}

export interface FlagRow {
  key: keyof QualityFlags;
  label: string;
  count: number;
}

/** Plain owner wording, most fixable first. Zero rows stay visible so
 *  "none this week" is a measured fact, not a missing section. */
export function flagRows(flags: QualityFlags): FlagRow[] {
  return [
    { key: 'declineInScope', label: 'Could not answer a question it should know', count: flags.declineInScope },
    { key: 'unavailable', label: 'Agent was unavailable', count: flags.unavailable },
    { key: 'wrongPrice', label: 'Quoted a price that is not in your info', count: flags.wrongPrice },
    { key: 'leak', label: 'Mentioned another business or system text', count: flags.leak },
  ];
}
