import { useState, useEffect, useCallback, useRef } from 'react';
import { motion } from 'framer-motion';
import { classifyBusinessType, onboardingNextStepPhrase, peopleNoun } from '../../../../lib/business-kind-core';


interface Props {
  industry?: string;
  knowledge: { files: Array<{ name: string; status: string }>; websites: string[]; faqs: string };
  processing: { sourceIds: string[]; completedIds: string[]; statuses: Record<string, string>; error: string | null };
  onCheckStatus: () => Promise<{ completed: boolean; statuses: Record<string, string> }>;
}

const MAX_POLL_ATTEMPTS = 200; // 10 minutes at 3s intervals

const STAGES = [
  { key: 'uploaded', label: 'Uploaded', desc: 'Files received by server' },
  { key: 'parsing', label: 'Parsing', desc: 'Extracting text content' },
  { key: 'chunking', label: 'Chunking', desc: 'Splitting into searchable pieces' },
  { key: 'embedding', label: 'Embedding', desc: 'Generating AI embeddings' },
  { key: 'indexing', label: 'Indexing', desc: 'Building search index' },
  { key: 'ready', label: 'Ready', desc: 'Ready for questions' },
];

const READY_STATUSES = ['ready', 'published', 'completed', 'indexed'];
const FAILED_STATUSES = ['error', 'failed'];

function getStageIndex(status: string): number {
  if (READY_STATUSES.includes(status)) return 6;
  if (FAILED_STATUSES.includes(status)) return 7;
  const order = ['pending', 'uploaded', 'parsing', 'chunking', 'embedding', 'indexing', 'ready', 'published', 'error'];
  const idx = order.indexOf(status);
  return idx >= 0 ? idx : 0;
}

