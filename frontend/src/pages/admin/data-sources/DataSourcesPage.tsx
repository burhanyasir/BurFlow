import { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { Card, CardContent, CardHeader, CardTitle } from '../../../components/ui/Card';
import { Badge } from '../../../components/ui/Badge';
import { Button } from '../../../components/ui/Button';
import { AppLayout } from '../../../layouts/AppLayout';
import type { SidebarItem } from '../../../layouts/Sidebar';
import { apiClient } from '../../../lib/api-client';

// API contract (backend): apiClient prefixes paths with API_BASE, which
// already includes the /api suffix, and adds the Bearer auth header.
//   GET    /api/data-sources            -> { sources: DataSource[] } (no secrets)
//   POST   /api/data-sources            { name, dialect, connectionString, allowlist, syncIntervalMinutes }
//   DELETE /api/data-sources/:id
//   POST   /api/data-sources/:id/test
//   POST   /api/data-sources/:id/sync   -> { synced, lastSyncAt, status }

interface AllowlistEntry {
  table: string;
  columns: string[];
}

interface DataSource {
  id: string;
  name: string;
  dialect: 'postgres' | 'mysql' | string;
  host: string | null;
  database: string | null;
  allowlist: AllowlistEntry[];
  syncIntervalMinutes: number;
  lastSyncAt: string | null;
  lastSyncStatus: string | null;
  lastSyncError: string | null;
}

interface SyncResult {
  synced?: number;
  lastSyncAt?: string | null;
  status?: string;
}

interface TestResult {
  ok?: boolean;
  success?: boolean;
  message?: string;
}

const NAV_ITEMS: SidebarItem[] = [
  { label: 'Dashboard', href: '/dashboard' },
  { label: 'Leads', href: '/dashboard/leads' },
  { label: 'Follow-ups', href: '/dashboard/followups' },
  { label: 'Conversations', href: '/dashboard/conversations' },
  { label: 'Analytics', href: '/dashboard/analytics' },
  { label: 'Knowledge', href: '/dashboard/knowledge' },
  { label: 'Data sources', href: '/dashboard/data-sources', active: true },
  { label: 'Onboarding', href: '/dashboard/onboarding' },
];

const inputClass =
  'w-full rounded-lg border border-[var(--color-neutral-200)] bg-[var(--color-neutral-0)] px-3 py-2 text-sm text-[var(--color-neutral-800)] outline-none focus:border-[var(--color-accent-600)] disabled:opacity-50';
const labelClass = 'block text-sm font-medium text-[var(--color-neutral-700)] mb-1';

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

function formatWhen(iso: string | null): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function statusBadge(source: DataSource) {
  const status = (source.lastSyncStatus || '').toLowerCase();
  if (!status) return <Badge variant="neutral" size="sm">Never synced</Badge>;
  if (['success', 'ok', 'completed', 'complete', 'synced'].includes(status)) {
    return <Badge variant="success" size="sm">Synced</Badge>;
  }
  if (['error', 'failed', 'failure'].includes(status)) {
    return <Badge variant="error" size="sm">Sync failed</Badge>;
  }
  if (['running', 'syncing', 'pending', 'in_progress'].includes(status)) {
    return <Badge variant="warning" size="sm">Syncing…</Badge>;
  }
  return <Badge variant="info" size="sm">{source.lastSyncStatus}</Badge>;
}

/** Parse "table: col1, col2" lines into the allowlist payload. */
function parseAllowlist(text: string): { allowlist: AllowlistEntry[]; error?: string } {
  const allowlist: AllowlistEntry[] = [];
  const seen = new Set<string>();
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const sep = line.indexOf(':');
    if (sep === -1) {
      return { allowlist: [], error: `Line "${line}" is missing a colon. Use the format: table: col1, col2` };
    }
    const table = line.slice(0, sep).trim();
    const columns = line
      .slice(sep + 1)
      .split(',')
      .map((c) => c.trim())
      .filter(Boolean);
    if (!table) return { allowlist: [], error: `Line "${line}" is missing a table name before the colon.` };
    if (columns.length === 0) return { allowlist: [], error: `Table "${table}" needs at least one column.` };
    if (seen.has(table)) return { allowlist: [], error: `Table "${table}" is listed more than once.` };
    seen.add(table);
    allowlist.push({ table, columns });
  }
  if (allowlist.length === 0) {
    return { allowlist: [], error: 'Add at least one table, one per line: table: col1, col2' };
  }
  return { allowlist };
}

