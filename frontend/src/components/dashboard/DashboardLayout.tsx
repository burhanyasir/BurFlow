import { type ReactNode } from 'react';
import { DashShell } from '../dash/shell';

/**
 * Thin wrapper over DashShell, which owns the real navigation
 * (kind-aware sidebar/mobile bar, bell, search). This layout used
 * to accept per-page nav/handler props and silently discard them,
 * so those nav lists never rendered and maintainers believed
 * pages controlled the nav. The props are gone: pages render
 * content, the shell renders chrome.
 */
export interface DashboardLayoutProps {
  children?: ReactNode;
  className?: string;
}

export function DashboardLayout({ children, className }: DashboardLayoutProps) {
  return <DashShell className={className}>{children}</DashShell>;
}
