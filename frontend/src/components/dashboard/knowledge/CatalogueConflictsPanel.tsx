import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw, Tags } from 'lucide-react';
import { Panel, DashButton } from '../../dash/ui';
import { fetchWithAuth } from '../../../lib/api-client';

/**
 * Owner price-conflict queue (fasttrack basket/catalogue dec30).
 *
 * Typed catalogue rows that disagree on price never quote in
 * chat — the agent clarifies instead of guessing. Here the
 * owner picks the true price ("Use this price") or dismisses
 * a wrong duplicate; the approved price quotes immediately.
 * Backfill builds rows from already-scanned records so an
 * existing tenant does not need a rescan first.
 */

interface ConflictRow {
  id: string;
  title: string;
  form: string;
  variant: string | null;
  priceText: string;
  sourceUrl: string | null;
  observedAt: string;
  approvedByOwner: boolean;
  status: string;
}

interface ConflictGroup {
  productId: string;
  title: string;
  form: string;
  currency: string;
  rows: ConflictRow[];
}

interface Coverage {
  rowsTotal: number;
  rowsActive: number;
  rowsConflict: number;
  products: number;
}

export function CatalogueConflictsPanel() {
  const [conflicts, setConflicts] = useState<ConflictGroup[] | null>(null);
  const [coverage, setCoverage] = useState<Coverage | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetchWithAuth('/api/knowledge/catalogue/conflicts');
      if (!res.ok) { setLoadError('Price catalogue could not be loaded — conflicts, if any, are not shown.'); return; }
      const data = await res.json();
      setConflicts(Array.isArray(data.conflicts) ? data.conflicts : []);
      setCoverage(data.coverage || null);
      setLoadError(null);
    } catch {
      setLoadError('Price catalogue could not be loaded — conflicts, if any, are not shown.');
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const act = async (path: string, rowId: string, done: string) => {
    setBusyId(rowId);
    setError(null);
    try {
      const res = await fetchWithAuth(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rowId }),
      });
      if (!res.ok) throw new Error('request failed');
      setNotice(done);
      await load();
    } catch {
      setError('That did not save — please try again.');
    } finally {
      setBusyId(null);
    }
  };

  const backfill = async () => {
    setBusyId('backfill');
    setError(null);
    try {
      const res = await fetchWithAuth('/api/knowledge/catalogue/backfill', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!res.ok) throw new Error('request failed');
      const data = await res.json();
      setNotice(
        `Price catalogue built from your scanned pages: ${data.written} price rows`
        + (data.conflicts ? `, ${data.conflicts} conflict(s) to review below.` : '.'));
      await load();
    } catch {
      setError('Backfill did not run — please try again.');
    } finally {
      setBusyId(null);
    }
  };

  if (conflicts === null) {
    return loadError ? (
      <Panel>
        <div role="alert" className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-error-500">{loadError}</p>
          <button type="button" onClick={() => void load()} className="min-h-11 rounded-full border border-hairline px-4 text-sm font-semibold">Retry</button>
        </div>
      </Panel>
    ) : null;
  }

  return (
    <Panel>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          {conflicts.length > 0
            ? <AlertTriangle className="size-5 text-amber-500" />
            : <Tags className="size-5" />}
          <div>
            <h2 className="text-[15px] font-bold tracking-tight">
              {conflicts.length > 0
                ? `Price conflicts to review (${conflicts.length})`
                : 'Price catalogue'}
            </h2>
            <p className="text-sm text-muted-foreground">
              {conflicts.length > 0
                ? 'Your pages list different prices for the same item. Until you pick the true price, your agent asks instead of quoting a total.'
                : coverage && coverage.rowsTotal > 0
                  ? `${coverage.products} products, ${coverage.rowsActive} prices ready — quantity totals are quoted from these exact prices.`
                  : 'Build exact price rows from your scanned pages so quantity totals quote precisely.'}
            </p>
          </div>
        </div>
        <DashButton
          variant="ghost"
          onClick={backfill}
          disabled={busyId === 'backfill'}
        >
          <RefreshCw className="size-4" />
          {coverage && coverage.rowsTotal > 0 ? 'Rebuild from pages' : 'Build from my pages'}
        </DashButton>
      </div>

      {notice && (
        <p className="mt-3 flex items-center gap-2 text-sm">
          <CheckCircle2 className="size-4 text-emerald-500" /> {notice}
        </p>
      )}
      {error && <p className="mt-3 text-sm text-red-500">{error}</p>}

      {conflicts.length > 0 && (
        <div className="mt-4 space-y-4">
          {conflicts.map((group) => (
            <div
              key={`${group.productId}|${group.form}|${group.currency}`}
              className="rounded-xl border border-hairline p-4"
            >
              <p className="font-semibold">
                {group.title}
                <span className="ml-2 text-sm font-normal text-muted-foreground">
                  {group.form === 'single' ? 'single' : group.form}
                </span>
              </p>
              <div className="mt-3 space-y-2">
                {group.rows.map((row) => (
                  <div
                    key={row.id}
                    className="flex flex-wrap items-center justify-between gap-2"
                  >
                    <div className="text-sm">
                      <span className="font-bold">{row.priceText}</span>
                      {row.variant && (
                        <span className="text-muted-foreground"> · {row.variant}</span>
                      )}
                      <span className="text-muted-foreground"> · {row.title}</span>
                      {row.sourceUrl && (
                        <>
                          {' · '}
                          <a
                            href={row.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="underline"
                          >
                            source page
                          </a>
                        </>
                      )}
                    </div>
                    <div className="flex gap-2">
                      <DashButton
                        onClick={() => act(
                          '/api/knowledge/catalogue/approve', row.id,
                          `${row.priceText} is now the quoted price for ${group.title}.`)}
                        disabled={busyId !== null}
                      >
                        Use this price
                      </DashButton>
                      <DashButton
                        variant="ghost"
                        onClick={() => act(
                          '/api/knowledge/catalogue/dismiss', row.id,
                          `Removed the ${row.priceText} duplicate for ${group.title}.`)}
                        disabled={busyId !== null}
                      >
                        Dismiss
                      </DashButton>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}
