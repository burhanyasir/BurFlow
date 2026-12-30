import type { ReactNode } from 'react';
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react';
import { cn } from '../../utils/cn';
import { progressAttrs } from '../../hooks/progressCore';
import { pathLabelSegments } from '../../lib/visitor-labels-core';

/**
 * Lightweight visual primitives for the owner dashboard.
 * One accent colour (brand green via `primary`), greys for the rest.
 * Every chart answers one plain question; numbers are always labelled
 * directly on the chart — no legends to decode.
 */

export function TrendChip({ current, previous, suffix = '' }: { current: number; previous?: number | null; suffix?: string }) {
  if (previous === null || previous === undefined) return null;
  const diff = current - previous;
  if (diff === 0) {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-semibold text-muted-foreground">
        <Minus className="size-3.5" aria-hidden="true" /> same as before
      </span>
    );
  }
  const up = diff > 0;
  return (
    <span className={cn('inline-flex items-center gap-1 text-xs font-semibold', up ? 'text-success' : 'text-destructive')}>
      {up ? <ArrowUpRight className="size-3.5" aria-hidden="true" /> : <ArrowDownRight className="size-3.5" aria-hidden="true" />}
      {up ? '+' : ''}{diff}{suffix} vs before
    </span>
  );
}

/** Big number an owner reads in one glance: value, plain label, trend. */
export function BigNumber({
  label, value, trend, onClick, children,
}: {
  label: string;
  value: string;
  trend?: ReactNode;
  onClick?: () => void;
  children?: ReactNode;
}) {
  const body = (
    <>
      <p className="text-[13px] font-medium text-muted-foreground">{label}</p>
      <p className="mt-1 font-display text-4xl font-bold tabular-nums tracking-tight">{value}</p>
      {trend ? <p className="mt-1.5">{trend}</p> : null}
      {children}
    </>
  );
  const base = 'min-w-0 rounded-3xl border border-hairline bg-surface p-5 shadow-soft sm:p-6';
  if (onClick) {
    return (
      <button type="button" onClick={onClick} aria-label={`${label}: ${value}`}
        className={cn(base, 'w-full text-left transition hover:-translate-y-0.5 hover:shadow-lift focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring')}>
        {body}
      </button>
    );
  }
  return <div className={base}>{body}</div>;
}

/** Vertical bars with day labels and values on top. */
export function DayBars({
  data, labels, height = 160, emptyText = 'No chats yet in this period.',
}: {
  data: number[];
  labels: string[];
  height?: number;
  emptyText?: string;
}) {
  const max = Math.max(...data, 0);
  if (max === 0) return <p className="py-8 text-center text-sm text-muted-foreground">{emptyText}</p>;
  return (
    <div>
      <div className="flex items-end gap-2 sm:gap-3" style={{ height }} role="img"
        aria-label={data.map((v, i) => `${labels[i]}: ${v}`).join(', ')}>
        {data.map((val, i) => (
          <div key={i} className="flex min-w-0 flex-1 flex-col items-center justify-end gap-1.5" style={{ height: '100%' }}>
            <span className="text-xs font-bold tabular-nums">{val > 0 ? val : ''}</span>
            <div
              className={cn('w-full max-w-12 rounded-t-xl motion-safe:transition-all motion-safe:duration-500', i === data.length - 1 ? 'bg-primary' : 'bg-primary/35')}
              style={{ height: `${Math.max((val / max) * 78, val > 0 ? 3 : 0)}%` }}
            />
          </div>
        ))}
      </div>
      <div className="mt-2 flex gap-2 sm:gap-3">
        {labels.map((l, i) => (
          <span key={i} className="min-w-0 flex-1 truncate text-center text-[11px] text-muted-foreground">{l}</span>
        ))}
      </div>
    </div>
  );
}

