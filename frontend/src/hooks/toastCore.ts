// Pure live-region / timing decisions for toasts, kept DOM-free so they
// are unit-testable without rendering — same split as menuKeyboardCore.
// The component owns timers and focus(); this only decides role, how
// long a toast may stay, and where focus re-homes (team4 2026-12-23).

import type { FeedbackVariant } from '../types';

/**
 * Live role for a toast message. Error/warning interrupt (role="alert"
 * is assertive); success/info wait their turn (role="status" is
 * polite). Before this every toast was role="alert" inside an
 * aria-live="polite" container, so "Saved" interrupted a screen reader
 * exactly like a failure, with conflicting politeness on top.
 */
export function toastLiveRole(variant: FeedbackVariant): 'alert' | 'status' {
  return variant === 'error' || variant === 'warning' ? 'alert' : 'status';
}

/**
 * Auto-dismiss delay in ms, or null when the toast must stay until the
 * user dismisses it. Error/warning persist: the toast is often the
 * only failure feedback, and a flat 5s made long errors vanish unread
 * (WCAG 2.2.1 timing). Success/info keep at least the old 5s and scale
 * with message length (~55 chars per extra 2.5s of reading time),
 * bounded at 20s; hover/focus pause is the component's job.
 */
export function toastDurationMs(message: string, variant: FeedbackVariant): number | null {
  if (variant === 'error' || variant === 'warning') return null;
  const reading = 5000 + Math.max(0, message.length - 40) * 45;
  return Math.min(20000, Math.round(reading));
}

/**
 * Dismiss-button label naming its own toast, so stacked toasts do not
 * present several identical "Dismiss" buttons to AT or voice control.
 * Message is FSI/PDI-isolated (fe0953): an RTL name inside it must not
 * pull the fixed English head into its run and reorder the label.
 */
export function toastDismissLabel(message: string): string {
  return `Dismiss notification: \u2068${message}\u2069`;
}

/**
 * Index (into the remaining toasts) to re-home focus to when the toast
 * holding focus is removed — manually or by its timer. The toast that
 * slid into the old slot takes focus, clamped to the new last; null
 * when none remain (caller re-homes to the notifications region) or
 * when nothing was focused (never invent a target / steal focus).
 */
export function toastRehomeIndex(prevIndex: number, nextCount: number): number | null {
  if (prevIndex < 0 || nextCount <= 0) return null;
  return Math.min(prevIndex, nextCount - 1);
}

/** Blank messages never become a toast: an empty role="alert" announces
 * nothing and its Dismiss button dismisses nothing (e.g. an Error with
 * an empty message reaching a caller). */
export function toastIsBlank(message: string): boolean {
  return message.trim() === '';
}

/**
 * Index of an existing toast an identical message+variant should
 * coalesce into, or -1. Error/warning toasts persist until dismissed,
 * so repeating the same failing action otherwise stacks unbounded
 * identical alerts — each re-interrupting AT, each Dismiss label the
 * same. Same words at a different severity are a different
 * announcement and never merge; surrounding whitespace is ignored.
 */
export function toastCoalesceIndex(
  existing: ReadonlyArray<{ message: string; variant: FeedbackVariant }>,
  message: string,
  variant: FeedbackVariant,
): number {
  const wanted = message.trim();
  return existing.findIndex(t => t.variant === variant && t.message.trim() === wanted);
}

/**
 * Live/visual text for a toast, with its repeat count. The count is
 * what makes coalescing honest: the live node's text changes, so AT
 * hears the repeat instead of the second failure being swallowed
 * silently. Count 1 (or garbage) renders the message unchanged.
 */
export function toastDisplayMessage(message: string, count: number): string {
  if (!Number.isFinite(count) || count <= 1) return message;
  return `${message} (repeated ${Math.floor(count)} times)`;
}
