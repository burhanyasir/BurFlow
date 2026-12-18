import { Search, Bell } from 'lucide-react';
import { useState } from 'react';
import { cn } from '../../utils/cn';

export interface DashboardTopbarProps {
  breadcrumb?: React.ReactNode;
  searchPlaceholder?: string;
  onSearch?: (query: string) => void;
  notificationCount?: number;
  onNotificationsClick?: () => void;
  userName?: string;
  className?: string;
  workspaceSwitcher?: React.ReactNode;
}

export function DashboardTopbar({
  breadcrumb, searchPlaceholder = 'Search conversations, documents...', onSearch, notificationCount, onNotificationsClick, className, workspaceSwitcher,
}: DashboardTopbarProps) {
  const [searchOpen] = useState(false);
  const [searchValue, setSearchValue] = useState('');

  return (
    <header className={cn('sticky top-0 z-30 flex h-16 items-center justify-between border-b border-hairline bg-background/80 px-4 backdrop-blur-2xl lg:px-6', className)}>
      <div className="flex items-center gap-4 min-w-0">
        {workspaceSwitcher}
        {breadcrumb && <div className="min-w-0">{breadcrumb}</div>}
      </div>

      <div className="flex items-center gap-2">
        {/* Search */}
        <div className={cn('hidden items-center lg:flex', searchOpen && 'flex')}>
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <input
              value={searchValue}
              onChange={(e) => { setSearchValue(e.target.value); onSearch?.(e.target.value); }}
              placeholder={searchPlaceholder}
              aria-label={searchPlaceholder}
              className="h-10 w-56 rounded-full border border-hairline bg-surface pl-9 pr-9 text-sm text-foreground placeholder:text-muted-foreground transition focus:w-72 focus:border-primary/40 focus:outline-none focus:ring-2 focus:ring-ring/40"
            />
            <kbd className="absolute right-2.5 top-1/2 hidden -translate-y-1/2 rounded-md border border-hairline bg-surface-2/80 px-1.5 text-[10px] text-muted-foreground/60 lg:inline">/</kbd>
          </div>
        </div>

        {/* Notifications */}
        <button
          onClick={onNotificationsClick}
          className="relative inline-flex size-9 items-center justify-center rounded-full border border-hairline bg-surface text-muted-foreground transition hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          aria-label="Notifications"
        >
          <Bell className="h-4 w-4" />
          {notificationCount && notificationCount > 0 ? (
            <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-[16px] items-center justify-center rounded-full bg-primary px-1 text-[9px] font-semibold tabular-nums text-primary-foreground">
              {notificationCount > 99 ? '99+' : notificationCount}
            </span>
          ) : null}
        </button>
      </div>
    </header>
  );
}
