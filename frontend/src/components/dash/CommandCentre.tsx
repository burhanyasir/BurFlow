import { useNavigate } from 'react-router-dom';
import { Panel } from './ui';
import { DayBars, HBar } from './charts';
import {
  commandCentreView,
  type CommandInput,
} from '../../lib/command-centre-core';
import { formatRecordedMoney } from '../../lib/visitor-insights-core';
import { pathLabelSegments } from '../../lib/visitor-labels-core';

/**
 * Owner Command centre (design: BurFlow_dashboards.pdf pp.1-3,
 * 2027-01-01). Needs-you first: dark-green live-agent banner with
 * takeover, then Orders/Visitors/Chats/Leads/Conversion cards
 * (bookings/demo requests/leads per business kind), visitor
 * behaviour (page from→to, stayed, signal), drop-off funnel, live
 * chats, recent orders/bookings, knowledge gaps with Teach,
 * alerts and orders/bookings per day.
 *
 * Every figure comes from the existing APIs the page already
 * fetches (visitor funnel, analytics, sessions, conversations,
 * leads, bookings, unanswered clusters, action inbox). Anything
 * no API measures renders "—" / "not connected", never a sample
 * number: first-reply time is not stored, a store has no dated
 * daily order series, and visitor behaviour is aggregate only
 * (journeys + dwell distribution, no individual visitor rows).
 */

const DASH = '—';

function timeAgo(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms) || ms < 60_000) return 'just now';
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function initials(label: string): string {
  const parts = label.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'V';
  return parts.slice(0, 2).map((p) => p.charAt(0).toUpperCase()).join('');
}

/** Tiny real-series sparkline (daily visitors / daily chats only —
 *  cards without a measured daily series get none, not a drawing). */
function Sparkline({ data, label }: { data: number[]; label: string }) {
  if (data.length < 2 || Math.max(...data) <= 0) return null;
  const max = Math.max(...data);
  const points = data
    .map((v, i) => `${(i / (data.length - 1)) * 72},${22 - (v / max) * 18}`)
    .join(' ');
  return (
    <svg viewBox="0 0 72 24" className="h-6 w-[72px] shrink-0" role="img" aria-label={label}>
      <polyline points={points} fill="none" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="stroke-primary" />
    </svg>
  );
}

function PanelTitle({ title, actionLabel, onAction }: {
  title: string;
  actionLabel?: string;
  onAction?: () => void;
}) {
  return (
    <div className="mb-3 flex items-center justify-between gap-2">
      <h2 className="text-[15px] font-bold tracking-tight">{title}</h2>
      {actionLabel && onAction && (
        <button
          type="button"
          onClick={onAction}
          className="-my-2 inline-flex min-h-11 shrink-0 items-center rounded-lg px-1 text-xs font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {actionLabel}
        </button>
      )}
    </div>
  );
}