export default function DataSourcesPage() {
  const navigate = useNavigate();
  const [sources, setSources] = useState<DataSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Add-source form
  const [name, setName] = useState('');
  const [dialect, setDialect] = useState<'postgres' | 'mysql'>('postgres');
  const [connectionString, setConnectionString] = useState('');
  const [allowlistText, setAllowlistText] = useState('');
  const [syncInterval, setSyncInterval] = useState('60');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [formSuccess, setFormSuccess] = useState<string | null>(null);

  // Per-source actions: `${id}:test` | `${id}:sync` | `${id}:delete`
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await apiClient.get<{ sources: DataSource[] }>('/data-sources');
      setSources(res.sources || []);
    } catch (err) {
      setLoadError(errorMessage(err, 'Could not load data sources.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const handleNavigate = (item: SidebarItem) => {
    if (item.href) navigate(item.href);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormSuccess(null);

    if (!name.trim()) return setFormError('Give the data source a name.');
    if (!connectionString.trim()) return setFormError('Paste the database connection string.');
    const { allowlist, error } = parseAllowlist(allowlistText);
    if (error) return setFormError(error);
    const syncIntervalMinutes = Number(syncInterval);
    if (!Number.isInteger(syncIntervalMinutes) || syncIntervalMinutes < 1) {
      return setFormError('Sync interval must be a whole number of minutes (at least 1).');
    }

    setSubmitting(true);
    try {
      await apiClient.post('/data-sources', {
        name: name.trim(),
        dialect,
        connectionString: connectionString.trim(),
        allowlist,
        syncIntervalMinutes,
      });
      // Never keep or show the connection string after a successful submit.
      setConnectionString('');
      setName('');
      setAllowlistText('');
      setSyncInterval('60');
      setFormSuccess('Data source added. Run a test or sync it now from the list below.');
      await load();
    } catch (err) {
      setFormError(errorMessage(err, 'Could not add the data source. Check the details and try again.'));
    } finally {
      setSubmitting(false);
    }
  };

  const runAction = async (
    source: DataSource,
    action: 'test' | 'sync' | 'delete',
    run: () => Promise<string>,
  ) => {
    setBusyAction(`${source.id}:${action}`);
    setActionMessage((prev) => {
      const next = { ...prev };
      delete next[source.id];
      return next;
    });
    try {
      const text = await run();
      setActionMessage((prev) => ({ ...prev, [source.id]: { ok: true, text } }));
    } catch (err) {
      setActionMessage((prev) => ({
        ...prev,
        [source.id]: { ok: false, text: errorMessage(err, `Could not ${action} this data source.`) },
      }));
    } finally {
      setBusyAction(null);
    }
  };

  const handleTest = (source: DataSource) =>
    runAction(source, 'test', async () => {
      const res = await apiClient.post<TestResult>(`/data-sources/${source.id}/test`);
      if (res && (res.ok === false || res.success === false)) {
        throw new Error(res.message || 'Connection test failed.');
      }
      return res?.message || 'Connection OK.';
    });

  const handleSync = (source: DataSource) =>
    runAction(source, 'sync', async () => {
      const res = await apiClient.post<SyncResult>(`/data-sources/${source.id}/sync`);
      await load();
      const count = typeof res?.synced === 'number' ? ` Synced ${res.synced} record${res.synced === 1 ? '' : 's'}.` : '';
      return `Sync finished.${count}`;
    });

  const handleDelete = (source: DataSource) =>
    runAction(source, 'delete', async () => {
      await apiClient.delete(`/data-sources/${source.id}`);
      setConfirmDeleteId(null);
      setSources((prev) => prev.filter((s) => s.id !== source.id));
      return 'Data source deleted.';
    });

  const isBusy = (source: DataSource, action: string) => busyAction === `${source.id}:${action}`;
  const anyBusy = (source: DataSource) => busyAction?.startsWith(`${source.id}:`) ?? false;

  return (
    <AppLayout sidebarItems={NAV_ITEMS} onNavigate={handleNavigate} workspaceName="Conversation Engine">
      <div className="space-y-6">
        <div>
          <h1 className="text-xl font-bold text-[var(--color-neutral-900)]">Data sources</h1>
          <p className="text-sm text-[var(--color-neutral-500)] mt-1">
            Connect a Postgres or MySQL database so your agent can answer from your own records.
            Only the tables and columns you allowlist are ever read.
          </p>
        </div>

        <Card>
          <CardHeader><CardTitle>Connected databases</CardTitle></CardHeader>
          <CardContent>
            {loading ? (
              <div className="space-y-3" aria-label="Loading data sources">
                {Array.from({ length: 3 }).map((_, i) => (
                  <div key={i} className="h-16 bg-[var(--color-neutral-50)] animate-pulse rounded-lg" />
                ))}
              </div>
            ) : loadError ? (
              <div className="py-6 text-center">
                <p className="text-sm text-[var(--color-error-500)]">{loadError}</p>
                <Button variant="secondary" size="sm" className="mt-3" onClick={load}>Try again</Button>
              </div>
            ) : sources.length === 0 ? (
              <p className="text-sm text-[var(--color-neutral-500)] py-8 text-center">
                No databases connected yet. Add your first one below.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-[var(--color-neutral-200)]">
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Source</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Tables</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Sync</th>
                      <th className="text-left py-2 font-medium text-[var(--color-neutral-500)]">Last sync</th>
                      <th className="text-right py-2 font-medium text-[var(--color-neutral-500)]">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {sources.map((source) => (
                      <tr key={source.id} className="border-b border-[var(--color-neutral-100)] align-top">
                        <td className="py-3 pr-4 text-[var(--color-neutral-800)]">
                          <div className="flex items-center gap-2">
                            <span className="font-medium">{source.name}</span>
                            <Badge variant="info" size="sm">
                              {source.dialect === 'postgres' ? 'Postgres' : source.dialect === 'mysql' ? 'MySQL' : source.dialect}
                            </Badge>
                          </div>
                          <div className="text-xs text-[var(--color-neutral-500)] mt-0.5">
                            {[source.host, source.database].filter(Boolean).join(' / ') || '—'}
                          </div>
                        </td>
                        <td className="py-3 pr-4 text-[var(--color-neutral-700)]">
                          {(source.allowlist || []).length === 0 ? (
                            <span className="text-[var(--color-neutral-400)]">—</span>
                          ) : (
                            <ul className="space-y-0.5">
                              {source.allowlist.map((entry) => (
                                <li key={entry.table} className="text-xs">
                                  <span className="font-mono font-medium">{entry.table}</span>
                                  <span className="text-[var(--color-neutral-500)]">: {entry.columns.join(', ')}</span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </td>
                        <td className="py-3 pr-4 text-[var(--color-neutral-700)] whitespace-nowrap">
                          Every {source.syncIntervalMinutes} min
                        </td>
                        <td className="py-3 pr-4 text-[var(--color-neutral-700)]">
                          <div className="flex items-center gap-2 whitespace-nowrap">
                            {statusBadge(source)}
                            <span className="text-xs text-[var(--color-neutral-500)]">{formatWhen(source.lastSyncAt)}</span>
                          </div>
                          {source.lastSyncError && (
                            <p className="text-xs text-[var(--color-error-500)] mt-1 max-w-xs break-words">
                              {source.lastSyncError}
                            </p>
                          )}
                          {actionMessage[source.id] && (
                            <p
                              role="status"
                              className={`text-xs mt-1 max-w-xs break-words ${
                                actionMessage[source.id].ok
                                  ? 'text-[var(--color-success-500)]'
                                  : 'text-[var(--color-error-500)]'
                              }`}
                            >
                              {actionMessage[source.id].text}
                            </p>
                          )}
                        </td>
                        <td className="py-3 text-right">
                          {confirmDeleteId === source.id ? (
                            <div className="flex gap-1 justify-end items-center">
                              <span className="text-xs text-[var(--color-neutral-500)] mr-1">Delete?</span>
                              <Button
                                variant="danger"
                                size="sm"
                                loading={isBusy(source, 'delete')}
                                disabled={anyBusy(source)}
                                onClick={() => handleDelete(source)}
                              >
                                Yes, delete
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={anyBusy(source)}
                                onClick={() => setConfirmDeleteId(null)}
                              >
                                Cancel
                              </Button>
                            </div>
                          ) : (
                            <div className="flex gap-1 justify-end">
                              <Button
                                variant="secondary"
                                size="sm"
                                loading={isBusy(source, 'test')}
                                disabled={anyBusy(source)}
                                onClick={() => handleTest(source)}
                              >
                                Test connection
                              </Button>
                              <Button
                                variant="secondary"
                                size="sm"
                                loading={isBusy(source, 'sync')}
                                disabled={anyBusy(source)}
                                onClick={() => handleSync(source)}
                              >
                                Sync now
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                disabled={anyBusy(source)}
                                onClick={() => setConfirmDeleteId(source.id)}
                              >
                                Delete
                              </Button>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader><CardTitle>Add a database</CardTitle></CardHeader>
          <CardContent>
            <form onSubmit={handleSubmit} className="space-y-4 max-w-2xl" noValidate>
              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="ds-name" className={labelClass}>Name</label>
                  <input
                    id="ds-name"
                    className={inputClass}
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="e.g. Store inventory"
                    disabled={submitting}
                  />
                </div>
                <div>
                  <label htmlFor="ds-dialect" className={labelClass}>Database type</label>
                  <select
                    id="ds-dialect"
                    className={inputClass}
                    value={dialect}
                    onChange={(e) => setDialect(e.target.value as 'postgres' | 'mysql')}
                    disabled={submitting}
                  >
                    <option value="postgres">Postgres</option>
                    <option value="mysql">MySQL</option>
                  </select>
                </div>
              </div>

              <div>
                <label htmlFor="ds-connection" className={labelClass}>Connection string</label>
                <input
                  id="ds-connection"
                  type="password"
                  autoComplete="off"
                  className={inputClass}
                  value={connectionString}
                  onChange={(e) => setConnectionString(e.target.value)}
                  placeholder={dialect === 'postgres'
                    ? 'postgres://user:password@host:5432/database'
                    : 'mysql://user:password@host:3306/database'}
                  disabled={submitting}
                />
                <p className="text-xs text-[var(--color-neutral-500)] mt-1">
                  Stored encrypted, never shown again. Use a read-only database user if you can.
                </p>
              </div>

              <div>
                <label htmlFor="ds-allowlist" className={labelClass}>Tables and columns to sync</label>
                <textarea
                  id="ds-allowlist"
                  className={`${inputClass} font-mono`}
                  rows={4}
                  value={allowlistText}
                  onChange={(e) => setAllowlistText(e.target.value)}
                  placeholder={'products: id, name, price, stock\norders: id, status, total'}
                  disabled={submitting}
                />
                <p className="text-xs text-[var(--color-neutral-500)] mt-1">
                  One table per line, in the format <span className="font-mono">table: col1, col2</span>.
                  Only these columns are read — leave out anything sensitive.
                </p>
              </div>

              <div className="max-w-xs">
                <label htmlFor="ds-interval" className={labelClass}>Sync every (minutes)</label>
                <input
                  id="ds-interval"
                  type="number"
                  min={1}
                  step={1}
                  className={inputClass}
                  value={syncInterval}
                  onChange={(e) => setSyncInterval(e.target.value)}
                  disabled={submitting}
                />
              </div>

              {formError && (
                <p role="alert" className="text-sm text-[var(--color-error-500)]">{formError}</p>
              )}
              {formSuccess && (
                <p role="status" className="text-sm text-[var(--color-success-500)]">{formSuccess}</p>
              )}

              <Button type="submit" loading={submitting} disabled={submitting}>
                {submitting ? 'Adding…' : 'Add data source'}
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    </AppLayout>
  );
}
