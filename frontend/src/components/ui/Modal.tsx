import { useRef, useCallback, useId } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { cn } from '../../utils/cn';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useBodyScrollLock } from '../../hooks/useBodyScrollLock';
import { useKeyboard } from '../../hooks/useKeyboard';
import { modalOverlay, modalContent } from '../../utils/motion';
import { dialogNameAttrs, dialogHasTitle, dialogHasDescription, dialogCloseLabel } from '../../hooks/dialogCore';

const fadeOnly = { hidden: { opacity: 0 }, visible: { opacity: 1 }, exit: { opacity: 0 } };

export interface ModalProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  description?: string;
  children: React.ReactNode;
  size?: 'sm' | 'md' | 'lg' | 'xl' | 'full';
  className?: string;
}

const sizeStyles = {
  sm: 'max-w-sm',
  md: 'max-w-md',
  lg: 'max-w-lg',
  xl: 'max-w-xl',
  full: 'max-w-4xl'
};

export function Modal({ open, onClose, title, description, children, size = 'md', className }: ModalProps) {
  const contentRef = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const descriptionId = useId();
  const reduceMotion = useReducedMotion();
  useFocusTrap(contentRef, open);
  useKeyboard('Escape', onClose, open);

  const handleBackdropClick = useCallback((e: React.MouseEvent) => {
    if (e.target === e.currentTarget) onClose();
  }, [onClose]);

  useBodyScrollLock(open);

  return (
    <AnimatePresence>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <motion.div className="fixed inset-0 bg-black/50 backdrop-blur-sm" variants={modalOverlay} initial="hidden" animate="visible" exit="exit" onClick={handleBackdropClick} />
          <motion.div
            ref={contentRef}
            role="dialog"
            aria-modal="true"
            {...dialogNameAttrs(title, description, titleId, descriptionId)}
            tabIndex={-1}
            className={cn(
              'relative w-full bg-white rounded-xl shadow-xl max-h-[85vh] overflow-y-auto',
              sizeStyles[size],
              className
            )}
            variants={reduceMotion ? fadeOnly : modalContent}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            {(dialogHasTitle(title) || dialogHasDescription(description)) ? (
              <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--color-neutral-200)]">
                <div>
                  {dialogHasTitle(title) && <h2 id={titleId} className="text-lg font-semibold text-[var(--color-neutral-900)]">{title}</h2>}
                  {dialogHasDescription(description) && <p id={descriptionId} className="text-sm text-[var(--color-neutral-500)] mt-0.5">{description}</p>}
                </div>
                <button onClick={onClose} className="p-1 rounded-md text-[var(--color-neutral-500)] hover:text-[var(--color-neutral-900)] hover:bg-[var(--color-neutral-50)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-neutral-900)]" aria-label={dialogCloseLabel('modal', title)}>
                  <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true" focusable="false"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                </button>
              </div>
            ) : (
              <div className="flex justify-end px-4 pt-4">
                <button onClick={onClose} className="p-1 rounded-md text-[var(--color-neutral-500)] hover:text-[var(--color-neutral-900)] hover:bg-[var(--color-neutral-50)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-neutral-900)]" aria-label={dialogCloseLabel('modal', title)}>
                  <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true" focusable="false"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                </button>
              </div>
            )}
            <div className="p-6">{children}</div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