export default function CommandCentre(props: CommandInput) {
  const navigate = useNavigate();
  const view = commandCentreView(props);
  const kind = props.kind || 'unknown';
  const needsYou = props.handoffWaiting ?? null;
  const canTeach = props.canTeach !== false;
  const teachHref = canTeach ? '/dashboard/unanswered' : '/dashboard/knowledge';

  const visitorNote = props.visitorState === 'loading'
    ? 'Loading visitor activity…'
    : props.visitorState === 'no-access'
      ? 'Visitor activity is available to workspace members with staff access — ask a workspace owner or admin if you need it.'
      : props.visitorState === 'error'
        ? 'Visitor activity could not be loaded — this is not zero traffic. Refresh to try again.'
        : null;

  // ── Banner ──────────────────────────────────────────────
  const live = props.widgetInstalled === true;
  const bannerTitle = live
    ? 'Your AI sales agent is live'
    : props.widgetInstalled === false
      ? 'Your AI sales agent is not on your website yet'
      : 'Your AI sales agent';
  const bannerSub = !live && props.widgetInstalled === false
    ? 'Put chat on your website so visitors can start talking to your agent.'
    : needsYou !== null && needsYou > 0
      ? `${props.activeChats != null ? `Chatting with ${props.activeChats} visitor${props.activeChats === 1 ? '' : 's'} now. ` : ''}${needsYou} chat${needsYou === 1 ? '' : 's'} need${needsYou === 1 ? 's' : ''} you.`
      : props.activeChats != null && props.activeChats > 0
        ? `Chatting with ${props.activeChats} visitor${props.activeChats === 1 ? '' : 's'} now. Nothing needs you.`
        : needsYou === 0
          ? 'Nothing needs you right now — your agent is handling chats.'
          : 'Checking what needs you…';
  const revenueTotal = view.revenue.length === 1
    ? formatRecordedMoney(view.revenue[0].amount, view.revenue[0].currency)
    : null;
  const bannerStats: { value: string; label: string }[] = [
    {
      value: view.resolvedWithoutHandoffPct === null ? DASH : `${Math.round(view.resolvedWithoutHandoffPct)}%`,
      label: 'solved without you',
    },
    view.showRevenue
      ? { value: revenueTotal ?? DASH, label: 'sold through chat' }
      : {
          value: view.outcomeCount === null ? DASH : view.outcomeCount.toLocaleString(),
          label: kind === 'saas' ? 'demo requests' : kind === 'booking' ? 'bookings asked' : 'leads recorded',
        },
    { value: DASH, label: 'first reply · not measured yet' },
  ];

  // ── KPI cards ───────────────────────────────────────────
  const chatsValue = props.chatsThisWeek ?? null;
  const leadsValue = view.leadsRecorded ?? props.leadsTotal ?? null;
  const kpis: {
    label: string; value: string; sub: string; href: string; spark?: number[]; sparkLabel?: string;
  }[] = [
    {
      label: view.outcomeCardLabel,
      value: view.outcomeCount === null ? DASH : view.outcomeCount.toLocaleString(),
      sub: view.outcomeCount === null
        ? 'Not measured yet'
        : revenueTotal && view.showRevenue
          ? `${revenueTotal} recorded · last 7 days`
          : 'Last 7 days',
      href: '/dashboard/leads?view=orders',
    },
    {
      label: 'Visitors',
      value: view.visitors === null ? DASH : view.visitors.toLocaleString(),
      sub: view.visitors === null
        ? 'Visitor tracking fills this in'
        : view.visitorsDeltaPct === null
          ? 'Last 7 days'
          : `${view.visitorsDeltaPct > 0 ? '+' : ''}${view.visitorsDeltaPct}% on last week`,
      href: '/dashboard/analytics',
      spark: view.dailyVisitors,
      sparkLabel: `Visitors each day: ${view.dailyVisitors.join(', ')}`,
    },
    {
      label: 'Chats',
      value: chatsValue === null ? DASH : `${chatsValue.toLocaleString()}${props.chatsThisWeekIsFloor ? '+' : ''}`,
      sub: chatsValue === null
        ? 'Could not be loaded'
        : view.resolvedWithoutHandoffPct === null
          ? 'Last 7 days'
          : `${Math.round(view.resolvedWithoutHandoffPct)}% solved by AI · last 7 days`,
      href: '/dashboard/conversations',
      spark: props.dailyChats,
      sparkLabel: `Chats each day: ${(props.dailyChats ?? []).join(', ')}`,
    },
    {
      label: 'Leads',
      value: leadsValue === null ? DASH : leadsValue.toLocaleString(),
      sub: leadsValue === null
        ? 'Not measured yet'
        : view.leadsRecorded !== null
          ? props.leadsTotal != null
            ? `Last 7 days · ${props.leadsTotal.toLocaleString()} in your CRM`
            : 'Last 7 days'
          : 'In your CRM',
      href: '/dashboard/leads',
    },
    {
      label: 'Conversion',
      value: view.overallConversionPct === null ? DASH : `${view.overallConversionPct}%`,
      sub: view.overallConversionPct === null
        ? 'Not measured yet'
        : `Of visitors · ${view.outcomeCardLabel.toLowerCase()}`,
      href: '/dashboard/analytics',
    },
  ];

  // Biggest design-funnel gap, in plain words.
  let biggestGap: string | null = null;
  {
    let worst = 0;
    for (let i = 1; i < view.designFunnel.length; i++) {
      const prev = view.designFunnel[i - 1];
      const row = view.designFunnel[i];
      if (prev.value > 0) {
        const drop = (1 - row.value / prev.value) * 100;
        if (drop > worst) {
          worst = drop;
          biggestGap = `Biggest gap: ${prev.label.toLowerCase()} to ${row.label.toLowerCase()} — ${Math.round(drop)}% leave here.`;
        }
      }
    }
    if (worst < 30) biggestGap = null;
  }

  const recentTitle = kind === 'booking'
    ? 'Recent bookings'
    : kind === 'saas'
      ? 'Recent demo requests'
      : view.showRevenue || kind === 'store'
        ? 'Recent orders'
        : 'Recent leads';
  const perDayTitle = kind === 'booking'
    ? 'Bookings per day'
    : kind === 'saas'
      ? 'Demo requests per day'
      : 'Orders per day';

  const alertTag = (alertKind: string): string => {
    switch (alertKind) {
      case 'handoff': return 'Urgent';
      case 'unanswered': return 'Unanswered';
      case 'order': return 'Order';
      case 'booking': return kind === 'saas' ? 'Demo' : 'Booking';
      default: return 'Follow-up';
    }
  };

  return (
    <section aria-label="Command centre" className="space-y-4">
      {/* ── Live agent banner: needs-you first ── */}
      <div className="rounded-3xl bg-[var(--dash-banner)] p-5 text-white shadow-soft sm:p-6">
        <div className="flex flex-wrap items-center gap-x-8 gap-y-4">
          <div className="min-w-0 flex-1 basis-64">
            <p className="flex items-center gap-2 text-base font-bold tracking-tight sm:text-lg">
              <span aria-hidden="true" className={`size-2.5 shrink-0 rounded-full ${live ? 'bg-[var(--dash-lime)]' : 'bg-white/40'}`} />
              {bannerTitle}
            </p>
            <p className="mt-1 text-sm text-white/80">{bannerSub}</p>
          </div>
          <dl className="flex flex-wrap items-center gap-x-8 gap-y-3">
            {bannerStats.map((s) => (
              <div key={s.label}>
                <dd className="font-display text-2xl font-bold tabular-nums tracking-tight text-[var(--dash-lime)]">{s.value}</dd>
                <dt className="text-xs text-white/70">{s.label}</dt>
              </div>
            ))}
          </dl>
          {live || props.widgetInstalled === null ? (
            <button
              type="button"
              onClick={() => navigate(needsYou !== null && needsYou > 0 ? '/agent' : '/dashboard/conversations')}
              className="inline-flex min-h-11 shrink-0 items-center rounded-full bg-[var(--dash-lime)] px-5 text-sm font-bold text-[var(--dash-banner)] transition hover:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              {needsYou !== null && needsYou > 0 ? 'Take over' : 'Open live chats'}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => navigate('/dashboard/widget')}
              className="inline-flex min-h-11 shrink-0 items-center rounded-full bg-[var(--dash-lime)] px-5 text-sm font-bold text-[var(--dash-banner)] transition hover:brightness-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
            >
              Put chat on my website
            </button>
          )}
        </div>
      </div>

      {/* ── KPI cards (big on mobile, five across on desktop) ── */}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-5">
        {kpis.map((k, i) => (
          <button
            key={k.label}
            type="button"
            onClick={() => navigate(k.href)}
            aria-label={`${k.label}: ${k.value}. ${k.sub}`}
            className={`rounded-3xl border border-hairline bg-surface p-5 text-start shadow-soft transition hover:-translate-y-0.5 hover:shadow-lift focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${i === kpis.length - 1 ? 'col-span-2 xl:col-span-1' : ''}`}
          >
            <span className="flex items-start justify-between gap-2">
              <span className="text-[13px] font-medium text-muted-foreground">{k.label}</span>
              {k.spark && <Sparkline data={k.spark} label={k.sparkLabel ?? ''} />}
            </span>
            <span className="mt-1 block font-display text-3xl font-bold tabular-nums tracking-tight sm:text-4xl">{k.value}</span>
            <span className="mt-1 block text-xs text-muted-foreground">{k.sub}</span>
          </button>
        ))}
      </div>

      {/* ── Behaviour / drop-off / live chats ── */}
      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-12">
        <Panel padding="sm" className="xl:col-span-5">
          <PanelTitle title="Visitor behaviour" actionLabel="All visitors" onAction={() => navigate('/dashboard/analytics')} />
          {view.journeys.length === 0 ? (
            <p className="py-3 text-sm text-muted-foreground">
              {visitorNote ?? 'No visitor journeys recorded yet — page from → to appears here automatically once visits are tracked.'}
            </p>
          ) : (
            <>
              <div className="grid grid-cols-[1fr_auto_auto] gap-x-3 border-b border-hairline pb-2 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
                <span>Page from → to</span><span>Visitors</span><span>Signal</span>
              </div>
              <ul className="divide-y divide-hairline">
                {view.journeys.map((j) => (
                  <li key={j.label} className="grid grid-cols-[1fr_auto_auto] items-center gap-x-3 py-2.5 text-sm">
                    <span className="min-w-0 truncate" title={j.label} dir="ltr">
                      {pathLabelSegments(j.label).map((seg, i) => (seg.separator
                        ? <span key={i}>{seg.text}</span>
                        : <bdi key={i}>{seg.text}</bdi>))}
                    </span>
                    <span className="font-bold tabular-nums">{j.sessions.toLocaleString()}</span>
                    <span className="rounded-full bg-ember-soft px-2 py-0.5 text-[11px] font-semibold text-accent-foreground">
                      {j.sharePct === null ? DASH : `${j.sharePct}% of visitors`}
                    </span>
                  </li>
                ))}
              </ul>
              {view.dwellRows.length > 0 && (
                <p className="mt-3 text-xs text-muted-foreground">
                  <span className="font-semibold text-foreground">Stayed: </span>
                  {view.dwellRows.map((d) => `${d.label} ${d.sharePct === null ? DASH : `${d.sharePct}%`}`).join(' · ')}
                </p>
              )}
              <p className="mt-2 text-[11px] text-muted-foreground">Totals only — no individual visitor records, consenting visitors only.</p>
            </>
          )}
        </Panel>

        <Panel padding="sm" className="xl:col-span-4">
          <PanelTitle title="Where visitors drop off" actionLabel="Analytics" onAction={() => navigate('/dashboard/analytics')} />
          {view.designFunnel.length === 0 ? (
            <p className="py-3 text-sm text-muted-foreground">
              {visitorNote ?? 'No visitor journey recorded yet — the drop-off funnel appears once visits are tracked.'}
            </p>
          ) : (
            <div className="space-y-3.5 pt-1">
              {view.designFunnel.map((row, i) => (
                <HBar
                  key={row.label}
                  label={row.label}
                  value={row.value}
                  max={Math.max(view.designFunnel[0].value, 1)}
                  muted={i > 0}
                  display={`${row.value.toLocaleString()}${row.sharePct === null ? '' : ` · ${row.sharePct}%`}`}
                />
              ))}
              {biggestGap && <p className="text-xs font-semibold text-primary">{biggestGap}</p>}
            </div>
          )}
        </Panel>

        <Panel padding="sm" className="lg:col-span-2 xl:col-span-3">
          <PanelTitle title="Live chats" actionLabel="Open inbox" onAction={() => navigate('/dashboard/conversations')} />
          {props.liveChatsState === 'loading' ? (
            <p className="py-3 text-sm text-muted-foreground" role="status">Loading chats…</p>
          ) : props.liveChatsState === 'error' ? (
            <p className="py-3 text-sm text-muted-foreground">Chats could not be loaded — this is not zero chats.</p>
          ) : view.liveChats.length === 0 ? (
            <p className="py-3 text-sm text-muted-foreground">No chats yet. New visitor chats appear here, and anything that needs you jumps to the top.</p>
          ) : (
            <ul className="divide-y divide-hairline">
              {view.liveChats.map((chat) => (
                <li key={chat.id}>
                  <button
                    type="button"
                    onClick={() => navigate(chat.href)}
                    aria-label={`${chat.label}, ${chat.status === 'needs-you' ? 'needs you' : chat.status}, ${timeAgo(chat.at)}${chat.snippet ? `: ${chat.snippet}` : ''}`}
                    className="flex w-full min-h-11 items-center gap-3 rounded-xl px-1 py-2.5 text-start transition hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span aria-hidden="true" className="grid size-9 shrink-0 place-items-center rounded-full bg-ember-soft text-xs font-bold text-accent-foreground">
                      {initials(chat.label)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold"><bdi>{chat.label}</bdi> <span className="font-normal text-muted-foreground">· {timeAgo(chat.at)}</span></span>
                      {chat.snippet && <span className="block truncate text-xs text-muted-foreground" dir="auto">{chat.snippet}</span>}
                    </span>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold ${chat.status === 'needs-you' ? 'bg-warning-300/30 text-foreground' : chat.status === 'active' ? 'bg-ember-soft text-accent-foreground' : 'bg-surface-2 text-muted-foreground'}`}>
                      {chat.status === 'needs-you' ? 'Needs you' : chat.status === 'active' ? 'Active' : 'Ended'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </div>

      {/* ── Recent outcomes / gaps / alerts / per day ── */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-12">
        <Panel padding="sm" className="sm:col-span-2 xl:col-span-4">
          <PanelTitle title={recentTitle} actionLabel="Open CRM" onAction={() => navigate('/dashboard/leads?view=orders')} />
          {props.recentState === 'loading' ? (
            <p className="py-3 text-sm text-muted-foreground" role="status">Loading…</p>
          ) : props.recentState === 'error' ? (
            <p className="py-3 text-sm text-muted-foreground">Could not be loaded — this is not zero.</p>
          ) : view.recentOutcomes.length === 0 ? (
            <p className="py-3 text-sm text-muted-foreground">
              {view.showRevenue && (view.orders ?? 0) > 0
                ? `${view.orders} order${view.orders === 1 ? '' : 's'} reported in the last 7 days${revenueTotal ? ` (${revenueTotal})` : ''} — the order list itself is not connected, so totals only.`
                : kind === 'booking' || kind === 'saas'
                  ? `No ${kind === 'saas' ? 'demo requests' : 'booking requests'} yet. Requests from chat appear here for you to confirm.`
                  : 'No recorded orders yet. Sales recorded on a lead in your CRM appear here.'}
            </p>
          ) : (
            <ul className="divide-y divide-hairline">
              {view.recentOutcomes.map((row) => (
                <li key={row.id}>
                  <button
                    type="button"
                    onClick={() => navigate(row.href)}
                    className="flex w-full min-h-11 items-center gap-3 rounded-xl px-1 py-2.5 text-start transition hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold"><bdi>{row.label}</bdi></span>
                      {row.detail && <span className="block truncate text-xs text-muted-foreground" dir="auto">{row.detail}</span>}
                    </span>
                    {row.amountLabel && <span className="shrink-0 text-sm font-bold tabular-nums">{row.amountLabel}</span>}
                    {row.statusLabel && (
                      <span className="shrink-0 rounded-full bg-ember-soft px-2 py-0.5 text-[11px] font-semibold text-accent-foreground">{row.statusLabel}</span>
                    )}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </Panel>

        <Panel padding="sm" className="xl:col-span-3">
          <PanelTitle title="Knowledge gaps" actionLabel="Teach your agent" onAction={() => navigate(teachHref)} />
          {props.knowledgeGapsState === 'loading' ? (
            <p className="py-3 text-sm text-muted-foreground" role="status">Loading questions…</p>
          ) : props.knowledgeGapsState === 'error' ? (
            <p className="py-3 text-sm text-muted-foreground">Questions your agent could not answer could not be loaded — not zero.</p>
          ) : view.knowledgeGapRows.length === 0 ? (
            <p className="py-3 text-sm text-muted-foreground">
              {props.knowledgeGapsState === 'no-access' && (view.knowledgeGaps ?? 0) > 0
                ? `${view.knowledgeGaps} question${view.knowledgeGaps === 1 ? '' : 's'} waiting — a workspace admin can teach the answers.`
                : (view.knowledgeGaps ?? 0) > 0
                  ? `${view.knowledgeGaps} question${view.knowledgeGaps === 1 ? '' : 's'} waiting for an answer.`
                  : 'Nothing waiting — your agent could answer what visitors asked.'}
            </p>
          ) : (
            <ul className="divide-y divide-hairline">
              {view.knowledgeGapRows.map((gap) => (
                <li key={gap.question} className="flex items-center gap-3 py-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold" dir="auto" title={gap.question}>{gap.question}</span>
                    <span className="block text-xs text-muted-foreground">
                      {gap.askedTimes === null ? 'Asked in chat' : `Asked ${gap.askedTimes} time${gap.askedTimes === 1 ? '' : 's'}`}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => navigate(teachHref)}
                    aria-label={`Teach your agent: ${gap.question}`}
                    className="inline-flex min-h-11 shrink-0 items-center rounded-full border border-hairline bg-surface px-4 text-xs font-bold transition hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    Teach
                  </button>
                </li>
              ))}
            </ul>
          )}
          {props.knowledgeReadyLabel && (
            <p className="mt-3 border-t border-hairline pt-3 text-xs text-muted-foreground">{props.knowledgeReadyLabel}</p>
          )}
        </Panel>

        <Panel padding="sm" className="xl:col-span-3">
          <PanelTitle title="Alerts" />
          {view.inboxAlerts.length === 0 && view.alerts.length === 0 ? (
            <p className="py-3 text-sm text-muted-foreground">
              {props.inboxState === 'error'
                ? 'Could not check what needs you — nothing is shown as zero. Refresh to try again.'
                : needsYou === null ? 'Checking what needs you…' : 'Nothing needs you right now.'}
            </p>
          ) : (
            <ul className="space-y-1">
              {view.inboxAlerts.map((alert) => (
                <li key={alert.id}>
                  <button
                    type="button"
                    onClick={() => navigate(alert.href)}
                    className="flex w-full min-h-11 items-start gap-2.5 rounded-xl px-1 py-2 text-start transition hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span className={`mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold ${alert.kind === 'handoff' || alert.kind === 'unanswered' ? 'bg-warning-300/30 text-foreground' : 'bg-ember-soft text-accent-foreground'}`}>
                      {alertTag(alert.kind)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium" dir="auto">{alert.title}</span>
                      {alert.detail && <span className="block truncate text-xs text-muted-foreground" dir="auto">{alert.detail}</span>}
                    </span>
                    <span className="shrink-0 text-[11px] text-muted-foreground">{timeAgo(alert.createdAt)}</span>
                  </button>
                </li>
              ))}
              {view.inboxAlerts.length === 0 && view.alerts.map((alert) => (
                <li key={alert.text}>
                  <button
                    type="button"
                    onClick={() => navigate(alert.href)}
                    className="flex w-full min-h-11 items-start gap-2.5 rounded-xl px-1 py-2 text-start text-sm transition hover:bg-surface-2/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <span aria-hidden="true" className={alert.level === 'action' ? 'text-primary' : 'text-muted-foreground'}>
                      {alert.level === 'good' ? '✓' : alert.level === 'action' ? '●' : '○'}
                    </span>
                    <span>{alert.text}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {props.inboxTruncatedNote && (
            <p role="status" className="mt-2 text-[11px] text-muted-foreground">{props.inboxTruncatedNote}</p>
          )}
        </Panel>

        <Panel padding="sm" className="sm:col-span-2 xl:col-span-2">
          <PanelTitle title={perDayTitle} />
          {view.outcomePerDay ? (
            <DayBars
              data={view.outcomePerDay.map((d) => d.count)}
              labels={view.outcomePerDay.map((d) => d.label)}
              height={150}
              emptyText={`No ${kind === 'saas' ? 'demo requests' : 'bookings'} in the last 7 days.`}
            />
          ) : (
            <div className="py-2">
              <p className="font-display text-3xl font-bold tabular-nums">{DASH}</p>
              <p className="mt-1 text-xs text-muted-foreground">
                Not connected — order totals are recorded, but no daily order series exists yet, so no bars are drawn.
              </p>
              <button
                type="button"
                onClick={() => navigate('/dashboard/analytics')}
                className="mt-1 inline-flex min-h-11 items-center rounded-lg text-xs font-semibold text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                See visitor days in Analytics
              </button>
            </div>
          )}
        </Panel>
      </div>
    </section>
  );
}
