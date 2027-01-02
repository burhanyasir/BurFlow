import { useState, useEffect, useCallback } from 'react';
import { AlertTriangle, Database, RefreshCw } from 'lucide-react';
import { DashboardLayout } from '../../../components/dashboard';
import { PageHead, DashButton, Panel, EmptyState } from '../../../components/dash/ui';
import { apiClient } from '../../../lib/api-client';
import {
  useBusinessKind,
  dataSourceRecordsPhrase,
  dataSourceAllowlistPlaceholder,
  dataSourceQuotedHint,
} from '../../../lib/business-kind';
import { useAuth } from '../../../lib/auth-context';
import { canManageWorkspaceConfig } from '../../../lib/owner-powers-core';

// API contract (backend): apiClient prefixes paths with API_BASE, which
// already includes the /api suffix, and adds the Bearer auth header.
//   GET    /api/data-sources            -> { dataSources: DataSource[], total } (no secrets)
//   POST   /api/data-sources            { name, dialect, connectionString, allowlist, syncIntervalMinutes }
//   DELETE /api/data-sources/:id
//   POST   /api/data-sources/:id/test   -> { ok, status, error? }
//   POST   /api/data-sources/:id/sync   -> { ok, status, recordsSynced, totalRecords, syncedAt, error? }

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
  ok?: boolean;
  recordsSynced?: number;
  totalRecords?: number;
  syncedAt?: string | null;
  status?: string;
  error?: string;
}

interface TestResult {
  ok?: boolean;
  success?: boolean;
  status?: string;
  message?: string;
  error?: string;
}

const inputClass =
  'min-h-11 w-full rounded-3xl border border-hairline bg-surface shadow-soft px-4 py-2.5 text-sm text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/40 focus:ring-2 focus:ring-primary disabled:opacity-50';
const labelClass = 'mb-1.5 block text-sm font-medium text-foreground';
const hintClass = 'mt-1.5 text-xs text-muted-foreground';

