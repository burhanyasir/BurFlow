/**
 * Per-stage chat latency aggregates (platform-dec30, problem 14):
 * chat-turn-stats records total turn latency only, so a slow turn
 * could not be split into pre-brain (auth/quota/persistence reads)
 * vs brain (retrieval + model) from health. This ring keeps counts
 * and latencies per coarse stage only — never tenant/session/message
 * data (health/detailed is unauthenticated). Stage names are a fixed
 * allowlist so a caller cannot mint unbounded series.
 */
export type ChatStage = 'pre_brain' | 'brain' | 'total';
const STAGES: ChatStage[] = ['pre_brain', 'brain', 'total'];
const MAX_RETAINED = 500;
const samples: Record<ChatStage, number[]> = { pre_brain: [], brain: [], total: [] };

export function recordStageTiming(stage: ChatStage, latencyMs: number): void {
  if (!STAGES.includes(stage)) return;
  if (!Number.isFinite(latencyMs) || latencyMs < 0) return;
  const ring = samples[stage];
  ring.push(Math.round(latencyMs));
  if (ring.length > MAX_RETAINED) ring.splice(0, ring.length - MAX_RETAINED);
}

export interface StageTimingStat { count: number; p50Ms: number; p95Ms: number; maxMs: number }

export function stageTimingStats(): Record<ChatStage, StageTimingStat> {
  const out = {} as Record<ChatStage, StageTimingStat>;
  for (const stage of STAGES) {
    const sorted = [...samples[stage]].sort((a, b) => a - b);
    const pick = (q: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))] : 0);
    out[stage] = {
      count: sorted.length,
      p50Ms: pick(0.5),
      p95Ms: pick(0.95),
      maxMs: sorted.length ? sorted[sorted.length - 1] : 0,
    };
  }
  return out;
}

export function resetStageTimings(): void {
  for (const stage of STAGES) samples[stage] = [];
}
