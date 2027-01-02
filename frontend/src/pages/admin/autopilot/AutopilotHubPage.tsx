import { useCallback, useEffect, useRef, useState } from 'react';
import { AlarmClock, AlertTriangle, Bot, Check, Copy, Mail, Radio, RefreshCw, Sparkles, Timer, Users, X } from 'lucide-react';
import { DashboardLayout } from '../../../components/dashboard';
import { PageHead, DashButton, Panel, StatCard, EmptyState } from '../../../components/dash/ui';
import { fetchWithAuth } from '../../../lib/api-client';
import { SingleFlight, withTimeout } from '../../../lib/poll-guard-core';
import { useBusinessKind, shouldShowBookingRow, customersLabel, roiValueLabel, roiExpectedLabel, roiCloseRateLabel } from '../../../lib/business-kind';
import { countOrNull } from '../dashboard/dashboardMetrics';

/**
 * Automatic follow-ups: reply times, team availability, chats waiting with
 * suggested replies, follow-ups that need approval and regular results
 * reports. Drafts are never sent automatically; follow-ups need approval
 * and recorded consent; money figures stay blank until real inputs are saved.
 */

interface Channel {
  id: string; label: string; status: string; configured: boolean; detail: string;
  conversations: number; waiting: number; breached: number; lastActivityAt: string | null;
}
interface InboxRow {
  conversationId: string; channel: string; status: string; waitingMinutes: number | null;
  visitorName: string | null; visitorEmail: string | null; preview: string | null; leadScore: number | null;
}
interface Draft { id: string; label: string; text: string; rationale: string }
interface Copilot {
  topic: string; nextBestAction: string; confidence: number; riskFlags: string[]; drafts: Draft[];
  messageWindow?: { total: number; shown: number; truncated: boolean };
}
interface QueuedItem {
  leadId: string; name: string | null; email: string | null; leadScore: number;
  consent: string; channel: string | null; draft: string | null;
}

// Presence-beat bound (lat0432): the 30s heartbeat used to fire
// unbounded POSTs, stacking hung sockets on a cold-wake host. The beat
// is idempotent ('available' state, 90s server TTL), so bounding it at
// 20s cannot double-apply — the next beat retries inside the TTL.
const PRESENCE_BEAT_TIMEOUT_MS = 20_000;

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetchWithAuth(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data as T;
}

const statusTone: Record<string, string> = {
  breached: 'text-error-500', at_risk: 'text-warning-600', waiting: 'text-info-500',
  answered: 'text-success-500', live: 'text-success-500', needs_setup: 'text-warning-600',
};

