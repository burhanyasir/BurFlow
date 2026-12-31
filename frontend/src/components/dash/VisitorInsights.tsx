import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, RefreshCw } from 'lucide-react';
import { Panel, PanelHead, DashButton } from './ui';
import { DayBars, HBar } from './charts';
import { useVisitorFunnel, type VisitorFunnel } from '../../hooks/useConversationIntelligence';
import { shouldShowStoreRows, shouldShowBoughtNote, funnelPercent, type BusinessKind } from '../../lib/business-kind';
import { API_BASE } from '../../lib/api-client';
import { orderFeedConnectMode, orderFeedEndpoint, orderFeedCurlExample } from '../../lib/order-feed-connect-core';
import { useAuth } from '../../lib/auth-context';
import { isAdmin } from '../../lib/rbac';
import { canViewVisitorFunnel } from '../../lib/owner-powers-core';
import { visitorSourceLabel, visitorPageLabel, visitorDwellLabel } from '../../lib/visitor-labels-core';
import { visitorExitJourneyRows, orderFeedRevenueLabel, proactiveHelpSummary, recordedOutcomeRows, visitorTrendSummary, visitorFunnelRows, visitorStoreEventTotal, visitorTruncationNote, visitorListCoverageNote, visitorDailyChart, VISITOR_WINDOW_DAYS, normalizeVisitorWindowDays, type VisitorWindowDays } from '../../lib/visitor-insights-core';

/**
 * Visitor behaviour — the core product, first-class on Home + Results.
 * Who came, how many, from where, which pages, how long they stayed,
 * and how far they got (cart/checkout for a store, booking for a
 * service). Aggregate only: no individual visitor records exist.
 * Every number is real recorded data; cart/checkout come from widget
 * page/button detection, "bought" counts orders the store reported
 * to the BurFlow order feed plus sales recorded on leads. The API
 * omits the purchase stage entirely for booking/SaaS workspaces, and
 * visitorFunnelRows gates the row again here by kind.
 */

function Bars({ rows, empty, pathLabels = false }: {
  rows: { label: string; value: number; display?: string }[];
  empty: string;
  /** Rows are page paths/journeys: bidi-isolate per segment so an
   *  Arabic path cannot visually reverse (fe0453). Source/dwell/
   *  funnel prose rows leave this off. */
  pathLabels?: boolean;
}) {
  if (rows.length === 0) {
    return <p className="py-4 text-sm text-muted-foreground">{empty}</p>;
  }
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <div className="space-y-3">
      {rows.map((row, i) => (
        <HBar key={`${row.label}-${i}`} label={row.label} value={row.value}
          max={max} muted={i > 0} display={row.display ?? String(row.value)}
          pathLabel={pathLabels} />
      ))}
    </div>
  );
}

function OrderFeedConnect({ navigate, canManageApiKeys }: {
  navigate: (to: string) => void;
  canManageApiKeys: boolean;
}) {
  // API keys are admin-only (Settings route + key creation), so a
  // non-admin member gets who-can-connect, not a dead-end button
  // or key instructions they cannot act on.
  if (!canManageApiKeys) {
    return (
      <details className="mt-4 rounded-2xl border border-hairline p-4">
        <summary className="flex min-h-11 cursor-pointer items-center rounded-lg text-sm font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
          Connect your store orders so “Bought” counts real sales
        </summary>
        <p className="mt-3 text-sm text-muted-foreground">
          A workspace owner or admin can connect this in Settings → API Keys.
          Until your store reports its orders, “Bought” only counts sales
          recorded on leads.
        </p>
      </details>
    );
  }
  return (
        <details className="mt-4 rounded-2xl border border-hairline p-4">
          <summary className="flex min-h-11 cursor-pointer items-center rounded-lg text-sm font-bold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
            Connect your store orders so “Bought” counts real sales
          </summary>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-muted-foreground">
            <li>
              In{' '}
              <button type="button" className="inline-flex min-h-11 items-center rounded-lg px-1 font-semibold text-foreground underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" onClick={() => navigate('/dashboard/settings?tab=api-keys')}>
                Settings → API Keys
              </button>
              , create a key with <strong>Write</strong> permission and copy it — it is shown only once. Keep it on your store’s server, never in website/widget code.
            </li>
            <li>When an order is paid, your store system (or an automation acting for it) sends one POST per order to the address below. Shopify owners can instead forward Shopify’s own order JSON unchanged to the same address with <code>/shopify</code> added at the end (your automation adds the Write key header) — BurFlow maps it for you. BurFlow has no direct Shopify/Whop order-webhook receiver, so Shopify cannot send it on its own yet.</li>
            <li>Re-sending the same order is safe: it is counted once. If it is later refunded or cancelled, send the same <code>orderId</code> again with <code>status</code> set to <code>refunded</code> or <code>cancelled</code> and it stops counting. Testing the connection? Add <code>"test": true</code> to the payload — BurFlow acknowledges it but never counts it as a sale. Do not send customer name, email, phone or address — BurFlow does not store them. Optional: if your checkout captured the visitor’s BurFlow session key (for Shopify, a cart attribute named burflow_session), include it as sessionKey and the order is counted against that anonymous visitor session.</li>
          </ol>
          <pre className="mt-3 overflow-x-auto rounded-xl bg-surface p-3 text-xs text-foreground">{orderFeedCurlExample(orderFeedEndpoint(API_BASE, window.location.origin))}</pre>
          <p className="mt-2 text-xs text-muted-foreground">
            A recorded order replies 202 (200 if it was a duplicate or a test order). Until this is connected, “Bought” only counts sales recorded on leads.
          </p>
        </details>
  );
}

