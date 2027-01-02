import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Building2, ChevronDown, Check, Loader2 } from 'lucide-react';
import { useAuth } from '../../lib/auth-context';
import { authClient } from '../../lib/auth-client';
import { cn } from '../../utils/cn';
import { menuOpenEnabledIndex, nextEnabledMenuIndex } from '../../hooks/menuKeyboardCore';

interface WorkspaceEntry {
  id: string;
  name: string;
  slug: string;
  kind: 'current' | 'parent' | 'child' | 'owned';
}

export function WorkspaceSwitcher() {
  const { user, tenant, switchWorkspace, switchToWorkspace } = useAuth();
  const [entries, setEntries] = useState<WorkspaceEntry[] | null>(null);
  const [open, setOpen] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const pendingFocusRef = useRef<number | null>(null);
  const rawId = useId().replace(/:/g, '');
  const menuId = `workspace-menu-${rawId}`;

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    // Owned/member workspaces (/auth/me) AND agency parent/children:
    // the agency list alone hid a second owned business entirely, so
    // an owner landed in the wrong workspace with no way to switch
    // (WagBreeze vs Dantal, 2027-01-01). Either source failing still
    // shows the other; current workspace always listed first.
    Promise.allSettled([authClient.getMe(), authClient.listAgencyWorkspaces()])
      .then(([me, agency]) => {
        if (cancelled) return;
        const list: WorkspaceEntry[] = [];
        const seen = new Set<string>();
        const push = (e: WorkspaceEntry) => {
          if (!e.id || seen.has(e.id)) return;
          seen.add(e.id);
          list.push(e);
        };
        if (tenant) push({ id: tenant.id, name: tenant.name, slug: tenant.slug, kind: 'current' });
        if (me.status === 'fulfilled') {
          for (const t of me.value.tenants || []) push({ id: t.id, name: t.name, slug: t.slug, kind: 'owned' });
        }
        if (agency.status === 'fulfilled') {
          if (agency.value.parent) push({ ...agency.value.parent, kind: 'parent' });
          for (const w of agency.value.workspaces) push({ ...w, kind: 'child' });
        }
        setEntries(list);
      })
      .catch(() => { if (!cancelled) setEntries([]); });
    return () => { cancelled = true; };
  }, [user, tenant]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  useEffect(() => {
    if (!open || pendingFocusRef.current === null) return;
    itemRefs.current[pendingFocusRef.current]?.focus();
    pendingFocusRef.current = null;
  }, [open]);

  if (!tenant || !entries || entries.length <= 1) return null;

  const handleSelect = async (id: string) => {
    if (switching) return;
    if (id === tenant.id) {
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    setSwitching(true);
    setError(null);
    try {
      // Owned/member workspaces switch via rescope; agency children
      // the caller is not a member of fall back to the agency switch.
      try {
        await switchToWorkspace(id);
      } catch {
        await switchWorkspace(id);
      }
      window.location.reload();
    } catch {
      setError('Failed to switch workspace');
      setSwitching(false);
    }
  };

  // APG menu-button pattern (team4 2026-12-23): before this the list
  // had no menu semantics at all — no arrow keys, no Escape, current
  // workspace only bold + check icon, and the trigger aria-label hid
  // the visible tenant name from screen readers.
  const onRootKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'Escape' && open) {
      e.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (e.key === 'Tab' && open) {
      // No preventDefault: re-home to the trigger so the browser tabs
      // onward from there instead of from the unmounting menu item.
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    const enabled = entries.map(() => !switching);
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

  return (
    <div ref={ref} className="relative" onKeyDown={onRootKeyDown}>
      <button
        type="button"
        ref={triggerRef}
        onClick={() => setOpen(o => !o)}
        disabled={switching}
        aria-label={`Switch workspace, currently \u2068${tenant.name}\u2069`}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-controls={menuId}
        className="flex h-10 items-center gap-2 rounded-full border border-hairline bg-surface px-3.5 text-sm text-foreground transition hover:border-border-strong hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60"
      >
        <Building2 className="h-4 w-4 text-muted-foreground" />
        <span className="max-w-[150px] truncate font-medium">{tenant.name}</span>
        {switching
          ? <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" />
          : <ChevronDown className={cn('h-3.5 w-3.5 text-muted-foreground transition', open && 'rotate-180')} />}
      </button>

      {open && (
        <div id={menuId} role="menu" aria-label="Switch workspace" className="absolute start-0 top-full z-40 mt-2 w-64 rounded-3xl border border-hairline bg-surface shadow-soft p-1.5 shadow-lift">
          {error && <p role="alert" className="px-2 py-1.5 text-xs text-destructive">{error}</p>}
          <div className="max-h-72 overflow-y-auto">
            {entries.map((entry, i) => (
              <button
                key={entry.id}
                type="button"
                ref={(el) => { itemRefs.current[i] = el; }}
                role="menuitemradio"
                aria-checked={entry.kind === 'current'}
                tabIndex={-1}
                onClick={() => handleSelect(entry.id)}
                className="flex w-full items-center justify-between gap-2 rounded-xl px-2.5 py-2 text-start text-sm transition hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex min-w-0 flex-col items-start">
                  <span className={cn('truncate font-medium', entry.kind === 'current' ? 'text-foreground' : 'text-muted-foreground')}>
                    {entry.name}
                  </span>
                  <span className="text-xs text-muted-foreground/70">
                    {entry.kind === 'parent' ? 'Agency workspace' : entry.kind === 'child' ? 'Client workspace' : entry.kind === 'owned' ? 'Your workspace' : entry.slug}
                  </span>
                </span>
                {entry.kind === 'current' && <Check className="h-4 w-4 shrink-0 text-primary" />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
