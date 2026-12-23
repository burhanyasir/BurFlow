// Refcounted body scroll lock (team4 2026-12-23).
// Dialogs/sheets nest (e.g. a Modal opened from the More sheet, or
// ExitIntent over a LeadCapture modal). Ad-hoc save/restore of
// body.style.overflow breaks then: the first closer restores '' while
// the other surface is still open (page scrolls behind it), and the
// last closer restores 'hidden' (page stuck unscrollable). One shared
// counter fixes both: first acquire saves + sets 'hidden', only the
// last release restores the saved value. Releases are idempotent and
// out-of-order safe.

export interface ScrollLockTarget {
  style: { overflow: string };
}

export function createBodyScrollLock(target: ScrollLockTarget) {
  let count = 0;
  let savedOverflow = '';
  return {
    acquire(): () => void {
      if (count === 0) {
        savedOverflow = target.style.overflow;
        target.style.overflow = 'hidden';
      }
      count += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        count = Math.max(0, count - 1);
        if (count === 0) target.style.overflow = savedOverflow;
      };
    },
    get count() {
      return count;
    },
  };
}

let shared: ReturnType<typeof createBodyScrollLock> | null = null;

/** Lock document.body scroll; returns an idempotent release function. */
export function lockBodyScroll(): () => void {
  if (typeof document === 'undefined' || !document.body) return () => {};
  if (!shared) shared = createBodyScrollLock(document.body);
  return shared.acquire();
}