/** Help prompts BurFlow popped up for visitors: shown, opened,
 *  dismissed. Kind-neutral — the same honest section for a store,
 *  clinic or SaaS owner. Full report adds the A/B version split. */
function ProactiveHelp({ summary, windowDays }: {
  summary: NonNullable<ReturnType<typeof proactiveHelpSummary>>;
  windowDays: VisitorWindowDays;
}) {
  return (
    <div>
      <h3 className="mb-1 text-sm font-bold">Help prompts BurFlow showed visitors</h3>
      <p className="mb-3 text-xs text-muted-foreground">
        BurFlow sometimes offers help before a visitor asks. This is how
        visitors reacted in the last {windowDays} days.
      </p>
      <Bars rows={summary.rows} empty="No help prompts recorded yet." />
      {summary.variantNote && (
        <p className="mt-3 text-xs text-muted-foreground">{summary.variantNote}</p>
      )}
    </div>
  );
}

export default function VisitorInsights({ kind, compact = false, days, onDaysChange }: {
  kind: BusinessKind;
  compact?: boolean;
  /** Controlled window (Results syncs its visits headline to it);
   *  uncontrolled on Home. */
  days?: VisitorWindowDays;
  onDaysChange?: (days: VisitorWindowDays) => void;
}) {
  const [ownDays, setOwnDays] = useState<VisitorWindowDays>(30);
  const windowDays = normalizeVisitorWindowDays(days ?? ownDays);
  const setWindowDays = (next: VisitorWindowDays) => {
    setOwnDays(next);
    onDaysChange?.(next);
  };
  const navigate = useNavigate();
  const { user } = useAuth();
  const canManageApiKeys = isAdmin(user);
  // The funnel endpoint is staffOrAbove (revenue rides the payload);
  // a viewer member gets an honest access note, never a load-error
  // panel whose Retry always 403s (dash0353).
  const canView = canViewVisitorFunnel(user?.role);
  const visitor = useVisitorFunnel(windowDays, true, canView);
  const v = visitor.data;

  // Window + refresh stay reachable while reloading (mobile too):
  // the panel keeps its last data instead of collapsing to a
  // skeleton that takes the controls away mid-tap.
  const windowControls = (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Visitor time window">
      {VISITOR_WINDOW_DAYS.map((option) => (
        <DashButton
          key={option}
          variant={option === windowDays ? 'primary' : 'ghost'}
          size="sm"
          ariaPressed={option === windowDays}
          ariaLabel={`Last ${option} days`}
          onClick={() => setWindowDays(option)}
        >
          {option}d
        </DashButton>
      ))}
      <DashButton
        variant="ghost"
        size="sm"
        ariaLabel="Refresh visitor activity"
        disabled={visitor.loading}
        onClick={visitor.reload}
      >
        <RefreshCw className={`size-3.5 ${visitor.loading ? 'animate-spin' : ''}`} aria-hidden="true" />
        {visitor.loading ? 'Refreshing…' : 'Refresh'}
      </DashButton>
      {compact && (
        <DashButton variant="ghost" size="sm" onClick={() => navigate('/dashboard/analytics')}>
          Full visitor report <ArrowRight className="size-3.5" />
        </DashButton>
      )}
    </div>
  );

  if (!canView) {
    return (
      <Panel>
        <PanelHead title="Your visitors" sub="Visitor activity and sales totals are available to workspace members with staff access. Ask a workspace owner or admin if you need them." className="mb-0" />
      </Panel>
    );
  }

  if (visitor.loading && !v) {
    // Keep the section titled while loading (dash0153): a bare
    // pulsing box read as a stuck/blank panel, especially on a
    // cold backend. The read is time-bounded and lands in the
    // error panel below with Retry if it cannot complete.
    return (
      <Panel>
        <PanelHead title="Your visitors" sub="Loading visitor activity — who came, from where, which pages, how long they stayed." className="mb-0" />
        <div className="mt-5 h-48 animate-pulse rounded-3xl border border-hairline bg-surface" role="status" aria-busy="true" aria-label="Loading visitor activity" />
      </Panel>
    );
  }
  if (!v) {
    return (
      <Panel>
        <div role="alert">
        <PanelHead title="Your visitors" sub="Visitor activity could not be loaded — this is a loading failure, not zero traffic." className="mb-0" actions={windowControls} />
        </div>
      </Panel>
    );
  }

  // Labels name the window the loaded data actually covers: while a
  // window change is in flight the old totals must not wear the new
  // window's label.
  const shownDays = normalizeVisitorWindowDays(v.days ?? windowDays);
  // Same gate as visitorFunnelRows, so heading/note match the rows shown
  // (including the unknown-kind recorded-data rescue).
  const store = shouldShowStoreRows(kind, visitorStoreEventTotal(v));
  const recorded = (type: string) =>
    v.engagementFunnel?.stages.find((s) => s.type === type)?.count ?? 0;
  const boughtNote = shouldShowBoughtNote(kind, recorded('purchase'));
  const total = v.totalSessions ?? 0;
  const prev = v.comparison?.previous.totalSessions;
  // Chart shows the last 14 days of the shipped series (the whole
  // 7-day window); the heading names that cut (dash0453-dec29) and
  // the section renders even when the tail is all zero — traffic
  // that stopped must read as measured zero, not a vanished section.
  const chart = visitorDailyChart(v.dailySessions, shownDays);
  const funnel = visitorFunnelRows(v, kind);
  const funnelMax = Math.max(...funnel.map((r) => r.value), 1);
  const sources = (v.sources || []).filter((s) => s.sessions > 0).slice(0, 6)
    .map((s) => ({
      label: visitorSourceLabel(s.source),
      value: s.sessions,
      display: s.sharePct != null ? `${s.sessions} · ${s.sharePct}%` : String(s.sessions),
    }));
  // The panel shows the top 6 of the shipped source groups; past
  // that (or past the backend cap, sup0832-dash) the heading must
  // not read as the whole mix — name the cut under the list.
  const sourcesTotal = v.sourcesTotalGroups ?? (v.sources || []).length;
  const entry = (v.entryPages || []).slice(0, 5)
    .map((p) => ({ label: visitorPageLabel(p.path), value: p.sessions }));
  const top = (v.topPaths || []).slice(0, 5)
    .map((p) => ({ label: visitorPageLabel(p.path), value: p.views, display: `${p.views} views` }));
  // Exit pages + journeys show on compact Home too (top 3 there):
  // page from/to is a core signal, not a full-report extra. The
  // summary already gates commerce paths per business kind.
  const { exit, journeys } = visitorExitJourneyRows(v, compact);
  // Presentation cuts disclose their coverage (dash0953), the
  // same "top N of M" sources already show — a heading alone
  // reads as the complete list. Totals are post-gate server-side.
  const entryNote = visitorListCoverageNote(entry.length, (v.entryPages || []).length, v.entryPagesTotal, 'entry pages', v.journeysTruncated);
  const topNote = visitorListCoverageNote(top.length, (v.topPaths || []).length, v.topPathsTotal, 'most-viewed pages', v.topPathsTruncated);
  const exitNote = visitorListCoverageNote(exit.length, (v.exitPages || []).length, v.exitPagesTotal, 'exit pages', v.journeysTruncated);
  const journeysNote = visitorListCoverageNote(journeys.length, (v.topJourneys || []).length, v.topJourneysTotal, 'journeys', v.journeysTruncated);
  const revenueLabel = orderFeedRevenueLabel(v.orderFeed, kind, recorded('purchase'), shownDays);
  const recordedOutcomes = recordedOutcomeRows(v, kind);
  const proactive = proactiveHelpSummary(v.proactive, compact);
  const trend = visitorTrendSummary(v.comparison, kind, visitorStoreEventTotal(v), compact);
  const dwell = (v.dwellBuckets || []).filter((d) => d.exits > 0)
    .map((d) => ({
      label: visitorDwellLabel(d.bucket),
      value: d.exits,
      display: d.sharePct != null ? `${d.exits} · ${d.sharePct}%` : String(d.exits),
    }));
  return (
    <Panel>
      <PanelHead
        title={total > 0 ? `${total.toLocaleString()} visits in the last ${shownDays} days` : 'Your visitors'}
        sub={prev != null && total > 0
          ? `${prev.toLocaleString()} in the ${shownDays} days before · totals only, no individual visitor records · consenting visitors only`
          : 'Who came, from where, which pages, how long they stayed — totals only, no individual records, and only after a visitor gives consent'}
        actions={windowControls}
        className="mb-0"
      />
      {visitor.error && (
        <p role="alert" className="mt-3 text-sm text-muted-foreground">
          Refresh failed — showing the last loaded visitor activity, not zero traffic.
        </p>
      )}

      {trend && (
        <div className="mt-4">
          <p className="text-sm font-semibold text-foreground">{trend.headline}</p>
          {trend.rows.length > 0 && (
            <ul className="mt-2 space-y-1 text-sm text-muted-foreground">
              {trend.rows.map((row) => (
                <li key={row.label}>{row.label}: {row.display}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      {total === 0 ? (
        <>
        <p className="mt-5 text-sm text-muted-foreground">
          No visits recorded yet. Once chat is live on your website, every visit,
          its source, pages and time on page will show here automatically.
        </p>
        {/* Recorded/order-feed scans are independent of sessions, so
            they can be truncated at zero visits too — the partial
            counts below (or their absence, when every outcome sits
            in the unscanned older leads) must not read as exact. */}
        {visitorTruncationNote(v) && (
          <p className="mt-3 text-xs text-muted-foreground">
            {visitorTruncationNote(v)}
          </p>
        )}
        {recordedOutcomes.length > 0 && (
          <div className="mt-6">
            <h3 className="mb-1 text-sm font-bold">Recorded in the last {shownDays} days</h3>
            <p className="mb-3 text-xs text-muted-foreground">
              These results were recorded even though no website visits were
              tracked in this window.
            </p>
            <Bars rows={recordedOutcomes} empty="Nothing recorded yet." />
          </div>
        )}
        {revenueLabel && (
          <p className="mt-3 text-xs font-semibold text-foreground">{revenueLabel}</p>
        )}
        {proactive && (
          <div className="mt-6"><ProactiveHelp summary={proactive} windowDays={shownDays} /></div>
        )}
        {orderFeedConnectMode(kind, recorded('purchase'), canManageApiKeys) !== 'hidden' && (
          <div className="mt-4"><OrderFeedConnect navigate={navigate} canManageApiKeys={canManageApiKeys} /></div>
        )}
        </>
      ) : (
        <div className="mt-6 space-y-8">
          {chart && (
            <div>
              <h3 className="mb-3 text-sm font-bold">{chart.heading}</h3>
              <DayBars
                data={chart.days.map((d) => d.sessions)}
                labels={chart.days.map((d, i) => (i === chart.days.length - 1 ? 'Today' : d.label))}
                height={compact ? 130 : 170}
                emptyText={`No visits in the last ${chart.days.length} days.`}
              />
            </div>
          )}

          <div>
            <h3 className="mb-1 text-sm font-bold">
              {store ? 'How far visitors got — visit to cart to bought' : 'How far visitors got'}
            </h3>
            <p className="mb-3 text-xs text-muted-foreground">
              {store
                ? `Cart and checkout are detected only on pages where BurFlow chat is installed. If checkout happens on another site — for example Shopify’s own checkout page — BurFlow cannot see it, so “Reached checkout” can stay at zero even when people buy. “Bought” counts orders your store reports to BurFlow${(v.orderFeed?.orders ?? 0) > 0 ? ` (${v.orderFeed!.orders} reported in the last ${shownDays} days)` : ''} plus sales recorded on leads — until your store reports its orders, real orders may be higher.`
                : boughtNote
                  ? `“Recorded” steps are counted from your leads in the same ${shownDays} days. “Bought” counts orders your store reports to BurFlow${(v.orderFeed?.orders ?? 0) > 0 ? ` (${v.orderFeed!.orders} reported in the last ${shownDays} days)` : ''} plus sales recorded on leads — until your store reports its orders, real orders may be higher.`
                  : '“Recorded” steps are counted from your leads in the same ${shownDays} days.'}
            </p>
            {revenueLabel && (
              <p className="mb-3 text-xs font-semibold text-foreground">{revenueLabel}</p>
            )}
            {(v.orderFeed?.linkedOrders ?? 0) > 0 && (
              <p className="mb-3 text-xs text-muted-foreground">
                {v.orderFeed!.linkedOrders} of the reported orders {v.orderFeed!.linkedOrders === 1 ? 'was' : 'were'} linked
                to {v.orderFeed!.linkedSessions ?? 0} anonymous visitor {(v.orderFeed!.linkedSessions ?? 0) === 1 ? 'session' : 'sessions'} your
                store captured at checkout — counts only, no visitor identity.
              </p>
            )}
            <div className="space-y-3">
              {funnel.map((row, i) => (
                <HBar key={row.label} label={row.label} value={row.value} max={funnelMax}
                  muted={i > 0}
                  display={i > 0 && funnelPercent(row.value, funnel[0].value) != null
                    ? `${row.value} · ${funnelPercent(row.value, funnel[0].value)}%`
                    : String(row.value)} />
              ))}
              {visitorTruncationNote(v) && (
                <p className="pt-1 text-xs text-muted-foreground">
                  {visitorTruncationNote(v)}
                </p>
              )}
            </div>
            {orderFeedConnectMode(kind, recorded('purchase'), canManageApiKeys) !== 'hidden' && <OrderFeedConnect navigate={navigate} canManageApiKeys={canManageApiKeys} />}
          </div>

          {proactive && (
            <ProactiveHelp summary={proactive} windowDays={shownDays} />
          )}

          <div className="grid gap-8 md:grid-cols-2">
            <div>
              <h3 className="mb-3 text-sm font-bold">Where visitors came from</h3>
              <Bars rows={sources} empty="Source not recorded yet." />
              {sources.length > 0 && sourcesTotal > sources.length && (
                <p className="mt-2 text-xs text-muted-foreground">
                  Showing the top {sources.length} of {sourcesTotal.toLocaleString()} visitor sources.
                </p>
              )}
            </div>
            <div>
              <h3 className="mb-3 text-sm font-bold">How long they stayed on a page</h3>
              <Bars rows={dwell} empty="Time on page not measured yet." />
            </div>
            <div>
              <h3 className="mb-3 text-sm font-bold">First page they landed on</h3>
              <Bars rows={entry} empty="No entry pages recorded yet." pathLabels />
              {entryNote && <p className="mt-2 text-xs text-muted-foreground">{entryNote}</p>}
            </div>
            <div>
              <h3 className="mb-3 text-sm font-bold">Most viewed pages</h3>
              <Bars rows={top} empty="No page views recorded yet." pathLabels />
              {topNote && <p className="mt-2 text-xs text-muted-foreground">{topNote}</p>}
            </div>
            <div>
              <h3 className="mb-3 text-sm font-bold">Last page before leaving</h3>
              <Bars rows={exit} empty="No exits recorded yet." pathLabels />
              {exitNote && <p className="mt-2 text-xs text-muted-foreground">{exitNote}</p>}
            </div>
            <div>
              <h3 className="mb-3 text-sm font-bold">Common journeys</h3>
              <Bars rows={journeys} empty="No journeys recorded yet." pathLabels />
              {journeysNote && <p className="mt-2 text-xs text-muted-foreground">{journeysNote}</p>}
            </div>
          </div>
        </div>
      )}
    </Panel>
  );
}
