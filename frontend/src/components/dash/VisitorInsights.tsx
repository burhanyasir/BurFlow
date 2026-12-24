import { useNavigate } from 'react-router-dom';
import { ArrowRight, RefreshCw } from 'lucide-react';
import { Panel, PanelHead, DashButton } from './ui';
import { DayBars, HBar } from './charts';
import { useVisitorFunnel, type VisitorFunnel } from '../../hooks/useConversationIntelligence';
import { shouldShowBookingRow, shouldShowStoreRows, shouldShowBoughtRow, shouldShowBoughtNote, funnelPercent, type BusinessKind } from '../../lib/business-kind';
import { API_BASE } from '../../lib/api-client';
import { orderFeedConnectMode, orderFeedEndpoint, orderFeedCurlExample } from '../../lib/order-feed-connect-core';
import { useAuth } from '../../lib/auth-context';
import { isAdmin } from '../../lib/rbac';
import { visitorSourceLabel, visitorPageLabel, visitorDwellLabel } from '../../lib/visitor-labels-core';
import { visitorExitJourneyRows, orderFeedRevenueLabel, proactiveHelpSummary, recordedOutcomeRows, visitorTrendSummary } from '../../lib/visitor-insights-core';

/**
 * Visitor behaviour — the core product, first-class on Home + Results.
 * Who came, how many, from where, which pages, how long they stayed,
 * and how far they got (cart/checkout for a store, booking for a
 * service). Aggregate only: no individual visitor records exist.
 * Every number is real recorded data; cart/checkout come from widget
 * page/button detection, "bought" counts orders the store reported
 * to the BurFlow order feed plus sales recorded on leads. The API
 * omits the purchase stage entirely for booking/SaaS workspaces, and
 * shouldShowBoughtRow gates the row again here by kind.
 */

function Bars({ rows, empty }: {
  rows: { label: string; value: number; display?: string }[];
  empty: string;
}) {
  if (rows.length === 0) {
    return <p className="py-4 text-sm text-muted-foreground">{empty}</p>;
  }
  const max = Math.max(...rows.map((r) => r.value), 1);
  return (
    <div className="space-y-3">
      {rows.map((row, i) => (
        <HBar key={`${row.label}-${i}`} label={row.label} value={row.value}
          max={max} muted={i > 0} display={row.display ?? String(row.value)} />
      ))}
    </div>
  );
}

/** Recorded product/cart/checkout sessions in the window. */
function storeEventTotal(v: VisitorFunnel): number {
  const stage = (type: string) => v.stages.find((s) => s.type === type)?.sessions ?? 0;
  return stage('product_view') + stage('add_to_cart')
    + stage('cart_view') + stage('checkout_view');
}