function plainStatus(status: string): string {
  const map: Record<string, string> = {
    breached: 'Reply target missed', at_risk: 'Waiting too long',
    waiting: 'Waiting', answered: 'Answered', live: 'Connected',
    needs_setup: 'Needs setup',
  };
  if (map[status]) return map[status];
  const words = status.replace(/[_-]+/g, ' ').trim().toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export default function AutopilotHubPage() {
  const { kind } = useBusinessKind();
  const [data, setData] = useState<any>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [copilot, setCopilot] = useState<Copilot | null>(null);
  const [copilotFor, setCopilotFor] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [recipients, setRecipients] = useState('');
  const [cadence, setCadence] = useState('weekly');
  const [dealValue, setDealValue] = useState('');
  const [closeRate, setCloseRate] = useState('');
  const [monthlyCost, setMonthlyCost] = useState('');

  const load = useCallback(async () => {
    try {
      const overview = await api<any>('/api/autopilot/overview');
      setData(overview);
      setRecipients((overview.config.roi.recipients || []).join(', '));
      setCadence(overview.config.roi.cadence);
      setDealValue(overview.config.roi.avgDealValue ?? '');
      setCloseRate(overview.config.roi.closeRatePct ?? '');
      setMonthlyCost(overview.config.roi.monthlyCost ?? '');
      setError(null);
    } catch (err: any) {
      setError(err?.message || 'Failed to load automatic follow-ups');
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // Availability check-in: keeps this person visible to the team while
  // the page is open. The API marks people offline when check-ins stop.
  const presenceGuardRef = useRef(new SingleFlight());
  useEffect(() => {
    const beat = () => {
      presenceGuardRef.current.run('presence', () =>
        withTimeout(PRESENCE_BEAT_TIMEOUT_MS, undefined, (signal) =>
          api('/api/autopilot/presence', { method: 'POST', body: JSON.stringify({ status: 'available' }), signal }),
        ),
      ).catch(() => {});
    };
    beat();
    const timer = setInterval(beat, 30_000);
    return () => clearInterval(timer);
  }, []);

  const act = async (key: string, fn: () => Promise<string>) => {
    setBusy(key);
    setNotice(null);
    try {
      setNotice(await fn());
      await load();
    } catch (err: any) {
      setError(err?.message || 'Action failed');
    } finally {
      setBusy(null);
    }
  };

  const openCopilot = async (row: InboxRow) => {
    setCopilotFor(row.conversationId);
    setCopilot(null);
    try {
      setCopilot(await api<Copilot>(`/api/autopilot/copilot/${row.conversationId}`, {
        method: 'POST', body: JSON.stringify({ tone: 'friendly' }),
      }));
    } catch (err: any) {
      setError(err?.message || 'Could not draft replies');
    }
  };

  const saveConfig = (patch: any) => api('/api/autopilot/config', {
    method: 'PUT',
    body: JSON.stringify({ ...data.config, ...patch }),
  });

  if (!data && !error) {
    return (
      <DashboardLayout>
        <PageHead title="Automatic follow-ups" sub="Loading who is waiting and what needs your approval…" />
        <div className="h-40 animate-pulse rounded-3xl border border-hairline bg-surface" />
      </DashboardLayout>
    );
  }

  // A failed load must not render as a healthy hub full of zeros.
  if (!data && error) {
    return (
      <DashboardLayout>
        <PageHead title="Automatic follow-ups" sub="This page could not be loaded." />
        <EmptyState
          icon={<AlertTriangle className="size-6" />}
          title="Couldn't load this page"
          body={`${error} Nothing here is shown as zero — retry to load the real reply times and follow-ups.`}
          actions={<DashButton onClick={load}><RefreshCw className="size-4" /> Retry</DashButton>}
        />
      </DashboardLayout>
    );
  }

  const sla = data?.sla?.summary || {};
  const roi = data?.roi || {};
  const queued: QueuedItem[] = data?.followups?.queuedItems || [];

  return (
    <DashboardLayout>
      <PageHead
        title="Automatic follow-ups"
        sub="See who is waiting for a reply, approve follow-up drafts, and get regular results reports. Nothing sends without your approval."
        actions={<DashButton variant="ghost" onClick={load}>Refresh</DashButton>}
      />

      {error && (
        <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl border border-error-500/40 bg-error-300/20 px-4 py-3 text-sm text-foreground">
          <span className="min-w-0 flex-1">{error}</span>
          <DashButton variant="ghost" onClick={load}><RefreshCw className="size-4" /> Retry</DashButton>
        </div>
      )}
      {notice && <div role="status" className="mb-4 rounded-2xl border border-success-500/40 bg-success-300/20 px-4 py-3 text-sm text-foreground">{notice}</div>}
      {data?.truncated === true && (
        <div role="alert" className="mb-4 rounded-2xl border border-warning/50 bg-warning/10 px-4 py-3 text-sm font-medium text-warning-600">
          This page covers your newest conversations and leads only — older follow-ups, waiting chats and report counts may not be included. The numbers below are not the full totals.
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard icon={<AlarmClock className="size-4" />} label="Reply target missed" value={countOrNull(sla.breached)?.toString() ?? '—'} hint={data?.config?.sla?.firstResponseMinutes != null ? `First reply target: ${data.config.sla.firstResponseMinutes} minutes` : 'No reply target set'} />
        <StatCard icon={<Timer className="size-4" />} label="Waiting too long / waiting" value={countOrNull(sla.atRisk) == null && countOrNull(sla.waiting) == null ? '—' : `${sla.atRisk ?? '—'} / ${sla.waiting ?? '—'}`} hint={countOrNull(sla.unassignedWaiting) == null ? 'Assignment not measured' : `${sla.unassignedWaiting} not assigned to anyone`} />
        <StatCard icon={<Radio className="size-4" />} label="Average first reply" value={sla.avgFirstResponseMinutes == null ? '—' : `${sla.avgFirstResponseMinutes} min`} hint={sla.firstResponseWithinTargetPct == null ? 'No measured replies yet' : `${sla.firstResponseWithinTargetPct}% within the target`} />
        <StatCard icon={<Users className="size-4" />} label="Team online" value={String(data?.presenceOnlineTotal ?? (data?.presence || []).filter((p: any) => p.status !== 'offline').length)} hint="People available now" />
      </div>

      <Panel className="mt-6">
        <h2 className="text-[15px] font-bold tracking-tight">Where chats come from</h2>
        <p className="mt-1 text-sm text-muted-foreground">All chats arrive in one list, whichever channel they came from. Channels that are not set up say so — nothing is made up.</p>
        <div className="mt-4 grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          {(data?.channels || []).map((channel: Channel) => (
            <div key={channel.id} className="rounded-2xl border border-hairline p-4">
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-semibold">{channel.label}</h3>
                <span className={`text-xs font-semibold ${statusTone[channel.status] || ''}`}>{plainStatus(channel.status)}</span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{channel.detail}</p>
              <p className="mt-2 text-xs text-muted-foreground">
                {channel.conversations} conversations · {channel.waiting} waiting · {channel.breached} missed the reply target
              </p>
            </div>
          ))}
        </div>
        {(data?.presence || []).length > 0 && (
          <p className="mt-4 text-sm text-muted-foreground">
            {/* fe0753: each member name its own first-strong <bdi> so an
                Arabic name cannot pull the ' · ' separators or the
                "(status)" tail into its RTL run. */}
            Team: {(data.presence as any[]).map((p, i) => (
              <span key={i}>{i > 0 ? ' · ' : ''}<bdi>{p.name || 'Team member'}</bdi>{` (${plainStatus(p.status).toLowerCase()})`}</span>
            ))}
            {/* hunt1753: presence list is top-50 capped; name the
                hidden remainder instead of posing as the whole team. */}
            {data.presenceCapped === true && typeof data.presenceTotal === 'number' && (
              <span>{` · and ${data.presenceTotal - data.presence.length} more`}</span>
            )}
          </p>
        )}
      </Panel>

      <div className="mt-6 grid gap-4 lg:grid-cols-2">
        <Panel>
          <h2 className="flex items-center gap-2 text-[15px] font-bold tracking-tight"><Sparkles className="size-4" /> Chats waiting</h2>
          <p className="mt-1 text-sm text-muted-foreground">Longest-waiting first. Open a chat to see suggested replies — you review and send.</p>
          <div className="mt-4 space-y-2">
            {(data?.inbox || []).length === 0 && <p className="text-sm text-muted-foreground">No open conversations right now.</p>}
            {(data?.inbox || []).map((row: InboxRow) => (
              <button
                key={row.conversationId}
                type="button"
                aria-pressed={copilotFor === row.conversationId}
                aria-label={`Draft replies for \u2068${row.visitorName || row.visitorEmail || 'visitor'}\u2069 on ${row.channel}`}
                onClick={() => openCopilot(row)}
                className={`min-h-11 w-full rounded-2xl border p-3 text-start transition hover:border-foreground/25 ${copilotFor === row.conversationId ? 'border-primary bg-ember-soft' : 'border-hairline bg-surface'}`}
              >
                <span className="flex items-center justify-between gap-2 text-sm">
                  <span className="font-medium"><bdi>{row.visitorName || row.visitorEmail || 'Visitor'}</bdi> · {row.channel}</span>
                  <span className={`text-xs font-semibold ${statusTone[row.status] || ''}`}>
                    {plainStatus(row.status)}{row.waitingMinutes != null ? ` · waiting ${row.waitingMinutes} min` : ''}
                  </span>
                </span>
                {row.preview && <span dir="auto" className="mt-1 block truncate text-xs text-muted-foreground">{row.preview}</span>}
              </button>
            ))}
            {/* dash1353: the waiting list is capped at the top 50;
                say so instead of posing as every open chat. */}
            {typeof data?.inboxTotal === 'number' && data.inboxTotal > (data?.inbox || []).length && (
              <p className="pt-1 text-xs text-muted-foreground">
                Showing {(data?.inbox || []).length} of {data.inboxTotal} open chats — longest-waiting first, the rest are not in this list.
              </p>
            )}
          </div>
        </Panel>

        <Panel>
          <h2 className="flex items-center gap-2 text-[15px] font-bold tracking-tight"><Bot className="size-4" /> Suggested replies</h2>
          {!copilotFor && <p className="mt-2 text-sm text-muted-foreground">Pick a chat from the list. Suggestions never invent prices or promises, and nothing sends itself.</p>}
          {copilotFor && !copilot && <p className="mt-2 text-sm text-muted-foreground">Drafting…</p>}
          {copilot && (
            <div className="mt-3 space-y-3">
              <p className="text-sm"><span className="font-medium">Suggested next step:</span> {copilot.nextBestAction}</p>
              <p className="text-xs text-muted-foreground">Topic: {copilot.topic}</p>
              {/* sup1432: drafts read the latest 500 messages; say
                  so on a longer chat instead of implying the whole
                  thread was read. */}
              {copilot.messageWindow?.truncated && (
                <p className="text-xs text-muted-foreground">
                  Based on the latest {copilot.messageWindow.shown} of {copilot.messageWindow.total} messages in this chat.
                </p>
              )}
              {copilot.riskFlags.map((flag) => (
                <p key={flag} className="rounded-xl border border-warning-500/40 bg-warning-300/15 px-3 py-2 text-xs text-foreground">{flag}</p>
              ))}
              {copilot.drafts.map((draft) => (
                <div key={draft.id} className="rounded-2xl border border-hairline p-3">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-semibold">{draft.label}</h3>
                    <button
                      className="inline-flex min-h-11 items-center gap-1 rounded-full px-2 text-xs font-medium text-muted-foreground hover:text-foreground"
                      onClick={() => navigator.clipboard?.writeText(draft.text).then(() => setNotice('Draft copied — paste it into the chat to send.')).catch(() => setError('Copy failed in this browser'))}
                    >
                      <Copy className="size-3" /> Copy
                    </button>
                  </div>
                  <p className="mt-1 text-sm">{draft.text}</p>
                  <p className="mt-1 text-xs text-muted-foreground">{draft.rationale}</p>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>

      <Panel className="mt-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-bold tracking-tight">Follow-ups to approve</h2>
            <p className="mt-1 text-sm text-muted-foreground">
              Due follow-ups are prepared as drafts. Sending needs your approval and recorded consent; people who opted out are always left out.
            </p>
          </div>
          <div className="flex gap-2">
            <DashButton
              variant="ghost" disabled={busy !== null}
              onClick={() => act('toggle', async () => {
                await saveConfig({ followup: { ...data.config.followup, enabled: !data.config.followup.enabled, autoQueue: !data.config.followup.enabled } });
                return data.config.followup.enabled ? 'Automatic follow-ups paused.' : 'Automatic follow-ups on — due drafts will wait for your approval.';
              })}
            >
              {busy === 'toggle' ? 'Updating…' : data?.config?.followup?.enabled ? 'Pause automatic follow-ups' : 'Turn on automatic follow-ups'}
            </DashButton>
            <DashButton
              disabled={busy !== null}
              onClick={() => act('queue', async () => {
                const res = await api<any>('/api/autopilot/followups/run', { method: 'POST', body: JSON.stringify({ mode: 'queue' }) });
                // hunt1553: queued list caps at 50; count from queuedTotal.
                return `${res.queuedTotal ?? res.queued?.length ?? 0} follow-up draft(s) ready for approval. Nothing was sent.`;
              })}
            >
              {busy === 'queue' ? 'Preparing…' : 'Prepare due follow-ups'}
            </DashButton>
          </div>
        </div>
        <p className="mt-3 text-sm text-muted-foreground">
          {/* sup1432: due/queuedItems lists cap at 50; counts come
              from the pre-cap totals, not the capped lists. */}
          {data?.followups?.dueTotal ?? (data?.followups?.due || []).length} due now · {data?.followups?.queued ?? queued.length} waiting for approval · {data?.followups?.excludedCount ?? 0} left out (opted out, not a fit, snoozed, or not due)
        </p>
        {typeof data?.followups?.queued === 'number' && data.followups.queued > queued.length && (
          <p className="mt-1 text-xs text-muted-foreground">
            Showing {queued.length} of {data.followups.queued} drafts waiting for approval — approve or reject these, then refresh to see the rest.
          </p>
        )}
        <div className="mt-3 space-y-2">
          {queued.map((item) => (
            <div key={item.leadId} className="rounded-2xl border border-hairline p-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="font-medium"><bdi>{item.name || item.email || 'Lead'}</bdi> · {item.channel} · score {item.leadScore}</span>
                <span className="text-xs text-muted-foreground">Consent: {plainStatus(item.consent).toLowerCase()}</span>
              </div>
              <p dir="auto" className="mt-1 whitespace-pre-line text-sm text-muted-foreground">{item.draft}</p>
              <div className="mt-2 flex gap-2">
                <DashButton
                  disabled={busy !== null}
                  onClick={() => act(item.leadId, async () => {
                    const res = await api<any>(`/api/autopilot/followups/${item.leadId}/approve`, { method: 'POST', body: '{}' });
                    return res.status === 'sent' ? 'Follow-up sent by email.' : 'Approved and ready — send it from that channel.';
                  })}
                >
                  <Check className="size-4" /> {busy === item.leadId ? 'Working…' : 'Approve'}
                </DashButton>
                <DashButton
                  variant="ghost" disabled={busy !== null}
                  onClick={() => act(item.leadId, async () => {
                    await api(`/api/autopilot/followups/${item.leadId}/reject`, { method: 'POST', body: '{}' });
                    return 'Draft rejected.';
                  })}
                >
                  <X className="size-4" /> Reject
                </DashButton>
              </div>
            </div>
          ))}
        </div>
      </Panel>

      <Panel className="mt-6">
        <h2 className="flex items-center gap-2 text-[15px] font-bold tracking-tight"><Mail className="size-4" /> Regular results reports</h2>
        <p className="mt-1 text-sm text-muted-foreground">{roi.note}</p>
        <div className="mt-4 grid gap-3 sm:grid-cols-3 lg:grid-cols-6">
          <div className="rounded-2xl border border-hairline p-3"><p className="text-xl font-bold">{countOrNull(roi.conversations) ?? '—'}</p><p className="text-xs text-muted-foreground">Conversations{roi.periodDays != null ? ` (${roi.periodDays}d)` : ''}</p></div>
          <div className="rounded-2xl border border-hairline p-3"><p className="text-xl font-bold">{countOrNull(roi.leads) ?? '—'}</p><p className="text-xs text-muted-foreground">{customersLabel(kind)}</p></div>
          <div className="rounded-2xl border border-hairline p-3"><p className="text-xl font-bold">{countOrNull(roi.qualifiedLeads) ?? '—'}</p><p className="text-xs text-muted-foreground">Ready to contact</p></div>
          {shouldShowBookingRow(kind, roi.bookingRequests ?? 0) && (
            <div className="rounded-2xl border border-hairline p-3"><p className="text-xl font-bold">{countOrNull(roi.bookingRequests) ?? '—'}</p><p className="text-xs text-muted-foreground">{kind === 'saas' ? 'Demo requests' : 'Booking requests'}</p></div>
          )}
          <div className="rounded-2xl border border-hairline p-3"><p className="text-xl font-bold">{roi.expectedRevenue == null ? '—' : `${roi.currency} ${roi.expectedRevenue.toLocaleString()}`}</p><p className="text-xs text-muted-foreground">{roiExpectedLabel(kind)}</p></div>
          <div className="rounded-2xl border border-hairline p-3"><p className="text-xl font-bold">{roi.roiPct == null ? '—' : `${roi.roiPct}%`}</p><p className="text-xs text-muted-foreground">Estimated return</p></div>
        </div>

        <div className="mt-5 grid gap-3 md:grid-cols-2 lg:grid-cols-3">
          <label htmlFor="autopilot-roi-recipients" className="text-sm font-medium">Report recipients (comma separated)
            <input id="autopilot-roi-recipients" type="text" autoComplete="off" className="mt-1 min-h-11 w-full rounded-full border border-hairline bg-surface px-4 py-2 text-foreground" value={recipients} onChange={(e) => setRecipients(e.target.value)} placeholder="owner@company.com" />
          </label>
          <label htmlFor="autopilot-roi-cadence" className="text-sm font-medium">How often
            <select id="autopilot-roi-cadence" className="mt-1 min-h-11 w-full rounded-full border border-hairline bg-surface px-4 py-2 text-foreground" value={cadence} onChange={(e) => setCadence(e.target.value)}>
              <option value="daily">Daily</option><option value="weekly">Weekly (Mon 08:00 UTC)</option><option value="monthly">Monthly (1st, 08:00 UTC)</option>
            </select>
          </label>
          <label htmlFor="autopilot-roi-deal-value" className="text-sm font-medium">{roiValueLabel(kind)}
            <input id="autopilot-roi-deal-value" className="mt-1 min-h-11 w-full rounded-full border border-hairline bg-surface px-4 py-2 text-foreground" inputMode="decimal" value={dealValue} onChange={(e) => setDealValue(e.target.value)} placeholder="e.g. 1200" />
          </label>
          <label htmlFor="autopilot-roi-close-rate" className="text-sm font-medium">{roiCloseRateLabel(kind)}
            <input id="autopilot-roi-close-rate" className="mt-1 min-h-11 w-full rounded-full border border-hairline bg-surface px-4 py-2 text-foreground" inputMode="decimal" value={closeRate} onChange={(e) => setCloseRate(e.target.value)} placeholder="e.g. 25" />
          </label>
          <label htmlFor="autopilot-roi-monthly-cost" className="text-sm font-medium">Monthly cost
            <input id="autopilot-roi-monthly-cost" className="mt-1 min-h-11 w-full rounded-full border border-hairline bg-surface px-4 py-2 text-foreground" inputMode="decimal" value={monthlyCost} onChange={(e) => setMonthlyCost(e.target.value)} placeholder="e.g. 99" />
          </label>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">
          Reports: {data?.config?.roi?.enabled ? `on · next report ${data.config.roi.nextRunAt ? new Date(data.config.roi.nextRunAt).toLocaleString() : 'being scheduled'}` : 'off'}
          {data?.config?.roi?.lastStatus ? ` · last report: ${plainStatus(data.config.roi.lastStatus).toLowerCase()}` : ''}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <DashButton
            disabled={busy !== null}
            onClick={() => act('roi-save', async () => {
              await saveConfig({
                roi: {
                  ...data.config.roi, enabled: true, cadence,
                  recipients: recipients.split(',').map((r) => r.trim()).filter(Boolean),
                  avgDealValue: dealValue === '' ? null : Number(dealValue),
                  closeRatePct: closeRate === '' ? null : Number(closeRate),
                  monthlyCost: monthlyCost === '' ? null : Number(monthlyCost),
                },
              });
              return 'Report schedule saved and turned on.';
            })}
          >
            {busy === 'roi-save' ? 'Saving…' : 'Save & enable schedule'}
          </DashButton>
          <DashButton
            variant="ghost" disabled={busy !== null}
            onClick={() => act('roi-send', async () => {
              const res = await api<any>('/api/autopilot/reports/run', { method: 'POST', body: '{}' });
              return `Report sent to ${res.recipients.map((r: string) => `\u2068${r}\u2069`).join(', ')}.`;
            })}
          >
            {busy === 'roi-send' ? 'Sending…' : 'Send report now'}
          </DashButton>
          {data?.config?.roi?.enabled && (
            <DashButton
              variant="ghost" disabled={busy !== null}
              onClick={() => act('roi-off', async () => {
                await saveConfig({ roi: { ...data.config.roi, enabled: false } });
                return 'Report schedule paused.';
              })}
            >
              Pause schedule
            </DashButton>
          )}
        </div>
      </Panel>

      {!data?.inbox?.length && !queued.length && (
        <div className="mt-6">
          <EmptyState
            icon={<Bot className="size-6" />}
            title="Nothing waiting right now"
            body="Chats, suggested replies and follow-ups will appear here as visitors get in touch. WhatsApp chats appear only if WhatsApp has been set up for your business."
          />
        </div>
      )}
    </DashboardLayout>
  );
}
