import { useState } from 'react';
import { FlaskConical, Play } from 'lucide-react';
import { Panel, DashButton } from '../../dash/ui';
import { fetchWithAuth } from '../../../lib/api-client';
import { cn } from '../../../utils/cn';

interface TesterChunk {
  rank: number;
  score: number | null;
  title: string;
  sourceUrl: string;
  excerpt: string;
}

interface TesterResult {
  query: string;
  expected: string | null;
  verdict: 'pass' | 'weak' | 'fail';
  reasons: string[];
  termCoverage: number | null;
  missingTerms: string[];
  expectedFound: boolean | null;
  chunks: TesterChunk[];
}

interface TesterResponse {
  results: TesterResult[];
  summary: { total: number; pass: number; weak: number; fail: number };
  retrievalTimeMs: number;
}

const VERDICT_STYLE: Record<TesterResult['verdict'], string> = {
  pass: 'bg-ember-soft text-foreground',
  weak: 'bg-warning-300/25 text-foreground',
  fail: 'bg-error-300/25 text-foreground',
};

const EXAMPLE = [
  'How long does delivery take? | business days',
  'What is the return policy?',
].join('\n');

/**
 * Knowledge retrieval tester: one question per line, optionally followed
 * by `| expected phrase`. Runs the real retrieval path server-side and
 * shows the verdict plus the exact chunks retrieved, so a fail points at
 * the missing source instead of a guess.
 */
export function KnowledgeTesterPanel() {
  const [input, setInput] = useState('');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<TesterResponse | null>(null);

  const run = async () => {
    const cases = input
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 10)
      .map((line) => {
        const [query, ...rest] = line.split('|');
        const expected = rest.join('|').trim();
        return expected ? { query: query.trim(), expected } : { query: query.trim() };
      })
      .filter((c) => c.query);
    if (cases.length === 0) {
      setError('Add at least one question, one per line.');
      return;
    }
    setRunning(true);
    setError(null);
    try {
      const res = await fetchWithAuth('/api/knowledge/tester', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cases }),
      });
      const body = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(body?.error || `Tester failed (${res.status})`);
      }
      setData(body as TesterResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Tester failed');
    } finally {
      setRunning(false);
    }
  };

  return (
    <Panel>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-ember-soft text-primary">
            <FlaskConical className="size-4" />
          </span>
          <div>
            <h2 className="text-[15px] font-bold tracking-tight">Knowledge tester</h2>
            <p className="text-xs text-muted-foreground">
              Ask the questions visitors ask and see whether retrieval finds the right
              source. Add <span className="font-mono">| expected phrase</span> after a
              question for a firm pass/fail on that fact. Up to 10 questions per run.
            </p>
          </div>
        </div>
        {data && (
          <span className="rounded-full bg-ember-soft px-3 py-1 text-xs font-semibold text-foreground">
            {data.summary.pass} pass · {data.summary.weak} weak · {data.summary.fail} fail
          </span>
        )}
      </div>

      <textarea
        dir="auto"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        placeholder={EXAMPLE}
        rows={4}
        className="mt-5 w-full rounded-2xl border border-hairline bg-surface-2/60 px-4 py-3 font-mono text-sm outline-none transition placeholder:text-muted-foreground focus:border-primary/40"
        aria-label="Test questions, one per line"
      />
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <DashButton onClick={run} disabled={running}>
          <Play className="size-4" /> {running ? 'Running…' : 'Run tester'}
        </DashButton>
        {error && <p className="text-sm text-error-500">{error}</p>}
        {data && !error && (
          <p className="text-xs text-muted-foreground">
            Retrieved in {data.retrievalTimeMs} ms · read-only, nothing is stored
          </p>
        )}
      </div>

      {data && (
        <div className="mt-5 space-y-3">
          {data.results.map((result, i) => (
            <div key={`${result.query}-${i}`} className="rounded-xl border border-hairline bg-surface-2/60 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <span className={cn('rounded-full px-3 py-1 text-xs font-semibold uppercase', VERDICT_STYLE[result.verdict])}>
                  {result.verdict}
                </span>
                <p dir="auto" className="min-w-0 flex-1 text-sm font-medium">{result.query}</p>
                {result.termCoverage != null && (
                  <span className="text-xs tabular-nums text-muted-foreground">
                    {Math.round(result.termCoverage * 100)}% term coverage
                  </span>
                )}
              </div>
              {result.expected && (
                <p className="mt-1.5 text-xs text-muted-foreground">
                  Expected: <span className="font-mono">{result.expected}</span>
                  {result.expectedFound != null && (result.expectedFound ? ' — found' : ' — not found')}
                </p>
              )}
              {result.reasons.map((reason) => (
                <p key={reason} className="mt-1.5 text-xs text-muted-foreground">{reason}</p>
              ))}
              {result.chunks.length > 0 && (
                <div className="mt-3 space-y-2">
                  {result.chunks.slice(0, 3).map((chunk) => (
                    <div key={chunk.rank} className="rounded-lg border border-hairline bg-surface px-3 py-2">
                      <p className="truncate text-xs font-semibold">
                        #{chunk.rank} <bdi>{chunk.title || chunk.sourceUrl || 'Untitled source'}</bdi>
                        {chunk.score != null && (
                          <span className="ml-2 font-normal tabular-nums text-muted-foreground">
                            score {chunk.score}
                          </span>
                        )}
                      </p>
                      {chunk.sourceUrl && chunk.title && (
                        <p className="truncate text-[11px] text-muted-foreground">{chunk.sourceUrl}</p>
                      )}
                      <p dir="auto" className="mt-1 line-clamp-3 text-xs text-muted-foreground">{chunk.excerpt}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