/** Horizontal bars: label left, bar middle, number right. For top lists + funnel. */
export function HBar({ label, value, max, display, muted = false, pathLabel = false }: {
  label: string; value: number; max: number; display?: string; muted?: boolean;
  /** Label is a URL path / journey, not prose: pin the container LTR
   *  (URL segment order) and isolate each segment in <bdi>, so an
   *  Arabic multi-segment path or Arabic→Arabic journey cannot
   *  visually reverse (fe0453). Prose labels get one <bdi> with
   *  first-strong direction instead — never forced LTR. */
  pathLabel?: boolean;
}) {
  // Label+number are adjacent text and the track is a labelled img;
  // core clamp keeps value>max/negative/NaN width out (team4 1832).
  const pct = Math.round(progressAttrs(value, max, undefined, true).pct ?? 0);
  return (
    <div className="flex items-center gap-3">
      <span className="min-w-0 flex-1 truncate text-sm sm:w-44 sm:flex-none" title={label}
        dir={pathLabel ? 'ltr' : undefined}>
        {pathLabel
          ? pathLabelSegments(label).map((seg, i) => (seg.separator
            ? <span key={i}>{seg.text}</span>
            : <bdi key={i}>{seg.text}</bdi>))
          : <bdi>{label}</bdi>}
      </span>
      <div className="h-3 min-w-16 flex-1 overflow-hidden rounded-full bg-surface-2" role="img" aria-label={`\u2068${label}\u2069: ${display ?? value}`}>
        <div aria-hidden className={cn('h-full rounded-full motion-safe:transition-all motion-safe:duration-500', muted ? 'bg-primary/35' : 'bg-primary')} style={{ width: `${pct}%` }} />
      </div>
      <span className="min-w-14 shrink-0 whitespace-nowrap text-right text-sm font-bold tabular-nums">{display ?? value}</span>
    </div>
  );
}

/** Donut for one percentage: coverage, plan mix share, etc. */
export function Donut({ percent, label, sub, size = 132 }: {
  percent: number | null; label: string; sub?: string; size?: number;
}) {
  const r = 52;
  const c = 2 * Math.PI * r;
  const p = percent === null ? 0 : Math.min(100, Math.max(0, percent));
  return (
    <div className="flex flex-col items-center text-center">
      <div className="relative" style={{ width: size, height: size }} role="img"
        aria-label={percent === null ? `${label}: not measured yet` : `${label}: ${Math.round(p)}%`}>
        <svg viewBox="0 0 120 120" className="size-full -rotate-90">
          <circle cx="60" cy="60" r={r} fill="none" strokeWidth="11" className="stroke-surface-2" />
          <circle cx="60" cy="60" r={r} fill="none" strokeWidth="11" strokeLinecap="round"
            className="stroke-primary motion-safe:transition-all motion-safe:duration-700"
            strokeDasharray={c} strokeDashoffset={c - (p / 100) * c} />
        </svg>
        <span className="absolute inset-0 grid place-items-center font-display text-3xl font-bold tabular-nums">
          {percent === null ? '—' : `${Math.round(p)}%`}
        </span>
      </div>
      <p className="mt-3 text-sm font-semibold">{label}</p>
      {sub ? <p className="mt-0.5 max-w-52 text-xs text-muted-foreground">{sub}</p> : null}
    </div>
  );
}

/** Thin progress bar with label + numbers, e.g. plan usage, setup. */
export function UsageBar({ label, used, total, display }: {
  label: string; used: number; total: number; display?: string;
}) {
  const pct = Math.round(progressAttrs(used, total, undefined, true).pct ?? 0);
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <p className="text-sm font-medium"><bdi>{label}</bdi></p>
        <p className="text-sm font-bold tabular-nums">{display ?? `${used.toLocaleString()} / ${total.toLocaleString()}`}</p>
      </div>
      <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-surface-2" role="img" aria-label={`${label}: ${pct}% used`}>
        <div aria-hidden className={cn('h-full rounded-full motion-safe:transition-all motion-safe:duration-500', pct >= 90 ? 'bg-destructive' : 'bg-primary')} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