function funnelRows(v: VisitorFunnel, kind: BusinessKind) {
  // Unknown kind still shows the cart rows when store events were
  // actually recorded — symmetric with the booking-row rescue
  // below. Known booking/saas kinds never show them.
  const store = shouldShowStoreRows(kind, storeEventTotal(v));
  const stage = (type: string) => v.stages.find((s) => s.type === type)?.sessions ?? 0;
  const recorded = (type: string) =>
    v.engagementFunnel?.stages.find((s) => s.type === type)?.count ?? 0;
  const rows: { label: string; value: number; note?: string }[] = [
    { label: 'Visited your website', value: stage('page_view') || v.totalSessions || 0 },
  ];
  if (store) {
    const seq = (type: string) => v.sequentialFunnel?.find((s) => s.type === type)?.sessions;
    rows.push(
      { label: 'Looked at a product', value: seq('product_view') ?? stage('product_view') },
      { label: 'Added to cart', value: seq('add_to_cart') ?? stage('add_to_cart') },
      // cart_view is collected but is not a sequential-funnel stage
      // (requiring a cart-page view before checkout would drop
      // direct-to-checkout sessions), so this row counts sessions
      // that viewed their cart, from the stage totals.
      { label: 'Looked at their cart', value: stage('cart_view') },
      { label: 'Reached checkout', value: seq('checkout_view') ?? stage('checkout_view') },
    );
  }
  rows.push(
    { label: 'Opened the chat', value: stage('widget_open') },
    { label: 'Sent a message', value: stage('message_sent') },
    { label: store ? 'Left their details / signed up' : 'Shared their details', value: recorded('lead'), note: 'recorded' },
  );
  // Unknown kind still shows the booking row when bookings were
  // actually recorded — real data is not hidden because onboarding
  // never saved a business type. Stores never show it.
  if (shouldShowBookingRow(kind, recorded('booking'))) {
    rows.push({ label: kind === 'saas' ? 'Asked for a demo' : 'Asked to book', value: recorded('booking'), note: 'recorded' });
  }
  // "Bought" is a store signal: a clinic/SaaS/services owner never
  // sees it; unknown kind only when a sale/order was actually
  // recorded. Feed orders are named as orders, not generic sales.
  if (shouldShowBoughtRow(kind, recorded('purchase'))) {
    const feedOrders = v.orderFeed?.orders ?? 0;
    rows.push({
      label: feedOrders > 0 ? 'Bought (orders reported)' : 'Bought (sale recorded)',
      value: recorded('purchase'),
      note: 'recorded',
    });
  }
  return rows;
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
        <summary className="cursor-pointer text-sm font-bold">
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
          <summary className="cursor-pointer text-sm font-bold">
            Connect your store orders so “Bought” counts real sales
          </summary>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm text-muted-foreground">
            <li>
              In{' '}
              <button type="button" className="font-semibold text-foreground underline" onClick={() => navigate('/dashboard/settings?tab=api-keys')}>
                Settings → API Keys
              </button>
              , create a key with <strong>Write</strong> permission and copy it — it is shown only once. Keep it on your store’s server, never in website/widget code.
            </li>
            <li>When an order is paid, your store system (or an automation acting for it) sends one POST per order to the address below. Shopify owners can instead forward Shopify’s own order JSON unchanged to the same address with <code>/shopify</code> added at the end (your automation adds the Write key header) — BurFlow maps it for you. BurFlow has no direct Shopify/Whop order-webhook receiver, so Shopify cannot send it on its own yet.</li>
            <li>Re-sending the same order is safe: it is counted once. If it is later refunded or cancelled, send the same <code>orderId</code> again with <code>status</code> set to <code>refunded</code> or <code>cancelled</code> and it stops counting. Testing the connection? Add <code>"test": true</code> to the payload — BurFlow acknowledges it but never counts it as a sale. Do not send customer name, email, phone or address — BurFlow does not store them.</li>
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
function ProactiveHelp({ summary }: {
  summary: NonNullable<ReturnType<typeof proactiveHelpSummary>>;
}) {
  return (
    <div>
      <h3 className="mb-1 text-sm font-bold">Help prompts BurFlow showed visitors</h3>
      <p className="mb-3 text-xs text-muted-foreground">
        BurFlow sometimes offers help before a visitor asks. This is how
        visitors reacted in the last 30 days.
      </p>
      <Bars rows={summary.rows} empty="No help prompts recorded yet." />
      {summary.variantNote && (
        <p className="mt-3 text-xs text-muted-foreground">{summary.variantNote}</p>
      )}
    </div>
  );
}

export default function VisitorInsights({ kind, compact = false }: {
  kind: BusinessKind;
  compact?: boolean;
}) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const canManageApiKeys = isAdmin(user);
  const visitor = useVisitorFunnel(30, true);
  const v = visitor.data;

  if (visitor.loading) {
    return <div className="h-64 animate-pulse rounded-3xl border border-hairline bg-surface" aria-label="Loading visitor activity" />;
  }
  if (visitor.error || !v) {
    return (
      <Panel>
        <PanelHead title="Your visitors" sub="Visitor activity could not be loaded — this is a loading failure, not zero traffic." className="mb-0" />
        <DashButton variant="ghost" className="mt-4" onClick={visitor.reload}>
          <RefreshCw className="size-4" /> Retry
        </DashButton>
      </Panel>
    );
  }

  // Same gate as funnelRows, so heading/note match the rows shown
  // (including the unknown-kind recorded-data rescue).
  const store = shouldShowStoreRows(kind, storeEventTotal(v));
  const recorded = (type: string) =>
    v.engagementFunnel?.stages.find((s) => s.type === type)?.count ?? 0;
  const boughtNote = shouldShowBoughtNote(kind, recorded('purchase'));
  const total = v.totalSessions ?? 0;
  const prev = v.comparison?.previous.totalSessions;
  const daily = (v.dailySessions || []).slice(-14);
  const funnel = funnelRows(v, kind);
  const funnelMax = Math.max(...funnel.map((r) => r.value), 1);
  const sources = (v.sources || []).filter((s) => s.sessions > 0).slice(0, 6)
    .map((s) => ({
      label: visitorSourceLabel(s.source),
      value: s.sessions,
      display: s.sharePct != null ? `${s.sessions} · ${s.sharePct}%` : String(s.sessions),
    }));
  const entry = (v.entryPages || []).slice(0, 5)
    .map((p) => ({ label: visitorPageLabel(p.path), value: p.sessions }));
  const top = (v.topPaths || []).slice(0, 5)
    .map((p) => ({ label: visitorPageLabel(p.path), value: p.views, display: `${p.views} views` }));
  // Exit pages + journeys show on compact Home too (top 3 there):
  // page from/to is a core signal, not a full-report extra. The
  // summary already gates commerce paths per business kind.
  const { exit, journeys } = visitorExitJourneyRows(v, compact);
  const revenueLabel = orderFeedRevenueLabel(v.orderFeed, kind, recorded('purchase'));
  const recordedOutcomes = recordedOutcomeRows(v, kind);
  const proactive = proactiveHelpSummary(v.proactive, compact);
  const trend = visitorTrendSummary(v.comparison, kind, storeEventTotal(v), compact);
  const dwell = (v.dwellBuckets || []).filter((d) => d.exits > 0)
    .map((d) => ({
      label: visitorDwellLabel(d.bucket),
      value: d.exits,
      display: d.sharePct != null ? `${d.exits} · ${d.sharePct}%` : String(d.exits),
    }));
  return (
    <Panel>
      <PanelHead
        title={total > 0 ? `${total.toLocaleString()} visits in the last 30 days` : 'Your visitors'}
        sub={prev != null && total > 0
          ? `${prev.toLocaleString()} in the 30 days before · totals only, no individual visitor records`
          : 'Who came, from where, which pages, how long they stayed — totals only, no individual records'}
        actions={compact ? (
          <DashButton variant="ghost" size="sm" onClick={() => navigate('/dashboard/analytics')}>
            Full visitor report <ArrowRight className="size-3.5" />
          </DashButton>
        ) : undefined}
        className="mb-0"
      />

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
        {recordedOutcomes.length > 0 && (
          <div className="mt-6">
            <h3 className="mb-1 text-sm font-bold">Recorded in the last 30 days</h3>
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
          <div className="mt-6"><ProactiveHelp summary={proactive} /></div>
        )}
        {orderFeedConnectMode(kind, recorded('purchase'), canManageApiKeys) !== 'hidden' && (
          <div className="mt-4"><OrderFeedConnect navigate={navigate} canManageApiKeys={canManageApiKeys} /></div>
        )}
        </>
      ) : (
        <div className="mt-6 space-y-8">
          {daily.some((d) => d.sessions > 0) && (
            <div>
              <h3 className="mb-3 text-sm font-bold">Visitors each day</h3>
              <DayBars
                data={daily.map((d) => d.sessions)}
                labels={daily.map((d, i) => (i === daily.length - 1 ? 'Today' : d.date.slice(8)))}
                height={compact ? 130 : 170}
                emptyText="No visits in the last 14 days."
              />
            </div>
          )}

          <div>
            <h3 className="mb-1 text-sm font-bold">
              {store ? 'How far visitors got — visit to cart to bought' : 'How far visitors got'}
            </h3>
            <p className="mb-3 text-xs text-muted-foreground">
              {store
                ? `Cart and checkout are detected only on pages where BurFlow chat is installed. If checkout happens on another site — for example Shopify’s own checkout page — BurFlow cannot see it, so “Reached checkout” can stay at zero even when people buy. “Bought” counts orders your store reports to BurFlow${(v.orderFeed?.orders ?? 0) > 0 ? ` (${v.orderFeed!.orders} reported in the last 30 days)` : ''} plus sales recorded on leads — until your store reports its orders, real orders may be higher.`
                : boughtNote
                  ? `“Recorded” steps are counted from your leads in the same 30 days. “Bought” counts orders your store reports to BurFlow${(v.orderFeed?.orders ?? 0) > 0 ? ` (${v.orderFeed!.orders} reported in the last 30 days)` : ''} plus sales recorded on leads — until your store reports its orders, real orders may be higher.`
                  : '“Recorded” steps are counted from your leads in the same 30 days.'}
            </p>
            {revenueLabel && (
              <p className="mb-3 text-xs font-semibold text-foreground">{revenueLabel}</p>
            )}
            <div className="space-y-3">
              {funnel.map((row, i) => (
                <HBar key={row.label} label={row.label} value={row.value} max={funnelMax}
                  muted={i > 0}
                  display={i > 0 && funnelPercent(row.value, funnel[0].value) != null
                    ? `${row.value} · ${funnelPercent(row.value, funnel[0].value)}%`
                    : String(row.value)} />
              ))}
              {(v.sequentialTruncated || v.journeysTruncated
                || v.engagementFunnel?.recordedTruncated
                || v.engagementFunnel?.sequentialTruncated) && (
                <p className="pt-1 text-xs text-muted-foreground">
                  Busy period — these counts may undercount slightly.
                </p>
              )}
            </div>
            {orderFeedConnectMode(kind, recorded('purchase'), canManageApiKeys) !== 'hidden' && <OrderFeedConnect navigate={navigate} canManageApiKeys={canManageApiKeys} />}
          </div>

          {proactive && (
            <ProactiveHelp summary={proactive} />
          )}

          <div className="grid gap-8 md:grid-cols-2">
            <div>
              <h3 className="mb-3 text-sm font-bold">Where visitors came from</h3>
              <Bars rows={sources} empty="Source not recorded yet." />
            </div>
            <div>
              <h3 className="mb-3 text-sm font-bold">How long they stayed on a page</h3>
              <Bars rows={dwell} empty="Time on page not measured yet." />
            </div>
            <div>
              <h3 className="mb-3 text-sm font-bold">First page they landed on</h3>
              <Bars rows={entry} empty="No entry pages recorded yet." />
            </div>
            <div>
              <h3 className="mb-3 text-sm font-bold">Most viewed pages</h3>
              <Bars rows={top} empty="No page views recorded yet." />
            </div>
            <div>
              <h3 className="mb-3 text-sm font-bold">Last page before leaving</h3>
              <Bars rows={exit} empty="No exits recorded yet." />
            </div>
            <div>
              <h3 className="mb-3 text-sm font-bold">Common journeys</h3>
              <Bars rows={journeys} empty="No journeys recorded yet." />
            </div>
          </div>
        </div>
      )}
    </Panel>
  );
}
