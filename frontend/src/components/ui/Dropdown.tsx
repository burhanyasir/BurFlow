import {
  cloneElement,
  isValidElement,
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
import { scaleIn } from '../../utils/motion';

export interface DropdownItem {
  label: string;
  value?: string;
  onClick?: () => void;
  disabled?: boolean;
  icon?: ReactNode;
  variant?: 'default' | 'danger';
}

export interface DropdownProps {
  trigger: ReactNode;
  items: DropdownItem[];
  align?: 'start' | 'end';
  className?: string;
}

// APG menu-button pattern (team4 2026-12-23): trigger ArrowDown/Up opens
// onto first/last enabled item, arrows/Home/End move skipping disabled,
// Escape/select return focus to the trigger, Tab closes and tabs onward
// from the trigger. The caller's trigger element receives the menu props
// directly — wrapping it in another <button> nested interactive elements.
export function Dropdown({ trigger, items, align = 'start', className }: DropdownProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const pendingFocusRef = useRef<number | null>(null);
  const rawId = useId().replace(/:/g, '');
  const id = `dropdown-${rawId}`;
  const triggerId = `${id}-trigger`;
  useClickOutside(ref, () => setOpen(false), open);

  const focusTrigger = () => {
    ref.current?.querySelector<HTMLElement>('[aria-haspopup="menu"]')?.focus();
  };

  useEffect(() => {
    if (!open || pendingFocusRef.current === null) return;
    itemRefs.current[pendingFocusRef.current]?.focus();
    pendingFocusRef.current = null;
  }, [open]);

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
    const enabled = items.map((item) => !item.disabled);
    if (!open) {
      const idx = menuOpenEnabledIndex(e.key, enabled);
      if (idx !== null) {
        e.preventDefault();
        pendingFocusRef.current = idx;
        setOpen(true);
      }
      return;
    }
    const activeIndex = itemRefs.current.indexOf(document.activeElement as HTMLButtonElement | null);
    const next = nextEnabledMenuIndex(e.key, activeIndex, enabled);
    if (next !== null) {
      e.preventDefault();
      itemRefs.current[next]?.focus();
    }
  };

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
          <motion.div id={id} role="menu" aria-labelledby={triggerId} className={cn('absolute z-40 top-full mt-1 min-w-[12rem] bg-white rounded-lg shadow-lg border border-[var(--color-neutral-200)] p-1', align === 'end' ? 'right-0' : 'left-0')} variants={scaleIn} initial="hidden" animate="visible" exit="hidden">
            {items.map((item, i) => (
              <button
                key={i}
                type="button"
                ref={(el) => { itemRefs.current[i] = el; }}
                role="menuitem"
                tabIndex={-1}
                disabled={item.disabled}
                onClick={() => {
                  setOpen(false);
                  focusTrigger();
                  item.onClick?.();
                }}
                className={cn(
                  'w-full flex items-center gap-2 px-3 py-2 text-sm rounded-md transition-colors',
                  item.variant === 'danger' ? 'text-[var(--color-error-500)] hover:bg-[var(--color-neutral-50)]' : 'text-[var(--color-neutral-900)] hover:bg-[var(--color-neutral-50)]',
                  item.disabled && 'opacity-50 cursor-not-allowed'
                )}
              >
                {item.icon && <span className="h-4 w-4">{item.icon}</span>}
                {item.label}
              </button>
            ))}
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
