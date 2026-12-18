import { useState, useCallback, useRef, useEffect } from 'react';
import { cn } from '../../utils/cn';
import { Search, X } from 'lucide-react';

export interface DashboardSearchProps {
  value?: string;
  onChange?: (value: string) => void;
  placeholder?: string;
  debounceMs?: number;
  className?: string;
}

export function DashboardSearch({ value: externalValue, onChange, placeholder = 'Search...', debounceMs = 300, className }: DashboardSearchProps) {
  const [internalValue, setInternalValue] = useState(externalValue || '');
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const handleChange = useCallback((val: string) => {
    setInternalValue(val);
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => onChange?.(val), debounceMs);
  }, [onChange, debounceMs]);

  useEffect(() => {
    setInternalValue(externalValue || '');
  }, [externalValue]);

  return (
    <div className={cn('relative', className)}>
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
      <input
        value={internalValue}
        onChange={(e) => handleChange(e.target.value)}
        placeholder={placeholder}
        aria-label={placeholder}
        className="h-10 w-full rounded-full border border-hairline bg-surface pl-9 pr-9 text-sm text-foreground placeholder:text-muted-foreground transition focus:border-primary/40 focus:outline-none focus:ring-2 focus:ring-ring/40"
      />
      {internalValue && (
        <button
          onClick={() => handleChange('')}
          className="absolute right-1.5 top-1/2 grid size-7 -translate-y-1/2 place-items-center rounded-full text-muted-foreground transition hover:bg-surface-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="Clear search"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
