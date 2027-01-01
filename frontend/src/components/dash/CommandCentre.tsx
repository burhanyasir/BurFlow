import { useNavigate } from 'react-router-dom';
import { Panel, PanelHead, DashButton } from './ui';
import { HBar } from './charts';
import {
  commandCentreView, hourLabel,
  type CommandInput,
} from '../../lib/command-centre-core';
import { formatRecordedMoney } from '../../lib/visitor-insights-core';

/**
 * Command Centre (Burhan pick A, 2026-12-30) — rich analytics
 * home panel: revenue attribution, conversion funnel, agent
 * accuracy/resolution, knowledge gaps, visitor cohorts, busy
 * hours, product performance, lead quality, sentiment (CSAT
 * proxy, labelled honestly), response-time slot (not measured
 * yet until the backend stores it) and rule-based alerts.
 * Existing palette only; per-vertical signals via the core.
 * Every figure measured or "—", never invented.
 */
export default function CommandCentre(props: CommandInput) {
  const navigate = useNavigate();
  const view = commandCentreView(props);
  const dash = '—';
  const money = (amount: number, currency: string) => formatRecordedMoney(amount, currency);
  const busyMax = Math.max(...view.busyHours.map((b) => b.chats), 0);
  const funnelMax = Math.max(...view.funnel.map((f) => f.sessions), 0);

  const kpis: { label: string; value: string; sub: string; href: string }[] = [
    {
      label: 'Visitors (30 days)',
      value: view.visitors === null ? dash : view.visitors.toLocaleString(),
      sub: view.visitorToChatPct === null ? 'Visitor tracking fills this in' : `${view.visitorToChatPct}% started a chat`,
      href: '/dashboard/analytics',
    },
    {
      label: 'Chats',
      value: view.chats === null ? dash : view.chats.toLocaleString(),
      sub: view.chatToLeadPct === null ? 'Not measured yet' : `${view.chatToLeadPct}% became leads`,
      href: '/dashboard/conversations',
    },
    {
      label: view.outcomeLabel,
      value: view.outcomeCount === null ? dash : view.outcomeCount.toLocaleString(),
      sub: view.overallConversionPct === null ? 'Conversion not measured yet' : `${view.overallConversionPct}% of visitors converted`,
      href: '/dashboard/leads',
    },
    {
      label: 'Agent accuracy',
      value: view.agentAccuracyPct === null ? dash : `${Math.round(view.agentAccuracyPct)}%`,
      sub: view.agentAccuracyPct === null ? 'Not measured yet' : 'Answers grounded in your info',
      href: '/dashboard/knowledge',
    },
    {
      label: 'Resolved without you',
      value: view.resolvedWithoutHandoffPct === null ? dash : `${view.resolvedWithoutHandoffPct}%`,
      sub: view.handoffRatePct === null ? 'Not measured yet' : `${view.handoffRatePct}% needed a human`,
      href: '/agent',
    },
  ];

  return (
    <section aria-label="Command Centre" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-bold tracking-tight sm:text-lg">Command Centre</h2>
        <DashButton variant="ghost" size="sm" onClick={() => navigate('/dashboard/analytics')}>
          Full analytics
        </DashButton>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-5">
        {kpis.map((k) => (
          <button
            key={k.label}
            type="button"
            onClick={() => navigate(k.href)}
            aria-label={`${k.label}: ${k.value}`}
            className="rounded-3xl border border-hairline bg-surface p-5 text-left shadow-soft transition hover:-translate-y-0.5 hover:shadow-lift focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className="text-[13px] font-medium text-muted-foreground">{k.label}</span>
            <span className="mt-1 block font-display text-3xl font-bold tabular-nums tracking-tight">{k.value}</span>
            <span className="mt-1 block text-xs text-muted-foreground">{k.sub}</span>
          </button>
        ))}
      </div>

      {view.alerts.length > 0 && (
        <Panel>
          <PanelHead title="Alerts" sub="What needs you, and what is fine" className="mb-0" />
          <ul className="mt-4 space-y-2">
            {view.alerts.map((alert) => (
              <li key={alert.text}>
                <button
                  type="button"
                  onClick={() => navigate(alert.href)}
                  className="flex w-full items-start gap-2 rounded-2xl border border-hairline p-3 text-left text-sm transition hover:shadow-soft focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <span aria-hidden="true" className={alert.level === 'action' ? 'text-primary' : 'text-muted-foreground'}>
                    {alert.level === 'good' ? '✓' : alert.level === 'action' ? '●' : '○'}
                  </span>
                  <span>{alert.text}</span>
                </button>
              </li>
            ))}
          </ul>
        </Panel>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel>
          <PanelHead title="Conversion funnel" sub="Visitors to outcome, step by step" className="mb-0" />
          {view.funnel.length === 0 ? (
            <p className="mt-5 text-sm text-muted-foreground">No visitor journey recorded yet — it appears here automatically once visits are tracked.</p>
          ) : (
            <div className="mt-5 space-y-3.5">
              {view.funnel.map((row) => (
                <HBar
                  key={row.type}
                  label={row.type.replace(/_/g, ' ')}
                  value={row.sessions}
                  max={funnelMax}
                  display={`${row.sessions.toLocaleString()}${row.fromPrevPct === null ? '' : ` · ${row.fromPrevPct}%`}`}
                />
              ))}
              {view.biggestDrop && (
                <p className="text-xs text-muted-foreground">
                  Biggest drop: {view.biggestDrop.dropPct}% leave between {view.biggestDrop.from.replace(/_/g, ' ')} and {view.biggestDrop.to.replace(/_/g, ' ')}.
                </p>
              )}
            </div>
          )}
        </Panel>

        {view.showRevenue ? (
          <Panel>
            <PanelHead title="Revenue attribution" sub="Recorded orders and the visitors behind them" className="mb-0" />
            {view.revenue.length === 0 ? (
              <p className="mt-5 text-sm text-muted-foreground">No recorded order revenue yet. Connect your store order feed and bought revenue shows here with its source visitor.</p>
            ) : (
              <div className="mt-5 space-y-3 text-sm">
                {view.revenue.map((r) => (
                  <p key={r.currency} className="flex justify-between gap-3">
                    <span className="text-muted-foreground">{r.orders} order{r.orders === 1 ? '' : 's'} ({r.currency})</span>
                    <strong className="tabular-nums">{money(r.amount, r.currency)}</strong>
                  </p>
                ))}
                <p className="flex justify-between gap-3">
                  <span className="text-muted-foreground">Revenue per visitor</span>
                  <strong className="tabular-nums">{view.revenuePerVisitor ? money(view.revenuePerVisitor.amount, view.revenuePerVisitor.currency) : dash}</strong>
                </p>
                <p className="flex justify-between gap-3">
                  <span className="text-muted-foreground">Orders linked to a visitor</span>
                  <strong className="tabular-nums">{view.linkedOrderSharePct === null ? dash : `${view.linkedOrderSharePct}%`}</strong>
                </p>
              </div>
            )}
          </Panel>
        ) : (
          <Panel>
            <PanelHead title="Lead quality" sub="How ready your leads are" className="mb-0" />
            <div className="mt-5 space-y-3 text-sm">
              <p className="flex justify-between gap-3"><span className="text-muted-foreground">Average lead score</span><strong className="tabular-nums">{view.leadQuality === null ? dash : Math.round(view.leadQuality)}</strong></p>
              <p className="flex justify-between gap-3"><span className="text-muted-foreground">{view.intentLabel}</span><strong className="tabular-nums">{view.buyingIntentPct === null ? dash : `${view.buyingIntentPct}%`}</strong></p>
              <p className="flex justify-between gap-3"><span className="text-muted-foreground">Chats that became leads</span><strong className="tabular-nums">{view.chatToLeadPct === null ? dash : `${view.chatToLeadPct}%`}</strong></p>
            </div>
          </Panel>
        )}

        <Panel>
          <PanelHead title="Busy hours" sub={view.peakHour === null ? 'From your latest chats' : `Busiest around ${hourLabel(view.peakHour)}`} className="mb-0" />
          {view.busyHoursState === 'loading' ? (
            <p className="mt-5 text-sm text-muted-foreground" role="status">Loading your chats…</p>
          ) : view.busyHoursState === 'unavailable' ? (
            <p className="mt-5 text-sm text-muted-foreground">Busy hours could not be worked out from the chats loaded right now — this is not zero chats. Refresh to try again.</p>
          ) : busyMax === 0 ? (
            <p className="mt-5 text-sm text-muted-foreground">No chats yet — busy hours appear after the first conversations.</p>
          ) : (
            <div className="mt-5 flex h-24 items-end gap-1" role="img" aria-label={`Chats by hour, busiest around ${view.peakHour === null ? 'unknown' : hourLabel(view.peakHour)}`}>
              {view.busyHours.map((b) => (
                <div
                  key={b.hour}
                  title={`${hourLabel(b.hour)}: ${b.chats} chat${b.chats === 1 ? '' : 's'}`}
                  className="min-w-0 flex-1 rounded-t bg-primary/70"
                  style={{ height: `${Math.max(4, (b.chats / busyMax) * 100)}%` }}
                />
              ))}
            </div>
          )}
          <div className="mt-2 flex justify-between text-[11px] text-muted-foreground"><span>12am</span><span>6am</span><span>12pm</span><span>6pm</span><span>11pm</span></div>
        </Panel>

        <Panel>
          <PanelHead title="Where visitors come from" sub="Visitor cohorts by source" className="mb-0" />
          {view.cohorts.length === 0 ? (
            <p className="mt-5 text-sm text-muted-foreground">No visitor sources recorded yet.</p>
          ) : (
            <div className="mt-5 space-y-3.5">
              {view.cohorts.map((c) => (
                <HBar key={c.source} label={c.source} value={c.sessions} max={Math.max(...view.cohorts.map((x) => x.sessions), 0)} display={`${c.sessions.toLocaleString()}${c.sharePct === null ? '' : ` · ${c.sharePct}%`}`} />
              ))}
            </div>
          )}
          {view.dwell.length > 0 && (
            <p className="mt-4 text-xs text-muted-foreground">
              Time on page: {view.dwell.map((d) => `${d.bucket} ${d.sharePct === null ? dash : `${d.sharePct}%`}`).join(' · ')}
            </p>
          )}
        </Panel>

        <Panel>
          <PanelHead title={view.showRevenue ? 'Product performance' : 'Top pages & actions'} sub="What visitors look at and click" className="mb-0" />
          {view.productPerformance.length === 0 && view.topCtas.length === 0 ? (
            <p className="mt-5 text-sm text-muted-foreground">No product or page views recorded yet.</p>
          ) : (
            <div className="mt-5 space-y-3.5">
              {view.productPerformance.map((p) => (
                <HBar key={p.name} label={p.name} value={p.views} max={Math.max(...view.productPerformance.map((x) => x.views), 0)} display={p.views.toLocaleString()} pathLabel />
              ))}
              {view.topCtas.map((c) => (
                <p key={c.name} className="flex justify-between gap-3 text-sm">
                  <span className="text-muted-foreground">{c.name}</span>
                  <strong className="tabular-nums">{c.count.toLocaleString()} clicks</strong>
                </p>
              ))}
            </div>
          )}
        </Panel>

        <Panel>
          <PanelHead title="Agent health" sub="Accuracy, gaps and visitor mood" className="mb-0" />
          <div className="mt-5 space-y-3 text-sm">
            <p className="flex justify-between gap-3"><span className="text-muted-foreground">Knowledge gaps waiting</span><strong className="tabular-nums">{view.knowledgeGaps === null ? dash : view.knowledgeGaps.toLocaleString()}</strong></p>
            <p className="flex justify-between gap-3"><span className="text-muted-foreground">Average chat length</span><strong className="tabular-nums">{view.avgTurns === null ? dash : `${view.avgTurns} messages`}</strong></p>
            <p className="flex justify-between gap-3"><span className="text-muted-foreground">Visitor sentiment</span><strong className="tabular-nums">{view.sentiment === null ? dash : view.sentiment.toFixed(2)}</strong></p>
            <p className="flex justify-between gap-3"><span className="text-muted-foreground">Response time</span><strong className="tabular-nums">Not measured yet</strong></p>
            {view.topObjections.length > 0 && (
              <p className="text-xs text-muted-foreground">
                Top concerns: {view.topObjections.map((o) => `${o.name} (${o.count})`).join(' · ')}
              </p>
            )}
            <DashButton variant="ghost" size="sm" onClick={() => navigate('/dashboard/unanswered')}>
              Teach your agent
            </DashButton>
          </div>
        </Panel>
      </div>
    </section>
  );
}
