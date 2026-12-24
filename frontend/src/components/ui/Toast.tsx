import { createContext, useContext, useState, useCallback, useEffect, useRef, type ReactNode } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { cn } from '../../utils/cn';
import { type FeedbackVariant } from '../../types';
import { toastLiveRole, toastDurationMs, toastDismissLabel, toastRehomeIndex, toastIsBlank, toastCoalesceIndex, toastDisplayMessage } from '../../hooks/toastCore';

interface Toast {
  id: string;
  message: string;
  variant: FeedbackVariant;
  /** How many identical message+variant adds coalesced into this toast. */
  count: number;
}

interface ToastContextValue {
  addToast: (message: string, variant?: FeedbackVariant) => void;
  removeToast: (id: string) => void;
}

const ToastContext = createContext<ToastContextValue | undefined>(undefined);

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}

const toastVariants: Record<FeedbackVariant, string> = {
  success: 'bg-[var(--color-success-500)] border-[var(--color-success-500)] text-[white]',
  warning: 'bg-[var(--color-warning-500)] border-[var(--color-warning-500)] text-[white]',
  error: 'bg-[var(--color-error-500)] border-[var(--color-error-500)] text-[white]',
  info: 'bg-white border-[var(--color-neutral-200)] text-[var(--color-neutral-900)] shadow-lg'
};

const icons: Record<FeedbackVariant, string> = {
  success: 'M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z',
  warning: 'M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z',
  error: 'M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z',
  info: 'M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z'
};

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastsRef = useRef<Toast[]>([]);
  const timersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const hoveredRef = useRef(new Set<string>());
  const focusedRef = useRef(new Set<string>());
  const regionRef = useRef<HTMLDivElement>(null);
  const reduceMotion = useReducedMotion();

  const clearTimer = useCallback((id: string) => {
    const timer = timersRef.current.get(id);
    if (timer) clearTimeout(timer);
    timersRef.current.delete(id);
  }, []);

  const removeToast = useCallback((id: string) => {
    clearTimer(id);
    hoveredRef.current.delete(id);
    focusedRef.current.delete(id);
    const prev = toastsRef.current;
    const prevIndex = prev.findIndex(t => t.id === id);
    const next = prev.filter(t => t.id !== id);
    toastsRef.current = next;
    setToasts(next);
    // If focus was inside the removed toast (its Dismiss button), the
    // unmount would drop focus to <body> and restart the keyboard user
    // at the top of the page. Re-home to the toast that slid into the
    // slot, or to the labelled region when none remain. Focus that was
    // elsewhere is never touched.
    const region = regionRef.current;
    const active = document.activeElement as HTMLElement | null;
    const wasFocused = !!region && !!active && active !== document.body
      && active.closest('[data-toast-id]')?.getAttribute('data-toast-id') === id;
    if (wasFocused && region) {
      const targetIndex = toastRehomeIndex(prevIndex, next.length);
      requestAnimationFrame(() => {
        if (targetIndex !== null) {
          region.querySelector<HTMLElement>(`[data-toast-id="${next[targetIndex].id}"] button`)?.focus();
        } else {
          region.focus();
        }
      });
    }
  }, [clearTimer]);

  const schedule = useCallback((toast: Toast) => {
    clearTimer(toast.id);
    const duration = toastDurationMs(toast.message, toast.variant);
    if (duration === null) return; // error/warning: until dismissed
    timersRef.current.set(toast.id, setTimeout(() => removeToast(toast.id), duration));
  }, [clearTimer, removeToast]);

  const pause = useCallback((id: string) => clearTimer(id), [clearTimer]);

  const resume = useCallback((toast: Toast) => {
    // Only restart once neither hover nor focus is holding the toast.
    if (!hoveredRef.current.has(toast.id) && !focusedRef.current.has(toast.id)) schedule(toast);
  }, [schedule]);

  const addToast = useCallback((message: string, variant: FeedbackVariant = 'info') => {
    if (toastIsBlank(message)) return; // empty alert announces/dismisses nothing
    // Identical message+variant coalesces into the existing toast:
    // error/warning persist until dismissed, so repeating a failing
    // action otherwise stacks unbounded identical alerts with identical
    // Dismiss labels. Same id, so focus on its Dismiss is never
    // unmounted; the repeat count in the live text re-announces it.
    const existingIndex = toastCoalesceIndex(toastsRef.current, message, variant);
    if (existingIndex >= 0) {
      const existing = toastsRef.current[existingIndex];
      const updated: Toast = { ...existing, count: existing.count + 1 };
      const next = [...toastsRef.current];
      next[existingIndex] = updated;
      toastsRef.current = next;
      setToasts(next);
      // Restart the auto-dismiss clock for the repeat — unless hover or
      // focus is holding the toast (resume checks both sets).
      resume(updated);
      return;
    }
    const toast: Toast = { id: Math.random().toString(36).slice(2), message, variant, count: 1 };
    toastsRef.current = [...toastsRef.current, toast];
    setToasts(toastsRef.current);
    schedule(toast);
  }, [schedule, resume]);

  useEffect(() => () => {
    timersRef.current.forEach(clearTimeout);
    timersRef.current.clear();
  }, []);

  return (
    <ToastContext.Provider value={{ addToast, removeToast }}>
      {children}
      {/* Labelled region, NOT a live region: each message carries its
          own role (alert/status per variant). The old polite live
          wrapper around assertive children gave conflicting/double
          announcements, and aria-label on a generic div was ignored.
          tabIndex -1 only so focus can re-home here when the last
          focused toast is dismissed — never a Tab stop. */}
      <div
        ref={regionRef}
        role="region"
        aria-label="Notifications"
        tabIndex={-1}
        className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-sm focus:outline-none"
      >
        <AnimatePresence>
          {toasts.map(t => (
            <motion.div
              key={t.id}
              data-toast-id={t.id}
              initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 20, scale: 0.95 }}
              animate={reduceMotion ? { opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
              exit={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -20, scale: 0.95 }}
              className={cn('flex items-center gap-3 px-4 py-3 rounded-lg border shadow-sm', toastVariants[t.variant])}
              onMouseEnter={() => { hoveredRef.current.add(t.id); pause(t.id); }}
              onMouseLeave={() => { hoveredRef.current.delete(t.id); resume(t); }}
              onFocus={() => { focusedRef.current.add(t.id); pause(t.id); }}
              onBlur={() => { focusedRef.current.delete(t.id); resume(t); }}
            >
              <svg aria-hidden="true" focusable="false" className="h-5 w-5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={icons[t.variant]} /></svg>
              {/* Live node is the message only — the Dismiss button stays
                  outside it, so interactive content is not inside an
                  alert and its label is not read as part of the message. */}
              <p role={toastLiveRole(t.variant)} aria-atomic="true" className="text-sm flex-1">{toastDisplayMessage(t.message, t.count)}</p>
              <button
                type="button"
                onClick={() => removeToast(t.id)}
                className="grid size-6 shrink-0 place-items-center opacity-60 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current rounded transition-opacity"
                aria-label={toastDismissLabel(t.message)}
              >
                <svg aria-hidden="true" focusable="false" className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </motion.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
}
