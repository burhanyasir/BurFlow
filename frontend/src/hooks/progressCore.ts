// Pure progressbar-attribute decisions for ui/Progress (team4 2026-12-23).
// Callers pass value={-1} for indeterminate work (onboarding crawl/upload);
// ARIA expresses indeterminate by OMITTING aria-valuenow — a raw -1 is below
// aria-valuemin and invalid. Determinate values clamp into 0..max so a
// value>max / broken max can never reach AT. A progressbar must have an
// accessible name, so a missing/blank label falls back to "Progress"
// (callers should pass a specific one). Callers with a richer reading
// ("30 of 100 conversations used") pass valueText; blank falls back to
// the percent, and indeterminate never carries a valuetext. Decorative
// instances (e.g. nested
// inside a button, whose children are presentational) get aria-hidden and
// no role at all.

export interface ProgressAttrs {
  role?: 'progressbar';
  'aria-label'?: string;
  'aria-valuemin'?: number;
  'aria-valuemax'?: number;
  'aria-valuenow'?: number;
  'aria-valuetext'?: string;
  'aria-hidden'?: true;
}

export interface ProgressState {
  indeterminate: boolean;
  /** 0..100 for determinate, null when indeterminate (never a fake 0%). */
  pct: number | null;
  attrs: ProgressAttrs;
}

export function progressAttrs(
  value: number,
  max: number = 100,
  label?: string,
  decorative?: boolean,
  valueText?: string,
): ProgressState {
  const safeMax = Number.isFinite(max) && max > 0 ? max : 100;
  const indeterminate = !Number.isFinite(value) || value < 0;
  if (decorative) {
    return { indeterminate, pct: indeterminate ? null : pctOf(value, safeMax), attrs: { 'aria-hidden': true } };
  }
  const name = label && label.trim() ? label.trim() : 'Progress';
  if (indeterminate) {
    return {
      indeterminate,
      pct: null,
      attrs: { role: 'progressbar', 'aria-label': name, 'aria-valuemin': 0, 'aria-valuemax': safeMax },
    };
  }
  const clamped = Math.min(Math.max(value, 0), safeMax);
  const pct = pctOf(clamped, safeMax);
  return {
    indeterminate,
    pct,
    attrs: {
      role: 'progressbar',
      'aria-label': name,
      'aria-valuemin': 0,
      'aria-valuemax': safeMax,
      'aria-valuenow': clamped,
      'aria-valuetext': valueText && valueText.trim() ? valueText.trim() : `${Math.round(pct)}%`,
    },
  };
}

function pctOf(value: number, max: number): number {
  return Math.min(Math.max((value / max) * 100, 0), 100);
}
