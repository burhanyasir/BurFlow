import { useRef, useCallback, useId } from 'react';
import { motion, AnimatePresence, useReducedMotion } from 'framer-motion';
import { cn } from '../../utils/cn';
import { useFocusTrap } from '../../hooks/useFocusTrap';
import { useBodyScrollLock } from '../../hooks/useBodyScrollLock';
import { useKeyboard } from '../../hooks/useKeyboard';
import { dialogNameAttrs, dialogHasTitle, dialogHasDescription, dialogCloseLabel } from '../../hooks/dialogCore';

const fadeOnly = { hidden: { opacity: 0 }, visible: { opacity: 1 }, exit: { opacity: 0 } };

export interface DrawerProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  description?: string;
  children: React.ReactNode;
  side?: 'left' | 'right';
  size?: 'sm' | 'md' | 'lg';
  className?: string;
}

const sizeStyles = { sm: 'max-w-sm', md: 'max-w-md', lg: 'max-w-lg' };
const sideVariants = {
  left: { hidden: { x: '-100%' }, visible: { x: 0, transition: { type: 'spring' as const, damping: 25, stiffness: 300 } }, exit: { x: '-100%', transition: { duration: 0.2 } } },
  right: { hidden: { x: '100%' }, visible: { x: 0, transition: { type: 'spring' as const, damping: 25, stiffness: 300 } }, exit: { x: '100%', transition: { duration: 0.2 } } }
};

export function Drawer({ open, onClose, title, description, children, side = 'right', size = 'md', className }: DrawerProps) {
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
        <div className="fixed inset-0 z-50 flex">
          <motion.div className="fixed inset-0 bg-black/50 backdrop-blur-sm" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={handleBackdropClick} />
          <motion.div
            ref={contentRef}
            role="dialog"
            aria-modal="true"
            {...dialogNameAttrs(title, description, titleId, descriptionId)}
            tabIndex={-1}
            className={cn(
              'relative h-full w-full bg-white shadow-xl overflow-y-auto',
              side === 'right' ? 'ml-auto' : 'mr-auto',
              sizeStyles[size],
              className
            )}
            variants={reduceMotion ? fadeOnly : sideVariants[side]}
            initial="hidden"
            animate="visible"
            exit="exit"
          >
            <div className="flex items-center justify-between px-6 py-4 border-b border-[var(--color-neutral-200)]">
              <div>
                {dialogHasTitle(title) && <h2 id={titleId} className="text-lg font-semibold text-[var(--color-neutral-900)]">{title}</h2>}
                {dialogHasDescription(description) && <p id={descriptionId} className="text-sm text-[var(--color-neutral-500)] mt-0.5">{description}</p>}
              </div>
              <button onClick={onClose} className="p-1 rounded-md text-[var(--color-neutral-500)] hover:text-[var(--color-neutral-900)] hover:bg-[var(--color-neutral-50)] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-neutral-900)]" aria-label={dialogCloseLabel('drawer', title)}>
                <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true" focusable="false"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>
            <div className="p-6">{children}</div>
          </motion.div>
        </div>
      )}
    </AnimatePresence>
  );
}
