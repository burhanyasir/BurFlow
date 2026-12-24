import { useId } from 'react';
import { cn } from '../../utils/cn';

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Visible text beside the switch; also its accessible name. */
  label?: string;
  /** Accessible name when the visible label lives outside this component. */
  ariaLabel?: string;
  /** Id of an element describing what the switch controls. */
  ariaDescribedBy?: string;
  disabled?: boolean;
  className?: string;
}

export function Switch({ checked, onChange, label, ariaLabel, ariaDescribedBy, disabled, className }: SwitchProps) {
  const id = useId();
  const labelId = `${id}-label`;
  return (
    <span className={cn('inline-flex min-h-6 items-center gap-2.5 group', disabled && 'opacity-50 cursor-not-allowed', className)}>
      <button
        id={id}
        role="switch"
        type="button"
        aria-checked={checked}
        aria-label={ariaLabel}
        aria-labelledby={!ariaLabel && label ? labelId : undefined}
        aria-describedby={ariaDescribedBy}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          'relative inline-flex h-6 w-11 shrink-0 rounded-full border-2 border-transparent transition-colors duration-200',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent-600)] focus-visible:ring-offset-2',
          checked ? 'bg-[var(--color-accent-600)]' : 'bg-[var(--color-neutral-200)]'
        )}
      >
        <span aria-hidden="true" className={cn(
          'pointer-events-none inline-block h-5 w-5 rounded-full bg-white shadow transform ring-0 transition duration-200',
          checked ? 'translate-x-5 rtl:-translate-x-5' : 'translate-x-0'
        )} />
      </button>
      {label && (
        <span
          id={labelId}
          className={cn('inline-flex min-h-6 items-center text-sm text-[var(--color-neutral-900)] select-none', !disabled && 'cursor-pointer')}
          onClick={() => { if (!disabled) onChange(!checked); }}
        >
          {label}
        </span>
      )}
    </span>
  );
}