export function Step4Processing({ industry, knowledge, processing, onCheckStatus }: Props) {
  const kind = classifyBusinessType(industry);
  const [checking, setChecking] = useState(false);
  const [started, setStarted] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const pollCountRef = useRef(0);
  const [timedOut, setTimedOut] = useState(false);

  useEffect(() => {
    if (!started) return;
    const timer = setInterval(() => setElapsed(s => s + 1), 1000);
    return () => clearInterval(timer);
  }, [started]);

  const poll = useCallback(async () => {
    if (checking || timedOut) return;
    setChecking(true);
    try {
      await onCheckStatus();
    } catch {}
    // Count failed attempts too (lat0453): success-only counting
    // meant a dead socket retried forever and the timedOut terminal
    // state was unreachable.
    pollCountRef.current++;
    if (pollCountRef.current >= MAX_POLL_ATTEMPTS) {
      setTimedOut(true);
    }
    setChecking(false);
  }, [checking, timedOut, onCheckStatus]);

  // Auto-check on mount — crawl already processes inline, so sources may be published
  useEffect(() => {
    poll();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!started) return;
    const interval = setInterval(poll, 3000);
    return () => clearInterval(interval);
  }, [started, poll]);

  const allReady = (() => {
    const vals = Object.values(processing.statuses);
    if (vals.length === 0) return false;
    const doneCount = vals.filter(s => READY_STATUSES.includes(s)).length;
    return doneCount === vals.length;
  })();

  const hasContent = knowledge.files.length > 0 || knowledge.websites.length > 0 || knowledge.faqs.trim().length > 0;

  if (!hasContent) {
    return (
      <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="max-w-xl mx-auto py-4 text-center">
        <div className="w-16 h-16 bg-surface-2 rounded-full flex items-center justify-center mx-auto mb-4">
          <svg className="w-8 h-8 text-muted-foreground" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
          </svg>
        </div>
        <h2 className="text-xl font-bold text-foreground mb-2">No Content to Process</h2>
        <p className="text-sm text-muted-foreground">Go back and add knowledge sources first (files, website URLs, or FAQs).</p>
      </motion.div>
    );
  }

  const hasError = !!processing.error || timedOut;
  const allFailed = Object.values(processing.statuses).length > 0 &&
    Object.values(processing.statuses).every(s => FAILED_STATUSES.includes(s));
  const showTerminalFailure = (timedOut && !allReady) || allFailed;

  return (
    <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} className="max-w-xl mx-auto py-4">
      <h2 className="text-2xl font-bold text-foreground mb-2">Preparing your agent</h2>
      <p className="text-sm text-muted-foreground mb-4">BurFlow is learning from your website and documents so your agent can recommend what you offer, answer pricing questions, and {onboardingNextStepPhrase(kind)}.</p>
      <div className="mb-6 rounded-2xl border border-hairline bg-surface-2 p-4 text-sm text-muted-foreground">
        <p className="font-semibold text-foreground mb-2">What we’re doing now</p>
        <ul className="space-y-2 list-disc list-inside">
          <li>Scanning website content and {kind === 'store' || kind === 'saas' ? 'product' : 'service'} pages</li>
          <li>Extracting pricing, services, and {peopleNoun(kind) === 'visitors' ? 'visitor' : 'customer'} intent</li>
          <li>Organising your business info so answers stay accurate</li>
        </ul>
      </div>

      {!started && !allReady && (
        <div className="text-center py-8">
          <button
            onClick={() => { setStarted(true); poll(); }}
            className="inline-flex items-center gap-2 px-6 py-3 rounded-full bg-primary text-primary-foreground font-semibold hover:bg-primary/90 transition-colors shadow-soft"
          >
            <svg className="w-5 h-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" strokeLinejoin="round" d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" />
              <path strokeLinecap="round" strokeLinejoin="round" d="M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
            </svg>
            Start preparing
          </button>
          <p className="text-xs text-muted-foreground mt-3">Click to start preparing your business info.</p>
        </div>
      )}

      {(started || allReady) && (
        <div className="space-y-6">
          <div className="flex items-center justify-between">
            <span className="text-sm text-muted-foreground">
              {allReady ? 'All business info ready' : `Preparing… ${Math.floor(elapsed / 60)}:${(elapsed % 60).toString().padStart(2, '0')} elapsed`}
            </span>
            {!allReady && (
              <button onClick={poll} disabled={checking} className="inline-flex min-h-6 items-center text-xs text-primary hover:text-primary">
                {checking ? 'Checking…' : 'Refresh'}
              </button>
            )}
          </div>

          <div className="space-y-4">
            {STAGES.map((stage, i) => {
              const allAtOrPast = Object.values(processing.statuses).length > 0 &&
                Object.values(processing.statuses).every(s => getStageIndex(s) >= i);
              const someAt = Object.values(processing.statuses).some(s => getStageIndex(s) === i);
              const isComplete = allAtOrPast && !someAt;

              return (
                <div key={stage.key} className={`flex items-center gap-4 p-3 rounded-2xl ${isComplete ? 'bg-success-300/20' : someAt ? 'bg-ember-soft' : 'bg-surface-2'}`}>
                  <div className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${isComplete ? 'bg-success-300/25 text-success-500' : someAt ? 'bg-ember-soft text-primary' : 'bg-surface-2 text-muted-foreground'}`}>
                    {isComplete ? (
                      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5"><path strokeLinecap="round" strokeLinejoin="round" d="M4.5 12.75l6 6 9-13.5" /></svg>
                    ) : (
                      <span className="text-xs font-bold">{i + 1}</span>
                    )}
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className={`text-sm font-medium ${isComplete ? 'text-success-500' : someAt ? 'text-primary' : 'text-muted-foreground'}`}>{stage.label}</p>
                    <p className="text-xs text-muted-foreground">{stage.desc}</p>
                  </div>
                  {someAt && (
                    <div className="w-5 h-5 rounded-full border-2 border-primary/50 border-t-transparent animate-spin" />
                  )}
                </div>
              );
            })}
          </div>

          {processing.error && (
            <div className="p-3 rounded-2xl bg-error-300/20 border border-error-500/30 text-sm text-error-500">
              {processing.error}
            </div>
          )}

          {showTerminalFailure && (
            <div className="p-4 rounded-2xl bg-error-300/20 border border-error-500/30">
              <p className="text-sm font-semibold text-error-500">
                {timedOut ? 'Preparing took too long' : 'Preparing failed'}
              </p>
              <p className="text-xs text-error-500 mt-1">
                {timedOut
                  ? 'The crawl took longer than expected. Try again from the Business info step — Continue stays blocked until at least some business info is ready, so your agent never starts with nothing to answer from.'
                  : 'All sources failed to process. Re-add them from the Business info step — Continue stays blocked until at least some business info is ready.'}
              </p>
            </div>
          )}

          {allReady && (
            <div className="p-4 rounded-2xl bg-success-300/20 border border-success-500/30 text-center">
              <p className="text-sm font-semibold text-success-500">✓ Your business info is ready</p>
              <p className="text-xs text-success-500 mt-1">Your AI sales agent can now answer questions from {knowledge.files.length} file(s), {knowledge.websites.length} website(s), and {knowledge.faqs ? 'FAQs' : 'no FAQs'}.</p>
            </div>
          )}
        </div>
      )}
    </motion.div>
  );
}