function Chip({ label, tone }: { label: string; tone: 'success' | 'warning' | 'error' | 'info' | 'neutral' }) {
  const styles = {
    success: 'bg-ember-soft',
    warning: 'bg-warning-300/25',
    error: 'bg-error-300/25',
    info: 'bg-info-300/25',
    neutral: 'bg-surface-2',
  }[tone];
  const dot = {
    success: 'bg-success',
    warning: 'bg-warning-500',
    error: 'bg-error-500',
    info: 'bg-info-500',
    neutral: 'bg-muted-foreground',
  }[tone];
  return (
    <span className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1 text-xs font-semibold text-foreground ${styles}`}>
      <span className={`size-2 rounded-full ${dot}`} aria-hidden />
      {label}
    </span>
  );
}

function errorMessage(err: unknown, fallback: string): string {
  // Plan-limit refusals carry a human message alongside the error code.
  const data = (err as { data?: { message?: string } } | null)?.data;
  if (data?.message) return data.message;
  return err instanceof Error && err.message ? err.message : fallback;
}

function formatWhen(iso: string | null): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function statusChip(source: DataSource) {
  const status = (source.lastSyncStatus || '').toLowerCase();
  if (!status) return <Chip label="Not updated yet" tone="neutral" />;
  if (['success', 'ok', 'completed', 'complete', 'synced'].includes(status)) {
    return <Chip label="Up to date" tone="success" />;
  }
  if (['error', 'failed', 'failure'].includes(status)) {
    return <Chip label="Update failed" tone="error" />;
  }
  if (['running', 'syncing', 'pending', 'in_progress'].includes(status)) {
    return <Chip label="Updating…" tone="warning" />;
  }
  return <Chip label={(source.lastSyncStatus ?? status).replace(/[_-]+/g, ' ')} tone="info" />;
}

function dialectLabel(dialect: string): string {
  return dialect === 'postgres' ? 'Postgres' : dialect === 'mysql' ? 'MySQL' : dialect;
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
  const { kind } = useBusinessKind();
  const { user } = useAuth();
  // The list is readable by any role, but connect/test/sync/disconnect
  // are adminOrOwner server-side — mirror the gate so viewer/support
  // members never get dead buttons that always 403 (dash0232).
  const canManage = canManageWorkspaceConfig(user?.role);
  const [sources, setSources] = useState<DataSource[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Add-source form
  const [name, setName] = useState('');
  const [connectionString, setConnectionString] = useState('');
  const [allowlistText, setAllowlistText] = useState('');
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
      const res = await apiClient.get<{ dataSources: DataSource[]; total: number }>('/data-sources');
      setSources(res.dataSources || []);
    } catch (err) {
      setLoadError(errorMessage(err, 'Could not load connected records.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);


  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFormSuccess(null);

    if (!name.trim()) return setFormError('Give these records a name.');
    if (!connectionString.trim()) return setFormError('Paste the database connection details your developer gave you.');
    const { allowlist, error } = parseAllowlist(allowlistText);
    if (error) return setFormError(error);

    setSubmitting(true);
    try {
      await apiClient.post('/data-sources', {
        name: name.trim(),
        dialect: 'postgres',
        connectionString: connectionString.trim(),
        allowlist,
        // Updates are manual ("Update now") — there is no automatic
        // scheduler yet, so the UI must not promise an interval.
        syncIntervalMinutes: 60,
      });
      // Never keep or show the connection string after a successful submit.
      setConnectionString('');
      setName('');
      setAllowlistText('');
      setFormSuccess('Records connected. Check the connection or update them now from the list below.');
      await load();
    } catch (err) {
      setFormError(errorMessage(err, 'Could not connect these records. Check the details and try again.'));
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
        [source.id]: { ok: false, text: errorMessage(err, 'Could not complete that action for these records.') },
      }));
    } finally {
      setBusyAction(null);
    }
  };

  const handleTest = (source: DataSource) =>
    runAction(source, 'test', async () => {
      const res = await apiClient.post<TestResult>(`/data-sources/${source.id}/test`);
      if (res && (res.ok === false || res.success === false)) {
        throw new Error(res.error || res.message || 'Connection check failed.');
      }
      return res?.message || 'Connection works.';
    });

  const handleSync = (source: DataSource) =>
    runAction(source, 'sync', async () => {
      const res = await apiClient.post<SyncResult>(`/data-sources/${source.id}/sync`);
      await load();
      const synced = res?.recordsSynced ?? res?.totalRecords;
      const count = typeof synced === 'number' ? ` Updated ${synced} record${synced === 1 ? '' : 's'}.` : '';
      return `Update finished.${count}`;
    });

  const handleDelete = (source: DataSource) =>
    runAction(source, 'delete', async () => {
      await apiClient.delete(`/data-sources/${source.id}`);
      setConfirmDeleteId(null);
      setSources((prev) => prev.filter((s) => s.id !== source.id));
      return 'Records disconnected.';
    });

  const isBusy = (source: DataSource, action: string) => busyAction === `${source.id}:${action}`;
  const anyBusy = (source: DataSource) => busyAction?.startsWith(`${source.id}:`) ?? false;

  const formPanel = !canManage ? (
    <Panel>
      <h2 className="text-[15px] font-bold tracking-tight">Connect a database</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Connected records are managed by workspace owners and admins, so
        connecting or changing them is not available for your role. You can
        still see what is connected below — ask the workspace owner if
        something needs changing.
      </p>
    </Panel>
  ) : (
    <Panel>
      <h2 className="text-[15px] font-bold tracking-tight">Connect a database</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        This is a technical step — most owners ask their developer to fill it in.
        Only the records you choose below are ever read.
      </p>
      <form onSubmit={handleSubmit} className="mt-5 max-w-2xl space-y-4" noValidate>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="ds-name" className={labelClass}>Name</label>
            <input
              id="ds-name"
              dir="auto"
              className={inputClass}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Store inventory"
              disabled={submitting}
            />
          </div>
          <div>
            <span className={labelClass}>Database type</span>
            <p className={`${inputClass} flex items-center`} aria-label="Database type: Postgres">
              Postgres <span className="ml-2 text-xs text-muted-foreground">(MySQL is not supported yet)</span>
            </p>
          </div>
        </div>

        <div>
          <label htmlFor="ds-connection" className={labelClass}>Database connection details (from your developer)</label>
          <input
            id="ds-connection"
            type="password"
            autoComplete="off"
            aria-describedby="ds-connection-hint"
            className={inputClass}
            value={connectionString}
            onChange={(e) => setConnectionString(e.target.value)}
            placeholder="Paste the connection details from your developer"
            disabled={submitting}
          />
          <p id="ds-connection-hint" className={hintClass}>
            Stored encrypted and never shown again. Ask your developer for read-only access if possible.
          </p>
        </div>

        <div>
          <label htmlFor="ds-allowlist" className={labelClass}>Records your agent may read</label>
          <textarea
            id="ds-allowlist"
            aria-describedby="ds-allowlist-hint"
            className={`${inputClass} font-mono`}
            rows={4}
            value={allowlistText}
            onChange={(e) => setAllowlistText(e.target.value)}
            placeholder={dataSourceAllowlistPlaceholder(kind)}
            disabled={submitting}
          />
          <p id="ds-allowlist-hint" className={hintClass}>
            One table per line, in the format <span className="font-mono">table: col1, col2</span>.
            Only these details are read — leave out anything sensitive.
            {' '}{dataSourceQuotedHint(kind)}
          </p>
        </div>

        <p className={hintClass}>
          Updates are manual for now: use “Update now” on a connected source
          whenever your records change. Automatic updates are not enabled yet.
        </p>

        {formError && (
          <p role="alert" className="rounded-2xl border border-error-300/40 bg-error-300/10 px-4 py-3 text-sm text-foreground">{formError}</p>
        )}
        {formSuccess && (
          <p role="status" className="rounded-2xl border border-hairline bg-ember-soft px-4 py-3 text-sm text-foreground">{formSuccess}</p>
        )}

        <DashButton type="submit" disabled={submitting}>
          {submitting ? 'Connecting…' : 'Connect records'}
        </DashButton>
      </form>
    </Panel>
  );

  const sourceActions = (source: DataSource) => (!canManage ? null :
    confirmDeleteId === source.id ? (
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">Disconnect these records?</span>
        <DashButton disabled={anyBusy(source)} onClick={() => handleDelete(source)}>
          {isBusy(source, 'delete') ? 'Disconnecting…' : 'Yes, disconnect'}
        </DashButton>
        <DashButton variant="ghost" disabled={anyBusy(source)} onClick={() => setConfirmDeleteId(null)}>
          Cancel
        </DashButton>
      </div>
    ) : (
      <div className="flex flex-wrap gap-2">
        <DashButton variant="ghost" disabled={anyBusy(source)} onClick={() => handleTest(source)}>
          {isBusy(source, 'test') ? 'Checking…' : 'Check connection'}
        </DashButton>
        <DashButton variant="ghost" disabled={anyBusy(source)} onClick={() => handleSync(source)}>
          {isBusy(source, 'sync') ? 'Updating…' : 'Update now'}
        </DashButton>
        <DashButton variant="ghost" disabled={anyBusy(source)} onClick={() => setConfirmDeleteId(source.id)}>
          Disconnect
        </DashButton>
      </div>
    )
  );

  const sourceMeta = (source: DataSource, showTables = true) => (
    <>
      {showTables && (source.allowlist || []).length > 0 && (
        <ul className="space-y-0.5">
          {source.allowlist.map((entry) => (
            <li key={entry.table} className="break-words text-xs">
              <span className="font-mono font-medium">{entry.table}</span>
              <span className="text-muted-foreground">: {entry.columns.map((column, i) => (
                <span key={i}>{i > 0 ? ', ' : ''}<bdi>{column}</bdi></span>
              ))}</span>
            </li>
          ))}
        </ul>
      )}
      {source.lastSyncError && (
        <p className="mt-1 max-w-xs break-words text-xs text-error-500">{source.lastSyncError}</p>
      )}
      {actionMessage[source.id] && (
        <p
          role="status"
          className={`mt-1 max-w-xs break-words text-xs ${actionMessage[source.id].ok ? 'text-success-500' : 'text-error-500'}`}
        >
          {actionMessage[source.id].text}
        </p>
      )}
    </>
  );

  const listPanel = (
    <Panel>
      <h2 className="text-[15px] font-bold tracking-tight">Connected records</h2>
      <div className="mt-5">
        {loading ? (
          <div className="space-y-3" aria-label="Loading connected records">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-16 animate-pulse rounded-2xl border border-hairline bg-surface-2/60" />
            ))}
          </div>
        ) : loadError ? (
          <div role="alert" className="flex flex-col items-center gap-3 rounded-2xl border border-error-300/40 bg-error-300/10 px-4 py-6 text-center">
            <AlertTriangle className="size-5 text-error-500" aria-hidden />
            <p className="text-sm text-foreground">{loadError}</p>
            <DashButton variant="ghost" onClick={load}>
              <RefreshCw className="size-4" /> Retry
            </DashButton>
          </div>
        ) : sources.length === 0 ? (
          <EmptyState
            icon={<Database className="size-6" />}
            title="No records connected"
            body={canManage
              ? `You do not need this to get started — your business info is enough for most questions. Connect live records above only if your agent must answer from changing ${dataSourceRecordsPhrase(kind)}.`
              : 'Nothing is connected yet. Workspace owners and admins can connect live records here if the agent must answer from changing data.'}
          />
        ) : (
          <>
            <ul className="space-y-3 lg:hidden">
              {sources.map((source) => (
                <li key={source.id} className="rounded-2xl border border-hairline bg-surface-2/60 p-4">
                  <div className="flex flex-wrap items-center gap-2">
                    <p className="min-w-0 break-words text-sm font-semibold">{source.name}</p>
                    <Chip label={dialectLabel(source.dialect)} tone="info" />
                    {statusChip(source)}
                  </div>
                  <p className="mt-1 break-words text-xs text-muted-foreground">
                    {[source.host, source.database].filter(Boolean).length === 0 ? '—' : [source.host, source.database].filter(Boolean).map((part, i) => (
                      <span key={i}>{i > 0 ? ' / ' : ''}<bdi>{part}</bdi></span>
                    ))}
                  </p>
                  <p className="mt-2 text-xs tabular-nums text-muted-foreground">
                    Manual updates · last updated {formatWhen(source.lastSyncAt)}
                  </p>
                  <div className="mt-2">{sourceMeta(source)}</div>
                  <div className="mt-3">{sourceActions(source)}</div>
                </li>
              ))}
            </ul>
            <div className="hidden overflow-x-auto lg:block">
              <table className="w-full text-sm">
                <caption className="sr-only">Connected records, what your agent may read, and when they last updated</caption>
                <thead>
                  <tr className="border-b border-hairline">
                    <th scope="col" className="py-2 pe-4 text-start font-medium text-muted-foreground">Records</th>
                    <th scope="col" className="py-2 pe-4 text-start font-medium text-muted-foreground">What your agent can read</th>
                    <th scope="col" className="py-2 pe-4 text-start font-medium text-muted-foreground">Updates</th>
                    <th scope="col" className="py-2 pe-4 text-start font-medium text-muted-foreground">Last updated</th>
                    <th scope="col" className="py-2 text-right font-medium text-muted-foreground">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {sources.map((source) => (
                    <tr key={source.id} className="border-b border-hairline/60 align-top transition-colors hover:bg-surface-2/60">
                      <td className="py-3 pe-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{source.name}</span>
                          <Chip label={dialectLabel(source.dialect)} tone="info" />
                        </div>
                        <div className="mt-0.5 break-words text-xs text-muted-foreground">
                          {[source.host, source.database].filter(Boolean).length === 0 ? '—' : [source.host, source.database].filter(Boolean).map((part, i) => (
                            <span key={i}>{i > 0 ? ' / ' : ''}<bdi>{part}</bdi></span>
                          ))}
                        </div>
                      </td>
                      <td className="py-3 pe-4">
                        {(source.allowlist || []).length === 0 ? (
                          <span className="text-muted-foreground">—</span>
                        ) : (
                          <ul className="space-y-0.5">
                            {source.allowlist.map((entry) => (
                              <li key={entry.table} className="break-words text-xs">
                                <span className="font-mono font-medium">{entry.table}</span>
                                <span className="text-muted-foreground">: {entry.columns.map((column, i) => (
                                  <span key={i}>{i > 0 ? ', ' : ''}<bdi>{column}</bdi></span>
                                ))}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>
                      <td className="whitespace-nowrap py-3 pe-4 tabular-nums text-muted-foreground">
                        Manual
                      </td>
                      <td className="py-3 pe-4">
                        <div className="flex flex-wrap items-center gap-2">
                          {statusChip(source)}
                          <span className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">{formatWhen(source.lastSyncAt)}</span>
                        </div>
                        {sourceMeta(source, false)}
                      </td>
                      <td className="py-3">
                        <div className="flex justify-end">{sourceActions(source)}</div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </Panel>
  );

  // With nothing connected, the add form is the whole job — lead with it
  // instead of an empty list. Once sources exist, the list comes first.
  const formFirst = canManage && !loading && !loadError && sources.length === 0;

  return (
    <DashboardLayout>
      <PageHead
        title="Connect your records"
        sub={`Optional: let your agent answer from live records like ${dataSourceRecordsPhrase(kind)}. Most businesses do not need this to start.`}
      />
      <div className="space-y-4">
        {formFirst ? (<>{formPanel}{listPanel}</>) : (<>{listPanel}{formPanel}</>)}
      </div>
    </DashboardLayout>
  );
}
