import {
  cloneElement,
  createContext,
  isValidElement,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactElement,
  type ReactNode,
} from 'react';
import { AnimatePresence, motion } from 'framer-motion';
import { cn } from '../../utils/cn';
import { useClickOutside } from '../../hooks/useClickOutside';
import { menuOpenEnabledIndex, nextEnabledMenuIndex } from '../../hooks/menuKeyboardCore';
import { type Position } from '../../types';
import { scaleIn } from '../../utils/motion';

export interface PopoverProps {
  trigger: ReactNode;
  children: ReactNode;
  position?: Position;
  align?: 'start' | 'center' | 'end';
  className?: string;
  contentClassName?: string;
}

const positionStyles: Record<Position, string> = {
  top: 'bottom-full left-1/2 -translate-x-1/2 mb-2',
  bottom: 'top-full left-1/2 -translate-x-1/2 mt-2',
  left: 'right-full top-1/2 -translate-y-1/2 mr-2',
  right: 'left-full top-1/2 -translate-y-1/2 ml-2'
};

// Lets PopoverItem close its own popover on select (team4 2026-12-23:
// before this, selecting an item left the menu open and focus on an
// item the user was done with). Null outside a Popover: item is inert
// beyond its own onClick, as before.
const PopoverCloseContext = createContext<(() => void) | null>(null);

// APG menu-button pattern, same contract as Dropdown: trigger
// ArrowDown/Up opens onto first/last enabled menuitem, arrows/Home/End
// move skipping disabled, Escape/select return focus to the trigger,
// Tab closes and tabs onward from the trigger. Items are read from the
// DOM because children are caller-composed. The caller's trigger
// element receives the menu props directly — wrapping it in another
// <button> nested interactive elements.
export function Popover({ trigger, children, position = 'bottom', className, contentClassName }: PopoverProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const pendingFocusRef = useRef<number | null>(null);
  const rawId = useId().replace(/:/g, '');
  const id = `popover-${rawId}`;
  const triggerId = `${id}-trigger`;
  useClickOutside(ref, () => setOpen(false), open);

  const focusTrigger = () => {
    ref.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus();
  };

  const menuItems = (): HTMLButtonElement[] =>
    menuRef.current
      ? [...menuRef.current.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
      : [];

  const closeAndRestore = () => {
    setOpen(false);
    focusTrigger();
  };

  const onRootKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'Escape' && open) {
      e.preventDefault();
      setOpen(false);
      focusTrigger();
      return;
    }
    if (e.key === 'Tab' && open) {
      // No preventDefault: re-home to the trigger so the browser tabs
      // onward from there instead of from the unmounting menu item.
      setOpen(false);
      focusTrigger();
      return;
    }
    if (!open) {
      // Items are not mounted yet; enabled state is unknown until open,
      // so open first and let the effect focus the first/last item that
      // turns out enabled. Index is resolved post-mount below via a
      // sentinel: -2 = first enabled, -3 = last enabled.
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        pendingFocusRef.current = e.key === 'ArrowDown' ? -2 : -3;
        setOpen(true);
      }
      return;
    }
    const items = menuItems();
    const enabled = items.map((el) => !el.disabled);
    const activeIndex = items.indexOf(document.activeElement as HTMLButtonElement);
    const next = nextEnabledMenuIndex(e.key, activeIndex, enabled);
    if (next !== null) {
      e.preventDefault();
      items[next]?.focus();
    }
  };

  // Resolve the open-focus sentinel once items exist. menuOpenEnabledIndex
  // decides first-vs-last enabled from the real mounted items.
  useEffect(() => {
    if (!open || pendingFocusRef.current === null || pendingFocusRef.current >= 0) return;
    const key = pendingFocusRef.current === -2 ? 'ArrowDown' : 'ArrowUp';
    pendingFocusRef.current = null;
    const items = menuItems();
    const idx = menuOpenEnabledIndex(key, items.map((el) => !el.disabled));
    if (idx !== null) items[idx]?.focus();
  }, [open]);

  const triggerProps = {
    id: triggerId,
    'aria-haspopup': 'menu' as const,
    'aria-expanded': open,
    'aria-controls': id,
  };
  const triggerEl = isValidElement(trigger) ? (
    cloneElement(trigger as ReactElement<Record<string, unknown>>, {
      ...triggerProps,
      onClick: (e: ReactMouseEvent) => {
        (trigger as ReactElement<{ onClick?: (e: ReactMouseEvent) => void }>).props.onClick?.(e);
        setOpen((o) => !o);
      },
    })
  ) : (
    <button type="button" {...triggerProps} onClick={() => setOpen((o) => !o)} className="inline-flex">
      {trigger}
    </button>
  );

  return (
    <div ref={ref} className={cn('relative inline-flex', className)} onKeyDown={onRootKeyDown}>
      {triggerEl}
      <AnimatePresence>
        {open && (
          <motion.div
            ref={menuRef}
            id={id}
            role="menu"
            aria-labelledby={triggerId}
            className={cn('absolute z-40 min-w-[12rem] bg-white rounded-lg shadow-lg border border-[var(--color-neutral-200)] p-1', positionStyles[position], contentClassName)}
            variants={scaleIn}
            initial="hidden"
            animate="visible"
            exit="hidden"
          >
            <PopoverCloseContext.Provider value={closeAndRestore}>
              {children}
            </PopoverCloseContext.Provider>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

export function PopoverItem({ children, onClick, className, disabled }: { children: ReactNode; onClick?: () => void; className?: string; disabled?: boolean }) {
  const closeAndRestore = useContext(PopoverCloseContext);
  return (
    <button
      type="button"
      role="menuitem"
      tabIndex={-1}
      disabled={disabled}
      onClick={() => {
        closeAndRestore?.();
        onClick?.();
      }}
      className={cn('w-full text-left px-3 py-2 text-sm text-[var(--color-neutral-900)] rounded-md hover:bg-[var(--color-neutral-50)] transition-colors disabled:opacity-50 disabled:cursor-not-allowed', className)}
    >
      {children}
    </button>
  );
}
